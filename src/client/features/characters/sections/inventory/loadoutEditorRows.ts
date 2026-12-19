import {
  type PlannedSwitch,
  equipmentSwitchUpdates,
} from '../../../../../shared/domain/loadouts.ts';
import type { InventoryItemOut } from '../../../../../shared/schemas/inventory.ts';
import {
  type LoadoutAction,
  type LoadoutEntry,
  loadoutEntry,
} from '../../../../../shared/schemas/loadout.ts';
import { buildTree } from '../inventoryTree.ts';

export type Instruction = LoadoutAction | 'default';
export type Entry = Exclude<LoadoutEntry, string>;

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
  return entry?.location ? `${label} at ${entry.location}` : label;
}

export interface EditorRow {
  item: InventoryItemOut;
  depth: number;
  stashed: boolean;
  location: string;
  effect: string;
  different: boolean;
  entry: Entry | undefined;
}

/** Keep the inventory's current order, but follow the planner's final parent links
 * for the destination. A container can move a child without changing its fields. */
export function editorRows(
  items: readonly InventoryItemOut[],
  entries: ReadonlyMap<string, Entry>,
  plan: PlannedSwitch,
) {
  const { byParent, byId } = buildTree(items);
  const updates = equipmentSwitchUpdates(plan.record);
  const skipped = new Set(plan.skipped.map(({ itemId }) => itemId));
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
    const after = updates.get(item.id) ?? item;
    const parent = item.parentId ? byId.get(item.parentId) : undefined;
    const stashed = !root.worn || !!root.externalLocation;
    const from = stashed ? stashLabel(root.externalLocation) : 'On the player';
    const to = after.parentId
      ? destination
      : after.worn
        ? 'On the player'
        : stashLabel(after.externalLocation);
    const moved =
      after.parentId !== item.parentId || from !== to || (!!after.parentId && inheritedMove);
    const effect = skipped.has(item.id)
      ? 'Unavailable'
      : moved && after.parentId && parent
        ? `Follows ${parent.name} → ${to}`
        : moved
          ? `Moves to ${to}`
          : after.equipped !== item.equipped
            ? after.equipped
              ? 'Will equip'
              : 'Will unequip'
            : '';
    rows.push({
      item,
      depth,
      stashed,
      location: parent ? `In ${parent.name} · ${from}` : from,
      effect,
      different: moved || skipped.has(item.id) || updates.has(item.id),
      entry: entries.get(item.id),
    });
    for (const child of byParent.get(item.id) ?? []) visit(child, depth + 1, root, to, moved);
  }
  for (const root of byParent.get(null) ?? []) visit(root, 0, root, '', false);
  return rows;
}

interface Assignment {
  action: Instruction;
  location?: string | undefined;
}
export type InstructionChanges = Map<
  string,
  { name: string; before: Entry | undefined; after: Entry | undefined }
>;

/** Capturing equipment changes only Equip directives, unless an item with a
 * different instruction is now equipped. Missing references have no row. */
export function instructionReview(rows: readonly EditorRow[], assignment?: Assignment) {
  const changes: InstructionChanges = new Map();
  for (const { item, entry } of rows) {
    const action =
      assignment?.action ??
      (item.equipped ? 'equip' : entry?.action === 'equip' ? 'default' : undefined);
    if (!action) continue;
    const location = assignment?.location;
    if ((entry?.action ?? 'default') === action && entry?.location === location) continue;
    changes.set(item.id, {
      name: item.name,
      before: entry,
      after:
        action === 'default'
          ? undefined
          : { itemId: item.id, name: item.name, action, ...(location && { location }) },
    });
  }
  return changes;
}

export function applyCapture(existing: readonly LoadoutEntry[], changes: InstructionChanges) {
  const kept = existing.filter((entry) => !changes.has(loadoutEntry(entry).itemId.toLowerCase()));
  for (const { after } of changes.values()) if (after) kept.push(after);
  return kept;
}
