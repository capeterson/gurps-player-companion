/**
 * Equipment loadouts describe what to equip, carry and stash. A switch
 * doubles as Last Equipped; restoring it writes another reversible switch.
 *
 * Pure and shared: the PWA applies a planned switch locally and queues it,
 * and the server validates and applies the same record (REST and sync).
 */
import {
  type EquipmentSwitch,
  type EquipmentSwitchChange,
  type InventorySwitchState,
  type LoadoutEntry,
  type LoadoutInstruction,
  type LoadoutMode,
  loadoutEntry,
} from '../schemas/loadout.ts';
import { equippedOffPlayer } from './inventoryAvailability.ts';

export interface LoadoutInventoryItem {
  readonly id: string;
  readonly name?: string | undefined;
  readonly parentId: string | null;
  readonly worn: boolean;
  readonly externalLocation: string | null;
  readonly equipped: boolean;
  readonly quantity: number;
  readonly isContainer: boolean;
}

export interface LoadoutRef {
  readonly id: string;
  readonly name: string;
  readonly itemIds: readonly LoadoutEntry[];
  readonly mode?: LoadoutMode | undefined;
}

export interface SkippedLoadoutItem {
  readonly itemId: string;
  readonly reason: 'quantity' | 'unavailable';
}

export interface PlannedSwitch {
  readonly record: EquipmentSwitch;
  /** Existing items without a usable quantity, including through their parents. */
  readonly skipped: readonly SkippedLoadoutItem[];
  /** Items Last Equipped could not return to their recorded container. */
  readonly unrestored: readonly string[];
  readonly missingIds: string[];
  /** Items edited after the switch that Last Equipped would otherwise override. */
  readonly conflicts: string[];
  readonly retrievals: { itemId: string; location: string }[];
}

const ON_PLAYER_ROOT = { parentId: null, worn: true, externalLocation: null } as const;

const key = (id: string) => id.toLowerCase();

function stateOf(item: LoadoutInventoryItem): InventorySwitchState {
  return {
    equipped: item.equipped,
    worn: item.worn,
    parentId: item.parentId === null ? null : key(item.parentId),
    externalLocation: item.externalLocation,
  };
}

function sameState(a: InventorySwitchState, b: InventorySwitchState): boolean {
  return a.equipped === b.equipped && sameLocation(a, b);
}

function sameLocation(a: InventorySwitchState, b: InventorySwitchState): boolean {
  return (
    a.worn === b.worn &&
    lower(a.parentId) === lower(b.parentId) &&
    a.externalLocation === b.externalLocation
  );
}

function instructions(entries: readonly LoadoutEntry[]) {
  const result = new Map<string, LoadoutInstruction>();
  for (const entry of entries) {
    const instruction = loadoutEntry(entry);
    result.set(key(instruction.itemId), instruction);
  }
  return result;
}

interface Placement {
  readonly onPlayer: boolean;
  readonly location: string | null;
  /** Positive quantities through the whole path, independent of stash status. */
  readonly available: boolean;
}

const UNAVAILABLE: Placement = { onPlayer: false, location: null, available: false };

/** An unnamed stash accepts any label, including an inherited one. */
function matchesStash(place: Placement, instruction: LoadoutInstruction) {
  return !place.onPlayer && (!instruction.location || place.location === instruction.location);
}

/** Working copy of the four switch fields, keyed by lowercase id. */
class Workspace {
  readonly byId = new Map<string, LoadoutInventoryItem>();
  readonly state = new Map<string, InventorySwitchState>();

  constructor(items: readonly LoadoutInventoryItem[]) {
    for (const item of items) {
      this.byId.set(key(item.id), item);
      this.state.set(key(item.id), stateOf(item));
    }
  }

  get(id: string): InventorySwitchState {
    const state = this.state.get(id);
    if (!state) throw new Error(`Unknown inventory item ${id}`);
    return state;
  }

