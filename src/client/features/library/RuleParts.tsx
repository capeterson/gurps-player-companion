/** What a rule was understood as: what it changes, by how much, and when. */
import type { MouseEvent } from 'react';
import { Link } from 'react-router-dom';
import type { Breakdown, Part, PartLink, Row } from '../../../shared/domain/entryText/clauses.ts';

export interface PartLinks {
  /** Where a named entry is read, or null when this library does not have it. */
  readonly to: (link: PartLink) => string | null;
  /** Goes there in place of the link itself, once unfinished writing is stored. */
  readonly follow?: ((to: string) => void) | undefined;
}
const SHAPES = { what: 'rule-what', amount: 'rule-amount', when: 'rule-when' } as const;

export function RuleParts({ breakdown, links }: { breakdown: Breakdown; links?: PartLinks }) {
  return (
    <>
      <Rows rows={breakdown.rows} links={links} />
      {breakdown.shown.length > 0 && (
        <span className="rule-shown">Shown only: {breakdown.shown.join(', ')}</span>
      )}
    </>
  );
}

function Rows({ rows, links }: { rows: readonly Row[]; links: PartLinks | undefined }) {
  const joined = rows.some(({ join }) => join);
  return rows.map((row, at) => (
    // biome-ignore lint/suspicious/noArrayIndexKey: rows are drawn once and never reordered.
    <span key={at} className="rule-row">
      {joined && !(at === 0 && row.group) && <i className="rule-join">{row.join}</i>}
      {row.group && (
        <span className="rule-group">
          <Rows rows={row.group} links={links} />
        </span>
      )}
      {row.parts?.map((part, index) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: as above.
        <RulePart key={index} part={part} links={links} />
      ))}
    </span>
  ));
}

function RulePart({ part, links }: { part: Part; links: PartLinks | undefined }) {
  if (part.is === 'word') return <i className="rule-word">{part.text}</i>;
  const shape = SHAPES[part.is];
  return (
    <span className="rule-part">
      <small>
        {part.caption}
        <span className="sr-only">: </span>
      </small>
      <span className="rule-values">
        {part.items.map(({ text, link }) => {
          const to = link && links?.to(link);
          if (!to)
            return (
              <span key={text} className={shape}>
                {text}
              </span>
            );
          const follow = links?.follow;
          const onClick = (event: MouseEvent) => {
            // A new tab leaves the writing where it is.
            if (!follow || event.ctrlKey || event.metaKey || event.shiftKey) return;
            event.preventDefault();
            follow(to);
          };
          return (
            <Link key={text} to={to} className={shape} onClick={onClick}>
              {text}
              <svg width="11" height="11" viewBox="0 0 12 12" aria-hidden="true">
                <path d="M3 9l6-6M4 3h5v5" />
              </svg>
            </Link>
          );
        })}
      </span>
    </span>
  );
}
