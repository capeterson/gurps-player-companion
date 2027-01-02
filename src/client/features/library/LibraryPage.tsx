/**
 * The campaign library: categories, a list, and one entry to read or edit. On
 * wide screens the entry sits beside its list; on narrow ones it is a screen of
 * its own with a way back to the same place in the list.
 *
 * `?section=`, `?q=`, `?open=` and `?edit=` make every state linkable. The
 * library is sync-backed (AGENTS.md S0): entries are read from Dexie and every
 * edit goes through the outbox, so it all works offline.
 */
import { useLiveQuery } from 'dexie-react-hooks';
import {
  type CSSProperties,
  useCallback,
  useDeferredValue,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { useSearchParams } from 'react-router-dom';
import type { PartLink } from '../../../shared/domain/entryText/clauses.ts';
import { citationLine } from '../../../shared/domain/entryText/common.ts';
import { maneuverVariantKeyFromName } from '../../../shared/domain/entryText/maneuvers.ts';
import type { LibraryGraph } from '../../../shared/domain/libraryGraph.ts';
import { canonicalLibraryKey } from '../../../shared/domain/libraryIdentity.ts';
import type { LibrarySectionKey } from '../../../shared/schemas/campaignLibrary.ts';
import { LIBRARY_CLASS_BY_SECTION } from '../../../shared/schemas/sync.ts';
import { AppIcon } from '../../components/ui/AppIcon.tsx';
import { ConfirmDialog } from '../../components/ui/ConfirmDialog.tsx';
import { getLocalDb } from '../../db/dexie.ts';
import { useDraftSession } from '../../drafts/draftSession.ts';
import { discardStoredDraft } from '../../drafts/draftStore.ts';
import { useDraftSummaries } from '../../drafts/useDraftIndicators.ts';
import { useAppHeaderBottom } from '../../hooks/useAppHeaderBottom.ts';
import { DRAFT_FIELD_CLASS } from '../../hooks/useDraftField.ts';
import { useFieldFlash } from '../../hooks/useFieldFlash.ts';
import { useMediaQuery } from '../../hooks/useMediaQuery.ts';
import { useRangeSelect } from '../../hooks/useRangeSelect.ts';
import { readActiveUser } from '../../sync/activeUser.ts';
import { makeFlashKey } from '../../sync/flashBus.ts';
import { ActionMenu, type MenuAction } from './ActionMenu.tsx';
import { type BulkAction, BulkReview } from './BulkReview.tsx';
import { EntryEditor, type EntryStart, type SavedEntry } from './EntryEditor.tsx';
import { EntryView } from './EntryView.tsx';
import { DraftMarker, LibraryList, groupRows } from './LibraryList.tsx';
import {
  STANDARD_MANEUVERS,
  StandardManeuverGroup,
  standardManeuvers,
} from './StandardManeuvers.tsx';
import {
  NAME,
  copyDraft,
  copyName,
  libraryDraftKind,
  libraryDraftScope,
  lineField,
  linesOf,
} from './entryDraft.ts';
import { planDelete } from './libraryBulk.ts';
import { libraryFormError } from './libraryFormErrors.ts';
import { librarySearchWords, matchesLibrarySearch } from './librarySearch.ts';
import { type LibraryRow, SECTION_ORDER, sectionInfo } from './librarySections.ts';
import { useEntryContext } from './useEntryContext.ts';
import { useLibraryGroupFolds } from './useLibraryGroupFolds.ts';
import {
  createLibraryEntry,
  deleteLibraryEntries,
  emptyLibrary,
  updateLibraryEntry,
  useLocalLibrary,
} from './useLocalLibrary.ts';

const NEW = 'new';
const EMPTY = emptyLibrary();
/** From here on the entry fits beside its list. The `lg:` classes below agree with it. */
const WIDE = '(width >= 64rem)';
const DRAFT_KINDS = SECTION_ORDER.map(libraryDraftKind);

const sectionOf = (value: string | null): LibrarySectionKey =>
  SECTION_ORDER.find((section) => section === value) ?? 'traits';

/** Where the list takes the reader when an entry closes. */
interface Return {
  readonly id: string;
  /** The entry was just saved, so say so when the filters hide it. */
  readonly saved: boolean;
}

export function LibraryPage({ campaignId }: { campaignId: string }) {
  // Campaign rows are synced read-only, so the owner check works offline too.
  const campaign = useLiveQuery(() => getLocalDb().campaigns.get(campaignId), [campaignId]);
  const isOwner =
    campaign !== undefined &&
    (campaign.viewerRole === 'owner' || campaign.ownerId === readActiveUser());
  const localLibrary = useLocalLibrary(campaignId);
  const library = localLibrary ?? EMPTY;
  const libraryLoaded = localLibrary !== undefined && localLibrary !== null;
  const enforceLegalityClass = campaign?.enforceLegalityClass !== false;
  const context = useEntryContext(library, enforceLegalityClass);
  const wide = useMediaQuery(WIDE);
  const headerBottom = useAppHeaderBottom();

  // ----------------------------------------------------------- what is shown

  const [params, setParams] = useSearchParams();
  const effectsVisible = campaign?.experimentalActiveEffects === true || isOwner;
  const sections = SECTION_ORDER.filter((key) => key !== 'activeEffects' || effectsVisible);
  const asked = sectionOf(params.get('section'));
  const section = sections.includes(asked) ? asked : 'traits';
  const info = sectionInfo(section);
  const openId = params.get('open');
  const editing = isOwner && (openId === NEW || params.get('edit') !== null);
  // The router renders a new URL later than other updates. Until it does, renders
  // still carry the old one, which must not replace what `show` just asked for.
  const latestParams = useRef(params);
  const renderedParams = useRef(params);
  if (renderedParams.current !== params) {
    renderedParams.current = params;
    latestParams.current = params;
  }
  const show = useCallback(
    (changes: Record<string, string | null>, replace = false) => {
      const next = new URLSearchParams(latestParams.current);
      for (const [key, value] of Object.entries(changes)) {
        if (value) next.set(key, value);
        else next.delete(key);
      }
      latestParams.current = next;
      setParams(next, { replace });
    },
    [setParams],
  );

  const [search, setSearch] = useState(() => params.get('q') ?? '');
  const deferredSearch = useDeferredValue(search);
  const words = useMemo(() => librarySearchWords(deferredSearch), [deferredSearch]);
  const [sourceFilter, setSourceFilter] = useState('');
  // Keep the search linkable without rewriting history on every keystroke. A
  // URL that moves away from it (Back, a link) is adopted, never overwritten.
  const urlQuery = params.get('q') ?? '';
  const syncedQuery = useRef(urlQuery);
  useEffect(() => {
    if (urlQuery === syncedQuery.current) return;
    syncedQuery.current = urlQuery;
    setSearch(urlQuery);
  }, [urlQuery]);
  useEffect(() => {
    const trimmed = search.trim();
    if (trimmed === syncedQuery.current) return;
    const timer = setTimeout(() => {
      syncedQuery.current = trimmed;
      show({ q: trimmed || null }, true);
    }, 300);
    return () => clearTimeout(timer);
  }, [search, show]);

  const matching = useCallback(
    (key: LibrarySectionKey) =>
      (library[key] as readonly LibraryRow[]).filter(
        (row) =>
          (!sourceFilter ||
            key === 'sources' ||
            ('sourceId' in row && row.sourceId === sourceFilter)) &&
          matchesLibrarySearch(row, words, library.sources),
      ),
    [library, sourceFilter, words],
  );
  const all = library[section] as readonly LibraryRow[];
  const rows = useMemo(() => matching(section), [matching, section]);
  const options = campaign?.houseRules?.combatOptions;
  const catalog = useMemo(() => standardManeuvers(options), [options]);
  const catalogEntry =
    section === 'maneuvers' ? catalog.find(({ id }) => id === openId) : undefined;
  const catalogRows = useMemo(() => {
    const source = library.sources.find(({ id }) => id === sourceFilter);
    return catalog.filter(
      (row) =>
        (!sourceFilter ||
          row.source.match(/^[A-Z]+/i)?.[0]?.toLowerCase() ===
            source?.abbreviation.toLowerCase()) &&
        matchesLibrarySearch(row, words),
    );
  }, [catalog, library.sources, sourceFilter, words]);
  const campaignManeuverNames = useMemo(
    () => new Set(library.maneuvers.map(({ name }) => name.toLocaleLowerCase())),
    [library.maneuvers],
  );
  const elsewhere = words.length
    ? sections.flatMap((key) => {
        const found =
          key === section
            ? 0
            : matching(key).length + (key === 'maneuvers' ? catalogRows.length : 0);
        return found ? [{ key, found }] : [];
      })
    : [];
  const filtered = words.length > 0 || (sourceFilter !== '' && section !== 'sources');
  const groups = useMemo(() => groupRows(section, rows), [section, rows]);
  const folds = useLibraryGroupFolds(`${campaignId}:library:${section}`);
  const searching = words.length > 0;
  const entriesPerSource = useMemo(() => {
    const counts = new Map<string, number>();
    for (const key of SECTION_ORDER)
      for (const row of library[key])
        if ('sourceId' in row && row.sourceId)
          counts.set(row.sourceId, (counts.get(row.sourceId) ?? 0) + 1);
    return counts;
  }, [library]);

  function clearFilters() {
    setSearch('');
    setSourceFilter('');
    setHidden(null);
  }

  // ------------------------------------------------------------------ drafts

  const session = useDraftSession();
  const drafts = useDraftSummaries({ campaignId, kind: DRAFT_KINDS });
  const drafted = useMemo(() => {
    const entries = new Set<string>();
    const unfinished = new Set<LibrarySectionKey>();
    const marked = new Set<LibrarySectionKey>();
    for (const key of isOwner ? SECTION_ORDER : []) {
      const ids = new Set(library[key].map((row) => row.id));
      for (const draft of drafts ?? []) {
        if (draft.kind !== libraryDraftKind(key)) continue;
        if (draft.entityId === null) unfinished.add(key);
        else if (ids.has(draft.entityId)) entries.add(draft.entityId);
        else continue;
        marked.add(key);
      }
    }
    return { entries, unfinished, marked };
  }, [drafts, library, isOwner]);

  // --------------------------------------------------- moving between entries

  /** The open editor stores its draft before anything replaces it. */
  const leave = useRef<((then: () => void) => void) | null>(null);
  const go = useCallback((then: () => void) => {
    if (leave.current) leave.current(then);
    else then();
  }, []);
  const [start, setStart] = useState<{
    readonly number: number;
    readonly entry: EntryStart;
  } | null>(null);
  const [bulk, setBulk] = useState<BulkAction | null>(null);
  const [selecting, setSelecting] = useState(false);
  const standardRows = section === 'maneuvers' && !selecting ? catalogRows : [];
  const countShown = rows.length + standardRows.length;
  const totalShown = all.length + (section === 'maneuvers' && !selecting ? catalog.length : 0);
  const [returning, setReturning] = useState<Return | null>(null);
  const [hidden, setHidden] = useState<{ readonly id: string; readonly name: string } | null>(null);
  const page = useRef<HTMLDivElement>(null);
  const controls = useRef<HTMLDivElement>(null);
  const categoryRail = useRef<HTMLElement>(null);
  const detail = useRef<HTMLDivElement>(null);
  const addButton = useRef<HTMLButtonElement>(null);
  const listScroll = useRef(0);
  const listFocus = useRef<HTMLElement | null>(null);
  const detailShown = openId !== null || bulk !== null;
  const listShown = wide || !detailShown;

  useLayoutEffect(() => {
    if (!libraryLoaded || !listShown) return;
    const element = controls.current;
    if (!element) return;
    const measure = () =>
      page.current?.style.setProperty('--library-controls-height', `${element.offsetHeight}px`);
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, [libraryLoaded, listShown]);

  useLayoutEffect(() => {
    if (!libraryLoaded) return;
    const rail = categoryRail.current;
    const active = rail?.querySelector<HTMLElement>(`[data-category="${section}"]`);
    if (!rail || !active || wide || !listShown) return;
    const reveal = () => {
      const railBox = rail.getBoundingClientRect();
      const activeBox = active.getBoundingClientRect();
      if (activeBox.left < railBox.left) rail.scrollLeft += activeBox.left - railBox.left;
      else if (activeBox.right > railBox.right) rail.scrollLeft += activeBox.right - railBox.right;
    };
    reveal();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(reveal);
    observer.observe(rail);
    return () => observer.disconnect();
  }, [section, wide, listShown, libraryLoaded]);

  const showEntry = useCallback(
    (id: string, edit: boolean, started: EntryStart | null = null) =>
      go(() => {
        // A bulk review would otherwise stay in front of the entry being opened.
        setBulk(null);
        if (!wide && listShown) {
          listScroll.current = window.scrollY;
          listFocus.current =
            document.activeElement instanceof HTMLElement ? document.activeElement : null;
        }
        setHidden(null);
        setStart((old) => (started ? { number: (old?.number ?? 0) + 1, entry: started } : null));
        show({ open: id, edit: edit && id !== NEW ? '1' : null });
      }),
    [go, show, wide, listShown],
  );
  const open = useCallback((id: string) => showEntry(id, false), [showEntry]);
  const edit = useCallback((id: string) => showEntry(id, true), [showEntry]);
  function openSection(key: LibrarySectionKey) {
    go(() => {
      setSelecting(false);
      setBulk(null);
      setHidden(null);
      show({ section: key === 'traits' ? null : key, open: null, edit: null });
    });
  }
  /** Back to the list, and on wide screens to reading what was being edited. */
  function closeEntry(back: Return) {
    setStart(null);
    setReturning(back);
    show({ open: wide && back.id !== NEW ? back.id : null, edit: null }, true);
  }

  // Narrow screens swap the list for the entry, so each side starts where it should.
  const wasListShown = useRef(true);
  useLayoutEffect(() => {
    if (!libraryLoaded || wasListShown.current === listShown) return;
    wasListShown.current = listShown;
    if (listShown) {
      window.scrollTo(0, listScroll.current);
      if (listFocus.current?.isConnected) listFocus.current.focus({ preventScroll: true });
      return;
    }
    detail.current?.scrollIntoView({ block: 'start' });
    document.getElementById('library-entry-heading')?.focus({ preventScroll: true });
  }, [listShown, libraryLoaded]);
  useEffect(() => {
    // Cleared filters show their entries a moment later.
    if (!returning || !listShown || search !== deferredSearch) return;
    if (returning.id === NEW) {
      addButton.current?.focus({ preventScroll: true });
      setReturning(null);
      return;
    }
    const standard = catalogRows.find(({ id }) => id === returning.id);
    if (standard) {
      if (!filtered) folds.open(STANDARD_MANEUVERS);
      const target = document
        .getElementById(`library-entry-${standard.id}`)
        ?.querySelector<HTMLElement>('button');
      if (!target) return;
      target.focus({ preventScroll: true });
      target.closest('li')?.scrollIntoView({ block: 'nearest' });
      setReturning(null);
      return;
    }
    // A new entry reaches the list a moment after it is saved.
    const row = all.find((item) => item.id === returning.id);
    if (!row) return;
    const group = groups.find((item) => item.rows.some(({ id }) => id === returning.id));
    if (!group) {
      if (returning.saved) setHidden({ id: row.id, name: row.name });
      setReturning(null);
      return;
    }
    if (group.label && !searching) folds.open(group.label);
    const target = document
      .getElementById(`library-entry-${returning.id}`)
      ?.querySelector<HTMLElement>('button');
    if (!target) return;
    target.focus({ preventScroll: true });
    target.closest('li')?.scrollIntoView({ block: 'nearest' });
    setReturning(null);
  }, [
    returning,
    listShown,
    search,
    deferredSearch,
    all,
    groups,
    folds,
    searching,
    catalogRows,
    filtered,
  ]);

  // A linked entry shows in its list too, once.
  const linked = useRef(openId);
  useEffect(() => {
    const id = linked.current;
    const group = id && groups.find((item) => item.rows.some((row) => row.id === id));
    const label = group ? group.label : catalogEntry?.id === id ? STANDARD_MANEUVERS : null;
    if (label === null) return;
    linked.current = null;
    if (label) folds.open(label);
    requestAnimationFrame(() =>
      document.getElementById(`library-entry-${id}`)?.scrollIntoView({ block: 'nearest' }),
    );
  }, [groups, folds, catalogEntry]);

  // ----------------------------------------------------------------- actions

  const [replacing, setReplacing] = useState<EntryStart | null>(null);
  function startNew(started: EntryStart) {
    if (drafted.unfinished.has(section)) setReplacing(started);
    else showEntry(NEW, true, started);
  }
  function actionsFor(row: LibraryRow): MenuAction[] {
    return [
      {
        label: 'Duplicate',
        onSelect: () =>
          startNew({
            focus: 'name',
            values: copyDraft(section, row, context, {
              name: copyName(row.name, context.names[section]),
              key: undefined,
            }),
          }),
      },
      ...(section === 'sources'
        ? []
        : [
            {
              label: 'Add another edition',
              onSelect: () =>
                startNew({
                  focus: 'source',
                  values: {
                    ...copyDraft(section, row, context, {
                      key: ('key' in row && row.key) || canonicalLibraryKey(row.name),
                      sourceId: null,
                      sourceLocator: null,
                      source: null,
                    }),
                    [lineField('source')]: [{ text: '' }],
                  },
                }),
            },
          ]),
      { label: 'Delete', destructive: true, onSelect: () => setDoomed(row) },
    ];
  }
  /** The book and type of the entry just added; its page and everything else start fresh. */
  function sameKind(saved: SavedEntry): EntryStart {
    const values: Record<string, unknown> = {};
    for (const id of info.keeps ?? []) {
      const [line] = linesOf(saved.values, id);
      if (line) values[lineField(id)] = [{ text: line.text }];
    }
    const [source] = linesOf(saved.values, 'source');
    const cited = source ? citationLine.read(source.text, context, undefined) : null;
    const book = cited?.ok
      ? citationLine.write({ ...(cited.value as object), locator: null }, context)
      : null;
    if (book) values[lineField('source')] = [{ text: book }];
    return { focus: 'name', values };
  }
  function onSaved(saved: SavedEntry) {
    if (saved.another) {
      setStart((old) => ({ number: (old?.number ?? 0) + 1, entry: sameKind(saved) }));
      return;
    }
    if (saved.newer) {
      setStart((old) => ({
        number: (old?.number ?? 0) + 1,
        entry: { values: { [NAME]: saved.name, ...saved.newer }, typed: true },
      }));
      show({ open: saved.id, edit: '1' }, true);
      return;
    }
    closeEntry({ id: saved.id, saved: true });
  }
  const [doomed, setDoomed] = useState<LibraryRow | null>(null);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const [deleting, setDeleting] = useState(false);
  async function confirmDelete() {
    if (!doomed || deleting) return;
    const [kept] = planDelete(library as unknown as LibraryGraph, section, [doomed]).kept;
    if (kept) {
      setDeleteError(`It can’t be deleted while ${kept.reason}.`);
      return;
    }
    setDeleting(true);
    try {
      await deleteLibraryEntries(campaignId, section, [doomed]);
      setDoomed(null);
      setStart(null);
      setReturning({ id: NEW, saved: false });
      show({ open: null, edit: null }, true);
    } catch (cause) {
      setDeleteError(libraryFormError(cause));
    } finally {
      setDeleting(false);
    }
  }

  // --------------------------------------------------------------- selection

  const visibleIds = useMemo(
    () =>
      groups.flatMap((group) =>
        group.label && !searching && !folds.isOpen(group.label)
          ? []
          : group.rows.map(({ id }) => id),
      ),
    [groups, searching, folds],
  );
  const visible = useRef(visibleIds);
  visible.current = visibleIds;
  const selection = useRangeSelect(useCallback(() => visible.current, []));
  const { retainVisible } = selection;
  // biome-ignore lint/correctness/useExhaustiveDependencies: the selection follows what is shown.
  useEffect(() => {
    if (selecting) retainVisible();
  }, [visibleIds, selecting, retainVisible]);
  const chosen = useMemo(
    () => groups.flatMap((group) => group.rows.filter((row) => selection.selectedIds.has(row.id))),
    [groups, selection.selectedIds],
  );
  function stopSelecting() {
    setSelecting(false);
    setBulk(null);
    selection.clear();
  }

  const createFlash = useFieldFlash(
    makeFlashKey(LIBRARY_CLASS_BY_SECTION[section], campaignId, 'create'),
  );
  if (!localLibrary) return <p className="text-base-content/75">Loading library…</p>;

  const row = openId && openId !== NEW ? all.find((item) => item.id === openId) : undefined;
  const unfinished = drafted.unfinished.has(section);
  const linkTo = ({ section: key, name, id }: PartLink) => {
    const wanted = canonicalLibraryKey(name);
    const target = library[key].find((item) =>
      id ? item.id === id : canonicalLibraryKey(item.name) === wanted,
    );
    if (!target || !sections.includes(key)) return null;
    const next = new URLSearchParams({ section: key, open: target.id });
    return `?${next}`;
  };
  /** The open draft is stored before a name in it is followed. */
  const editorLinks = {
    to: linkTo,
    follow: (to: string) => go(() => setParams(new URLSearchParams(to))),
  };
  const offset = headerBottom + 8;
  return (
    <div
      ref={page}
      className="library-page min-w-0"
      data-detail-open={detailShown || undefined}
      style={
        {
          '--library-top': `${headerBottom}px`,
          '--editing-scroll-offset': wide
            ? `calc(${offset}px + var(--library-controls-height, 3.5rem))`
            : `${offset}px`,
        } as CSSProperties
      }
    >
      <div ref={controls} hidden={!listShown} className="library-controls">
        <header className="library-bar">
          {/* The breadcrumb already names the page on a phone. */}
          <h1 className="font-display text-2xl font-semibold max-sm:sr-only">Library</h1>
          <input
            type="search"
            aria-label="Search library"
            className="input input-sm min-h-10 min-w-0 flex-[1_1_12rem] lg:max-w-md"
            value={search}
            onChange={(event) => {
              setSearch(event.target.value);
              setHidden(null);
            }}
            placeholder={`Search ${info.label.toLowerCase()}`}
          />
          <select
            aria-label="Source"
            className="select select-sm min-h-10 w-36 min-w-0"
            value={sourceFilter}
            onChange={(event) => {
              setSourceFilter(event.target.value);
              setHidden(null);
            }}
          >
            <option value="">All sources</option>
            {library.sources.map((source) => (
              <option key={source.id} value={source.id}>
                {source.abbreviation}
              </option>
            ))}
          </select>
          {isOwner && all.length > 0 && !selecting && (
            <button
              type="button"
              className="btn btn-ghost btn-sm min-h-10"
              onClick={() => setSelecting(true)}
            >
              Select {info.plural}
            </button>
          )}
          <ActionMenu
            label="Library menu"
            actions={[
              { label: 'Import & export', to: `/campaigns/${campaignId}/library-transfer` },
              {
                label: 'Library guide',
                to: `/help/campaign-library?campaign=${encodeURIComponent(campaignId)}`,
                newTab: true,
              },
            ]}
          />
          {isOwner && (
            <button
              ref={addButton}
              type="button"
              className={`btn btn-primary btn-sm ml-auto min-h-10 ${DRAFT_FIELD_CLASS}`}
              data-flashing={createFlash['data-flashing']}
              data-flash-parity={createFlash['data-flash-parity']}
              aria-label={unfinished ? `Resume draft: new ${info.noun}` : undefined}
              onClick={() => showEntry(NEW, true)}
            >
              {unfinished ? 'Resume draft' : `Add ${info.noun}`}
            </button>
          )}
        </header>

        {isOwner && all.length > 0 && selecting && (
          <div className="library-selection-bar flex flex-wrap items-center gap-2 py-2">
            <span aria-live="polite" className="mr-auto font-medium">
              {selection.count} selected
            </span>
            <button
              type="button"
              className="btn btn-ghost btn-sm"
              onClick={() => selection.replace(visibleIds)}
            >
              Select all shown
            </button>
            <button type="button" className="btn btn-ghost btn-sm" onClick={stopSelecting}>
              Done
            </button>
            {selection.count > 0 && (
              <div className="flex flex-wrap gap-2">
                {(
                  [
                    ...(section === 'sources'
                      ? []
                      : ([
                          ['source', 'Change source'],
                          ['access', 'Player access'],
                        ] as const)),
                    ['delete', 'Delete'],
                  ] as const
                ).map(([action, label]) => (
                  <button
                    key={action}
                    type="button"
                    className="btn btn-sm"
                    onClick={() =>
                      go(() => {
                        if (!wide) {
                          listScroll.current = window.scrollY;
                          listFocus.current =
                            document.activeElement instanceof HTMLElement
                              ? document.activeElement
                              : null;
                        }
                        setBulk(action);
                        if (openId) show({ open: null, edit: null }, true);
                      })
                    }
                  >
                    {label}
                  </button>
                ))}
              </div>
            )}
          </div>
        )}
      </div>

      <div className="library-columns">
        <nav
          ref={categoryRail}
          hidden={!listShown}
          aria-label="Categories"
          className="library-rail"
        >
          {sections.map((key) => (
            <button
              key={key}
              type="button"
              data-category={key}
              aria-pressed={section === key}
              className="library-category"
              onClick={() => openSection(key)}
            >
              <span>
                {sectionInfo(key).label}
                {drafted.marked.has(key) && <DraftMarker />}
              </span>{' '}
              <span className="num text-sm">
                {library[key].length + (key === 'maneuvers' ? catalog.length : 0)}
              </span>
            </button>
          ))}
        </nav>

        <div hidden={!listShown} className="library-list">
          {hidden && (
            <output className="mb-2 block text-sm">
              {hidden.name} is saved, but the filters hide it here.{' '}
              <button
                type="button"
                className="link link-primary"
                onClick={() => {
                  clearFilters();
                  setReturning({ id: hidden.id, saved: false });
                }}
              >
                Show it
              </button>
            </output>
          )}
          {filtered && (
            <div className="mb-2 flex flex-wrap items-center gap-x-3 text-sm">
              <output>
                {countShown ? `${countShown} of ${totalShown} ${info.plural}` : 'No matches'}
              </output>
              <button type="button" className="link" onClick={clearFilters}>
                Clear filters
              </button>
            </div>
          )}
          {elsewhere.length > 0 && (
            <details className="mb-2 text-sm">
              <summary className="min-h-8 cursor-pointer content-center">
                Matches in {elsewhere.length} other{' '}
                {elsewhere.length === 1 ? 'category' : 'categories'}
              </summary>
              <div className="flex flex-wrap items-center gap-x-3">
                {elsewhere.map(({ key, found }) => (
                  <button
                    key={key}
                    type="button"
                    className="link link-primary min-h-8"
                    onClick={() => openSection(key)}
                  >
                    {sectionInfo(key).label} ({found})
                  </button>
                ))}
              </div>
            </details>
          )}
          {totalShown === 0 && !filtered && (
            <p className="text-base-content/75">No {info.plural} in the library yet.</p>
          )}
          {(groups.length > 0 || standardRows.length > 0) && (
            <LibraryList
              section={section}
              groups={groups}
              leading={
                standardRows.length ? (
                  <StandardManeuverGroup
                    rows={standardRows}
                    openId={openId}
                    folded={filtered ? null : !folds.isOpen(STANDARD_MANEUVERS)}
                    onFold={() => folds.toggle(STANDARD_MANEUVERS)}
                    onOpen={open}
                    campaignNames={campaignManeuverNames}
                  />
                ) : null
              }
              context={context}
              openId={openId}
              isOwner={isOwner}
              draftIds={drafted.entries}
              isFolded={searching ? null : (label) => !folds.isOpen(label)}
              onFold={folds.toggle}
              onOpen={open}
              onEdit={edit}
              selection={
                selecting ? { ids: selection.selectedIds, toggle: selection.toggle } : null
              }
              priceOf={
                section === 'sources'
                  ? ({ id }) => {
                      const amount = entriesPerSource.get(id) ?? 0;
                      return `${amount} ${amount === 1 ? 'entry' : 'entries'}`;
                    }
                  : undefined
              }
            />
          )}
        </div>

        <div ref={detail} hidden={!detailShown} className="library-detail">
          {!listShown && bulk && (
            <button
              type="button"
              className="btn btn-ghost btn-sm mb-2 -ml-2 min-h-10"
              onClick={() =>
                go(() => {
                  setBulk(null);
                  if (openId) closeEntry({ id: openId, saved: false });
                })
              }
            >
              <AppIcon name="chevronRight" size={16} className="rotate-180" />
              {info.label}
            </button>
          )}
          {bulk ? (
            <BulkReview
              key={bulk}
              action={bulk}
              section={section}
              rows={chosen}
              library={library}
              context={context}
              campaignId={campaignId}
              onCancel={() => setBulk(null)}
              onDone={stopSelecting}
            />
          ) : openId === NEW && isOwner ? (
            <EntryEditor
              key={`${section}.new.${start?.number ?? 0}`}
              section={section}
              entry={null}
              library={library}
              campaignId={campaignId}
              enforceLegalityClass={enforceLegalityClass}
              start={start?.entry}
              leave={leave}
              links={editorLinks}
              onSave={(body) => createLibraryEntry(campaignId, section, body)}
              onSaved={onSaved}
              onClose={() => closeEntry({ id: NEW, saved: false })}
              back={
                wide
                  ? undefined
                  : {
                      label: info.label,
                      onBack: () => closeEntry({ id: NEW, saved: false }),
                    }
              }
            />
          ) : row && editing ? (
            <EntryEditor
              key={row.id}
              section={section}
              entry={row}
              library={library}
              campaignId={campaignId}
              enforceLegalityClass={enforceLegalityClass}
              start={start?.entry}
              actions={actionsFor(row)}
              leave={leave}
              links={editorLinks}
              onSave={async (body) => {
                await updateLibraryEntry(campaignId, section, row.id, body);
                return row.id;
              }}
              onSaved={onSaved}
              onClose={() => closeEntry({ id: row.id, saved: false })}
              back={
                wide
                  ? undefined
                  : {
                      label: info.label,
                      onBack: () => closeEntry({ id: row.id, saved: false }),
                    }
              }
            />
          ) : catalogEntry ? (
            <EntryView
              key={catalogEntry.id}
              section="maneuvers"
              row={{
                name: catalogEntry.name,
                description: catalogEntry.description,
                source: catalogEntry.source,
                mechanics: catalogEntry.mechanics,
                variants: catalogEntry.variants?.map(({ name, mechanics }) => ({
                  name,
                  key: maneuverVariantKeyFromName(name),
                  mechanics,
                })),
                procedures: catalogEntry.procedures,
              }}
              context={context}
              isOwner={false}
              hasDraft={false}
              actions={[]}
              linkTo={linkTo}
              lineNotes={{
                variant: catalogEntry.variants?.map(({ procedure }) => procedure) ?? [],
              }}
              back={
                wide
                  ? undefined
                  : {
                      label: info.label,
                      onBack: () => closeEntry({ id: catalogEntry.id, saved: false }),
                    }
              }
            />
          ) : row ? (
            <EntryView
              key={row.id}
              section={section}
              row={row}
              context={context}
              isOwner={isOwner}
              hasDraft={drafted.entries.has(row.id)}
              actions={actionsFor(row)}
              linkTo={linkTo}
              onEdit={() => edit(row.id)}
              back={
                wide
                  ? undefined
                  : {
                      label: info.label,
                      onBack: () => closeEntry({ id: row.id, saved: false }),
                    }
              }
            />
          ) : (
            <p className="p-5 text-base-content/75">
              {openId === null
                ? 'No entry is open.'
                : returning || start
                  ? 'Opening the entry…'
                  : `This ${info.noun} is not in the library.`}
            </p>
          )}
        </div>
      </div>

      <ConfirmDialog
        open={doomed !== null}
        compact
        title={`Delete ${doomed?.name ?? ''}?`}
        confirmLabel="Delete"
        tone="error"
        pending={deleting}
        pendingLabel="Deleting…"
        onConfirm={() => void confirmDelete()}
        onCancel={() => {
          setDoomed(null);
          setDeleteError(null);
        }}
      >
        {info.deleteNote}
        {deleteError && (
          <p role="alert" className="mt-2 text-error">
            {deleteError}
          </p>
        )}
      </ConfirmDialog>
      <ConfirmDialog
        open={replacing !== null}
        compact
        title={`Discard the unfinished new ${info.noun}?`}
        confirmLabel="Discard draft"
        cancelLabel="Keep it"
        tone="error"
        onConfirm={() => {
          const started = replacing;
          setReplacing(null);
          if (!started) return;
          const scope = libraryDraftScope(campaignId, section, null);
          void (
            session.accountId ? discardStoredDraft(session.accountId, scope) : Promise.resolve()
          ).then(() => showEntry(NEW, true, started));
        }}
        onCancel={() => setReplacing(null)}
      >
        You have a new {info.noun} that is not added yet. Only one can be written at a time.
      </ConfirmDialog>
    </div>
  );
}
