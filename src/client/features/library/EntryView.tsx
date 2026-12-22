/** A library entry to read: the lines it prints, then its description. */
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
import { type EntryAccess, accessSentence, linksIn, unwritableSummary } from './entrySummaries.ts';
import type { LibraryRow } from './librarySections.ts';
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
}) {
  const { flashProps } = useFlashState(
    undefined,
    undefined,
    `${LIBRARY_CLASSES[section].entityClass}:${row.id}:`,
  );
  const prose = 'notes' in row ? row.notes : 'description' in row ? row.description : null;
  const evidence = 'extraction' in row && isOwner ? row.extraction : null;
  return (
    <article aria-label={row.name} className="card card-border min-w-0 bg-base-100">
      <div className="flex min-w-0 flex-col gap-3 p-4 sm:p-5">
        <header className={`flex min-w-0 items-start gap-1 ${DRAFT_FIELD_CLASS}`} {...flashProps}>
          <h3
            id="library-entry-heading"
            tabIndex={-1}
            className="min-w-0 flex-1 font-display text-2xl font-semibold outline-none [overflow-wrap:anywhere]"
          >
            {row.name}
          </h3>
          {isOwner && (
            <>
              <DraftResumeButton
                hasDraft={hasDraft}
                label={row.name}
                onClick={onEdit}
                size={18}
                className="btn btn-ghost btn-square btn-sm min-h-10 min-w-10"
              />
              <ActionMenu label={`More for ${row.name}`} actions={actions} />
            </>
          )}
        </header>
        <div className="flex flex-col gap-1">
          {ENTRY_LINES[section]
            .filter((line) => isOwner || !OWNER_LINES.includes(line.id))
            .flatMap((line) => {
              const rules = line.rules(row, context);
              if (line.id === 'access')
                return rules.map((rule) => (
                  <p key="access">{accessSentence(rule as EntryAccess)}</p>
                ));
              const texts = rules.map((rule) => line.write(rule, context));
              if (texts.includes(null))
                return [
                  <p key={line.id}>
                    <b className="font-semibold">{line.label}:</b> {unwritableSummary(line, row)}
                  </p>,
                ];
              return texts.map((text, index) => (
                <p
                  key={`${line.id}.${index}`}
                  className="whitespace-pre-line [overflow-wrap:anywhere]"
                >
                  <b className="font-semibold">{line.label}:</b>{' '}
                  <LinkedText
                    text={text ?? ''}
                    links={linksIn(line, text ?? '', context)}
                    linkTo={linkTo}
                  />
                </p>
              ));
            })}
        </div>
        {prose && <Markdown source={prose} />}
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
  links,
  linkTo,
}: {
  text: string;
  links: readonly RuleLink[];
  linkTo: (section: LibrarySectionKey, name: string) => string | null;
}) {
  const pieces = [];
  let at = 0;
  for (const link of [...links].sort((a, b) => a.start - b.start)) {
    const to = linkTo(link.kind === 'skill' ? 'skills' : 'traits', link.name);
    if (!to || link.start < at) continue;
    pieces.push(text.slice(at, link.start));
    pieces.push(
      <Link key={link.start} className="link" to={to}>
        {text.slice(link.start, link.end)}
      </Link>,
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
