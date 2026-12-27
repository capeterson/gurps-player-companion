import { describe, expect, it } from 'bun:test';
import { eq } from 'drizzle-orm';
import {
  HOUSE_RULE_DEFINITIONS,
  HOUSE_RULE_SET_VALUES,
  convertsDamageAddsToDice,
} from '../../shared/domain/campaignRules.ts';
import type { CampaignOut } from '../../shared/schemas/campaign.ts';
import type { CharacterDetail } from '../../shared/schemas/character.ts';
import type { SyncCursorResponse } from '../../shared/schemas/sync.ts';
import { SYNC_PROTOCOL_HEADER, SYNC_PROTOCOL_VERSION } from '../../shared/syncProtocol.ts';
import { parseLibraryYaml } from '../../shared/yaml/library.ts';
import { createApp } from '../app.ts';
import { getDb } from '../db/client.ts';
import { entityHistory } from '../db/schema.ts';
import { configureIntegrationTestEnvironment, integrationTestConfig } from '../testConfig.ts';

configureIntegrationTestEnvironment();
const app = createApp(integrationTestConfig);
async function user() {
  const email = `house-rules-${crypto.randomUUID()}@example.com`;
  const response = await app.request('/api/v1/auth/register', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ email, password: 'TestPassword1!', displayName: 'GM' }),
  });
  const body = (await response.json()) as { accessToken: string };
  return { ...body, email };
}
function request(token: string, path: string, method = 'GET', body?: unknown) {
  return app.request(`/api/v1${path}`, {
    method,
    headers: {
      Authorization: `Bearer ${token}`,
      'content-type': 'application/json',
      [SYNC_PROTOCOL_HEADER]: String(SYNC_PROTOCOL_VERSION),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
}

describe('campaign house rules', () => {
  it('rejects a stale rules save atomically without overwriting the newer combat policy', async () => {
    const owner = await user();
    const created = await request(owner.accessToken, '/campaigns', 'POST', {
      name: 'Combat policy',
    });
    expect(created.status).toBe(201);
    const initial = (await created.json()) as CampaignOut;
    const path = `/campaigns/${initial.id}`;

    const first = await request(owner.accessToken, path, 'PATCH', {
      expectedRevision: initial.revision,
      houseRules: { combatOptions: { defensive_attack: 'martial_arts' } },
    });
    expect(first.status).toBe(200);
    const saved = (await first.json()) as CampaignOut;
    const stale = await request(owner.accessToken, path, 'PATCH', {
      expectedRevision: initial.revision,
      houseRules: { combatOptions: { defensive_attack: 'revised' } },
      pointTarget: 275,
    });
    expect(stale.status).toBe(409);

    const latest = (await (await request(owner.accessToken, path)).json()) as CampaignOut;
    expect(latest.revision).toBe(saved.revision);
    expect(latest.pointTarget).toBe(initial.pointTarget);
    expect(latest.houseRules.combatOptions).toEqual({ defensive_attack: 'martial_arts' });

    const retry = await request(owner.accessToken, path, 'PATCH', {
      expectedRevision: latest.revision,
      houseRules: {},
    });
    expect(retry.status).toBe(200);
    expect(((await retry.json()) as CampaignOut).houseRules.combatOptions).toBeUndefined();
  });

  it('materializes named bundles and preserves their values when saved as Custom', async () => {
    const owner = await user();
    const created = await request(owner.accessToken, '/campaigns', 'POST', {
      name: 'Named rules',
      houseRules: { ruleSet: 'j_talisar' },
    });
    expect(created.status).toBe(201);
    const campaign = (await created.json()) as CampaignOut;
    expect(campaign.houseRules.ruleSet).toBe('j_talisar');
    for (const { key } of HOUSE_RULE_DEFINITIONS)
      expect(campaign.houseRules[key]).toBe(HOUSE_RULE_SET_VALUES.j_talisar[key]);
    expect(campaign.houseRules.armorLayeringLimits).toBe(false);

    const customized = await request(owner.accessToken, `/campaigns/${campaign.id}`, 'PATCH', {
      houseRules: {
        ...campaign.houseRules,
        ruleSet: 'custom',
        forbidAcidMagic: false,
      },
    });
    expect(customized.status).toBe(200);
    const saved = (await customized.json()) as CampaignOut;
    expect(saved.houseRules.ruleSet).toBe('custom');
    expect(saved.houseRules.forbidAcidMagic).toBe(false);
    expect(saved.houseRules.forbidDistantBlow).toBe(true);
    expect(saved.houseRules.eyeMissHitsFace).toBe(true);
  });

  it('retains explicit B269 overrides in named presets through REST, cursor, details and YAML import/export', async () => {
    const owner = await user();
    const campaign = (await (
      await request(owner.accessToken, '/campaigns', 'POST', {
        name: 'B269 overrides',
        houseRules: { ruleSet: 'j_talisar', convertDamageAddsToDice: false },
      })
    ).json()) as CampaignOut;
    expect(campaign.houseRules).toMatchObject({
      ruleSet: 'j_talisar',
      convertDamageAddsToDice: false,
    });
    expect(convertsDamageAddsToDice(campaign.houseRules)).toBe(false);
    for (const [ruleSet, enabled] of [
      ['none', true],
      ['j_talisar', false],
    ] as const) {
      const updated = await request(owner.accessToken, `/campaigns/${campaign.id}`, 'PATCH', {
        houseRules: { ruleSet, convertDamageAddsToDice: enabled },
      });
      expect(updated.status).toBe(200);
      const read = (await (
        await request(owner.accessToken, `/campaigns/${campaign.id}`)
      ).json()) as CampaignOut;
      expect(read.houseRules).toMatchObject({ ruleSet, convertDamageAddsToDice: enabled });
      const exported = await request(owner.accessToken, `/campaigns/${campaign.id}/library/export`);
      const yaml = await exported.text();
      expect(parseLibraryYaml(yaml).campaign?.houseRules?.convertDamageAddsToDice).toBe(enabled);
      const imported = await request(
        owner.accessToken,
        `/campaigns/${campaign.id}/library/import`,
        'POST',
        {
          yaml,
          applyCampaignSettings: true,
        },
      );
      expect(imported.status).toBe(200);
      expect(
        (await (await request(owner.accessToken, `/campaigns/${campaign.id}`)).json()).houseRules,
      ).toMatchObject({ ruleSet, convertDamageAddsToDice: enabled });
    }
    const cursor = await request(owner.accessToken, '/sync/cursor', 'POST', {
      cursors: [{ entityClass: 'campaign', sinceRevision: campaign.revision }],
    });
    expect(
      ((await cursor.json()) as SyncCursorResponse).changes.find(
        (change) => change.entityId === campaign.id,
      ),
    ).toMatchObject({
      data: { houseRules: { ruleSet: 'j_talisar', convertDamageAddsToDice: false } },
    });
    const character = (await (
      await request(owner.accessToken, '/characters', 'POST', {
        name: 'Raphaël',
        st: 15,
        campaignId: campaign.id,
      })
    ).json()) as CharacterDetail;
    expect(character.houseRules.convertDamageAddsToDice).toBe(false);
  });

  it('defaults on; owner updates persist in REST, cursor, character details, history, and YAML', async () => {
    const owner = await user();
    const created = await request(owner.accessToken, '/campaigns', 'POST', { name: 'House rules' });
    expect(created.status).toBe(201);
    const campaign = (await created.json()) as CampaignOut;
    expect(campaign.houseRules).toMatchObject({ ruleSet: 'custom', protectNaturalDr: true });
    const patched = await request(owner.accessToken, `/campaigns/${campaign.id}`, 'PATCH', {
      houseRules: { protectNaturalDr: false },
    });
    expect(patched.status).toBe(200);
    expect(((await patched.json()) as CampaignOut).houseRules.protectNaturalDr).toBe(false);
    expect(
      (
        (await (
          await request(owner.accessToken, `/campaigns/${campaign.id}`)
        ).json()) as CampaignOut
      ).houseRules.protectNaturalDr,
    ).toBe(false);
    const cursor = await request(owner.accessToken, '/sync/cursor', 'POST', {
      cursors: [{ entityClass: 'campaign', sinceRevision: campaign.revision }],
    });
    const changes = ((await cursor.json()) as SyncCursorResponse).changes;
    expect(changes.find((change) => change.entityId === campaign.id)).toMatchObject({
      data: { houseRules: { protectNaturalDr: false } },
    });
    const characterRes = await request(owner.accessToken, '/characters', 'POST', {
      name: 'Hero',
      campaignId: campaign.id,
    });
    expect(characterRes.status).toBe(201);
    const character = (await characterRes.json()) as CharacterDetail;
    expect(character.houseRules).toMatchObject({ ruleSet: 'custom', protectNaturalDr: false });
    expect(character.houseRulesKnown).toBe(true);
    const events = await getDb()
      .select()
      .from(entityHistory)
      .where(eq(entityHistory.entityId, campaign.id));
    expect(
      events.some(
        (event) =>
          event.op === 'update' &&
          event.actorUserId === campaign.ownerId &&
          (event.newRow as { house_rules?: { protectNaturalDr: boolean } } | null)?.house_rules
            ?.protectNaturalDr === false,
      ),
    ).toBe(true);
    const exported = await request(owner.accessToken, `/campaigns/${campaign.id}/library/export`);
    expect(parseLibraryYaml(await exported.text()).campaign?.houseRules).toMatchObject({
      ruleSet: 'custom',
      protectNaturalDr: false,
    });
  });

  it('lets only the owner switch Legality Class off and on without changing the preset', async () => {
    const owner = await user();
    const member = await user();
    const created = await request(owner.accessToken, '/campaigns', 'POST', {
      name: 'Equipment rules',
      techLevel: 0,
      houseRules: { ruleSet: 'j_talisar' },
    });
    expect(created.status).toBe(201);
    const campaign = (await created.json()) as CampaignOut;
    expect(campaign.enforceLegalityClass).toBe(true);
    const path = `/campaigns/${campaign.id}`;
    const added = await request(owner.accessToken, `${path}/members`, 'POST', {
      email: member.email,
    });
    expect(added.status).toBe(200);
    const addedMember = ((await added.json()) as CampaignOut).members.find(
      ({ email }) => email === member.email,
    );
    expect(addedMember).toBeDefined();
    for (const role of ['member', 'manager']) {
      if (role === 'manager') {
        expect(
          (
            await request(owner.accessToken, `${path}/members/${addedMember?.userId}`, 'PATCH', {
              role,
            })
          ).status,
        ).toBe(200);
      }
      expect(
        (await request(member.accessToken, path, 'PATCH', { enforceLegalityClass: false })).status,
      ).toBe(403);
    }
    const createdCharacter = await request(owner.accessToken, '/characters', 'POST', {
      name: 'Quartermaster',
      campaignId: campaign.id,
    });
    expect(createdCharacter.status).toBe(201);
    const character = (await createdCharacter.json()) as CharacterDetail;
    expect(character.enforceLegalityClass).toBe(true);

    let sinceRevision = campaign.revision;
    for (const enforceLegalityClass of [false, true]) {
      const updated = await request(owner.accessToken, path, 'PATCH', { enforceLegalityClass });
      expect(updated.status).toBe(200);
      const saved = (await updated.json()) as CampaignOut;
      expect(saved).toMatchObject({ enforceLegalityClass, houseRules: campaign.houseRules });

      const read = await request(member.accessToken, path);
      expect(read.status).toBe(200);
      expect(await read.json()).toMatchObject({ enforceLegalityClass });
      const cursor = await request(member.accessToken, '/sync/cursor', 'POST', {
        cursors: [{ entityClass: 'campaign', sinceRevision }],
      });
      expect(cursor.status).toBe(200);
      expect(
        ((await cursor.json()) as SyncCursorResponse).changes.find(
          (change) => change.entityId === campaign.id,
        ),
      ).toMatchObject({ revision: saved.revision, data: { enforceLegalityClass } });
      sinceRevision = saved.revision;

      const detail = await request(owner.accessToken, `/characters/${character.id}`);
      expect(detail.status).toBe(200);
      expect(await detail.json()).toMatchObject({ enforceLegalityClass });
    }
  });

  it('rejects invalid values and prevents members from changing house rules', async () => {
    const owner = await user();
    const member = await user();
    const campaign = (await (
      await request(owner.accessToken, '/campaigns', 'POST', { name: 'Protected settings' })
    ).json()) as CampaignOut;
    await request(owner.accessToken, `/campaigns/${campaign.id}/members`, 'POST', {
      email: member.email,
    });
    const forbidden = await request(member.accessToken, `/campaigns/${campaign.id}`, 'PATCH', {
      houseRules: { protectNaturalDr: false },
    });
    expect(forbidden.status).toBe(403);
    for (const houseRules of [
      { protectNaturalDr: 'false' },
      { convertDamageAddsToDice: 'false' },
      { unrecognizedRule: true },
      { limitationCapPercent: 150 },
      null,
    ]) {
      const invalid = await request(owner.accessToken, `/campaigns/${campaign.id}`, 'PATCH', {
        houseRules,
      });
      expect(invalid.status).toBeGreaterThanOrEqual(400);
      expect(invalid.status).toBeLessThan(500);
    }
    expect(
      (
        (await (
          await request(owner.accessToken, `/campaigns/${campaign.id}`)
        ).json()) as CampaignOut
      ).houseRules.protectNaturalDr,
    ).toBe(true);
  });

  it('imports explicit house rules only with campaign settings opted in; legacy YAML preserves them', async () => {
    const owner = await user();
    const campaign = (await (
      await request(owner.accessToken, '/campaigns', 'POST', {
        name: 'Import settings',
        houseRules: { protectNaturalDr: false },
      })
    ).json()) as CampaignOut;
    const base = 'version: 6\nlibrary: {}\ncampaign:\n  description: Imported\n';
    for (const [yaml, applyCampaignSettings, expected] of [
      [base, true, false],
      [`${base}  houseRules:\n    protectNaturalDr: true\n`, false, false],
      [`${base}  houseRules:\n    protectNaturalDr: true\n`, true, true],
    ] as const) {
      const imported = await request(
        owner.accessToken,
        `/campaigns/${campaign.id}/library/import`,
        'POST',
        { yaml, applyCampaignSettings },
      );
      expect(imported.status).toBe(200);
      expect(
        (
          (await (
            await request(owner.accessToken, `/campaigns/${campaign.id}`)
          ).json()) as CampaignOut
        ).houseRules.protectNaturalDr,
      ).toBe(expected);
    }
  });
});

describe('experimental turn tracker setting', () => {
  it('defaults off, validates owner opt-in, and retains the setting in REST, sync and audit history', async () => {
    const owner = await user();
    const member = await user();
    const campaign = (await (
      await request(owner.accessToken, '/campaigns', 'POST', { name: 'Experimental tracking' })
    ).json()) as CampaignOut;
    expect(campaign.experimentalTurnTracker).toBe(false);
    await request(owner.accessToken, `/campaigns/${campaign.id}/members`, 'POST', {
      email: member.email,
    });
    expect(
      (
        await request(member.accessToken, `/campaigns/${campaign.id}`, 'PATCH', {
          experimentalTurnTracker: true,
        })
      ).status,
    ).toBe(403);
    const invalid = await request(owner.accessToken, `/campaigns/${campaign.id}`, 'PATCH', {
      experimentalTurnTracker: 'true',
    });
    expect(invalid.status).toBeGreaterThanOrEqual(400);
    expect(invalid.status).toBeLessThan(500);
    const changed = await request(owner.accessToken, `/campaigns/${campaign.id}`, 'PATCH', {
      experimentalTurnTracker: true,
    });
    expect(changed.status).toBe(200);
    expect(await changed.json()).toMatchObject({ experimentalTurnTracker: true });
    expect(
      await (await request(member.accessToken, `/campaigns/${campaign.id}`)).json(),
    ).toMatchObject({ experimentalTurnTracker: true });
    const cursor = await request(member.accessToken, '/sync/cursor', 'POST', {
      cursors: [{ entityClass: 'campaign', sinceRevision: campaign.revision }],
    });
    expect(
      ((await cursor.json()) as SyncCursorResponse).changes.find(
        (change) => change.entityId === campaign.id,
      ),
    ).toMatchObject({ data: { experimentalTurnTracker: true } });
    const events = await getDb()
      .select()
      .from(entityHistory)
      .where(eq(entityHistory.entityId, campaign.id));
    expect(
      events.some(
        (event) =>
          event.actorUserId === campaign.ownerId &&
          (event.newRow as { experimental_turn_tracker?: boolean } | null)
            ?.experimental_turn_tracker === true,
      ),
    ).toBe(true);
    expect(
      await (
        await request(owner.accessToken, `/campaigns/${campaign.id}`, 'PATCH', {
          experimentalTurnTracker: false,
        })
      ).json(),
    ).toMatchObject({ experimentalTurnTracker: false });
  });
});

describe('experimental active effects setting', () => {
  it('defaults off and persists owner toggles through REST, cursor, and audit history', async () => {
    const owner = await user();
    const member = await user();
    const campaign = (await (
      await request(owner.accessToken, '/campaigns', 'POST', { name: 'Experimental effects' })
    ).json()) as CampaignOut;
    expect(campaign.experimentalActiveEffects).toBe(false);
    await request(owner.accessToken, `/campaigns/${campaign.id}/members`, 'POST', {
      email: member.email,
    });
    expect(
      (
        await request(member.accessToken, `/campaigns/${campaign.id}`, 'PATCH', {
          experimentalActiveEffects: true,
        })
      ).status,
    ).toBe(403);
    const invalid = await request(owner.accessToken, `/campaigns/${campaign.id}`, 'PATCH', {
      experimentalActiveEffects: 'true',
    });
    expect(invalid.status).toBeGreaterThanOrEqual(400);
    expect(invalid.status).toBeLessThan(500);

    const enabled = await request(owner.accessToken, `/campaigns/${campaign.id}`, 'PATCH', {
      experimentalActiveEffects: true,
    });
    expect(enabled.status).toBe(200);
    expect(await enabled.json()).toMatchObject({ experimentalActiveEffects: true });
    expect(
      await (await request(member.accessToken, `/campaigns/${campaign.id}`)).json(),
    ).toMatchObject({ experimentalActiveEffects: true });
    const cursor = await request(member.accessToken, '/sync/cursor', 'POST', {
      cursors: [{ entityClass: 'campaign', sinceRevision: campaign.revision }],
    });
    expect(
      ((await cursor.json()) as SyncCursorResponse).changes.find(
        (change) => change.entityId === campaign.id,
      ),
    ).toMatchObject({ data: { experimentalActiveEffects: true } });
    const events = await getDb()
      .select()
      .from(entityHistory)
      .where(eq(entityHistory.entityId, campaign.id));
    expect(
      events.some(
        (event) =>
          event.actorUserId === campaign.ownerId &&
          (event.newRow as { experimental_active_effects?: boolean } | null)
            ?.experimental_active_effects === true,
      ),
    ).toBe(true);

    const disabled = await request(owner.accessToken, `/campaigns/${campaign.id}`, 'PATCH', {
      experimentalActiveEffects: false,
    });
    expect(disabled.status).toBe(200);
    expect(await disabled.json()).toMatchObject({ experimentalActiveEffects: false });
  });
});
