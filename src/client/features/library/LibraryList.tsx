/**
 * The entries of one category as short rows under foldable headings. A name
 * opens its entry and the pencil edits it. Built for hundreds of entries: rows
 * are memoized and folded headings render none of theirs.
 */
import { type ReactNode, memo } from 'react';
import type { EntryContext } from '../../../shared/domain/entryText/contract.ts';
import type { LibrarySectionKey } from '../../../shared/schemas/campaignLibrary.ts';
import { LIBRARY_CLASS_BY_SECTION } from '../../../shared/schemas/sync.ts';
import { AppIcon } from '../../components/ui/AppIcon.tsx';
import { DraftResumeButton } from '../../drafts/DraftUi.tsx';
import { DRAFT_FIELD_CLASS } from '../../hooks/useDraftField.ts';
import { useFlashState } from '../../hooks/useFlashState.ts';
import { type LibraryRow, sectionInfo } from './librarySections.ts';

export interface LibraryGroup {
  /** Empty for a category without headings. */
  readonly label: string;
  readonly rows: readonly LibraryRow[];
}

const byLabel = new Intl.Collator(undefined, { sensitivity: 'base', numeric: true });

/** Rows arrive sorted by name and stay so within their heading. */
export function groupRows(
  section: LibrarySectionKey,
  rows: readonly LibraryRow[],
): readonly LibraryGroup[] {
  const { group, groupOrder = [] } = sectionInfo(section);
  if (!group) return rows.length ? [{ label: '', rows }] : [];
  const groups = new Map<string, LibraryRow[]>();
  for (const row of rows) {
    const label = group(row);
    const known = groups.get(label);
    if (known) known.push(row);
    else groups.set(label, [row]);
  }
  const rank = (label: string) => {
    const index = groupOrder.indexOf(label);
    return index < 0 ? groupOrder.length : index;
  };
  return [...groups]
    .sort(([a], [b]) => rank(a) - rank(b) || byLabel.compare(a, b))
    .map(([label, members]) => ({ label, rows: members }));
}

/** Marks a place that holds an unsaved draft; counts stay unchanged. */
export function DraftMarker() {
  return (
    <>
      <span
        aria-hidden="true"
        className="ml-1 inline-block size-1.5 shrink-0 rounded-full bg-primary align-middle"
      />
      <span className="sr-only">, unsaved draft</span>
    </>
  );
}

export function LibraryList({
  section,
  groups,
  context,
  openId,
  isOwner,
  draftIds,
  isFolded,
  onFold,
  onOpen,
  onEdit,
  selection,
  priceOf,
  leading,
}: {
  section: LibrarySectionKey;
  groups: readonly LibraryGroup[];
  context: EntryContext;
  openId: string | null;
  isOwner: boolean;
  draftIds: ReadonlySet<string>;
  /** Null while searching: every match shows. */
  isFolded: ((label: string) => boolean) | null;
  onFold: (label: string) => void;
  onOpen: (id: string) => void;
  onEdit: (id: string) => void;
  /** Present while entries are being selected; rows then choose instead of opening. */
  selection: {
    readonly ids: ReadonlySet<string>;
    readonly toggle: (id: string, event: { shiftKey: boolean }) => void;
  } | null;
  /** Replaces the category's own value, such as a sourcebook's number of entries. */
  priceOf?: ((row: LibraryRow) => string) | undefined;
  leading?: ReactNode;
}) {
  return (
    <div className="card card-border min-w-0 bg-base-100">
      {leading}
      {groups.map(({ label, rows }) => {
        const folded = Boolean(label && isFolded?.(label));
        // Editions of one name are told apart by their book.
        const names = new Map<string, number>();
        for (const { name } of rows) names.set(name, (names.get(name) ?? 0) + 1);
        return (
          <section key={label} aria-label={label || sectionInfo(section).label}>
            {label && (
              <h3 className="library-group-heading">
                {isFolded ? (
                  <button
                    type="button"
                    aria-expanded={!folded}
                    className="flex min-h-9 w-full min-w-0 items-center gap-2 text-left"
                    onClick={() => onFold(label)}
                  >
                    <AppIcon name={folded ? 'chevronRight' : 'chevronDown'} size={14} />
                    <span className="min-w-0 text-sm font-semibold [overflow-wrap:anywhere]">
                      {label}
                    </span>
                    {folded && <span className="num text-sm">{rows.length}</span>}
                    {folded && rows.some((row) => draftIds.has(row.id)) && <DraftMarker />}
                  </button>
                ) : (
                  <span className="flex min-h-9 items-center text-sm font-semibold [overflow-wrap:anywhere]">
                    {label}
                  </span>
                )}
              </h3>
            )}
            {!folded && (
              <ul>
                {rows.map((row) => (
                  <Row
                    key={row.id}
                    row={row}
                    section={section}
                    context={context}
                    open={openId === row.id}
                    showSource={(names.get(row.name) ?? 0) > 1}
                    isOwner={isOwner}
                    hasDraft={draftIds.has(row.id)}
                    selected={selection ? selection.ids.has(row.id) : null}
                    onToggle={selection?.toggle}
                    onOpen={onOpen}
                    onEdit={onEdit}
                    value={priceOf?.(row)}
                  />
                ))}
              </ul>
            )}
          </section>
        );
      })}
    </div>
  );
}

