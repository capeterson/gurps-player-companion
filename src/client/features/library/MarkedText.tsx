/**
 * A line's words with its rules outlined. Reading makes each outline a button
 * that opens what the rule was understood as; the editor draws the same marks
 * behind its text area.
 */
import {
  type HTMLAttributes,
  type ReactNode,
  type RefObject,
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from 'react';
import type { Clause } from '../../../shared/domain/entryText/clauses.ts';
import { useViewportBoundedOverlay } from '../../hooks/useViewportBoundedOverlay.ts';
import { type PartLinks, RuleParts } from './RuleParts.tsx';

export type Look = 'rule' | 'wrong' | 'unfinished';
export const lookOf = ({ problem }: Clause): Look => (problem ? 'wrong' : 'rule');
/** Clauses of one set are one rule, so they are lit together. */
export const lit = (clauses: readonly Clause[], open: number | null, index: number) =>
  open !== null &&
  (open === index ||
    (clauses[index]?.set !== undefined && clauses[open]?.set === clauses[index]?.set));

export function DrawnText({
  text,
  clauses,
  nameTo = 0,
  next = '',
  open,
  wide = false,
  look = lookOf,
  caret,
  plainName = false,
  markProps,
  opened,
}: {
  text: string;
  clauses: readonly Clause[];
  /** The text up to here is a name of its own, set like a label. */
  nameTo?: number;
  /** What is printed right after the text. */
  next?: string;
  open: number | null;
  /** The one clause is the whole text and has room around it. */
  wide?: boolean;
  look?: (clause: Clause, index: number) => Look;
  /** Drawn inside the name, where the text area's own caret would be a little off. */
  caret?: number | undefined;
  /** The name keeps the shape of its words, where a label's would wrap differently. */
  plainName?: boolean;
  markProps?: (index: number) => HTMLAttributes<HTMLSpanElement>;
  /** Follows the open clause, so that Tab goes from its words into what they mean. */
  opened?: ReactNode;
}) {
  const words = (from: number, to: number, fault?: { start: number; end: number }) => {
    const stops = [from, nameTo, fault?.start ?? from, fault?.end ?? to, to]
      .filter((stop) => stop >= from && stop <= to)
      .sort((a, b) => a - b);
    return stops.slice(1).map((end, index): ReactNode => {
      const start = stops[index] ?? from;
      if (start === end) return null;
      const named = end <= nameTo;
      const part = text.slice(start, end);
      const inside =
        named && caret !== undefined && caret >= start && caret < end ? (
          <>
            {text.slice(start, caret)}
            <span key="caret" className="library-caret" />
            {text.slice(caret, end)}
          </>
        ) : (
          part
        );
      const shown =
        fault && fault.start <= start && end <= fault.end ? (
          <u key={start} className="library-fault">
            {inside}
          </u>
        ) : (
          inside
        );
      return named ? (
        <b key={start} className={plainName ? 'library-name-plain' : 'library-lead'}>
          {shown}
        </b>
      ) : (
        shown
      );
    });
  };
  const drawn: ReactNode[] = [];
  let at = 0;
  clauses.forEach((clause, index) => {
    const { start, end, problem } = clause;
    if (start < at) return;
    drawn.push(...words(at, start));
    const kind = look(clause, index);
    const tight = /^[,;:.)]/.test(text.slice(end) || next);
    drawn.push(
      <span
        key={`${start}.${end}`}
        data-clause={index}
        {...markProps?.(index)}
        className={`library-${kind}${lit(clauses, open, index) ? ' library-lit' : ''}${
          wide ? ' library-wide' : tight ? ' library-tight' : ''
        }`}
      >
        {words(start, end, kind === 'wrong' ? problem : undefined)}
      </span>,
    );
    if (opened && index === open) drawn.push(opened);
    at = end;
  });
  drawn.push(...words(at, text.length));
  return drawn;
}

