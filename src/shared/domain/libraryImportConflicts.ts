import { campaignHouseRules } from '../schemas/campaign.ts';
import type {
  LibraryImportConflict,
  LibraryImportExpectation,
  LibrarySectionKey,
} from '../schemas/campaignLibrary.ts';

type ImportRow = {
  id?: string | undefined;
  name?: string | undefined;
  revision?: number | undefined;
  sourceId?: string | null | undefined;
};

/** Key-order-independent JSON; `undefined` and `null` compare equal. */
export function stableJson(value: unknown): string {
  const stable = (input: unknown): unknown => {
    if (Array.isArray(input)) return input.map(stable);
    if (input && typeof input === 'object')
      return Object.fromEntries(
        Object.entries(input)
          .filter(([, child]) => child !== undefined && child !== null)
          .sort(([left], [right]) => left.localeCompare(right))
          .map(([key, child]) => [key, stable(child)]),
      );
    return input ?? null;
  };
  return JSON.stringify(stable(value));
}

/** Whether a row belongs to a sourcebook-scoped import; every row is in an unscoped one. */
export function inLibraryImportScope(
  section: string,
  row: ImportRow,
  scopeSourceIds: ReadonlySet<string> | undefined,
): boolean {
  if (!scopeSourceIds) return true;
  return section === 'sources'
    ? !!row.id && scopeSourceIds.has(row.id)
    : !!row.sourceId && scopeSourceIds.has(row.sourceId);
}

function comparableSetting(key: string, value: unknown): string {
  if (key === 'houseRules' && value != null) {
    const parsed = campaignHouseRules.safeParse(value);
    if (parsed.success) return stableJson(parsed.data);
  }
  return stableJson(value);
}

/**
 * Compare the reviewed library state with the apply-time state. Only listed
 * sections are checked, and only their rows inside the import scope: an entry
 * added, removed or revised there since review would otherwise be pruned,
 * resurrected or overwritten by the reviewed document.
 */
export function libraryImportConflicts(
  current: Readonly<Partial<Record<LibrarySectionKey, readonly ImportRow[]>>>,
  expected: LibraryImportExpectation,
  options: {
    scopeSourceIds?: ReadonlySet<string> | undefined;
    campaign?: Readonly<Record<string, unknown>> | undefined;
  } = {},
): LibraryImportConflict[] {
  const conflicts: LibraryImportConflict[] = [];
  for (const [section, rows] of Object.entries(expected.entries) as [
    LibrarySectionKey,
    NonNullable<LibraryImportExpectation['entries'][LibrarySectionKey]>,
  ][]) {
    const reviewed = new Map(rows.map((row) => [row.id, row]));
    const seen = new Set<string>();
    for (const row of current[section] ?? []) {
      if (!row.id || !inLibraryImportScope(section, row, options.scopeSourceIds)) continue;
      seen.add(row.id);
      const before = reviewed.get(row.id);
      const name = row.name ?? before?.name ?? row.id;
      if (!before) conflicts.push({ section, id: row.id, name, change: 'added' });
      else if (before.revision !== row.revision)
        conflicts.push({ section, id: row.id, name, change: 'changed' });
    }
    for (const row of rows)
      if (!seen.has(row.id))
        conflicts.push({ section, id: row.id, name: row.name ?? row.id, change: 'removed' });
  }
  for (const [key, value] of Object.entries(expected.campaign ?? {}))
    if (comparableSetting(key, options.campaign?.[key]) !== comparableSetting(key, value))
      conflicts.push({ section: 'campaign', id: key, name: key, change: 'changed' });
  return conflicts;
}

export function describeLibraryImportConflicts(conflicts: readonly LibraryImportConflict[]) {
  const shown = conflicts
    .slice(0, 20)
    .map((conflict) =>
      conflict.section === 'campaign'
        ? `campaign setting ${conflict.name} (changed)`
        : `${conflict.section}: ${conflict.name} (${conflict.change})`,
    );
  const more = conflicts.length > shown.length ? `; ${conflicts.length - shown.length} more` : '';
  return `The library changed after this import was reviewed: ${shown.join('; ')}${more}. Review the import again.`;
}