const Row = memo(function Row({
  row,
  section,
  context,
  open,
  showSource,
  isOwner,
  hasDraft,
  selected,
  onToggle,
  onOpen,
  onEdit,
  value,
}: {
  row: LibraryRow;
  section: LibrarySectionKey;
  context: EntryContext;
  open: boolean;
  showSource: boolean;
  isOwner: boolean;
  hasDraft: boolean;
  /** Null when rows open instead of being selected. */
  selected: boolean | null;
  onToggle: ((id: string, event: { shiftKey: boolean }) => void) | undefined;
  onOpen: (id: string) => void;
  onEdit: (id: string) => void;
  value: string | undefined;
}) {
  const info = sectionInfo(section);
  // Any rejected change to this entry pulses its row (S5).
  const { flashProps } = useFlashState(
    undefined,
    undefined,
    `${LIBRARY_CLASS_BY_SECTION[section]}:${row.id}:`,
  );
  const summary = [info.summary?.(row), showSource && 'source' in row ? row.source : '']
    .filter(Boolean)
    .join(' · ');
  const displayedValue = value ?? info.value?.(row, context);
  const facts = (
    <>
      <span className="block font-medium [overflow-wrap:anywhere]">{row.name}</span>
      {summary && (
        <small
          id={`library-summary-${row.id}`}
          className="block text-sm text-base-content/75 [overflow-wrap:anywhere]"
        >
          {summary}
        </small>
      )}
      {displayedValue && (
        <span className="library-row-value num block text-sm text-base-content/80">
          {displayedValue}
        </span>
      )}
    </>
  );
  return (
    <li
      id={`library-entry-${row.id}`}
      className={`library-entry-row relative flex min-w-0 items-center gap-2 border-b border-base-300/60 px-3 py-1.5 last:border-b-0 ${open || selected ? 'bg-primary/10' : 'hover:bg-base-200'} ${DRAFT_FIELD_CLASS}`}
      {...flashProps}
    >
      {selected === null ? (
        <button
          type="button"
          aria-label={row.name}
          aria-describedby={summary ? `library-summary-${row.id}` : undefined}
          aria-current={open || undefined}
          // The whole row is the target; the pencil sits above it.
          className="min-h-8 min-w-0 flex-1 text-left after:absolute after:inset-0"
          onClick={() => onOpen(row.id)}
        >
          {facts}
        </button>
      ) : (
        <label className="flex min-h-8 min-w-0 flex-1 cursor-pointer items-center gap-3">
          <input
            type="checkbox"
            className="library-selection-checkbox checkbox checkbox-sm shrink-0"
            aria-label={`Select ${row.name}`}
            checked={selected}
            readOnly
            onClick={(event) => onToggle?.(row.id, event)}
          />
          <span className="min-w-0 flex-1">{facts}</span>
        </label>
      )}
      {isOwner && selected === null && (
        <span className="relative z-10 flex">
          <DraftResumeButton
            hasDraft={hasDraft}
            label={row.name}
            onClick={() => onEdit(row.id)}
            size={16}
            className="btn btn-ghost btn-square btn-sm"
          />
        </span>
      )}
    </li>
  );
});
