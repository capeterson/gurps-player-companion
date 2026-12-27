import { afterEach, describe, expect, it, vi } from 'vitest';
import { resolveManeuverIntent } from '../../shared/domain/maneuvers.ts';
import { campaignHouseRules } from '../../shared/schemas/campaign.ts';
import { type ManeuverSelection, maneuverIntent } from '../../shared/schemas/maneuver.ts';
import type {
  OperationEnvelope,
  OperationOutcome,
  SyncCursorChange,
} from '../../shared/schemas/sync.ts';
import { getLocalDb, resetLocalDb } from '../db/dexie.ts';
import { tokenStore } from '../lib/tokenStore.ts';
import { flashBus, makeFlashKey } from './flashBus.ts';
import {
  MANEUVER_ACCESS_LOST,
  MANEUVER_DEFINITION_CHANGED,
  MANEUVER_FIELD,
  MANEUVER_PREDECESSOR_CHANGED,
  MANEUVER_SCOPE_CHANGED,
} from './localManeuvers.ts';
import { getSyncOrchestrator, resetSyncOrchestratorForTests } from './orchestrator.ts';
import {
  enqueueCreate,
  enqueueEntityPatch,
  enqueueFieldPatch,
  enqueueManeuver,
  newLocalCombat,
} from './outbox.ts';

const CHARACTER = '0193b3c0-f1f0-7000-8000-00000000a001';
const CAMPAIGN = '0193b3c0-f1f0-7000-8000-00000000a002';
const DEFINITION = '0193b3c0-f1f0-7000-8000-00000000a003';
const FIRST = '0193b3c0-f1f0-7000-8000-00000000a004';
const SECOND = '0193b3c0-f1f0-7000-8000-00000000a005';
const OWNER = '0193b3c0-f1f0-7000-8000-00000000a006';
const THIRD = '0193b3c0-f1f0-7000-8000-00000000a007';
const FOURTH = '0193b3c0-f1f0-7000-8000-00000000a008';
const NEXT_CAMPAIGN = '0193b3c0-f1f0-7000-8000-00000000a009';
const NOW = '2026-01-01T00:00:00.000Z';
const defaults = { hp: 10, fp: 10 };
const scope = { campaignId: CAMPAIGN, assignment: 0 };
const definition = {
  id: DEFINITION,
  campaignId: CAMPAIGN,
  name: 'Moonlit Watch',
  description: 'Bring the silver lantern.',
  mechanics: { attack: { mode: 'none' as const } },
  createdAt: NOW,
  updatedAt: NOW,
  revision: 4,
};

async function seed() {
  const encode = (value: object) => btoa(JSON.stringify(value)).replace(/=/g, '');
  tokenStore.write({
    accessToken: `${encode({ alg: 'none' })}.${encode({ sub: OWNER })}.signature`,
    refreshToken: 'refresh',
    accessTokenExpiresIn: 0,
  });
  getSyncOrchestrator().setCurrentUser(OWNER);
  const db = getLocalDb();
  await db.campaigns.put({
    id: CAMPAIGN,
    ownerId: OWNER,
    name: 'Test Campaign',
    description: null,
    pointTarget: null,
    disadvantageCap: null,
    quirkCap: null,
    createdAt: NOW,
    updatedAt: NOW,
    revision: 2,
  });
  await db.characters.put({
    id: CHARACTER,
    ownerId: OWNER,
    campaignId: CAMPAIGN,
    name: 'Test Character',
    st: 10,
    dx: 10,
    iq: 10,
    ht: 10,
    hpMod: 0,
    willMod: 0,
    perMod: 0,
    fpMod: 0,
    speedQuarterMod: 0,
    moveMod: 0,
    age: null,
    height: null,
    weight: null,
    birthdate: null,
    appearance: null,
    dismissedWarnings: [],
    activeConditionGroups: [],
    createdAt: NOW,
    updatedAt: NOW,
    revision: 7,
  });
  await db.characterCombat.put({
    ...newLocalCombat(CHARACTER, 10, 10),
    maneuver: 'Feint',
    revision: 8,
  });
  return db;
}

