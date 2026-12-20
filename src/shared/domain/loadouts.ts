/**
 * Equipment loadouts describe what to equip, carry and stash. A switch
 * doubles as Last Equipped; restoring it writes another reversible switch.
 *
 * Pure and shared: the PWA applies a planned switch locally and queues it,
 * and the server validates and applies the same record (REST and sync).
 *
 * A quantity instruction moves part of a stack. The stack is the source row
 * (the instruction's item, which ends up holding the units on the player) and
 * its remainders: rows split off it (`splitFromId`) with the same stack key
 * and no instruction of their own (containers never split). Every record
 * conserves the units of each split lineage and keeps rows within the
 * quantity maximum.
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
  /** The source row a loadout switch split this remainder off. */
  readonly splitFromId?: string | null | undefined;
  /** `inventoryStackKey(item)`; absent or null: the row cannot split. */
  readonly stackKey?: string | null | undefined;
}

export interface LoadoutRef {
  readonly id: string;
  readonly name: string;
  readonly itemIds: readonly LoadoutEntry[];
  readonly mode?: LoadoutMode | undefined;
  /** Partial loadouts whose instructions apply unless this one overrides them. */
  readonly includedLoadoutIds?: readonly string[] | undefined;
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
  /** Quantity instructions wanting more units than their stack holds. */
  readonly shortfalls: { itemId: string; wanted: number; available: number }[];
  /** Quantity instructions on rows that cannot split: the whole row was handled. */
  readonly unsplittable: string[];
}

const ON_PLAYER_ROOT = { parentId: null, worn: true, externalLocation: null } as const;

const key = (id: string) => id.toLowerCase();

function lower(id: string | null | undefined): string | null {
  return id == null ? null : key(id);
}

/** Working state of one row: the switch fields with its current quantity. */
type RowState = InventorySwitchState & { quantity: number };

function stateOf(item: LoadoutInventoryItem): RowState {
  return {
    equipped: item.equipped,
    worn: item.worn,
    parentId: lower(item.parentId),
    externalLocation: item.externalLocation,
    quantity: item.quantity,
  };
}

/** A recorded state carries quantity only when the switch changes it. */
function recorded(state: RowState, withQuantity: boolean): InventorySwitchState {
  if (withQuantity) return state;
  const { quantity: _, ...rest } = state;
  return rest;
}

