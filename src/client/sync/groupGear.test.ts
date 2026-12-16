/**
 * Group gear through the outbox (AGENTS.md S1/S4/S5/S9/S11): add/edit/remove
 * are ordinary campaign_shared_item operations; a give or take is ONE
 * operation that changes the character's inventory and the pool together,
 * replays in order with that character's inventory, holds both sides against
 * stale cursor rows and, when refused, restores both sides with a toast and
 * flashes.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { SharedGearTransferError } from '../../shared/domain/sharedGear.ts';
import { sharedGearDetails } from '../../shared/schemas/sharedGear.ts';
import type { OperationEnvelope } from '../../shared/schemas/sync.ts';
import {
  type LocalCampaignSharedItem,
  type LocalCharacterInventory,
  getLocalDb,
  resetLocalDb,
} from '../db/dexie.ts';
import { tokenStore } from '../lib/tokenStore.ts';
import { type FlashEvent, flashBus } from './flashBus.ts';
import {
  enqueueAddGroupGear,
  enqueueGiveToGroupGear,
  enqueueRemoveGroupGear,
  enqueueTakeFromGroupGear,
} from './groupGear.ts';
import {
  getSyncOrchestrator,
  resetSyncOrchestratorForTests,
  setRejectionNotifier,
} from './orchestrator.ts';
import { enqueueFieldPatch, readDrainableOps } from './outbox.ts';
import { syncStateStore } from './state.ts';
import { rejectionToastText } from './syncLogPresentation.ts';

const CAMPAIGN = '0193b3c0-f1f0-7000-8000-00000000f0c1';
const CHARACTER = '0193b3c0-f1f0-7000-8000-00000000f001';
const POTIONS = '0193b3c0-f1f0-7000-8000-00000000f011';
const CHEST = '0193b3c0-f1f0-7000-8000-00000000f012';
const ROPE = '0193b3c0-f1f0-7000-8000-00000000f013';
const SWORD = '0193b3c0-f1f0-7000-8000-00000000f014';
const ENTRY = '0193b3c0-f1f0-7000-8000-00000000f021';
const OTHER_ENTRY = '0193b3c0-f1f0-7000-8000-00000000f022';
const LAST_ENTRY = '0193b3c0-f1f0-7000-8000-00000000f023';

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
  cursor: () => Record<string, unknown> = () => ({ changes: [] }),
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
      return json({ nextCursor: {}, hasMore: {}, ...cursor() });
    }),
  );
  return sent;
}

const applied = (revision?: number) => (ops: OperationEnvelope[]) =>
  ops.map((op) => ({ clientOpId: op.clientOpId, status: 'applied', newRevision: revision }));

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

function item(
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
    cost: 10,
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
    pricingResolution: null,
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    revision: 3,
    ...patch,
  };
}

function entry(
  id: string,
  name: string,
  patch: Partial<LocalCampaignSharedItem> = {},
): LocalCampaignSharedItem {
  return {
    id,
    campaignId: CAMPAIGN,
    name,
    quantity: 1,
    weightLbs: 1,
    cost: 10,
    notes: null,
    details: sharedGearDetails.parse({}),
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    revision: 7,
    ...patch,
  };
}

async function seed(groupGear = true) {
  const db = getLocalDb();
  await db.campaigns.put({
    id: CAMPAIGN,
    name: 'Lantern Coast',
    description: null,
    ownerId: 'owner',
    pointTarget: null,
    disadvantageCap: null,
    quirkCap: null,
    houseRules: { groupGear } as never,
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    revision: 2,
  });
  await db.characters.put({
    id: CHARACTER,
    ownerId: 'owner',
    campaignId: CAMPAIGN,
    name: 'Elara',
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
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    revision: 5,
  });
  await db.characterInventory.bulkPut([
    item(POTIONS, 'Healing potion', { quantity: 6 }),
    item(CHEST, 'Travel chest', { isContainer: true, worn: false }),
    item(ROPE, 'Rope', { parentId: CHEST, worn: false }),
    item(SWORD, 'Sword', { equipped: true }),
  ]);
}

/** A pool entry holding a chest with a rope and a pouch of coins inside. */
function chestEntry(): LocalCampaignSharedItem {
  return entry(ENTRY, 'Travel chest', {
    weightLbs: 10,
    details: sharedGearDetails.parse({
      isContainer: true,
      contents: [
        { key: 'rope', parentKey: null, name: 'Rope', quantity: 1, weightLbs: 5, cost: 1 },
        {
          key: 'pouch',
          parentKey: null,
          name: 'Pouch',
          quantity: 1,
          weightLbs: 0,
          cost: 1,
          isContainer: true,
        },
        { key: 'coin', parentKey: 'pouch', name: 'Coin', quantity: 20, weightLbs: 0, cost: 1 },
      ],
    }),
  });
}

