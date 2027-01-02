/** A library entry to read: the lines it prints, then its description. */
import { useMemo } from 'react';
import type { PartLink } from '../../../shared/domain/entryText/clauses.ts';
import {
  type EntryContext,
  type EntryFields,
  entryLineEnabled,
} from '../../../shared/domain/entryText/contract.ts';
import { markLine } from '../../../shared/domain/entryText/markLine.ts';
import { ENTRY_LINES } from '../../../shared/domain/entryText/sections.ts';
import type { LibrarySectionKey } from '../../../shared/schemas/campaignLibrary.ts';
import type { LibraryMetadata } from '../../../shared/schemas/libraryMetadata.ts';
import { LIBRARY_CLASS_BY_SECTION } from '../../../shared/schemas/sync.ts';
import { Markdown } from '../../components/markdown/Markdown.tsx';
import { DraftResumeButton } from '../../drafts/DraftUi.tsx';
import { DRAFT_FIELD_CLASS } from '../../hooks/useDraftField.ts';
import { useFlashState } from '../../hooks/useFlashState.ts';
import { ActionMenu, type MenuAction } from './ActionMenu.tsx';
import { type EntryBack, EntryBar } from './EntryBar.tsx';
import { MarkedText } from './MarkedText.tsx';
import { PrintedEntry } from './PrintedEntry.tsx';
import {
  type EntryAccess,
  accessLabel,
  unwritableMark,
  unwritableSummary,
} from './entrySummaries.ts';
import { nameEnd } from './printLayout.ts';

/** Said to the owner only: what players see never mentions what is kept from them. */
const OWNER_LINES: readonly string[] = ['edition', 'access'];

export function EntryView({
  section,
  row,
  context,
  isOwner,
  hasDraft,
  actions,
  linkTo,
  onEdit,
  back,
  lineNotes,
}: {
  section: LibrarySectionKey;
  row: EntryFields & { name: string };
  context: EntryContext;
  isOwner: boolean;
  hasDraft: boolean;
  actions: readonly MenuAction[];
  /** Where a named rule is read, or null when this library does not have it. */
  linkTo: (link: PartLink) => string | null;
  onEdit?: (() => void) | undefined;
  /** Set where the entry has the screen to itself. */
  back: EntryBack | undefined;
  lineNotes?: Readonly<Record<string, readonly (string | undefined)[]>> | undefined;
}) {
  const { flashProps } = useFlashState(
    undefined,
    undefined,
    typeof row.id === 'string' ? `${LIBRARY_CLASS_BY_SECTION[section]}:${row.id}:` : undefined,
  );
  const prose = 'notes' in row ? row.notes : row.description;
  const evidence = isOwner ? (row.extraction as LibraryMetadata['extraction']) : null;
  const lines = useMemo(
    () =>
      ENTRY_LINES[section].filter(
        (line) => entryLineEnabled(line.id, context) && (isOwner || !OWNER_LINES.includes(line.id)),
      ),
    [context, section, isOwner],
  );
  const written = useMemo(
    () =>
      new Map(
        lines.map((line) => [
          line.id,
          line.rules(row, context).map((rule) => {
            const text = line.write(rule, context);
            if (text !== null)
              return {
                text,
                clauses: markLine(line, text, { context, section, entry: row }, rule),
              };
            const summary = unwritableSummary(line, row, rule);
            return { text, summary, clauses: unwritableMark(line, row, rule, summary) };
          }),
        ]),
      ),
    [lines, row, context, section],
  );
  const links = { to: linkTo };
  const access = lines.find((line) => line.id === 'access')?.rules(row, context)[0];
  const buttons = isOwner && onEdit && (
    <span className="flex shrink-0">
      <DraftResumeButton
        hasDraft={hasDraft}
        label={row.name}
        onClick={onEdit}
        size={18}
        className="btn btn-ghost btn-square btn-sm min-h-10 min-w-10"
      />
      <ActionMenu label={`More for ${row.name}`} actions={actions} />
    </span>
  );
  return (
    <article aria-label={row.name} className="card card-border @container min-w-0 bg-base-100">
      {back && <EntryBar back={back}>{buttons}</EntryBar>}
      <div
        className={`flex min-w-0 flex-col gap-3 p-4 sm:p-5 ${DRAFT_FIELD_CLASS}`}
        {...flashProps}
      >
        <PrintedEntry
          section={section}
          title={
            <h3
              id="library-entry-heading"
              tabIndex={-1}
              className="min-w-0 font-display text-2xl leading-snug font-semibold outline-none [overflow-wrap:anywhere]"
            >
              {row.name}
            </h3>
          }
          buttons={!back && buttons}
          itemsOf={(id) => (written.get(id) ?? []).map(({ text }, index) => ({ text, index }))}
        >
          {({ line, lead, named, shared, inset, wide, before, after }, { text, index }) => {
            const { summary = '', clauses = [] } = written.get(line.id)?.[index] ?? {};
            const label = text === null ? (lead ?? `${line.label}:`) : lead;
            const words = (
              <>
                {label && <Lead>{label}</Lead>}
                {before}
                <span className={wide && clauses.length ? 'library-roomy' : undefined}>
                  <MarkedText
                    text={text ?? summary}
                    clauses={clauses}
                    nameTo={text === null ? 0 : nameEnd(text, named)}
                    next={after}
                    wide={wide}
                    links={links}
                    onEdit={isOwner ? onEdit : undefined}
                  />
                </span>
                {after}
              </>
            );
            const key = `${line.id}.${index}`;
            return shared ? (
              <span key={key}>{words}</span>
            ) : (
              <div
                key={key}
                // A block's indentation is its meaning.
                className={`library-line ${line.id === 'plan' ? 'library-block' : ''} ${inset ? 'library-inset' : ''}`}
              >
                {words}
                {lineNotes?.[line.id]?.[index] && (
                  <p className="mt-1 [overflow-wrap:anywhere]">{lineNotes[line.id]?.[index]}</p>
                )}
              </div>
            );
          }}
        </PrintedEntry>
        {typeof prose === 'string' && prose && <Markdown source={prose} />}
        {access !== undefined && (
          <p>{accessLabel(access as EntryAccess, section === 'maneuvers')}</p>
        )}
        {(evidence?.rawText || evidence?.reviewNotes) && (
          <section aria-label="From the import" className="border-t border-base-300 pt-3 text-sm">
            <h4 className="font-semibold">From the import</h4>
            {evidence.rawText && (
              <p className="whitespace-pre-wrap [overflow-wrap:anywhere]">{evidence.rawText}</p>
            )}
            {evidence.reviewNotes && (
              <p className="whitespace-pre-wrap [overflow-wrap:anywhere]">{evidence.reviewNotes}</p>
            )}
          </section>
        )}
      </div>
    </article>
  );
}

/** A line's opening words. "Gives" starts a sentence; every other label names the rule. */
export function Lead({ children }: { children: string }) {
  return (
    <>
      {children === 'Gives' ? (
        children
      ) : (
        <b className="library-lead library-label">{children}</b>
      )}{' '}
    </>
  );
}