  set(id: string, patch: Partial<InventorySwitchState>) {
    this.state.set(id, { ...this.get(id), ...patch });
  }

  rows(): (LoadoutInventoryItem & InventorySwitchState)[] {
    return [...this.byId.entries()].map(([id, item]) => ({ ...item, id, ...this.get(id) }));
  }

  /** Resolve each path once. Map order puts containers before their contents,
   * regardless of inventory or instruction order. Broken paths are unavailable. */
  placements(): Map<string, Placement> {
    const result = new Map<string, Placement>();
    const path: string[] = [];
    const pending = new Set<string>();
    for (const id of this.state.keys()) {
      let next: string | null = id;
      while (next && this.state.has(next) && !result.has(next) && !pending.has(next)) {
        path.push(next);
        pending.add(next);
        next = this.get(next).parentId;
      }
      while (path.length) {
        const itemId = path.pop() as string;
        pending.delete(itemId);
        const row = this.get(itemId);
        const place = row.parentId
          ? (result.get(row.parentId) ?? UNAVAILABLE)
          : {
              onPlayer: row.worn && !row.externalLocation,
              location: row.externalLocation,
              available: true,
            };
        result.set(
          itemId,
          (this.byId.get(itemId)?.quantity ?? 0) > 0 ? place : { ...place, available: false },
        );
      }
    }
    return result;
  }

  createsCycle(id: string): boolean {
    const seen = new Set<string>([id]);
    let current = this.get(id).parentId;
    while (current) {
      if (seen.has(current)) return true;
      seen.add(current);
      const state = this.state.get(current);
      if (!state) return false;
      current = state.parentId;
    }
    return false;
  }

  /** Apply instructions against each parent's final destination. Only detach
   * contents that need a different destination; the rest travel together. */
  apply(
    targets: ReadonlyMap<string, LoadoutInstruction>,
    mode: LoadoutMode,
    places = this.placements(),
    undo?: {
      sources: ReadonlyMap<string, Placement> | null;
      journal: ReadonlyMap<string, EquipmentSwitchChange>;
    },
  ) {
    const skipped: SkippedLoadoutItem[] = [];
    const retrievals: PlannedSwitch['retrievals'] = [];
    for (const [id, original] of places) {
      const row = this.get(id);
      const target = targets.get(id);
      let place = row.parentId ? (places.get(row.parentId) ?? UNAVAILABLE) : original;
      let equipped = false;
      if (target?.action === 'unchanged' || (!target && mode === 'partial')) {
        // Even an untouched child cannot remain equipped in a stashed pack.
        equipped = row.equipped && place.onPlayer;
      } else if (target) {
        if (!original.available) {
          skipped.push({
            itemId: id,
            reason: this.byId.get(id)?.quantity === 0 ? 'quantity' : 'unavailable',
          });
        } else if (target.action === 'stash') {
          if (!matchesStash(place, target)) {
            const location = target.location ?? original.location;
            this.set(id, { parentId: null, worn: false, externalLocation: location });
            place = { onPlayer: false, location, available: true };
          }
        } else {
          if (!place.onPlayer) {
            this.set(id, ON_PLAYER_ROOT);
            place = { onPlayer: true, location: null, available: true };
          }
          equipped = target.action === 'equip';
        }
      }
      // Warn once for each moved root, not for every item riding inside it.
      // Reversing a stash this switch assigned isn't a new retrieval.
      const source = undo ? undo.sources?.get(id) : original;
      if (source?.location && place.onPlayer) {
        const before = this.byId.get(id);
        const after = this.get(id);
        const previous = undo?.journal.get(id);
        if (
          before &&
          !sameLocation(before, after) &&
          !(
            previous &&
            sameLocation(before, previous.after) &&
            sameLocation(after, previous.before)
          )
        ) {
          retrievals.push({ itemId: id, location: source.location });
        }
      }
      if (place !== original) places.set(id, place);
      if (equipped !== row.equipped) this.set(id, { equipped });
    }
    return { skipped, retrievals };
  }