function collectFlashes(): { keys: string[]; stop: () => void } {
  const keys: string[] = [];
  const stop = flashBus.subscribePrefix('', (event: FlashEvent) => keys.push(event.key));
  return { keys, stop };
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

describe('give to group gear', () => {
  it('moves a container with its contents as one create and settles', async () => {
    login();
    await seed();
    const db = getLocalDb();
    const { entryId, label } = await enqueueGiveToGroupGear({
      campaignId: CAMPAIGN,
      characterId: CHARACTER,
      inventoryItemId: CHEST,
    });
    expect(label).toBe('Travel chest');
    expect(await db.characterInventory.bulkGet([CHEST, ROPE])).toEqual([undefined, undefined]);
    expect(await db.campaignSharedItems.get(entryId)).toMatchObject({
      campaignId: CAMPAIGN,
      name: 'Travel chest',
      quantity: 1,
      revision: -1,
      details: { isContainer: true, contents: [{ key: ROPE, parentKey: null, name: 'Rope' }] },
    });
    const sent = stubServer(applied(50));

    await drain();

    expect(sent).toHaveLength(1);
    expect(sent[0]).toHaveLength(1);
    expect(sent[0]?.[0]).toMatchObject({
      entityClass: 'campaign_shared_item',
      entityId: entryId,
      command: 'create',
      parentId: CAMPAIGN,
      attemptedValue: {
        name: 'Travel chest',
        from: { characterId: CHARACTER, inventoryItemId: CHEST },
      },
    });
    expect(sent[0]?.[0]).not.toHaveProperty('localGroupGearUndo');
    expect(await db.outbox.count()).toBe(0);
    expect((await db.campaignSharedItems.get(entryId))?.revision).toBe(50);
    expect(syncStateStore.value).toBe('synced');
  });

  it('splits a stack, keeping the remainder in the inventory', async () => {
    login();
    await seed();
    const db = getLocalDb();
    const { entryId, label } = await enqueueGiveToGroupGear({
      campaignId: CAMPAIGN,
      characterId: CHARACTER,
      inventoryItemId: POTIONS,
      quantity: 4,
    });
    expect(label).toBe('4 × Healing potion');
    expect((await db.characterInventory.get(POTIONS))?.quantity).toBe(2);
    expect(await db.campaignSharedItems.get(entryId)).toMatchObject({ quantity: 4, cost: 10 });
    expect((await db.outbox.toArray())[0]).toMatchObject({
      humanName: 'Give 4 × Healing potion',
      attemptedValue: { from: { inventoryItemId: POTIONS, quantity: 4 } },
    });
  });

  it('refuses a give the local inventory shows is invalid, without queueing', async () => {
    login();
    await seed();
    const db = getLocalDb();
    const give = enqueueGiveToGroupGear({
      campaignId: CAMPAIGN,
      characterId: CHARACTER,
      inventoryItemId: POTIONS,
      quantity: 9,
    });
    await expect(give).rejects.toBeInstanceOf(SharedGearTransferError);
    await expect(give).rejects.toThrow('Choose a quantity from 1 to 6 for Healing potion.');
    expect((await db.characterInventory.get(POTIONS))?.quantity).toBe(6);
    expect(await db.campaignSharedItems.count()).toBe(0);
    expect(await db.outbox.count()).toBe(0);
  });

  it('restores both sides when refused, with a toast, flashes and a re-pull', async () => {
    login();
    await seed();
    const db = getLocalDb();
    const { entryId } = await enqueueGiveToGroupGear({
      campaignId: CAMPAIGN,
      characterId: CHARACTER,
      inventoryItemId: CHEST,
    });
    const notices: string[] = [];
    setRejectionNotifier((record) => notices.push(rejectionToastText(record)));
    const flashes = collectFlashes();
    await db.syncCursors.bulkPut([
      { entityClass: 'character_inventory', revision: 99 },
      { entityClass: 'campaign_shared_item', revision: 99 },
    ]);
    stubServer((ops) =>
      ops.map((op) => ({
        clientOpId: op.clientOpId,
        status: 'rejected',
        reason: 'Group gear is turned off for this campaign.',
      })),
    );

    await drain();
    flashes.stop();

    expect(await db.campaignSharedItems.get(entryId)).toBeUndefined();
    expect(await db.characterInventory.get(CHEST)).toMatchObject({
      isContainer: true,
      revision: 3,
    });
    expect(await db.characterInventory.get(ROPE)).toMatchObject({ parentId: CHEST });
    expect(notices).toEqual([
      "Couldn't sync Give Travel chest — Group gear is turned off for this campaign.",
    ]);
    expect(await db.rejectionToasts.toArray()).toEqual([
      expect.objectContaining({ entityClass: 'campaign_shared_item', entityId: entryId }),
    ]);
    expect(flashes.keys).toEqual(
      expect.arrayContaining([
        `campaign_shared_item:${entryId}:entry`,
        `campaign_shared_item:${CAMPAIGN}:collection`,
        `character_inventory:${CHEST}:entry`,
        `character_inventory:${ROPE}:entry`,
      ]),
    );
    expect(await db.outbox.count()).toBe(0);
    // The server rows may have moved on: both classes are pulled again.
    expect(await db.syncCursors.get('character_inventory')).toBeUndefined();
    expect(await db.syncCursors.get('campaign_shared_item')).toBeUndefined();
  });

  it('keeps a newer edit of a split stack when the give is refused', async () => {
    login();
    await seed();
    const db = getLocalDb();
    await enqueueGiveToGroupGear({
      campaignId: CAMPAIGN,
      characterId: CHARACTER,
      inventoryItemId: POTIONS,
      quantity: 4,
    });
    await enqueueFieldPatch({
      entityClass: 'character_inventory',
      entityId: POTIONS,
      characterId: CHARACTER,
      fieldPath: 'quantity',
      attemptedValue: 1,
    });
    const sent = stubServer((ops) =>
      ops.map((op) => ({ clientOpId: op.clientOpId, status: 'rejected', reason: 'denied' })),
    );

    await drain();

    // Only the give was sent: the edit waits for it.
    expect(sent.flat().map((op) => op.command)).toEqual(['create']);
    expect((await db.characterInventory.get(POTIONS))?.quantity).toBe(1);
    const [edit] = await db.outbox.toArray();
    expect(edit).toMatchObject({ fieldPath: 'quantity', attemptedValue: 1, prevValue: 6 });
  });
});

describe('take from group gear', () => {
  it('creates the item and its contents with new ids and parents, as one patch', async () => {
    login();
    await seed();
    const db = getLocalDb();
    await db.campaignSharedItems.put(chestEntry());
    const { inventoryItemIds: ids, label } = await enqueueTakeFromGroupGear({
      campaignId: CAMPAIGN,
      entryId: ENTRY,
      characterId: CHARACTER,
      location: 'stashed',
    });
    expect(label).toBe('Travel chest');
    expect(ids).toHaveLength(4);
    const [chest, rope, pouch, coin] = await db.characterInventory.bulkGet(ids);
    expect(chest).toMatchObject({
      characterId: CHARACTER,
      name: 'Travel chest',
      parentId: null,
      worn: false,
      equipped: false,
      isContainer: true,
      revision: -1,
    });
    expect(rope).toMatchObject({ name: 'Rope', parentId: ids[0] });
    expect(pouch).toMatchObject({ name: 'Pouch', parentId: ids[0] });
    expect(coin).toMatchObject({ name: 'Coin', parentId: ids[2], quantity: 20 });
    expect(await db.campaignSharedItems.get(ENTRY)).toBeUndefined();
    const sent = stubServer(applied());

    await drain();

    expect(sent).toHaveLength(1);
    expect(sent[0]?.[0]).toMatchObject({
      entityClass: 'campaign_shared_item',
      entityId: ENTRY,
      command: 'patch',
      fieldPath: 'take',
      parentId: CAMPAIGN,
      attemptedValue: { characterId: CHARACTER, quantity: 1, location: 'stashed', itemIds: ids },
    });
    expect(sent[0]?.[0]?.baseRevision).toBeUndefined();
    expect(await db.outbox.count()).toBe(0);
    expect(await db.campaignSharedItems.get(ENTRY)).toBeUndefined();
    expect(syncStateStore.value).toBe('synced');
  });

  it('removes the taken items and their queued edits and restores the entry when refused', async () => {
    login();
    await seed();
    const db = getLocalDb();
    await db.campaignSharedItems.put(entry(ENTRY, 'Healing potion', { quantity: 6 }));
    const {
      inventoryItemIds: [taken],
    } = await enqueueTakeFromGroupGear({
      campaignId: CAMPAIGN,
      entryId: ENTRY,
      characterId: CHARACTER,
      quantity: 4,
      location: 'carried',
    });
    expect(await db.characterInventory.get(taken as string)).toMatchObject({
      quantity: 4,
      worn: true,
    });
    expect((await db.campaignSharedItems.get(ENTRY))?.quantity).toBe(2);
    await enqueueFieldPatch({
      entityClass: 'character_inventory',
      entityId: taken as string,
      characterId: CHARACTER,
      fieldPath: 'name',
      attemptedValue: 'Potions of healing',
    });
    const notices: string[] = [];
    setRejectionNotifier((record) => notices.push(rejectionToastText(record)));
    const flashes = collectFlashes();
    const sent = stubServer((ops) =>
      ops.map((op) => ({
        clientOpId: op.clientOpId,
        status: 'rejected',
        reason: "Couldn't take 4 × Healing potion — only 2 remain.",
      })),
    );

    await drain();
    flashes.stop();

    expect(sent.flat().map((op) => op.fieldPath)).toEqual(['take']);
    expect(await db.characterInventory.get(taken as string)).toBeUndefined();
    expect(await db.outbox.count()).toBe(0);
    expect(await db.campaignSharedItems.get(ENTRY)).toMatchObject({ quantity: 6, revision: 7 });
    expect(notices).toEqual(["Couldn't take 4 × Healing potion — only 2 remain."]);
    expect(await db.rejectionToasts.toArray()).toEqual([
      expect.objectContaining({
        entityId: ENTRY,
        parentId: CAMPAIGN,
        takeReview: { characterId: CHARACTER, quantity: 4, location: 'carried' },
      }),
    ]);
    expect(flashes.keys).toContain(`campaign_shared_item:${ENTRY}:entry`);
    expect(flashes.keys).toContain(`campaign_shared_item:${CAMPAIGN}:collection`);
    expect(await db.syncCursors.get('campaign_shared_item')).toBeUndefined();
  });

  it('takes just the reviewed single unit when the stack grows before enqueue', async () => {
    login();
    await seed();
    const db = getLocalDb();
    const reviewed = entry(ENTRY, 'Lantern');
    await db.campaignSharedItems.put({ ...reviewed, quantity: 3 });
    const { inventoryItemIds } = await enqueueTakeFromGroupGear({
      campaignId: CAMPAIGN,
      entryId: ENTRY,
      reviewed,
      characterId: CHARACTER,
      quantity: 1,
      location: 'carried',
    });
    expect(await db.characterInventory.bulkGet(inventoryItemIds)).toMatchObject([{ quantity: 1 }]);
    expect(await db.campaignSharedItems.get(ENTRY)).toMatchObject({ quantity: 2 });
  });

  it('refuses a take that is turned off for the campaign, without queueing', async () => {
    login();
    await seed(false);
    const db = getLocalDb();
    await db.campaignSharedItems.put(entry(ENTRY, 'Rope'));
    await expect(
      enqueueTakeFromGroupGear({
        campaignId: CAMPAIGN,
        entryId: ENTRY,
        characterId: CHARACTER,
        location: 'carried',
      }),
    ).rejects.toThrow('Group gear is turned off for this campaign.');
    expect(await db.campaignSharedItems.get(ENTRY)).toBeDefined();
    expect(await db.outbox.count()).toBe(0);
  });
});

describe('group gear ordering', () => {
  it("replays a take in order with its character's inventory edits", async () => {
    login();
    await seed();
    const db = getLocalDb();
    await db.campaignSharedItems.put(entry(ENTRY, 'Lantern'));
    await enqueueFieldPatch({
      entityClass: 'character_inventory',
      entityId: SWORD,
      characterId: CHARACTER,
      fieldPath: 'name',
      attemptedValue: 'Longsword',
    });
    const {
      inventoryItemIds: [lantern],
    } = await enqueueTakeFromGroupGear({
      campaignId: CAMPAIGN,
      entryId: ENTRY,
      characterId: CHARACTER,
      location: 'carried',
    });
    // Editing an item the take created, and the sword again.
    await enqueueFieldPatch({
      entityClass: 'character_inventory',
      entityId: lantern as string,
      characterId: CHARACTER,
      fieldPath: 'name',
      attemptedValue: 'Hooded lantern',
    });
    await enqueueFieldPatch({
      entityClass: 'character_inventory',
      entityId: SWORD,
      characterId: CHARACTER,
      fieldPath: 'name',
      attemptedValue: 'Broadsword',
    });
    expect((await readDrainableOps(50)).map((op) => op.entityId)).toEqual([SWORD]);
    const sent = stubServer(applied(30));
    for (let attempt = 0; attempt < 4; attempt += 1) await drain();
    // The two independent edits must both follow the take, in either order.
    const batches = sent.map((batch) => batch.map((op) => op.attemptedValue));
    expect(batches).toHaveLength(3);
    expect(batches[0]).toEqual(['Longsword']);
    expect(batches[1]).toEqual([expect.objectContaining({ itemIds: [lantern] })]);
    expect(batches[2]?.sort()).toEqual(['Broadsword', 'Hooded lantern']);
    expect(await db.characterInventory.get(SWORD)).toMatchObject({ name: 'Broadsword' });
    expect(await db.outbox.count()).toBe(0);
  });

  it('holds edits of a given entry until the give settles', async () => {
    login();
    await seed();
    const db = getLocalDb();
    const { entryId } = await enqueueGiveToGroupGear({
      campaignId: CAMPAIGN,
      characterId: CHARACTER,
      inventoryItemId: POTIONS,
      quantity: 2,
    });
    await enqueueFieldPatch({
      entityClass: 'campaign_shared_item',
      entityId: entryId,
      campaignId: CAMPAIGN,
      fieldPath: 'notes',
      attemptedValue: 'For emergencies',
    });
    expect((await readDrainableOps(50)).map((op) => op.command)).toEqual(['create']);
    const sent = stubServer(applied(40));
    await drain();
    await drain();
    expect(sent.map((batch) => batch.map((op) => op.command))).toEqual([['create'], ['patch']]);
    expect(await db.campaignSharedItems.get(entryId)).toMatchObject({
      notes: 'For emergencies',
      revision: 40,
    });
  });
});

describe('group gear field edits', () => {
  async function seedEntry() {
    login();
    await seed();
    await getLocalDb().campaignSharedItems.put(entry(ENTRY, 'Rope', { quantity: 5 }));
  }

  function editEntry(fieldPath: string, attemptedValue: unknown) {
    return enqueueFieldPatch({
      entityClass: 'campaign_shared_item',
      entityId: ENTRY,
      campaignId: CAMPAIGN,
      fieldPath,
      attemptedValue,
      flashKey: `campaign_shared_item:${ENTRY}:${fieldPath}`,
    });
  }

  it('queues a slow same-field follow-up behind the first save; the later value wins', async () => {
    await seedEntry();
    const db = getLocalDb();
    await editEntry('name', 'Rope (50 ft)');
    let release: (outcomes: Outcome[]) => void = () => {};
    const sent = stubServer((ops) =>
      sent.length === 1
        ? new Promise<Outcome[]>((resolve) => {
            release = resolve;
          })
        : applied(9)(ops),
    );
    const first = drain();
    await vi.waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0]?.[0]).toMatchObject({ parentId: CAMPAIGN, baseRevision: 7, prevValue: 'Rope' });
    await editEntry('name', 'Rope (100 ft)');
    release(applied(8)(sent[0] ?? []));
    await first;
    await drain();
    expect(sent.at(-1)?.[0]).toMatchObject({ fieldPath: 'name', attemptedValue: 'Rope (100 ft)' });
    expect(await db.campaignSharedItems.get(ENTRY)).toMatchObject({
      name: 'Rope (100 ft)',
      revision: 9,
    });
    expect(await db.outbox.count()).toBe(0);
  });

  it('lands a slow different-field follow-up without it being clobbered', async () => {
    await seedEntry();
    const db = getLocalDb();
    await editEntry('name', 'Rope (50 ft)');
    let release: (outcomes: Outcome[]) => void = () => {};
    const sent = stubServer((ops) =>
      sent.length === 1
        ? new Promise<Outcome[]>((resolve) => {
            release = resolve;
          })
        : applied(9)(ops),
    );
    const first = drain();
    await vi.waitFor(() => expect(sent).toHaveLength(1));
    await editEntry('quantity', 3);
    release(applied(8)(sent[0] ?? []));
    await first;
    expect(await db.campaignSharedItems.get(ENTRY)).toMatchObject({
      name: 'Rope (50 ft)',
      quantity: 3,
    });
    await drain();
    expect(sent.at(-1)?.[0]).toMatchObject({ fieldPath: 'quantity', attemptedValue: 3 });
    expect(await db.outbox.count()).toBe(0);
  });

  it('rolls a refused edit back with a toast and a flash', async () => {
    await seedEntry();
    const db = getLocalDb();
    const notices: string[] = [];
    setRejectionNotifier((record) => notices.push(record.reason));
    const flashes = collectFlashes();
    await editEntry('quantity', 0);
    stubServer((ops) =>
      ops.map((op) => ({ clientOpId: op.clientOpId, status: 'rejected', reason: 'too few' })),
    );
    await drain();
    flashes.stop();
    expect((await db.campaignSharedItems.get(ENTRY))?.quantity).toBe(5);
    expect(notices).toEqual(['too few']);
    expect(await db.rejectionToasts.count()).toBe(1);
    expect(flashes.keys).toContain(`campaign_shared_item:${ENTRY}:quantity`);
  });

  it('refuses to remove more units than the player reviewed', async () => {
    await seedEntry();
    const db = getLocalDb();
    const reviewed = entry(ENTRY, 'Rope', { quantity: 5 });
    await db.campaignSharedItems.update(ENTRY, { quantity: 8 });
    await expect(
      enqueueRemoveGroupGear({ campaignId: CAMPAIGN, entryId: ENTRY, reviewed }),
    ).rejects.toThrow(/changed/i);
    expect(await db.campaignSharedItems.get(ENTRY)).toMatchObject({ quantity: 8 });
    expect(await db.outbox.count()).toBe(0);
  });

  it('flashes the campaign when a refused addition leaves no row to highlight', async () => {
    await seedEntry();
    const db = getLocalDb();
    await enqueueAddGroupGear({
      campaignId: CAMPAIGN,
      entityId: OTHER_ENTRY,
      body: { name: 'Tent', quantity: 1, weightLbs: 12, cost: 40 },
    });
    const flashes = collectFlashes();
    stubServer((ops) =>
      ops.map((op) => ({ clientOpId: op.clientOpId, status: 'rejected', reason: 'denied' })),
    );
    await drain();
    flashes.stop();
    expect(await db.campaignSharedItems.get(OTHER_ENTRY)).toBeUndefined();
    expect(await db.rejectionToasts.toArray()).toMatchObject([
      { entityId: OTHER_ENTRY, reason: 'denied' },
    ]);
    expect(flashes.keys).toContain(`campaign_shared_item:${CAMPAIGN}:create`);
  });

  it('adds and removes entries through the outbox', async () => {
    await seedEntry();
    const db = getLocalDb();
    await enqueueAddGroupGear({
      campaignId: CAMPAIGN,
      entityId: OTHER_ENTRY,
      body: { name: 'Tent', quantity: 1, weightLbs: 12, cost: 40 },
    });
    expect(await db.campaignSharedItems.get(OTHER_ENTRY)).toMatchObject({
      campaignId: CAMPAIGN,
      name: 'Tent',
      notes: null,
      details: { contents: [] },
      revision: -1,
    });
    await enqueueRemoveGroupGear({
      campaignId: CAMPAIGN,
      entryId: ENTRY,
      reviewed: entry(ENTRY, 'Rope', { quantity: 5 }),
    });
    expect(await db.campaignSharedItems.get(ENTRY)).toBeUndefined();
    const sent = stubServer(applied(12));
    await drain();
    expect(sent[0]?.map((op) => [op.command, op.entityId, op.parentId])).toEqual([
      ['create', OTHER_ENTRY, CAMPAIGN],
      ['delete', ENTRY, CAMPAIGN],
    ]);
    expect(sent[0]?.[0]?.attemptedValue).not.toHaveProperty('campaignId');
  });
});

