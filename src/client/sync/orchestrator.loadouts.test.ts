/**
 * Equipment loadouts through the outbox (AGENTS.md S1/S4/S5/S11): a switch is
 * one ordered operation that changes many inventory rows locally (splitting
 * and merging stacks), never coalesces, holds its items against stale cursor
 * rows and rolls every item back with a toast and flashes when the server
 * refuses it.
 */
import Dexie from 'dexie';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  planLastEquippedRestore,
  planLoadoutSwitch,
  resolveLoadout,
} from '../../shared/domain/loadouts.ts';
import type { OperationEnvelope } from '../../shared/schemas/sync.ts';
import { type LocalCharacterInventory, getLocalDb, resetLocalDb } from '../db/dexie.ts';
import {
  addCategory,
  writeItemPath,
} from '../features/characters/sections/inventory/itemMutations.ts';
import {
  assignLoadoutItems,
  equipLoadout,
  restoreLastEquipped,
} from '../features/characters/sections/inventory/loadoutMutations.ts';
import { tokenStore } from '../lib/tokenStore.ts';
import { type FlashEvent, flashBus } from './flashBus.ts';
import { enqueueGiveToGroupGear } from './groupGear.ts';
import {
  getSyncOrchestrator,
  resetSyncOrchestratorForTests,
  setRejectionNotifier,
} from './orchestrator.ts';
import {
  enqueueCreate,
  enqueueDelete,
  enqueueEquipmentSwitch,
  enqueueFieldPatch,
  readDrainableOps,
} from './outbox.ts';
import { syncStateStore } from './state.ts';

const CHARACTER = '0193b3c0-f1f0-7000-8000-00000000e001';
const SWORD = '0193b3c0-f1f0-7000-8000-00000000e011';
const BOW = '0193b3c0-f1f0-7000-8000-00000000e012';
const CHEST = '0193b3c0-f1f0-7000-8000-00000000e013';
const POTION = '0193b3c0-f1f0-7000-8000-00000000e014';
const REMAINDER = '0193b3c0-f1f0-7000-8000-00000000e015';
const RECREATED = '0193b3c0-f1f0-7000-8000-00000000e016';
const MELEE = '0193b3c0-f1f0-7000-8000-00000000e021';
const ARCHERY = '0193b3c0-f1f0-7000-8000-00000000e022';
const POTIONS = '0193b3c0-f1f0-7000-8000-00000000e023';
const CAMPAIGN = '0193b3c0-f1f0-7000-8000-00000000e041';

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

type Outcome = Record<string, unknown>;

function stubServer(
  respond: (ops: OperationEnvelope[]) => Promise<Outcome[]> | Outcome[],
  cursor: () => unknown[] = () => [],
) {
  const sent: OperationEnvelope[][] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      if (String(input).endsWith('/sync/operations')) {
        const { operations } = JSON.parse(String(init?.body)) as {
          operations: OperationEnvelope[];
        };
        sent.push(operations);
        return json({ outcomes: await respond(operations) });
      }
      return json({ changes: cursor(), nextCursor: {}, hasMore: {} });
    }),
  );
  return sent;
}

function drain(): Promise<number | undefined> {
  return (
    getSyncOrchestrator() as unknown as { maybeDrainOnce(): Promise<number | undefined> }
  ).maybeDrainOnce();
}

function login() {
  tokenStore.write({
    accessToken: jwtForUser('owner'),
    refreshToken: 'refresh',
    accessTokenExpiresIn: 0,
  });
  getSyncOrchestrator().setCurrentUser('owner');
}

function row(
  id: string,
  name: string,
  patch: Partial<LocalCharacterInventory> = {},
): LocalCharacterInventory {
  return {
    id,
    characterId: CHARACTER,
    name,
    quantity: 1,
    weightLbs: 1,
    cost: 1,
    notes: null,
    parentId: null,
    externalLocation: null,
    worn: true,
    equipped: false,
    isContainer: false,
    hideawayCapacityLbs: 0,
    weightReductionPercent: 0,
    isArmor: false,
    armor: null,
    weaponData: null,
    powerstoneData: null,
    magicItemData: null,
    enchantments: [],
    libraryItemId: null,
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    revision: 3,
    ...patch,
  };
}

async function seed() {
  const db = getLocalDb();
  await db.characters.put({
    id: CHARACTER,
    ownerId: 'owner',
    campaignId: null,
    name: 'Ash',
    height: null,
    weight: null,
    age: null,
    birthdate: null,
    appearance: null,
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
    dismissedWarnings: [],
    activeConditionGroups: [],
    lastEquipmentSwitch: null,
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    revision: 7,
  });
  await db.characterInventory.bulkPut([
    row(SWORD, 'Sword', { equipped: true }),
    row(CHEST, 'Chest', { worn: false, isContainer: true }),
    row(BOW, 'Bow', { parentId: CHEST, worn: false }),
  ]);
  await db.characterLoadouts.bulkPut([
    {
      id: MELEE,
      characterId: CHARACTER,
      name: 'Melee',
      itemIds: [SWORD],
      includedLoadoutIds: [],
      sortOrder: 0,
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
      revision: 4,
    },
    {
      id: ARCHERY,
      characterId: CHARACTER,
      name: 'Archery',
      itemIds: [BOW],
      includedLoadoutIds: [],
      sortOrder: 1,
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
      revision: 4,
    },
  ]);
}

