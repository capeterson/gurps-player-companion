import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  type FormEvent,
  type ReactNode,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { useLocation } from 'react-router-dom';
import type {
  AdventureLogCreate,
  AdventureLogOut,
  AdventureLogUpdate,
} from '../../../shared/schemas/adventureLog.ts';
import type { CampaignOut } from '../../../shared/schemas/campaign.ts';
import { Markdown } from '../../components/markdown/Markdown.tsx';
import { RichTextEditor } from '../../components/markdown/RichTextEditor.tsx';
import { ConfirmDialog } from '../../components/ui/ConfirmDialog.tsx';
import { InfoTooltip } from '../../components/ui/InfoTooltip.tsx';
import { QueryReadError } from '../../components/ui/QueryReadError.tsx';
import {
  DraftConflictReview,
  DraftResumeButton,
  DraftStatus,
  draftAccentClass,
  useDiscardDraftConfirmation,
} from '../../drafts/DraftUi.tsx';
import { readDraftSession } from '../../drafts/draftSession.ts';
import {
  type DraftScope,
  discardStoredDraft,
  useDraftEntityIds,
  useDraftSummaries,
  useHasDraft,
  useWorkingDraft,
} from '../../drafts/index.ts';
import { ApiError, api } from '../../lib/api.ts';
import { useIsGuestSession } from '../../lib/guestSession.ts';
import { getSyncOrchestrator } from '../../sync/orchestrator.ts';
import {
  type CharacterRosterListItem,
  useCampaignCharactersList,
  useCharactersList,
} from '../characters/useCharacterDetail.ts';

type FilterKind = 'all' | 'shared' | 'private';

/** Working-draft family for adventure log entries (creation and edits). */
export const LOG_DRAFT_KIND = 'adventure_log.entry';
const CREATION_KEY = 'new';

/** Element id of an entry card; notification links target `#entry-<id>`. */
export const logEntryAnchorId = (entryId: string) => `entry-${entryId}`;
const ENTRY_HASH = /^#entry-([A-Za-z0-9-]+)$/;

/** The editable form values; each top-level key merges and conflicts independently. */
type LogDraft = {
  sessionDate: string;
  sessionNumber: number | null;
  title: string;
  location: string;
  body: string;
  visibility: AdventureLogCreate['visibility'];
  characterId: string | null;
  pointsGained: number | null;
  awardCharacterIds: string[] | null;
};

type EditorState =
  | { kind: 'hidden' }
  | { kind: 'create' }
  | { kind: 'edit'; entryId: string; carry?: Partial<LogDraft> };

function creationScope(campaignId: string): DraftScope {
  return {
    campaignId,
    characterId: null,
    kind: LOG_DRAFT_KIND,
    target: { creationKey: CREATION_KEY },
  };
}

function entryScope(campaignId: string, entryId: string): DraftScope {
  return { campaignId, characterId: null, kind: LOG_DRAFT_KIND, target: { entityId: entryId } };
}

/** Today as 'YYYY-MM-DD' in the user's local calendar. `toISOString()`
 * is UTC, which during local evening hours pushes the default forward
 * a day in U.S. time zones — assemble from local date parts instead. */