describe('cursor pulls never overwrite pending group gear intent (S4)', () => {
  it('keeps edited fields, taken quantities, wholly taken entries and given items', async () => {
    login();
    await seed();
    const db = getLocalDb();
    await db.campaignSharedItems.bulkPut([
      entry(ENTRY, 'Rope', { quantity: 5 }),
      entry(OTHER_ENTRY, 'Healing potion', { quantity: 6 }),
      entry(LAST_ENTRY, 'Lantern'),
    ]);
    await enqueueFieldPatch({
      entityClass: 'campaign_shared_item',
      entityId: ENTRY,
      campaignId: CAMPAIGN,
      fieldPath: 'name',
      attemptedValue: 'Rope (50 ft)',
    });
    for (const [entryId, quantity] of [
      [OTHER_ENTRY, 2],
      [LAST_ENTRY, undefined],
    ] as const)
      await enqueueTakeFromGroupGear({
        campaignId: CAMPAIGN,
        entryId,
        characterId: CHARACTER,
        quantity,
        location: 'carried',
      });
    await enqueueGiveToGroupGear({
      campaignId: CAMPAIGN,
      characterId: CHARACTER,
      inventoryItemId: POTIONS,
      quantity: 4,
    });
    await enqueueGiveToGroupGear({
      campaignId: CAMPAIGN,
      characterId: CHARACTER,
      inventoryItemId: CHEST,
    });
    const change = <T extends { id: string }>(entityClass: string, data: T) => ({
      entityClass,
      entityId: data.id,
      command: 'patch',
      revision: 20,
      data: { ...data, revision: 20 },
    });
    stubServer(
      () => new Promise<Outcome[]>(() => {}),
      () => ({
        changes: [
          change('campaign_shared_item', { ...entry(ENTRY, 'Rope', { quantity: 5 }), cost: 9 }),
          change('campaign_shared_item', {
            ...entry(OTHER_ENTRY, 'Healing potion', { quantity: 6 }),
            notes: 'Shared',
          }),
          change('campaign_shared_item', entry(LAST_ENTRY, 'Lantern')),
          change('character_inventory', item(POTIONS, 'Potion of healing', { quantity: 6 })),
          change('character_inventory', item(CHEST, 'Travel chest', { isContainer: true })),
          change('character_inventory', item(ROPE, 'Rope', { parentId: CHEST })),
        ],
      }),
    );

    await getSyncOrchestrator().triggerCursorPull();

    expect(await db.campaignSharedItems.get(ENTRY)).toMatchObject({
      name: 'Rope (50 ft)',
      cost: 9,
      revision: 20,
    });
    expect(await db.campaignSharedItems.get(OTHER_ENTRY)).toMatchObject({
      quantity: 4,
      notes: 'Shared',
    });
    expect(await db.campaignSharedItems.get(LAST_ENTRY)).toBeUndefined();
    expect(await db.characterInventory.get(POTIONS)).toMatchObject({
      name: 'Potion of healing',
      quantity: 2,
    });
    expect(await db.characterInventory.bulkGet([CHEST, ROPE])).toEqual([undefined, undefined]);
  });
});