/** Quantity is compared only when both sides record it (legacy records don't). */
function sameState(a: InventorySwitchState, b: InventorySwitchState): boolean {
  return (
    a.equipped === b.equipped &&
    sameLocation(a, b) &&
    (a.quantity === undefined || b.quantity === undefined || a.quantity === b.quantity)
  );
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

function unchanged(itemId: string): LoadoutInstruction {
  return { itemId, action: 'unchanged' };
}

export interface ResolvedLoadout {
  /** The parent loadout with its effective instructions. */
  readonly loadout: LoadoutRef;
  /** Lowercase item id → id of the loadout providing the effective entry. */
  readonly sources: ReadonlyMap<string, string>;
  /** Included ids that are deleted, unknown or the loadout itself. */
  readonly missingIncludeIds: string[];
  /** Items whose included loadouts disagree; the first include wins. */
  readonly conflicts: { itemId: string; loadoutIds: string[] }[];
}

function sameInstruction(a: LoadoutInstruction, b: LoadoutInstruction) {
  return a.action === b.action && a.location === b.location && a.quantity === b.quantity;
}

/**
 * Effective instructions: the loadout's own entries, then each included
 * loadout's explicit entries in include order. Own entries override silently;
 * among includes the first wins. Includes resolve one level only.
 */
export function resolveLoadout(loadout: LoadoutRef, all: readonly LoadoutRef[]): ResolvedLoadout {
  const sources = new Map<string, string>();
  for (const entry of loadout.itemIds) sources.set(key(loadoutEntry(entry).itemId), loadout.id);
  const includes = loadout.includedLoadoutIds ?? [];
  if (includes.length === 0) return { loadout, sources, missingIncludeIds: [], conflicts: [] };
  const byId = new Map(all.map((candidate) => [key(candidate.id), candidate]));
  const itemIds = [...loadout.itemIds];
  const inherited = new Map<
    string,
    { instruction: LoadoutInstruction; loadoutIds: string[]; disagree: boolean }
  >();
  const missingIncludeIds: string[] = [];
  for (const includeId of includes) {
    const included = key(includeId) === key(loadout.id) ? undefined : byId.get(key(includeId));
    if (!included) {
      missingIncludeIds.push(includeId);
      continue;
    }
    for (const entry of included.itemIds) {
      const instruction = loadoutEntry(entry);
      const id = key(instruction.itemId);
      const seen = inherited.get(id);
      if (seen) {
        seen.loadoutIds.push(included.id);
        seen.disagree ||= !sameInstruction(seen.instruction, instruction);
      } else if (!sources.has(id)) {
        inherited.set(id, { instruction, loadoutIds: [included.id], disagree: false });
        sources.set(id, included.id);
        itemIds.push(entry);
      }
    }
  }
  return {
    loadout: { ...loadout, itemIds },
    sources,
    missingIncludeIds,
    conflicts: [...inherited]
      .filter(([, entry]) => entry.disagree)
      .map(([itemId, entry]) => ({ itemId, loadoutIds: entry.loadoutIds })),
  };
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

/** Working copy of the switch fields and quantities, keyed by lowercase id. */
class Workspace {
  readonly byId = new Map<string, LoadoutInventoryItem>();
  readonly state = new Map<string, RowState>();
  /** Rows this plan creates or removes, with their stack source. */
  readonly created = new Map<string, string>();
  readonly removed = new Map<string, string>();
  /** Rows of a stack this plan moves units of: their records carry quantity. */
  readonly stackRows = new Set<string>();

  constructor(items: readonly LoadoutInventoryItem[]) {
    for (const item of items) {
      this.byId.set(key(item.id), item);
      this.state.set(key(item.id), stateOf(item));
    }
  }

  get(id: string): RowState {
    const state = this.state.get(id);
    if (!state) throw new Error(`Unknown inventory item ${id}`);
    return state;
  }

  set(id: string, patch: Partial<RowState>) {
    this.state.set(id, { ...this.get(id), ...patch });
  }

  isContainer(id: string): boolean {
    return this.state.has(id) && this.byId.get(id)?.isContainer === true;
  }

  /** A row can split or absorb units: a stack key, and never a container. */
  splittable(id: string): boolean {
    const item = this.byId.get(id);
    return this.state.has(id) && item?.stackKey != null && !item.isContainer;
  }

  isMember(id: string, sourceId: string): boolean {
    if (id === sourceId || !this.splittable(sourceId)) return false;
    const stackKey = this.byId.get(sourceId)?.stackKey;
    const seen = new Set<string>([sourceId]);
    let current = id;
    while (!seen.has(current) && this.splittable(current)) {
      seen.add(current);
      const item = this.byId.get(current);
      if (item?.stackKey !== stackKey) return false;
      const parent = lower(item?.splitFromId);
      if (parent === sourceId) return true;
      if (!parent) return false;
      current = parent;
    }
    return false;
  }

  /** Compatible descendants, stopping at independently instructed rows. */
  members(sourceId: string, boundaries: ReadonlyMap<string, LoadoutInstruction>): string[] {
    if (!this.splittable(sourceId)) return [];
    const result: string[] = [];
    for (const id of this.byId.keys()) {
      if (id === sourceId || boundaries.has(id) || !this.isMember(id, sourceId)) continue;
      let parent = lower(this.byId.get(id)?.splitFromId);
      while (parent && parent !== sourceId && !boundaries.has(parent)) {
        parent = lower(this.byId.get(parent)?.splitFromId);
      }
      if (parent === sourceId) result.push(id);
    }
    return result.sort();
  }

  /** Add a remainder copied from the source row as it was before the switch. */
  create(id: string, sourceId: string, state: RowState) {
    const source = this.byId.get(sourceId);
    if (!source) throw new Error(`Unknown inventory item ${sourceId}`);
    this.byId.set(id, { ...source, id, splitFromId: sourceId });
    this.state.set(id, state);
    this.created.set(id, sourceId);
  }

  /** Merge a row away: its units have moved to other rows of the stack. */
  remove(id: string, sourceId: string) {
    this.state.delete(id);
    if (this.created.delete(id)) this.byId.delete(id);
    else this.removed.set(id, sourceId);
  }

  rows(): (LoadoutInventoryItem & InventorySwitchState)[] {
    return [...this.state.entries()].map(([id, state]) => ({
      ...(this.byId.get(id) as LoadoutInventoryItem),
      id,
      ...state,
    }));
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
        result.set(itemId, row.quantity > 0 ? place : { ...place, available: false });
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
          skipped.push({ itemId: id, reason: row.quantity === 0 ? 'quantity' : 'unavailable' });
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
            previous?.before &&
            previous.after &&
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
    // Keep an emptied intermediate remainder while any later split still
    // refers to it. Deleting it would sever that lineage in Postgres.
    if (this.removed.size) {
      for (const id of this.state.keys()) {
        const sourceId = lower(this.byId.get(id)?.splitFromId);
        if (!sourceId || !this.removed.delete(sourceId)) continue;
        const source = this.byId.get(sourceId);
        if (source) this.state.set(sourceId, { ...stateOf(source), quantity: 0, equipped: false });
      }
    }
    const changes: EquipmentSwitchChange[] = [];
    for (const item of original) {
      const itemId = key(item.id);
      const before = stateOf(item);
      const sourceId = this.removed.get(itemId);
      if (sourceId !== undefined) {
        changes.push({ itemId, before, after: null, sourceId });
        continue;
      }
      const after = this.get(itemId);
      if (sameState(before, after) && !this.stackRows.has(itemId)) continue;
      const quantity = before.quantity !== after.quantity || this.stackRows.has(itemId);
      changes.push({
        itemId,
        before: recorded(before, quantity),
        after: recorded(after, quantity),
      });
    }
    for (const [itemId, sourceId] of this.created) {
      changes.push({ itemId, before: null, after: this.get(itemId), sourceId });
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

/** Equip and Carry bring a row onto the player; on a stack, `quantity` units of it. */
type StackInstruction = LoadoutInstruction & { action: 'equip' | 'carry' };

function bringsOnPlayer(instruction: LoadoutInstruction): instruction is StackInstruction {
  return instruction.action === 'equip' || instruction.action === 'carry';
}

interface StackPlan {
  readonly skipped: SkippedLoadoutItem[];
  readonly retrievals: PlannedSwitch['retrievals'];
  readonly shortfalls: PlannedSwitch['shortfalls'];
}

/** The largest quantity an inventory row holds (the inventory schema's maximum). */
const QUANTITY_MAX = 1_000_000;

/**
 * Put `min(quantity, total)` units of a stack on the player in its source row;
 * without a quantity, the whole stack (up to the largest quantity a row holds).
 * Units on the player before anything moves go first, then units taken from
 * off-player rows in order: the source's own place, then remainders by id.
 * Off-player leftovers stay at their place, detached from a container that
 * moves elsewhere; units never move between two off-player places.
 * Surplus on the player goes to the instruction's location.
 */
function planStack(
  work: Workspace,
  sourceId: string,
  target: StackInstruction,
  targets: ReadonlyMap<string, LoadoutInstruction>,
  original: ReadonlyMap<string, Placement>,
  places: ReadonlyMap<string, Placement>,
  newId: () => string,
  out: StackPlan,
) {
  const source = work.get(sourceId);
  // An exhausted source can still hold units from its remainders.
  if (source.parentId !== null && !original.get(source.parentId)?.available) {
    out.skipped.push({ itemId: sourceId, reason: 'unavailable' });
    return;
  }
  const members = work.members(sourceId, targets);
  const quantity = new Map<string, number>();
  for (const id of [sourceId, ...members]) {
    const units = work.get(id).quantity;
    if (units > 0 && (id === sourceId || original.get(id)?.available)) quantity.set(id, units);
  }
  const total = [...quantity.values()].reduce((sum, units) => sum + units, 0);
  if (total === 0) {
    out.skipped.push({ itemId: sourceId, reason: 'quantity' });
    return;
  }
  for (const id of members) {
    if (work.get(id).quantity === 0) work.remove(id, sourceId);
  }
  if (target.quantity !== undefined && target.quantity > total) {
    out.shortfalls.push({ itemId: sourceId, wanted: target.quantity, available: total });
  }
  const wanted = Math.min(target.quantity ?? total, total, QUANTITY_MAX);
  const createdBefore = work.created.size;
  const retrieved = new Set<string>();
  const take = (id: string) => {
    const from = original.get(id);
    if (from && !from.onPlayer && from.location && !retrieved.has(from.location)) {
      retrieved.add(from.location);
      out.retrievals.push({ itemId: sourceId, location: from.location });
    }
  };
  // Leftovers stay at their original effective place when their container moves.
  const stayBehind = (id: string): Partial<RowState> => {
    const before = original.get(id);
    const after = places.get(id);
    return before &&
      after &&
      (before.onPlayer !== after.onPlayer || before.location !== after.location)
      ? { parentId: null, worn: false, externalLocation: before.location }
      : {};
  };
  let need = wanted;
  for (const [id, units] of quantity) {
    if (!original.get(id)?.onPlayer) continue;
    need -= units;
    if (id !== sourceId) work.remove(id, sourceId);
  }
  let surplus = Math.max(0, -need);
  for (const [id, units] of quantity) {
    if (original.get(id)?.onPlayer) continue;
    const taken = Math.min(Math.max(need, 0), units);
    need -= taken;
    if (taken > 0) take(id);
    const left = units - taken;
    if (id === sourceId) {
      if (left > 0) {
        work.create(key(newId()), sourceId, {
          ...source,
          ...stayBehind(id),
          equipped: false,
          quantity: left,
        });
      }
    } else if (left === 0) work.remove(id, sourceId);
    else work.set(id, { ...stayBehind(id), quantity: left });
  }
  work.set(sourceId, {
    ...(places.get(sourceId)?.onPlayer ? {} : ON_PLAYER_ROOT),
    equipped: target.action === 'equip',
    quantity: wanted,
  });
  const location = target.location ?? null;
  for (const id of members) {
    const row = work.state.get(id);
    if (surplus === 0 || !row || row.parentId !== null || row.worn) continue;
    if (row.externalLocation !== location) continue;
    const added = Math.min(surplus, QUANTITY_MAX - row.quantity);
    work.set(id, { quantity: row.quantity + added });
    surplus -= added;
  }
  while (surplus > 0) {
    const units = Math.min(surplus, QUANTITY_MAX);
    work.create(key(newId()), sourceId, {
      equipped: false,
      worn: false,
      parentId: null,
      externalLocation: location,
      quantity: units,
    });
    surplus -= units;
  }
  if (
    work.created.size !== createdBefore ||
    [...quantity].some(([id, units]) => work.state.get(id)?.quantity !== units)
  ) {
    work.stackRows.add(sourceId);
    for (const id of quantity.keys()) work.stackRows.add(id);
  }
}

/**
 * Plan switching to `loadout`, already resolved with `resolveLoadout`.
 * `newId` supplies the ids of remainder rows a quantity instruction creates.
 */
export function planLoadoutSwitch(
  items: readonly LoadoutInventoryItem[],
  loadout: LoadoutRef,
  current: EquipmentSwitch | null,
  now: string,
  newId: () => string,
): PlannedSwitch {
  const work = new Workspace(items);
  const targets = instructions(loadout.itemIds);
  const stacks = new Map<string, StackInstruction>();
  const unsplittable: string[] = [];
  for (const [id, target] of targets) {
    if (!bringsOnPlayer(target) || !work.state.has(id)) continue;
    if (!work.splittable(id)) {
      if (target.quantity !== undefined) unsplittable.push(id);
    } else if (
      target.quantity !== undefined ||
      // Without a quantity, every remainder joins the source: the whole stack.
      work.members(id, targets).length > 0
    ) {
      stacks.set(id, target);
    }
  }
  const original = work.placements();
  const places = new Map(original);
  // Stacks move after everything else has its final place.
  const moves = stacks.size
    ? new Map([...targets].map(([id, target]) => [id, stacks.has(id) ? unchanged(id) : target]))
    : targets;
  const { skipped, retrievals } = work.apply(moves, loadout.mode ?? 'complete', places);
  const stackPlan: StackPlan = { skipped, retrievals, shortfalls: [] };
  for (const [id, target] of stacks) {
    planStack(work, id, target, targets, original, places, newId, stackPlan);
  }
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
    shortfalls: stackPlan.shortfalls,
    unsplittable,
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
  const pending = new Map<string, RowState>();
  for (const [id, { before, after }] of changes) {
    if (!before || !after || !work.state.has(id)) continue;
    if (protectedLocations.has(id) || sameLocation(before, after)) continue;
    const row = work.get(id);
    if (row.quantity <= 0) {
      if (!before.equipped) skipped.push({ itemId: id, reason: 'quantity' });
      continue;
    }
    const parentId = lower(before.parentId);
    if (parentId !== null && !work.isContainer(parentId)) {
      unrestored.push(id);
      continue;
    }
    pending.set(id, {
      ...row,
      worn: before.worn,
      parentId,
      externalLocation: before.externalLocation,
    });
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

/**
 * Split lineages: rows of one stack linked by `splitFromId`, or by a change's
 * `sourceId`. A switch only moves units within one lineage; returns its root.
 */
function stackRoots(work: Workspace, changes: readonly EquipmentSwitchChange[]) {
  const parent = new Map<string, string>();
  const find = (id: string) => {
    let root = id;
    for (let next = parent.get(root); next !== undefined; next = parent.get(root)) root = next;
    return root;
  };
  const union = (a: string, b: string) => {
    const rootA = find(a);
    const rootB = find(b);
    if (rootA !== rootB) parent.set(rootA, rootB);
  };
  for (const [id, item] of work.byId) {
    const splitFrom = lower(item.splitFromId);
    if (splitFrom && work.isMember(id, splitFrom)) union(id, splitFrom);
  }
  for (const change of changes) {
    const id = key(change.itemId);
    const sourceId = lower(change.sourceId);
    if (!sourceId || !work.splittable(sourceId)) continue;
    if (
      (!change.before && !work.byId.has(id)) ||
      (!change.after && (!work.byId.has(id) || work.isMember(id, sourceId)))
    )
      union(id, sourceId);
  }
  return find;
}

/**
 * Return one lineage's units to the rows and quantities before the switch:
 * remainders it created merge back, rows it merged are recreated with new ids.
 * Units gained or used since then are settled on its sources first.
 */
function restoreStack(
  work: Workspace,
  journal: readonly EquipmentSwitchChange[],
  targets: Map<string, LoadoutInstruction>,
  newId: () => string,
  unrestored: string[],
  references: Map<string, string>,
) {
  const sources = new Set(journal.flatMap((change) => lower(change.sourceId) ?? []));
  const existing = journal
    .filter((change) => change.after && work.state.has(key(change.itemId)))
    .sort((a, b) => Number(sources.has(key(b.itemId))) - Number(sources.has(key(a.itemId))));
  const holders = new Map<string, number>();
  for (const change of existing) holders.set(key(change.itemId), change.before?.quantity ?? 0);
  const recreate: { change: EquipmentSwitchChange; quantity: number }[] = [];
  for (const change of journal) {
    if (change.after || !change.before) continue;
    const parentId = lower(change.before.parentId);
    // Without its old container the units stay with the rest of the stack.
    if (parentId === null || work.isContainer(parentId)) {
      recreate.push({ change, quantity: change.before.quantity ?? 0 });
    } else {
      const sourceId = key(change.sourceId as string);
      if (!unrestored.includes(sourceId)) unrestored.push(sourceId);
    }
  }
  let diff = 0;
  for (const [id, quantity] of holders) diff += work.get(id).quantity - quantity;
  for (const entry of recreate) diff -= entry.quantity;
  // Each holder held at most the maximum, so gained units always fit.
  for (const [id, quantity] of holders) {
    if (diff <= 0) break;
    const added = Math.min(diff, QUANTITY_MAX - quantity);
    holders.set(id, quantity + added);
    diff -= added;
  }
  for (const [id, quantity] of holders) {
    if (diff >= 0) break;
    const reduced = Math.min(quantity, -diff);
    holders.set(id, quantity - reduced);
    diff += reduced;
  }
  for (const entry of recreate) {
    if (diff >= 0) break;
    const reduced = Math.min(entry.quantity, -diff);
    entry.quantity -= reduced;
    diff += reduced;
  }
  for (const [id, quantity] of holders) {
    work.stackRows.add(id);
    const splitFrom = lower(work.byId.get(id)?.splitFromId);
    if (quantity === 0 && splitFrom && work.isMember(id, splitFrom)) work.remove(id, splitFrom);
    else if (quantity !== work.get(id).quantity) work.set(id, { quantity });
  }
  for (const { change, quantity } of recreate) {
    if (quantity === 0) continue;
    const before = change.before as InventorySwitchState;
    const id = key(newId());
    references.set(id, key(change.itemId));
    work.create(id, key(change.sourceId as string), {
      ...before,
      parentId: lower(before.parentId),
      quantity,
    });
    if (targets.delete(key(change.itemId))) targets.set(id, { itemId: id, action: 'equip' });
  }
}

/**
 * Plan restoring Last Equipped: the previous equipped set, locations and
 * stack quantities. `preserveChanges` keeps rows and stacks edited since the
 * switch untouched; `newId` supplies ids for rows the switch merged away.
 */
export function planLastEquippedRestore(
  items: readonly LoadoutInventoryItem[],
  current: EquipmentSwitch,
  now: string,
  preserveChanges: boolean,
  newId: () => string,
): PlannedSwitch {
  const work = new Workspace(items);
  const targets = instructions(current.previousEquippedIds);
  const journal = new Map(current.changes.map((change) => [key(change.itemId), change]));
  const merged = new Set(
    current.changes.filter((change) => change.after === null).map((c) => key(c.itemId)),
  );
  const missing = new Set<string>();
  for (const id of targets.keys()) if (!work.byId.has(id) && !merged.has(id)) missing.add(id);
  const missingEquipment = missing.size > 0;
  for (const [id, change] of journal) if (change.after && !work.byId.has(id)) missing.add(id);

  // Keep the whole path, not just the child's fields: stashing a parent
  // would implicitly unequip manually equipped contents.
  const protectedLocations = new Set<string>();
  const protect = (id: string) => {
    targets.set(id, unchanged(id));
    let parent: string | null = id;
    while (parent && !protectedLocations.has(parent)) {
      protectedLocations.add(parent);
      parent = work.state.get(parent)?.parentId ?? null;
    }
  };
  // The equipped set also records manual changes to rows the switch didn't touch.
  const conflicts = new Set<string>();
  for (const [id, row] of work.state) {
    const expected = journal.get(id)?.after;
    const edited = expected ? !sameState(row, expected) : row.equipped !== targets.has(id);
    if (edited) conflicts.add(id);
    if (preserveChanges && (edited || (missingEquipment && row.equipped))) protect(id);
  }
  const sources = items.some((item) => item.externalLocation) ? work.placements() : null;
  const unrestored: string[] = [];
  const references = new Map<string, string>();
  const rootOf = stackRoots(work, current.changes);
  const stacks = new Map<string, EquipmentSwitchChange[]>();
  for (const change of current.changes) {
    if (!change.sourceId && change.before?.quantity === undefined) continue;
    const root = rootOf(key(change.itemId));
    const entries = stacks.get(root);
    if (entries) entries.push(change);
    else stacks.set(root, [change]);
  }
  for (const entries of stacks.values()) {
    // Rows that can no longer split or merge as recorded.
    let invalid = false;
    // A stack changed since the switch: units used, rows edited or deleted.
    let changed = false;
    for (const change of entries) {
      const id = key(change.itemId);
      const sourceId = lower(change.sourceId);
      if (!change.after) {
        if (!sourceId || !work.splittable(sourceId)) invalid = true;
        continue;
      }
      const row = work.state.get(id);
      if (!row || !sameState(row, change.after)) changed = true;
      else if (change.before ? !work.splittable(id) : !sourceId || !work.isMember(id, sourceId))
        invalid = true;
    }
    changed ||= invalid;
    const rows = entries.map((change) => key(change.itemId)).filter((id) => work.state.has(id));
    if (changed) for (const id of rows) conflicts.add(id);
    if (preserveChanges && (changed || rows.some((id) => protectedLocations.has(id)))) {
      for (const id of rows) protect(id);
      continue;
    }
    if (!invalid) restoreStack(work, entries, targets, newId, unrestored, references);
  }
  const skipped: SkippedLoadoutItem[] = [];
  unrestored.push(...restoreLocations(work, journal, protectedLocations, skipped));
  const places = work.placements();
  for (const [id, target] of targets) {
    // An entire container may have been stashed manually, without changing
    // the recorded fields of a previously equipped child.
    const place = places.get(id);
    if (target.action !== 'equip' || !place?.available || place.onPlayer) continue;
    conflicts.add(references.get(id) ?? id);
    if (preserveChanges) targets.set(id, unchanged(id));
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
    skipped: skipped.concat(applied.skipped).map((entry) => ({
      ...entry,
      itemId: references.get(entry.itemId) ?? entry.itemId,
    })),
    unrestored: unrestored.map((id) => references.get(id) ?? id),
    missingIds: [...missing],
    conflicts: [...conflicts],
    retrievals: applied.retrievals.map((entry) => ({
      ...entry,
      itemId: references.get(entry.itemId) ?? entry.itemId,
    })),
    shortfalls: [],
    unsplittable: [],
  };
}

function withState<T extends LoadoutInventoryItem>(row: T, state: InventorySwitchState): T {
  const { quantity, ...location } = state;
  return quantity === undefined ? { ...row, ...location } : { ...row, ...location, quantity };
}

/**
 * `rows` after `record`: changed rows take their after state, created
 * remainders copy their source row as it was before the switch, and rows
 * merged into their stack's source are dropped.
 */
export function applySwitchRows<T extends LoadoutInventoryItem>(
  rows: readonly T[],
  record: EquipmentSwitch,
): T[] {
  const changes = new Map(record.changes.map((change) => [key(change.itemId), change]));
  const result: T[] = [];
  const byId = new Map<string, T>();
  for (const row of rows) {
    byId.set(key(row.id), row);
    const change = changes.get(key(row.id));
    if (!change?.before) result.push(row);
    else if (change.after) result.push(withState(row, change.after));
  }
  for (const change of record.changes) {
    if (change.before || !change.after || !change.sourceId) continue;
    const source = byId.get(key(change.sourceId));
    if (!source) continue;
    result.push({
      ...withState(source, change.after),
      id: key(change.itemId),
      splitFromId: key(change.sourceId),
    });
  }
  return result;
}

const STALE = 'the inventory changed on another device; equip it again';

/**
 * Why `record` cannot apply to `items` (the character's whole inventory), or
 * null. A switch planned against an inventory that has since changed (for
 * example on another device) is refused rather than half-applied, and no
 * record may add or remove units of a stack.
 */
export function equipmentSwitchProblem(
  items: readonly LoadoutInventoryItem[],
  record: EquipmentSwitch,
): string | null {
  const work = new Workspace(items);
  const created = new Set<string>();
  // Units each split lineage gains; every lineage must net zero.
  const rootOf = stackRoots(work, record.changes);
  const balance = new Map<string, number>();
  const gain = (id: string, units: number) => {
    const root = rootOf(id);
    balance.set(root, (balance.get(root) ?? 0) + units);
  };
  for (const change of record.changes) {
    const id = key(change.itemId);
    const sourceId = lower(change.sourceId);
    const { before, after } = change;
    if (before && after && sourceId) return 'only a created or removed row can have a stack source';
    if (!before) {
      if (work.byId.has(id) || created.has(id)) return 'a split stack needs a new item id';
      created.add(id);
      if (!sourceId || !work.byId.has(sourceId)) return STALE;
      if (!work.splittable(sourceId)) return 'that item cannot be split';
      gain(id, after?.quantity ?? 0);
      continue;
    }
    if (!work.state.has(id) || !sameState(work.get(id), before)) return STALE;
    if (!after) {
      if (!sourceId || !work.byId.has(sourceId)) return STALE;
      if (!work.isMember(id, sourceId)) return 'only part of the same stack can merge into it';
      gain(id, -work.get(id).quantity);
    } else if ((before.quantity === undefined) !== (after.quantity === undefined)) {
      return 'a quantity change needs its before and after quantity';
    } else if (after.quantity !== undefined) {
      gain(id, after.quantity - work.get(id).quantity);
    }
  }
  if ([...balance.values()].some((units) => units !== 0)) {
    return 'a switch cannot add or remove units of a stack';
  }
  const before = new Set(equippedIds(items));
  const recorded = new Set(record.previousEquippedIds.map(key));
  if (before.size !== recorded.size || [...before].some((id) => !recorded.has(id))) return STALE;
  const result = new Workspace(applySwitchRows(items, record));
  for (const change of record.changes) {
    const parentId = lower(change.after?.parentId);
    if (parentId === null) continue;
    const parent = result.byId.get(parentId);
    if (!parent) return 'an item was moved into a container that is not on this character';
    if (!parent.isContainer) return 'an item was moved into an item that is not a container';
    if (result.createsCycle(key(change.itemId)))
      return 'the switch would create an inventory cycle';
  }
  if (equippedOffPlayer(result.rows()).length > 0) return 'Equipped items must be on the player';
  return null;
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

/**
 * Whether the source holds the instruction's units (all of them without a
 * quantity) on the player and no other unit of its stack is there.
 */
function holdsQuantity(
  work: Workspace,
  places: ReadonlyMap<string, Placement>,
  targets: ReadonlyMap<string, LoadoutInstruction>,
  sourceId: string,
  quantity = Number.POSITIVE_INFINITY,
) {
  let total = work.get(sourceId).quantity;
  for (const id of work.members(sourceId, targets)) {
    if (!places.get(id)?.available) continue;
    if (places.get(id)?.onPlayer) return false;
    total += work.get(id).quantity;
  }
  return work.get(sourceId).quantity === Math.min(quantity, total, QUANTITY_MAX);
}

/** Compare instructions (resolved with `resolveLoadout`) with actual equipment
 * and inherited locations. */
export function loadoutDelta<T extends LoadoutInventoryItem>(
  items: readonly T[],
  loadout: Pick<LoadoutRef, 'itemIds' | 'mode'>,
): LoadoutDelta<T> {
  const targets = instructions(loadout.itemIds);
  const work = new Workspace(items);
  const places = work.placements();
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
    else if (
      bringsOnPlayer(target) &&
      work.splittable(id) &&
      !holdsQuantity(work, places, targets, id, target.quantity)
    )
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