  changes(original: readonly LoadoutInventoryItem[]): EquipmentSwitchChange[] {
    const changes: EquipmentSwitchChange[] = [];
    for (const item of original) {
      const itemId = key(item.id);
      const after = this.get(itemId);
      if (!sameState(item, after)) changes.push({ itemId, before: stateOf(item), after });
    }
    return changes;
  }
}

function equippedIds(items: readonly LoadoutInventoryItem[]): string[] {
  return items.filter((item) => item.equipped).map((item) => key(item.id));
}

/** A repeated tap must not overwrite the last useful restoration point. */
export function isRedundantSwitch(plan: PlannedSwitch, current: EquipmentSwitch | null): boolean {
  return (
    current !== null &&
    plan.record.changes.length === 0 &&
    lower(plan.record.activeLoadoutId) === lower(current.activeLoadoutId)
  );
}

export function planLoadoutSwitch(
  items: readonly LoadoutInventoryItem[],
  loadout: LoadoutRef,
  current: EquipmentSwitch | null,
  now: string,
): PlannedSwitch {
  const work = new Workspace(items);
  const targets = instructions(loadout.itemIds);
  const { skipped, retrievals } = work.apply(targets, loadout.mode ?? 'complete');
  const changes = work.changes(items);
  return {
    record: {
      kind: 'loadout',
      activeLoadoutId: key(loadout.id),
      activeLoadoutName: loadout.name,
      previousActiveLoadoutId: current?.activeLoadoutId ?? null,
      previousActiveLoadoutName: current?.activeLoadoutName ?? null,
      switchedAt: now,
      previousEquippedIds: equippedIds(items),
      changes,
    },
    skipped,
    unrestored: [],
    missingIds: [...targets.keys()].filter((id) => !work.byId.has(id)),
    conflicts: [],
    retrievals,
  };
}

/** Apply safe placements first: returning a parent to its old root can unblock
 * another move. Anything still cyclic keeps its current location. */
function restoreLocations(
  work: Workspace,
  changes: ReadonlyMap<string, EquipmentSwitchChange>,
  protectedLocations: ReadonlySet<string>,
  skipped: SkippedLoadoutItem[],
) {
  const unrestored: string[] = [];
  const pending = new Map<string, InventorySwitchState>();
  for (const [id, { before, after }] of changes) {
    const item = work.byId.get(id);
    if (!item || protectedLocations.has(id) || sameLocation(before, after)) continue;
    if (item.quantity <= 0) {
      if (!before.equipped) skipped.push({ itemId: id, reason: 'quantity' });
      continue;
    }
    const parentId = lower(before.parentId);
    if (parentId !== null && !work.byId.get(parentId)?.isContainer) {
      unrestored.push(id);
      continue;
    }
    pending.set(id, { ...before, parentId, equipped: item.equipped });
  }
  while (pending.size) {
    const size = pending.size;
    for (const [id, destination] of pending) {
      const original = work.get(id);
      work.state.set(id, destination);
      if (work.createsCycle(id)) work.state.set(id, original);
      else pending.delete(id);
    }
    if (size === pending.size) break;
  }
  return unrestored.concat([...pending.keys()]);
}

