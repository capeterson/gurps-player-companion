import { useLiveQuery } from 'dexie-react-hooks';
import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { SharedGearTransferError, sharedGearLabel } from '../../../shared/domain/sharedGear.ts';
import { formatEquipmentNumber } from '../../../shared/format/number.ts';
import type { CampaignMemberOut } from '../../../shared/schemas/campaign.ts';
import type { SharedGearOut } from '../../../shared/schemas/sharedGear.ts';
import { ConfirmDialog } from '../../components/ui/ConfirmDialog.tsx';
import { Table } from '../../components/ui/Table.tsx';
import { type RejectionRecord, getLocalDb } from '../../db/dexie.ts';
import { draftValuesEqual } from '../../drafts/draftValues.ts';
import { useFlashState } from '../../hooks/useFlashState.ts';
import { useToasts } from '../../lib/toast.tsx';
import { enqueueRemoveGroupGear } from '../../sync/groupGear.ts';
import type { TablePreferences } from '../characters/sections/tablePreferences.ts';
import {
  creationToggleLabel,
  useSheetCreationDraft,
} from '../characters/sections/useSheetCreationDraft.ts';
import { SortableHeader } from '../characters/sections/useSortableCharacterRows.tsx';
import type { CampaignSummary } from '../characters/useCharacterAccess.ts';
import {
  AddGroupGearDialog,
  GROUP_GEAR_CREATION_DEFAULTS,
  describeGroupGearDraft,
} from './AddGroupGearDialog.tsx';
import { GroupGearEntryRows } from './GroupGearRow.tsx';
import { TakeGroupGearDialog } from './TakeGroupGearDialog.tsx';
import { groupGearTablePreferences } from './groupGearPreferences.ts';
import { GROUP_GEAR_CREATION_KIND } from './groupGearRoute.ts';
import {
  type GroupGearSort,
  flattenContentTree,
  groupGearComparator,
  groupGearContentTree,
  groupGearFilterValues,
  groupGearPoolTotals,
  groupGearSearch,
} from './groupGearTree.ts';
import { useTakeCharacters } from './useTakeCharacters.ts';

/** Contents named in the removal confirmation before the rest fold away. */
const REMOVE_PREVIEW_COUNT = 5;

export interface GroupGearPanelProps {
  campaignId: string;
  /** Campaign members may change the pool; guest previews only read it. */
  canEdit: boolean;
  viewerId: string | null;
  enforceLegalityClass?: boolean | undefined;
  campaign: Pick<CampaignSummary, 'ownerId' | 'viewerRole' | 'allowGmCharacterEditing'>;
  members: readonly CampaignMemberOut[] | undefined;
  /** The sheet that linked here, preferred as the Take destination. */
  preferredCharacterId: string | null;
}