const archery = resolveLoadout({ id: ARCHERY, name: 'Archery', itemIds: [BOW] }, []);
const melee = resolveLoadout({ id: MELEE, name: 'Melee', itemIds: [SWORD] }, []);

afterEach(async () => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  setRejectionNotifier(null);
  tokenStore.clear();
  resetSyncOrchestratorForTests();
  syncStateStore.reset('synced');
  await resetLocalDb();
});

describe('equipment switch outbox path', () => {
  it('applies every item locally and sends one switch operation', async () => {
    login();
    await seed();
    const db = getLocalDb();
    const plan = await equipLoadout(CHARACTER, archery);
    expect(plan.record.changes).toHaveLength(2);
    expect(await db.characterInventory.get(BOW)).toMatchObject({
      equipped: true,
      worn: true,
      parentId: null,
    });
    expect(await db.characterInventory.get(SWORD)).toMatchObject({ equipped: false, worn: true });
    expect((await db.characters.get(CHARACTER))?.lastEquipmentSwitch).toMatchObject({
      activeLoadoutId: ARCHERY,
    });
    const sent = stubServer((ops) =>
      ops.map((op) => ({ clientOpId: op.clientOpId, status: 'applied', newRevision: 20 })),
    );

    await drain();

    expect(sent).toHaveLength(1);
    expect(sent[0]).toHaveLength(1);
    expect(sent[0]?.[0]).toMatchObject({
      entityClass: 'character',
      entityId: CHARACTER,
      command: 'patch',
      fieldPath: 'lastEquipmentSwitch',
    });
    expect(await db.outbox.count()).toBe(0);
    expect((await db.characters.get(CHARACTER))?.revision).toBe(20);
    expect(syncStateStore.value).toBe('synced');
  });

  it('never coalesces switches and replays them in order with inventory edits', async () => {
    login();
    await seed();
    const db = getLocalDb();
    await enqueueFieldPatch({
      entityClass: 'character_inventory',
      entityId: SWORD,
      characterId: CHARACTER,
      fieldPath: 'name',
      attemptedValue: 'Longsword',
    });
    const switched = await equipLoadout(CHARACTER, archery);
    await restoreLastEquipped(CHARACTER, switched.record);
    await enqueueFieldPatch({
      entityClass: 'character_inventory',
      entityId: BOW,
      characterId: CHARACTER,
      fieldPath: 'name',
      attemptedValue: 'Longbow',
    });
    const ops = await db.outbox.orderBy('enqueuedAt').toArray();
    expect(ops.map((op) => op.fieldPath)).toEqual([
      'name',
      'lastEquipmentSwitch',
      'lastEquipmentSwitch',
      'name',
    ]);
    // Each switch waits for the earlier operation; the later edit waits for the switches.
    expect((await readDrainableOps(50)).map((op) => op.entityId)).toEqual([SWORD]);
    const sent = stubServer((batch) =>
      batch.map((op) => ({ clientOpId: op.clientOpId, status: 'applied', newRevision: 30 })),
    );
    for (let attempt = 0; attempt < 4; attempt += 1) await drain();
    expect(sent.map((batch) => batch.map((op) => op.fieldPath))).toEqual([
      ['name'],
      ['lastEquipmentSwitch'],
      ['lastEquipmentSwitch'],
      ['name'],
    ]);
    expect(await db.characterInventory.get(BOW)).toMatchObject({
      name: 'Longbow',
      parentId: CHEST,
      equipped: false,
    });
  });

  it('rolls every item back with a toast and flashes, withdrawing later switches', async () => {
    login();
    await seed();
    const db = getLocalDb();
    await equipLoadout(CHARACTER, archery);
    await equipLoadout(CHARACTER, melee);
    // A later edit of the bow keeps its value and inherits the restored baseline.
    await enqueueFieldPatch({
      entityClass: 'character_inventory',
      entityId: BOW,
      characterId: CHARACTER,
      fieldPath: 'worn',
      attemptedValue: false,
    });
    const notices: string[] = [];
    setRejectionNotifier((record) => notices.push(`${record.humanName}: ${record.reason}`));
    const flashes: FlashEvent[] = [];
    const unsubscribe = flashBus.subscribePrefix('', (event) => flashes.push(event));
    await db.syncCursors.put({ entityClass: 'character_inventory', sinceRevision: 99 } as never);
    stubServer((ops) =>
      ops.map((op) => ({
        clientOpId: op.clientOpId,
        status: 'rejected',
        reason: "Couldn't switch equipment: the inventory changed on another device",
      })),
    );

    await drain();
    unsubscribe();

    expect(notices).toEqual([
      "Equip Archery: Couldn't switch equipment: the inventory changed on another device",
    ]);
    expect(await db.characterInventory.get(SWORD)).toMatchObject({ equipped: true });
    expect(await db.characterInventory.get(BOW)).toMatchObject({
      equipped: false,
      parentId: CHEST,
      worn: false,
    });
    const remaining = await db.outbox.toArray();
    expect(remaining.map((op) => op.fieldPath)).toEqual(['worn']);
    expect(remaining[0]?.prevValue).toBe(false);
    expect((await db.characters.get(CHARACTER))?.lastEquipmentSwitch).toBeNull();
    expect(flashes.map((event) => event.key)).toEqual(
      expect.arrayContaining([
        `character_inventory:${SWORD}:equipped`,
        `character:${CHARACTER}:lastEquipmentSwitch`,
      ]),
    );
    // The server state moved on: the affected classes are pulled again.
    expect(await db.syncCursors.get('character_inventory')).toBeUndefined();
  });

  it('keeps switched fields while the switch is pending (S4)', async () => {
    login();
    await seed();
    const db = getLocalDb();
    await equipLoadout(CHARACTER, archery);
    stubServer(
      () => new Promise<Outcome[]>(() => {}),
      () => [
        {
          entityClass: 'character_inventory',
          entityId: BOW,
          command: 'patch',
          revision: 9,
          data: { ...row(BOW, 'Bow (server)', { parentId: CHEST, worn: false }), revision: 9 },
        },
      ],
    );
    await getSyncOrchestrator().triggerCursorPull();
    expect(await db.characterInventory.get(BOW)).toMatchObject({
      name: 'Bow (server)',
      parentId: null,
      worn: true,
      equipped: true,
      revision: 9,
    });
  });

  it('retains the useful restore point on a repeated tap and refuses stale toast actions', async () => {
    login();
    await seed();
    const db = getLocalDb();
    const first = await equipLoadout(CHARACTER, archery);
    await equipLoadout(CHARACTER, archery);
    expect(await db.outbox.count()).toBe(1);
    expect((await db.characters.get(CHARACTER))?.lastEquipmentSwitch).toEqual(first.record);
    await equipLoadout(CHARACTER, melee);
    await expect(restoreLastEquipped(CHARACTER, first.record)).rejects.toThrow('switched again');
    expect(await db.characterInventory.get(SWORD)).toMatchObject({ equipped: true });
    expect(await db.outbox.count()).toBe(2);
  });
});