const GAP = 6;
const EDGE = 8;
/** Beside the clause that was pressed and never over it, inside what can be seen. */
export function BreakdownPopover({
  id,
  label,
  mark,
  children,
  popover,
  lift = false,
}: {
  id: string;
  label: string;
  mark: () => HTMLElement | null | undefined;
  children: ReactNode;
  popover: RefObject<HTMLSpanElement | null>;
  /** Something below the line has to stay in sight. */
  lift?: boolean;
}) {
  useViewportBoundedOverlay(true, popover);
  const place = useCallback(() => {
    const box = popover.current;
    const rows = [...(mark()?.getClientRects() ?? [])].filter(({ width }) => width);
    const [first, last] = [rows[0], rows.at(-1)];
    const home = box?.offsetParent?.getBoundingClientRect();
    if (!box || !first || !last || !home) return;
    const page = box.closest('.library-page');
    const covered = [
      document.querySelector('header'),
      page?.querySelector('.library-controls:not([hidden])'),
      page?.querySelector('.library-entry-bar'),
    ].map((bar) => {
      const rect = bar?.getBoundingClientRect();
      return bar && rect && getComputedStyle(bar).position !== 'static' ? rect.bottom : 0;
    });
    const viewport = window.visualViewport;
    const top = Math.max(viewport?.offsetTop ?? 0, ...covered) + EDGE;
    const bottom = (viewport?.offsetTop ?? 0) + (viewport?.height ?? innerHeight) - EDGE;
    box.style.maxHeight = '';
    const { height, width } = box.getBoundingClientRect();
    const below = bottom - (last.bottom + GAP);
    const above = first.top - GAP - top;
    const under = lift && height <= above ? false : height <= below || below >= above;
    const room = Math.max(0, under ? below : above);
    const tall = Math.min(height, room);
    box.style.maxHeight = `${room}px`;
    box.style.top = `${(under ? last.bottom + GAP : first.top - GAP - tall) - home.top}px`;
    const card = box.closest('.card')?.getBoundingClientRect() ?? home;
    const left = Math.max(card.left + 12, Math.min(first.left, card.right - width - 12));
    box.style.left = `${left - home.left}px`;
  }, [mark, popover, lift]);
  useLayoutEffect(() => {
    place();
    window.addEventListener('resize', place);
    window.visualViewport?.addEventListener('resize', place);
    return () => {
      window.removeEventListener('resize', place);
      window.visualViewport?.removeEventListener('resize', place);
    };
  });
  return (
    <span
      ref={popover}
      id={id}
      // biome-ignore lint/a11y/useSemanticElements: a fieldset cannot stand inside a line of text.
      role="group"
      aria-label={label}
      className="rule-breakdown rule-popover"
    >
      {children}
    </span>
  );
}

/** Marked text to read. */
export function MarkedText({
  text,
  clauses,
  links,
  onEdit,
  ...drawn
}: {
  text: string;
  clauses: readonly Clause[];
  links?: PartLinks;
  /** Offered where a stored rule cannot be used as it stands. */
  onEdit?: (() => void) | undefined;
  nameTo?: number;
  next?: string;
  wide?: boolean;
}) {
  const id = useId();
  const [open, setOpen] = useState<number | null>(null);
  const root = useRef<HTMLSpanElement>(null);
  const popover = useRef<HTMLSpanElement>(null);
  const markAt = useCallback(
    (index: number | null) =>
      root.current?.querySelector<HTMLElement>(`[data-clause="${index}"]`) ?? null,
    [],
  );
  const mark = useCallback(() => markAt(open), [markAt, open]);
  useEffect(() => {
    if (open === null) return;
    const leave = (event: Event) => {
      const target = event.target as Node;
      if (!popover.current?.contains(target) && !markAt(open)?.contains(target)) setOpen(null);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      event.stopPropagation();
      markAt(open)?.focus();
      setOpen(null);
    };
    document.addEventListener('pointerdown', leave);
    document.addEventListener('focusin', leave);
    document.addEventListener('keydown', onKeyDown, true);
    return () => {
      document.removeEventListener('pointerdown', leave);
      document.removeEventListener('focusin', leave);
      document.removeEventListener('keydown', onKeyDown, true);
    };
  }, [open, markAt]);
  const clause = open === null ? undefined : clauses[open];
  const toggle = (index: number) => setOpen((now) => (now === index ? null : index));
  return (
    <span ref={root}>
      <DrawnText
        {...drawn}
        text={text}
        clauses={clauses}
        open={open}
        markProps={(index) => ({
          role: 'button',
          tabIndex: 0,
          'aria-roledescription': clauses[index]?.problem ? 'rule, not understood' : 'rule button',
          'aria-expanded': open === index,
          'aria-controls': open === index ? id : undefined,
          onClick: (event) => {
            // Selecting words opens nothing.
            if (event.detail > 1 || !document.getSelection()?.isCollapsed) setOpen(null);
            else toggle(index);
          },
          onKeyDown: (event) => {
            if (event.key !== 'Enter' && event.key !== ' ') return;
            event.preventDefault();
            toggle(index);
          },
        })}
        opened={
          clause && (
            <BreakdownPopover
              key={`opened.${open}`}
              id={id}
              label={text.slice(clause.start, clause.end)}
              mark={mark}
              popover={popover}
            >
              {clause.breakdown && (
                <RuleParts breakdown={clause.breakdown} {...(links && { links })} />
              )}
              {clause.problem && (
                <span className="rule-row items-center">
                  {clause.problem.message}
                  {onEdit && (
                    <button type="button" className="library-fix" onClick={onEdit}>
                      Edit
                    </button>
                  )}
                </span>
              )}
            </BreakdownPopover>
          )
        }
      />
    </span>
  );
}
/** A phrase that is one rule as a whole. */
export const wholeClause = (text: string, breakdown: Clause['breakdown']): readonly Clause[] =>
  breakdown ? [{ start: 0, end: text.length, breakdown }] : [];
