/**
 * Characterization tests for src/server/routes/campaignLibrary.ts
 * (per-campaign trait/skill/spell/item library CRUD + YAML import/export).
 *
 * These pin CURRENT behavior ahead of a refactor — not a spec for what the
 * routes "should" do.
 *
 * Requires a running Postgres test DB configured by ../testConfig.ts.
 */

import { describe, expect, it } from 'bun:test';
import { and, eq, sql } from 'drizzle-orm';
import { stringify } from 'yaml';
import { fixedCalculation } from '../../shared/domain/calculation.ts';
import type { SyncCursorResponse } from '../../shared/schemas/sync.ts';
import { SYNC_PROTOCOL_HEADER, SYNC_PROTOCOL_VERSION } from '../../shared/syncProtocol.ts';
import { parseLibraryYaml } from '../../shared/yaml/library.ts';
import { createApp } from '../app.ts';
import { withAudit } from '../db/auditContext.ts';
import { getDb } from '../db/client.ts';
import { campaignMemberships, campaigns } from '../db/schema.ts';
import { configureIntegrationTestEnvironment, integrationTestConfig } from '../testConfig.ts';
import { createTestActor } from '../testFixtures.ts';

configureIntegrationTestEnvironment();

const app = createApp(integrationTestConfig);

function bearer(token: string) {
  return {
    Authorization: `Bearer ${token}`,
    [SYNC_PROTOCOL_HEADER]: String(SYNC_PROTOCOL_VERSION),
  };
}

function jsonHeaders(token: string) {
  return { ...bearer(token), 'content-type': 'application/json' };
}

async function registerUser(suffix: string) {
  return createTestActor(suffix);
}

async function createCampaign(
  accessToken: string,
  overrides: Record<string, unknown> = {},
): Promise<Record<string, unknown>> {
  const res = await app.request('/api/v1/campaigns', {
    method: 'POST',
    headers: jsonHeaders(accessToken),
    body: JSON.stringify({ name: `Camp ${Date.now()}-${Math.random()}`, ...overrides }),
  });
  return (await res.json()) as Record<string, unknown>;
}

async function addMember(ownerToken: string, campaignId: string, email: string, role?: 'manager') {
  const res = await app.request(`/api/v1/campaigns/${campaignId}/members`, {
    method: 'POST',
    headers: jsonHeaders(ownerToken),
    body: JSON.stringify({ email }),
  });
  expect(res.status).toBe(200);
  const body = (await res.json()) as { members: { userId: string; email: string }[] };
  const member = body.members.find((candidate) => candidate.email === email);
  if (!member) throw new Error('member not found after add');
  if (role) {
    const promoteRes = await app.request(
      `/api/v1/campaigns/${campaignId}/members/${member.userId}`,
      {
        method: 'PATCH',
        headers: jsonHeaders(ownerToken),
        body: JSON.stringify({ role }),
      },
    );
    expect(promoteRes.status).toBe(200);
  }
  return member.userId;
}

async function createTrait(
  accessToken: string,
  campaignId: string,
  overrides: Record<string, unknown> = {},
) {
  const res = await app.request(`/api/v1/campaigns/${campaignId}/library/traits`, {
    method: 'POST',
    headers: jsonHeaders(accessToken),
    body: JSON.stringify({
      kind: 'advantage',
      name: `Trait ${Date.now()}-${Math.random()}`,
      ...overrides,
    }),
  });
  return { res, body: (await res.json()) as Record<string, unknown> };
}

