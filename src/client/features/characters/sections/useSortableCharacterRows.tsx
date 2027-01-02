import { useState } from 'react';
import { type TableColumnGrouping, TableHeader } from '../../../components/ui/Table.tsx';
import type { TablePreferences } from './tablePreferences.ts';

type Comparator<Row> = (left: Row, right: Row) => number;

export interface CharacterTableOrder<Sort extends string> {
  preferences: TablePreferences<Sort>;
  sortBy: (sort: Exclude<Sort, 'custom'>) => void;
  saveFailed: boolean;
}

const textOrder = new Intl.Collator(undefined, { sensitivity: 'base', numeric: true });
export const compareTableText = textOrder.compare;

export function compareOptionalLevel(left: number | null, right: number | null): number {
  if (left == null || right == null) {
    if (left == null && right == null) return 0;
    return left == null ? 1 : -1;
  }
  return left - right;
}

/** Stored custom order still breaks ties, even though these tables no longer offer dragging. */
export function useSortableCharacterRows<Row extends { id: string }, Sort extends string>({
  rows,
  characterId,
  query,
  readPreferences,
  savePreferences,
  comparators,
  matchesSearch,
}: {
  rows: readonly Row[];
  characterId: string;
  query: string;
  readPreferences: (characterId: string) => TablePreferences<Sort>;
  savePreferences: (characterId: string, preferences: TablePreferences<Sort>) => boolean;
  comparators: Record<Exclude<Sort, 'custom'>, Comparator<Row>>;
  matchesSearch: (row: Row, normalizedQuery: string) => boolean;
}) {
  const [preferences, setPreferences] = useState(() => readPreferences(characterId));
  const [saveFailed, setSaveFailed] = useState(false);
  // Stable sort already keeps new entries in sheet order after the saved entries.
  const positions = new Map<string, number>();
  for (const [index, id] of preferences.order.entries()) positions.set(id, index);
  const positionOf = (id: string) => positions.get(id) ?? Number.MAX_SAFE_INTEGER;
  const sortedRows = [...rows].sort((left, right) => {
    const tieBreak = positionOf(left.id) - positionOf(right.id);
    if (preferences.sort === 'custom') return tieBreak;
    const compare = comparators[preferences.sort as Exclude<Sort, 'custom'>];
    const result = compare(left, right);
    return (preferences.descending ? -result : result) || tieBreak;
  });
  const normalizedQuery = query.trim().toLocaleLowerCase();
  const visibleRows = normalizedQuery
    ? sortedRows.filter((row) => matchesSearch(row, normalizedQuery))
    : sortedRows;
  const visibleIds = new Set(visibleRows.map((row) => row.id));

  function sortBy(sort: Exclude<Sort, 'custom'>) {
    const next = {
      ...preferences,
      sort,
      descending: preferences.sort === sort ? !preferences.descending : false,
    };
    setPreferences(next);
    setSaveFailed(!savePreferences(characterId, next));
  }

  return { preferences, saveFailed, sortedRows, visibleRows, visibleIds, sortBy };
}

export function SortableHeader<Sort extends string>({
  label,
  sort,
  preferences,
  onSort,
  headerClassName = '',
  shortLabel,
  hideButtonOnMobile = false,
  filterable = true,
  filterLabel,
  rangeStep,
  grouping,
}: {
  label: string;
  sort: Exclude<Sort, 'custom'>;
  preferences: TablePreferences<Sort>;
  onSort: (sort: Exclude<Sort, 'custom'>) => void;
  headerClassName?: string;
  shortLabel?: string;
  hideButtonOnMobile?: boolean;
  filterable?: boolean;
  filterLabel?: string;
  rangeStep?: number;
  grouping?: TableColumnGrouping;
}) {
  const active = preferences.sort === sort;
  const alignRight = headerClassName.includes('text-right');
  // Only the active column shows its direction; idle columns reveal ↕ on
  // hover/focus. Right-aligned columns put the glyph before the label so the
  // label's edge, not the glyph, lines up with the values below.
  const indicator = (
    <span
      aria-hidden="true"
      className={active ? '' : 'opacity-0 group-hover:opacity-60 group-focus-visible:opacity-60'}
    >
      {active ? (preferences.descending ? '↓' : '↑') : '↕'}
    </span>
  );
  return (
    <TableHeader
      filterable={filterable}
      indicatorClassName={hideButtonOnMobile ? 'hidden sm:inline' : ''}
      column={sort}
      label={label}
      {...(filterLabel ? { filterLabel } : {})}
      {...(rangeStep ? { rangeStep } : {})}
      {...(grouping ? { grouping } : {})}
      scope="col"
      className={headerClassName}
      aria-sort={active ? (preferences.descending ? 'descending' : 'ascending') : 'none'}
    >
      {/* On a coarse pointer the sort button is its own stacking layer (z-0), so its
          overhang past a narrow heading's content and its 8px touch extension stay
          above the funnel's extension, while the later funnel still paints above it. */}
      <button
        type="button"
        className={`group btn btn-ghost btn-xs relative -mx-1 h-auto min-h-0 gap-1 whitespace-nowrap px-1 py-1 font-semibold pointer-coarse:z-0 pointer-coarse:after:absolute pointer-coarse:after:inset-x-0 pointer-coarse:after:-inset-y-2 pointer-coarse:after:-z-1 ${hideButtonOnMobile ? 'hidden sm:inline-flex' : ''} ${alignRight ? 'w-[calc(100%+0.5rem)] justify-end' : 'justify-start'}`}
        onClick={() => onSort(sort)}
        aria-label={`Sort by ${label}`}
      >
        {alignRight && indicator}
        <span className={shortLabel ? 'hidden sm:inline' : undefined}>{label}</span>
        {shortLabel && <span className="sm:hidden">{shortLabel}</span>}
        {!alignRight && indicator}
      </button>
    </TableHeader>
  );
}