describe('group gear lifecycle', () => {
  it('logout purges the group gear store (S9)', async () => {
    login();
    await seed();
    const db = getLocalDb();
    await db.campaignSharedItems.put(entry(ENTRY, 'Rope'));
    await getSyncOrchestrator().purge();
    expect(await getLocalDb().campaignSharedItems.count()).toBe(0);
  });

  it('drops an ex-member’s group gear, keeping entries with queued intent', async () => {
    login();
    await seed();
    const db = getLocalDb();
    await db.campaignSharedItems.bulkPut([
      entry(ENTRY, 'Rope'),
      entry(OTHER_ENTRY, 'Tent'),
      entry(LAST_ENTRY, 'Lantern', { revision: -1 }),
    ]);
    await enqueueFieldPatch({
      entityClass: 'campaign_shared_item',
      entityId: OTHER_ENTRY,
      campaignId: CAMPAIGN,
      fieldPath: 'name',
      attemptedValue: 'Big tent',
    });
    stubServer(
      () => [],
      () => ({ changes: [], accessible: { characterIds: [], campaignIds: [] } }),
    );

    await getSyncOrchestrator().triggerCursorPull();

    expect(await db.campaignSharedItems.get(ENTRY)).toBeUndefined();
    expect(await db.campaignSharedItems.get(OTHER_ENTRY)).toMatchObject({ name: 'Big tent' });
    expect(await db.campaignSharedItems.get(LAST_ENTRY)).toBeDefined();
  });
});
