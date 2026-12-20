import { type PlannedSwitch, applySwitchRows } from '../../../../../shared/domain/loadouts.ts';
import type { InventoryItemOut } from '../../../../../shared/schemas/inventory.ts';
import {
  type LoadoutAction,
  type LoadoutEntry,
  loadoutEntry,
} from '../../../../../shared/schemas/loadout.ts';
import { buildTree } from '../inventoryTree.ts';

export type Instruction = LoadoutAction | 'default';
export type Entry = Exclude<LoadoutEntry, string>;

const LOADOUT_QUANTITY_MAX = 1_000_000;

/** Keep an empty draft distinct from zero; Number alone accepts exponents and hex. */
export function quantityError(raw: string) {
  const text = raw.trim();
  if (!text) return null;
  const value = Number(text);
  return /^\d+$/.test(text) && value >= 1 && value <= LOADOUT_QUANTITY_MAX
    ? null
    : `Enter a whole number from 1 to ${LOADOUT_QUANTITY_MAX.toLocaleString('en-US')}, or leave it blank for all.`;
}

export function indexedEntries(rawEntries: readonly LoadoutEntry[]) {
  const entries = new Map<string, Entry>();
  for (const raw of rawEntries) {
    const entry = loadoutEntry(raw);
    entries.set(entry.itemId.toLowerCase(), entry);
  }
  return entries;
}

export const instructionLabels: Record<Instruction, string> = {
  default: 'Default',
  equip: 'Equip',
  carry: 'Carry',
  stash: 'Stash',
  unchanged: 'Unchanged',
};

export function describeInstruction(entry?: Entry) {
  const label = instructionLabels[entry?.action ?? 'default'];
  if (entry?.quantity !== undefined) {
    const amount = `${label} ${entry.quantity}`;
    return entry.location ? `${amount}, rest at ${entry.location}` : amount;
  }
  return entry?.location ? `${label} at ${entry.location}` : label;
}

export function sameEntry(a: Entry | undefined, b: Entry | undefined) {
  return (
    a?.action === b?.action &&
    a?.location === b?.location &&
    a?.quantity === b?.quantity &&
    a?.name === b?.name
  );
}

/** Instruction an included loadout provides. The loadout's own entry overrides it. */
export interface InheritedInstruction {
  entry: Entry;
  /** Name of the included loadout. */
  from: string;
}

export interface EditorRow {
  item: InventoryItemOut;
  depth: number;
  stashed: boolean;
  location: string;
  effect: string;
  different: boolean;
  /** The loadout's own instruction. */
  entry: Entry | undefined;
  inherited: InheritedInstruction | undefined;
  /** Units of the whole stack: this row plus the remainder rows split off it. */
  total: number;
  /** Where the stack's units are, when remainder rows split it. */
  split: string | null;
  /** A quantity instruction can split this row. */
  splittable: boolean;
}

const key = (id: string) => id.toLowerCase();
const ON_YOU = 'on you';

/** Inventory row carrying its stack identity (`withStackKeys`); null cannot split. */
export type StackedInventoryItem = InventoryItemOut & { readonly stackKey?: string | null };

/** Current inventory shared by all quantity summaries in the switcher. */
export interface StackSummaryIndex {
  readonly byId: ReadonlyMap<string, StackedInventoryItem>;
  total(id: string, sources?: ReadonlyMap<string, string>): number;
}

/** Placement and remainder membership over one version of the inventory. */
export function stackTree(
  rows: readonly StackedInventoryItem[],
  independent?: (id: string) => boolean,
) {
  const byId = new Map(rows.map((row) => [key(row.id), row]));
  const parents = new Set<string>();
  for (const row of rows)
    if (row.parentId && byId.has(key(row.parentId))) parents.add(key(row.parentId));
  const members = new Map<string, InventoryItemOut[]>();
  const memberIds = new Set<string>();
  for (const row of rows) {
    if (!row.splitFromId || parents.has(key(row.id)) || independent?.(key(row.id))) continue;
    const source = byId.get(key(row.splitFromId));
    if (
      !source ||
      source === row ||
      parents.has(key(source.id)) ||
      row.stackKey == null ||
      row.stackKey !== source.stackKey
    )
      continue;
    memberIds.add(key(row.id));
    const list = members.get(key(source.id));
    if (list) list.push(row);
    else members.set(key(source.id), [row]);
  }
  function place(row: InventoryItemOut) {
    let root = row;
    for (let hops = 0; root.parentId && hops < rows.length; hops++) {
      const parent = byId.get(key(root.parentId));
      if (!parent) break;
      root = parent;
    }
    if (root.worn && !root.externalLocation) return ON_YOU;
    return root.externalLocation ? `at ${root.externalLocation}` : 'stashed';
  }
  /** "2 on you · 10 at Inn"; units on the player first. */
  function parts(stack: readonly InventoryItemOut[]) {
    const units = new Map<string, number>([[ON_YOU, 0]]);
    for (const row of stack) {
      const where = place(row);
      units.set(where, (units.get(where) ?? 0) + row.quantity);
    }
    return [...units]
      .filter(([, count]) => count > 0)
      .map(([where, count]) => `${count} ${where}`)
      .join(' · ');
  }
  function stack(row: InventoryItemOut, sources?: ReadonlyMap<string, string>) {
    const result = [row];
    for (const member of result) {
      for (const child of members.get(key(member.id)) ?? []) {
        if (!sources?.has(key(child.id))) result.push(child);
      }
    }
    return result;
  }
  return {
    byId,
    members,
    memberIds,
    /** A separately instructed remainder is not part of the planner's pool. */
    total(id: string, sources?: ReadonlyMap<string, string>) {
      const row = byId.get(id);
      return row ? stack(row, sources).reduce((sum, member) => sum + member.quantity, 0) : 0;
    },
    splittable: (row: StackedInventoryItem) => row.stackKey != null && !parents.has(key(row.id)),
    stack,
    parts,
  };
}

