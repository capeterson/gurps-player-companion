/**
 * Pure helpers for the Group gear pool: nested contents as a tree, the
 * gross weight/value of every bundle, search reveal sets, shared-table
 * filter values and the column sort.
 */

import { canSplitStack, sharedGearTotals } from '../../../shared/domain/sharedGear.ts';
import type {
  SharedGearContent,
  SharedGearDetails,
  SharedGearOut,
} from '../../../shared/schemas/sharedGear.ts';
import { CATEGORY_LABELS, categories } from '../characters/sections/inventory/itemCategories.ts';
import { INVENTORY_OTHER_TYPE } from '../characters/sections/inventoryTree.ts';

export type GroupGearSort = 'item' | 'qty' | 'wt' | 'value';

export interface GroupGearContentNode {
  readonly content: SharedGearContent;
  readonly depth: number;
  /** Gross weight of this stack plus everything inside it. */
  readonly weightLbs: number;
  /** Unit cost × quantity plus everything inside it. */
  readonly value: number;
  readonly children: readonly GroupGearContentNode[];
}

const byName = (a: string, b: string) =>
  a.localeCompare(b, undefined, { sensitivity: 'base', numeric: true });

/** The stored schema guarantees unique keys and a rooted, acyclic tree. */
export function groupGearContentTree(details: SharedGearDetails): GroupGearContentNode[] {
  const byParent = new Map<string | null, SharedGearContent[]>();
  for (const content of details.contents) {
    const siblings = byParent.get(content.parentKey) ?? [];
    siblings.push(content);
    byParent.set(content.parentKey, siblings);
  }
  const visit = (parent: string | null, depth: number): GroupGearContentNode[] =>
    (byParent.get(parent) ?? [])
      .sort((a, b) => byName(a.name, b.name))
      .map((content): GroupGearContentNode => {
        const children = visit(content.key, depth + 1);
        return {
          content,
          depth,
          weightLbs:
            content.quantity * content.weightLbs +
            children.reduce((sum, child) => sum + child.weightLbs, 0),
          value:
            content.quantity * content.cost + children.reduce((sum, child) => sum + child.value, 0),
          children,
        };
      });
  return visit(null, 1);
}

/** Depth-first rows of a content tree. */
export function flattenContentTree(nodes: readonly GroupGearContentNode[]): GroupGearContentNode[] {
  const rows: GroupGearContentNode[] = [];
  const append = (node: GroupGearContentNode) => {
    rows.push(node);
    node.children.forEach(append);
  };
  nodes.forEach(append);
  return rows;
}

export function groupGearTypeLabels(details: SharedGearDetails): string[] {
  const labels = categories(details).map((category) => CATEGORY_LABELS[category]);
  return labels.length > 0 ? labels : [INVENTORY_OTHER_TYPE];
}

/** Rounded to hundredths so range filters compare what the row shows. */
const roundForDisplay = (value: number) => Math.round(value * 100) / 100;

/** Declarative column values for the shared table's filters. */
export function groupGearFilterValues(entry: SharedGearOut) {
  const totals = sharedGearTotals(entry);
  return {
    item: groupGearTypeLabels(entry.details),
    qty: entry.quantity,
    wt: roundForDisplay(totals.weightLbs),
    value: roundForDisplay(totals.value),
  };
}

export interface GroupGearSearchMatch {
  /** The entry itself or something inside it matches. */
  readonly matches: boolean;
  /** Matching contents and their containers, revealed while searching. */
  readonly revealKeys: ReadonlySet<string>;
}

const NO_KEYS: ReadonlySet<string> = new Set();

/** Name search across a bundle, including its nested contents. */
export function groupGearSearch(entry: SharedGearOut, query: string): GroupGearSearchMatch {
  const needle = query.trim().toLocaleLowerCase();
  if (!needle) return { matches: true, revealKeys: NO_KEYS };
  const own = entry.name.toLocaleLowerCase().includes(needle);
  const parents = new Map(
    entry.details.contents.map((content) => [content.key, content.parentKey]),
  );
  const reveal = new Set<string>();
  for (const content of entry.details.contents) {
    if (!content.name.toLocaleLowerCase().includes(needle)) continue;
    let key: string | null = content.key;
    while (key !== null && !reveal.has(key)) {
      reveal.add(key);
      key = parents.get(key) ?? null;
    }
  }
  return { matches: own || reveal.size > 0, revealKeys: reveal };
}

/** Sort top-level bundles by a column; ties fall back to the name. */
export function groupGearComparator(
  sort: GroupGearSort,
  descending: boolean,
): (a: SharedGearOut, b: SharedGearOut) => number {
  const value = (entry: SharedGearOut): number => {
    if (sort === 'qty') return entry.quantity;
    const totals = sharedGearTotals(entry);
    return sort === 'wt' ? totals.weightLbs : totals.value;
  };
  return (a, b) => {
    const primary = sort === 'item' ? byName(a.name, b.name) : value(a) - value(b);
    return (descending ? -primary : primary) || byName(a.name, b.name);
  };
}

/** Whole-pool totals: every top-level bundle counted exactly once. */
export function groupGearPoolTotals(entries: readonly SharedGearOut[]): {
  weightLbs: number;
  value: number;
} {
  return entries.reduce(
    (sum, entry) => {
      const totals = sharedGearTotals(entry);
      return { weightLbs: sum.weightLbs + totals.weightLbs, value: sum.value + totals.value };
    },
    { weightLbs: 0, value: 0 },
  );
}

/** Whether part of the entry's stack may be taken on its own. */
export function groupGearSplittable(entry: SharedGearOut): boolean {
  return canSplitStack({
    quantity: entry.quantity,
    powerstoneData: entry.details.powerstoneData,
    hasContents: entry.details.contents.length > 0,
  });
}
