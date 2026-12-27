/**
 * Campaign-library sync (AGENTS.md S0/S11/S13): library entries are created,
 * whole-entry patched and deleted through the outbox and reconciled by the
 * cursor, with the same guarantees as the character classes.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { fixedCalculation } from '../../shared/domain/calculation.ts';
import { libraryTraitOut } from '../../shared/schemas/campaignLibrary.ts';
import { libraryModifierOut } from '../../shared/schemas/libraryMetadata.ts';
import { HUMAN_RACE } from '../../shared/schemas/race.ts';
import type { OperationEnvelope } from '../../shared/schemas/sync.ts';
import { type LocalLibrarySkill, getLocalDb, resetLocalDb } from '../db/dexie.ts';
import { patchLibraryEntries, updateLibraryEntry } from '../features/library/useLocalLibrary.ts';
import { tokenStore } from '../lib/tokenStore.ts';
import { type FlashEvent, flashBus } from './flashBus.ts';
import {
  getSyncOrchestrator,
  resetSyncOrchestratorForTests,
  setRejectionNotifier,
} from './orchestrator.ts';
import { enqueueCreate, enqueueDelete, enqueueEntityPatch, enqueueFieldPatch } from './outbox.ts';
import { syncStateStore } from './state.ts';

const CAMPAIGN = '0193b3c0-f1f0-7000-8000-00000000ca01';
const SKILL_A = '0193b3c0-f1f0-7000-8000-00000000a001';
const SKILL_B = '0193b3c0-f1f0-7000-8000-00000000b001';
const NEW_LIBRARY_ROWS = [
  {
    label: 'race',
    entityClass: 'campaign_library_race',
    store: 'campaignLibraryRaces',
    entityId: '0193b3c0-f1f0-7000-8000-00000000c004',
    attemptedValue: {
      name: 'Stonekin',
      kind: 'race',
      points: 25,
      attributeModifiers: { st: 2 },
      traits: [],
      skills: [],
      features: [],
      effects: [],
      variants: [],
      forms: [],
      compatibleRaceKeys: [],
      removesTraits: [],
      removesSkills: [],
      tags: [],
    },
    baseValue: {
      name: 'Stonekin',
      description: 'Server text',
      kind: 'race',
      points: 25,
      attributeModifiers: { st: 2 },
      traits: [],
      skills: [],
      features: [],
      effects: [],
      variants: [],
      forms: [],
      compatibleRaceKeys: [],
      removesTraits: [],
      removesSkills: [],
      tags: [],
    },
  },
  {
    label: 'language',
    entityClass: 'campaign_library_language',
    store: 'campaignLibraryLanguages',
    entityId: '0193b3c0-f1f0-7000-8000-00000000c001',
    attemptedValue: { name: 'Trade', isSignLanguage: false },
    baseValue: { name: 'Trade', description: 'Server text', source: 'B222', isSignLanguage: false },
  },
  {
    label: 'technique',
    entityClass: 'campaign_library_technique',
    store: 'campaignLibraryTechniques',
    entityId: '0193b3c0-f1f0-7000-8000-00000000c002',
    attemptedValue: { name: 'Feint', defaultSkillName: 'Sword', difficulty: 'A' },
    baseValue: {
      name: 'Feint',
      defaultSkillName: 'Sword',
      difficulty: 'A',
      maxLevel: null,
      defaultModifier: 0,
      description: 'Server text',
      source: 'B222',
      prereq: null,
    },
  },
  {
    label: 'maneuver',
    entityClass: 'campaign_library_maneuver',
    store: 'campaignLibraryManeuvers',
    entityId: '0193b3c0-f1f0-7000-8000-00000000c005',
    attemptedValue: { name: 'Lantern Guard', mechanics: { defense: { unavailable: ['parry'] } } },
    baseValue: {
      name: 'Lantern Guard',
      description: 'Server text',
      source: 'C222',
      mechanics: { defense: { unavailable: ['parry'] } },
    },
  },
  {
    label: 'style',
    entityClass: 'campaign_library_style',
    store: 'campaignLibraryStyles',
    entityId: '0193b3c0-f1f0-7000-8000-00000000c003',
    attemptedValue: { name: 'Sword Style', techniques: [], perks: [], skills: [] },
    baseValue: {
      name: 'Sword Style',
      description: 'Server text',
      source: 'B222',
      techniques: [],
      perks: [],
      skills: [],
    },
  },
] as const;

function libraryTable(store: string) {
  return (
    getLocalDb() as unknown as Record<
      string,
      { get: (id: string) => Promise<unknown>; put: (row: unknown) => Promise<unknown> }
    >
  )[store];
}

function categoryRow(
  entityId: string,
  value: Record<string, unknown>,
  overrides: Record<string, unknown> = {},
) {
  return {
    id: entityId,
    campaignId: CAMPAIGN,
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    revision: 5,
    ...value,
    ...overrides,
  };
}

function jwtForUser(userId: string): string {
  const enc = (value: unknown) =>
    btoa(JSON.stringify(value)).replace(/=/g, '').replace(/\+/g, '-').replace(/\//g, '_');
  return `${enc({ alg: 'none', typ: 'JWT' })}.${enc({ sub: userId })}.signature`;
}

function json(body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: { 'content-type': 'application/json' },
  });
}

function skill(id: string, overrides: Partial<LocalLibrarySkill> = {}): LocalLibrarySkill {
  return {
    id,
    campaignId: CAMPAIGN,
    name: id === SKILL_A ? 'Stealth' : 'Climbing',
    attribute: 'DX',
    difficulty: 'A',
    techLevel: null,
    techLevelPolicy: { kind: 'not_applicable' },
    description: 'Server text',
    source: null,
    defaultSpecialization: null,
    specializationPolicy: { kind: 'none' },
    defaults: null,
    prerequisites: null,
    prerequisiteRules: null,
    groups: [],
    tags: [],
    procedures: [],
    situationalModifiers: [],
    effects: [],
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    revision: 5,
    ...overrides,
  } as LocalLibrarySkill;
}

type Outcome = Record<string, unknown>;

/**
 * Route `/sync/operations` to `respond` (which may return a deferred
 * promise to model a slow save) and answer `/sync/cursor` with `cursor()`.
 */