/** Plan restoring Last Equipped: the previous equipped set and locations. */
export function planLastEquippedRestore(
  items: readonly LoadoutInventoryItem[],
  current: EquipmentSwitch,
  now: string,
  preserveChanges = false,
): PlannedSwitch {
  const work = new Workspace(items);
  const targets = instructions(current.previousEquippedIds);
  const journal = new Map(current.changes.map((change) => [key(change.itemId), change]));
  const missing = new Set<string>();
  for (const id of targets.keys()) if (!work.byId.has(id)) missing.add(id);
  const missingEquipment = missing.size > 0;
  for (const id of journal.keys()) if (!work.byId.has(id)) missing.add(id);

  // The equipped set also records manual changes to rows the switch didn't touch.
  const conflicts = new Set<string>();
  const protectedLocations = new Set<string>();
  for (const [id, row] of work.state) {
    const expected = journal.get(id)?.after;
    const edited = expected ? !sameState(row, expected) : row.equipped !== targets.has(id);
    if (edited) conflicts.add(id);
    if (!preserveChanges || !(edited || (missingEquipment && row.equipped))) continue;
    // Keep the whole path, not just the child's fields: stashing a parent
    // would implicitly unequip manually equipped contents.
    targets.set(id, { itemId: id, action: 'unchanged' });
    let parent: string | null = id;
    while (parent && !protectedLocations.has(parent)) {
      protectedLocations.add(parent);
      parent = work.state.get(parent)?.parentId ?? null;
    }
  }
  const skipped: SkippedLoadoutItem[] = [];
  const sources = items.some((item) => item.externalLocation) ? work.placements() : null;
  const unrestored = restoreLocations(work, journal, protectedLocations, skipped);
  const places = work.placements();
  for (const [id, target] of targets) {
    // An entire container may have been stashed manually, without changing
    // the recorded fields of a previously equipped child.
    const place = places.get(id);
    if (target.action !== 'equip' || !place?.available || place.onPlayer) continue;
    conflicts.add(id);
    if (preserveChanges) targets.set(id, { itemId: id, action: 'unchanged' });
  }
  const applied = work.apply(targets, 'complete', places, { sources, journal });
  const changes = work.changes(items);
  return {
    record: {
      kind: 'restore',
      activeLoadoutId: current.previousActiveLoadoutId,
      activeLoadoutName: current.previousActiveLoadoutName,
      previousActiveLoadoutId: current.activeLoadoutId,
      previousActiveLoadoutName: current.activeLoadoutName,
      switchedAt: now,
      previousEquippedIds: equippedIds(items),
      changes,
    },
    skipped: skipped.concat(applied.skipped),
    unrestored,
    missingIds: [...missing],
    conflicts: [...conflicts],
    retrievals: applied.retrievals,
  };
}

/** The four switch fields each changed item takes. */
export function equipmentSwitchUpdates(record: EquipmentSwitch): Map<string, InventorySwitchState> {
  return new Map(record.changes.map((change) => [key(change.itemId), change.after]));
}

/**
 * Why `record` cannot apply to `items` (the character's whole inventory), or
 * null. A switch planned against an inventory that has since changed (for
 * example on another device) is refused rather than half-applied.
 */
export function equipmentSwitchProblem(
  items: readonly LoadoutInventoryItem[],
  record: EquipmentSwitch,
): string | null {
  const work = new Workspace(items);
  const stale = 'the inventory changed on another device; equip it again';
  for (const change of record.changes) {
    const id = key(change.itemId);
    if (!work.byId.has(id)) return stale;
    if (!sameState(work.get(id), change.before)) return stale;
  }
  const before = new Set(equippedIds(items));
  const recorded = new Set(record.previousEquippedIds.map(key));
  if (before.size !== recorded.size || [...before].some((id) => !recorded.has(id))) return stale;
  for (const change of record.changes) {
    const id = key(change.itemId);
    work.set(id, { ...change.after, parentId: lower(change.after.parentId) });
  }
  for (const change of record.changes) {
    const parentId = lower(change.after.parentId);
    if (parentId === null) continue;
    const parent = work.byId.get(parentId);
    if (!parent) return 'an item was moved into a container that is not on this character';
    if (!parent.isContainer) return 'an item was moved into an item that is not a container';
    if (work.createsCycle(key(change.itemId))) return 'the switch would create an inventory cycle';
  }
  if (equippedOffPlayer(work.rows()).length > 0) return 'Equipped items must be on the player';
  return null;
}

