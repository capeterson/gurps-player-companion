export const NO_STASH_LOCATION_LABEL = 'No location';

export interface InventoryLocationGroup<T> {
  /** Case-insensitive stash identity, or '' for no location. */
  readonly key: string;
  readonly location: string | null;
  readonly items: readonly T[];
}

/** Keep roots in input order within each stash, with unnamed stashes last. */
export function groupInventoryByLocation<T extends { readonly externalLocation: string | null }>(
  roots: readonly T[],
): InventoryLocationGroup<T>[] {
  const groups = new Map<string, { key: string; location: string | null; items: T[] }>();
  const counts = new Map<string, number>();
  for (const item of roots) {
    const spelling = item.externalLocation?.trim() ?? '';
    const key = spelling.toLocaleLowerCase();
    let group = groups.get(key);
    if (!group) {
      group = { key, location: spelling || null, items: [] };
      groups.set(key, group);
    }
    group.items.push(item);
    if (!spelling) continue;

    // Most-used spelling wins; code-unit order breaks ties independently of row order.
    const count = (counts.get(spelling) ?? 0) + 1;
    counts.set(spelling, count);
    const best = group.location;
    if (best && best !== spelling) {
      const bestCount = counts.get(best) ?? 0;
      if (count > bestCount || (count === bestCount && spelling < best)) group.location = spelling;
    }
  }
  return [...groups.values()].sort((a, b) =>
    a.location === null || b.location === null
      ? Number(a.location === null) - Number(b.location === null)
      : a.location.localeCompare(b.location, undefined, { sensitivity: 'base', numeric: true }),
  );
}
