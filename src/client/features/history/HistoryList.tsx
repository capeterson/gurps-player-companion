import { useEffect, useMemo, useState } from 'react';
import { groupIntoBatches } from '../../../shared/history/summarize.ts';
import type { HistoryEventOut } from '../../../shared/schemas/history.ts';
import { isLibraryEntityClass } from '../../../shared/schemas/sync.ts';
import { QueryReadError } from '../../components/ui/QueryReadError.tsx';
import { HistoryGroupRow } from './HistoryGroupRow.tsx';

const CHARACTER_FILTERS = [
  { label: 'Attributes', match: (e: HistoryEventOut) => e.entityClass === 'character' },
  {
    label: 'Traits',
    match: (e: HistoryEventOut) => e.entityClass === 'character_trait',
  },
  {
    label: 'Skills',
    match: (e: HistoryEventOut) =>
      e.entityClass === 'character_skill' ||
      e.entityClass === 'character_language' ||
      e.entityClass === 'character_technique',
  },
  { label: 'Magic', match: (e: HistoryEventOut) => e.entityClass === 'character_spell' },
  {
    label: 'Inventory',
    match: (e: HistoryEventOut) =>
      e.entityClass === 'character_inventory' || e.entityClass === 'character_loadout',
  },
  {
    label: 'Combat',
    match: (e: HistoryEventOut) => e.entityClass === 'character_combat',
  },
] as const;

const CAMPAIGN_FILTERS = [
  {
    label: 'Campaign',
    match: (e: HistoryEventOut) =>
      e.entityClass === 'campaign' || e.entityClass === 'adventure_log',
  },
  { label: 'Members', match: (e: HistoryEventOut) => e.entityClass === 'campaign_membership' },
  { label: 'Library', match: (e: HistoryEventOut) => isLibraryEntityClass(e.entityClass) },
  {
    label: 'Group gear',
    match: (e: HistoryEventOut) => e.entityClass === 'campaign_shared_item',
  },
] as const;

// History rows store the DB-level op values (`insert` / `update` /
// `delete`), so filters must match those — not the outbox command names
// (`create` / `patch`). The labels are the user-facing verbs.
const OP_FILTERS = [
  { op: 'insert', label: 'Added' },
  { op: 'update', label: 'Changed' },
  { op: 'delete', label: 'Removed' },
] as const;
type OpFilter = (typeof OP_FILTERS)[number]['op'];

interface HistoryListProps {
  scope: 'character' | 'campaign';
  events: HistoryEventOut[];
  isLoading: boolean;
  error?: unknown;
  onRetry?: () => void;
  hasNextPage: boolean;
  isFetchingNextPage: boolean;
  onLoadMore: () => void;
  showDetails?: (event: HistoryEventOut) => boolean;
  loadDetails?: (event: HistoryEventOut) => Promise<HistoryEventOut>;
}

export function HistoryList({
  scope,
  events,
  isLoading,
  error,
  onRetry,
  hasNextPage,
  isFetchingNextPage,
  onLoadMore,
  showDetails,
  loadDetails,
}: HistoryListProps) {
  const [search, setSearch] = useState('');
  const [selection, setSelection] = useState<{
    scope: 'character' | 'campaign';
    label: string;
  } | null>(null);
  const entityFilter = selection?.scope === scope ? selection.label : null;
  useEffect(() => {
    setSelection((current) => (current && current.scope !== scope ? null : current));
  }, [scope]);
  const entityFilters = scope === 'campaign' ? CAMPAIGN_FILTERS : CHARACTER_FILTERS;
  const [opFilter, setOpFilter] = useState<OpFilter | null>(null);

  const filtered = useMemo(() => {
    let list = events;
    if (entityFilter) {
      const def = entityFilters.find((f) => f.label === entityFilter);
      if (def) list = list.filter(def.match);
    }
    if (opFilter) {
      list = list.filter((e) => e.op === opFilter);
    }
    if (search.trim()) {
      const q = search.trim().toLowerCase();
      list = list.filter((e) => e.summary.toLowerCase().includes(q));
    }
    return list;
  }, [events, entityFilter, entityFilters, opFilter, search]);

  const groups = useMemo(() => groupIntoBatches(filtered), [filtered]);

  if (isLoading) {
    return <p className="text-sm text-muted p-4">Loading history…</p>;
  }

  return (
    <div className="space-y-3">
      {error != null && onRetry && (
        <div className="space-y-1">
          <QueryReadError label="history" error={error} onRetry={onRetry} />
          {events.length > 0 && (
            <p className="text-xs text-muted">
              Showing the last loaded history; newer entries may be missing.
            </p>
          )}
        </div>
      )}
      {/* Filter bar */}
      <div className="flex flex-wrap gap-2 items-center">
        <input
          type="search"
          aria-label="Search history"
          placeholder="Search history…"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          className="input input-sm input-bordered flex-1 min-w-40 max-w-xs"
        />
        <div className="flex gap-1 flex-wrap">
          {entityFilters.map((f) => (
            <button
              key={f.label}
              type="button"
              onClick={() =>
                setSelection(entityFilter === f.label ? null : { scope, label: f.label })
              }
              aria-pressed={entityFilter === f.label}
              className={`chip text-xs ${entityFilter === f.label ? 'on' : ''}`}
            >
              {f.label}
            </button>
          ))}
        </div>
        <div className="flex gap-1">
          {OP_FILTERS.map(({ op, label }) => (
            <button
              key={op}
              type="button"
              onClick={() => setOpFilter(opFilter === op ? null : op)}
              aria-pressed={opFilter === op}
              className={`chip text-xs ${opFilter === op ? 'on' : ''}`}
            >
              {label}
            </button>
          ))}
        </div>
      </div>

      {/* History list */}
      {groups.length === 0 && !error ? (
        <p className="text-sm text-muted p-4 text-center">
          {search || entityFilter || opFilter ? 'No matches.' : 'No history yet.'}
        </p>
      ) : groups.length > 0 ? (
        <div className="rounded-lg border border-base-300 bg-base-100 overflow-hidden">
          {groups.map((g) => (
            <HistoryGroupRow
              key={g.batchId ?? g.events[0]?.id ?? Math.random()}
              group={g}
              showDetails={showDetails}
              loadDetails={loadDetails}
            />
          ))}
        </div>
      ) : null}

      {/* Load more */}
      {hasNextPage && (
        <div className="flex justify-center pt-2">
          <button
            type="button"
            onClick={onLoadMore}
            disabled={isFetchingNextPage}
            className="btn btn-ghost btn-sm"
          >
            {isFetchingNextPage ? 'Loading…' : 'Load older'}
          </button>
        </div>
      )}
    </div>
  );
}
