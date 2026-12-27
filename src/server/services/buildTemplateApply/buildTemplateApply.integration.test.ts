/**
 * Preview and Apply through REST and /sync: one server recomputation, one
 * audited batch, refusal without partial writes, and replayable receipts.
 * MCP runs the same routes (see mcp/parity.integration.test.ts). Requires the
 * Postgres configured by ../../testConfig.ts.
 */
import { describe, expect, it } from 'bun:test';
import { eq, sql } from 'drizzle-orm';
import { buildChildId } from '../../../shared/domain/buildTemplates/childId.ts';
import type {
  BuildAnswersV1,
  BuildApplyCommandV1,
  BuildNode,
  BuildReviewV1,
} from '../../../shared/schemas/buildTemplate.ts';
import { SYNC_PROTOCOL_HEADER, SYNC_PROTOCOL_VERSION } from '../../../shared/syncProtocol.ts';
import { createApp } from '../../app.ts';
import { getDb } from '../../db/client.ts';
import { characterBuildReceipts, characters } from '../../db/schema.ts';
import { configureIntegrationTestEnvironment, integrationTestConfig } from '../../testConfig.ts';
import { createTestActor } from '../../testFixtures.ts';

configureIntegrationTestEnvironment();
const app = createApp(integrationTestConfig);
const answers: BuildAnswersV1 = { version: 1, mode: 'build', decisions: [] };