function stubServer(
  respond: (ops: OperationEnvelope[]) => Promise<Outcome[]> | Outcome[],
  cursor: () => unknown[] = () => [],
) {
  const sent: OperationEnvelope[][] = [];
  const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (url.endsWith('/sync/operations')) {
      const { operations } = JSON.parse(String(init?.body)) as { operations: OperationEnvelope[] };
      sent.push(operations);
      return json({ outcomes: await respond(operations) });
    }
    return json({ changes: cursor(), nextCursor: {}, hasMore: {} });
  });
  vi.stubGlobal('fetch', fetchMock);
  return sent;
}

function drain(): Promise<number | undefined> {
  return (
    getSyncOrchestrator() as unknown as { maybeDrainOnce(): Promise<number | undefined> }
  ).maybeDrainOnce();
}

afterEach(async () => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  setRejectionNotifier(null);
  tokenStore.clear();
  resetSyncOrchestratorForTests();
  syncStateStore.reset('synced');
  await resetLocalDb();
});

function login() {
  tokenStore.write({
    accessToken: jwtForUser('owner'),
    refreshToken: 'refresh',
    accessTokenExpiresIn: 0,
  });
  getSyncOrchestrator().setCurrentUser('owner');
}

describe('campaign library outbox path', () => {
  it.each(NEW_LIBRARY_ROWS)(
    'creates a campaign $label locally and adopts the server revision',
    async ({ entityClass, entityId, attemptedValue, store }) => {
      login();
      await enqueueCreate({
        entityClass,
        entityId,
        campaignId: CAMPAIGN,
        attemptedValue,
        humanName: `library ${entityClass.split('_').at(-1)}`,
      });
      const db = getLocalDb();
      const table = libraryTable(store);
      expect(await table?.get(entityId)).toMatchObject({
        id: entityId,
        campaignId: CAMPAIGN,
        revision: -1,
        ...attemptedValue,
      });
      const sent = stubServer((ops) =>
        ops.map((op) => ({ clientOpId: op.clientOpId, status: 'applied', newRevision: 31 })),
      );

      await drain();

      expect(sent[0]?.[0]).toMatchObject({
        entityClass,
        entityId,
        command: 'create',
        parentId: CAMPAIGN,
      });
      expect(sent[0]?.[0]?.attemptedValue).not.toHaveProperty('campaignId');
      expect(await table?.get(entityId)).toMatchObject({ revision: 31 });
      expect(await db.outbox.count()).toBe(0);
    },
  );

  it('keeps a partial entry patch queued ahead of one that does not restate it', async () => {
    const { entityClass, entityId, store, baseValue } = NEW_LIBRARY_ROWS[0];
    await libraryTable(store)?.put(categoryRow(entityId, baseValue));
    const patch = (attemptedValue: Record<string, unknown>) =>
      enqueueEntityPatch({ entityClass, entityId, campaignId: CAMPAIGN, attemptedValue });

    await patch({ description: 'first', restricted: false });
    await patch({ restricted: true });

    const queued = (await getLocalDb().outbox.toArray()).sort((a, b) =>
      a.enqueuedAt.localeCompare(b.enqueuedAt),
    );
    expect(queued.map((op) => op.attemptedValue)).toEqual([
      { description: 'first', restricted: false },
      { restricted: true },
    ]);
    expect(queued[1]?.predecessorClientOpId).toBe(queued[0]?.clientOpId);

    await patch({ restricted: false });
    expect(
      (await getLocalDb().outbox.toArray())
        .sort((a, b) => a.enqueuedAt.localeCompare(b.enqueuedAt))
        .map((op) => op.attemptedValue),
    ).toEqual([{ description: 'first', restricted: false }, { restricted: false }]);
  });

  it.each([
    ['resends an edit whose own fields did not move on the server', 'Old'],
    ['does not treat its own lost acknowledgement as a conflict', 'Mine'],
  ])('%s', async (_name, serverDescription) => {
    login();
    const { entityClass, entityId, store, baseValue } = NEW_LIBRARY_ROWS[0];
    const table = libraryTable(store);
    await table?.put(categoryRow(entityId, { ...baseValue, description: 'Old' }));
    await enqueueEntityPatch({
      entityClass,
      entityId,
      campaignId: CAMPAIGN,
      attemptedValue: { description: 'Mine' },
    });
    let first = true;
    const sent = stubServer((ops) =>
      ops.map((op) => {
        if (!first)
          return { clientOpId: op.clientOpId, status: 'applied', appliedRevision: 7 } as const;
        first = false;
        return {
          clientOpId: op.clientOpId,
          status: 'stale_base',
          latestEntity: {
            ...categoryRow(entityId, baseValue),
            description: serverDescription,
            revision: 6,
          },
        } as const;
      }),
    );

    await drain();
    await drain();

    expect(sent.flat().at(-1)).toMatchObject({ attemptedValue: { description: 'Mine' } });
    expect(await getLocalDb().rejectionToasts.toArray()).toEqual([]);
  });

  it('keeps the earlier patch fields when its stale resend folds into a queued one', async () => {
    login();
    const { entityClass, entityId, store, baseValue } = NEW_LIBRARY_ROWS[0];
    await libraryTable(store)?.put(categoryRow(entityId, { ...baseValue, description: 'Old' }));
    const patch = (attemptedValue: Record<string, unknown>) =>
      enqueueEntityPatch({ entityClass, entityId, campaignId: CAMPAIGN, attemptedValue });
    await patch({ restricted: true });
    let first = true;
    const sent = stubServer(async (ops) => {
      if (first) await patch({ description: 'Mine' });
      return ops.map((op) => {
        if (!first)
          return { clientOpId: op.clientOpId, status: 'applied', appliedRevision: 7 } as const;
        first = false;
        return {
          clientOpId: op.clientOpId,
          status: 'stale_base',
          latestEntity: {
            ...categoryRow(entityId, baseValue),
            description: 'Old',
            revision: 6,
          },
        } as const;
      });
    });

    await drain();
    await drain();

    expect(sent.flat().at(-1)).toMatchObject({
      attemptedValue: { restricted: true, description: 'Mine' },
    });
  });

  it.each(NEW_LIBRARY_ROWS)(
    'rolls back a rejected $label edit with a persisted toast and entry flash',
    async ({ entityClass, entityId, label, store, baseValue }) => {
      login();
      const table = libraryTable(store);
      const before = categoryRow(entityId, baseValue);
      await table?.put(before);
      await enqueueEntityPatch({
        entityClass,
        entityId,
        campaignId: CAMPAIGN,
        attemptedValue: { description: 'Rejected local text' },
        humanName: `library ${label} "${String(baseValue.name)}"`,
      });
      const flashes: FlashEvent[] = [];
      const off = flashBus.subscribePrefix(`${entityClass}:${entityId}:`, (event) =>
        flashes.push(event),
      );
      const toasts: string[] = [];
      setRejectionNotifier((record) => toasts.push(`${record.humanName} — ${record.reason}`));
      const sent = stubServer((ops) =>
        ops.map((op) => ({
          clientOpId: op.clientOpId,
          status: 'rejected',
          reason: 'invalid entry',
        })),
      );

      await drain();
      off();

      expect(sent[0]?.[0]).toMatchObject({ entityClass, entityId, parentId: CAMPAIGN });
      expect(await table?.get(entityId)).toMatchObject({
        id: entityId,
        campaignId: CAMPAIGN,
        revision: 5,
        ...baseValue,
      });
      expect(await getLocalDb().rejectionToasts.toArray()).toEqual([
        expect.objectContaining({ entityId, reason: 'invalid entry', status: 'rejected' }),
      ]);
      expect(toasts).toEqual([`library ${label} "${String(baseValue.name)}" — invalid entry`]);
      expect(flashes.map((event) => event.key)).toEqual([`${entityClass}:${entityId}:entry`]);
    },
  );

  it.each(NEW_LIBRARY_ROWS)(
    'queues same-entry and different-entry $label edits through a slow save',
    async ({ entityClass, entityId, label, store, baseValue }) => {
      login();
      const table = libraryTable(store);
      const otherId = `${entityId.slice(0, -1)}f`;
      await table?.put(categoryRow(entityId, baseValue));
      await table?.put(
        categoryRow(otherId, baseValue, { name: `Other ${String(baseValue.name)}` }),
      );
      await enqueueEntityPatch({
        entityClass,
        entityId,
        campaignId: CAMPAIGN,
        attemptedValue: { description: 'First' },
      });
      let release!: () => void;
      const firstSettles = new Promise<void>((resolve) => {
        release = resolve;
      });
      let revision = 5;
      const sent = stubServer(async (ops) => {
        if (sent.length === 1) await firstSettles;
        return ops.map((op) => ({
          clientOpId: op.clientOpId,
          status: 'applied',
          newRevision: ++revision,
        }));
      });

      const firstDrain = drain();
      await vi.waitFor(() => expect(sent).toHaveLength(1));
      await enqueueEntityPatch({
        entityClass,
        entityId,
        campaignId: CAMPAIGN,
        attemptedValue: { description: 'Second' },
      });
      await enqueueEntityPatch({
        entityClass,
        entityId: otherId,
        campaignId: CAMPAIGN,
        attemptedValue: { description: 'Other entry edit' },
      });
      release();
      await firstDrain;
      await drain();

      const operations = sent.flat();
      expect(
        operations.filter((op) => op.entityId === entityId).map((op) => op.attemptedValue),
      ).toEqual([{ description: 'First' }, { description: 'Second' }]);
      expect(operations).toContainEqual(
        expect.objectContaining({
          entityId: otherId,
          attemptedValue: { description: 'Other entry edit' },
        }),
      );
      expect(await table?.get(entityId)).toMatchObject({ description: 'Second' });
      expect(await table?.get(otherId)).toMatchObject({ description: 'Other entry edit' });
      expect(await getLocalDb().outbox.count()).toBe(0);
      expect(label).toBeTruthy();
    },
  );

  it.each(NEW_LIBRARY_ROWS)(
    'preserves pending $label fields while applying unrelated cursor data',
    async ({ entityClass, entityId, store, baseValue }) => {
      login();
      const table = libraryTable(store);
      await table?.put(categoryRow(entityId, baseValue));
      await enqueueEntityPatch({
        entityClass,
        entityId,
        campaignId: CAMPAIGN,
        attemptedValue: { name: 'Local name', description: 'Local text' },
      });
      stubServer(
        () => [],
        () => [
          {
            entityClass,
            entityId,
            command: 'patch',
            revision: 9,
            data: categoryRow(entityId, baseValue, {
              name: 'Server name',
              description: 'Server rewrite',
              source: 'C333',
              revision: 9,
            }),
          },
        ],
      );

      await getSyncOrchestrator().triggerCursorPull();

      expect(await table?.get(entityId)).toMatchObject({
        name: 'Local name',
        description: 'Local text',
        source: 'C333',
        revision: 9,
      });
    },
  );

  it('creates locally under the campaign, sends it with parentId, and stamps the revision', async () => {
    login();
    await enqueueCreate({
      entityClass: 'campaign_library_skill',
      entityId: SKILL_A,
      campaignId: CAMPAIGN,
      attemptedValue: { name: 'Stealth', attribute: 'DX', difficulty: 'A' },
      humanName: 'library skill "Stealth"',
    });
    const db = getLocalDb();
    expect(await db.campaignLibrarySkills.get(SKILL_A)).toMatchObject({
      campaignId: CAMPAIGN,
      name: 'Stealth',
      revision: -1,
    });
    const sent = stubServer((ops) =>
      ops.map((op) => ({ clientOpId: op.clientOpId, status: 'applied', newRevision: 41 })),
    );

    await drain();

    expect(sent[0]?.[0]).toMatchObject({
      entityClass: 'campaign_library_skill',
      command: 'create',
      parentId: CAMPAIGN,
    });
    // The strict create body never carries the campaign id.
    expect(sent[0]?.[0]?.attemptedValue).not.toHaveProperty('campaignId');
    expect(await db.campaignLibrarySkills.get(SKILL_A)).toMatchObject({ revision: 41 });
    expect(await db.outbox.count()).toBe(0);
    await vi.waitFor(() => expect(syncStateStore.value).toBe('synced'), { timeout: 3000 });
  });

  it('reverts a rejected whole-entry patch, persists the toast and flashes the entry', async () => {
    login();
    const db = getLocalDb();
    await db.campaignLibrarySkills.put(skill(SKILL_A));
    await enqueueEntityPatch({
      entityClass: 'campaign_library_skill',
      entityId: SKILL_A,
      campaignId: CAMPAIGN,
      attemptedValue: { name: 'Stealth', description: 'Rejected text', difficulty: 'H' },
      humanName: 'library skill "Stealth"',
    });
    expect(await db.campaignLibrarySkills.get(SKILL_A)).toMatchObject({
      description: 'Rejected text',
      difficulty: 'H',
    });
    const flashes: FlashEvent[] = [];
    const off = flashBus.subscribePrefix(`campaign_library_skill:${SKILL_A}:`, (event) =>
      flashes.push(event),
    );
    const toasts: string[] = [];
    setRejectionNotifier((record) => toasts.push(`${record.humanName} — ${record.reason}`));
    const sent = stubServer((ops) =>
      ops.map((op) => ({ clientOpId: op.clientOpId, status: 'rejected', reason: 'name taken' })),
    );

    await drain();
    off();

    expect(sent[0]?.[0]).toMatchObject({ command: 'patch', parentId: CAMPAIGN, baseRevision: 5 });
    expect(sent[0]?.[0]?.fieldPath).toBeUndefined();
    expect(await db.campaignLibrarySkills.get(SKILL_A)).toMatchObject({
      description: 'Server text',
      difficulty: 'A',
    });
    expect(await db.rejectionToasts.toArray()).toEqual([
      expect.objectContaining({ entityId: SKILL_A, reason: 'name taken', status: 'rejected' }),
    ]);
    expect(toasts).toEqual(['library skill "Stealth" — name taken']);
    expect(flashes.map((event) => event.key)).toEqual([`campaign_library_skill:${SKILL_A}:entry`]);
    expect(await db.outbox.count()).toBe(0);
  });

  it('queues a same-entry edit behind a slow save and sends the later value last', async () => {
    login();
    const db = getLocalDb();
    await db.campaignLibrarySkills.put(skill(SKILL_A));
    await enqueueEntityPatch({
      entityClass: 'campaign_library_skill',
      entityId: SKILL_A,
      campaignId: CAMPAIGN,
      attemptedValue: { description: 'First' },
    });
    let release!: () => void;
    const firstSettles = new Promise<void>((resolve) => {
      release = resolve;
    });
    let revision = 5;
    const sent = stubServer(async (ops) => {
      if (sent.length === 1) await firstSettles;
      return ops.map((op) => ({
        clientOpId: op.clientOpId,
        status: 'applied',
        newRevision: ++revision,
      }));
    });

    const firstDrain = drain();
    await vi.waitFor(() => expect(sent).toHaveLength(1));
    // The user edits the same entry again while the first save is in flight.
    await enqueueEntityPatch({
      entityClass: 'campaign_library_skill',
      entityId: SKILL_A,
      campaignId: CAMPAIGN,
      attemptedValue: { description: 'Second' },
    });
    const queued = await db.outbox.toArray();
    expect(queued.map((op) => op.status).sort()).toEqual(['in_flight', 'pending']);
    expect(queued.find((op) => op.status === 'pending')?.predecessorClientOpId).toBe(
      queued.find((op) => op.status === 'in_flight')?.clientOpId,
    );
    release();
    await firstDrain;
    await drain();

    expect(
      sent.map((batch) =>
        batch.map((op) => (op.attemptedValue as { description: string }).description),
      ),
    ).toEqual([['First'], ['Second']]);
    expect(await db.campaignLibrarySkills.get(SKILL_A)).toMatchObject({ description: 'Second' });
    expect(await db.outbox.count()).toBe(0);
  });

  it('keeps a different entry edited during a slow save when the first save returns', async () => {
    login();
    const db = getLocalDb();
    await db.campaignLibrarySkills.bulkPut([skill(SKILL_A), skill(SKILL_B)]);
    await enqueueEntityPatch({
      entityClass: 'campaign_library_skill',
      entityId: SKILL_A,
      campaignId: CAMPAIGN,
      attemptedValue: { description: 'A edit' },
    });
    let release!: () => void;
    const firstSettles = new Promise<void>((resolve) => {
      release = resolve;
    });
    const sent = stubServer(
      async (ops) => {
        if (sent.length === 1) await firstSettles;
        return ops.map((op) => ({ clientOpId: op.clientOpId, status: 'applied', newRevision: 20 }));
      },
      // The post-drain pull returns the pre-edit server copy of B.
      () => [
        {
          entityClass: 'campaign_library_skill',
          entityId: SKILL_A,
          command: 'patch',
          revision: 20,
          data: skill(SKILL_A, { description: 'A edit', revision: 20 }),
        },
        {
          entityClass: 'campaign_library_skill',
          entityId: SKILL_B,
          command: 'patch',
          revision: 6,
          data: skill(SKILL_B, { description: 'Server text', revision: 6 }),
        },
      ],
    );
    const firstDrain = drain();
    await vi.waitFor(() => expect(sent).toHaveLength(1));
    await enqueueEntityPatch({
      entityClass: 'campaign_library_skill',
      entityId: SKILL_B,
      campaignId: CAMPAIGN,
      attemptedValue: { description: 'B edit' },
    });
    release();
    await firstDrain;

    expect(await db.campaignLibrarySkills.get(SKILL_A)).toMatchObject({
      description: 'A edit',
      revision: 20,
    });
    expect(await db.campaignLibrarySkills.get(SKILL_B)).toMatchObject({ description: 'B edit' });
    await drain();
    expect(sent.at(-1)?.[0]).toMatchObject({
      entityId: SKILL_B,
      attemptedValue: { description: 'B edit' },
    });
  });

  it('protects every key of a pending whole-entry patch from a stale cursor row (S4)', async () => {
    login();
    const db = getLocalDb();
    await db.campaignLibrarySkills.put(skill(SKILL_A));
    await enqueueEntityPatch({
      entityClass: 'campaign_library_skill',
      entityId: SKILL_A,
      campaignId: CAMPAIGN,
      attemptedValue: { name: 'Stealth (local)', description: 'Local text' },
    });
    stubServer(
      () => [],
      () => [
        {
          entityClass: 'campaign_library_skill',
          entityId: SKILL_A,
          command: 'patch',
          revision: 9,
          data: skill(SKILL_A, {
            name: 'Stealth (server)',
            description: 'Server rewrite',
            source: 'B222',
            revision: 9,
          }),
        },
      ],
    );

    await getSyncOrchestrator().triggerCursorPull();

    expect(await db.campaignLibrarySkills.get(SKILL_A)).toMatchObject({
      name: 'Stealth (local)',
      description: 'Local text',
      source: 'B222',
      revision: 9,
    });
  });

  it('resends a stale-base patch when the server did not touch the edited keys', async () => {
    login();
    const db = getLocalDb();
    await db.campaignLibrarySkills.put(skill(SKILL_A));
    await enqueueEntityPatch({
      entityClass: 'campaign_library_skill',
      entityId: SKILL_A,
      campaignId: CAMPAIGN,
      attemptedValue: { description: 'Mine' },
    });
    const sent = stubServer((ops) =>
      ops.map((op) =>
        sent.length === 1
          ? {
              clientOpId: op.clientOpId,
              status: 'stale_base',
              reason: 'newer server revision',
              // Another device changed only the source.
              latestEntity: skill(SKILL_A, { source: 'B222', revision: 7 }),
            }
          : { clientOpId: op.clientOpId, status: 'applied', newRevision: 8 },
      ),
    );

    await drain();
    const [requeued] = await db.outbox.toArray();
    expect(requeued).toMatchObject({ baseRevision: 7, attemptedValue: { description: 'Mine' } });
    expect(await db.rejectionToasts.count()).toBe(0);
    await drain();
    expect(sent[1]?.[0]).toMatchObject({ baseRevision: 7 });
    expect(await db.campaignLibrarySkills.get(SKILL_A)).toMatchObject({
      description: 'Mine',
      revision: 8,
    });
  });

  it('rolls back a stale-base patch when the server changed an edited key', async () => {
    login();
    const db = getLocalDb();
    await db.campaignLibrarySkills.put(skill(SKILL_A));
    await enqueueEntityPatch({
      entityClass: 'campaign_library_skill',
      entityId: SKILL_A,
      campaignId: CAMPAIGN,
      attemptedValue: { description: 'Mine' },
    });
    stubServer((ops) =>
      ops.map((op) => ({
        clientOpId: op.clientOpId,
        status: 'stale_base',
        reason: 'newer server revision',
        latestEntity: skill(SKILL_A, { description: 'Theirs', revision: 7 }),
      })),
    );

    await drain();

    expect(await db.campaignLibrarySkills.get(SKILL_A)).toMatchObject({
      description: 'Theirs',
      revision: 7,
    });
    expect(await db.rejectionToasts.count()).toBe(1);
    expect(await db.outbox.count()).toBe(0);
  });

  it('restores a library entry whose delete the server rejects', async () => {
    login();
    const db = getLocalDb();
    await db.campaignLibrarySkills.put(skill(SKILL_A));
    await enqueueDelete({
      entityClass: 'campaign_library_skill',
      entityId: SKILL_A,
      campaignId: CAMPAIGN,
      humanName: 'library skill "Stealth"',
    });
    expect(await db.campaignLibrarySkills.get(SKILL_A)).toBeUndefined();
    const sent = stubServer((ops) =>
      ops.map((op) => ({
        clientOpId: op.clientOpId,
        status: 'unauthorized',
        reason: 'owner required',
      })),
    );

    await drain();

    expect(sent[0]?.[0]).toMatchObject({ command: 'delete', parentId: CAMPAIGN });
    expect(await db.campaignLibrarySkills.get(SKILL_A)).toMatchObject({ name: 'Stealth' });
    expect(await db.rejectionToasts.toArray()).toEqual([
      expect.objectContaining({ status: 'unauthorized', reason: 'owner required' }),
    ]);
  });
});

