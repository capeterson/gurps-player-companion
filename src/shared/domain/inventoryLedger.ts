/**
 * A read-only, document-order view of an inventory tree: stash groups, each a
 * depth-first list of rows with container roll-ups. Presentation only; weights
 * come from the authoritative sheet (`effectiveWeightLbs` already applies every
 * Hideaway and Lighten reduction) and are never recomputed here.
 */
import { inventoryAvailability, inventoryOnPlayer } from './inventoryAvailability.ts';
import { NO_STASH_LOCATION_LABEL, groupInventoryByLocation } from './inventoryLocations.ts';

/** Why an item marked equipped is not in effect (B266). */
export type EquippedBlocker = 'stashed' | 'quantity' | 'container' | 'missing-container' | 'loop';

export interface LedgerItem {
  readonly id: string;
  readonly parentId: string | null;
  readonly name: string;
  readonly quantity: number;
  readonly weightLbs: number;
  readonly cost: number;
  readonly effectiveWeightLbs: number;
  readonly worn: boolean;
  readonly externalLocation: string | null;
  readonly equipped: boolean;
  readonly isContainer: boolean;
}

export interface LedgerContents {
  /** Every item nested at any depth. */
  readonly entries: number;
  /** Sum of the nested items' own weights, before any reduction. */
  readonly rawLbs: number;
  /** Sum of the nested rows' weights, as shown in the Wt column. */
  readonly rowLbs: number;
}

export interface LedgerRow<T extends LedgerItem> {
  readonly item: T;
  readonly depth: number;
  readonly parentName: string | null;
  readonly lastSibling: boolean;
  readonly onPlayer: boolean;
  /** In effect: marked equipped, and available along its whole containment path. */
  readonly equipped: boolean;
  /** Set when the item is marked equipped but that has no effect. */
  readonly blocked: EquippedBlocker | null;
  /** Carried items count their reduced load; stashed items their full weight. */
  readonly weightLbs: number;
  /** The item's price times quantity, plus everything inside it. */
  readonly costTotal: number;
  /** Null for a leaf; a container reports its contents, `entries: 0` when empty. */
  readonly contents: LedgerContents | null;
}

export interface LedgerGroup<T extends LedgerItem> {
  readonly key: string;
  readonly title: string;
  readonly onPlayer: boolean;
  /** Set for items whose containers loop back on themselves. */
  readonly unresolved: boolean;
  readonly rows: readonly LedgerRow<T>[];
  readonly weightLbs: number;
  readonly costTotal: number;
}

const byName = (a: LedgerItem, b: LedgerItem) =>
  a.name.localeCompare(b.name, undefined, { sensitivity: 'base', numeric: true }) ||
  (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);

interface Node<T extends LedgerItem> {
  item: T;
  depth: number;
  parentIndex: number;
  parentName: string | null;
  lastSibling: boolean;
}

/**
 * Group the inventory by where it is: on the player first, then each named
 * stash alphabetically, then unlocated stashes. A container always precedes
 * everything inside it, siblings are alphabetical, and every item appears
 * exactly once. An item whose container is missing is shown as a root, located
 * by its own carried flag as encumbrance counts it; items in a containment loop
 * go to a final "Unresolved" group.
 */