const potions = {
  id: POTIONS,
  name: 'Potions',
  mode: 'partial' as const,
  itemIds: [{ itemId: POTION, action: 'carry' as const, quantity: 2 }],
};

const REFUSED = "Couldn't switch equipment: the inventory changed on another device";

function potion(id: string, patch: Partial<LocalCharacterInventory> = {}) {
  return row(id, 'Potion', { weightLbs: 0.5, notes: 'Healing', ...patch });
}

/** Five healing potions wait at the inn. */
async function seedPotions() {
  await seed();
  await getLocalDb().characterInventory.put(
    potion(POTION, { quantity: 5, worn: false, externalLocation: 'Inn', splitFromId: null }),
  );
}

/** Take two potions; the three left at the inn split off into REMAINDER. */
function takeTwoPotions() {
  return enqueueEquipmentSwitch({
    characterId: CHARACTER,
    humanName: 'Equip Potions',
    plan: (items, current) =>
      planLoadoutSwitch(items, potions, current, '2026-02-01T00:00:00.000Z', () => REMAINDER),
  });
}

/** Last Equipped merges the remainder back into the potion stack. */
function restorePotions() {
  return enqueueEquipmentSwitch({
    characterId: CHARACTER,
    humanName: 'Restore Last Equipped',
    plan: (items, current) => {
      if (!current) throw new Error('Nothing to restore');
      return planLastEquippedRestore(
        items,
        current,
        '2026-02-01T00:01:00.000Z',
        false,
        () => RECREATED,
      );
    },
  });
}

/** The server's rows once the take has applied. */
function takenRows(revision: number, patch: Partial<LocalCharacterInventory> = {}) {
  return [
    potion(POTION, { quantity: 2, revision, ...patch }),
    potion(REMAINDER, {
      quantity: 3,
      worn: false,
      externalLocation: 'Inn',
      splitFromId: POTION,
      revision,
      ...patch,
    }),
  ].map((data) => ({
    entityClass: 'character_inventory',
    entityId: data.id,
    command: 'patch',
    revision,
    data,
  }));
}

function outcomes(status: 'applied' | 'rejected') {
  return (ops: OperationEnvelope[]) =>
    ops.map((op) =>
      status === 'applied'
        ? { clientOpId: op.clientOpId, status, newRevision: 20 }
        : { clientOpId: op.clientOpId, status, reason: REFUSED },
    );
}

function watchRollback() {
  const notices: string[] = [];
  setRejectionNotifier((record) => notices.push(`${record.humanName}: ${record.reason}`));
  const flashes: string[] = [];
  const unsubscribe = flashBus.subscribePrefix('', (event) => flashes.push(event.key));
  return { notices, flashes, unsubscribe };
}