describe('offline book moves followed by modifier edits', () => {
  it.each([null, 'applicability', 'description'] as const)(
    'reconciles server-rewritten references without excusing a concurrent %s change',
    async (conflictingKey) => {
      const db = getLocalDb();
      const BOOK = '0193b3c0-f1f0-7000-8000-00000000d001';
      const OTHER_BOOK = '0193b3c0-f1f0-7000-8000-00000000d002';
      const TRAIT = '0193b3c0-f1f0-7000-8000-00000000d003';
      const MODIFIER = '0193b3c0-f1f0-7000-8000-00000000d004';
      await db.campaignLibrarySources.bulkPut(
        [BOOK, OTHER_BOOK].map((id) => ({
          id,
          campaignId: CAMPAIGN,
          name: id,
          abbreviation: id,
        })) as never,
      );
      await db.campaignLibraryTraits.put({
        ...libraryTraitOut.parse({
          ...categoryRow(TRAIT, {}),
          name: 'Luck',
          key: 'luck',
          sourceId: BOOK,
          kind: 'advantage',
          basePoints: 15,
          pointsPerLevel: null,
          maxLevel: null,
          description: null,
          source: null,
          availableModifiers: [],
          variants: [],
          effects: [],
          tags: [],
        }),
        revision: 5,
      });
      const applicabilityAt = (sourceId: string) => ({
        universal: false,
        traitKinds: [],
        traitTags: [],
        traits: [{ section: 'traits' as const, kind: 'advantage', key: 'luck', sourceId }],
      });
      const before = libraryModifierOut.parse({
        ...categoryRow(MODIFIER, {}),
        name: 'Reliable',
        key: 'reliable',
        category: 'enhancement',
        description: 'Original',
        calculation: fixedCalculation({ modifier: { value: 10, unit: 'percentage' } }),
        applicability: applicabilityAt(BOOK),
      });
      await db.campaignLibraryModifiers.put(before);

      // No authenticated sync session exists while these real mutations queue.
      await patchLibraryEntries(CAMPAIGN, 'traits', [
        { id: TRAIT, name: 'Luck', body: { sourceId: OTHER_BOOK } },
      ]);
      await updateLibraryEntry(CAMPAIGN, 'modifiers', MODIFIER, {
        applicability: applicabilityAt(BOOK),
        description: 'Local edit',
      });
      expect(await db.campaignLibraryModifiers.get(MODIFIER)).toMatchObject({
        applicability: applicabilityAt(OTHER_BOOK),
        description: 'Local edit',
      });
      expect(await db.outbox.count()).toBe(2);

      const latest = {
        ...before,
        revision: 7,
        applicability: {
          ...applicabilityAt(OTHER_BOOK),
          ...(conflictingKey === 'applicability'
            ? { advisory: 'Another device changed this rule' }
            : {}),
        },
        description: conflictingKey === 'description' ? 'Other device text' : 'Original',
      };
      const flashes: FlashEvent[] = [];
      const off = flashBus.subscribePrefix(`campaign_library_modifier:${MODIFIER}:`, (event) =>
        flashes.push(event),
      );
      const notices: string[] = [];
      setRejectionNotifier((record) => notices.push(record.reason));
      let modifierAttempts = 0;
      const sent = stubServer((ops) =>
        ops.map((op) => {
          if (op.entityId === TRAIT)
            return { clientOpId: op.clientOpId, status: 'applied', newRevision: 6 };
          modifierAttempts++;
          return modifierAttempts === 1
            ? {
                clientOpId: op.clientOpId,
                status: 'stale_base',
                reason: 'newer server revision',
                latestEntity: latest,
              }
            : { clientOpId: op.clientOpId, status: 'applied', newRevision: 8 };
        }),
      );
      login();
      await drain();

      expect(await db.campaignLibraryTraits.get(TRAIT)).toMatchObject({
        sourceId: OTHER_BOOK,
        revision: 6,
      });
      // Referencing edits wait for the earlier library move to settle. They
      // cannot share its request: a refused move must not strand references.
      expect(modifierAttempts).toBe(0);
      await drain();
      if (conflictingKey) {
        expect(await db.campaignLibraryModifiers.get(MODIFIER)).toMatchObject(latest);
        expect(await db.outbox.count()).toBe(0);
        expect(await db.rejectionToasts.toArray()).toEqual([
          expect.objectContaining({
            entityId: MODIFIER,
            status: 'rejected',
            reason: 'newer server revision',
          }),
        ]);
        expect(notices).toEqual(['newer server revision']);
        expect(flashes.map((event) => event.key)).toEqual([
          `campaign_library_modifier:${MODIFIER}:entry`,
        ]);
        expect(modifierAttempts).toBe(1);
      } else {
        expect(await db.campaignLibraryModifiers.get(MODIFIER)).toMatchObject({
          applicability: applicabilityAt(OTHER_BOOK),
          description: 'Local edit',
          revision: 7,
        });
        expect(await db.outbox.toArray()).toEqual([
          expect.objectContaining({
            entityId: MODIFIER,
            status: 'pending',
            baseRevision: 7,
            attemptedValue: {
              applicability: applicabilityAt(OTHER_BOOK),
              description: 'Local edit',
            },
          }),
        ]);
        await drain();
        expect(sent.flat().filter((op) => op.entityId === MODIFIER)).toEqual([
          expect.objectContaining({ baseRevision: 5 }),
          expect.objectContaining({
            baseRevision: 7,
            attemptedValue: {
              applicability: applicabilityAt(OTHER_BOOK),
              description: 'Local edit',
            },
          }),
        ]);
        expect(await db.campaignLibraryModifiers.get(MODIFIER)).toMatchObject({
          applicability: applicabilityAt(OTHER_BOOK),
          description: 'Local edit',
          revision: 8,
        });
        expect(await db.outbox.count()).toBe(0);
        expect(await db.rejectionToasts.count()).toBe(0);
        expect(notices).toEqual([]);
        expect(flashes).toEqual([]);
      }
      off();
    },
  );
});