/** Keep the inventory's current order, but follow the planner's final parent links
 * for the destination. A container can move a child without changing its fields.
 * Remainder rows split off a stack appear only in their source row's summary. */
export function editorRows(
  items: readonly StackedInventoryItem[],
  plan: PlannedSwitch,
  own: ReadonlyMap<string, Entry>,
  inherited: ReadonlyMap<string, InheritedInstruction>,
) {
  const { byParent, byId } = buildTree(items);
  const independent = (id: string) => own.has(id) || inherited.has(id);
  const before = stackTree(items, independent);
  const after = plan.record.changes.length
    ? stackTree(applySwitchRows(items, plan.record), independent)
    : before;
  const skipped = new Set(plan.skipped.map(({ itemId }) => key(itemId)));
  const changed = new Set(plan.record.changes.map(({ itemId }) => key(itemId)));
  const rows: EditorRow[] = [];
  function stashLabel(location: string | null) {
    return location ? `Stashed at ${location}` : 'Stashed';
  }
  function visit(
    item: InventoryItemOut,
    depth: number,
    root: InventoryItemOut,
    destination: string,
    inheritedMove: boolean,
  ) {
    const id = key(item.id);
    const final = after.byId.get(id) ?? item;
    const parent = item.parentId ? byId.get(item.parentId) : undefined;
    const stashed = !root.worn || !!root.externalLocation;
    const from = stashed ? stashLabel(root.externalLocation) : 'On the player';
    const to = final.parentId
      ? destination
      : final.worn
        ? 'On the player'
        : stashLabel(final.externalLocation);
    const moved =
      key(final.parentId ?? '') !== key(item.parentId ?? '') ||
      from !== to ||
      (!!final.parentId && inheritedMove);
    const split = before.members.has(id) || after.members.has(id);
    const beforeParts = split ? before.parts(before.stack(item)) : '';
    const afterParts = split && before !== after ? after.parts(after.stack(final)) : beforeParts;
    const equipChange =
      final.equipped !== item.equipped ? (final.equipped ? 'Will equip' : 'Will unequip') : '';
    const effect = skipped.has(id)
      ? 'Unavailable'
      : split
        ? [afterParts !== beforeParts && `Becomes ${afterParts}`, equipChange]
            .filter(Boolean)
            .join(' · ')
        : moved && final.parentId && parent
          ? `Follows ${parent.name} → ${to}`
          : moved
            ? `Moves to ${to}`
            : equipChange;
    rows.push({
      item,
      depth,
      stashed,
      location: parent ? `In ${parent.name} · ${from}` : from,
      effect,
      different: split ? effect !== '' : moved || skipped.has(id) || changed.has(id),
      entry: own.get(id),
      inherited: inherited.get(id),
      total: before.total(id),
      split: before.members.has(id) ? beforeParts : null,
      splittable: before.splittable(item),
    });
    for (const child of byParent.get(item.id) ?? []) {
      if (!before.memberIds.has(key(child.id))) visit(child, depth + 1, root, to, moved);
    }
  }
  for (const root of byParent.get(null) ?? []) {
    if (!before.memberIds.has(key(root.id))) visit(root, 0, root, '', false);
  }
  return rows;
}

interface Assignment {
  action: Instruction;
  location?: string | undefined;
}
export type InstructionChanges = Map<
  string,
  {
    name: string;
    before: Entry | undefined;
    after: Entry | undefined;
    inherited: InheritedInstruction | undefined;
  }
>;

/** The entry an assignment produces. Equip and Carry keep a quantity and its
 * remainder location; a stash location belongs to Stash only. */
function assigned(
  item: InventoryItemOut,
  entry: Entry | undefined,
  action: Exclude<Instruction, 'default'>,
  location: string | undefined,
): Entry {
  const base = { itemId: item.id, name: item.name, action };
  if (action === 'stash') return location ? { ...base, location } : base;
  if ((action !== 'equip' && action !== 'carry') || entry?.quantity === undefined) return base;
  return {
    ...base,
    quantity: entry.quantity,
    ...(entry.location !== undefined && { location: entry.location }),
  };
}

/** Capturing equipment changes only Equip directives, unless an item with a
 * different instruction is now equipped. Missing references have no row. */
export function instructionReview(
  rows: readonly Pick<EditorRow, 'item' | 'entry' | 'inherited'>[],
  assignment?: Assignment,
) {
  const changes: InstructionChanges = new Map();
  for (const { item, entry, inherited } of rows) {
    // Don't freeze a matching inherited Equip into an override. Conversely,
    // removing an Equip cannot reveal another Equip when capturing unequipped gear.
    const effective = entry ?? inherited?.entry;
    if (!assignment && item.equipped === (effective?.action === 'equip')) continue;
    const action =
      assignment?.action ??
      (item.equipped ? 'equip' : inherited?.entry.action === 'equip' ? 'unchanged' : 'default');
    if ((entry?.action ?? 'default') === action) {
      if (action !== 'stash' || entry?.location === assignment?.location) continue;
    }
    changes.set(item.id, {
      name: item.name,
      before: entry,
      inherited,
      after: action === 'default' ? undefined : assigned(item, entry, action, assignment?.location),
    });
  }
  return changes;
}

export function applyCapture(existing: readonly LoadoutEntry[], changes: InstructionChanges) {
  const kept = existing.filter((entry) => !changes.has(loadoutEntry(entry).itemId.toLowerCase()));
  for (const { after } of changes.values()) if (after) kept.push(after);
  return kept;
}
