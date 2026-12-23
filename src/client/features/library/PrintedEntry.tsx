/** Sets an entry on the page. Reading fills it with text, editing with fields. */
import { Fragment, type ReactNode } from 'react';
import type { LibrarySectionKey } from '../../../shared/schemas/campaignLibrary.ts';
import { type PrintedLine, joinAfter, printedPage } from './printLayout.ts';

/** One thing a line of the page says: its text, or null for a rule no text can carry. */
export interface PrintedItem {
  readonly text: string | null;
  /** Its place among the texts, or among the stored rules when it has none. */
  readonly index: number;
}
export interface PlacedLine extends PrintedLine {
  /** Printed right before and after the text. */
  readonly before: string;
  readonly after: string;
  /** The line shares its row, so it takes only the width of its words. */
  readonly shared: boolean;
}

export function PrintedEntry({
  section,
  title,
  buttons,
  itemsOf,
  children: render,
  editing = false,
}: {
  section: LibrarySectionKey;
  title: ReactNode;
  buttons: ReactNode;
  /** What each kind of line says, in order; an empty list prints nothing. */
  itemsOf: (id: string) => readonly PrintedItem[];
  children: (line: PlacedLine, item: PrintedItem) => ReactNode;
  editing?: boolean;
}) {
  const { heading, citation, rows } = printedPage(section);
  const place = (line: PrintedLine, before: string, after: string) =>
    itemsOf(line.line.id).map((item) =>
      render({ ...line, lead: null, before, after, shared: true }, item),
    );
  return (
    <>
      <header className="library-heading relative flex min-w-0 items-start gap-1">
        <div className="flex min-w-0 flex-1 flex-wrap items-baseline gap-x-2 gap-y-0.5">
          {title}
          {heading && place(heading, '(', ')')}
          {citation && itemsOf('source').length > 0 && (
            <span className="ml-auto flex min-w-0 max-w-full flex-wrap justify-end font-medium">
              {place(citation, '', '')}
            </span>
          )}
        </div>
        {buttons}
      </header>
      <div className="library-lines">
        {rows.map((row) => {
          const id = row.lines.map(({ line }) => line.id).join('.');
          if (row.join === null)
            return row.lines.map((line) => (
              <Fragment key={id}>
                {itemsOf(line.line.id).map((item) =>
                  render({ ...line, before: '', after: '', shared: false }, item),
                )}
              </Fragment>
            ));
          const written = row.lines.flatMap((line) =>
            itemsOf(line.line.id).map((item) => ({ line, item })),
          );
          return (
            written.length > 0 && (
              <div
                key={id}
                className={`library-line ${editing ? 'flex flex-wrap items-baseline gap-x-1.5' : ''}`}
              >
                {written.map(({ line, item }, at) => (
                  <Fragment
                    key={`${line.line.id}.${item.text === null ? 'rule' : 'text'}.${item.index}`}
                  >
                    {render(
                      {
                        ...line,
                        before: '',
                        after: joinAfter(row, item.text, at === written.length - 1),
                        shared: true,
                      },
                      item,
                    )}
                    {!editing && ' '}
                  </Fragment>
                ))}
              </div>
            )
          );
        })}
      </div>
    </>
  );
}