describe('whole-entry patch coalescing (S3/S13)', () => {
  it('replaces a pending patch for the same entry and keeps the original baseline', async () => {
    const db = getLocalDb();
    await db.campaignLibrarySkills.put(skill(SKILL_A));
    for (const description of ['One', 'Two', 'Three']) {
      await enqueueEntityPatch({
        entityClass: 'campaign_library_skill',
        entityId: SKILL_A,
        campaignId: CAMPAIGN,
        attemptedValue: { description },
      });
    }
    const ops = await db.outbox.toArray();
    expect(ops).toHaveLength(1);
    expect(ops[0]).toMatchObject({
      attemptedValue: { description: 'Three' },
      prevValue: expect.objectContaining({ description: 'Server text' }),
      coalesceKey: `${SKILL_A}|`,
    });
  });

  it('rejects library operations without their campaign id', async () => {
    await expect(
      enqueueCreate({
        entityClass: 'campaign_library_skill',
        entityId: SKILL_A,
        attemptedValue: { name: 'Stealth' },
      }),
    ).rejects.toThrow(/campaign id/);
  });
});

describe('race and campaign rebase ordering', () => {
  it('retries an unchanged stale race before the campaign move and later race choice', async () => {
    login();
    const characterId = '0193b3c0-f1f0-7000-8000-00000000c010';
    const campaignA = CAMPAIGN;
    const campaignB = '0193b3c0-f1f0-7000-8000-00000000ca02';
    const raceA = '0193b3c0-f1f0-7000-8000-00000000c011';
    const raceB = '0193b3c0-f1f0-7000-8000-00000000c012';
    const db = getLocalDb();
    await db.characters.put({
      id: characterId,
      ownerId: 'owner',
      campaignId: campaignA,
      name: 'Race rebase',
      st: 10,
      dx: 10,
      iq: 10,
      ht: 10,
      race: HUMAN_RACE,
      revision: 5,
    } as never);
    const selectedRace = (raceId: string) => ({
      ...HUMAN_RACE,
      selection: { ...HUMAN_RACE.selection, raceId },
    });
    await enqueueFieldPatch({
      entityClass: 'character',
      entityId: characterId,
      fieldPath: 'race',
      attemptedValue: selectedRace(raceA),
    });
    await enqueueFieldPatch({
      entityClass: 'character',
      entityId: characterId,
      fieldPath: 'campaignId',
      attemptedValue: campaignB,
    });
    await enqueueFieldPatch({
      entityClass: 'character',
      entityId: characterId,
      fieldPath: 'race',
      attemptedValue: selectedRace(raceB),
    });
    const initial = (await db.outbox.orderBy('enqueuedAt').toArray()).find(
      (op) => op.fieldPath === 'race',
    );
    if (!initial) throw new Error('first race patch was not queued');
    const sent = stubServer((ops) =>
      ops.map((op) =>
        sent.length === 1
          ? {
              clientOpId: op.clientOpId,
              status: 'stale_base',
              reason: 'newer character revision',
              latestEntity: {
                id: characterId,
                campaignId: campaignA,
                race: HUMAN_RACE,
                revision: 8,
              },
            }
          : { clientOpId: op.clientOpId, status: 'applied', newRevision: 9 + sent.length },
      ),
    );

    await drain();
    expect(sent[0]?.map((op) => op.fieldPath)).toEqual(['race']);
    const [rebased] = await db.outbox.orderBy('enqueuedAt').toArray();
    expect(rebased).toMatchObject({ clientOpId: initial.clientOpId, baseRevision: 8 });
    await drain();
    expect(sent[1]?.[0]).toMatchObject({ clientOpId: initial.clientOpId, fieldPath: 'race' });
    await drain();
    expect(sent[2]?.[0]?.fieldPath).toBe('campaignId');
    await drain();
    expect(sent[3]?.[0]).toMatchObject({ fieldPath: 'race', attemptedValue: selectedRace(raceB) });
    expect(await db.outbox.count()).toBe(0);
  });
});