describe('stack quantities through the switch outbox path', () => {
  it('splits a stack locally, adopts the server remainder and merges it back', async () => {
    login();
    await seedPotions();
    const db = getLocalDb();
    const plan = await takeTwoPotions();
    expect(plan.record.changes).toContainEqual(
      expect.objectContaining({ itemId: REMAINDER, before: null, sourceId: POTION }),
    );
    expect(await db.characterInventory.get(POTION)).toMatchObject({
      quantity: 2,
      worn: true,
      externalLocation: null,
    });
    // The remainder copies its source and stays at the inn until confirmed.
    expect(await db.characterInventory.get(REMAINDER)).toMatchObject({
      characterId: CHARACTER,
      name: 'Potion',
      weightLbs: 0.5,
      notes: 'Healing',
      quantity: 3,
      parentId: null,
      worn: false,
      externalLocation: 'Inn',
      equipped: false,
      splitFromId: POTION,
      revision: -1,
    });
    let cursor: unknown[] = takenRows(21);
    const sent = stubServer(outcomes('applied'), () => cursor);

    await drain();

    expect(sent.map((batch) => batch.map((op) => op.fieldPath))).toEqual([['lastEquipmentSwitch']]);
    expect(await db.outbox.count()).toBe(0);
    expect(await db.characterInventory.get(REMAINDER)).toMatchObject({ quantity: 3, revision: 21 });
    expect(syncStateStore.value).toBe('synced');

    await restorePotions();
    expect(await db.characterInventory.get(REMAINDER)).toBeUndefined();
    expect(await db.characterInventory.get(POTION)).toMatchObject({
      quantity: 5,
      worn: false,
      externalLocation: 'Inn',
    });
    cursor = [];
    await drain();
    expect(sent.at(-1)?.map((op) => op.fieldPath)).toEqual(['lastEquipmentSwitch']);
    expect(await db.outbox.count()).toBe(0);
    expect(await db.characterInventory.get(REMAINDER)).toBeUndefined();
  });

  it('removes a refused split with the work queued on its remainder', async () => {
    login();
    await seedPotions();
    const db = getLocalDb();
    await takeTwoPotions();
    // Built on the split: it cannot outlive the remainder it describes.
    await enqueueFieldPatch({
      entityClass: 'character_inventory',
      entityId: REMAINDER,
      characterId: CHARACTER,
      fieldPath: 'notes',
      attemptedValue: 'With the innkeeper',
    });
    const { notices, flashes, unsubscribe } = watchRollback();
    await db.syncCursors.put({ entityClass: 'character_inventory', sinceRevision: 99 } as never);
    const sent = stubServer(outcomes('rejected'));

    await drain();
    unsubscribe();

    expect(sent.flat().map((op) => op.fieldPath)).toEqual(['lastEquipmentSwitch']);
    expect(notices).toEqual(
      expect.arrayContaining([
        `Equip Potions: ${REFUSED}`,
        expect.stringMatching(/^Potion notes: Equip Potions was refused/),
      ]),
    );
    expect(
      (await db.rejectionToasts.toArray()).some((record) => record.humanName === 'Potion notes'),
    ).toBe(true);
    expect(await db.characterInventory.get(REMAINDER)).toBeUndefined();
    expect(await db.characterInventory.get(POTION)).toMatchObject({
      quantity: 5,
      worn: false,
      externalLocation: 'Inn',
    });
    expect(await db.outbox.count()).toBe(0);
    expect((await db.characters.get(CHARACTER))?.lastEquipmentSwitch).toBeNull();
    expect(flashes).toEqual(
      expect.arrayContaining([
        `character_inventory:${POTION}:quantity`,
        `character:${CHARACTER}:lastEquipmentSwitch`,
      ]),
    );
    expect(await db.syncCursors.get('character_inventory')).toBeUndefined();
  });

  it('withdraws a later deletion of a split source and restores its original quantity', async () => {
    login();
    await seedPotions();
    const db = getLocalDb();
    await takeTwoPotions();
    await enqueueDelete({
      entityClass: 'character_inventory',
      entityId: POTION,
      characterId: CHARACTER,
    });
    const { notices, flashes, unsubscribe } = watchRollback();
    stubServer(outcomes('rejected'));
    await drain();
    unsubscribe();
    expect(await db.characterInventory.get(POTION)).toMatchObject({ quantity: 5 });
    expect(await db.outbox.count()).toBe(0);
    expect(notices).toEqual(
      expect.arrayContaining([
        expect.stringMatching(/^Potion deletion: Equip Potions was refused/),
      ]),
    );
    expect(flashes).toContain(`character_inventory:${POTION}:entry`);
    expect(await db.rejectionToasts.count()).toBeGreaterThanOrEqual(2);
  });

  it('refuses all local ways to turn an unsettled remainder into a container', async () => {
    login();
    await seedPotions();
    await takeTwoPotions();
    await expect(addCategory(REMAINDER, 'container')).rejects.toThrow(
      'Wait for the equipment switch to sync',
    );
    await expect(writeItemPath(REMAINDER, 'isContainer', true, 'Container')).rejects.toThrow(
      'Wait for the equipment switch to sync',
    );
    expect((await getLocalDb().characterInventory.get(REMAINDER))?.isContainer).toBe(false);
  });

  it('preserves a quantity edit made before the first withdrawn switch touching its stack', async () => {
    login();
    await seedPotions();
    const db = getLocalDb();
    await enqueueEquipmentSwitch({
      characterId: CHARACTER,
      humanName: 'Equip Archery',
      plan: (items, current) =>
        planLoadoutSwitch(
          items,
          {
            id: ARCHERY,
            name: 'Archery',
            mode: 'partial',
            itemIds: [{ itemId: BOW, action: 'equip' }],
          },
          current,
          '2026-02-01T00:00:00.000Z',
          () => REMAINDER,
        ),
    });
    await enqueueFieldPatch({
      entityClass: 'character_inventory',
      entityId: POTION,
      characterId: CHARACTER,
      fieldPath: 'quantity',
      attemptedValue: 10,
    });
    await takeTwoPotions();
    const { notices, unsubscribe } = watchRollback();
    stubServer(outcomes('rejected'));
    await drain();
    unsubscribe();
    expect(await db.characterInventory.get(POTION)).toMatchObject({ quantity: 10 });
    expect(
      (await db.outbox.toArray()).some(
        (entry) => entry.entityId === POTION && entry.fieldPath === 'quantity',
      ),
    ).toBe(true);
    expect(notices.some((notice) => notice.startsWith('Potion quantity:'))).toBe(false);
  });

  it('orders composition edits across loadouts and keeps stale retries in place', async () => {
    login();
    await seed();
    const patch = (entityId: string, fieldPath: string, attemptedValue: unknown) =>
      enqueueFieldPatch({
        entityClass: 'character_loadout',
        entityId,
        characterId: CHARACTER,
        fieldPath,
        attemptedValue,
      });
    await patch(MELEE, 'includedLoadoutIds', []);
    await patch(ARCHERY, 'mode', 'complete');
    await patch(MELEE, 'includedLoadoutIds', [POTIONS]);
    let stale = true;
    const sent = stubServer((ops) =>
      ops.map((op) => {
        if (stale) {
          stale = false;
          return {
            clientOpId: op.clientOpId,
            status: 'stale_base',
            reason: 'stale',
            latestEntity: { revision: 8, includedLoadoutIds: [] },
          };
        }
        return { clientOpId: op.clientOpId, status: 'applied', newRevision: 9 };
      }),
    );
    for (let attempt = 0; attempt < 4; attempt += 1) await drain();
    expect(sent.map((batch) => batch.map((op) => [op.entityId, op.fieldPath]))).toEqual([
      [[MELEE, 'includedLoadoutIds']],
      [[MELEE, 'includedLoadoutIds']],
      [[ARCHERY, 'mode']],
      [[MELEE, 'includedLoadoutIds']],
    ]);
    expect(await getLocalDb().outbox.count()).toBe(0);
  });

  it('returns the remainder a refused merge removed', async () => {
    login();
    await seedPotions();
    const db = getLocalDb();
    await takeTwoPotions();
    let refuse = false;
    let cursor: unknown[] = takenRows(21);
    stubServer(
      (ops) => outcomes(refuse ? 'rejected' : 'applied')(ops),
      () => cursor,
    );
    await drain();
    const taken = (await db.characters.get(CHARACTER))?.lastEquipmentSwitch;
    await restorePotions();
    expect(await db.characterInventory.get(REMAINDER)).toBeUndefined();
    const { notices, flashes, unsubscribe } = watchRollback();
    refuse = true;
    cursor = [];

    await drain();
    unsubscribe();

    expect(notices).toEqual([`Restore Last Equipped: ${REFUSED}`]);
    expect(await db.characterInventory.get(REMAINDER)).toMatchObject({
      characterId: CHARACTER,
      name: 'Potion',
      weightLbs: 0.5,
      notes: 'Healing',
      quantity: 3,
      parentId: null,
      worn: false,
      externalLocation: 'Inn',
      equipped: false,
      splitFromId: POTION,
    });
    expect(await db.characterInventory.get(POTION)).toMatchObject({
      quantity: 2,
      worn: true,
      externalLocation: null,
    });
    expect((await db.characters.get(CHARACTER))?.lastEquipmentSwitch).toEqual(taken);
    expect(await db.outbox.count()).toBe(0);
    expect(flashes).toEqual(
      expect.arrayContaining([
        `character_inventory:${REMAINDER}:equipped`,
        `character_inventory:${POTION}:quantity`,
      ]),
    );
  });

  it('keeps quantities and merged rows of a pending switch against cursor rows (S4)', async () => {
    login();
    await seedPotions();
    const db = getLocalDb();
    await takeTwoPotions();
    let hold = false;
    let cursor: unknown[] = takenRows(21);
    stubServer(
      (ops) => (hold ? Promise.withResolvers<Outcome[]>().promise : outcomes('applied')(ops)),
      () => cursor,
    );
    await drain();
    await restorePotions();
    hold = true;
    // The server has not merged yet: it still holds the remainder at the inn
    // and two potions on the player.
    cursor = takenRows(22, { notes: 'Healing (server)' });

    await getSyncOrchestrator().triggerCursorPull();

    expect(await db.characterInventory.get(REMAINDER)).toBeUndefined();
    expect(await db.characterInventory.get(POTION)).toMatchObject({
      notes: 'Healing (server)',
      quantity: 5,
      worn: false,
      externalLocation: 'Inn',
      revision: 22,
    });
  });

  it('replays edits made during a slow split after it settles, keeping the later values', async () => {
    login();
    await seedPotions();
    const db = getLocalDb();
    await takeTwoPotions();
    const gate = Promise.withResolvers<void>();
    const sent = stubServer(async (ops) => {
      if (ops.some((op) => op.fieldPath === 'lastEquipmentSwitch')) await gate.promise;
      return outcomes('applied')(ops);
    });
    const first = drain();
    await vi.waitFor(() => expect(sent).toHaveLength(1));
    // While the switch is in flight the player labels the new remainder (a
    // different row) and drinks a potion (a field the switch also set).
    await enqueueFieldPatch({
      entityClass: 'character_inventory',
      entityId: REMAINDER,
      characterId: CHARACTER,
      fieldPath: 'notes',
      attemptedValue: 'With the innkeeper',
    });
    await enqueueFieldPatch({
      entityClass: 'character_inventory',
      entityId: POTION,
      characterId: CHARACTER,
      fieldPath: 'quantity',
      attemptedValue: 1,
    });
    gate.resolve();
    await first;
    for (let attempt = 0; attempt < 2; attempt += 1) await drain();

    const replayed = sent.flat();
    expect([replayed[0]?.entityId, replayed[0]?.fieldPath]).toEqual([
      CHARACTER,
      'lastEquipmentSwitch',
    ]);
    expect(replayed.slice(1).map((op) => [op.entityId, op.fieldPath])).toEqual(
      expect.arrayContaining([
        [REMAINDER, 'notes'],
        [POTION, 'quantity'],
      ]),
    );
    expect(replayed.find((op) => op.entityId === POTION)).toMatchObject({
      attemptedValue: 1,
      prevValue: 2,
    });
    expect(await db.characterInventory.get(REMAINDER)).toMatchObject({
      notes: 'With the innkeeper',
      quantity: 3,
    });
    expect(await db.characterInventory.get(POTION)).toMatchObject({ quantity: 1, worn: true });
    expect(await db.outbox.count()).toBe(0);
  });

  it('withdraws a later quantity edit of a stack a refused merge touched', async () => {
    login();
    await seedPotions();
    const db = getLocalDb();
    await takeTwoPotions();
    let refuse = false;
    let cursor: unknown[] = takenRows(21);
    stubServer(
      (ops) => outcomes(refuse ? 'rejected' : 'applied')(ops),
      () => cursor,
    );
    await drain();
    await restorePotions();
    // One potion drunk from the merged stack of five. Replaying it onto the
    // restored split would make 4 + 3 potions out of 5.
    await enqueueFieldPatch({
      entityClass: 'character_inventory',
      entityId: POTION,
      characterId: CHARACTER,
      fieldPath: 'quantity',
      attemptedValue: 4,
    });
    const { notices, flashes, unsubscribe } = watchRollback();
    refuse = true;
    cursor = [];

    await drain();
    unsubscribe();

    expect(await db.outbox.count()).toBe(0);
    expect(await db.characterInventory.get(POTION)).toMatchObject({ quantity: 2, worn: true });
    expect(await db.characterInventory.get(REMAINDER)).toMatchObject({
      quantity: 3,
      externalLocation: 'Inn',
    });
    expect(notices).toEqual(
      expect.arrayContaining([
        `Restore Last Equipped: ${REFUSED}`,
        expect.stringMatching(/^Potion quantity: Restore Last Equipped was refused/),
      ]),
    );
    expect(flashes).toContain(`character_inventory:${POTION}:quantity`);
  });

  it('withdraws a give of a remainder when the split that created it is refused', async () => {
    login();
    await seedPotions();
    const db = getLocalDb();
    await db.characters.update(CHARACTER, { campaignId: CAMPAIGN });
    await takeTwoPotions();
    const { entryId } = await enqueueGiveToGroupGear({
      campaignId: CAMPAIGN,
      characterId: CHARACTER,
      inventoryItemId: REMAINDER,
    });
    expect(await db.characterInventory.get(REMAINDER)).toBeUndefined();
    const { notices, flashes, unsubscribe } = watchRollback();
    const sent = stubServer(outcomes('rejected'));

    await drain();
    unsubscribe();

    expect(sent.flat().map((op) => op.fieldPath)).toEqual(['lastEquipmentSwitch']);
    expect(await db.campaignSharedItems.get(entryId)).toBeUndefined();
    // No phantom remainder: its units are back in the source at the inn.
    expect(await db.characterInventory.get(REMAINDER)).toBeUndefined();
    expect(await db.characterInventory.get(POTION)).toMatchObject({
      quantity: 5,
      externalLocation: 'Inn',
    });
    expect(await db.outbox.count()).toBe(0);
    expect(notices).toEqual(
      expect.arrayContaining([
        `Equip Potions: ${REFUSED}`,
        expect.stringMatching(/^Give .*: Equip Potions was refused/),
      ]),
    );
    expect(flashes).toContain(`campaign_shared_item:${entryId}:entry`);
  });

  it('keeps an inventory edit a pending switch was planned on ahead of it', async () => {
    login();
    await seedPotions();
    const db = getLocalDb();
    const setQuantity = (attemptedValue: number) =>
      enqueueFieldPatch({
        entityClass: 'character_inventory',
        entityId: POTION,
        characterId: CHARACTER,
        fieldPath: 'quantity',
        attemptedValue,
      });
    await setQuantity(10);
    await takeTwoPotions();
    await setQuantity(1);
    const queued = await db.outbox.orderBy('enqueuedAt').toArray();
    expect(queued.map((op) => op.fieldPath)).toEqual([
      'quantity',
      'lastEquipmentSwitch',
      'quantity',
    ]);
    expect(queued[0]?.attemptedValue).toBe(10);
    const sent = stubServer(outcomes('applied'));

    for (let attempt = 0; attempt < 3; attempt += 1) await drain();

    expect(sent.map((batch) => batch.map((op) => op.fieldPath))).toEqual([
      ['quantity'],
      ['lastEquipmentSwitch'],
      ['quantity'],
    ]);
    expect(sent[0]?.[0]?.attemptedValue).toBe(10);
    expect(await db.characterInventory.get(POTION)).toMatchObject({ quantity: 1 });
  });

  it('retries a stale inventory edit in its place ahead of the switch planned on it', async () => {
    login();
    await seedPotions();
    const db = getLocalDb();
    await enqueueFieldPatch({
      entityClass: 'character_inventory',
      entityId: POTION,
      characterId: CHARACTER,
      fieldPath: 'quantity',
      attemptedValue: 10,
    });
    await takeTwoPotions();
    let stale = true;
    const sent = stubServer((ops) =>
      ops.map((op) => {
        if (!stale || op.fieldPath !== 'quantity')
          return { clientOpId: op.clientOpId, status: 'applied', newRevision: 20 };
        stale = false;
        return {
          clientOpId: op.clientOpId,
          status: 'stale_base',
          reason: 'stale',
          latestEntity: potion(POTION, {
            quantity: 5,
            worn: false,
            externalLocation: 'Inn',
            revision: 8,
          }),
        };
      }),
    );

    for (let attempt = 0; attempt < 3; attempt += 1) await drain();

    expect(sent.map((batch) => batch.map((op) => op.fieldPath))).toEqual([
      ['quantity'],
      ['quantity'],
      ['lastEquipmentSwitch'],
    ]);
    expect(sent[1]?.[0]).toMatchObject({ attemptedValue: 10, baseRevision: 8 });
    expect(await db.outbox.count()).toBe(0);
  });
});

