/** A library entry to read: the lines it prints, then its description. */
import { Fragment } from 'react';
import { Link } from 'react-router-dom';
import type { EntryContext } from '../../../shared/domain/entryText/contract.ts';
import { ENTRY_LINES } from '../../../shared/domain/entryText/sections.ts';
import type { RuleLink } from '../../../shared/domain/ruleText.ts';
import type { LibrarySectionKey } from '../../../shared/schemas/campaignLibrary.ts';
import { Markdown } from '../../components/markdown/Markdown.tsx';
import { DraftResumeButton } from '../../drafts/DraftUi.tsx';
import { DRAFT_FIELD_CLASS } from '../../hooks/useDraftField.ts';
import { useFlashState } from '../../hooks/useFlashState.ts';
import { ActionMenu, type MenuAction } from './ActionMenu.tsx';
import { type EntryBack, EntryBar } from './EntryBar.tsx';
import { PrintedEntry } from './PrintedEntry.tsx';
import { type EntryAccess, accessSentence, linksIn, unwritableSummary } from './entrySummaries.ts';
import type { LibraryRow } from './librarySections.ts';
import { nameEnd } from './printLayout.ts';
import { LIBRARY_CLASSES } from './useLocalLibrary.ts';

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
}: {
  section: LibrarySectionKey;
  row: LibraryRow;
  context: EntryContext;
  isOwner: boolean;
  hasDraft: boolean;
  actions: readonly MenuAction[];
  /** Where a named rule is read, or null when this library does not have it. */
  linkTo: (section: LibrarySectionKey, name: string) => string | null;
  onEdit: () => void;
  /** Set where the entry has the screen to itself. */
  back: EntryBack | undefined;
}) {
  const { flashProps } = useFlashState(
    undefined,
    undefined,
    `${LIBRARY_CLASSES[section].entityClass}:${row.id}:`,
  );
  const prose = 'notes' in row ? row.notes : 'description' in row ? row.description : null;
  const evidence = 'extraction' in row && isOwner ? row.extraction : null;
  const lines = ENTRY_LINES[section].filter((line) => isOwner || !OWNER_LINES.includes(line.id));
  const written = new Map(
    lines.map((line) => [
      line.id,
      line.rules(row, context).map((rule) => line.write(rule, context)),
    ]),
  );
  const access = lines.find((line) => line.id === 'access')?.rules(row, context)[0];
  const buttons = isOwner && (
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
          itemsOf={(id) => (written.get(id) ?? []).map((text, index) => ({ text, index }))}
        >
          {({ line, lead, named, shared, inset, before, after }, { text, index }) => {
            const words =
              text === null ? (
                <>
                  <b className="font-semibold">{lead ?? `${line.label}:`}</b>{' '}
                  {unwritableSummary(line, row, line.rules(row, context)[index])}
                </>
              ) : (
                <>
                  {lead && <b className="font-semibold">{lead} </b>}
                  {before}
                  <LinkedText
                    text={text}
                    nameTo={nameEnd(text, named)}
                    links={linksIn(line, text, context)}
                    linkTo={linkTo}
                  />
                  {after}
                </>
              );
            const key = `${line.id}.${index}`;
            return shared ? (
              <span key={key}>{words}</span>
            ) : (
              <p key={key} className={`library-line ${inset ? 'library-inset' : ''}`}>
                {words}
              </p>
            );
          }}
        </PrintedEntry>
        {prose && <Markdown source={prose} />}
        {access !== undefined && <p>{accessSentence(access as EntryAccess)}</p>}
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

function LinkedText({
  text,
  nameTo,
  links,
  linkTo,
}: {
  text: string;
  /** The text up to here is a name of its own, printed bold. */
  nameTo: number;
  links: readonly RuleLink[];
  linkTo: (section: LibrarySectionKey, name: string) => string | null;
}) {
  const pieces = nameTo
    ? [
        <b key="name" className="font-semibold">
          {text.slice(0, nameTo)}
        </b>,
      ]
    : [];
  let at = nameTo;
  for (const link of [...links].sort((a, b) => a.start - b.start)) {
    const to = linkTo(link.kind === 'skill' ? 'skills' : 'traits', link.name);
    if (!to || link.start < at) continue;
    pieces.push(
      <Fragment key={link.start}>
        {text.slice(at, link.start)}
        <Link className="link" to={to}>
          {text.slice(link.start, link.end)}
        </Link>
      </Fragment>,
    );
    at = link.end;
  }
  return (
    <>
      {pieces}
      {text.slice(at)}
    </>
  );
}
