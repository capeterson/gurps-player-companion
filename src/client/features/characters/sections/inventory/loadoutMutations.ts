/** Local-first loadout writes. Every change goes through the outbox (S1). */
import {
  type LoadoutRef,
  type PlannedSwitch,
  type SortableLoadout,
  loadoutMoveUpdates,
  nextLoadoutSortOrder,
  planLastEquippedRestore,
  planLoadoutSwitch,
} from '../../../../../shared/domain/loadouts.ts';
import {
  type EquipmentSwitch,
  LOADOUTS_PER_CHARACTER,
  LOADOUT_NAME_MAX,
  type LoadoutAction,
  type LoadoutEntry,
  type LoadoutMode,
  loadoutCreate,
  loadoutEntry,
  loadoutItemIds,
} from '../../../../../shared/schemas/loadout.ts';
import {
  type LocalCharacterInventory,
  type LocalCharacterLoadout,
  getLocalDb,
} from '../../../../db/dexie.ts';
import { makeFlashKey } from '../../../../sync/flashBus.ts';
import {
  enqueueCreate,
  enqueueDelete,
  enqueueEquipmentSwitch,
  enqueueFieldPatch,
  enqueueFieldPatches,
  newClientId,
} from '../../../../sync/outbox.ts';

async function insertLoadout(characterId: string, mode: LoadoutMode, copyId?: string) {
  const db = getLocalDb();
  return db.transaction(
    'rw',
    [db.characterLoadouts, db.characterInventory, db.outbox],
    async () => {
      const rows = await db.characterLoadouts.where('characterId').equals(characterId).toArray();
      if (rows.length >= LOADOUTS_PER_CHARACTER)
        throw new Error(`A character can have at most ${LOADOUTS_PER_CHARACTER} loadouts`);
      const copy = rows.find((row) => row.id === copyId);
      if (copyId && !copy) throw new Error('This loadout no longer exists');
      const itemIds = copy
        ? copy.itemIds
        : mode === 'partial'
          ? []
          : (
              await db.characterInventory
                .where('characterId')
                .equals(characterId)
                .filter((item) => item.equipped)
                .toArray()
            ).map(({ id, name }) => ({ itemId: id, action: 'equip', name }));
      const input = loadoutCreate.parse({
        name: copy ? `Copy of ${copy.name}`.slice(0, LOADOUT_NAME_MAX) : 'New loadout',
        itemIds,
        mode: copy?.mode ?? mode,
        sortOrder: nextLoadoutSortOrder(rows),
      });
      const id = newClientId();
      await enqueueCreate({
        entityClass: 'character_loadout',
        entityId: id,
        characterId,
        attemptedValue: { ...input, characterId },
        humanName: `Loadout ${input.name}`,
      });
      return id;
    },
  );
}

export function createLoadout(characterId: string, mode: LoadoutMode) {
  return insertLoadout(characterId, mode);
}

export function duplicateLoadout(characterId: string, loadoutId: string) {
  return insertLoadout(characterId, 'complete', loadoutId);
}

export function setLoadoutMode(characterId: string, id: string, mode: LoadoutMode) {
  return enqueueFieldPatch({
    entityClass: 'character_loadout',
    entityId: id,
    characterId,
    fieldPath: 'mode',
    attemptedValue: mode,
    humanName: 'Loadout mode',
    flashKey: makeFlashKey('character_loadout', id, 'mode'),
  });
}

export function renameLoadout(characterId: string, id: string, name: string) {
  return enqueueFieldPatch({
    entityClass: 'character_loadout',
    entityId: id,
    characterId,
    fieldPath: 'name',
    attemptedValue: name,
    humanName: 'Loadout name',
    flashKey: makeFlashKey('character_loadout', id, 'name'),
  });
}

// Merge independent assignments with the latest stored instructions. Missing
// items stay visible until the player explicitly removes or replaces them.
async function editInstructions(
  id: string,
  ids: readonly string[] | null,
  update: (
    loadout: LocalCharacterLoadout,
    inventory: Map<string, LocalCharacterInventory>,
  ) => readonly LoadoutEntry[],
) {
  const db = getLocalDb();
  await db.transaction('rw', [db.characterLoadouts, db.characterInventory, db.outbox], async () => {
    const loadout = await db.characterLoadouts.get(id);
    if (!loadout) throw new Error('This loadout no longer exists');
    const items = ids
      ? await db.characterInventory.bulkGet([...ids])
      : await db.characterInventory.where('characterId').equals(loadout.characterId).toArray();
    const inventory = new Map<string, LocalCharacterInventory>();
    for (const item of items)
      if (item?.characterId === loadout.characterId) inventory.set(item.id, item);
    const next = loadoutItemIds.parse(update(loadout, inventory));
    await enqueueFieldPatch({
      entityClass: 'character_loadout',
      entityId: id,
      characterId: loadout.characterId,
      fieldPath: 'itemIds',
      attemptedValue: next,
      humanName: `${loadout.name}: items`,
      flashKey: makeFlashKey('character_loadout', id, 'itemIds'),
    });
  });
}

export function assignLoadoutItems(
  id: string,
  itemIds: readonly string[],
  action: LoadoutAction | 'default',
  location?: string,
) {
  const selected = new Set(itemIds);
  return editInstructions(id, action === 'default' ? [] : itemIds, (loadout, inventory) => {
    const kept = loadout.itemIds.filter((entry) => !selected.has(loadoutEntry(entry).itemId));
    if (action !== 'default') {
      for (const itemId of selected) {
        const item = inventory.get(itemId);
        if (!item) throw new Error('An item no longer exists. Review your selection.');
        kept.push({
          itemId,
          action,
          name: item.name,
          ...(action === 'stash' && location ? { location } : {}),
        });
      }
    }
    return kept;
  });
}

