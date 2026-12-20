/** Local-first loadout writes. Every change goes through the outbox (S1). */
import {
  type PlannedSwitch,
  type ResolvedLoadout,
  type SortableLoadout,
  loadoutMoveUpdates,
  nextLoadoutSortOrder,
  planLastEquippedRestore,
  planLoadoutSwitch,
  resolveLoadout,
} from '../../../../../shared/domain/loadouts.ts';
import {
  type EquipmentSwitch,
  LOADOUTS_PER_CHARACTER,
  LOADOUT_NAME_MAX,
  type LoadoutAction,
  type LoadoutEntry,
  type LoadoutInstruction,
  type LoadoutMode,
  loadoutCreate,
  loadoutEntry,
  loadoutIncludes,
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
        includedLoadoutIds: copy?.includedLoadoutIds ?? [],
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

/** A loadout included elsewhere stays partial: including complete loadouts is refused. */
export async function setLoadoutMode(characterId: string, id: string, mode: LoadoutMode) {
  const db = getLocalDb();
  await db.transaction('rw', [db.characterLoadouts, db.outbox], async () => {
    if (mode === 'complete') {
      const includer = (
        await db.characterLoadouts.where('characterId').equals(characterId).toArray()
      ).find((row) => row.id !== id && row.includedLoadoutIds?.includes(id));
      if (includer)
        throw new Error(`${includer.name} includes this loadout; remove it there first.`);
    }
    await enqueueFieldPatch({
      entityClass: 'character_loadout',
      entityId: id,
      characterId,
      fieldPath: 'mode',
      attemptedValue: mode,
      humanName: 'Loadout mode',
      flashKey: makeFlashKey('character_loadout', id, 'mode'),
    });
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
    siblings: readonly LocalCharacterLoadout[],
  ) => readonly LoadoutEntry[],
  field?: { itemId: string; label: string },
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
    const siblings = await db.characterLoadouts
      .where('characterId')
      .equals(loadout.characterId)
      .toArray();
    const next = loadoutItemIds.parse(update(loadout, inventory, siblings));
    await enqueueFieldPatch({
      entityClass: 'character_loadout',
      entityId: id,
      characterId: loadout.characterId,
      fieldPath: 'itemIds',
      attemptedValue: next,
      humanName: field
        ? `${loadout.name}: ${inventory.get(field.itemId)?.name ?? 'Item'} ${field.label}`
        : `${loadout.name}: items`,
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
    const previous = new Map(
      loadout.itemIds.map((entry) => [loadoutEntry(entry).itemId, loadoutEntry(entry)]),
    );
    const kept = loadout.itemIds.filter((entry) => !selected.has(loadoutEntry(entry).itemId));
    if (action !== 'default') {
      for (const itemId of selected) {
        const item = inventory.get(itemId);
        if (!item) throw new Error('An item no longer exists. Review your selection.');
        // A quantity (and where the rest is kept) belongs to taking the item.
        const old = previous.get(itemId);
        const quantity =
          (action === 'equip' || action === 'carry') && old?.quantity !== undefined
            ? { quantity: old.quantity, ...(old.location ? { location: old.location } : {}) }
            : {};
        kept.push({
          itemId,
          action,
          name: item.name,
          ...(action === 'stash' && location ? { location } : {}),
          ...quantity,
        });
      }
    }
    return kept;
  });
}

/** Change one field of an existing instruction; the schema rejects invalid combinations. */
function editInstruction(
  id: string,
  itemId: string,
  label: string,
  change: (entry: LoadoutInstruction) => LoadoutInstruction,
) {
  return editInstructions(
    id,
    [itemId],
    (loadout) => {
      let found = false;
      const next = loadout.itemIds.map((entry) => {
        const current = loadoutEntry(entry);
        if (current.itemId !== itemId) return entry;
        found = true;
        return change(current);
      });
      if (!found) throw new Error('Choose Equip or Carry for this item first.');
      return next;
    },
    { itemId, label },
  );
}

/** Units of a stack to have on the player; undefined takes the whole stack. */
export function setInstructionQuantity(id: string, itemId: string, quantity: number | undefined) {
  return editInstruction(id, itemId, 'quantity', ({ quantity: _old, location, ...entry }) => {
    if (entry.action !== 'equip' && entry.action !== 'carry')
      throw new Error('Only Equip and Carry take a quantity.');
    return quantity === undefined
      ? entry
      : { ...entry, quantity, ...(location ? { location } : {}) };
  });
}

/** Stash destination, or where the rest of a partly taken stack is kept. */
export function setInstructionLocation(id: string, itemId: string, location: string | undefined) {
  return editInstruction(id, itemId, 'stash location', ({ location: _old, ...entry }) =>
    location ? { ...entry, location } : entry,
  );
}

/** Partial loadouts this loadout reuses. One level: an included loadout includes nothing. */
export async function setIncludedLoadouts(
  characterId: string,
  loadoutId: string,
  ids: readonly string[],
) {
  const db = getLocalDb();
  await db.transaction('rw', [db.characterLoadouts, db.outbox], async () => {
    const rows = await db.characterLoadouts.where('characterId').equals(characterId).toArray();
    const self = rows.find((row) => row.id === loadoutId);
    if (!self) throw new Error('This loadout no longer exists');
    const next = loadoutIncludes.parse(ids.map((value) => value.toLowerCase()));
    if (next.length) {
      const includer = rows.find(
        (row) => row.id !== loadoutId && row.includedLoadoutIds?.includes(loadoutId),
      );
      if (includer)
        throw new Error(`${includer.name} includes this loadout, so it can't include others.`);
    }
    for (const includedId of next) {
      if (includedId === loadoutId) throw new Error("A loadout can't include itself.");
      const included = rows.find((row) => row.id === includedId);
      if (included?.includedLoadoutIds?.length)
        throw new Error(`${included.name} includes other loadouts, so it can't be included.`);
      if (included && (included.mode ?? 'complete') === 'complete')
        throw new Error(
          `${included.name} is a complete loadout; only partial loadouts can be included.`,
        );
    }
    await enqueueFieldPatch({
      entityClass: 'character_loadout',
      entityId: loadoutId,
      characterId,
      fieldPath: 'includedLoadoutIds',
      attemptedValue: next,
      humanName: `${self.name}: included loadouts`,
      flashKey: makeFlashKey('character_loadout', loadoutId, 'includedLoadoutIds'),
    });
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
  return editInstructions(id, null, (loadout, inventory, siblings) => {
    // Inherited Equip instructions count too: they stay in effect after the update.
    const effective = resolveLoadout({ ...loadout, itemIds: updated }, siblings).loadout;
    const equipped = new Set(
      effective.itemIds
        .map(loadoutEntry)
        .filter((entry) => entry.action === 'equip')
        .map((entry) => entry.itemId.toLowerCase()),
    );
    if (
      characterId !== loadout.characterId ||
      JSON.stringify(loadout.itemIds) !== JSON.stringify(expected) ||
      Array.from(inventory.values()).some(
        (item) => item.equipped !== equipped.has(item.id.toLowerCase()),
      )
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
// opened before an inventory edit. A confirmation covers exactly what was
// reviewed: any difference, including warnings that disappeared, asks again.
function reviewedPlan(plan: PlannedSwitch, reviewed?: PlannedSwitch, includeWarnings = false) {
  // The sheet is name-sorted, while the transaction reads primary-key order.
  // Each plan names newly split rows afresh; compare them by their source.
  const consequences = (p: PlannedSwitch) => [
    [...p.conflicts].sort(),
    [...p.retrievals].sort(byItemId),
    [...p.skipped].sort(byItemId),
    [...p.missingIds].sort(),
    [...p.unrestored].sort(),
    [...p.shortfalls].sort(byItemId),
    [...p.unsplittable].sort(),
    p.record.changes
      .map((change) => (change.before === null ? { ...change, itemId: '' } : change))
      .sort((a, b) => byItemId(a, b) || (a.sourceId ?? '').localeCompare(b.sourceId ?? '')),
  ];
  const needsReview =
    includeWarnings ||
    plan.conflicts.length ||
    plan.retrievals.length ||
    plan.skipped.length ||
    plan.missingIds.length ||
    plan.unrestored.length ||
    plan.shortfalls.length ||
    plan.unsplittable.length;
  if (
    reviewed
      ? JSON.stringify(consequences(plan)) !== JSON.stringify(consequences(reviewed))
      : needsReview
  )
    throw new SwitchReview(plan);
  return plan;
}

/** Equip only the effective instructions and include precedence the player saw. */
export async function equipLoadout(
  characterId: string,
  shown: ResolvedLoadout,
  reviewed?: PlannedSwitch,
) {
  const db = getLocalDb();
  return db.transaction(
    'rw',
    [db.characterLoadouts, db.characterInventory, db.characters, db.outbox],
    async () => {
      const all = await db.characterLoadouts.where('characterId').equals(characterId).toArray();
      const saved = all.find((row) => row.id === shown.loadout.id);
      if (!saved) throw new Error('This loadout no longer exists');
      const resolved = resolveLoadout(saved, all);
      const snapshot = (resolution: ResolvedLoadout) => [
        resolution.loadout.name,
        resolution.loadout.mode ?? 'complete',
        resolution.loadout.includedLoadoutIds ?? [],
        resolution.loadout.itemIds,
        [...resolution.sources],
        resolution.missingIncludeIds,
        resolution.conflicts,
      ];
      if (JSON.stringify(snapshot(resolved)) !== JSON.stringify(snapshot(shown)))
        throw new Error('This loadout changed. Review it again.');
      return enqueueEquipmentSwitch({
        characterId,
        humanName: `Equip ${saved.name}`,
        plan: (items, current) =>
          reviewedPlan(
            planLoadoutSwitch(
              items,
              resolved.loadout,
              current,
              new Date().toISOString(),
              newClientId,
            ),
            reviewed,
            resolved.conflicts.length > 0 || resolved.missingIncludeIds.length > 0,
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
          planLastEquippedRestore(items, current, now, preserveChanges, newClientId),
          reviewed,
        );
      } catch (error) {
        if (!(error instanceof SwitchReview)) throw error;
        throw new SwitchReview(
          planLastEquippedRestore(items, current, now, false, newClientId),
          planLastEquippedRestore(items, current, now, true, newClientId),
        );
      }
    },
  });
}