describe('character_loadout outbox path', () => {
  it('creates a loadout and serializes rapid packing changes', async () => {
    login();
    await seed();
    const db = getLocalDb();
    const id = '0193b3c0-f1f0-7000-8000-00000000e031';
    await enqueueCreate({
      entityClass: 'character_loadout',
      entityId: id,
      characterId: CHARACTER,
      attemptedValue: { name: 'Travel', itemIds: [], sortOrder: 2, characterId: CHARACTER },
    });
    await Promise.all([
      assignLoadoutItems(id, [SWORD], 'carry'),
      assignLoadoutItems(id, [BOW], 'stash', 'Camp'),
    ]);
    const bow = { itemId: BOW, action: 'stash', location: 'Camp' };
    expect((await db.characterLoadouts.get(id))?.itemIds).toMatchObject([
      { itemId: SWORD, action: 'carry' },
      bow,
    ]);
    let release: (outcomes: Outcome[]) => void = () => {};
    const sent = stubServer((ops) =>
      sent.length === 1
        ? new Promise<Outcome[]>((resolve) => {
            release = resolve;
          })
        : ops.map((op) => ({ clientOpId: op.clientOpId, status: 'applied', newRevision: 41 })),
    );
    const first = drain();
    await vi.waitFor(() => expect(sent).toHaveLength(1));
    // A slow save: a later toggle of the same field queues behind it.
    await assignLoadoutItems(id, [SWORD], 'default');
    release(
      sent[0]?.map((op) => ({ clientOpId: op.clientOpId, status: 'applied', newRevision: 40 })) ??
        [],
    );
    await first;
    await drain();
    expect(sent.at(-1)?.[0]).toMatchObject({ fieldPath: 'itemIds', attemptedValue: [bow] });
    expect((await db.characterLoadouts.get(id))?.itemIds).toMatchObject([bow]);
    expect(await db.outbox.count()).toBe(0);
  });

  it('rolls back a refused rename with a toast and a flash', async () => {
    login();
    await seed();
    const db = getLocalDb();
    const notices: string[] = [];
    setRejectionNotifier((record) => notices.push(record.humanName ?? ''));
    const flashes: string[] = [];
    const unsubscribe = flashBus.subscribe(`character_loadout:${MELEE}:name`, (event) =>
      flashes.push(event.reason),
    );
    await enqueueFieldPatch({
      entityClass: 'character_loadout',
      entityId: MELEE,
      characterId: CHARACTER,
      fieldPath: 'name',
      attemptedValue: 'Duel',
      humanName: 'Loadout name',
      flashKey: `character_loadout:${MELEE}:name`,
    });
    stubServer((ops) =>
      ops.map((op) => ({ clientOpId: op.clientOpId, status: 'rejected', reason: 'denied' })),
    );
    await drain();
    unsubscribe();
    expect((await db.characterLoadouts.get(MELEE))?.name).toBe('Melee');
    expect(notices).toEqual(['Loadout name']);
    expect(flashes).toEqual(['denied']);
  });
});