export function replaceLoadoutItem(id: string, missingId: string, newId: string) {
  return editInstructions(id, [missingId, newId], (loadout, inventory) => {
    const replacement = inventory.get(newId);
    const entries = loadout.itemIds.map(loadoutEntry);
    if (
      !replacement ||
      inventory.has(missingId) ||
      !entries.some((entry) => entry.itemId === missingId)
    )
      throw new Error('The inventory changed. Choose a replacement again.');
    if (entries.some((entry) => entry.itemId === newId))
      throw new Error(`${replacement.name} already has an instruction`);
    return loadout.itemIds.map((entry) => {
      const original = loadoutEntry(entry);
      return original.itemId === missingId
        ? { ...original, itemId: newId, name: replacement.name }
        : entry;
    });
  });
}

export function captureLoadout(
  characterId: string,
  id: string,
  expected: readonly LoadoutEntry[],
  updated: readonly LoadoutEntry[],
) {
  return editInstructions(id, null, (loadout, inventory) => {
    const equipped = new Set(
      updated
        .map(loadoutEntry)
        .filter((entry) => entry.action === 'equip')
        .map((entry) => entry.itemId),
    );
    if (
      characterId !== loadout.characterId ||
      JSON.stringify(loadout.itemIds) !== JSON.stringify(expected) ||
      Array.from(inventory.values()).some((item) => item.equipped !== equipped.has(item.id))
    )
      throw new Error('Your equipment or loadout changed. Review the update again.');
    return updated;
  });
}

export function moveLoadout(
  characterId: string,
  sorted: readonly SortableLoadout[],
  from: number,
  to: number,
) {
  return enqueueFieldPatches(
    loadoutMoveUpdates(sorted, from, to).map((update) => ({
      entityClass: 'character_loadout' as const,
      entityId: update.id,
      characterId,
      fieldPath: 'sortOrder',
      attemptedValue: update.sortOrder,
      humanName: 'Loadout order',
      flashKey: makeFlashKey('character_loadout', update.id, 'sortOrder'),
    })),
  );
}

export function deleteLoadout(characterId: string, id: string, name: string) {
  return enqueueDelete({
    entityClass: 'character_loadout',
    entityId: id,
    characterId,
    humanName: `Loadout ${name}`,
  });
}

/** A switch needs review. A restore offers both variants, planned from the same
 * stored snapshot, so the choice the player confirms is the one re-checked. */
export class SwitchReview extends Error {
  constructor(
    readonly plan: PlannedSwitch,
    readonly preserved?: PlannedSwitch,
  ) {
    super('Review the equipment changes before switching.');
  }
}

function byItemId(a: { itemId: string }, b: { itemId: string }) {
  return a.itemId.localeCompare(b.itemId);
}

// Always check the freshly planned operation, including when the menu was
// opened before an inventory edit. A confirmation covers only that review.
function reviewedPlan(plan: PlannedSwitch, reviewed?: PlannedSwitch) {
  const { conflicts, retrievals, skipped, missingIds, unrestored } = plan;
  if (
    conflicts.length ||
    retrievals.length ||
    skipped.length ||
    missingIds.length ||
    unrestored.length
  ) {
    // The sheet is name-sorted, while the transaction reads primary-key order.
    const consequences = (p: PlannedSwitch) => [
      [...p.conflicts].sort(),
      [...p.retrievals].sort(byItemId),
      [...p.skipped].sort(byItemId),
      [...p.missingIds].sort(),
      [...p.unrestored].sort(),
      [...p.record.changes].sort(byItemId),
    ];
    if (!reviewed || JSON.stringify(consequences(plan)) !== JSON.stringify(consequences(reviewed)))
      throw new SwitchReview(plan);
  }
  return plan;
}

export async function equipLoadout(
  characterId: string,
  loadout: LoadoutRef,
  reviewed?: PlannedSwitch,
) {
  const db = getLocalDb();
  return db.transaction(
    'rw',
    [db.characterLoadouts, db.characterInventory, db.characters, db.outbox],
    async () => {
      const saved = await db.characterLoadouts.get(loadout.id);
      if (!saved || saved.characterId !== characterId)
        throw new Error('This loadout no longer exists');
      if (
        JSON.stringify(saved.itemIds) !== JSON.stringify(loadout.itemIds) ||
        (saved.mode ?? 'complete') !== (loadout.mode ?? 'complete') ||
        saved.name !== loadout.name
      )
        throw new Error('This loadout changed. Review it again.');
      return enqueueEquipmentSwitch({
        characterId,
        humanName: `Equip ${saved.name}`,
        plan: (items, current) =>
          reviewedPlan(
            planLoadoutSwitch(items, saved, current, new Date().toISOString()),
            reviewed,
          ),
      });
    },
  );
}

export function restoreLastEquipped(
  characterId: string,
  expected: EquipmentSwitch,
  reviewed?: PlannedSwitch,
  preserveChanges = false,
) {
  return enqueueEquipmentSwitch({
    characterId,
    humanName: 'Restore Last Equipped',
    plan: (items, current) => {
      if (
        !current ||
        current.switchedAt !== expected.switchedAt ||
        current.activeLoadoutId !== expected.activeLoadoutId ||
        current.kind !== expected.kind
      )
        throw new Error('Equipment has switched again. Open Loadouts to see the latest restore.');
      const now = new Date().toISOString();
      try {
        return reviewedPlan(
          planLastEquippedRestore(items, current, now, preserveChanges),
          reviewed,
        );
      } catch (error) {
        if (!(error instanceof SwitchReview)) throw error;
        throw new SwitchReview(
          planLastEquippedRestore(items, current, now, false),
          planLastEquippedRestore(items, current, now, true),
        );
      }
    },
  });
}