function lower(id: string | null): string | null {
  return id === null ? null : key(id);
}

export interface LoadoutDelta<T> {
  readonly exact: boolean;
  /** Equipped items outside the loadout. */
  readonly extraEquipped: T[];
  /** Loadout items that are not equipped. */
  readonly missing: T[];
  /** Quantity, availability or location does not match. */
  readonly different: T[];
  readonly missingIds: string[];
}

/** Compare instructions with actual equipment and inherited locations. */
export function loadoutDelta<T extends LoadoutInventoryItem>(
  items: readonly T[],
  loadout: Pick<LoadoutRef, 'itemIds' | 'mode'>,
): LoadoutDelta<T> {
  const targets = instructions(loadout.itemIds);
  const places = new Workspace(items).placements();
  const extraEquipped: T[] = [];
  const missing: T[] = [];
  const different: T[] = [];
  for (const item of items) {
    const id = key(item.id);
    const target = targets.get(id);
    if (!target) {
      if (loadout.mode !== 'partial' && item.equipped) extraEquipped.push(item);
      continue;
    }
    if (target.action === 'unchanged') continue;
    const place = places.get(id);
    if (!place?.available) different.push(item);
    else if (target.action === 'equip' && !item.equipped) missing.push(item);
    else if (target.action !== 'equip' && item.equipped) extraEquipped.push(item);
    else if (target.action === 'stash' ? !matchesStash(place, target) : !place.onPlayer)
      different.push(item);
  }
  const missingIds = [...targets.keys()].filter((id) => !places.has(id));
  return {
    exact: extraEquipped.length + missing.length + different.length + missingIds.length === 0,
    extraEquipped,
    missing,
    different,
    missingIds,
  };
}

export interface SortableLoadout {
  readonly id: string;
  readonly name: string;
  readonly sortOrder: number;
}

export function sortLoadouts<T extends SortableLoadout>(loadouts: readonly T[]): T[] {
  return [...loadouts].sort(
    (a, b) =>
      a.sortOrder - b.sortOrder ||
      a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }) ||
      a.id.localeCompare(b.id),
  );
}

/** The sort order for a loadout appended to the end of the menu. */
export function nextLoadoutSortOrder(loadouts: readonly SortableLoadout[]): number {
  return loadouts.reduce((max, loadout) => Math.max(max, loadout.sortOrder), -1) + 1;
}

const MIN_SORT_GAP = 1e-6;

/**
 * Sort-order writes for moving `sorted[from]` to index `to`. Normally only the
 * moved loadout changes, to the midpoint of its new neighbours; when that gap
 * is exhausted every loadout is renumbered.
 */
export function loadoutMoveUpdates(
  sorted: readonly SortableLoadout[],
  from: number,
  to: number,
): { id: string; sortOrder: number }[] {
  const moved = sorted[from];
  if (!moved || from === to || to < 0 || to >= sorted.length) return [];
  const rest = sorted.filter((_, index) => index !== from);
  const before = rest[to - 1];
  const after = rest[to];
  let sortOrder: number;
  if (!before) sortOrder = (after?.sortOrder ?? 0) - 1;
  else if (!after) sortOrder = before.sortOrder + 1;
  else sortOrder = (before.sortOrder + after.sortOrder) / 2;
  const gapOk =
    (!before || sortOrder - before.sortOrder >= MIN_SORT_GAP) &&
    (!after || after.sortOrder - sortOrder >= MIN_SORT_GAP);
  if (gapOk) return [{ id: moved.id, sortOrder }];
  const reordered = [...rest.slice(0, to), moved, ...rest.slice(to)];
  return reordered
    .map((loadout, index) => ({ id: loadout.id, sortOrder: index }))
    .filter(
      (update) =>
        sorted.find((loadout) => loadout.id === update.id)?.sortOrder !== update.sortOrder,
    );
}