/** The local database layout before v21 (loadouts without include defaults). */
const V20_STORES = {
  mediaUploads: 'id, userId, targetId, state',
  mediaManifests: 'id',
  characters: 'id, ownerId, campaignId, updatedAt, revision',
  characterTraits: 'id, characterId, [characterId+kind], updatedAt, revision',
  characterSkills: 'id, characterId, updatedAt, revision',
  characterSpells: 'id, characterId, updatedAt, revision',
  characterLanguages: 'id, characterId, updatedAt, revision',
  characterTechniques: 'id, characterId, updatedAt, revision',
  characterInventory: 'id, characterId, parentId, updatedAt, revision',
  characterCombat: 'characterId, revision',
  characterLoadouts: 'id, characterId, updatedAt, revision',
  campaigns: 'id, ownerId, revision',
  campaignLibrarySources: 'id, campaignId, revision',
  campaignLibraryModifiers: 'id, campaignId, revision',
  campaignLibraryRaces: 'id, campaignId, revision',
  campaignLibraryTraits: 'id, campaignId, revision',
  campaignLibrarySkills: 'id, campaignId, revision',
  campaignLibrarySpells: 'id, campaignId, revision',
  campaignLibraryItems: 'id, campaignId, revision',
  campaignLibraryLanguages: 'id, campaignId, revision',
  campaignLibraryTechniques: 'id, campaignId, revision',
  campaignLibraryStyles: 'id, campaignId, revision',
  campaignLibraryEnchantments: 'id, campaignId, revision',
  campaignLibraryActiveEffects: 'id, campaignId, revision',
  campaignSharedItems: 'id, campaignId, revision',
  soloEncounters: 'characterId, updatedAt',
  workingDrafts:
    'id, accountId, [accountId+campaignId], [accountId+characterId], [accountId+kind], updatedAt',
  outbox: 'clientOpId, status, coalesceKey, enqueuedAt, entityId, [status+enqueuedAt]',
  syncCursors: 'entityClass',
  syncMeta: 'key',
  tombstones: '[entityClass+entityId], revision',
  rejectionToasts: 'id, entityId, dismissedAt',
  syncLog: 'id, occurredAt, direction, result, [direction+occurredAt]',
  syncLogBodies: 'id',
};