function todayIso(): string {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

/** Render a 'YYYY-MM-DD' session date as a friendly local string.
 * Parsing as `new Date('YYYY-MM-DDT00:00:00Z')` would shift the day
 * for west-of-UTC users (May 5 entry shows as May 4); construct the
 * Date from numeric parts so it lives at local midnight on the right
 * calendar day regardless of zone. */
function formatDate(iso: string): string {
  const parts = iso.split('-').map(Number);
  const [y, m, d] = parts;
  if (parts.length !== 3 || !y || !m || !d) return iso;
  const date = new Date(y, m - 1, d);
  if (Number.isNaN(date.getTime())) return iso;
  return date.toLocaleDateString(undefined, {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
  });
}

function emptyDraft(sessionDate: string, sessionNumber: number | null): LogDraft {
  return {
    sessionDate,
    sessionNumber,
    title: '',
    location: '',
    body: '',
    visibility: 'campaign',
    characterId: null,
    pointsGained: null,
    awardCharacterIds: null,
  };
}

/** The first campaign session is zero; after that, suggest one beyond the
 * greatest posted session number. Null-numbered notes do not affect the
 * sequence, and the suggestion remains fully editable in the form. */
export function nextSessionNumber(entries: readonly AdventureLogOut[]): number {
  return (
    entries.reduce(
      (greatest, entry) =>
        entry.sessionNumber === null ? greatest : Math.max(greatest, entry.sessionNumber),
      -1,
    ) + 1
  );
}

function pointsForEntry(entry: AdventureLogOut): number | null {
  if (entry.pointsGained != null) return entry.pointsGained;
  const first = entry.xpAwards[0];
  return first &&
    first.amount >= 0 &&
    entry.xpAwards.every((award) => award.amount === first.amount)
    ? first.amount
    : null;
}

function draftFromEntry(entry: AdventureLogOut): LogDraft {
  return {
    sessionDate: entry.sessionDate,
    sessionNumber: entry.sessionNumber,
    title: entry.title,
    location: entry.location ?? '',
    body: entry.body,
    visibility: entry.visibility,
    characterId: entry.characterId ?? null,
    pointsGained: pointsForEntry(entry),
    awardCharacterIds: [...new Set(entry.xpAwards.map((award) => award.characterId))],
  };
}

/** Explicit null (not undefined) so an emptied box clears the stored value on PATCH. */
const optionalText = (value: string) => (value.trim() === '' ? null : value.trim());

function createPayload(values: LogDraft): AdventureLogCreate {
  return {
    ...values,
    title: values.title.trim(),
    location: optionalText(values.location),
    xpAwards: [],
  };
}

/** PATCH body for an edited entry, leaving untouched attachments and awards alone. */
function editPatch(values: LogDraft, original: AdventureLogOut): AdventureLogUpdate {
  const originalDraft = draftFromEntry(original);
  const unchangedAwards =
    values.pointsGained === originalDraft.pointsGained &&
    JSON.stringify(values.awardCharacterIds) === JSON.stringify(originalDraft.awardCharacterIds);
  return {
    ...values,
    ...(values.characterId === (original.characterId ?? null) &&
    values.visibility === original.visibility
      ? { characterId: undefined, visibility: undefined }
      : {}),
    title: values.title.trim(),
    location: optionalText(values.location),
    // Leave historical concrete awards alone for ordinary text edits,
    // including legacy entries with duplicate recipient rows.
    xpAwards: undefined,
    ...(unchangedAwards ? { pointsGained: undefined, awardCharacterIds: undefined } : {}),
    // Heterogeneous legacy awards have no single amount to display; keep
    // their concrete list when the optional amount is left blank.
    ...(values.pointsGained == null && pointsForEntry(original) === null
      ? { pointsGained: undefined }
      : {}),
  };
}

/** Fields typed after `submitted` was sent (carried onto the created entry). */
function laterEdits(submitted: LogDraft, newest: LogDraft): Partial<LogDraft> {
  const changes: Record<string, unknown> = {};
  for (const key of Object.keys(newest) as (keyof LogDraft)[]) {
    if (JSON.stringify(newest[key]) !== JSON.stringify(submitted[key])) changes[key] = newest[key];
  }
  return changes as Partial<LogDraft>;
}

/** Keep the current filter when it includes `entry`; otherwise show all entries. */
function filterIncluding(current: FilterKind, entry: AdventureLogOut): FilterKind {
  return current === 'all' || (current === 'shared') === (entry.visibility === 'campaign')
    ? current
    : 'all';
}

const FIELD_LABELS: Record<keyof LogDraft, string> = {
  sessionDate: 'Date',
  sessionNumber: 'Session number',
  title: 'Title',
  location: 'Location',
  body: 'Body',
  visibility: 'Visible to',
  characterId: 'Visible to',
  pointsGained: 'Points gained',
  awardCharacterIds: 'Point recipients',
};

/** Adventure log for the campaign mounted at /campaigns/:id/log. */
export function LogPage({ campaignId }: { campaignId: string }) {
  const guest = useIsGuestSession();
  const qc = useQueryClient();
  const location = useLocation();
  const logKey = useMemo(() => ['campaigns', campaignId, 'log'] as const, [campaignId]);

  const entries = useQuery({
    queryKey: logKey,
    queryFn: () => api<AdventureLogOut[]>(`/campaigns/${campaignId}/log`),
  });

  // Current user + campaign metadata — used to decide which entries
  // the viewer may edit/delete (author or campaign owner).
  const me = useQuery({
    queryKey: ['auth', 'me'],
    queryFn: () => api<{ id: string }>('/auth/me'),
  });
  const campaignQuery = useQuery({
    queryKey: ['campaigns', campaignId],
    queryFn: () => api<CampaignOut>(`/campaigns/${campaignId}`),
  });

  const characters = useCharactersList();
  const ownedCharacters = useMemo(
    () => (characters ?? []).filter((character) => character.ownerId === me.data?.id),
    [characters, me.data?.id],
  );
  const roster = useCampaignCharactersList(campaignId);
  const isOwner = me.data !== undefined && campaignQuery.data?.ownerId === me.data.id;
  const [filter, setFilter] = useState<FilterKind>('all');
  const [editor, setEditor] = useState<EditorState>({ kind: 'hidden' });
  const [entryToDelete, setEntryToDelete] = useState<AdventureLogOut | null>(null);
  const [today] = useState(todayIso);

  const createScope = useMemo(() => creationScope(campaignId), [campaignId]);
  const hasCreationDraft = useHasDraft(guest ? null : createScope) === true;
  const draftEntryIds = useDraftEntityIds({ campaignId, kind: LOG_DRAFT_KIND });
  const logDrafts = useDraftSummaries({ campaignId, kind: LOG_DRAFT_KIND });

  // Close the editor when the campaign changes. Its draft stays stored for
  // that campaign and can be resumed there.
  useEffect(() => {
    void campaignId;
    setEditor({ kind: 'hidden' });
    setEntryToDelete(null);
  }, [campaignId]);

  /** Show a saved entry immediately, then reconcile with the server list. */
  const afterSave = useCallback(
    (saved: AdventureLogOut | undefined) => {
      if (saved?.id) {
        qc.setQueryData<AdventureLogOut[]>(logKey, (old) =>
          old
            ? old.some((entry) => entry.id === saved.id)
              ? old.map((entry) => (entry.id === saved.id ? saved : entry))
              : [saved, ...old]
            : old,
        );
      }
      void qc.invalidateQueries({ queryKey: logKey });
      void getSyncOrchestrator()
        .triggerCursorPull()
        .catch(() => undefined);
    },
    [qc, logKey],
  );

  const remove = useMutation({
    mutationFn: (entryId: string) =>
      api<void>(`/campaigns/${campaignId}/log/${entryId}`, { method: 'DELETE' }),
    onSuccess: (_, entryId) => {
      setEntryToDelete(null);
      // Deleting the entry abandons any unsaved edits to it as well.
      const session = readDraftSession();
      if (session.accountId && !session.guest) {
        void discardStoredDraft(session.accountId, entryScope(campaignId, entryId)).catch(
          () => undefined,
        );
      }
      void qc.invalidateQueries({ queryKey: logKey });
      void getSyncOrchestrator()
        .triggerCursorPull()
        .catch(() => undefined);
    },
  });

  const counts = useMemo(() => {
    const all = entries.data ?? [];
    return {
      all: all.length,
      shared: all.filter((e) => e.visibility === 'campaign').length,
      private: all.filter((e) => e.visibility === 'private').length,
    };
  }, [entries.data]);

  const visible = useMemo(() => {
    const all = entries.data ?? [];
    if (filter === 'shared') return all.filter((e) => e.visibility === 'campaign');
    if (filter === 'private') return all.filter((e) => e.visibility === 'private');
    return all;
  }, [entries.data, filter]);

  // Defaults for a new entry. A stored creation draft merges onto these.
  const meId = me.data?.id;
  const ownerId = campaignQuery.data?.ownerId;
  const entryList = entries.data ?? (entries.isError ? [] : undefined);
  const createDefaults = useMemo<LogDraft | undefined>(() => {
    if (!entryList || !meId || !ownerId) return undefined;
    const next = emptyDraft(today, nextSessionNumber(entryList));
    if (ownerId !== meId) {
      if (!roster) return undefined;
      next.awardCharacterIds = roster
        .filter((character) => character.ownerId === meId)
        .map((character) => character.id);
    }
    return next;
  }, [entryList, meId, ownerId, roster, today]);

  // Stored edits whose entry is no longer in this log (deleted or hidden).
  const orphanDrafts = useMemo(() => {
    if (!entries.data || !logDrafts) return [];
    const ids = new Set(entries.data.map((entry) => entry.id));
    return logDrafts.filter((summary) => summary.entityId && !ids.has(summary.entityId));
  }, [entries.data, logDrafts]);

  // Notification links (`#entry-<id>`) reveal and focus the requested entry.
  const [revealId, setRevealId] = useState<string | null>(null);
  const [linkUnavailable, setLinkUnavailable] = useState(false);
  const handledLink = useRef<string | null>(null);
  useEffect(() => {
    const match = ENTRY_HASH.exec(location.hash);
    if (!match?.[1] || !entries.data) return;
    const linkKey = `${location.key}${location.hash}`;
    if (handledLink.current === linkKey) return;
    handledLink.current = linkKey;
    const target = entries.data.find((entry) => entry.id === match[1]);
    setLinkUnavailable(!target);
    if (!target) return;
    setFilter((current) => filterIncluding(current, target));
    setRevealId(target.id);
  }, [location.hash, location.key, entries.data]);
  useEffect(() => {
    if (!revealId) return;
    const element = document.getElementById(logEntryAnchorId(revealId));
    if (!element) return;
    element.scrollIntoView?.({ block: 'start' });
    element.focus({ preventScroll: true });
    setRevealId(null);
  });

  const canModify = (entry: AdventureLogOut): boolean => {
    if (!meId) return false;
    if (entry.authorId === meId) return true;
    return ownerId === meId;
  };

  const closeEditor = useCallback(() => setEditor({ kind: 'hidden' }), []);
  // Carried edits apply once; a remounted editor must not replay them over newer typing.
  const clearCarry = useCallback(
    () =>
      setEditor((current) =>
        current.kind === 'edit' && current.carry
          ? { kind: 'edit', entryId: current.entryId }
          : current,
      ),
    [],
  );

  const deleting = remove.isPending
    ? (entries.data?.find((e) => e.id === (remove.variables ?? ''))?.id ?? null)
    : null;

  const characterName = (id: string) =>
    characters?.find((character) => character.id === id)?.name ??
    roster?.find((character) => character.id === id)?.name ??
    'Character unavailable';

  const editorProps = {
    campaignId,
    isOwner,
    meId,
    ownedCharacters,
    roster,
    characterName,
    onClose: closeEditor,
    onSaved: afterSave,
  };

  return (
    <div className="mx-auto flex max-w-3xl flex-col gap-5">
      <header className="flex min-h-8 flex-wrap items-end justify-between gap-3">
        <h2 className="font-display text-xl font-semibold leading-none">Adventure Log</h2>
        <div className="flex items-center gap-2">
          {editor.kind === 'hidden' && !guest ? (
            <button
              type="button"
              className="btn btn-primary btn-sm"
              disabled={createDefaults === undefined}
              onClick={() => setEditor({ kind: 'create' })}
            >
              {hasCreationDraft ? 'Resume draft' : '+ New entry'}
            </button>
          ) : null}
        </div>
      </header>

      <div className="flex flex-wrap gap-2">
        <button
          type="button"
          onClick={() => setFilter('all')}
          disabled={editor.kind === 'edit'}
          className={`chip ${filter === 'all' ? 'on' : ''}`}
        >
          All <span className="num text-dim ml-1">{entries.data ? counts.all : '—'}</span>
        </button>
        <button
          type="button"
          onClick={() => setFilter('shared')}
          disabled={editor.kind === 'edit'}
          className={`chip ${filter === 'shared' ? 'on' : ''}`}
        >
          Shared <span className="num text-dim ml-1">{entries.data ? counts.shared : '—'}</span>
        </button>
        <button
          type="button"
          onClick={() => setFilter('private')}
          disabled={editor.kind === 'edit'}
          className={`chip ${filter === 'private' ? 'on' : ''}`}
        >
          Private <span className="num text-dim ml-1">{entries.data ? counts.private : '—'}</span>
        </button>
      </div>

      {linkUnavailable && (
        <output className="alert text-sm">
          The linked adventure log entry is no longer available to you.
        </output>
      )}

      {orphanDrafts.map((summary) => (
        <OrphanLogDraft
          key={summary.id}
          campaignId={campaignId}
          entryId={summary.entityId as string}
          label={summary.label}
        />
      ))}

      {editor.kind === 'create' && (
        <LogEntryEditor
          {...editorProps}
          mode="create"
          entry={null}
          latest={createDefaults}
          onCreatedWithEdits={(created, carry) => {
            // The filter chips lock while editing, so keep the new entry's editor in view.
            setFilter((current) => filterIncluding(current, created));
            setEditor({ kind: 'edit', entryId: created.id, carry });
          }}
        />
      )}

      {entries.isLoading && <p className="text-muted">Loading log…</p>}
      {entries.isError && (
        <QueryReadError
          label="adventure log"
          error={entries.error}
          onRetry={() => void entries.refetch()}
        />
      )}

      {visible.length === 0 && entries.isFetched && !entries.isError && (
        <p className="text-center text-muted">No entries yet for this filter.</p>
      )}

      <div className="flex flex-col gap-4">
        {visible.map((entry) => {
          const modifiable = canModify(entry);
          const isEditing = editor.kind === 'edit' && editor.entryId === entry.id;
          // Legacy snapshots can contain repeated recipients; show their total credit once.
          const awards = new Map<string, number>();
          for (const award of entry.xpAwards) {
            awards.set(award.characterId, (awards.get(award.characterId) ?? 0) + award.amount);
          }
          const amounts = [...awards.values()];
          const points =
            entry.pointsGained ??
            (amounts.length > 0 && amounts.every((amount) => amount === amounts[0])
              ? amounts[0]
              : null);
          const totalPoints = amounts.reduce((total, amount) => total + amount, 0);
          // One editor at a time: row actions show only while no editor is open,
          // so a second editor never competes with the open one.
          const canShowRowActions = modifiable && editor.kind === 'hidden';
          const headingId = `${logEntryAnchorId(entry.id)}-title`;
          return (
            <article
              key={entry.id}
              id={logEntryAnchorId(entry.id)}
              tabIndex={-1}
              aria-labelledby={isEditing ? undefined : headingId}
              className="card scroll-mt-24 p-card focus:outline-none focus-visible:ring-2 focus-visible:ring-primary"
            >
              {isEditing ? (
                <LogEntryEditor
                  {...editorProps}
                  mode="edit"
                  entry={entry}
                  latest={undefined}
                  carry={editor.carry}
                  onCarryApplied={clearCarry}
                />
              ) : (
                <>
                  <div className="mb-1 flex min-h-6 flex-wrap items-baseline justify-between gap-3">
                    <span className="num min-w-0 max-w-full text-xs uppercase tracking-widest text-dim [overflow-wrap:anywhere]">
                      {formatDate(entry.sessionDate)}
                      {entry.sessionNumber !== null && (
                        <span> · Session {entry.sessionNumber}</span>
                      )}
                      <span className="ml-2 normal-case tracking-normal text-muted">
                        by <span className="text-base-content">{entry.authorDisplayName}</span>
                      </span>
                    </span>
                    <div className="flex min-w-0 max-w-full flex-wrap items-center gap-2">
                      {entry.visibility === 'private' && (
                        <span className="chip max-w-full whitespace-normal text-[10px] [overflow-wrap:anywhere]">
                          private
                          {entry.characterId ? ` · ${characterName(entry.characterId)}` : ''}
                        </span>
                      )}
                      {canShowRowActions && (
                        <>
                          <DraftResumeButton
                            hasDraft={draftEntryIds?.has(entry.id) ?? false}
                            label={entry.title}
                            onClick={() => setEditor({ kind: 'edit', entryId: entry.id })}
                          />
                          <button
                            type="button"
                            className="btn btn-ghost btn-xs text-error"
                            onClick={() => setEntryToDelete(entry)}
                            aria-label={`Delete ${entry.title}`}
                            disabled={deleting === entry.id}
                          >
                            {deleting === entry.id ? 'Deleting…' : 'Delete'}
                          </button>
                        </>
                      )}
                    </div>
                  </div>
                  <h3
                    id={headingId}
                    className="min-w-0 font-display text-2xl font-semibold leading-tight [overflow-wrap:anywhere]"
                  >
                    {entry.title}
                  </h3>
                  {(entry.pointsGained != null || entry.xpAwards.length > 0) && (
                    <div className="mt-2 text-sm text-secondary">
                      {points !== null
                        ? `${points} point${points === 1 ? '' : 's'} gained · `
                        : `Point awards: ${totalPoints} point${totalPoints === 1 ? '' : 's'} total · `}
                      <InfoTooltip
                        ariaLabel={`Characters awarded points for ${entry.title}`}
                        side="bottom"
                        scrollable
                        contentClassName="w-72 max-h-[calc(100dvh-1rem)] overflow-y-auto"
                        content={
                          awards.size === 0 ? (
                            'No characters received points.'
                          ) : (
                            <ul className="space-y-1">
                              {[...awards].map(([id, amount]) => (
                                <li key={id}>
                                  {characterName(id)} · {amount} point{amount === 1 ? '' : 's'}
                                </li>
                              ))}
                            </ul>
                          )
                        }
                      >
                        {awards.size} character{awards.size === 1 ? '' : 's'}
                      </InfoTooltip>
                    </div>
                  )}
                  {entry.location && (
                    <p className="mt-1 text-sm text-muted [overflow-wrap:anywhere]">
                      {entry.location}
                    </p>
                  )}
                  <div className="log-entry-body mt-3">
                    <Markdown source={entry.body} className="text-sm leading-relaxed" />
                  </div>
                </>
              )}
            </article>
          );
        })}
      </div>
      <ConfirmDialog
        open={entryToDelete !== null}
        title={`Delete ${entryToDelete?.title ?? 'entry'}?`}
        confirmLabel="Delete entry"
        tone="error"
        pending={remove.isPending}
        pendingLabel="Deleting…"
        onCancel={() => setEntryToDelete(null)}
        onConfirm={() => {
          if (entryToDelete && !remove.isPending) remove.mutate(entryToDelete.id);
        }}
      >
        This adventure log entry cannot be restored. Any points it awarded will be removed from the
        recipients’ point caps.
        {remove.isError && (
          <p className="alert alert-error mt-2">
            {remove.error instanceof Error ? remove.error.message : 'Delete failed'}
          </p>
        )}
      </ConfirmDialog>
    </div>
  );
}

interface LogEntryEditorProps {
  campaignId: string;
  mode: 'create' | 'edit';
  /** The saved entry being edited; null for a new entry. */
  entry: AdventureLogOut | null;
  /** Creation defaults; edits derive their saved values from `entry`. */
  latest: LogDraft | undefined;
  /** Edits typed while the entry was being created, applied once on open. */
  carry?: Partial<LogDraft> | undefined;
  /** The carried edits are now part of the entry's working draft. */
  onCarryApplied?: () => void;
  isOwner: boolean;
  meId: string | undefined;
  ownedCharacters: readonly { id: string; name: string }[];
  roster: readonly CharacterRosterListItem[] | undefined;
  characterName: (id: string) => string;
  onClose: () => void;
  onSaved: (saved: AdventureLogOut | undefined) => void;
  onCreatedWithEdits?: (created: AdventureLogOut, carry: Partial<LogDraft>) => void;
}

/** Explicit-save entry form backed by a durable working draft. */
function LogEntryEditor({
  campaignId,
  mode,
  entry,
  latest: createDefaults,
  carry,
  onCarryApplied,
  isOwner,
  meId,
  ownedCharacters,
  roster,
  characterName,
  onClose,
  onSaved,
  onCreatedWithEdits,
}: LogEntryEditorProps) {
  const entryId = entry?.id;
  const scope = useMemo(
    () => (entryId ? entryScope(campaignId, entryId) : creationScope(campaignId)),
    [campaignId, entryId],
  );
  const latest = useMemo(
    () => (mode === 'edit' ? (entry ? draftFromEntry(entry) : null) : createDefaults),
    [mode, entry, createDefaults],
  );
  const draft = useWorkingDraft<LogDraft>({
    scope,
    latest,
    label: mode === 'edit' && entry ? entry.title : 'new adventure log entry',
  });
  const values = draft.values;
  const valuesRef = useRef(values);
  valuesRef.current = values;
  const { requestDiscard, dialog: discardDialog } = useDiscardDraftConfirmation(draft, {
    onDiscarded: onClose,
  });
  const [saveError, setSaveError] = useState<string | null>(null);
  const [recipientDialog, setRecipientDialog] = useState(false);
  const [recipientSelection, setRecipientSelection] = useState<string[]>([]);

  // Apply edits carried over from an in-flight creation once the entry's
  // stored draft has loaded; they then persist as that entry's edit draft.
  useEffect(() => {
    if (!carry || draft.status === 'loading' || draft.status === 'inactive') return;
    draft.setValues(carry);
    onCarryApplied?.();
  }, [carry, draft, onCarryApplied]);

  const set = <K extends keyof LogDraft & string>(key: K, value: LogDraft[K]) =>
    draft.setField(key, value);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (!values || draft.saving || !values.title.trim()) return;
    setSaveError(null);
    const sent: { values?: LogDraft; created?: AdventureLogOut } = {};
    try {
      const result = await draft.commit(async (submitted) => {
        sent.values = submitted;
        if (mode === 'edit' && entry) {
          const updated = await api<AdventureLogOut>(`/campaigns/${campaignId}/log/${entry.id}`, {
            method: 'PATCH',
            body: editPatch(submitted, entry),
          });
          onSaved(updated);
        } else {
          sent.created = await api<AdventureLogOut>(`/campaigns/${campaignId}/log`, {
            method: 'POST',
            body: createPayload(submitted),
          });
          onSaved(sent.created);
        }
      });
      if (result === 'saved') onClose();
      else if (result === 'blocked_conflicts') {
        setSaveError('Choose which version to keep for each changed field, then save.');
      } else if (
        result === 'saved_with_newer_edits' &&
        mode === 'create' &&
        sent.created &&
        sent.values
      ) {
        // The entry exists now; continue the newer typing as an edit of it
        // so saving again cannot create a duplicate.
        const later = laterEdits(sent.values, valuesRef.current ?? sent.values);
        await draft.discard();
        onCreatedWithEdits?.(sent.created, later);
      }
    } catch (err) {
      setSaveError(err instanceof ApiError ? err.message : 'Save failed');
    }
  };

  const formatValue = (key: string, value: unknown): ReactNode => {
    if (key === 'characterId')
      return value ? `Only me — ${characterName(String(value))}` : 'Campaign members';
    if (key === 'visibility') return value === 'private' ? 'Only me' : 'Campaign members';
    if (key === 'awardCharacterIds')
      return Array.isArray(value)
        ? value.length === 0
          ? 'No characters'
          : value.map((id) => characterName(String(id))).join(', ')
        : 'All current campaign characters';
    if (value === null || value === undefined || value === '') return '—';
    return <span className="whitespace-pre-wrap [overflow-wrap:anywhere]">{String(value)}</span>;
  };

  const formLabel = mode === 'edit' ? 'Edit adventure log entry' : 'New adventure log entry';
  // Until carried edits apply, the form would show the created values
  // without the newer typing, so it stays in its loading state.
  if (!values || carry) {
    return (
      <div
        className={mode === 'create' ? 'card p-card text-muted' : 'text-muted'}
        aria-label={formLabel}
        aria-busy="true"
      >
        Loading…
      </div>
    );
  }

  return (
    <>
      <form
        className={`${mode === 'create' ? 'card space-y-4 p-card' : 'space-y-4 rounded-box'} ${draftAccentClass(draft.dirty)}`}
        aria-label={formLabel}
        onSubmit={(event) => void submit(event)}
      >
        <div className="grid gap-3 sm:grid-cols-[7rem_1fr_minmax(10rem,16rem)]">
          <label className="form-control">
            <span className="label-text">Date</span>
            <input
              type="date"
              className="input input-bordered"
              value={values.sessionDate}
              onChange={(e) => set('sessionDate', e.target.value)}
              required
            />
          </label>
          <label className="form-control">
            <span className="label-text">Title</span>
            <input
              type="text"
              className="input input-bordered"
              value={values.title}
              onChange={(e) => set('title', e.target.value)}
              placeholder="The Smuggler's Bargain"
              required
            />
          </label>
          <label className="form-control min-w-0">
            <span className="label-text">Visible to</span>
            <select
              className="select w-full min-w-0"
              value={
                values.characterId ?? (values.visibility === 'private' ? 'legacy-private' : '')
              }
              onChange={(e) =>
                draft.setValues({
                  characterId: e.target.value || null,
                  visibility: e.target.value ? 'private' : 'campaign',
                })
              }
            >
              <option value="">Campaign members</option>
              {values.visibility === 'private' && !values.characterId && (
                <option value="legacy-private" disabled>
                  Only me
                </option>
              )}
              {values.characterId &&
                !ownedCharacters.some((character) => character.id === values.characterId) && (
                  <option value={values.characterId} disabled>
                    Only me — character unavailable
                  </option>
                )}
              {ownedCharacters.map((character) => (
                <option key={character.id} value={character.id}>
                  Only me — {character.name}
                </option>
              ))}
            </select>
          </label>
        </div>

        <div className="grid gap-3 sm:grid-cols-[7rem_1fr]">
          <label className="form-control">
            <span className="label-text">Session #</span>
            <input
              type="number"
              min={0}
              className="input input-bordered"
              value={values.sessionNumber ?? ''}
              onChange={(e) =>
                set('sessionNumber', e.target.value === '' ? null : Number(e.target.value))
              }
              placeholder="13"
              aria-label="Session number"
            />
          </label>
          <label className="form-control">
            <span className="label-text">Location</span>
            <input
              type="text"
              className="input input-bordered"
              value={values.location}
              onChange={(e) => set('location', e.target.value)}
              placeholder="The Hollow Beneath Greymoor"
              aria-label="Location"
            />
          </label>
        </div>

        <div className="flex flex-wrap items-end gap-3">
          <label className="form-control w-40">
            <span className="label-text">Points gained (optional)</span>
            <input
              type="number"
              className="input input-bordered"
              min={0}
              max={1000}
              step={1}
              value={values.pointsGained ?? ''}
              onChange={(event) =>
                set('pointsGained', event.target.value === '' ? null : Number(event.target.value))
              }
            />
          </label>
          <div className="min-w-0 space-y-1">
            <p className="text-sm text-muted">
              {values.awardCharacterIds == null
                ? 'Applies to all current campaign characters'
                : `Applies to ${values.awardCharacterIds.length} selected character${values.awardCharacterIds.length === 1 ? '' : 's'}`}
            </p>
            <button
              type="button"
              className="btn btn-sm btn-outline"
              onClick={() => {
                setRecipientSelection(
                  values.awardCharacterIds ?? (roster ?? []).map((character) => character.id),
                );
                setRecipientDialog(true);
              }}
            >
              Choose characters
            </button>
          </div>
        </div>
        <p className="text-xs text-muted">
          Points increase each recipient’s character point cap. Editing or deleting an award adjusts
          that credit. The campaign’s starting point target stays the same.
        </p>

        <div className="form-control">
          <span className="label-text">Body</span>
          <RichTextEditor
            value={values.body}
            onChange={(md) => set('body', md)}
            aria-label="Body"
          />
        </div>

        {draft.conflicts.length > 0 && (
          <DraftConflictReview draft={draft} fieldLabels={FIELD_LABELS} formatValue={formatValue} />
        )}

        {saveError && (
          <p className="alert alert-error text-sm" role="alert">
            {saveError}
          </p>
        )}

        <div className="flex flex-wrap items-center justify-end gap-2">
          <DraftStatus draft={draft} />
          {draft.dirty && (
            <button type="button" className="btn btn-ghost" onClick={requestDiscard}>
              {mode === 'create' ? 'Discard draft' : 'Discard changes'}
            </button>
          )}
          <button
            type="button"
            className="btn btn-ghost"
            onClick={() => void draft.closeWhenStored(onClose)}
          >
            Close
          </button>
          <button
            type="submit"
            className="btn btn-primary"
            disabled={draft.saving || draft.conflicts.length > 0 || !values.title.trim()}
          >
            {draft.saving ? 'Saving…' : mode === 'edit' ? 'Save changes' : 'Save entry'}
          </button>
        </div>
      </form>
      {/* Dialogs hold their own method="dialog" forms, so they sit outside the entry form. */}
      {discardDialog}
      <ConfirmDialog
        open={recipientDialog}
        title="Apply points to characters"
        confirmLabel="Use selected characters"
        onCancel={() => setRecipientDialog(false)}
        onConfirm={() => {
          set('awardCharacterIds', recipientSelection);
          setRecipientDialog(false);
        }}
      >
        <div className="max-h-[50dvh] space-y-2 overflow-y-auto">
          {(roster ?? []).map((character) => (
            <label
              key={character.id}
              className="flex items-center gap-3 rounded-field bg-base-200 p-3"
            >
              <input
                type="checkbox"
                className="checkbox checkbox-sm"
                checked={recipientSelection.includes(character.id)}
                disabled={!isOwner && character.ownerId !== meId}
                onChange={(event) =>
                  setRecipientSelection((selected) =>
                    event.target.checked
                      ? [...selected, character.id]
                      : selected.filter((id) => id !== character.id),
                  )
                }
              />
              <span className="min-w-0 [overflow-wrap:anywhere]">{character.name}</span>
            </label>
          ))}
          {(roster ?? []).length === 0 && <p>No campaign characters yet.</p>}
        </div>
        {isOwner && (
          <button
            type="button"
            className="btn btn-ghost btn-sm mt-3"
            onClick={() => setRecipientSelection((roster ?? []).map((character) => character.id))}
          >
            Select all characters
          </button>
        )}
      </ConfirmDialog>
    </>
  );
}

/** A stored edit for an entry that is no longer in this log. */
function OrphanLogDraft({
  campaignId,
  entryId,
  label,
}: {
  campaignId: string;
  entryId: string;
  label: string;
}) {
  const scope = useMemo(() => entryScope(campaignId, entryId), [campaignId, entryId]);
  const draft = useWorkingDraft<LogDraft>({ scope, latest: null, label });
  const { requestDiscard, dialog } = useDiscardDraftConfirmation(draft);
  if (!draft.latestMissing) return null;
  return (
    <div className="alert flex flex-wrap items-center justify-between gap-3 text-sm">
      <output className="min-w-0 [overflow-wrap:anywhere]">
        Unsaved changes to “{label}” can’t be saved because the entry is no longer in this log.
      </output>
      <button type="button" className="btn btn-ghost btn-sm" onClick={requestDiscard}>
        Discard changes
      </button>
      {dialog}
    </div>
  );
}