async function call(token: string, method: string, path: string, body?: unknown) {
  const response = await app.request(`/api/v1${path}`, {
    method,
    headers: {
      authorization: `Bearer ${token}`,
      'content-type': 'application/json',
      [SYNC_PROTOCOL_HEADER]: String(SYNC_PROTOCOL_VERSION),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  return { status: response.status, text: await response.text() };
}

interface Created {
  id: string;
}
interface Sheet {
  st: number;
  points: { total: number };
  skills: Created[];
  traits: { id: string; variantName: string | null; points: number; pricingResolution: unknown }[];
}
interface Applied {
  replayed: boolean;
  appliedAt: string;
  character: Sheet;
}
interface Outcome {
  status: string;
  reason?: string;
  newRevision?: number;
}

async function ok<T = Created>(token: string, method: string, path: string, body?: unknown) {
  const response = await call(token, method, path, body);
  expect(response.status, response.text).toBeLessThan(300);
  return (/^[[{]/.test(response.text) ? JSON.parse(response.text) : null) as T;
}

const strength = (score: number): BuildNode => ({
  id: 'st',
  kind: 'buy',
  target: { kind: 'stat', axis: 'st', basis: 'score', value: score },
});

async function setup() {
  const owner = await createTestActor('apply-owner');
  const { id: campaignId } = await ok(owner.token, 'POST', '/campaigns', {
    name: `Apply ${crypto.randomUUID()}`,
  });
  const library = `/campaigns/${campaignId}/library`;
  const { id: sourceId } = await ok(owner.token, 'POST', `${library}/sources`, {
    name: 'Harbor Companion',
    abbreviation: 'HC',
  });
  const skill = await ok(owner.token, 'POST', `${library}/skills`, {
    name: 'Swimming',
    attribute: 'HT',
    difficulty: 'E',
    sourceId,
  });
  const swim: BuildNode = {
    id: 'swim',
    kind: 'buy',
    target: { kind: 'skill', entry: { key: 'swimming', sourceId }, unit: 'points', value: 2 },
  };
  const template = async (...nodes: BuildNode[]) =>
    ok(owner.token, 'POST', `${library}/build-templates`, {
      name: `Harbor Runner ${crypto.randomUUID()}`,
      sourceId,
      plan: {
        version: 1,
        root: 'all',
        nodes: [{ id: 'all', kind: 'all', children: nodes.map((n) => n.id) }, ...nodes],
      },
    });
  const character = async () =>
    (await ok(owner.token, 'POST', '/characters', { name: 'Mara', campaignId })).id;
  return { owner, campaignId, library, skill, swim, template, character };
}

const builds = (characterId: string, action: 'preview' | 'apply') =>
  `/characters/${characterId}/build-templates/${action}`;

async function reviewed(
  token: string,
  characterId: string,
  templateId: string,
  selections: BuildAnswersV1 = answers,
): Promise<BuildApplyCommandV1> {
  const applicationId = crypto.randomUUID();
  const review = await ok<BuildReviewV1>(token, 'POST', builds(characterId, 'preview'), {
    applicationId,
    templateId,
    answers: selections,
  });
  if (review.state !== 'ready') throw new Error(JSON.stringify(review.issues));
  return {
    version: 1,
    applicationId,
    answers: selections,
    review,
    stillBeingCreated: review.creationConfirmationRequired,
  };
}

async function send(token: string, characterId: string, command: BuildApplyCommandV1) {
  const response = await ok<{ outcomes: [Outcome] }>(token, 'POST', '/sync/operations', {
    operations: [
      {
        clientOpId: crypto.randomUUID(),
        entityClass: 'character_build_application',
        entityId: command.applicationId,
        command: 'create',
        parentId: characterId,
        attemptedValue: command,
        batchId: command.applicationId,
        createdAt: new Date().toISOString(),
      },
    ],
  });
  return response.outcomes[0];
}

/** Release this row lock only once the request is waiting on this transaction. */
async function duringCharacterUpdate<T>(
  characterId: string,
  patch: Pick<Partial<typeof characters.$inferInsert>, 'earnedPoints' | 'deletedAt' | 'deletedBy'>,
  request: () => Promise<T>,
): Promise<T> {
  const { response } = await getDb().transaction(async (tx) => {
    await tx.update(characters).set(patch).where(eq(characters.id, characterId));
    const pid = (await tx.execute(sql`SELECT pg_backend_pid() AS pid`)).rows[0]?.pid;
    const response = request();
    for (let attempt = 0; attempt < 200; attempt++) {
      // Read a fresh activity snapshot outside the blocking transaction.
      const result = await getDb().execute(sql`SELECT EXISTS (
        SELECT 1 FROM pg_stat_activity WHERE ${pid} = ANY(pg_blocking_pids(pid))
      ) AS blocked`);
      if (result.rows[0]?.blocked) return { response };
    }
    throw new Error('Apply did not wait for the character lock');
  });
  return response;
}

async function batch(applicationId: string) {
  const result = await getDb().execute(
    sql`select entity_class, op from entity_history where batch_id = ${applicationId}
        order by entity_class, op`,
  );
  return (result.rows as { entity_class: string; op: string }[]).map(
    (row) => `${row.entity_class}:${row.op}`,
  );
}

async function sheet(token: string, characterId: string) {
  return ok<Sheet>(token, 'GET', `/characters/${characterId}`);
}

async function expectUntouched(token: string, characterId: string, applicationId: string) {
  const detail = await sheet(token, characterId);
  expect(detail.st).toBe(10);
  expect(detail.skills).toEqual([]);
  expect(await batch(applicationId)).toEqual([]);
  expect(
    await getDb()
      .select()
      .from(characterBuildReceipts)
      .where(eq(characterBuildReceipts.id, applicationId)),
  ).toEqual([]);
}

describe('build template apply', () => {
  it('applies the reviewed purchases once, as one history batch', async () => {
    const { owner, template, character, swim } = await setup();
    const { id: templateId } = await template(strength(11), swim);
    const characterId = await character();
    const command = await reviewed(owner.token, characterId, templateId);
    await expectUntouched(owner.token, characterId, command.applicationId);

    const applied = await ok<Applied>(owner.token, 'POST', builds(characterId, 'apply'), command);
    expect(applied.replayed).toBe(false);
    expect(applied.character.st).toBe(11);
    expect(applied.character.points.total).toBe(12);
    expect(applied.character.skills.map((s) => s.id)).toEqual([
      buildChildId(command.applicationId)('swim'),
    ]);
    const history = [
      'character:update',
      'character_build_application:insert',
      'character_skill:insert',
    ];
    expect(await batch(command.applicationId)).toEqual(history);

    const again = await ok<Applied>(owner.token, 'POST', builds(characterId, 'apply'), command);
    expect(again.replayed).toBe(true);
    expect(again.appliedAt).toBe(applied.appliedAt);
    expect(await batch(command.applicationId)).toEqual(history);

    // The same ID with any other payload is not a retry.
    const reused = await call(owner.token, 'POST', builds(characterId, 'apply'), {
      ...command,
      answers: { ...answers, mode: 'combine' },
    });
    expect(reused.status).toBe(409);

    // Reapplying changes nothing: no command, so no receipt or history.
    const review = await ok<BuildReviewV1>(owner.token, 'POST', builds(characterId, 'preview'), {
      applicationId: crypto.randomUUID(),
      templateId,
      answers,
    });
    expect(review.state).toBe('unchanged');
  });

  it('replaces a priced variant with the base trait only when explicitly cleared', async () => {
    const { owner, library, template, character } = await setup();
    await ok(owner.token, 'POST', `${library}/traits`, {
      name: 'Gift',
      kind: 'advantage',
      basePoints: 10,
      variants: [{ name: 'Winter', pointCostMultiplier: 2 }],
    });
    const { id: templateId } = await template({
      id: 'gift',
      kind: 'buy',
      target: { kind: 'trait', traitKind: 'advantage', entry: { key: 'gift', sourceId: null } },
    });
    const characterId = await character();
    const variant = await reviewed(owner.token, characterId, templateId, {
      ...answers,
      decisions: [{ id: 'winter', nodeId: 'gift', action: 'select', pick: { variant: 'Winter' } }],
    });
    const first = await ok<Applied>(owner.token, 'POST', builds(characterId, 'apply'), variant);
    const [gift] = first.character.traits;
    if (!gift) throw new Error('Missing Gift');
    await ok(owner.token, 'PATCH', `/characters/${characterId}/traits/${gift.id}`, {
      pricingResolution: gift.pricingResolution,
    });
    expect((await sheet(owner.token, characterId)).traits).toMatchObject([
      { id: gift.id, variantName: 'Winter', points: 20 },
    ]);

    const base = await reviewed(owner.token, characterId, templateId, {
      ...answers,
      decisions: [
        { id: 'base', nodeId: 'gift', action: 'select', pick: { resolution: 'use_template' } },
      ],
    });
    expect(base.stillBeingCreated).toBe(true);
    const applied = await ok<Applied>(owner.token, 'POST', builds(characterId, 'apply'), base);
    expect(applied.character.traits).toMatchObject([
      { id: gift.id, variantName: null, points: 10 },
    ]);
    expect(applied.character.points.total).toBe(10);
  });

  it('applies and replays a self-control cost rounded toward zero over JSON', async () => {
    const { owner, library, template, character } = await setup();
    await ok(owner.token, 'POST', `${library}/traits`, {
      name: 'Urge',
      kind: 'disadvantage',
      basePoints: -1,
    });
    const { id: templateId } = await template({
      id: 'urge',
      kind: 'buy',
      target: {
        kind: 'trait',
        traitKind: 'disadvantage',
        entry: { key: 'urge', sourceId: null },
        selfControl: [15],
      },
    });
    const characterId = await character();
    const command = await reviewed(owner.token, characterId, templateId);
    expect(command.review.changes[0]?.delta).toBe(0);
    const applied = await ok<Applied>(owner.token, 'POST', builds(characterId, 'apply'), command);
    expect(applied.character.traits).toMatchObject([{ points: 0 }]);
    expect((await send(owner.token, characterId, command)).status).toBe('applied');
    expect(await batch(command.applicationId)).toEqual([
      'character_build_application:insert',
      'character_trait:insert',
    ]);
  });

  it('applies the offline command and acknowledges a lost reply', async () => {
    const { owner, template, character, swim } = await setup();
    const { id: templateId } = await template(strength(11), swim);
    const characterId = await character();
    const command = await reviewed(owner.token, characterId, templateId);

    const first = await send(owner.token, characterId, command);
    expect(first.status, first.reason).toBe('applied');
    const second = await send(owner.token, characterId, command);
    expect(second).toMatchObject({ status: 'applied', newRevision: first.newRevision });
    expect((await sheet(owner.token, characterId)).points.total).toBe(12);
    expect(await batch(command.applicationId)).toHaveLength(3);
  });

  it('replays a stat-only build after its template is deleted', async () => {
    const { owner, library, template, character } = await setup();
    const { id: templateId } = await template(strength(12));
    const characterId = await character();
    const command = await reviewed(owner.token, characterId, templateId);
    await ok(owner.token, 'POST', builds(characterId, 'apply'), command);
    await ok(owner.token, 'DELETE', `${library}/build-templates/${templateId}`);

    const again = await ok<Applied>(owner.token, 'POST', builds(characterId, 'apply'), command);
    expect(again.replayed).toBe(true);
    expect((await send(owner.token, characterId, command)).status).toBe('applied');
    expect(await batch(command.applicationId)).toEqual([
      'character:update',
      'character_build_application:insert',
    ]);
  });

  it('does not acknowledge a replay after the locked character enters the recycle bin', async () => {
    const { owner, template, character } = await setup();
    const { id: templateId } = await template(strength(11));
    const characterId = await character();
    const command = await reviewed(owner.token, characterId, templateId);
    expect((await send(owner.token, characterId, command)).status).toBe('applied');
    const response = await duringCharacterUpdate(
      characterId,
      { deletedAt: new Date(), deletedBy: owner.userId },
      () => send(owner.token, characterId, command),
    );
    expect(response.status).toBe('unauthorized');
  });

  it('accepts an offline-edited template by its content, not its revision', async () => {
    const { owner, library, template, character } = await setup();
    const { id: templateId } = await template(strength(11));
    const characterId = await character();
    const beforeEdit = await reviewed(owner.token, characterId, templateId);
    await ok(owner.token, 'PATCH', `${library}/build-templates/${templateId}`, {
      description: 'Edited offline.',
    });
    const outdated = await send(owner.token, characterId, beforeEdit);
    expect(outdated.status).toBe('rejected');

    // The offline client reviewed this content while still holding the old revision.
    const command = await reviewed(owner.token, characterId, templateId);
    command.review.templateRevision = beforeEdit.review.templateRevision;
    const applied = await send(owner.token, characterId, command);
    expect(applied.status, applied.reason).toBe('applied');
  });

  it('refuses forged prices, foreign characters, other choices and missing definitions', async () => {
    const { owner, campaignId, library, skill, template, character, swim } = await setup();
    const { id: templateId } = await template(strength(11), swim);
    const characterId = await character();
    const command = await reviewed(owner.token, characterId, templateId);
    const apply = (body: unknown, token = owner.token, id = characterId) =>
      call(token, 'POST', builds(id, 'apply'), body);

    // Internally consistent, but cheaper than the server's price.
    const [first, ...rest] = command.review.changes;
    if (!first) throw new Error('no change');
    const forged = {
      ...command,
      review: {
        ...command.review,
        changes: [{ ...first, delta: first.delta - 1 }, ...rest],
        after: { ...command.review.after, total: command.review.after.total - 1 },
      },
    };
    expect((await apply(forged)).status).toBe(409);
    expect((await send(owner.token, characterId, forged)).status).toBe('rejected');

    // A review never moves to another character.
    expect((await apply(command, owner.token, await character())).status).toBe(400);

    // Members read the sheet but cannot build it; strangers see nothing.
    const member = await createTestActor('apply-member');
    await ok(owner.token, 'POST', `/campaigns/${campaignId}/members`, { email: member.email });
    expect((await apply(command, member.token)).status).toBe(403);
    expect((await send(member.token, characterId, command)).status).toBe('unauthorized');
    const stranger = await createTestActor('apply-stranger');
    expect(
      (
        await call(stranger.token, 'POST', builds(characterId, 'preview'), {
          applicationId: command.applicationId,
          templateId,
          answers,
        })
      ).status,
    ).toBe(403);

    // Choices other than the reviewed ones.
    expect((await apply({ ...command, answers: { ...answers, mode: 'combine' } })).status).toBe(
      409,
    );

    await ok(owner.token, 'DELETE', `${library}/skills/${skill.id}`);
    const missing = await apply(command);
    expect(missing.status, missing.text).toBe(409);
    await expectUntouched(owner.token, characterId, command.applicationId);
  });

  it('refuses a reduction once points were earned, including while waiting for the lock', async () => {
    const { owner, template, character } = await setup();
    const { id: templateId } = await template(strength(9));
    const characterId = await character();
    const command = await reviewed(owner.token, characterId, templateId);
    expect(command.stillBeingCreated).toBe(true);

    const applying = await duringCharacterUpdate(characterId, { earnedPoints: 1 }, () =>
      call(owner.token, 'POST', builds(characterId, 'apply'), command),
    );
    expect(applying.status).toBe(409);
    await expectUntouched(owner.token, characterId, command.applicationId);
    const review = await ok<BuildReviewV1>(owner.token, 'POST', builds(characterId, 'preview'), {
      applicationId: crypto.randomUUID(),
      templateId,
      answers,
    });
    expect(review.state).toBe('blocked');
  });

  it('keeps receipts in shared history from non-editors and GM-only templates from players', async () => {
    const { owner, campaignId, library, template, character } = await setup();
    await ok(owner.token, 'PATCH', `/campaigns/${campaignId}`, { shareCharacterSheets: true });
    const player = await createTestActor('apply-player');
    await ok(owner.token, 'POST', `/campaigns/${campaignId}/members`, { email: player.email });
    const own = (await ok(player.token, 'POST', '/characters', { name: 'Ilse', campaignId })).id;
    const { id: templateId } = await template(strength(11));
    const apply = async (token: string, characterId: string) =>
      ok(
        token,
        'POST',
        builds(characterId, 'apply'),
        await reviewed(token, characterId, templateId),
      );
    const gmCharacter = await character();
    await apply(owner.token, gmCharacter);
    await apply(player.token, own);

    const receipt = async (token: string, characterId: string) => {
      const events = await ok<{ entityClass: string; summary: string; newRow: object }[]>(
        token,
        'GET',
        `/characters/${characterId}/history?detail=1`,
      );
      return events.find((event) => event.entityClass === 'character_build_application');
    };
    const shown = { summary: expect.stringContaining('Harbor Runner') };
    const hidden = { summary: 'Applied a build template' };

    expect(await receipt(owner.token, gmCharacter)).toMatchObject(shown);
    expect(await receipt(player.token, own)).toMatchObject(shown);
    const seen = await receipt(player.token, gmCharacter);
    expect(seen).toMatchObject(hidden);
    expect(seen?.newRow).not.toHaveProperty('receipt');

    // Restriction outlives the template.
    await ok(owner.token, 'PATCH', `${library}/build-templates/${templateId}`, {
      restricted: true,
    });
    expect(await receipt(player.token, own)).toMatchObject(hidden);
    await ok(owner.token, 'DELETE', `${library}/build-templates/${templateId}`);
    const later = await receipt(player.token, own);
    expect(later).toMatchObject(hidden);
    expect(JSON.stringify(later)).not.toContain('Harbor Runner');
    expect(await receipt(owner.token, gmCharacter)).toMatchObject(shown);
  });

  it('limits GM-only decisions on a public plan to the current GM, even after transfer', async () => {
    const { owner, campaignId, library, skill, template, swim } = await setup();
    const campaign = `/campaigns/${campaignId}`;
    const player = await createTestActor('apply-keeper');
    await ok(owner.token, 'PATCH', campaign, { allowGmCharacterEditing: true });
    await ok(owner.token, 'POST', `${campaign}/members`, { email: player.email });
    const { id } = await ok(player.token, 'POST', '/characters', { name: 'Ilse', campaignId });
    await ok(player.token, 'POST', `/characters/${id}/skills`, {
      name: 'Swimming',
      attribute: 'HT',
      difficulty: 'E',
      points: 1,
    });
    const secret = 'Invitation from the guildmaster';
    await ok(owner.token, 'PATCH', `${library}/skills/${skill.id}`, {
      restricted: true,
      prerequisites: secret,
    });
    const { id: templateId } = await template(strength(11), swim);
    const command = await reviewed(owner.token, id, templateId, {
      ...answers,
      decisions: [
        { id: 'keep', nodeId: 'swim', action: 'select', pick: { resolution: 'keep_mine' } },
      ],
    });
    await ok(owner.token, 'POST', builds(id, 'apply'), command);
    const history = async (token: string, path = `/characters/${id}/history?detail=1`) =>
      JSON.stringify(await ok<unknown>(token, 'GET', path));
    expect(await history(owner.token)).toContain(secret);
    expect(await history(player.token)).not.toContain(secret);
    expect((await sheet(player.token, id)).st).toBe(11);

    await ok(owner.token, 'POST', `${campaign}/transfer`, { newOwnerId: player.userId });
    await ok(player.token, 'PATCH', `${campaign}/members/${owner.userId}`, { role: 'manager' });
    expect(await history(player.token)).toContain(secret);
    expect(await history(owner.token)).not.toContain(secret);
    const rollup = `${campaign}/history?scope=character&detail=1`;
    expect(await history(owner.token, rollup)).not.toContain(secret);
    expect(await history(player.token, rollup)).toContain(secret);
  });

  it('keeps decisions from a new campaign editor without access to the original library', async () => {
    const { owner, character, template } = await setup();
    const { id: templateId } = await template(strength(11));
    const characterId = await character();
    const command = await reviewed(owner.token, characterId, templateId);
    await ok(owner.token, 'POST', builds(characterId, 'apply'), command);

    const gm = await createTestActor('apply-next-gm');
    const destination = await ok(gm.token, 'POST', '/campaigns', {
      name: 'Next campaign',
      allowGmCharacterEditing: true,
    });
    await ok(gm.token, 'POST', `/campaigns/${destination.id}/members`, { email: owner.email });
    await ok(owner.token, 'PATCH', `/characters/${characterId}`, { campaignId: destination.id });
    expect((await sheet(gm.token, characterId)).st).toBe(11);
    for (const path of [
      `/characters/${characterId}/history?detail=1`,
      `/characters/${characterId}/history`,
    ]) {
      const history = await ok<{ entityClass: string; summary: string }[]>(gm.token, 'GET', path);
      const event = history.find((row) => row.entityClass === 'character_build_application');
      expect(event?.summary).toBe('Applied a build template');
      expect(JSON.stringify(event)).not.toContain('Harbor Runner');
      expect(JSON.stringify(event)).not.toContain('decisions');
    }

    // The original actor may still retry without applying anything in the new campaign.
    const retry = await ok<Applied>(owner.token, 'POST', builds(characterId, 'apply'), command);
    expect(retry.replayed).toBe(true);
    expect(retry.character.st).toBe(11);
    expect((await send(gm.token, characterId, command)).status).toBe('rejected');
  });

  it('rolls back earlier writes when a later one fails', async () => {
    const { owner, template, character, swim } = await setup();
    const { id: templateId } = await template(strength(11), swim);
    const characterId = await character();
    const command = await reviewed(owner.token, characterId, templateId);
    // Another sheet already holds the ID reserved for the new skill.
    const other = await character();
    await ok(owner.token, 'POST', '/sync/operations', {
      operations: [
        {
          clientOpId: crypto.randomUUID(),
          entityClass: 'character_skill',
          entityId: buildChildId(command.applicationId)('swim'),
          command: 'create',
          parentId: other,
          attemptedValue: { name: 'Occupied', attribute: 'DX', difficulty: 'E' },
          createdAt: new Date().toISOString(),
        },
      ],
    });

    expect((await send(owner.token, characterId, command)).status).toBe('conflict');
    await expectUntouched(owner.token, characterId, command.applicationId);
  });
});