export function buildInventoryLedger<T extends LedgerItem>(items: readonly T[]): LedgerGroup<T>[] {
  const ids = new Set(items.map((item) => item.id));
  const children = new Map<string, T[]>();
  const availability = inventoryAvailability(items);
  const orphans = new Set(
    items.filter((item) => item.parentId !== null && !ids.has(item.parentId)).map(({ id }) => id),
  );
  const location = inventoryOnPlayer(
    items.map((item) => (orphans.has(item.id) ? { ...item, parentId: null } : item)),
  );
  const carried: T[] = [];
  const stashed: T[] = [];
  for (const item of items) {
    if (item.parentId === null || !ids.has(item.parentId)) {
      (location.get(item.id) ? carried : stashed).push(item);
    } else if (item.parentId !== item.id) {
      const siblings = children.get(item.parentId) ?? [];
      siblings.push(item);
      children.set(item.parentId, siblings);
    }
  }

  function blocker(item: T, resolved: boolean): EquippedBlocker | null {
    if (!item.equipped || availability.get(item.id)?.equipped) return null;
    if (item.quantity <= 0) return 'quantity';
    if (!resolved) return 'loop';
    if (!location.get(item.id)) return 'stashed';
    return orphans.has(item.id) ? 'missing-container' : 'container';
  }
  const emitted = new Set<string>();

  /** Preorder walk without recursion, so arbitrarily deep chains are safe. */
  function walk(start: readonly T[]): Node<T>[] {
    const nodes: Node<T>[] = [];
    const sorted = [...start].sort(byName);
    const stack = sorted
      .map((item, index) => ({
        item,
        depth: 0,
        parentIndex: -1,
        parentName: null as string | null,
        lastSibling: index === sorted.length - 1,
      }))
      .reverse();
    while (stack.length > 0) {
      const next = stack.pop();
      if (!next || emitted.has(next.item.id)) continue;
      emitted.add(next.item.id);
      const index = nodes.length;
      nodes.push(next);
      const kids = (children.get(next.item.id) ?? []).filter((kid) => !emitted.has(kid.id));
      kids.sort(byName);
      for (let i = kids.length - 1; i >= 0; i--) {
        const kid = kids[i] as T;
        stack.push({
          item: kid,
          depth: next.depth + 1,
          parentIndex: index,
          parentName: next.item.name,
          lastSibling: i === kids.length - 1,
        });
      }
    }
    return nodes;
  }

  function toRows(nodes: readonly Node<T>[], resolved: boolean): LedgerRow<T>[] {
    const rowWeight = nodes.map(({ item }) =>
      location.get(item.id) ? item.effectiveWeightLbs : item.weightLbs * item.quantity,
    );
    const cost = nodes.map(({ item }) => item.cost * item.quantity);
    const entries = nodes.map(() => 0);
    const raw = nodes.map(() => 0);
    const rows = nodes.map(() => 0);
    // Children follow their parent in preorder, so one reverse pass rolls up every subtree.
    for (let i = nodes.length - 1; i >= 0; i--) {
      const node = nodes[i] as Node<T>;
      const parent = node.parentIndex;
      if (parent < 0) continue;
      entries[parent] = (entries[parent] ?? 0) + 1 + (entries[i] ?? 0);
      raw[parent] = (raw[parent] ?? 0) + node.item.weightLbs * node.item.quantity + (raw[i] ?? 0);
      rows[parent] = (rows[parent] ?? 0) + (rowWeight[i] ?? 0) + (rows[i] ?? 0);
      cost[parent] = (cost[parent] ?? 0) + (cost[i] ?? 0);
    }
    return nodes.map((node, i) => ({
      item: node.item,
      depth: node.depth,
      parentName: node.parentName,
      lastSibling: node.lastSibling,
      onPlayer: location.get(node.item.id) === true,
      equipped: availability.get(node.item.id)?.equipped === true,
      blocked: blocker(node.item, resolved),
      weightLbs: rowWeight[i] ?? 0,
      costTotal: cost[i] ?? 0,
      contents:
        resolved && (node.item.isContainer || children.has(node.item.id))
          ? { entries: entries[i] ?? 0, rawLbs: raw[i] ?? 0, rowLbs: rows[i] ?? 0 }
          : null,
    }));
  }

  const groups: LedgerGroup<T>[] = [];
  if (carried.length) {
    groups.push(summarize('person', 'On person', true, false, toRows(walk(carried), true)));
  }
  for (const stash of groupInventoryByLocation(stashed)) {
    groups.push(
      summarize(
        `stash:${stash.key}`,
        `Stashed — ${stash.location ?? NO_STASH_LOCATION_LABEL}`,
        false,
        false,
        toRows(walk(stash.items), true),
      ),
    );
  }

  // Items only reachable through a containment loop. Their roll-ups would be
  // ambiguous, so they are listed once each, without contents totals.
  const looped = items.filter((item) => !emitted.has(item.id)).sort(byName);
  const leftovers: T[] = [];
  for (const item of looped) {
    if (emitted.has(item.id)) continue;
    leftovers.push(...walk([item]).map((node) => node.item));
  }
  if (leftovers.length > 0) {
    const flat = toRows(
      leftovers.map((item, index) => ({
        item,
        depth: 0,
        parentIndex: -1,
        parentName: null,
        lastSibling: index === leftovers.length - 1,
      })),
      false,
    );
    groups.push(summarize('unresolved', 'Unresolved containment', false, true, flat));
  }
  return groups;
}

function summarize<T extends LedgerItem>(
  key: string,
  title: string,
  onPlayer: boolean,
  unresolved: boolean,
  rows: readonly LedgerRow<T>[],
): LedgerGroup<T> {
  let weightLbs = 0;
  let costTotal = 0;
  for (const row of rows) {
    weightLbs += row.weightLbs;
    // Root subtree totals already include their descendants; count each root once.
    if (row.depth === 0) costTotal += row.costTotal;
  }
  return { key, title, onPlayer, unresolved, rows, weightLbs, costTotal };
}