function stubServer(respond: (ops: OperationEnvelope[]) => OperationOutcome[] = () => []) {
  const sent: OperationEnvelope[][] = [];
  const changes: SyncCursorChange[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      if (String(input).endsWith('/sync/operations')) {
        const { operations } = JSON.parse(String(init?.body)) as {
          operations: OperationEnvelope[];
        };
        sent.push(operations);
        return Response.json({ outcomes: respond(operations) });
      }
      return Response.json({
        changes: changes.splice(0),
        accessible: { characterIds: [CHARACTER], campaignIds: [CAMPAIGN] },
        nextCursor: {},
        hasMore: {},
      });
    }),
  );
  return { sent, changes };
}

function drain() {
  // Use the same one-cycle seam as the existing outbox integration tests.
  const orchestrator = getSyncOrchestrator() as unknown as {
    maybeDrainOnce(manual: boolean): Promise<unknown>;
  };
  return orchestrator.maybeDrainOnce(true);
}

afterEach(async () => {
  resetSyncOrchestratorForTests();
  tokenStore.clear();
  vi.unstubAllGlobals();
  await resetLocalDb();
});

describe('local-first maneuver declarations', () => {
  it('protects the projection from stale pulls, preserves newer intent over a rejection, and restores legacy text without clobbering pools', async () => {
    const db = await seed();
    const { sent, changes } = stubServer((ops) =>
      ops.map((op) =>
        op.fieldPath === MANEUVER_FIELD
          ? {
              clientOpId: op.clientOpId,
              status: 'rejected',
              reason: 'Choose a different maneuver.',
            }
          : { clientOpId: op.clientOpId, status: 'applied', newRevision: 11 },
      ),
    );
    await enqueueManeuver(
      CHARACTER,
      scope,
      defaults,
      { kind: 'custom', label: '  Attack  ' },
      FIRST,
    );
    await enqueueManeuver(CHARACTER, scope, defaults, { kind: 'clear' }, SECOND);
    expect(await db.characterCombat.get(CHARACTER)).toMatchObject({
      maneuver: null,
      maneuverSelection: { kind: 'clear', declarationId: SECOND },
    });
    expect((await db.outbox.get(SECOND))?.attemptedValue).toMatchObject({ previousId: FIRST });
    await enqueueFieldPatch({
      entityClass: 'character_combat',
      entityId: CHARACTER,
      fieldPath: 'currentHp',
      attemptedValue: 6,
    });
    changes.push({
      entityClass: 'character_combat',
      entityId: CHARACTER,
      command: 'patch',
      revision: 10,
      data: { ...newLocalCombat(CHARACTER, 9, 3), maneuver: 'Feint', revision: 10 },
    });
    await getSyncOrchestrator().triggerCursorPull();
    expect(await db.characterCombat.get(CHARACTER)).toMatchObject({
      maneuver: null,
      currentHp: 6,
      currentFp: 3,
    });
    const pulse = vi.fn();
    const stop = flashBus.subscribe(
      makeFlashKey('character_combat', CHARACTER, MANEUVER_FIELD),
      pulse,
    );
    try {
      await expect(drain()).rejects.toThrow('Some changes could not be saved');
      expect(sent[0]?.filter((op) => op.fieldPath === MANEUVER_FIELD)).toEqual([
        expect.objectContaining({
          clientOpId: FIRST,
          attemptedValue: {
            kind: 'custom',
            label: 'Attack',
            declarationId: FIRST,
            previousId: null,
            assignment: 0,
          },
        }),
      ]);
      expect(await db.characterCombat.get(CHARACTER)).toMatchObject({
        maneuver: null,
        maneuverSelection: { declarationId: SECOND },
      });
      expect(await db.outbox.get(SECOND)).toMatchObject({ attemptedValue: { previousId: null } });
      expect(pulse).toHaveBeenCalledWith(expect.objectContaining({ operationId: FIRST }));
      await expect(drain()).rejects.toThrow('Some changes could not be saved');
      expect(await db.characterCombat.get(CHARACTER)).toMatchObject({
        maneuver: 'Feint',
        maneuverSelection: null,
        currentHp: 6,
        currentFp: 3,
      });
      expect(await db.rejectionToasts.get(SECOND)).toMatchObject({
        humanName: 'maneuver',
        reason: 'Choose a different maneuver.',
      });
    } finally {
      stop();
    }
  });

  it('waits for the exact optimistic definition and does not send its later edit ahead of the declaration', async () => {
    const db = await seed();
    const { id, campaignId, name, description, mechanics } = definition;
    const body = { name, description, mechanics };
    await enqueueCreate({
      entityClass: 'campaign_library_maneuver',
      entityId: id,
      campaignId,
      attemptedValue: body,
    });
    const optimistic = await db.campaignLibraryManeuvers.get(id);
    if (!optimistic)
      throw new Error('The local creation did not materialize a maneuver definition');
    await enqueueManeuver(
      CHARACTER,
      scope,
      defaults,
      { kind: 'campaign', definition: optimistic },
      FIRST,
    );
    expect((await db.outbox.get(FIRST))?.attemptedValue).not.toHaveProperty('definitionRevision');
    await enqueueEntityPatch({
      entityClass: 'campaign_library_maneuver',
      entityId: id,
      campaignId,
      attemptedValue: { name: 'Revised Watch' },
    });
    const { sent } = stubServer((ops) =>
      ops.map((op) => ({
        clientOpId: op.clientOpId,
        status: 'applied',
        newRevision: 15,
        ...(op.command === 'create' ? { latestEntity: { ...optimistic, revision: 15 } } : {}),
      })),
    );
    await drain();
    expect(sent[0]?.map((op) => op.command)).toEqual(['create']);
    expect(await db.characterCombat.get(CHARACTER)).toMatchObject({
      maneuver: 'Moonlit Watch',
      maneuverSelection: { definitionRevision: 15 },
    });
    await drain();
    expect(sent[1]).toHaveLength(1);
    expect(sent[1]?.[0]).toMatchObject({
      clientOpId: FIRST,
      attemptedValue: {
        kind: 'campaign',
        definitionId: DEFINITION,
        definitionRevision: 15,
      },
    });
    expect(sent[1]?.[0]?.prevValue).toBeUndefined();
    expect(sent[1]?.[0]?.attemptedValue).not.toHaveProperty('mechanics');
    await drain();
    expect(sent[2]?.map((op) => op.attemptedValue)).toEqual([{ name: 'Revised Watch' }]);
  });

  it.each([{ kind: 'custom', label: 'New independent intent' }, { kind: 'clear' }] as const)(
    'reconciles an upload-first unavailable definition without discarding a later $kind',
    async (successor) => {
      const db = await seed();
      await db.campaignLibraryManeuvers.put(definition);
      const current = await db.characterCombat.get(CHARACTER);
      await enqueueManeuver(CHARACTER, scope, defaults, { kind: 'campaign', definition }, FIRST);
      await enqueueManeuver(CHARACTER, scope, defaults, successor, SECOND);
      await enqueueManeuver(CHARACTER, scope, defaults, { kind: 'campaign', definition }, THIRD);
      const { sent } = stubServer((operations) =>
        operations.map(({ clientOpId }) =>
          clientOpId === FIRST
            ? {
                clientOpId,
                status: 'rejected',
                reason: MANEUVER_DEFINITION_CHANGED,
                maneuverFailure: 'definition_unavailable',
                latestEntity: current,
              }
            : { clientOpId, status: 'applied', newRevision: 10 },
        ),
      );
      // Drain first, without a cursor redaction or a local failure flag.
      await expect(drain()).rejects.toThrow('Some changes could not be saved');
      expect(sent.flat().map((op) => op.clientOpId)).toEqual([FIRST]);
      expect(await db.campaignLibraryManeuvers.get(DEFINITION)).toBeUndefined();
      expect(await db.outbox.get(THIRD)).toBeUndefined();
      expect(await db.rejectionToasts.get(THIRD)).toMatchObject({
        reason: MANEUVER_DEFINITION_CHANGED,
      });
      expect(await db.characterCombat.get(CHARACTER)).toMatchObject({
        maneuverSelection: { ...successor, declarationId: SECOND },
        maneuverWithheld: false,
      });
      expect(await db.outbox.get(SECOND)).toMatchObject({
        attemptedValue: { ...successor, previousId: null },
        prevValue: { maneuver: 'Feint', maneuverSelection: null },
      });
      await drain();
      expect(sent.flat().map((op) => op.clientOpId)).toEqual([FIRST, SECOND]);
      expect(JSON.stringify(await db.rejectionToasts.toArray())).not.toContain(definition.name);
    },
  );

  it.each([{ kind: 'custom', label: 'New independent intent' }, { kind: 'clear' }] as const)(
    'rebases a cursor-first $kind onto the authorized typed declaration before a revoked chain',
    async (survivor) => {
      const db = await seed();
      await db.campaignLibraryManeuvers.put(definition);
      let current: ManeuverSelection | null = null;
      let revision = 8;
      const { sent, changes } = stubServer((operations) =>
        operations.map(({ clientOpId, attemptedValue }) => {
          try {
            current = resolveManeuverIntent(maneuverIntent.parse(attemptedValue), {
              ...scope,
              current,
            });
            return { clientOpId, status: 'applied', newRevision: ++revision };
          } catch {
            return { clientOpId, status: 'rejected', reason: 'Wrong previous declaration.' };
          }
        }),
      );
      await enqueueManeuver(
        CHARACTER,
        scope,
        defaults,
        { kind: 'custom', label: 'Already accepted' },
        FIRST,
      );
      await drain();
      await enqueueManeuver(CHARACTER, scope, defaults, { kind: 'campaign', definition }, SECOND);
      await enqueueManeuver(CHARACTER, scope, defaults, { kind: 'campaign', definition }, THIRD);
      await enqueueManeuver(CHARACTER, scope, defaults, survivor, FOURTH);
      changes.push({
        entityClass: 'campaign_library_maneuver',
        entityId: DEFINITION,
        command: 'delete',
        revision: 12,
        redacted: true,
      });
      await getSyncOrchestrator().triggerCursorPull();
      expect(await db.outbox.get(SECOND)).toBeUndefined();
      expect(await db.outbox.get(THIRD)).toBeUndefined();
      expect(await db.outbox.get(FOURTH)).toMatchObject({
        attemptedValue: { ...survivor, previousId: FIRST },
        prevValue: { maneuverSelection: { declarationId: FIRST, label: 'Already accepted' } },
      });
      await drain();
      expect(sent.flat().map((op) => op.clientOpId)).toEqual([FIRST, FOURTH]);
      expect(current).toMatchObject({ ...survivor, declarationId: FOURTH });
    },
  );

  it('holds a successor when the accepted baseline itself is revoked, then uses the fresh projection', async () => {
    const db = await seed();
    await db.campaignLibraryManeuvers.put(definition);
    const combat = newLocalCombat(CHARACTER, 10, 10);
    await db.characterCombat.put({
      ...combat,
      revision: 10,
      maneuver: definition.name,
      maneuverSelection: {
        kind: 'campaign',
        declarationId: FIRST,
        ...scope,
        definitionId: DEFINITION,
        definitionRevision: definition.revision,
        label: definition.name,
        mechanics: definition.mechanics,
      },
    });
    await enqueueManeuver(CHARACTER, scope, defaults, { kind: 'clear' }, SECOND);
    const { sent, changes } = stubServer((operations) =>
      operations.map(({ clientOpId }) => ({ clientOpId, status: 'applied', newRevision: 15 })),
    );
    changes.push({
      entityClass: 'campaign_library_maneuver',
      entityId: DEFINITION,
      command: 'delete',
      revision: 12,
      redacted: true,
    });
    await getSyncOrchestrator().triggerCursorPull();
    expect(await db.outbox.get(SECOND)).toMatchObject({
      localManeuver: { awaitingBaseline: true },
      prevValue: { maneuver: null, maneuverSelection: null, maneuverWithheld: true },
    });
    await drain();
    expect(sent).toHaveLength(0);
    changes.push({
      entityClass: 'character_combat',
      entityId: CHARACTER,
      command: 'patch',
      revision: 14,
      data: {
        ...combat,
        revision: 14,
        maneuver: 'Another device’s choice',
        maneuverSelection: {
          kind: 'custom',
          declarationId: THIRD,
          label: 'Another device’s choice',
        },
      },
    });
    await getSyncOrchestrator().triggerCursorPull();
    await drain();
    expect(sent.flat()).toEqual([
      expect.objectContaining({
        clientOpId: SECOND,
        baseRevision: 14,
        attemptedValue: expect.objectContaining({ previousId: THIRD }),
      }),
    ]);
  });

  it('does not infer an empty baseline for a delivery-uncertain first declaration until combat is backfilled', async () => {
    const db = await seed();
    await db.characterCombat.delete(CHARACTER);
    await db.campaignLibraryManeuvers.put(definition);
    await enqueueManeuver(CHARACTER, scope, defaults, { kind: 'campaign', definition }, FIRST);
    await db.outbox.update(FIRST, { status: 'transient_retry', deliveryUncertain: true });
    await enqueueManeuver(CHARACTER, scope, defaults, { kind: 'clear' }, SECOND);
    const { sent, changes } = stubServer((operations) =>
      operations.map(({ clientOpId }) => ({ clientOpId, status: 'applied', newRevision: 15 })),
    );
    changes.push({
      entityClass: 'campaign_library_maneuver',
      entityId: DEFINITION,
      command: 'delete',
      revision: 12,
      redacted: true,
    });
    await getSyncOrchestrator().triggerCursorPull();
    await drain();
    expect(sent).toHaveLength(0);
    // The complete next combat backfill names the character as readable but
    // returns no row; the original upload did not create its combat state.
    await getSyncOrchestrator().triggerCursorPull();
    await drain();
    expect(sent.flat()).toEqual([
      expect.objectContaining({
        clientOpId: SECOND,
        attemptedValue: expect.objectContaining({ previousId: null }),
      }),
    ]);
  });

  it('keeps the authoritative accepted snapshot when an upload discovers an ordinary definition deletion', async () => {
    const db = await seed();
    await db.campaignLibraryManeuvers.put(definition);
    const accepted = {
      ...newLocalCombat(CHARACTER, 10, 10),
      revision: 10,
      maneuver: definition.name,
      maneuverSelection: {
        kind: 'campaign' as const,
        declarationId: FIRST,
        campaignId: CAMPAIGN,
        assignment: 0,
        definitionId: DEFINITION,
        definitionRevision: definition.revision,
        label: definition.name,
        mechanics: definition.mechanics,
      },
    };
    await db.characterCombat.put(accepted);
    await enqueueManeuver(CHARACTER, scope, defaults, { kind: 'campaign', definition }, SECOND);
    stubServer((operations) =>
      operations.map(({ clientOpId }) => ({
        clientOpId,
        status: 'rejected',
        maneuverFailure: 'definition_unavailable',
        reason: MANEUVER_DEFINITION_CHANGED,
        latestEntity: accepted,
      })),
    );
    await expect(drain()).rejects.toThrow('Some changes could not be saved');
    expect(await db.campaignLibraryManeuvers.get(DEFINITION)).toBeUndefined();
    expect(await db.characterCombat.get(CHARACTER)).toMatchObject({
      maneuver: definition.name,
      maneuverSelection: accepted.maneuverSelection,
      maneuverWithheld: false,
    });
  });

  it('keeps the offered rules source in an offline declaration instead of adopting a changed campaign policy', async () => {
    const db = await seed();
    const proposal = {
      kind: 'catalog',
      key: 'committed_attack',
      variant: 'determined',
      source: 'revised',
    } as const;
    await db.campaigns.update(CAMPAIGN, {
      houseRules: campaignHouseRules.parse({ combatOptions: { committed_attack: 'revised' } }),
    });
    await enqueueManeuver(CHARACTER, scope, defaults, proposal, FIRST);
    await db.campaigns.update(CAMPAIGN, {
      houseRules: campaignHouseRules.parse({ combatOptions: { committed_attack: 'martial_arts' } }),
    });
    await expect(enqueueManeuver(CHARACTER, scope, defaults, proposal, SECOND)).rejects.toThrow(
      'rules source changed',
    );
    const { sent } = stubServer((operations) =>
      operations.map(({ clientOpId }) => ({
        clientOpId,
        status: 'rejected',
        reason: 'Choose a maneuver using the currently enabled rules source.',
      })),
    );
    await expect(drain()).rejects.toThrow('Some changes could not be saved');
    expect(sent[0]?.[0]).toMatchObject({
      clientOpId: FIRST,
      attemptedValue: { scope: { campaignId: CAMPAIGN, source: 'revised' } },
    });
    expect(sent[0]?.[0]?.attemptedValue).not.toHaveProperty('source');
    expect(await db.outbox.get(SECOND)).toBeUndefined();
  });

  it('withdraws a trigger when its preceding Wait fails, then replays an independent choice', async () => {
    const db = await seed();
    await enqueueManeuver(
      CHARACTER,
      scope,
      defaults,
      {
        kind: 'catalog',
        key: 'wait',
        wait: { trigger: 'Door opens', response: 'attack' },
      },
      FIRST,
    );
    await enqueueManeuver(
      CHARACTER,
      scope,
      defaults,
      {
        kind: 'trigger_wait',
        defended: false,
        expectedId: FIRST,
      },
      SECOND,
    );
    await enqueueManeuver(CHARACTER, scope, defaults, { kind: 'clear' }, THIRD);
    const { sent } = stubServer((operations) =>
      operations.map(({ clientOpId }) =>
        clientOpId === FIRST
          ? { clientOpId, status: 'rejected', reason: 'The current maneuver changed.' }
          : { clientOpId, status: 'applied', newRevision: 10 },
      ),
    );
    const pulse = vi.fn();
    const stop = flashBus.subscribe(
      makeFlashKey('character_combat', CHARACTER, MANEUVER_FIELD),
      pulse,
    );
    try {
      await expect(drain()).rejects.toThrow('Some changes could not be saved');
      await drain();
      expect(sent.flat().map((op) => op.clientOpId)).toEqual([FIRST, THIRD]);
      expect(pulse).toHaveBeenCalledWith(
        expect.objectContaining({ operationId: SECOND, reason: MANEUVER_PREDECESSOR_CHANGED }),
      );
      expect(await db.rejectionToasts.get(SECOND)).toMatchObject({
        reason: MANEUVER_PREDECESSOR_CHANGED,
      });
    } finally {
      stop();
    }
  });

  it('withdraws all declarations when the character is no longer writable', async () => {
    const db = await seed();
    await enqueueManeuver(
      CHARACTER,
      scope,
      defaults,
      { kind: 'custom', label: 'No longer writable' },
      FIRST,
    );
    await enqueueManeuver(CHARACTER, scope, defaults, { kind: 'clear' }, SECOND);
    const { sent } = stubServer((operations) =>
      operations.map(({ clientOpId }) => ({ clientOpId, status: 'unauthorized' })),
    );
    await expect(drain()).rejects.toThrow('Some changes could not be saved');
    await drain();
    expect(sent.flat().map((op) => op.clientOpId)).toEqual([FIRST]);
    expect(await db.outbox.get(SECOND)).toBeUndefined();
    expect(await db.characterCombat.get(CHARACTER)).toMatchObject({
      maneuver: null,
      maneuverSelection: null,
      maneuverWithheld: true,
    });
    expect(await db.rejectionToasts.get(FIRST)).toMatchObject({ reason: MANEUVER_ACCESS_LOST });
  });

  it('does not silently upgrade a changed definition acknowledgement', async () => {
    const db = await seed();
    await db.campaignLibraryManeuvers.put(definition);
    await enqueueEntityPatch({
      entityClass: 'campaign_library_maneuver',
      entityId: DEFINITION,
      campaignId: CAMPAIGN,
      attemptedValue: { name: 'My Watch' },
    });
    const optimistic = await db.campaignLibraryManeuvers.get(DEFINITION);
    if (!optimistic) throw new Error('The queued edit did not leave a maneuver definition');
    await enqueueManeuver(
      CHARACTER,
      scope,
      defaults,
      { kind: 'campaign', definition: optimistic },
      FIRST,
    );
    const { sent } = stubServer((ops) =>
      ops.map((op) => ({
        clientOpId: op.clientOpId,
        status: 'applied',
        newRevision: 6,
        latestEntity: { ...optimistic, description: 'Different server text', revision: 6 },
      })),
    );
    await drain();
    await drain();
    expect(sent.flat().map((op) => op.entityClass)).toEqual(['campaign_library_maneuver']);
    expect(await db.characterCombat.get(CHARACTER)).toMatchObject({
      maneuver: 'Feint',
      maneuverSelection: null,
    });
    expect(await db.rejectionToasts.get(FIRST)).toMatchObject({
      reason: MANEUVER_DEFINITION_CHANGED,
    });
  });

  it('removes revoked snapshots and replay, while an authorized delete retains the accepted declaration', async () => {
    const db = await seed();
    await db.campaignLibraryManeuvers.put(definition);
    const { sent, changes } = stubServer((ops) =>
      ops.map((op) => ({ clientOpId: op.clientOpId, status: 'applied', newRevision: 12 })),
    );
    await enqueueManeuver(CHARACTER, scope, defaults, { kind: 'campaign', definition }, FIRST);
    await drain();
    changes.push({
      entityClass: 'campaign_library_maneuver',
      entityId: DEFINITION,
      command: 'delete',
      revision: 13,
    });
    await getSyncOrchestrator().triggerCursorPull();
    expect(await db.campaignLibraryManeuvers.get(DEFINITION)).toBeUndefined();
    expect(await db.characterCombat.get(CHARACTER)).toMatchObject({ maneuver: 'Moonlit Watch' });
    await db.campaignLibraryManeuvers.put({ ...definition, revision: 14 });
    await enqueueManeuver(
      CHARACTER,
      scope,
      defaults,
      { kind: 'campaign', definition: { ...definition, revision: 14 } },
      SECOND,
    );
    changes.push({
      entityClass: 'campaign_library_maneuver',
      entityId: DEFINITION,
      command: 'delete',
      revision: 15,
      redacted: true,
    });
    await getSyncOrchestrator().triggerCursorPull();
    await drain();
    expect(await db.outbox.get(SECOND)).toBeUndefined();
    expect(await db.characterCombat.get(CHARACTER)).toMatchObject({
      maneuver: null,
      maneuverSelection: null,
      maneuverWithheld: true,
    });
    expect(sent.flat().map((op) => op.clientOpId)).toEqual([FIRST]);
    expect(JSON.stringify(await db.syncLog.toArray())).not.toContain('Moonlit Watch');
  });

  it('never applies a trigger chosen for a Wait that another local declaration replaced', async () => {
    const db = await seed();
    const wait = {
      kind: 'catalog',
      key: 'wait',
      wait: { trigger: 'Door opens', response: 'attack' },
    } as const;
    await enqueueManeuver(CHARACTER, scope, defaults, wait, FIRST);
    await enqueueManeuver(CHARACTER, scope, defaults, wait, SECOND);
    await expect(
      enqueueManeuver(CHARACTER, scope, defaults, {
        kind: 'trigger_wait',
        defended: false,
        expectedId: FIRST,
      }),
    ).rejects.toThrow(MANEUVER_PREDECESSOR_CHANGED);
    expect(await db.characterCombat.get(CHARACTER)).toMatchObject({
      maneuverSelection: { declarationId: SECOND, wait: { trigger: 'Door opens' } },
    });
    expect((await db.characterCombat.get(CHARACTER))?.maneuverSelection).not.toHaveProperty(
      'wait.triggerId',
    );
  });

  it('holds a new declaration through a pending assignment pull and withdraws it if the move is refused', async () => {
    const db = await seed();
    const previousCharacter = await db.characters.get(CHARACTER);
    const previousCombat = await db.characterCombat.get(CHARACTER);
    const { sent, changes } = stubServer((operations) =>
      operations.map(({ clientOpId }) => ({
        clientOpId,
        status: 'rejected',
        reason: 'The campaign assignment was refused.',
      })),
    );
    await enqueueFieldPatch({
      entityClass: 'character',
      entityId: CHARACTER,
      fieldPath: 'campaignId',
      attemptedValue: null,
    });
    await enqueueManeuver(
      CHARACTER,
      { campaignId: null, assignment: 1 },
      defaults,
      { kind: 'custom', label: 'Destination only' },
      FIRST,
    );
    changes.push(
      {
        entityClass: 'character',
        entityId: CHARACTER,
        command: 'patch',
        revision: 9,
        data: { ...previousCharacter, maneuverAssignment: 0, revision: 9 },
      },
      {
        entityClass: 'character_combat',
        entityId: CHARACTER,
        command: 'patch',
        revision: 10,
        data: { ...previousCombat, currentHp: 7, revision: 10 },
      },
    );
    await getSyncOrchestrator().triggerCursorPull();
    expect(await db.characters.get(CHARACTER)).toMatchObject({
      campaignId: null,
      maneuverAssignment: 1,
    });
    expect(await db.characterCombat.get(CHARACTER)).toMatchObject({
      maneuver: 'Destination only',
      currentHp: 7,
    });
    await expect(drain()).rejects.toThrow('Some changes could not be saved');
    expect(sent[0]?.map((op) => op.fieldPath)).toEqual(['campaignId']);
    expect(await db.characters.get(CHARACTER)).toMatchObject({
      campaignId: CAMPAIGN,
      maneuverAssignment: 0,
    });
    expect(await db.outbox.get(FIRST)).toBeUndefined();
    expect(await db.characterCombat.get(CHARACTER)).toMatchObject({
      maneuver: null,
      currentHp: 7,
    });
    changes.push({
      entityClass: 'character_combat',
      entityId: CHARACTER,
      command: 'patch',
      revision: 10,
      data: { ...previousCombat, currentHp: 7, revision: 10 },
    });
    await getSyncOrchestrator().triggerCursorPull();
    expect(await db.characterCombat.get(CHARACTER)).toMatchObject({
      maneuver: 'Feint',
      maneuverSelection: null,
      currentHp: 7,
    });
  });

  it('rebases a newer move when the earlier one never applied and withdraws its obsolete maneuver generation', async () => {
    const db = await seed();
    await enqueueFieldPatch({
      entityClass: 'character',
      entityId: CHARACTER,
      fieldPath: 'campaignId',
      attemptedValue: NEXT_CAMPAIGN,
    });
    const first = await db.outbox.where('entityId').equals(CHARACTER).first();
    if (!first) throw new Error('Missing first campaign assignment');
    await db.outbox.update(first.clientOpId, { status: 'in_flight' });
    await enqueueFieldPatch({
      entityClass: 'character',
      entityId: CHARACTER,
      fieldPath: 'campaignId',
      attemptedValue: null,
    });
    await enqueueManeuver(
      CHARACTER,
      { campaignId: null, assignment: 2 },
      defaults,
      { kind: 'clear' },
      FIRST,
    );
    const orchestrator = getSyncOrchestrator() as unknown as {
      applyOutcomes(operations: (typeof first)[], outcomes: OperationOutcome[]): Promise<void>;
    };
    await orchestrator.applyOutcomes(
      [first],
      [
        {
          clientOpId: first.clientOpId,
          status: 'stale_base',
          latestEntity: {
            id: CHARACTER,
            revision: 12,
            campaignId: CAMPAIGN,
            maneuverAssignment: 0,
          },
        },
      ],
    );
    expect(await db.outbox.get(first.clientOpId)).toBeUndefined();
    expect(await db.outbox.get(FIRST)).toBeUndefined();
    expect(await db.characters.get(CHARACTER)).toMatchObject({
      campaignId: null,
      maneuverAssignment: 1,
    });
    const { sent } = stubServer((operations) =>
      operations.map(({ clientOpId }) => ({ clientOpId, status: 'applied', newRevision: 13 })),
    );
    await enqueueManeuver(
      CHARACTER,
      { campaignId: null, assignment: 1 },
      defaults,
      { kind: 'clear' },
      SECOND,
    );
    await drain();
    expect(sent[0]).toEqual([
      expect.objectContaining({ fieldPath: 'campaignId', attemptedValue: null }),
    ]);
    await drain();
    expect(sent[1]).toEqual([
      expect.objectContaining({
        clientOpId: SECOND,
        attemptedValue: expect.objectContaining({ assignment: 1 }),
      }),
    ]);
  });

  it('purges old declarations even when a different assignment returns to the same campaign', async () => {
    const db = await seed();
    await enqueueManeuver(
      CHARACTER,
      scope,
      defaults,
      { kind: 'custom', label: 'A prior assignment' },
      FIRST,
    );
    const { sent, changes } = stubServer();
    changes.push({
      entityClass: 'character',
      entityId: CHARACTER,
      command: 'patch',
      revision: 15,
      data: { ...(await db.characters.get(CHARACTER)), maneuverAssignment: 2, revision: 15 },
    });
    await getSyncOrchestrator().triggerCursorPull();
    expect(await db.characterCombat.get(CHARACTER)).toMatchObject({
      maneuver: null,
      maneuverSelection: null,
    });
    await expect(enqueueManeuver(CHARACTER, scope, defaults, { kind: 'clear' })).rejects.toThrow(
      MANEUVER_SCOPE_CHANGED,
    );
    await drain();
    expect(sent).toHaveLength(0);
  });
});