export function GroupGearPanel({
  campaignId,
  canEdit,
  viewerId,
  enforceLegalityClass = true,
  campaign,
  members,
  preferredCharacterId,
}: GroupGearPanelProps) {
  const toasts = useToasts();
  const navigate = useNavigate();
  const location = useLocation();
  const reviewId = (location.state as { reviewGroupGearTake?: string } | null)?.reviewGroupGearTake;
  const collectionFlash = useFlashState(
    undefined,
    undefined,
    `campaign_shared_item:${campaignId}:`,
  );
  const headingId = useId();
  const listId = useId();
  const headingRef = useRef<HTMLHeadingElement>(null);
  const panelRef = useRef<HTMLElement>(null);
  const entries = useLiveQuery(
    () => getLocalDb().campaignSharedItems.where('campaignId').equals(campaignId).toArray(),
    [campaignId],
  );
  const takeCharacters = useTakeCharacters({ campaignId, viewerId, campaign, members });
  const canTake = canEdit && (takeCharacters?.length ?? 0) > 0;

  const [query, setQuery] = useState('');
  const [shown, setShown] = useState(0);
  const [sort, setSort] = useState(() => groupGearTablePreferences.read(campaignId));
  const [sortSaveFailed, setSortSaveFailed] = useState(false);
  function sortBy(next: GroupGearSort) {
    const preferences: TablePreferences<GroupGearSort> = {
      order: [],
      sort: next,
      descending: sort.sort === next ? !sort.descending : false,
    };
    setSort(preferences);
    setSortSaveFailed(!groupGearTablePreferences.save(campaignId, preferences));
  }

  const [addOpen, setAddOpen] = useState(false);
  const creation = useSheetCreationDraft({
    collection: 'group_gear',
    kind: GROUP_GEAR_CREATION_KIND,
    characterId: null,
    campaignId,
    enabled: canEdit,
    defaults: GROUP_GEAR_CREATION_DEFAULTS,
    describe: describeGroupGearDraft,
    onDiscarded: () => setAddOpen(false),
  });

  const [taking, setTaking] = useState<{
    entry: SharedGearOut;
    trigger: HTMLElement | null;
    review?: RejectionRecord['takeReview'];
    reviewId?: string;
  } | null>(null);
  const currentTakeEntry = taking
    ? entries?.find((entry) => entry.id === taking.entry.id)
    : undefined;
  const destinationsReady = takeCharacters !== undefined;
  // The toast only sends an operation id through history. Resolve it against
  // this account's journal and the live pool, never the pre-rollback stock.
  useEffect(() => {
    if (!reviewId || !entries || !destinationsReady || !viewerId) return;
    let cancelled = false;
    async function reviewTake(id: string, pool: SharedGearOut[]) {
      let record: RejectionRecord | undefined;
      try {
        record = await getLocalDb().rejectionToasts.get(id);
      } catch (error) {
        if (cancelled) return;
        toasts.push(
          `Couldn't load the take request — ${error instanceof Error ? error.message : 'please try again'}`,
          { kind: 'error', persistent: true },
        );
        return;
      }
      if (cancelled) return;
      void navigate(location.pathname, { replace: true });
      if (
        !canEdit ||
        !record?.takeReview ||
        record.redacted ||
        record.userId !== viewerId ||
        record.parentId !== campaignId
      )
        return;
      const entry = pool.find((item) => item.id === record.entityId);
      if (!entry) {
        headingRef.current?.focus();
        toasts.push(
          `You requested ${record.takeReview.quantity}. This item is no longer in group gear.`,
          { kind: 'error', persistent: true },
        );
        return;
      }
      setTaking({ entry, trigger: null, review: record.takeReview, reviewId: id });
    }
    void reviewTake(reviewId, entries);
    return () => {
      cancelled = true;
    };
  }, [
    reviewId,
    entries,
    destinationsReady,
    viewerId,
    canEdit,
    campaignId,
    navigate,
    location.pathname,
    toasts,
  ]);

  const [removing, setRemoving] = useState<SharedGearOut | null>(null);
  const [removalChanged, setRemovalChanged] = useState(0);
  const [removalPending, setRemovalPending] = useState(false);
  const [removeListExpanded, setRemoveListExpanded] = useState(false);
  // After a row leaves the pool, focus moves to the next row or the heading.
  const [focusAfter, setFocusAfter] = useState<{ goneId: string; nextId: string | null } | null>(
    null,
  );

  const ordered = useMemo(
    () => [...(entries ?? [])].sort(groupGearComparator(sort.sort, sort.descending)),
    [entries, sort],
  );
  const searches = useMemo(
    () => new Map(ordered.map((entry) => [entry.id, groupGearSearch(entry, query)])),
    [ordered, query],
  );
  const matching = ordered.filter((entry) => searches.get(entry.id)?.matches);
  const searchActive = query.trim() !== '';
  const totals = useMemo(() => groupGearPoolTotals(entries ?? []), [entries]);

  useEffect(() => {
    if (!focusAfter || !entries || entries.some((entry) => entry.id === focusAfter.goneId)) return;
    const next = focusAfter.nextId
      ? panelRef.current?.querySelector<HTMLElement>(
          `[data-group-gear-entry-id="${focusAfter.nextId}"] .group-gear-name`,
        )
      : null;
    (next ?? headingRef.current)?.focus();
    setFocusAfter(null);
  }, [entries, focusAfter]);

  function leaving(entry: SharedGearOut) {
    const index = matching.findIndex((candidate) => candidate.id === entry.id);
    const next = matching[index + 1] ?? matching[index - 1] ?? null;
    setFocusAfter({ goneId: entry.id, nextId: next?.id ?? null });
  }

  function refreshRemoval(entry: SharedGearOut, current: SharedGearOut | undefined) {
    if (!current || current.campaignId !== campaignId || draftValuesEqual(current, entry))
      return false;
    setRemoving(current);
    setRemoveListExpanded(false);
    setRemovalChanged((version) => version + 1);
    return true;
  }

  async function remove(entry: SharedGearOut) {
    if (
      removalPending ||
      refreshRemoval(
        entry,
        entries?.find((row) => row.id === entry.id),
      )
    )
      return;
    setRemovalPending(true);
    try {
      await enqueueRemoveGroupGear({ campaignId, entryId: entry.id, reviewed: entry });
      setRemoving(null);
      leaving(entry);
      toasts.push(`Removed ${sharedGearLabel(entry.name, entry.quantity)} from group gear.`, {
        kind: 'success',
      });
    } catch (error) {
      // A write can win the race after the live query, inside the enqueue transaction.
      if (
        error instanceof SharedGearTransferError &&
        refreshRemoval(entry, await getLocalDb().campaignSharedItems.get(entry.id))
      )
        return;
      setRemoving(null);
      toasts.push(
        `Couldn't remove ${entry.name} — ${error instanceof Error ? error.message : 'please try again'}`,
        { kind: 'error' },
      );
    } finally {
      setRemovalPending(false);
    }
  }

  const removingContents = removing
    ? flattenContentTree(groupGearContentTree(removing.details))
    : [];
  const removingCount = removingContents.length;

  return (
    <section
      ref={panelRef}
      aria-labelledby={headingId}
      className="card overflow-visible rounded-2xl border border-base-300/60 bg-base-100"
    >
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-base-300/60 px-3 py-3 sm:px-5">
        <h2
          id={headingId}
          ref={headingRef}
          tabIndex={-1}
          className="field-rollback-flash font-display text-2xl font-semibold"
          {...collectionFlash.flashProps}
        >
          Group gear
        </h2>
        {canEdit && (
          <button type="button" className="btn btn-sm btn-primary" onClick={() => setAddOpen(true)}>
            {creation.draft.dirty ? creationToggleLabel(false, true, 'item') : 'Add item'}
          </button>
        )}
      </div>

      {entries === undefined ? (
        <p className="p-6 text-sm text-base-content/60">Loading group gear…</p>
      ) : entries.length === 0 ? (
        <p className="p-8 text-center text-sm text-base-content/60">No group gear yet.</p>
      ) : (
        <>
          <div className="flex flex-wrap items-center gap-2 border-b border-base-300/60 px-3 py-2 sm:px-5">
            <input
              type="search"
              className="input input-bordered input-sm min-w-32 flex-1 sm:max-w-xs"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder="Filter item names…"
              aria-label="Filter group gear"
              aria-controls={listId}
            />
            {searchActive && (
              <button type="button" className="btn btn-ghost btn-xs" onClick={() => setQuery('')}>
                Clear
              </button>
            )}
            <output className="text-xs text-muted" aria-live="polite">
              {shown} of {entries.length}
            </output>
          </div>
          {canEdit && takeCharacters?.length === 0 && (
            <p className="px-3 pt-3 text-sm text-base-content/70 sm:px-5">
              You need a character you can edit in this campaign to take gear.
            </p>
          )}
          {sortSaveFailed && (
            <output className="block px-3 pt-2 text-xs text-warning sm:px-5">
              This browser could not save the group gear sort. It will reset when you leave this
              page.
            </output>
          )}
          <div className="px-0 py-2 sm:px-5 sm:py-4">
            <div className="overflow-x-auto rounded-xl border border-base-300/60">
              <Table
                id={listId}
                preferenceKey={`${campaignId}:group-gear`}
                filterRows={ordered.map(groupGearFilterValues)}
                searchRows={matching.map(groupGearFilterValues)}
                onMatchCountChange={setShown}
                aria-label="Group gear"
                className="table table-zebra inventory-table group-gear-table"
              >
                <thead>
                  <tr className="text-base-content/50 text-[10px] uppercase tracking-wider">
                    <SortableHeader<GroupGearSort>
                      label="Item"
                      filterLabel="Item type"
                      sort="item"
                      preferences={sort}
                      onSort={sortBy}
                    />
                    <SortableHeader<GroupGearSort>
                      label="Qty"
                      sort="qty"
                      rangeStep={1}
                      preferences={sort}
                      onSort={sortBy}
                      headerClassName="text-right"
                    />
                    <SortableHeader<GroupGearSort>
                      label="Wt (lb)"
                      shortLabel="Wt"
                      sort="wt"
                      rangeStep={0.1}
                      preferences={sort}
                      onSort={sortBy}
                      headerClassName="text-right"
                    />
                    <SortableHeader<GroupGearSort>
                      label="Value ($)"
                      shortLabel="$"
                      sort="value"
                      rangeStep={1}
                      preferences={sort}
                      onSort={sortBy}
                      headerClassName="text-right"
                    />
                    <th scope="col">
                      <span className="sr-only">Actions</span>
                    </th>
                  </tr>
                </thead>
                {ordered.map((entry) => {
                  const search = searches.get(entry.id);
                  return (
                    <GroupGearEntryRows
                      key={entry.id}
                      entry={entry}
                      campaignId={campaignId}
                      canEdit={canEdit}
                      canTake={canTake}
                      enforceLegalityClass={enforceLegalityClass}
                      hidden={!search?.matches}
                      revealKeys={search?.revealKeys ?? new Set()}
                      onTake={(target, trigger) => setTaking({ entry: target, trigger })}
                      onRemove={(target) => {
                        setRemovalChanged(0);
                        setRemoveListExpanded(false);
                        setRemoving(target);
                      }}
                    />
                  );
                })}
              </Table>
              {searchActive && matching.length === 0 && (
                <output className="block px-3 py-4 text-sm text-base-content/60">
                  No items match the search.
                </output>
              )}
            </div>
          </div>
        </>
      )}

      {entries !== undefined && entries.length > 0 && (
        <div className="flex flex-wrap items-baseline justify-between gap-x-6 gap-y-1 border-t border-base-300/60 px-3 py-3 text-sm sm:px-5">
          <span className="num">
            Total weight:{' '}
            <span className="font-semibold">{formatEquipmentNumber(totals.weightLbs)} lb</span>
          </span>
          <span className="num">
            Total value:{' '}
            <span className="font-semibold">${formatEquipmentNumber(totals.value)}</span>
          </span>
        </div>
      )}

      {canEdit && (
        <AddGroupGearDialog
          campaignId={campaignId}
          open={addOpen}
          onClose={() => setAddOpen(false)}
          creation={creation}
        />
      )}
      {creation.discardDialog}

      {canEdit && taking?.entry.campaignId === campaignId && takeCharacters && (
        <TakeGroupGearDialog
          key={taking.reviewId ?? taking.entry.id}
          campaignId={campaignId}
          entry={taking.entry}
          current={currentTakeEntry}
          review={taking.review}
          characters={takeCharacters}
          preferredCharacterId={preferredCharacterId}
          onClose={(emptied) => {
            const { entry, trigger } = taking;
            setTaking(null);
            if (emptied) leaving(entry);
            else (trigger?.isConnected ? trigger : headingRef.current)?.focus();
          }}
        />
      )}

      <ConfirmDialog
        key={removalChanged}
        open={canEdit && removing?.campaignId === campaignId}
        pending={removalPending}
        pendingLabel="Removing…"
        title={removing ? `Remove ${removing.name} from group gear?` : ''}
        confirmLabel="Remove"
        tone="error"
        onConfirm={() => {
          if (removing) void remove(removing);
        }}
        onCancel={() => setRemoving(null)}
      >
        {removing && (
          <div className="grid gap-2">
            {removalChanged > 0 && (
              <p role="alert" className="text-error">
                This item changed. Review it before removing it.
              </p>
            )}
            <p>
              This removes {sharedGearLabel(removing.name, removing.quantity)}
              {removingCount > 0 &&
                ` and its ${removingCount} contained ${removingCount === 1 ? 'item' : 'items'}`}
              . This can’t be undone.
            </p>
            {removingCount > 0 && (
              <div>
                <ul
                  id={`${listId}-remove`}
                  className="list-disc pl-5"
                  aria-label="Contents removed"
                >
                  {(removeListExpanded
                    ? removingContents
                    : removingContents.slice(0, REMOVE_PREVIEW_COUNT)
                  ).map((node) => (
                    <li key={node.content.key}>
                      {node.content.name}
                      {node.content.quantity !== 1 && (
                        <span className="num"> ×{node.content.quantity}</span>
                      )}
                    </li>
                  ))}
                </ul>
                {removingCount > REMOVE_PREVIEW_COUNT && (
                  <button
                    type="button"
                    className="btn btn-ghost btn-xs mt-1"
                    aria-expanded={removeListExpanded}
                    aria-controls={`${listId}-remove`}
                    onClick={() => setRemoveListExpanded((expanded) => !expanded)}
                  >
                    {removeListExpanded
                      ? 'Show fewer'
                      : `Show ${removingCount - REMOVE_PREVIEW_COUNT} more`}
                  </button>
                )}
              </div>
            )}
          </div>
        )}
      </ConfirmDialog>
    </section>
  );
}
