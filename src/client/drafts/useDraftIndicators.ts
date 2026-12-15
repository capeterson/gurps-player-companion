/**
 * Reactive draft indicators for the signed-in account: resume pencils on
 * rows, counts on navigation, and lists of drafts in a campaign or sheet.
 * Results are undefined while loading.
 */

import { useLiveQuery } from 'dexie-react-hooks';
import { useMemo } from 'react';
import { getLocalDb } from '../db/dexie.ts';
import { useDraftSession } from './draftSession.ts';
import {
  type DraftFilter,
  type DraftScope,
  type DraftSummary,
  draftScopeKey,
  listDraftSummaries,
} from './draftStore.ts';

const NONE: readonly DraftSummary[] = [];

export function useDraftSummaries(filter: DraftFilter): readonly DraftSummary[] | undefined {
  const { accountId, guest } = useDraftSession();
  // Filters are usually inline literals; key the query by their content.
  const filterKey = JSON.stringify(filter);
  return useLiveQuery(
    () =>
      accountId && !guest
        ? listDraftSummaries(accountId, JSON.parse(filterKey) as DraftFilter)
        : NONE,
    [accountId, guest, filterKey],
  );
}

export function useDraftCount(filter: DraftFilter): number | undefined {
  return useDraftSummaries(filter)?.length;
}

/** Entity ids with an edit draft, for row-level resume indicators. */
export function useDraftEntityIds(filter: DraftFilter): ReadonlySet<string> | undefined {
  const summaries = useDraftSummaries(filter);
  return useMemo(
    () =>
      summaries &&
      new Set(summaries.flatMap((summary) => (summary.entityId ? [summary.entityId] : []))),
    [summaries],
  );
}

/** Whether `scope` has a stored draft. */
export function useHasDraft(scope: DraftScope | null): boolean | undefined {
  const { accountId, guest } = useDraftSession();
  const id = scope && accountId && !guest ? draftScopeKey(accountId, scope) : null;
  return useLiveQuery(
    async () => (id ? (await getLocalDb().workingDrafts.get(id)) !== undefined : false),
    [id],
  );
}