describe('loadouts cached before included loadouts (Dexie v21)', () => {
  /** Melee as an older build cached it: no mode and no includes. */
  async function seedLegacyLoadout() {
    await resetLocalDb();
    const legacy = new Dexie('gurps-pc-local');
    legacy.version(20).stores(V20_STORES);
    await legacy.table('characterLoadouts').put({
      id: MELEE,
      characterId: CHARACTER,
      name: 'Melee',
      itemIds: [SWORD],
      sortOrder: 0,
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
      revision: 4,
    });
    legacy.close();
  }

  function includeArchery() {
    return enqueueFieldPatch({
      entityClass: 'character_loadout',
      entityId: MELEE,
      characterId: CHARACTER,
      fieldPath: 'includedLoadoutIds',
      attemptedValue: [ARCHERY],
      humanName: 'Melee: included loadouts',
    });
  }

  it('rolls a first refused include edit back to no includes', async () => {
    await seedLegacyLoadout();
    login();
    const db = getLocalDb();
    expect(await db.characterLoadouts.get(MELEE)).toMatchObject({
      mode: 'complete',
      includedLoadoutIds: [],
    });
    await includeArchery();
    const { notices, flashes, unsubscribe } = watchRollback();
    stubServer((ops) =>
      ops.map((op) => ({
        clientOpId: op.clientOpId,
        status: 'rejected',
        reason: 'Archery includes other loadouts',
      })),
    );

    await drain();
    unsubscribe();

    expect((await db.characterLoadouts.get(MELEE))?.includedLoadoutIds).toEqual([]);
    expect(notices).toEqual(['Melee: included loadouts: Archery includes other loadouts']);
    expect(flashes).toContain(`character_loadout:${MELEE}:includedLoadoutIds`);
  });

  it('resends a stale include edit while the server still has no includes', async () => {
    await seedLegacyLoadout();
    login();
    const db = getLocalDb();
    await includeArchery();
    const { notices, unsubscribe } = watchRollback();
    let stale = true;
    const sent = stubServer((ops) =>
      ops.map((op) => {
        if (!stale) return { clientOpId: op.clientOpId, status: 'applied', newRevision: 10 };
        stale = false;
        return {
          clientOpId: op.clientOpId,
          status: 'stale_base',
          reason: 'stale',
          latestEntity: {
            id: MELEE,
            characterId: CHARACTER,
            name: 'Melee',
            mode: 'complete',
            itemIds: [SWORD],
            includedLoadoutIds: [],
            sortOrder: 0,
            revision: 9,
          },
        };
      }),
    );

    for (let attempt = 0; attempt < 2; attempt += 1) await drain();
    unsubscribe();

    expect(sent.flat().map((op) => op.attemptedValue)).toEqual([[ARCHERY], [ARCHERY]]);
    expect(sent[1]?.[0]).toMatchObject({ prevValue: [], baseRevision: 9 });
    expect((await db.characterLoadouts.get(MELEE))?.includedLoadoutIds).toEqual([ARCHERY]);
    expect(notices).toEqual([]);
  });
});