it.each(['create', 'patch', 'delete', 'printed entries', 'YAML replace'] as const)(
  'rechecks library ownership after waiting for a transfer: %s',
  async (operation) => {
    const owner = await registerUser('library-lock-owner');
    const successor = await registerUser('library-lock-successor');
    const campaign = await createCampaign(owner.accessToken);
    const id = String(campaign.id);
    await addMember(owner.accessToken, id, successor.email);
    const libraryPath = `/api/v1/campaigns/${id}/library`;
    const initial = await app.request(`${libraryPath}/maneuvers`, {
      method: 'POST',
      headers: jsonHeaders(owner.accessToken),
      body: JSON.stringify({ name: 'Lamp Watch', restricted: true }),
    });
    expect(initial.status).toBe(201);
    const guarded = (await initial.json()) as { id: string; revision: number };

    const [method, suffix, body] = (
      {
        create: ['POST', '/maneuvers', { name: 'Unwanted' }],
        patch: ['PATCH', `/maneuvers/${guarded.id}`, { name: 'Changed' }],
        delete: ['DELETE', `/maneuvers/${guarded.id}`, undefined],
        'printed entries': [
          'POST',
          '/entries',
          { entries: [{ section: 'maneuvers', text: 'Name: Unwanted' }] },
        ],
        'YAML replace': [
          'POST',
          '/import',
          { yaml: 'version: 16\nlibrary:\n  maneuvers: []', mode: 'replace' },
        ],
      } as const
    )[operation];

    const ready = Promise.withResolvers<number>();
    const release = Promise.withResolvers<void>();
    const transfer = withAudit(owner.userId, undefined, async (tx) => {
      await tx.update(campaigns).set({ ownerId: successor.userId }).where(eq(campaigns.id, id));
      for (const [userId, role] of [
        [owner.userId, 'member'],
        [successor.userId, 'owner'],
      ] as const)
        await tx
          .update(campaignMemberships)
          .set({ role })
          .where(
            and(eq(campaignMemberships.campaignId, id), eq(campaignMemberships.userId, userId)),
          );
      const pid = await tx.execute<{ pid: number }>(sql`SELECT pg_backend_pid() AS pid`);
      ready.resolve(Number(pid.rows[0]?.pid));
      await release.promise;
    });
    void transfer.catch(ready.reject);
    const pid = await ready.promise;
    const racing = app.request(`${libraryPath}${suffix}`, {
      method,
      headers: jsonHeaders(owner.accessToken),
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    let blocked = false;
    try {
      // Wait for PostgreSQL to see the blocked request, not for an assumed request duration.
      const deadline = performance.now() + 2000;
      while (!blocked && performance.now() < deadline) {
        const result = await getDb().execute(sql`SELECT EXISTS (
          SELECT 1 FROM pg_stat_activity WHERE ${pid} = ANY(pg_blocking_pids(pid))
        ) AS blocked`);
        blocked = result.rows[0]?.blocked === true;
      }
    } finally {
      release.resolve();
      await transfer;
    }
    const response = await racing;
    expect(blocked).toBe(true);
    expect(response.status).toBe(403);
    const visible = await app.request(`${libraryPath}?section=maneuvers`, {
      headers: bearer(successor.accessToken),
    });
    expect(await visible.json()).toMatchObject({
      maneuvers: [expect.objectContaining({ ...guarded, name: 'Lamp Watch', restricted: true })],
    });
  },
);

it('round-trips scoped maneuver editions without exposing restricted ones or pruning omitted ones', async () => {
  const owner = await registerUser('maneuver-library-owner');
  const manager = await registerUser('maneuver-library-manager');
  const origin = await createCampaign(owner.accessToken);
  const target = await createCampaign(owner.accessToken);
  const sourcePath = `/api/v1/campaigns/${origin.id}/library`;
  const targetPath = `/api/v1/campaigns/${target.id}/library`;
  await addMember(owner.accessToken, String(origin.id), manager.email, 'manager');

  const request = (url: string, method: string, body?: unknown, token = owner.accessToken) =>
    app.request(url, {
      method,
      headers: jsonHeaders(token),
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
  const bookRes = await request(`${sourcePath}/sources`, 'POST', {
    name: 'Training Notes',
    abbreviation: 'TN',
    edition: 'Test edition',
  });
  expect(bookRes.status).toBe(201);
  const book = (await bookRes.json()) as { id: string };
  const entry = {
    name: 'Lamp Ward',
    sourceId: book.id,
    sourceLocator: '12',
    mechanics: { movement: { allowance: 'step' }, defense: { unavailable: ['parry'] } },
    procedures: [{ phase: 'declaration', operation: 'choose', guidance: 'Name a lantern.' }],
    variants: [
      { key: 'stationary', name: 'Stationary', mechanics: { movement: { allowance: 'none' } } },
    ],
  };
  expect((await request(`${targetPath}/maneuvers`, 'POST', entry)).status).toBe(400);
  expect(
    (await request(`${sourcePath}/maneuvers`, 'POST', entry, manager.accessToken)).status,
  ).toBe(403);
  const added = await request(`${sourcePath}/maneuvers`, 'POST', entry);
  expect(added.status).toBe(201);
  const created = (await added.json()) as { id: string };
  const restricted = await request(`${sourcePath}/maneuvers/${created.id}`, 'PATCH', {
    restricted: true,
  });
  expect(restricted.status).toBe(200);
  expect(await restricted.json()).toMatchObject({ ...entry, restricted: true });

  const memberList = await request(
    `${sourcePath}?section=maneuvers`,
    'GET',
    undefined,
    manager.accessToken,
  );
  expect(await memberList.json()).toMatchObject({ maneuvers: [] });
  const exportPath = `${sourcePath}/export?sourceIds=${encodeURIComponent(JSON.stringify([book.id]))}`;
  const memberExport = await request(exportPath, 'GET', undefined, manager.accessToken);
  expect(parseLibraryYaml(await memberExport.text()).library.maneuvers).toEqual([]);

  const historyPath = `/api/v1/campaigns/${origin.id}/history?detail=1`;
  const memberHistory = await request(historyPath, 'GET', undefined, manager.accessToken);
  expect(await memberHistory.json()).not.toContainEqual(
    expect.objectContaining({ entityId: created.id }),
  );
  const ownerHistory = await request(historyPath, 'GET');
  expect(await ownerHistory.json()).toContainEqual(
    expect.objectContaining({
      entityClass: 'campaign_library_maneuver',
      entityId: created.id,
      op: 'insert',
      summary: 'Added library maneuver Lamp Ward',
    }),
  );

  const ownerExport = await request(exportPath, 'GET');
  const yaml = await ownerExport.text();
  expect(parseLibraryYaml(yaml).library.maneuvers?.[0]).toMatchObject({
    sourceLocator: entry.sourceLocator,
    mechanics: entry.mechanics,
    procedures: entry.procedures,
    variants: entry.variants,
    restricted: true,
  });
  expect(yaml).not.toContain(book.id);
  expect((await request(`${sourcePath}/maneuvers/${created.id}`, 'DELETE')).status).toBe(204);
  const historyAfterDelete = await request(historyPath, 'GET', undefined, manager.accessToken);
  expect(await historyAfterDelete.json()).not.toContainEqual(
    expect.objectContaining({ entityId: created.id }),
  );

  const imported = await request(`${targetPath}/import`, 'POST', { yaml, mode: 'merge' });
  expect(imported.status).toBe(200);
  expect(await imported.json()).toMatchObject({ maneuvers: { created: 1 } });

  const older = await request(`${targetPath}/import`, 'POST', {
    yaml: stringify({ version: 15, library: {} }),
    mode: 'replace',
  });
  expect(older.status).toBe(200);
  const list = (await (await request(targetPath, 'GET')).json()) as {
    sources: { id: string; name: string }[];
    maneuvers: { sourceId: string }[];
  };
  const newBookId = list.sources.find(({ name }) => name === 'Training Notes')?.id;
  expect(newBookId).toBeDefined();
  expect(newBookId).not.toBe(book.id);
  expect(list.maneuvers).toEqual([
    expect.objectContaining({ ...entry, restricted: true, sourceId: newBookId }),
  ]);

  const cleared = await request(`${targetPath}/import`, 'POST', {
    yaml: stringify({ version: 16, library: { maneuvers: [] } }),
    mode: 'replace',
  });
  expect(cleared.status).toBe(200);
  expect(await cleared.json()).toMatchObject({ maneuvers: { deleted: 1 } });
});

it('keeps restricted entries GM-only and replaces only selected sourcebooks', async () => {
  const owner = await registerUser('scoped-owner');
  const member = await registerUser('scoped-member');
  const campaign = await createCampaign(owner.accessToken);
  const id = String(campaign.id);
  await addMember(owner.accessToken, id, member.email);
  const base = `/api/v1/campaigns/${id}/library`;
  const sourceIds = new Map<string, string>();
  for (const key of ['alpha-book', 'beta-book', 'empty-book']) {
    const response = await app.request(`${base}/sources`, {
      method: 'POST',
      headers: jsonHeaders(owner.accessToken),
      body: JSON.stringify({ name: key, abbreviation: key, priority: 100 }),
    });
    expect(response.status).toBe(201);
    sourceIds.set(key, ((await response.json()) as { id: string }).id);
  }
  const secret = await createTrait(owner.accessToken, id, {
    name: 'Secret Alpha',
    sourceId: sourceIds.get('alpha-book'),
    restricted: true,
  });
  expect(secret.res.status).toBe(201);
  expect(
    (
      await createTrait(owner.accessToken, id, {
        name: 'Public Beta',
        sourceId: sourceIds.get('beta-book'),
      })
    ).res.status,
  ).toBe(201);

  const memberList = await app.request(base, { headers: bearer(member.accessToken) });
  expect(JSON.stringify(await memberList.json())).not.toContain('Secret Alpha');
  const ownerList = await app.request(base, { headers: bearer(owner.accessToken) });
  expect(JSON.stringify(await ownerList.json())).toContain('Secret Alpha');
  const memberExport = await app.request(`${base}/export`, { headers: bearer(member.accessToken) });
  expect(await memberExport.text()).not.toContain('Secret Alpha');
  const ownerExport = await app.request(
    `${base}/export?sourceIds=${encodeURIComponent(JSON.stringify([sourceIds.get('alpha-book')]))}`,
    {
      headers: bearer(owner.accessToken),
    },
  );
  expect(ownerExport.status).toBe(200);
  const scopedYaml = await ownerExport.text();
  expect(scopedYaml).toContain('Secret Alpha');
  expect(scopedYaml).not.toContain('Public Beta');
  expect(scopedYaml).toContain('sourceKeys:');
  const emptyExport = await app.request(
    `${base}/export?sourceIds=${encodeURIComponent(JSON.stringify([sourceIds.get('empty-book')]))}`,
    { headers: bearer(owner.accessToken) },
  );
  expect(emptyExport.status).toBe(200);
  const emptyYaml = await emptyExport.text();
  expect(emptyYaml).toContain('empty-book');
  expect(emptyYaml).toContain('traits: []');

  const cursor = await app.request('/api/v1/sync/cursor', {
    method: 'POST',
    headers: jsonHeaders(member.accessToken),
    body: JSON.stringify({
      cursors: [{ entityClass: 'campaign_library_trait', sinceRevision: 0 }],
    }),
  });
  expect(cursor.status).toBe(200);
  const changes = (await cursor.json()) as SyncCursorResponse;
  expect(changes.changes.find((change) => change.entityId === secret.body.id)?.command).toBe(
    'delete',
  );
  expect(JSON.stringify(changes)).not.toContain('Secret Alpha');
  const history = await app.request(`/api/v1/campaigns/${id}/history?detail=true`, {
    headers: bearer(member.accessToken),
  });
  expect(history.status).toBe(200);
  expect(JSON.stringify(await history.json())).not.toContain('Secret Alpha');

  expect(
    (
      await createTrait(owner.accessToken, id, {
        name: 'Extra Alpha',
        sourceId: sourceIds.get('alpha-book'),
      })
    ).res.status,
  ).toBe(201);
  expect(
    (
      await createTrait(owner.accessToken, id, {
        name: 'Extra Beta',
        sourceId: sourceIds.get('beta-book'),
      })
    ).res.status,
  ).toBe(201);
  const imported = await app.request(`${base}/import`, {
    method: 'POST',
    headers: jsonHeaders(owner.accessToken),
    body: JSON.stringify({ yaml: scopedYaml, mode: 'replace' }),
  });
  expect(imported.status).toBe(200);
  const after = await app.request(base, { headers: bearer(owner.accessToken) });
  const names = ((await after.json()) as { traits: { name: string }[] }).traits.map(
    (row) => row.name,
  );
  expect(names).toContain('Secret Alpha');
  expect(names).toContain('Extra Beta');
  expect(names).not.toContain('Extra Alpha');
  const withoutFlag = scopedYaml.replace(/\n\s+restricted: true/g, '');
  const legacyReimport = await app.request(`${base}/import`, {
    method: 'POST',
    headers: jsonHeaders(owner.accessToken),
    body: JSON.stringify({ yaml: withoutFlag, mode: 'merge' }),
  });
  expect(legacyReimport.status).toBe(200);
  const finalList = await app.request(base, { headers: bearer(owner.accessToken) });
  const finalTraits = (
    (await finalList.json()) as { traits: { name: string; restricted: boolean }[] }
  ).traits;
  expect(finalTraits.find((row) => row.name === 'Secret Alpha')?.restricted).toBe(true);

  const fullExport = await app.request(`${base}/export`, { headers: bearer(owner.accessToken) });
  const fullYaml = await fullExport.text();
  await createTrait(owner.accessToken, id, {
    name: 'Keep Alpha',
    sourceId: sourceIds.get('alpha-book'),
  });
  await createTrait(owner.accessToken, id, {
    name: 'Remove Beta',
    sourceId: sourceIds.get('beta-book'),
  });
  const selectedImport = await app.request(`${base}/import`, {
    method: 'POST',
    headers: jsonHeaders(owner.accessToken),
    body: JSON.stringify({ yaml: fullYaml, sourceKeys: ['beta-book: beta-book'], mode: 'replace' }),
  });
  expect(selectedImport.status).toBe(200);
  const selectedList = await app.request(base, { headers: bearer(owner.accessToken) });
  const selectedNames = ((await selectedList.json()) as { traits: { name: string }[] }).traits.map(
    (row) => row.name,
  );
  expect(selectedNames).toContain('Keep Alpha');
  expect(selectedNames).not.toContain('Remove Beta');
});

// ===================== CRUD =====================

it('membership and role changes advance the campaign projection cursor', async () => {
  const owner = await registerUser('membership-cursor-owner');
  const member = await registerUser('membership-cursor-member');
  const campaign = await createCampaign(owner.accessToken);
  let revision = Number(campaign.revision);
  const assertAdvanced = async () => {
    const response = await app.request('/api/v1/sync/cursor', {
      method: 'POST',
      headers: jsonHeaders(owner.accessToken),
      body: JSON.stringify({
        cursors: [{ entityClass: 'campaign', sinceRevision: revision }],
      }),
    });
    const body = (await response.json()) as SyncCursorResponse;
    const changed = body.changes.find((change) => change.entityId === campaign.id);
    expect(changed).toBeTruthy();
    revision = changed?.revision ?? revision;
  };

  const memberId = await addMember(owner.accessToken, String(campaign.id), member.email);
  await assertAdvanced();
  const promoted = await app.request(`/api/v1/campaigns/${campaign.id}/members/${memberId}`, {
    method: 'PATCH',
    headers: jsonHeaders(owner.accessToken),
    body: JSON.stringify({ role: 'manager' }),
  });
  expect(promoted.status).toBe(200);
  await assertAdvanced();
  const removed = await app.request(`/api/v1/campaigns/${campaign.id}/members/${memberId}`, {
    method: 'DELETE',
    headers: bearer(owner.accessToken),
  });
  expect(removed.status).toBe(204);
  await assertAdvanced();
});

it.each([
  'traits',
  'skills',
  'spells',
  'items',
  'languages',
  'techniques',
  'styles',
  'enchantments',
  'sources',
  'modifiers',
  'maneuvers',
])(
  '%s CRUD and YAML import advance the campaign HTTP cursor without any owned copies',
  async (kind) => {
    const owner = await registerUser(`cursor-${kind}`);
    const campaign = await createCampaign(owner.accessToken);
    const path = `/api/v1/campaigns/${campaign.id}/library`;
    const initialHistory = (await (
      await app.request(`/api/v1/campaigns/${campaign.id}/history`, {
        headers: jsonHeaders(owner.accessToken),
      })
    ).json()) as { entityClass: string; op: string }[];
    const initialLibraryEvents = initialHistory.filter((event) =>
      event.entityClass.startsWith('campaign_library_'),
    ).length;
    const request = (url: string, body?: unknown, method = 'POST') =>
      app.request(url, {
        method,
        headers: jsonHeaders(owner.accessToken),
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });
    let revision = 0;
    const assertAdvanced = async () => {
      const result = (await (
        await request('/api/v1/sync/cursor', {
          cursors: [{ entityClass: 'campaign', sinceRevision: revision }],
        })
      ).json()) as SyncCursorResponse;
      const row = result.changes.find((change) => change.entityId === campaign.id);
      if (!row) throw new Error('Library change did not advance campaign cursor');
      expect(row.revision).toBeGreaterThan(revision);
      revision = result.nextCursor.campaign ?? row.revision;
    };
    await assertAdvanced();
    expect(
      (await request(`/api/v1/campaigns/${campaign.id}`, { name: 'Real campaign edit' }, 'PATCH'))
        .status,
    ).toBe(200);
    const createdResponse = await request(`${path}/${kind}`, {
      name: 'Cursor source',
      ...(kind === 'traits' ? { kind: 'advantage' } : {}),
      ...(kind === 'skills' ? { attribute: 'DX', difficulty: 'A' } : {}),
      ...(kind === 'techniques' ? { defaultSkillName: 'Fencing' } : {}),
      ...(kind === 'sources' ? { abbreviation: 'CS' } : {}),
      ...(kind === 'modifiers'
        ? {
            category: 'enhancement',
            costType: 'percent',
            calculation: fixedCalculation({ modifier: { value: 10, unit: 'percentage' } }),
            applicability: { universal: true, traitKinds: [], traitTags: [], traits: [] },
          }
        : {}),
    });
    expect(createdResponse.status).toBe(201);
    const created = (await createdResponse.json()) as { id: string };
    await assertAdvanced();
    expect(
      (await request(`${path}/${kind}/${created.id}`, { name: 'Updated source' }, 'PATCH')).status,
    ).toBe(200);
    await assertAdvanced();
    expect((await request(`${path}/${kind}/${created.id}`, undefined, 'DELETE')).status).toBe(204);
    await assertAdvanced();
    expect(
      (
        await request(`${path}/import`, {
          yaml: JSON.stringify({ version: 6, library: { traits: [], skills: [], items: [] } }),
          mode: 'merge',
        })
      ).status,
    ).toBe(200);
    await assertAdvanced();
    const history = (await (
      await request(`/api/v1/campaigns/${campaign.id}/history`, undefined, 'GET')
    ).json()) as { entityClass: string; op: string }[];
    expect(
      history.filter((event) => event.entityClass === 'campaign' && event.op === 'update'),
    ).toHaveLength(1);
    expect(
      history.filter((event) => event.entityClass.startsWith('campaign_library_')),
    ).toHaveLength(initialLibraryEvents + 3);
    const firstPage = (await (
      await request(`/api/v1/campaigns/${campaign.id}/history?limit=1`, undefined, 'GET')
    ).json()) as { entityClass: string; op: string }[];
    expect(firstPage[0]?.entityClass).toMatch(/^campaign_library_/);
    expect(firstPage[0]?.op).toBe('delete');
  },
);

describe('library trait CRUD', () => {
  it('POST creates with basePoints defaulting to 0; PATCH updates; DELETE removes', async () => {
    const owner = await registerUser('trait-crud');
    const campaign = await createCampaign(owner.accessToken);
    const { res: createRes, body: created } = await createTrait(
      owner.accessToken,
      campaign.id as string,
      { name: 'Toughness' },
    );
    expect(createRes.status).toBe(201);
    expect(created.basePoints).toBe(0);

    const patchRes = await app.request(
      `/api/v1/campaigns/${campaign.id}/library/traits/${created.id}`,
      {
        method: 'PATCH',
        headers: jsonHeaders(owner.accessToken),
        body: JSON.stringify({ basePoints: 10 }),
      },
    );
    expect(patchRes.status).toBe(200);
    const patched = (await patchRes.json()) as Record<string, unknown>;
    expect(patched.basePoints).toBe(10);

    const delRes = await app.request(
      `/api/v1/campaigns/${campaign.id}/library/traits/${created.id}`,
      { method: 'DELETE', headers: bearer(owner.accessToken) },
    );
    expect(delRes.status).toBe(204);
  });
});

describe('library source and modifier CRUD authorization', () => {
  it('uses source UUIDs for live links while YAML imports translate nested references to target UUIDs', async () => {
    const owner = await registerUser('sourcebook-uuid-links');
    const first = await createCampaign(owner.accessToken);
    const second = await createCampaign(owner.accessToken);
    const firstBase = `/api/v1/campaigns/${first.id}/library`;
    const secondBase = `/api/v1/campaigns/${second.id}/library`;
    const createSource = async (
      base: string,
      name: string,
      abbreviation: string,
      edition = '4th Edition',
    ) => {
      const response = await app.request(`${base}/sources`, {
        method: 'POST',
        headers: jsonHeaders(owner.accessToken),
        body: JSON.stringify({ name, abbreviation, edition, priority: 20 }),
      });
      expect(response.status).toBe(201);
      return (await response.json()) as { id: string; name: string; abbreviation: string };
    };
    const source = await createSource(firstBase, 'Rules of the Road', 'RR');

    const trait = await createTrait(owner.accessToken, String(first.id), {
      name: 'Roadwise',
      key: 'roadwise',
      sourceId: source.id,
    });
    expect(trait.res.status).toBe(201);
    const modifierResponse = await app.request(`${firstBase}/modifiers`, {
      method: 'POST',
      headers: jsonHeaders(owner.accessToken),
      body: JSON.stringify({
        name: 'Roadwise discount',
        key: 'roadwise-discount',
        sourceId: source.id,
        category: 'enhancement',
        costType: 'percent',
        calculation: fixedCalculation({ modifier: { value: 10, unit: 'percentage' } }),
        applicability: {
          universal: false,
          traitKinds: [],
          traitTags: [],
          traits: [{ section: 'traits', key: 'roadwise', sourceId: source.id, kind: 'advantage' }],
        },
      }),
    });
    expect(modifierResponse.status).toBe(201);

    const renamed = await app.request(`${firstBase}/sources/${source.id}`, {
      method: 'PATCH',
      headers: jsonHeaders(owner.accessToken),
      body: JSON.stringify({ name: 'Road Rules', abbreviation: 'RDR', edition: 'Revised' }),
    });
    expect(renamed.status).toBe(200);
    const live = (await (
      await app.request(firstBase, { headers: bearer(owner.accessToken) })
    ).json()) as {
      traits: Array<Record<string, unknown>>;
      modifiers: Array<{
        sourceId: string;
        applicability: { traits: Array<{ sourceId: string }> };
      }>;
    };
    expect(live.traits.find((row) => row.name === 'Roadwise')).toMatchObject({
      sourceId: source.id,
    });
    expect(live.modifiers[0]).toMatchObject({
      sourceId: source.id,
      applicability: { traits: [{ sourceId: source.id }] },
    });

    const exported = await app.request(`${firstBase}/export`, {
      headers: bearer(owner.accessToken),
    });
    expect(exported.status).toBe(200);
    const imported = await app.request(`${secondBase}/import`, {
      method: 'POST',
      headers: jsonHeaders(owner.accessToken),
      body: JSON.stringify({ yaml: await exported.text(), mode: 'merge' }),
    });
    expect(imported.status).toBe(200);
    const target = (await (
      await app.request(secondBase, { headers: bearer(owner.accessToken) })
    ).json()) as {
      sources: Array<{ id: string; name: string; abbreviation: string }>;
      traits: Array<Record<string, unknown>>;
      modifiers: Array<{
        sourceId: string;
        applicability: { traits: Array<{ sourceId: string }> };
      }>;
    };
    const targetSource = target.sources.find((row) => row.name === 'Road Rules');
    expect(targetSource).toBeDefined();
    expect(targetSource?.id).not.toBe(source.id);
    expect(target.traits.find((row) => row.name === 'Roadwise')).toMatchObject({
      sourceId: targetSource?.id,
    });
    expect(target.modifiers[0]).toMatchObject({
      sourceId: targetSource?.id,
      applicability: { traits: [{ sourceId: targetSource?.id }] },
    });
    expect(JSON.stringify(target)).not.toContain('sourceKey');
    const duplicateMetadata = await createSource(firstBase, 'Road Rules', 'RDR', 'Revised');
    expect(duplicateMetadata.id).not.toBe(source.id);
  });

  it('seeds common fourth-edition sources for each new campaign and lets the owner remove them', async () => {
    const owner = await registerUser('default-sources');
    const first = await createCampaign(owner.accessToken);
    const second = await createCampaign(owner.accessToken);
    const readSources = async (campaignId: string) => {
      const response = await app.request(
        `/api/v1/campaigns/${campaignId}/library?section=sources`,
        { headers: bearer(owner.accessToken) },
      );
      expect(response.status).toBe(200);
      return (
        (await response.json()) as {
          sources: {
            id: string;
            name: string;
            abbreviation: string;
            edition: string;
          }[];
        }
      ).sources;
    };
    const firstSources = await readSources(String(first.id));
    expect(firstSources).toHaveLength(16);
    expect(firstSources.map(({ abbreviation }) => abbreviation).sort()).toEqual(
      [
        'B',
        'M',
        'MA',
        'P',
        'F',
        'S',
        'LT',
        'HT',
        'UT',
        'BT',
        'T',
        'SE',
        'H',
        'SU',
        'PSI',
        'MC',
      ].sort(),
    );
    expect(firstSources).toContainEqual(
      expect.objectContaining({
        name: 'GURPS Basic Set, Fourth Edition Revised',
        abbreviation: 'B',
        edition: 'Fourth Edition Revised',
      }),
    );
    expect(
      firstSources.some(
        ({ name }) =>
          name === 'GURPS Basic Set: Characters' || name === 'GURPS Basic Set: Campaigns',
      ),
    ).toBe(false);
    expect(
      firstSources
        .filter(({ name }) => name !== 'GURPS Basic Set, Fourth Edition Revised')
        .every(({ edition }) => edition === '4th Edition'),
    ).toBe(true);
    const cursor = await app.request('/api/v1/sync/cursor', {
      method: 'POST',
      headers: jsonHeaders(owner.accessToken),
      body: JSON.stringify({
        cursors: [{ entityClass: 'campaign_library_source', sinceRevision: 0 }],
      }),
    });
    expect(cursor.status).toBe(200);
    const firstSourceIds = new Set(firstSources.map((source) => source.id));
    expect(
      ((await cursor.json()) as SyncCursorResponse).changes.filter((change) =>
        firstSourceIds.has(change.entityId),
      ),
    ).toHaveLength(16);
    const basic = firstSources.find(
      (source) => source.name === 'GURPS Basic Set, Fourth Edition Revised',
    );
    expect(basic).toBeDefined();
    const removed = await app.request(
      `/api/v1/campaigns/${first.id}/library/sources/${basic?.id}`,
      { method: 'DELETE', headers: bearer(owner.accessToken) },
    );
    expect(removed.status).toBe(204);
    expect((await readSources(String(first.id))).some((source) => source.id === basic?.id)).toBe(
      false,
    );
    expect(
      (await readSources(String(second.id))).find((source) => source.name === basic?.name),
    ).toMatchObject({ abbreviation: 'B', edition: 'Fourth Edition Revised' });
  });

  const modifierCreate = {
    name: 'Reliable',
    category: 'enhancement',
    costType: 'percent',
    calculation: fixedCalculation({ modifier: { value: 10, unit: 'percentage' } }),
    applicability: { universal: true, traitKinds: [], traitTags: [], traits: [] },
  };

  it.each([
    {
      section: 'sources',
      body: { name: 'Core Rules', abbreviation: 'CR', priority: 1 },
    },
    { section: 'modifiers', body: modifierCreate },
  ])('$section allows owner CRUD and denies member/manager writes', async ({ section, body }) => {
    const owner = await registerUser(`owner-${section}`);
    const member = await registerUser(`member-${section}`);
    const manager = await registerUser(`manager-${section}`);
    const campaign = await createCampaign(owner.accessToken);
    await addMember(owner.accessToken, String(campaign.id), member.email);
    await addMember(owner.accessToken, String(campaign.id), manager.email, 'manager');
    const collection = `/api/v1/campaigns/${campaign.id}/library/${section}`;
    const createdResponse = await app.request(collection, {
      method: 'POST',
      headers: jsonHeaders(owner.accessToken),
      body: JSON.stringify(body),
    });
    expect(createdResponse.status).toBe(201);
    const created = (await createdResponse.json()) as { id: string };
    expect(
      (
        await app.request(`/api/v1/campaigns/${campaign.id}/library?section=${section}`, {
          headers: jsonHeaders(member.accessToken),
        })
      ).status,
    ).toBe(200);
    for (const token of [member.accessToken, manager.accessToken]) {
      expect(
        (
          await app.request(collection, {
            method: 'POST',
            headers: jsonHeaders(token),
            body: JSON.stringify(body),
          })
        ).status,
      ).toBe(403);
      expect(
        (
          await app.request(`${collection}/${created.id}`, {
            method: 'PATCH',
            headers: jsonHeaders(token),
            body: JSON.stringify({ name: 'Unauthorized edit' }),
          })
        ).status,
      ).toBe(403);
      expect(
        (
          await app.request(`${collection}/${created.id}`, {
            method: 'DELETE',
            headers: jsonHeaders(token),
          })
        ).status,
      ).toBe(403);
    }
    const patched = await app.request(`${collection}/${created.id}`, {
      method: 'PATCH',
      headers: jsonHeaders(owner.accessToken),
      body: JSON.stringify(
        section === 'sources' ? { priority: 2 } : { description: 'Owner update' },
      ),
    });
    expect(patched.status).toBe(200);
    expect(
      (
        await app.request(`${collection}/${created.id}`, {
          method: 'DELETE',
          headers: jsonHeaders(owner.accessToken),
        })
      ).status,
    ).toBe(204);
  });
});

describe('library skill CRUD', () => {
  it('POST creates, PATCH updates, DELETE removes', async () => {
    const owner = await registerUser('skill-crud');
    const campaign = await createCampaign(owner.accessToken);
    const createRes = await app.request(`/api/v1/campaigns/${campaign.id}/library/skills`, {
      method: 'POST',
      headers: jsonHeaders(owner.accessToken),
      body: JSON.stringify({
        name: 'Fencing',
        attribute: 'DX',
        difficulty: 'A',
        defaults: [{ kind: 'attribute', attribute: 'DX', modifier: -5 }],
      }),
    });
    expect(createRes.status).toBe(201);
    const created = (await createRes.json()) as Record<string, unknown>;
    expect(created.attribute).toBe('DX');
    expect(created.defaults).toEqual([{ kind: 'attribute', attribute: 'DX', modifier: -5 }]);

    const patchRes = await app.request(
      `/api/v1/campaigns/${campaign.id}/library/skills/${created.id}`,
      {
        method: 'PATCH',
        headers: jsonHeaders(owner.accessToken),
        body: JSON.stringify({ difficulty: 'H', defaults: [] }),
      },
    );
    const patched = (await patchRes.json()) as Record<string, unknown>;
    expect(patched.difficulty).toBe('H');
    expect(patched.defaults).toEqual([]);

    const delRes = await app.request(
      `/api/v1/campaigns/${campaign.id}/library/skills/${created.id}`,
      { method: 'DELETE', headers: bearer(owner.accessToken) },
    );
    expect(delRes.status).toBe(204);
  });
});

describe('library spell CRUD', () => {
  it('validates spell references, preserves them on unrelated PATCH, and clears them on null', async () => {
    const owner = await registerUser('spell-crud');
    const campaign = await createCampaign(owner.accessToken);
    const base = `/api/v1/campaigns/${campaign.id}/library/spells`;
    const spellClasses = ['Resisted', 'Area'];
    const resistedBy = 'Will−2;  HT (see note)';
    const createRes = await app.request(base, {
      method: 'POST',
      headers: jsonHeaders(owner.accessToken),
      body: JSON.stringify({ name: 'Test Ward', spellClasses, resistedBy: `  ${resistedBy}  ` }),
    });
    expect(createRes.status).toBe(201);
    const created = (await createRes.json()) as Record<string, unknown>;
    expect(created.difficulty).toBe('H');
    expect(created.baseEnergyCost).toBe(1);
    expect(created).toMatchObject({ spellClasses, resistedBy });
    const patch = (body: Record<string, unknown>) =>
      app.request(`${base}/${created.id}`, {
        method: 'PATCH',
        headers: jsonHeaders(owner.accessToken),
        body: JSON.stringify(body),
      });
    const patchRes = await patch({ baseEnergyCost: 3 });
    expect(patchRes.status).toBe(200);
    expect(await patchRes.json()).toMatchObject({ baseEnergyCost: 3, spellClasses, resistedBy });

    for (const body of [
      { spellClasses: ['Area', 'Area'] },
      { resistedBy: ' \t ' },
      { resistedBy: 'Will\r\nHT' },
      { resistedBy: 'x'.repeat(2001) },
    ]) {
      expect((await patch(body)).status).toBe(422);
    }
    const cleared = await patch({ spellClasses: null, resistedBy: null });
    expect(cleared.status).toBe(200);
    expect(await cleared.json()).toMatchObject({ spellClasses: null, resistedBy: null });

    const delRes = await app.request(`${base}/${created.id}`, {
      method: 'DELETE',
      headers: bearer(owner.accessToken),
    });
    expect(delRes.status).toBe(204);
  });
});

describe('library item CRUD', () => {
  it('POST creates with category="general", defaultQuantity=1, weightLbs/cost=0; numbers coerced from decimal columns; PATCH; DELETE', async () => {
    const owner = await registerUser('item-crud');
    const campaign = await createCampaign(owner.accessToken);
    const createRes = await app.request(`/api/v1/campaigns/${campaign.id}/library/items`, {
      method: 'POST',
      headers: jsonHeaders(owner.accessToken),
      body: JSON.stringify({ name: 'Rope (50ft)' }),
    });
    expect(createRes.status).toBe(201);
    const created = (await createRes.json()) as Record<string, unknown>;
    expect(created.category).toBe('general');
    expect(created.defaultQuantity).toBe(1);
    expect(created.weightLbs).toBe(0);
    expect(created.cost).toBe(0);

    const patchRes = await app.request(
      `/api/v1/campaigns/${campaign.id}/library/items/${created.id}`,
      {
        method: 'PATCH',
        headers: jsonHeaders(owner.accessToken),
        body: JSON.stringify({ weightLbs: 8.5, cost: 2.5 }),
      },
    );
    const patched = (await patchRes.json()) as Record<string, unknown>;
    expect(patched.weightLbs).toBe(8.5);
    expect(typeof patched.weightLbs).toBe('number');
    expect(patched.cost).toBe(2.5);

    const delRes = await app.request(
      `/api/v1/campaigns/${campaign.id}/library/items/${created.id}`,
      { method: 'DELETE', headers: bearer(owner.accessToken) },
    );
    expect(delRes.status).toBe(204);
  });
});

describe('mechanical enchantment lifecycle', () => {
  it('hydrates authoritative snapshots, refreshes owned copies, and detaches without losing effects', async () => {
    const owner = await registerUser('enchantment-lifecycle');
    const campaign = await createCampaign(owner.accessToken);
    const definitionResponse = await app.request(
      `/api/v1/campaigns/${campaign.id}/library/enchantments`,
      {
        method: 'POST',
        headers: jsonHeaders(owner.accessToken),
        body: JSON.stringify({
          name: 'Fortify',
          source: 'M66',
          tags: ['armor'],
          applicability: 'armor',
          effects: [{ target: 'dr', value: 1 }],
          levels: [{ level: 2, effects: [{ target: 'dr', value: 2 }] }],
          stackingPolicy: { kind: 'highest', key: 'fortify' },
        }),
      },
    );
    expect(definitionResponse.status).toBe(201);
    const definition = (await definitionResponse.json()) as { id: string; revision: number };

    const incompatibleResponse = await app.request(
      `/api/v1/campaigns/${campaign.id}/library/items`,
      {
        method: 'POST',
        headers: jsonHeaders(owner.accessToken),
        body: JSON.stringify({
          name: 'Plain rope',
          enchantments: [{ spellName: 'Forged', definitionId: definition.id }],
        }),
      },
    );
    expect(incompatibleResponse.status).toBe(400);

    const otherCampaign = await createCampaign(owner.accessToken);
    const foreignDefinitionResponse = await app.request(
      `/api/v1/campaigns/${otherCampaign.id}/library/enchantments`,
      {
        method: 'POST',
        headers: jsonHeaders(owner.accessToken),
        body: JSON.stringify({
          name: 'Foreign Fortify',
          applicability: 'armor',
          effects: [{ target: 'dr', value: 5 }],
        }),
      },
    );
    expect(foreignDefinitionResponse.status).toBe(201);
    const foreignDefinition = (await foreignDefinitionResponse.json()) as { id: string };
    const foreignReferenceResponse = await app.request(
      `/api/v1/campaigns/${campaign.id}/library/items`,
      {
        method: 'POST',
        headers: jsonHeaders(owner.accessToken),
        body: JSON.stringify({
          name: 'Foreign mail',
          isArmor: true,
          armor: { locations: ['torso'], dr: 3 },
          enchantments: [{ spellName: 'Forged', definitionId: foreignDefinition.id }],
        }),
      },
    );
    expect(foreignReferenceResponse.status).toBe(403);

    const templateResponse = await app.request(`/api/v1/campaigns/${campaign.id}/library/items`, {
      method: 'POST',
      headers: jsonHeaders(owner.accessToken),
      body: JSON.stringify({
        name: 'Library mail',
        isArmor: true,
        armor: { locations: ['torso'], dr: 3 },
        enchantments: [{ spellName: 'Forged template name', definitionId: definition.id }],
      }),
    });
    expect(templateResponse.status).toBe(201);
    const template = (await templateResponse.json()) as {
      enchantments: Array<{ spellName: string; definitionRevision: number }>;
    };
    expect(template.enchantments[0]).toMatchObject({
      spellName: 'Fortify',
      definitionRevision: definition.revision,
    });

    const characterResponse = await app.request('/api/v1/characters', {
      method: 'POST',
      headers: jsonHeaders(owner.accessToken),
      body: JSON.stringify({ name: 'Armored hero', campaignId: campaign.id }),
    });
    expect(characterResponse.status).toBe(201);
    const character = (await characterResponse.json()) as { id: string };
    const itemResponse = await app.request(`/api/v1/characters/${character.id}/inventory`, {
      method: 'POST',
      headers: jsonHeaders(owner.accessToken),
      body: JSON.stringify({
        name: 'Mail',
        worn: true,
        equipped: true,
        isArmor: true,
        armor: { locations: ['torso'], dr: 3 },
        enchantments: [
          {
            spellName: 'Forged client name',
            level: 2,
            spellLevel: 15,
            definitionId: definition.id,
            mechanics: {
              applicability: 'armor',
              effects: [{ target: 'dr', value: 99 }],
              levels: [],
              stackingPolicy: { kind: 'stack' },
            },
          },
        ],
      }),
    });
    expect(itemResponse.status).toBe(201);

    const detail = async () =>
      (await (
        await app.request(`/api/v1/characters/${character.id}`, {
          headers: bearer(owner.accessToken),
        })
      ).json()) as {
        inventory: Array<{
          armor: { dr: number } | null;
          baseArmor: { dr: number } | null;
          enchantments: Array<{
            spellName: string;
            definitionId: string | null;
            definitionRevision: number;
            mechanics: { effects: Array<{ target: string; value: number }> };
          }>;
        }>;
      };
    const first = (await detail()).inventory[0];
    expect(first).toMatchObject({ armor: { dr: 6 }, baseArmor: { dr: 3 } });
    expect(first?.enchantments[0]).toMatchObject({
      spellName: 'Fortify',
      definitionId: definition.id,
      definitionRevision: definition.revision,
      mechanics: { effects: [{ target: 'dr', value: 1 }] },
    });

    const updatedResponse = await app.request(
      `/api/v1/campaigns/${campaign.id}/library/enchantments/${definition.id}`,
      {
        method: 'PATCH',
        headers: jsonHeaders(owner.accessToken),
        body: JSON.stringify({
          name: 'Greater Fortify',
          effects: [{ target: 'dr', value: 4 }],
          levels: [{ level: 2, effects: [{ target: 'dr', value: 3 }] }],
        }),
      },
    );
    expect(updatedResponse.status).toBe(200);
    const updated = (await updatedResponse.json()) as { revision: number };
    const refreshed = (await detail()).inventory[0];
    expect(refreshed?.armor?.dr).toBe(10);
    expect(refreshed?.enchantments[0]).toMatchObject({
      spellName: 'Greater Fortify',
      definitionId: definition.id,
      definitionRevision: updated.revision,
      mechanics: { effects: [{ target: 'dr', value: 4 }] },
    });
    const refreshedLibrary = (await (
      await app.request(`/api/v1/campaigns/${campaign.id}/library`, {
        headers: bearer(owner.accessToken),
      })
    ).json()) as {
      items: Array<{ name: string; enchantments: Array<{ spellName: string }> }>;
    };
    expect(
      refreshedLibrary.items.find((item) => item.name === 'Library mail')?.enchantments[0],
    ).toMatchObject({ spellName: 'Greater Fortify' });

    const deleteResponse = await app.request(
      `/api/v1/campaigns/${campaign.id}/library/enchantments/${definition.id}`,
      { method: 'DELETE', headers: bearer(owner.accessToken) },
    );
    expect(deleteResponse.status).toBe(204);
    const detached = (await detail()).inventory[0];
    expect(detached?.armor?.dr).toBe(10);
    expect(detached?.enchantments[0]).toMatchObject({
      spellName: 'Greater Fortify',
      definitionId: null,
      definitionRevision: updated.revision,
    });
    const detachedLibrary = (await (
      await app.request(`/api/v1/campaigns/${campaign.id}/library`, {
        headers: bearer(owner.accessToken),
      })
    ).json()) as {
      items: Array<{ name: string; enchantments: Array<{ definitionId: string | null }> }>;
    };
    expect(
      detachedLibrary.items.find((item) => item.name === 'Library mail')?.enchantments[0]
        ?.definitionId,
    ).toBeNull();
  });

  it('does not hydrate campaign definitions after the character owner loses membership', async () => {
    const owner = await registerUser('enchantment-membership-owner');
    const player = await registerUser('enchantment-membership-player');
    const campaign = await createCampaign(owner.accessToken);
    const playerId = await addMember(owner.accessToken, campaign.id as string, player.email);
    const definitionResponse = await app.request(
      `/api/v1/campaigns/${campaign.id}/library/enchantments`,
      {
        method: 'POST',
        headers: jsonHeaders(owner.accessToken),
        body: JSON.stringify({
          name: 'Secret Edge',
          applicability: 'weapon',
          effects: [{ target: 'weapon_damage', value: 2 }],
        }),
      },
    );
    expect(definitionResponse.status).toBe(201);
    const definition = (await definitionResponse.json()) as { id: string };
    const characterResponse = await app.request('/api/v1/characters', {
      method: 'POST',
      headers: jsonHeaders(player.accessToken),
      body: JSON.stringify({ name: 'Former member', campaignId: campaign.id }),
    });
    expect(characterResponse.status).toBe(201);
    const character = (await characterResponse.json()) as { id: string };
    const removalResponse = await app.request(
      `/api/v1/campaigns/${campaign.id}/members/${playerId}`,
      { method: 'DELETE', headers: bearer(owner.accessToken) },
    );
    expect(removalResponse.status).toBe(204);

    const attachResponse = await app.request(`/api/v1/characters/${character.id}/inventory`, {
      method: 'POST',
      headers: jsonHeaders(player.accessToken),
      body: JSON.stringify({
        name: 'Sword',
        weaponData: { damage: '1d cut' },
        enchantments: [{ spellName: 'Known name', definitionId: definition.id }],
      }),
    });
    expect(attachResponse.status).toBe(403);
  });
});

// ===================== READ / PERMISSION GATES =====================

describe('GET /campaigns/{id}/library', () => {
  it('owner and plain member can read; non-member cannot (403)', async () => {
    const owner = await registerUser('read-owner');
    const member = await registerUser('read-member');
    const outsider = await registerUser('read-outsider');
    const campaign = await createCampaign(owner.accessToken);
    await addMember(owner.accessToken, campaign.id as string, member.email);
    await createTrait(owner.accessToken, campaign.id as string, { name: 'Readable Trait' });

    const ownerRes = await app.request(`/api/v1/campaigns/${campaign.id}/library`, {
      headers: bearer(owner.accessToken),
    });
    expect(ownerRes.status).toBe(200);
    const ownerBody = (await ownerRes.json()) as { traits: unknown[] };
    expect(ownerBody.traits.length).toBe(1);

    const memberRes = await app.request(`/api/v1/campaigns/${campaign.id}/library`, {
      headers: bearer(member.accessToken),
    });
    expect(memberRes.status).toBe(200);

    const outsiderRes = await app.request(`/api/v1/campaigns/${campaign.id}/library`, {
      headers: bearer(outsider.accessToken),
    });
    expect(outsiderRes.status).toBe(403);
  });

  it('can narrow by section, name, limit, and offset without changing the response shape', async () => {
    const owner = await registerUser('read-filter-owner');
    const campaign = await createCampaign(owner.accessToken);
    await createTrait(owner.accessToken, campaign.id as string, { name: 'Needle Alpha' });
    await createTrait(owner.accessToken, campaign.id as string, { name: 'Needle Beta' });
    const skill = await app.request(`/api/v1/campaigns/${campaign.id}/library/skills`, {
      method: 'POST',
      headers: jsonHeaders(owner.accessToken),
      body: JSON.stringify({ name: 'Needle Skill', attribute: 'DX', difficulty: 'A' }),
    });
    expect(skill.status).toBe(201);

    const response = await app.request(
      `/api/v1/campaigns/${campaign.id}/library?section=traits&search=needle&limit=1&offset=1`,
      { headers: bearer(owner.accessToken) },
    );
    expect(response.status).toBe(200);
    const body = (await response.json()) as {
      traits: Array<{ name: string }>;
      skills: unknown[];
      spells: unknown[];
    };
    expect(body.traits).toEqual([expect.objectContaining({ name: 'Needle Beta' })]);
    expect(body.skills).toEqual([]);
    expect(body.spells).toEqual([]);
  });
});

describe('write permission gates', () => {
  it('a plain member cannot create a library trait (403)', async () => {
    const owner = await registerUser('gate-owner');
    const member = await registerUser('gate-member');
    const campaign = await createCampaign(owner.accessToken);
    await addMember(owner.accessToken, campaign.id as string, member.email);
    const { res } = await createTrait(member.accessToken, campaign.id as string);
    expect(res.status).toBe(403);
  });

  it('a manager ALSO cannot write to the library — only the campaign owner can (pinning current behavior)', async () => {
    const owner = await registerUser('gate-manager-owner');
    const manager = await registerUser('gate-manager');
    const campaign = await createCampaign(owner.accessToken);
    await addMember(owner.accessToken, campaign.id as string, manager.email, 'manager');
    const { res } = await createTrait(manager.accessToken, campaign.id as string);
    expect(res.status).toBe(403);
  });

  it('a non-member cannot write (403)', async () => {
    const owner = await registerUser('gate-outsider-owner');
    const outsider = await registerUser('gate-outsider');
    const campaign = await createCampaign(owner.accessToken);
    const { res } = await createTrait(outsider.accessToken, campaign.id as string);
    expect(res.status).toBe(403);
  });
});

// ===================== YAML EXPORT / IMPORT =====================

describe('YAML export/import round trip', () => {
  async function seedLibrary(ownerToken: string, campaignId: string) {
    await createTrait(ownerToken, campaignId, { name: 'Toughness', basePoints: 1 });
    await app.request(`/api/v1/campaigns/${campaignId}/library/skills`, {
      method: 'POST',
      headers: jsonHeaders(ownerToken),
      body: JSON.stringify({ name: 'Fencing', attribute: 'DX', difficulty: 'A' }),
    });
    await app.request(`/api/v1/campaigns/${campaignId}/library/spells`, {
      method: 'POST',
      headers: jsonHeaders(ownerToken),
      body: JSON.stringify({
        name: 'Fireball',
        spellClasses: ['Resisted', 'Area'],
        resistedBy: 'Will−2:  see note #1',
      }),
    });
    await app.request(`/api/v1/campaigns/${campaignId}/library/items`, {
      method: 'POST',
      headers: jsonHeaders(ownerToken),
      body: JSON.stringify({
        name: 'Rope (50ft)',
        weightLbs: 8,
        techLevel: { min: 0, max: 2 },
        superscience: true,
        legalityClass: 0,
      }),
    });
    await app.request(`/api/v1/campaigns/${campaignId}/library/languages`, {
      method: 'POST',
      headers: jsonHeaders(ownerToken),
      body: JSON.stringify({ name: 'Elder Speech', source: 'B23' }),
    });
    await app.request(`/api/v1/campaigns/${campaignId}/library/techniques`, {
      method: 'POST',
      headers: jsonHeaders(ownerToken),
      body: JSON.stringify({ name: 'Feint', defaultSkillName: 'Fencing', difficulty: 'H' }),
    });
    await app.request(`/api/v1/campaigns/${campaignId}/library/styles`, {
      method: 'POST',
      headers: jsonHeaders(ownerToken),
      body: JSON.stringify({
        name: 'Sword-and-Buckler',
        techniques: [{ name: 'Feint', defaultSkillName: 'Fencing', difficulty: 'H' }],
        perks: ['Off-Hand Weapon Training'],
        skills: ['Fencing'],
      }),
    });
  }

  async function exportYaml(ownerToken: string, campaignId: string): Promise<string> {
    const res = await app.request(`/api/v1/campaigns/${campaignId}/library/export`, {
      headers: bearer(ownerToken),
    });
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toContain('application/yaml');
    return res.text();
  }

  it('imports v12 edition identities by source, merges/replaces editions, and rolls back unresolved references', async () => {
    const owner = await registerUser('yaml-editions');
    const campaign = await createCampaign(owner.accessToken);
    const base = `/api/v1/campaigns/${campaign.id}/library`;
    const createSource = async (name: string, key: string, priority: number) => {
      const res = await app.request(`${base}/sources`, {
        method: 'POST',
        headers: jsonHeaders(owner.accessToken),
        body: JSON.stringify({
          name,
          abbreviation: key.toUpperCase(),
          priority,
          edition: '1st',
        }),
      });
      expect(res.status).toBe(201);
      return (await res.json()) as { id: string };
    };
    const createEdition = async (
      sourceId: string,
      basePoints: number,
      preferredEdition: boolean,
    ) => {
      const { res, body } = await createTrait(owner.accessToken, String(campaign.id), {
        name: 'Acute Vision',
        key: 'acute-vision',
        sourceId,
        status: 'complete',
        role: 'definition',
        preferredEdition,
        basePoints,
      });
      expect(res.status).toBe(201);
      return body as { id: string };
    };
    const core = await createSource('Core Rules', 'core', 1);
    const alternate = await createSource('Alternate Rules', 'alternate', 20);
    const coreTrait = await createEdition(core.id, 4, false);
    await createEdition(alternate.id, 6, true);
    const modifierCalculation = fixedCalculation({ modifier: { value: 10, unit: 'percentage' } });
    const applicability = {
      universal: false,
      traitKinds: [],
      traitTags: [],
      traits: [{ section: 'traits', key: 'acute-vision', sourceId: core.id, kind: 'advantage' }],
    };
    const modifierCreate = {
      name: 'Reliable',
      key: 'reliable',
      sourceId: core.id,
      status: 'complete',
      role: 'definition',
      category: 'enhancement',
      costType: 'percent',
      calculation: modifierCalculation,
      applicability,
    };
    const modifierResponse = await app.request(`${base}/modifiers`, {
      method: 'POST',
      headers: jsonHeaders(owner.accessToken),
      body: JSON.stringify(modifierCreate),
    });
    expect(modifierResponse.status).toBe(201);
    const modifier = (await modifierResponse.json()) as { id: string };
    const exportBefore = await exportYaml(owner.accessToken, String(campaign.id));
    expect(exportBefore).toContain('version: 16');
    expect(exportBefore).toContain('preferredEdition: true');

    const doc = (sources: unknown[], traits: unknown[], modifiers: unknown[]) =>
      stringify({
        version: 12,
        library: {
          sources,
          modifiers,
          traits,
        },
      });
    const coreSourceYaml = {
      name: 'Core Rules',
      key: 'core',
      abbreviation: 'CORE',
      priority: 1,
      edition: '1st',
    };
    const coreTraitYaml = {
      name: 'Acute Vision',
      key: 'acute-vision',
      sourceKey: 'core',
      status: 'complete',
      role: 'definition',
      preferredEdition: false,
      kind: 'advantage',
      basePoints: 9,
    };
    const modifierYaml = {
      ...modifierCreate,
      sourceId: undefined,
      sourceKey: 'core',
      applicability: {
        ...modifierCreate.applicability,
        traits: [{ section: 'traits', key: 'acute-vision', sourceKey: 'core', kind: 'advantage' }],
      },
      description: 'Updated by v12 import',
    };
    const mergeRes = await app.request(`${base}/import`, {
      method: 'POST',
      headers: jsonHeaders(owner.accessToken),
      body: JSON.stringify({
        yaml: doc([coreSourceYaml], [coreTraitYaml], [modifierYaml]),
        mode: 'merge',
      }),
    });
    expect(mergeRes.status).toBe(200);
    const mergeList = (await (
      await app.request(base, { headers: bearer(owner.accessToken) })
    ).json()) as {
      sources: { id: string; name: string; edition: string | null }[];
      traits: {
        id: string;
        sourceId: string | null;
        basePoints: number;
        preferredEdition: boolean;
      }[];
      modifiers: { id: string; description: string | null }[];
    };
    expect(mergeList.sources).toHaveLength(18);
    expect(mergeList.sources.find((row) => row.id === core.id)).toMatchObject({
      id: core.id,
      name: 'Core Rules',
      edition: '1st',
    });
    expect(mergeList.traits).toHaveLength(2);
    expect(mergeList.traits.find((row) => row.sourceId === core.id)).toMatchObject({
      id: coreTrait.id,
      basePoints: 9,
      preferredEdition: false,
    });
    expect(mergeList.modifiers).toEqual([
      expect.objectContaining({ id: modifier.id, description: 'Updated by v12 import' }),
    ]);

    const invalidSourceRename = await app.request(`${base}/sources/${core.id}`, {
      method: 'PATCH',
      headers: jsonHeaders(owner.accessToken),
      body: JSON.stringify({ key: 'renamed-core' }),
    });
    expect(invalidSourceRename.status).toBe(422);

    const failedReplace = await app.request(`${base}/import`, {
      method: 'POST',
      headers: jsonHeaders(owner.accessToken),
      body: JSON.stringify({
        yaml: doc([], [{ ...coreTraitYaml, sourceKey: 'missing-source' }], []),
        mode: 'replace',
      }),
    });
    expect(failedReplace.status).toBe(400);
    const afterRollback = (await (
      await app.request(base, { headers: bearer(owner.accessToken) })
    ).json()) as typeof mergeList;
    expect(afterRollback.sources).toHaveLength(18);
    expect(afterRollback.traits).toHaveLength(2);
    expect(afterRollback.modifiers).toHaveLength(1);

    const replaceRes = await app.request(`${base}/import`, {
      method: 'POST',
      headers: jsonHeaders(owner.accessToken),
      body: JSON.stringify({
        yaml: doc([coreSourceYaml], [coreTraitYaml], [modifierYaml]),
        mode: 'replace',
      }),
    });
    expect(replaceRes.status).toBe(200);
    const replaced = (await (
      await app.request(base, { headers: bearer(owner.accessToken) })
    ).json()) as typeof mergeList;
    expect(replaced.sources).toHaveLength(1);
    expect(replaced.traits).toHaveLength(1);
    expect(replaced.modifiers).toHaveLength(1);
    expect(alternate.id).not.toBe(core.id);
  });

  it('exports a YAML doc containing the seeded entities', async () => {
    const owner = await registerUser('export-basic');
    const campaign = await createCampaign(owner.accessToken);
    await seedLibrary(owner.accessToken, campaign.id as string);
    const yaml = await exportYaml(owner.accessToken, campaign.id as string);
    expect(yaml).toContain('version: 16');
    expect(yaml).toContain('Toughness');
    expect(yaml).toContain('Fencing');
    expect(yaml).toContain('Fireball');
    expect(yaml).toContain('Rope');
    expect(yaml).toContain('Elder Speech');
    expect(yaml).toContain('Sword-and-Buckler');
  });

  it('export includes the campaign manaLevel', async () => {
    const owner = await registerUser('export-mana');
    const campaign = await createCampaign(owner.accessToken, { manaLevel: 'high' });
    const yaml = await exportYaml(owner.accessToken, campaign.id as string);
    expect(yaml).toContain('manaLevel: high');
    expect(yaml).toContain('enforceAttributeCaps: true');
  });

  it('re-importing the same export into the same campaign (mode=merge, the default) updates existing rows in place and does not duplicate them', async () => {
    const owner = await registerUser('import-merge-same');
    const campaign = await createCampaign(owner.accessToken);
    await seedLibrary(owner.accessToken, campaign.id as string);
    const yaml = await exportYaml(owner.accessToken, campaign.id as string);

    const importRes = await app.request(`/api/v1/campaigns/${campaign.id}/library/import`, {
      method: 'POST',
      headers: jsonHeaders(owner.accessToken),
      body: JSON.stringify({ yaml }),
    });
    expect(importRes.status).toBe(200);
    const result = (await importRes.json()) as {
      mode: string;
      traits: { created: number; updated: number; deleted: number };
      skills: { created: number; updated: number; deleted: number };
      spells: { created: number; updated: number; deleted: number };
      items: { created: number; updated: number; deleted: number };
    };
    expect(result.mode).toBe('merge');
    expect(result.traits).toEqual({ created: 0, updated: 1, deleted: 0 });
    expect(result.skills).toEqual({ created: 0, updated: 1, deleted: 0 });
    expect(result.spells).toEqual({ created: 0, updated: 1, deleted: 0 });
    expect(result.items).toEqual({ created: 0, updated: 1, deleted: 0 });

    const listRes = await app.request(`/api/v1/campaigns/${campaign.id}/library`, {
      headers: bearer(owner.accessToken),
    });
    const list = (await listRes.json()) as { traits: unknown[]; skills: unknown[] };
    expect(list.traits.length).toBe(1);
    expect(list.skills.length).toBe(1);
  });

  it('key semantics: same name (same kind for traits) updates in place; a new name inserts', async () => {
    const owner = await registerUser('import-key-semantics');
    const campaign = await createCampaign(owner.accessToken);
    await createTrait(owner.accessToken, campaign.id as string, {
      name: 'Toughness',
      basePoints: 1,
    });
    const yamlWithOriginal = await exportYaml(owner.accessToken, campaign.id as string);

    // Mutate the trait directly, then re-import the ORIGINAL exported yaml:
    // the import should overwrite basePoints back to the original value
    // because the key (kind, lowercased name) matches an existing row.
    const listBefore = (await (
      await app.request(`/api/v1/campaigns/${campaign.id}/library`, {
        headers: bearer(owner.accessToken),
      })
    ).json()) as { traits: { id: string }[] };
    const traitId = listBefore.traits[0]?.id;
    if (!traitId) throw new Error('expected seeded trait');
    await app.request(`/api/v1/campaigns/${campaign.id}/library/traits/${traitId}`, {
      method: 'PATCH',
      headers: jsonHeaders(owner.accessToken),
      body: JSON.stringify({ basePoints: 99 }),
    });

    const importRes = await app.request(`/api/v1/campaigns/${campaign.id}/library/import`, {
      method: 'POST',
      headers: jsonHeaders(owner.accessToken),
      body: JSON.stringify({ yaml: yamlWithOriginal }),
    });
    const result = (await importRes.json()) as {
      traits: { created: number; updated: number; deleted: number };
    };
    expect(result.traits).toEqual({ created: 0, updated: 1, deleted: 0 });

    const listAfter = (await (
      await app.request(`/api/v1/campaigns/${campaign.id}/library`, {
        headers: bearer(owner.accessToken),
      })
    ).json()) as { traits: { id: string; basePoints: number }[] };
    expect(listAfter.traits.length).toBe(1);
    expect(listAfter.traits[0]?.basePoints).toBe(1); // reverted by the import

    // A yaml with a brand-new trait name inserts a second row (not a rename).
    const yamlPlusNew = yamlWithOriginal.replace(
      '  traits:\n',
      '  traits:\n    - name: Wealth\n      kind: advantage\n',
    );
    const secondImportRes = await app.request(`/api/v1/campaigns/${campaign.id}/library/import`, {
      method: 'POST',
      headers: jsonHeaders(owner.accessToken),
      body: JSON.stringify({ yaml: yamlPlusNew }),
    });
    expect(secondImportRes.status).toBe(200);
    const secondResult = (await secondImportRes.json()) as {
      traits: { created: number; updated: number; deleted: number };
    };
    expect(secondResult.traits).toEqual({ created: 1, updated: 1, deleted: 0 });
  });

  it('mode=replace prunes rows not present in the imported document', async () => {
    const owner = await registerUser('import-replace');
    const campaign = await createCampaign(owner.accessToken);
    await seedLibrary(owner.accessToken, campaign.id as string);
    const originalYaml = await exportYaml(owner.accessToken, campaign.id as string);

    // Add an extra trait that is NOT in originalYaml.
    await createTrait(owner.accessToken, campaign.id as string, { name: 'Extra Trait' });
    const beforeList = (await (
      await app.request(`/api/v1/campaigns/${campaign.id}/library`, {
        headers: bearer(owner.accessToken),
      })
    ).json()) as { traits: unknown[] };
    expect(beforeList.traits.length).toBe(2);

    // merge mode leaves the extra trait alone.
    const mergeRes = await app.request(`/api/v1/campaigns/${campaign.id}/library/import`, {
      method: 'POST',
      headers: jsonHeaders(owner.accessToken),
      body: JSON.stringify({ yaml: originalYaml, mode: 'merge' }),
    });
    expect(mergeRes.status).toBe(200);
    const afterMergeList = (await (
      await app.request(`/api/v1/campaigns/${campaign.id}/library`, {
        headers: bearer(owner.accessToken),
      })
    ).json()) as { traits: unknown[] };
    expect(afterMergeList.traits.length).toBe(2);

    // replace mode prunes it.
    const replaceRes = await app.request(`/api/v1/campaigns/${campaign.id}/library/import`, {
      method: 'POST',
      headers: jsonHeaders(owner.accessToken),
      body: JSON.stringify({ yaml: originalYaml, mode: 'replace' }),
    });
    expect(replaceRes.status).toBe(200);
    const replaceResult = (await replaceRes.json()) as {
      mode: string;
      traits: { created: number; updated: number; deleted: number };
    };
    expect(replaceResult.mode).toBe('replace');
    expect(replaceResult.traits.deleted).toBe(1);
    const afterReplaceList = (await (
      await app.request(`/api/v1/campaigns/${campaign.id}/library`, {
        headers: bearer(owner.accessToken),
      })
    ).json()) as { traits: { name: string }[] };
    expect(afterReplaceList.traits.length).toBe(1);
    expect(afterReplaceList.traits.some((t) => t.name === 'Extra Trait')).toBe(false);
  });

  it('importing into a second campaign creates fresh rows there and does not touch the first campaign', async () => {
    const owner = await registerUser('import-cross-campaign');
    const campaign1 = await createCampaign(owner.accessToken);
    const campaign2 = await createCampaign(owner.accessToken);
    await seedLibrary(owner.accessToken, campaign1.id as string);
    const yaml = await exportYaml(owner.accessToken, campaign1.id as string);

    const importRes = await app.request(`/api/v1/campaigns/${campaign2.id}/library/import`, {
      method: 'POST',
      headers: jsonHeaders(owner.accessToken),
      body: JSON.stringify({ yaml }),
    });
    expect(importRes.status).toBe(200);
    const result = (await importRes.json()) as {
      traits: { created: number; updated: number; deleted: number };
      skills: { created: number; updated: number; deleted: number };
      spells: { created: number; updated: number; deleted: number };
      items: { created: number; updated: number; deleted: number };
    };
    expect(result.traits).toEqual({ created: 1, updated: 0, deleted: 0 });
    expect(result.skills).toEqual({ created: 1, updated: 0, deleted: 0 });
    expect(result.spells).toEqual({ created: 1, updated: 0, deleted: 0 });
    expect(result.items).toEqual({ created: 1, updated: 0, deleted: 0 });

    const campaign1List = (await (
      await app.request(`/api/v1/campaigns/${campaign1.id}/library`, {
        headers: bearer(owner.accessToken),
      })
    ).json()) as { traits: unknown[] };
    const campaign2List = (await (
      await app.request(`/api/v1/campaigns/${campaign2.id}/library`, {
        headers: bearer(owner.accessToken),
      })
    ).json()) as { traits: unknown[]; spells: unknown[]; items: unknown[] };
    expect(campaign1List.traits.length).toBe(1);
    expect(campaign2List.traits.length).toBe(1);
    expect(campaign2List.spells).toEqual([
      expect.objectContaining({
        name: 'Fireball',
        spellClasses: ['Resisted', 'Area'],
        resistedBy: 'Will−2:  see note #1',
      }),
    ]);
    expect(campaign2List.items).toEqual([
      expect.objectContaining({
        name: 'Rope (50ft)',
        techLevel: { min: 0, max: 2 },
        superscience: true,
        legalityClass: 0,
      }),
    ]);
  });

  it('a plain member cannot import (403); a non-member cannot import (403)', async () => {
    const owner = await registerUser('import-gate-owner');
    const member = await registerUser('import-gate-member');
    const outsider = await registerUser('import-gate-outsider');
    const campaign = await createCampaign(owner.accessToken);
    await addMember(owner.accessToken, campaign.id as string, member.email);
    await seedLibrary(owner.accessToken, campaign.id as string);
    const yaml = await exportYaml(owner.accessToken, campaign.id as string);

    const memberRes = await app.request(`/api/v1/campaigns/${campaign.id}/library/import`, {
      method: 'POST',
      headers: jsonHeaders(member.accessToken),
      body: JSON.stringify({ yaml }),
    });
    expect(memberRes.status).toBe(403);

    const outsiderRes = await app.request(`/api/v1/campaigns/${campaign.id}/library/import`, {
      method: 'POST',
      headers: jsonHeaders(outsider.accessToken),
      body: JSON.stringify({ yaml }),
    });
    expect(outsiderRes.status).toBe(403);
  });

  it('invalid YAML is rejected with 400', async () => {
    const owner = await registerUser('import-invalid');
    const campaign = await createCampaign(owner.accessToken);
    const res = await app.request(`/api/v1/campaigns/${campaign.id}/library/import`, {
      method: 'POST',
      headers: jsonHeaders(owner.accessToken),
      body: JSON.stringify({ yaml: 'not: [valid, library, yaml' }),
    });
    expect(res.status).toBe(400);
  });

  it('applyCampaignSettings=false (default) leaves the campaign row untouched; true applies campaign rules but never name', async () => {
    const owner = await registerUser('apply-settings');
    const campaign = await createCampaign(owner.accessToken, {
      description: 'Original description',
      pointTarget: 100,
      disadvantageCap: 40,
      quirkCap: 5,
      manaLevel: 'normal',
      enforceAttributeCaps: true,
    });
    const yaml = `version: 3
campaign:
  name: Should Not Change
  description: Updated description
  pointTarget: 200
  disadvantageCap: 60
  quirkCap: 10
  manaLevel: high
  enforceAttributeCaps: false
  enforceLegalityClass: false
library:
  traits: []
  skills: []
  items: []
`;

    const noApplyRes = await app.request(`/api/v1/campaigns/${campaign.id}/library/import`, {
      method: 'POST',
      headers: jsonHeaders(owner.accessToken),
      body: JSON.stringify({ yaml }),
    });
    expect(noApplyRes.status).toBe(200);
    const noApplyResult = (await noApplyRes.json()) as { campaignSettingsApplied: boolean };
    expect(noApplyResult.campaignSettingsApplied).toBe(false);

    const afterNoApply = (await (
      await app.request(`/api/v1/campaigns/${campaign.id}`, { headers: bearer(owner.accessToken) })
    ).json()) as Record<string, unknown>;
    expect(afterNoApply.description).toBe('Original description');
    expect(afterNoApply.manaLevel).toBe('normal');
    expect(afterNoApply.enforceAttributeCaps).toBe(true);
    expect(afterNoApply.enforceLegalityClass).toBe(true);

    const applyRes = await app.request(`/api/v1/campaigns/${campaign.id}/library/import`, {
      method: 'POST',
      headers: jsonHeaders(owner.accessToken),
      body: JSON.stringify({ yaml, applyCampaignSettings: true }),
    });
    expect(applyRes.status).toBe(200);
    const applyResult = (await applyRes.json()) as { campaignSettingsApplied: boolean };
    expect(applyResult.campaignSettingsApplied).toBe(true);

    const afterApply = (await (
      await app.request(`/api/v1/campaigns/${campaign.id}`, { headers: bearer(owner.accessToken) })
    ).json()) as Record<string, unknown>;
    expect(afterApply.description).toBe('Updated description');
    expect(afterApply.pointTarget).toBe(200);
    expect(afterApply.disadvantageCap).toBe(60);
    expect(afterApply.quirkCap).toBe(10);
    expect(afterApply.manaLevel).toBe('high');
    expect(afterApply.enforceAttributeCaps).toBe(false);
    expect(afterApply.enforceLegalityClass).toBe(false);
    expect(afterApply.name).toBe(campaign.name); // `name` is never touched by import
    expect(await exportYaml(owner.accessToken, campaign.id as string)).toContain(
      'enforceLegalityClass: false',
    );

    const legacy = await app.request(`/api/v1/campaigns/${campaign.id}/library/import`, {
      method: 'POST',
      headers: jsonHeaders(owner.accessToken),
      body: JSON.stringify({
        yaml: yaml.replace('  enforceLegalityClass: false\n', ''),
        applyCampaignSettings: true,
      }),
    });
    expect(legacy.status).toBe(200);
    const final = await app.request(`/api/v1/campaigns/${campaign.id}`, {
      headers: bearer(owner.accessToken),
    });
    expect(final.status).toBe(200);
    expect(await final.json()).toMatchObject({ enforceLegalityClass: false });
  });

  it('applyCampaignSettings=true with no campaign block in the doc reports campaignSettingsApplied=false', async () => {
    const owner = await registerUser('apply-settings-no-block');
    const campaign = await createCampaign(owner.accessToken);
    const yaml = 'version: 3\nlibrary:\n  traits: []\n  skills: []\n  items: []\n';
    const res = await app.request(`/api/v1/campaigns/${campaign.id}/library/import`, {
      method: 'POST',
      headers: jsonHeaders(owner.accessToken),
      body: JSON.stringify({ yaml, applyCampaignSettings: true }),
    });
    expect(res.status).toBe(200);
    const result = (await res.json()) as { campaignSettingsApplied: boolean };
    expect(result.campaignSettingsApplied).toBe(false);
  });

  it('applyCampaignSettings=true rejects out-of-bounds settings with 400 and imports nothing', async () => {
    // The YAML doc schema only type-checks the campaign block; the
    // campaignUpdate bounds (quirkCap 0..50 etc.) must still hold so
    // import isn't a side door around the campaign PATCH validation.
    const owner = await registerUser('apply-settings-bounds');
    const campaign = await createCampaign(owner.accessToken, { quirkCap: 5 });
    const yaml = `version: 3
campaign:
  quirkCap: 100
  pointTarget: -5
library:
  traits: []
  skills: []
  items:
    - name: Should Not Land
`;
    const res = await app.request(`/api/v1/campaigns/${campaign.id}/library/import`, {
      method: 'POST',
      headers: jsonHeaders(owner.accessToken),
      body: JSON.stringify({ yaml, applyCampaignSettings: true }),
    });
    expect(res.status).toBe(400);

    const after = (await (
      await app.request(`/api/v1/campaigns/${campaign.id}`, { headers: bearer(owner.accessToken) })
    ).json()) as Record<string, unknown>;
    expect(after.quirkCap).toBe(5);

    // Rejected before the transaction: the library content must not
    // have been imported either.
    const listRes = await app.request(`/api/v1/campaigns/${campaign.id}/library`, {
      headers: bearer(owner.accessToken),
    });
    const list = (await listRes.json()) as { items: { name: string }[] };
    expect(list.items.length).toBe(0);

    // Without the flag the same doc imports fine (block stays inert).
    const okRes = await app.request(`/api/v1/campaigns/${campaign.id}/library/import`, {
      method: 'POST',
      headers: jsonHeaders(owner.accessToken),
      body: JSON.stringify({ yaml }),
    });
    expect(okRes.status).toBe(200);
  });

  it('new item fields (container/powerstone/magic-item) survive export -> import -> export through the DB', async () => {
    const owner = await registerUser('item-fields-roundtrip');
    const campaign = await createCampaign(owner.accessToken);
    await app.request(`/api/v1/campaigns/${campaign.id}/library/items`, {
      method: 'POST',
      headers: jsonHeaders(owner.accessToken),
      body: JSON.stringify({
        name: 'Adventurer’s Pack',
        isContainer: true,
        hideawayCapacityLbs: 15,
        weightReductionPercent: 25,
      }),
    });
    await app.request(`/api/v1/campaigns/${campaign.id}/library/items`, {
      method: 'POST',
      headers: jsonHeaders(owner.accessToken),
      body: JSON.stringify({
        name: 'Storage Crystal',
        powerstoneData: { maxEnergy: 10, currentEnergy: 4 },
      }),
    });
    await app.request(`/api/v1/campaigns/${campaign.id}/library/items`, {
      method: 'POST',
      headers: jsonHeaders(owner.accessToken),
      body: JSON.stringify({
        name: 'Rod of Sparks',
        magicItemData: {
          spellName: 'Shocking Touch',
          spellSkillLevel: 16,
          mode: 'powered',
          energyCost: 2,
        },
      }),
    });

    const firstYaml = await exportYaml(owner.accessToken, campaign.id as string);
    expect(firstYaml).toContain('isContainer: true');
    expect(firstYaml).toContain('powerstoneData:');
    expect(firstYaml).toContain('magicItemData:');

    const importRes = await app.request(`/api/v1/campaigns/${campaign.id}/library/import`, {
      method: 'POST',
      headers: jsonHeaders(owner.accessToken),
      body: JSON.stringify({ yaml: firstYaml }),
    });
    expect(importRes.status).toBe(200);

    const secondYaml = await exportYaml(owner.accessToken, campaign.id as string);
    expect(secondYaml).toBe(firstYaml);
  });

  it('skill defaults preserve unknown, none and declared sources through DB YAML import/export', async () => {
    const owner = await registerUser('skill-default-roundtrip');
    const source = await createCampaign(owner.accessToken);
    const target = await createCampaign(owner.accessToken);
    for (const [name, defaults] of [
      ['Unknown', null],
      ['Karate', []],
      [
        'Broadsword',
        [
          { kind: 'skill', name: 'Shortsword', modifier: -2 },
          { kind: 'attribute', attribute: 'DX', modifier: -5 },
        ],
      ],
    ] as const) {
      const res = await app.request(`/api/v1/campaigns/${source.id}/library/skills`, {
        method: 'POST',
        headers: jsonHeaders(owner.accessToken),
        body: JSON.stringify({ name, attribute: 'DX', difficulty: 'A', defaults }),
      });
      expect(res.status).toBe(201);
    }
    const yaml = await exportYaml(owner.accessToken, source.id as string);
    const imported = await app.request(`/api/v1/campaigns/${target.id}/library/import`, {
      method: 'POST',
      headers: jsonHeaders(owner.accessToken),
      body: JSON.stringify({ yaml }),
    });
    expect(imported.status).toBe(200);
    const listed = await app.request(`/api/v1/campaigns/${target.id}/library`, {
      headers: bearer(owner.accessToken),
    });
    const rows = (await listed.json()) as { skills: Array<{ name: string; defaults: unknown }> };
    expect(rows.skills.find((s) => s.name === 'Unknown')?.defaults).toBeNull();
    expect(rows.skills.find((s) => s.name === 'Karate')?.defaults).toEqual([]);
    expect(rows.skills.find((s) => s.name === 'Broadsword')?.defaults).toEqual([
      { kind: 'skill', name: 'Shortsword', modifier: -2 },
      { kind: 'attribute', attribute: 'DX', modifier: -5 },
    ]);
  });

  it('enchantments survive POST -> GET list -> export -> import -> export (v5 doc)', async () => {
    const owner = await registerUser('item-enchant-roundtrip');
    const campaign = await createCampaign(owner.accessToken);
    const enchantments = [
      { spellName: 'Fortify', spellLevel: 18, category: 'Fortify +3' },
      { spellName: 'Deflect', category: 'Deflect +2' },
    ];
    const postRes = await app.request(`/api/v1/campaigns/${campaign.id}/library/items`, {
      method: 'POST',
      headers: jsonHeaders(owner.accessToken),
      body: JSON.stringify({ name: 'Phoenix Cloak', enchantments }),
    });
    expect(postRes.status).toBe(201);
    const created = (await postRes.json()) as { enchantments: unknown[] };
    expect(created.enchantments).toEqual(enchantments);

    // The aggregate library GET projects them too.
    const listRes = await app.request(`/api/v1/campaigns/${campaign.id}/library`, {
      headers: bearer(owner.accessToken),
    });
    const list = (await listRes.json()) as {
      items: Array<{ name: string; enchantments: unknown[] }>;
    };
    expect(list.items.find((i) => i.name === 'Phoenix Cloak')?.enchantments).toEqual(enchantments);

    const firstYaml = await exportYaml(owner.accessToken, campaign.id as string);
    expect(firstYaml).toContain('version: 16');
    expect(firstYaml).toContain('enchantments:');

    const importRes = await app.request(`/api/v1/campaigns/${campaign.id}/library/import`, {
      method: 'POST',
      headers: jsonHeaders(owner.accessToken),
      body: JSON.stringify({ yaml: firstYaml }),
    });
    expect(importRes.status).toBe(200);

    const secondYaml = await exportYaml(owner.accessToken, campaign.id as string);
    expect(secondYaml).toBe(firstYaml);
  });
});

describe('canonical library identities', () => {
  it('POST "Sword" then "sword" conflicts with 409', async () => {
    const owner = await registerUser('ci-key-conflict');
    const campaign = await createCampaign(owner.accessToken);
    const firstRes = await app.request(`/api/v1/campaigns/${campaign.id}/library/items`, {
      method: 'POST',
      headers: jsonHeaders(owner.accessToken),
      body: JSON.stringify({ name: 'Sword' }),
    });
    expect(firstRes.status).toBe(201);
    const secondRes = await app.request(`/api/v1/campaigns/${campaign.id}/library/items`, {
      method: 'POST',
      headers: jsonHeaders(owner.accessToken),
      body: JSON.stringify({ name: 'sword' }),
    });
    expect(secondRes.status).toBe(409);
  });

  it('renaming preserves an explicit identity key even when the display name matches another row', async () => {
    const owner = await registerUser('ci-key-patch-conflict');
    const campaign = await createCampaign(owner.accessToken);
    await app.request(`/api/v1/campaigns/${campaign.id}/library/skills`, {
      method: 'POST',
      headers: jsonHeaders(owner.accessToken),
      body: JSON.stringify({ name: 'Stealth', attribute: 'DX', difficulty: 'A' }),
    });
    const otherRes = await app.request(`/api/v1/campaigns/${campaign.id}/library/skills`, {
      method: 'POST',
      headers: jsonHeaders(owner.accessToken),
      body: JSON.stringify({ name: 'Fencing', attribute: 'DX', difficulty: 'A' }),
    });
    const other = (await otherRes.json()) as { id: string };
    const patchRes = await app.request(
      `/api/v1/campaigns/${campaign.id}/library/skills/${other.id}`,
      {
        method: 'PATCH',
        headers: jsonHeaders(owner.accessToken),
        body: JSON.stringify({ name: 'STEALTH' }),
      },
    );
    expect(patchRes.status).toBe(200);
    const rows = (await (
      await app.request(`/api/v1/campaigns/${campaign.id}/library?section=skills`, {
        headers: bearer(owner.accessToken),
      })
    ).json()) as { skills: { name: string; key?: string }[] };
    expect(rows.skills.filter((row) => row.name.toLowerCase() === 'stealth')).toHaveLength(2);
  });

  it('duplicate explicit key plus source conflicts even when names differ', async () => {
    const owner = await registerUser('identity-explicit-key-conflict');
    const campaign = await createCampaign(owner.accessToken);
    const create = (name: string) =>
      app.request(`/api/v1/campaigns/${campaign.id}/library/skills`, {
        method: 'POST',
        headers: jsonHeaders(owner.accessToken),
        body: JSON.stringify({ name, key: 'same-skill', attribute: 'DX', difficulty: 'A' }),
      });
    expect((await create('Stealth')).status).toBe(201);
    expect((await create('Fencing')).status).toBe(409);
  });

  it('importing a doc with a differently-cased name updates the existing row rather than creating a shadow duplicate', async () => {
    const owner = await registerUser('ci-key-import');
    const campaign = await createCampaign(owner.accessToken);
    const created = await app.request(`/api/v1/campaigns/${campaign.id}/library/items`, {
      method: 'POST',
      headers: jsonHeaders(owner.accessToken),
      body: JSON.stringify({ name: 'Sword', cost: 50 }),
    });
    expect(created.status).toBe(201);
    const original = (await created.json()) as { id: string };

    const yaml = `version: 3
library:
  traits: []
  skills: []
  items:
    - name: SWORD
      cost: 75
`;
    const importRes = await app.request(`/api/v1/campaigns/${campaign.id}/library/import`, {
      method: 'POST',
      headers: jsonHeaders(owner.accessToken),
      body: JSON.stringify({ yaml }),
    });
    expect(importRes.status).toBe(200);
    const result = (await importRes.json()) as {
      items: { created: number; updated: number; deleted: number };
    };
    expect(result.items).toEqual({ created: 0, updated: 1, deleted: 0 });

    const listRes = await app.request(`/api/v1/campaigns/${campaign.id}/library`, {
      headers: bearer(owner.accessToken),
    });
    const list = (await listRes.json()) as { items: { id: string; name: string; cost: number }[] };
    expect(list.items.length).toBe(1);
    expect(list.items[0]?.id).toBe(original.id); // row identity survives the import update
    expect(list.items[0]?.name).toBe('SWORD'); // imported spelling/casing is authoritative
    expect(list.items[0]?.cost).toBe(75);
  });
});

// ===================== LANGUAGES =====================

describe('library language CRUD', () => {
  it('POST creates with isSignLanguage defaulting to false; PATCH updates; DELETE removes', async () => {
    const owner = await registerUser('lang-crud');
    const campaign = await createCampaign(owner.accessToken);
    const createRes = await app.request(`/api/v1/campaigns/${campaign.id}/library/languages`, {
      method: 'POST',
      headers: jsonHeaders(owner.accessToken),
      body: JSON.stringify({ name: 'Elder Speech' }),
    });
    expect(createRes.status).toBe(201);
    const created = (await createRes.json()) as Record<string, unknown>;
    expect(created.isSignLanguage).toBe(false);
    expect(created.description).toBeNull();

    const patchRes = await app.request(
      `/api/v1/campaigns/${campaign.id}/library/languages/${created.id}`,
      {
        method: 'PATCH',
        headers: jsonHeaders(owner.accessToken),
        body: JSON.stringify({ isSignLanguage: true, source: 'B24' }),
      },
    );
    expect(patchRes.status).toBe(200);
    const patched = (await patchRes.json()) as Record<string, unknown>;
    expect(patched.isSignLanguage).toBe(true);
    expect(patched.source).toBe('B24');

    const delRes = await app.request(
      `/api/v1/campaigns/${campaign.id}/library/languages/${created.id}`,
      { method: 'DELETE', headers: bearer(owner.accessToken) },
    );
    expect(delRes.status).toBe(204);
  });

  it('rejects a duplicate name case-insensitively (409)', async () => {
    const owner = await registerUser('lang-dupe');
    const campaign = await createCampaign(owner.accessToken);
    const post = (name: string) =>
      app.request(`/api/v1/campaigns/${campaign.id}/library/languages`, {
        method: 'POST',
        headers: jsonHeaders(owner.accessToken),
        body: JSON.stringify({ name }),
      });
    expect((await post('Elder Speech')).status).toBe(201);
    expect((await post('elder speech')).status).toBe(409);
  });

  it('a non-owner member cannot write library languages (403) but can read the list', async () => {
    const owner = await registerUser('lang-lib-owner');
    const member = await registerUser('lang-lib-member');
    const campaign = await createCampaign(owner.accessToken);
    await addMember(owner.accessToken, campaign.id as string, member.email);
    await app.request(`/api/v1/campaigns/${campaign.id}/library/languages`, {
      method: 'POST',
      headers: jsonHeaders(owner.accessToken),
      body: JSON.stringify({ name: 'Elder Speech' }),
    });

    const writeRes = await app.request(`/api/v1/campaigns/${campaign.id}/library/languages`, {
      method: 'POST',
      headers: jsonHeaders(member.accessToken),
      body: JSON.stringify({ name: 'Sneaky' }),
    });
    expect(writeRes.status).toBe(403);

    const listRes = await app.request(`/api/v1/campaigns/${campaign.id}/library`, {
      headers: bearer(member.accessToken),
    });
    expect(listRes.status).toBe(200);
    const list = (await listRes.json()) as { languages: { name: string }[] };
    expect(list.languages.map((l) => l.name)).toEqual(['Elder Speech']);
  });

  it('YAML round-trips languages and a pre-v4 doc with no languages section never prunes them', async () => {
    const owner = await registerUser('lang-yaml');
    const campaign = await createCampaign(owner.accessToken);
    await app.request(`/api/v1/campaigns/${campaign.id}/library/languages`, {
      method: 'POST',
      headers: jsonHeaders(owner.accessToken),
      body: JSON.stringify({ name: 'Elder Speech', source: 'B23', isSignLanguage: true }),
    });

    const exportRes = await app.request(`/api/v1/campaigns/${campaign.id}/library/export`, {
      headers: bearer(owner.accessToken),
    });
    const exported = await exportRes.text();
    expect(exported).toContain('Elder Speech');
    expect(exported).toContain('isSignLanguage: true');

    // Replace-mode import of the same document is a no-op update.
    const reimport = await app.request(`/api/v1/campaigns/${campaign.id}/library/import`, {
      method: 'POST',
      headers: jsonHeaders(owner.accessToken),
      body: JSON.stringify({ yaml: exported, mode: 'replace' }),
    });
    expect(reimport.status).toBe(200);
    const counts = (await reimport.json()) as {
      languages: { created: number; updated: number; deleted: number };
    };
    expect(counts.languages).toEqual({ created: 0, updated: 1, deleted: 0 });

    // A legacy document with no `languages:` key must leave them alone
    // even in replace mode (same contract as the pre-spell-library docs).
    const legacy = 'version: 3\nlibrary:\n  traits: []\n  skills: []\n  items: []\n';
    const legacyImport = await app.request(`/api/v1/campaigns/${campaign.id}/library/import`, {
      method: 'POST',
      headers: jsonHeaders(owner.accessToken),
      body: JSON.stringify({ yaml: legacy, mode: 'replace' }),
    });
    expect(legacyImport.status).toBe(200);
    const legacyCounts = (await legacyImport.json()) as {
      languages: { created: number; updated: number; deleted: number };
    };
    expect(legacyCounts.languages).toEqual({ created: 0, updated: 0, deleted: 0 });

    const listRes = await app.request(`/api/v1/campaigns/${campaign.id}/library`, {
      headers: bearer(owner.accessToken),
    });
    const list = (await listRes.json()) as { languages: { name: string }[] };
    expect(list.languages.map((l) => l.name)).toEqual(['Elder Speech']);
  });

  it('an explicit empty languages section prunes them in replace mode', async () => {
    const owner = await registerUser('lang-yaml-prune');
    const campaign = await createCampaign(owner.accessToken);
    await app.request(`/api/v1/campaigns/${campaign.id}/library/languages`, {
      method: 'POST',
      headers: jsonHeaders(owner.accessToken),
      body: JSON.stringify({ name: 'Elder Speech' }),
    });
    const yaml = 'version: 4\nlibrary:\n  traits: []\n  skills: []\n  items: []\n  languages: []\n';
    const res = await app.request(`/api/v1/campaigns/${campaign.id}/library/import`, {
      method: 'POST',
      headers: jsonHeaders(owner.accessToken),
      body: JSON.stringify({ yaml, mode: 'replace' }),
    });
    expect(res.status).toBe(200);
    const counts = (await res.json()) as { languages: { deleted: number } };
    expect(counts.languages.deleted).toBe(1);
  });
});

// ===================== TECHNIQUES & STYLES =====================

describe('library technique CRUD', () => {
  it('POST creates with difficulty defaulting to A; PATCH updates; DELETE removes', async () => {
    const owner = await registerUser('tech-lib-crud');
    const campaign = await createCampaign(owner.accessToken);
    const createRes = await app.request(`/api/v1/campaigns/${campaign.id}/library/techniques`, {
      method: 'POST',
      headers: jsonHeaders(owner.accessToken),
      body: JSON.stringify({ name: 'Feint', defaultSkillName: 'Broadsword' }),
    });
    expect(createRes.status).toBe(201);
    const created = (await createRes.json()) as Record<string, unknown>;
    expect(created.difficulty).toBe('A');
    expect(created.maxLevel).toBeNull();
    expect(created.defaultModifier).toBe(0);

    const patchRes = await app.request(
      `/api/v1/campaigns/${campaign.id}/library/techniques/${created.id}`,
      {
        method: 'PATCH',
        headers: jsonHeaders(owner.accessToken),
        body: JSON.stringify({
          difficulty: 'H',
          maxLevel: 4,
          defaultModifier: -7,
          prereq: 'Broadsword at DX+1',
        }),
      },
    );
    expect(patchRes.status).toBe(200);
    const patched = (await patchRes.json()) as Record<string, unknown>;
    expect(patched.difficulty).toBe('H');
    expect(patched.maxLevel).toBe(4);
    expect(patched.defaultModifier).toBe(-7);
    expect(patched.prereq).toBe('Broadsword at DX+1');

    const delRes = await app.request(
      `/api/v1/campaigns/${campaign.id}/library/techniques/${created.id}`,
      { method: 'DELETE', headers: bearer(owner.accessToken) },
    );
    expect(delRes.status).toBe(204);
  });

  it('rejects a duplicate technique name case-insensitively (409)', async () => {
    const owner = await registerUser('tech-lib-dupe');
    const campaign = await createCampaign(owner.accessToken);
    const post = (name: string) =>
      app.request(`/api/v1/campaigns/${campaign.id}/library/techniques`, {
        method: 'POST',
        headers: jsonHeaders(owner.accessToken),
        body: JSON.stringify({ name, defaultSkillName: 'Broadsword' }),
      });
    expect((await post('Feint')).status).toBe(201);
    expect((await post('feint')).status).toBe(409);
  });
});

describe('library style CRUD', () => {
  it('POST creates with empty technique/perk/skill lists; PATCH replaces them; DELETE removes', async () => {
    const owner = await registerUser('style-crud');
    const campaign = await createCampaign(owner.accessToken);
    const createRes = await app.request(`/api/v1/campaigns/${campaign.id}/library/styles`, {
      method: 'POST',
      headers: jsonHeaders(owner.accessToken),
      body: JSON.stringify({ name: 'Sword-and-Buckler' }),
    });
    expect(createRes.status).toBe(201);
    const created = (await createRes.json()) as Record<string, unknown>;
    expect(created.techniques).toEqual([]);
    expect(created.perks).toEqual([]);
    expect(created.skills).toEqual([]);

    const patchRes = await app.request(
      `/api/v1/campaigns/${campaign.id}/library/styles/${created.id}`,
      {
        method: 'PATCH',
        headers: jsonHeaders(owner.accessToken),
        body: JSON.stringify({
          techniques: [
            { name: 'Feint', defaultSkillName: 'Broadsword', difficulty: 'H', defaultModifier: -2 },
          ],
          perks: ['Off-Hand Weapon Training'],
          skills: ['Broadsword', 'Shield'],
        }),
      },
    );
    expect(patchRes.status).toBe(200);
    const patched = (await patchRes.json()) as {
      techniques: {
        name: string;
        defaultSkillName: string;
        difficulty: string;
        defaultModifier?: number;
      }[];
      perks: string[];
      skills: string[];
    };
    expect(patched.techniques).toEqual([
      { name: 'Feint', defaultSkillName: 'Broadsword', difficulty: 'H', defaultModifier: -2 },
    ]);
    expect(patched.perks).toEqual(['Off-Hand Weapon Training']);
    expect(patched.skills).toEqual(['Broadsword', 'Shield']);

    const delRes = await app.request(
      `/api/v1/campaigns/${campaign.id}/library/styles/${created.id}`,
      { method: 'DELETE', headers: bearer(owner.accessToken) },
    );
    expect(delRes.status).toBe(204);
  });

  it('rejects a style technique entry with an invalid difficulty (422)', async () => {
    const owner = await registerUser('style-bad-jsonb');
    const campaign = await createCampaign(owner.accessToken);
    const res = await app.request(`/api/v1/campaigns/${campaign.id}/library/styles`, {
      method: 'POST',
      headers: jsonHeaders(owner.accessToken),
      body: JSON.stringify({
        name: 'Bad Style',
        techniques: [{ name: 'Feint', defaultSkillName: 'Broadsword', difficulty: 'VH' }],
      }),
    });
    expect(res.status).toBe(422);
  });

  it('a non-owner member cannot write styles (403) but sees them in the list', async () => {
    const owner = await registerUser('style-owner');
    const member = await registerUser('style-member');
    const campaign = await createCampaign(owner.accessToken);
    await addMember(owner.accessToken, campaign.id as string, member.email);
    await app.request(`/api/v1/campaigns/${campaign.id}/library/styles`, {
      method: 'POST',
      headers: jsonHeaders(owner.accessToken),
      body: JSON.stringify({ name: 'Sword-and-Buckler', perks: ['Off-Hand Weapon Training'] }),
    });

    const writeRes = await app.request(`/api/v1/campaigns/${campaign.id}/library/styles`, {
      method: 'POST',
      headers: jsonHeaders(member.accessToken),
      body: JSON.stringify({ name: 'Sneaky Style' }),
    });
    expect(writeRes.status).toBe(403);

    const listRes = await app.request(`/api/v1/campaigns/${campaign.id}/library`, {
      headers: bearer(member.accessToken),
    });
    const list = (await listRes.json()) as { styles: { name: string; perks: string[] }[] };
    expect(list.styles).toHaveLength(1);
    expect(list.styles[0]?.perks).toEqual(['Off-Hand Weapon Training']);
  });

  it('YAML round-trips techniques and styles, and pre-v4 docs never prune them', async () => {
    const owner = await registerUser('tech-style-yaml');
    const campaign = await createCampaign(owner.accessToken);
    await app.request(`/api/v1/campaigns/${campaign.id}/library/techniques`, {
      method: 'POST',
      headers: jsonHeaders(owner.accessToken),
      body: JSON.stringify({
        name: 'Feint',
        defaultSkillName: 'Broadsword',
        difficulty: 'H',
        maxLevel: 4,
        defaultModifier: -2,
      }),
    });
    await app.request(`/api/v1/campaigns/${campaign.id}/library/styles`, {
      method: 'POST',
      headers: jsonHeaders(owner.accessToken),
      body: JSON.stringify({
        name: 'Sword-and-Buckler',
        techniques: [
          { name: 'Feint', defaultSkillName: 'Broadsword', difficulty: 'H', defaultModifier: -2 },
        ],
        perks: ['Off-Hand Weapon Training'],
        skills: ['Broadsword'],
      }),
    });

    const exportRes = await app.request(`/api/v1/campaigns/${campaign.id}/library/export`, {
      headers: bearer(owner.accessToken),
    });
    const exported = await exportRes.text();
    expect(exported).toContain('Sword-and-Buckler');
    expect(exported).toContain('Off-Hand Weapon Training');
    expect(exported).toContain('defaultModifier: -2');

    const reimport = await app.request(`/api/v1/campaigns/${campaign.id}/library/import`, {
      method: 'POST',
      headers: jsonHeaders(owner.accessToken),
      body: JSON.stringify({ yaml: exported, mode: 'replace' }),
    });
    expect(reimport.status).toBe(200);
    const counts = (await reimport.json()) as {
      techniques: { created: number; updated: number; deleted: number };
      styles: { created: number; updated: number; deleted: number };
    };
    expect(counts.techniques).toEqual({ created: 0, updated: 1, deleted: 0 });
    expect(counts.styles).toEqual({ created: 0, updated: 1, deleted: 0 });

    const legacy = 'version: 3\nlibrary:\n  traits: []\n  skills: []\n  items: []\n';
    const legacyRes = await app.request(`/api/v1/campaigns/${campaign.id}/library/import`, {
      method: 'POST',
      headers: jsonHeaders(owner.accessToken),
      body: JSON.stringify({ yaml: legacy, mode: 'replace' }),
    });
    const legacyCounts = (await legacyRes.json()) as {
      techniques: { deleted: number };
      styles: { deleted: number };
    };
    expect(legacyCounts.techniques.deleted).toBe(0);
    expect(legacyCounts.styles.deleted).toBe(0);

    const listRes = await app.request(`/api/v1/campaigns/${campaign.id}/library`, {
      headers: bearer(owner.accessToken),
    });
    const list = (await listRes.json()) as {
      techniques: { name: string; maxLevel: number | null }[];
      styles: { name: string; techniques: unknown[] }[];
    };
    expect(list.techniques[0]).toMatchObject({ name: 'Feint', maxLevel: 4 });
    expect(list.styles[0]?.techniques).toHaveLength(1);
  });
});

describe('library import exclusions and reviewed-state preconditions', () => {
  async function post(token: string, campaignId: string, body: Record<string, unknown>) {
    return app.request(`/api/v1/campaigns/${campaignId}/library/import`, {
      method: 'POST',
      headers: jsonHeaders(token),
      body: JSON.stringify(body),
    });
  }
  async function library(token: string, campaignId: string) {
    const res = await app.request(`/api/v1/campaigns/${campaignId}/library`, {
      headers: bearer(token),
    });
    return (await res.json()) as {
      traits: { id: string; name: string; revision: number; basePoints: number }[];
      skills: { id: string; name: string; revision: number }[];
    };
  }
  async function createSkill(token: string, campaignId: string, name: string) {
    const res = await app.request(`/api/v1/campaigns/${campaignId}/library/skills`, {
      method: 'POST',
      headers: jsonHeaders(token),
      body: JSON.stringify({ name, attribute: 'DX', difficulty: 'A' }),
    });
    expect(res.status).toBe(201);
  }
  const doc = (trait = 5) =>
    `version: 14\nlibrary:\n  traits:\n    - name: Reviewed Trait\n      kind: advantage\n      basePoints: ${trait}\n  skills: []\n  items: []\n`;

  it('Replace never prunes or upserts an excluded category, including YAML default empties', async () => {
    const owner = await registerUser('import-exclude-replace');
    const campaign = await createCampaign(owner.accessToken);
    const id = campaign.id as string;
    await createTrait(owner.accessToken, id, { name: 'Protected Trait', basePoints: 3 });
    await createSkill(owner.accessToken, id, 'Pruned Skill');

    // `traits` is excluded: the document's trait (and its default-empty siblings) must be ignored.
    const res = await post(owner.accessToken, id, {
      yaml: doc(),
      mode: 'replace',
      excludeSections: ['traits'],
    });
    expect(res.status).toBe(200);
    const result = (await res.json()) as {
      traits: { created: number; updated: number; deleted: number };
      skills: { deleted: number };
    };
    expect(result.traits).toEqual({ created: 0, updated: 0, deleted: 0 });
    expect(result.skills.deleted).toBe(1);
    const after = await library(owner.accessToken, id);
    expect(after.traits.map((row) => row.name)).toEqual(['Protected Trait']);
    expect(after.skills).toEqual([]);
  });

  it('excluding every default category leaves an apply-time entry untouched in Replace', async () => {
    const owner = await registerUser('import-exclude-all');
    const campaign = await createCampaign(owner.accessToken);
    const id = campaign.id as string;
    await createTrait(owner.accessToken, id, { name: 'Kept Trait' });
    await createSkill(owner.accessToken, id, 'Kept Skill');
    const res = await post(owner.accessToken, id, {
      yaml: doc(),
      mode: 'replace',
      excludeSections: ['traits', 'skills', 'items'],
    });
    expect(res.status).toBe(200);
    const after = await library(owner.accessToken, id);
    expect(after.traits.map((row) => row.name)).toEqual(['Kept Trait']);
    expect(after.skills.map((row) => row.name)).toEqual(['Kept Skill']);
  });

  it('rejects the unexcludable sources category and expectations on an excluded category', async () => {
    const owner = await registerUser('import-exclude-invalid');
    const campaign = await createCampaign(owner.accessToken);
    const id = campaign.id as string;
    expect(
      (await post(owner.accessToken, id, { yaml: doc(), excludeSections: ['sources'] })).status,
    ).toBe(422);
    expect(
      (
        await post(owner.accessToken, id, {
          yaml: doc(),
          excludeSections: ['traits'],
          expected: { entries: { traits: [] } },
        })
      ).status,
    ).toBe(400);
  });

  it('refuses with 409 naming entries changed, added or removed since review, and writes nothing', async () => {
    const owner = await registerUser('import-expected-conflicts');
    const campaign = await createCampaign(owner.accessToken);
    const id = campaign.id as string;
    await createTrait(owner.accessToken, id, { name: 'Reviewed Edit', basePoints: 1 });
    await createTrait(owner.accessToken, id, { name: 'Reviewed Gone', basePoints: 1 });
    const reviewed = await library(owner.accessToken, id);
    const expectedRows = reviewed.traits.map((row) => ({
      id: row.id,
      revision: row.revision,
      name: row.name,
    }));
    const edit = reviewed.traits.find((row) => row.name === 'Reviewed Edit');
    const gone = reviewed.traits.find((row) => row.name === 'Reviewed Gone');
    if (!edit || !gone) throw new Error('expected seeded traits');

    // Matching state applies.
    const ok = await post(owner.accessToken, id, {
      yaml: doc(),
      mode: 'merge',
      expected: { entries: { traits: expectedRows } },
    });
    expect(ok.status).toBe(200);
    const fresh = await library(owner.accessToken, id);
    const freshRows = fresh.traits.map((row) => ({
      id: row.id,
      revision: row.revision,
      name: row.name,
    }));

    // Concurrent: edit one, delete one, add one.
    await app.request(`/api/v1/campaigns/${id}/library/traits/${edit.id}`, {
      method: 'PATCH',
      headers: jsonHeaders(owner.accessToken),
      body: JSON.stringify({ basePoints: 9 }),
    });
    await app.request(`/api/v1/campaigns/${id}/library/traits/${gone.id}`, {
      method: 'DELETE',
      headers: bearer(owner.accessToken),
    });
    await createTrait(owner.accessToken, id, { name: 'Concurrent Add' });

    const stale = await post(owner.accessToken, id, {
      yaml: doc(77),
      mode: 'replace',
      expected: { entries: { traits: freshRows } },
    });
    expect(stale.status).toBe(409);
    const body = (await stale.json()) as {
      error: string;
      conflicts: { section: string; name: string; change: string }[];
    };
    expect(body.conflicts).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ section: 'traits', name: 'Reviewed Edit', change: 'changed' }),
        expect.objectContaining({ section: 'traits', name: 'Reviewed Gone', change: 'removed' }),
        expect.objectContaining({ section: 'traits', name: 'Concurrent Add', change: 'added' }),
      ]),
    );
    expect(body.error).toContain('Reviewed Edit');
    const after = await library(owner.accessToken, id);
    // Replace did not run: nothing pruned, the reviewed document's trait is unchanged.
    expect(after.traits.find((row) => row.name === 'Concurrent Add')).toBeDefined();
    expect(after.traits.find((row) => row.name === 'Reviewed Trait')?.basePoints).toBe(5);
  });

  it('checks only the sections it lists, so excluded categories may change freely', async () => {
    const owner = await registerUser('import-expected-unlisted');
    const campaign = await createCampaign(owner.accessToken);
    const id = campaign.id as string;
    await createSkill(owner.accessToken, id, 'Moved On');
    const res = await post(owner.accessToken, id, {
      yaml: doc(),
      mode: 'merge',
      excludeSections: ['skills'],
      expected: { entries: { traits: [] } },
    });
    expect(res.status).toBe(200);
  });

  it('compares reviewed campaign settings and requires applyCampaignSettings for them', async () => {
    const owner = await registerUser('import-expected-settings');
    const campaign = await createCampaign(owner.accessToken, { pointTarget: 100 });
    const id = campaign.id as string;
    const yaml =
      'version: 14\ncampaign:\n  pointTarget: 200\nlibrary:\n  traits: []\n  skills: []\n  items: []\n';
    expect(
      (
        await post(owner.accessToken, id, {
          yaml,
          expected: { entries: {}, campaign: { pointTarget: 100 } },
        })
      ).status,
    ).toBe(400);

    const stale = await post(owner.accessToken, id, {
      yaml,
      applyCampaignSettings: true,
      expected: { entries: {}, campaign: { pointTarget: 150 } },
    });
    expect(stale.status).toBe(409);
    const body = (await stale.json()) as { conflicts: { section: string; id: string }[] };
    expect(body.conflicts).toEqual([
      expect.objectContaining({ section: 'campaign', id: 'pointTarget' }),
    ]);
    const unchanged = await app.request(`/api/v1/campaigns/${id}`, {
      headers: bearer(owner.accessToken),
    });
    expect(((await unchanged.json()) as { pointTarget: number }).pointTarget).toBe(100);

    const ok = await post(owner.accessToken, id, {
      yaml,
      applyCampaignSettings: true,
      expected: { entries: {}, campaign: { pointTarget: 100 } },
    });
    expect(ok.status).toBe(200);
  });

  it('scopes expectations to the selected sourcebooks', async () => {
    const owner = await registerUser('import-expected-scope');
    const campaign = await createCampaign(owner.accessToken);
    const id = campaign.id as string;
    await createTrait(owner.accessToken, id, { name: 'Unsourced Elsewhere' });
    const yaml = [
      'version: 14',
      'scope:',
      '  kind: sources',
      '  sourceKeys: [alpha]',
      'library:',
      '  sources:',
      '    - key: alpha',
      '      name: Alpha',
      '      abbreviation: A',
      '  traits:',
      '    - name: Alpha Trait',
      '      kind: advantage',
      '      sourceKey: alpha',
      '  skills: []',
      '  items: []',
    ].join('\n');
    // An unrelated, sourceless trait is outside the scope: it is neither expected nor a conflict.
    const res = await post(owner.accessToken, id, {
      yaml,
      mode: 'replace',
      sourceKeys: ['alpha'],
      expected: { entries: { traits: [] } },
    });
    expect(res.status).toBe(200);
    const after = await library(owner.accessToken, id);
    expect(after.traits.map((row) => row.name).sort()).toEqual([
      'Alpha Trait',
      'Unsourced Elsewhere',
    ]);
  });
});
