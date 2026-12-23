import {
  type MouseEvent,
  type PointerEvent,
  useCallback,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { createPortal } from 'react-dom';
import { type Clause, breakdownText } from '../../../shared/domain/entryText/clauses.ts';
import type { RuleFix, RuleNote } from '../../../shared/domain/ruleText.ts';
import { useViewportBoundedOverlay } from '../../hooks/useViewportBoundedOverlay.ts';
import { Lead } from './EntryView.tsx';
import { BreakdownPopover, DrawnText, lookOf } from './MarkedText.tsx';
import { type PartLinks, RuleParts } from './RuleParts.tsx';
import { SuggestionList } from './SuggestionList.tsx';
import { nameEnd } from './printLayout.ts';

export interface RuleSuggestion {
  readonly name: string;
  readonly detail?: string | undefined;
}

const SUGGESTED_AT_ONCE = 6;
/** Names run to a handful of words; looking further back would only cost time. */
const LONGEST_NAME_WORDS = 6;
/** Words that join rules together. On their own they are never the start of a name. */
const JOINING_WORDS = /^(?:or|and|in|to|of|the|with|at|on|for)\s*$/;

/**
 * The name being typed at the caret and the names it may become. The longest
 * run of words that begins a name wins, so any wording may stand before it.
 */
export function suggestNames(
  text: string,
  caret: number,
  suggestions: readonly RuleSuggestion[],
): { start: number; options: readonly RuleSuggestion[] } {
  const none = { start: caret, options: [] };
  if (!suggestions.length) return none;
  const before = text.slice(0, caret);
  const clause = before.slice(
    Math.max(...[...',;:("\n'].map((mark) => before.lastIndexOf(mark))) + 1,
  );
  const starts = [...clause.matchAll(/(?<![\p{L}\p{N}'’])[\p{L}\p{N}]/gu)]
    .slice(-LONGEST_NAME_WORDS)
    .map((word) => caret - clause.length + word.index);
  for (const start of starts) {
    const wanted = before.slice(start).toLowerCase();
    if (wanted.length < 2 || JOINING_WORDS.test(wanted)) continue;
    const first: RuleSuggestion[] = [];
    const inside: RuleSuggestion[] = [];
    for (const suggestion of suggestions) {
      const name = suggestion.name.toLowerCase();
      if (name === wanted) return none;
      if (name.startsWith(wanted)) first.push(suggestion);
      else if (name.includes(` ${wanted}`)) inside.push(suggestion);
    }
    if (first.length || inside.length)
      return { start, options: [...first, ...inside].slice(0, SUGGESTED_AT_ONCE) };
  }
  return none;
}

/** A press that moves or lasts longer than this selects words instead. */
const PRESS_DISTANCE = 6;
const PRESS_MS = 500;
/** The clause the caret stands in, or the last one before it. */
const clauseAt = (clauses: readonly Clause[], caret: number) =>
  clauses.findLastIndex(({ start }) => start <= caret);
/** A correction as it will read, in the quotation marks a book prints. */
const fixText = ({ text, label }: RuleFix) => text.trim().replace(/"([^"\\]*)"/g, '“$1”') || label;

/**
 * One line of an entry, worded as the book prints it and edited in place.
 *
 * Typing happens in a native text area, so selection, undo, spelling, phone
 * keyboards and composition are the browser's own. The marks behind it are
 * drawn by a copy of the same text; the caller owns the text and its clauses.
 */
export function RuleLine({
  label,
  text,
  clauses,
  links,
  lead = `${label}:`,
  before = '',
  after = '',
  named = null,
  shared = false,
  strip = null,
  panel = null,
  lift = false,
  wide = false,
  suggestions,
  onChange,
  onBlur,
  onEnter,
  fieldKey,
  rows = false,
  autoFocus = false,
  submitted = false,
}: {
  /** The field's accessible name, and what an empty one is called. */
  label: string;
  /** The bold words printed before the text. */
  lead?: string | null;
  /** Marks printed around the text, such as brackets. */
  before?: string;
  after?: string;
  /** The text opens with a name of its own, set bold up to this mark. */
  named?: ':' | ',' | null;
  /** The line shares its row with others and is as wide as its words. */
  shared?: boolean;
  /** Where suggestions go instead of under the caret. */
  strip?: HTMLElement | null;
  /** Where a pressed rule is explained instead of beside it. */
  panel?: HTMLElement | null;
  /** Something below this line has to stay in sight. */
  lift?: boolean;
  /** The mark of the one value here has room around it. */
  wide?: boolean;
  text: string;
  /** What the text says, and what could not be understood. */
  clauses: readonly Clause[];
  links?: PartLinks | undefined;
  suggestions: readonly RuleSuggestion[];
  onChange: (text: string) => void;
  onBlur?: () => void;
  /** Enter ends a line of one row. */
  onEnter?: () => void;
  /** Lets the page find this field again, as `data-entry-field`. */
  fieldKey?: string;
  /** The text may run over several rows. */
  rows?: boolean;
  autoFocus?: boolean;
  submitted?: boolean;
}) {
  const id = useId();
  const field = useRef<HTMLTextAreaElement>(null);
  const caretMark = useRef<HTMLSpanElement>(null);
  const [caret, setCaret] = useState(text.length);
  const [focused, setFocused] = useState(false);
  const [dismissed, setDismissed] = useState(false);
  const [active, setActive] = useState(0);
  const [anchor, setAnchor] = useState({ left: 0, top: 0 });
  const leadMark = useRef<HTMLLabelElement>(null);
  const [indent, setIndent] = useState(0);

  useLayoutEffect(() => {
    const input = field.current;
    if (!autoFocus || !input) return;
    input.focus();
    input.setSelectionRange(input.value.length, input.value.length);
  }, [autoFocus]);

  const { start: nameStart, options } = useMemo(
    () => suggestNames(text, caret, focused && !dismissed ? suggestions : []),
    [focused, dismissed, text, caret, suggestions],
  );
  const open = options.length > 0;
  const current = Math.min(active, options.length - 1);
  const overlay = useViewportBoundedOverlay<HTMLDivElement>(open, undefined, {
    shiftVertically: true,
  });

  // biome-ignore lint/correctness/useExhaustiveDependencies: the mark moves with the text.
  useLayoutEffect(() => {
    const mark = caretMark.current;
    if (open && mark)
      setAnchor({ left: mark.offsetLeft, top: mark.offsetTop + mark.offsetHeight + 4 });
  }, [open, nameStart, text]);

  // The text runs on from its bold opening words and wraps back under them.
  useLayoutEffect(() => {
    const words = leadMark.current;
    if (!words) {
      setIndent(0);
      return;
    }
    const measure = () => setIndent(words.getBoundingClientRect().width);
    measure();
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(measure);
    observer?.observe(words);
    return () => observer?.disconnect();
  }, []);

  // The clause being typed is unfinished, not wrong. It is judged once the caret leaves it.
  const [typing, setTyping] = useState(false);
  const at = clauseAt(clauses, caret);
  const unfinished = !submitted && focused && typing ? at : -1;
  const notes = clauses.flatMap(({ problem }, index) =>
    problem && index !== unfinished ? [problem] : [],
  );
  const [selecting, setSelecting] = useState(false);
  function moveCaret({ selectionStart: next, selectionEnd }: HTMLTextAreaElement) {
    setSelecting(selectionEnd !== next);
    if (next === caret) return;
    const to = clauseAt(clauses, next);
    if (to !== at) setTyping(false);
    setCaret(next);
    if (pressed !== null && clauses[to]?.breakdown) setPressed(to);
  }

  const [pressed, setPressed] = useState<number | null>(null);
  const popover = useRef<HTMLSpanElement>(null);
  const copy = useRef<HTMLSpanElement>(null);
  const markOf = useCallback(
    () => copy.current?.querySelector<HTMLElement>(`[data-clause="${pressed}"]`),
    [pressed],
  );
  const explained = pressed === null || open ? undefined : clauses[pressed]?.breakdown;
  const press = useRef({ x: 0, y: 0, at: 0 });
  /** The rule drawn under the pointer; between two rows the nearer one counts. */
  function ruleUnder({ clientX, clientY }: MouseEvent) {
    let nearest: { index: number; away: number } | null = null;
    for (const mark of copy.current?.querySelectorAll<HTMLElement>('[data-clause]') ?? []) {
      const index = Number(mark.dataset.clause);
      if (!clauses[index]?.breakdown) continue;
      for (const { left, right, top, bottom, height } of mark.getClientRects()) {
        if (clientX < left || clientX > right) continue;
        const away = Math.max(top - clientY, clientY - bottom, 0);
        if (away <= height / 3 && (!nearest || away < nearest.away)) nearest = { index, away };
      }
    }
    return nearest?.index ?? null;
  }
  function onClick(event: MouseEvent<HTMLTextAreaElement>) {
    const { selectionStart, selectionEnd } = event.currentTarget;
    const { x, y, at: since } = press.current;
    const still =
      Math.hypot(event.clientX - x, event.clientY - y) <= PRESS_DISTANCE &&
      event.timeStamp - since <= PRESS_MS;
    // Names are offered while they are typed, not when the caret is put in one.
    setDismissed(true);
    setPressed(
      event.detail > 1 || event.shiftKey || selectionStart !== selectionEnd || !still
        ? null
        : ruleUnder(event),
    );
  }
  // On a phone the pressed words stay in view above what they mean.
  useLayoutEffect(() => {
    const words = explained && panel ? markOf()?.getBoundingClientRect() : undefined;
    const top = panel?.parentElement?.getBoundingClientRect().top;
    if (words && top !== undefined && words.bottom > top - 8)
      window.scrollBy(0, words.bottom - top + 8);
  }, [explained, panel, markOf]);

  // A name is set like a label, in other letters than the text area's own. The
  // first row is moved by the difference, so everything after the name agrees.
  const nameTo = nameEnd(text, named);
  const name = text.slice(0, nameTo);
  const ownName = useRef<HTMLSpanElement>(null);
  const setName = useRef<HTMLElement>(null);
  const [fit, setFit] = useState({ shift: 0, plain: false });
  // biome-ignore lint/correctness/useExhaustiveDependencies: measured again for each name.
  useLayoutEffect(() => {
    const [own, set] = [ownName.current, setName.current];
    if (!own || !set) return;
    const measure = () => {
      const width = (element: HTMLElement) => element.getBoundingClientRect().width;
      const room = field.current?.clientWidth ?? 0;
      const plain = Math.max(width(own), width(set)) + indent > room;
      const shift = plain ? 0 : width(set) - width(own);
      setFit((old) => (old.shift === shift && old.plain === plain ? old : { shift, plain }));
    };
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(measure);
    for (const element of [own, set, field.current]) if (element) observer.observe(element);
    return () => observer.disconnect();
  }, [name, indent]);
  const drawsName = nameTo > 0 && !fit.plain;

  /** Through the browser's own editing command, so the change can be undone. */
  function replace(start: number, end: number, next: string) {
    const input = field.current;
    if (!input) return;
    input.focus();
    input.setSelectionRange(start, end);
    if (!document.execCommand?.('insertText', false, next)) {
      onChange(text.slice(0, start) + next + text.slice(end));
      setCaret(start + next.length);
    }
    setDismissed(true);
  }
  const pick = (option: RuleSuggestion) => replace(nameStart, caret, option.name);
  const applyFix = (note: RuleNote, fix: RuleFix) => replace(note.start, note.end, fix.text);

  // The copy of the text sizes the field, so an empty one is as wide as its label.
  const shape =
    'library-type col-start-1 row-start-1 m-0 min-w-0 border-0 p-0 leading-[1.75] [word-spacing:inherit] whitespace-pre-wrap [overflow-wrap:anywhere]';
  const placed = indent ? { textIndent: `${indent}px` } : undefined;
  const typedAt =
    indent || (drawsName && fit.shift)
      ? { textIndent: `${indent + (drawsName ? fit.shift : 0)}px` }
      : undefined;
  const caretInName = drawsName && focused && !selecting && caret < nameTo;
  const control = (
    <span
      className={`relative ${shared ? 'inline-grid max-w-full' : 'grid min-w-0'} ${wide ? 'library-roomy' : ''}`}
    >
      {lead && (
        <label
          ref={leadMark}
          htmlFor={id}
          className="absolute top-0 left-0 z-1 leading-[1.75] whitespace-pre"
        >
          <Lead>{lead}</Lead>
        </label>
      )}
      {nameTo > 0 && (
        <span aria-hidden="true" className="library-type library-measure">
          <span ref={ownName}>{name}</span>
          <b ref={setName} className="library-lead">
            {name}
          </b>
        </span>
      )}
      <span
        ref={copy}
        aria-hidden="true"
        className={`${shape} ${drawsName ? '' : 'text-transparent'}`}
        style={placed}
      >
        {text ? (
          <DrawnText
            text={text}
            clauses={clauses}
            nameTo={nameTo}
            plainName={fit.plain}
            next={after}
            open={explained ? pressed : null}
            wide={wide}
            caret={caretInName ? caret : undefined}
            look={(clause, index) =>
              clause.problem && index === unfinished ? 'unfinished' : lookOf(clause)
            }
          />
        ) : notes.length ? (
          <span className="library-wrong">{label}</span>
        ) : (
          label
        )}
        {'\u200b'}
      </span>
      {open && !strip && (
        <span aria-hidden="true" className={`${shape} invisible`} style={typedAt}>
          {text.slice(0, nameStart)}
          <span ref={caretMark}>{'\u200b'}</span>
          {text.slice(nameStart)}
        </span>
      )}
      <textarea
        ref={field}
        id={id}
        data-entry-field={fieldKey}
        rows={1}
        value={text}
        placeholder={label}
        spellCheck={false}
        autoCapitalize="off"
        autoCorrect="off"
        className={`${shape} w-0 min-w-full resize-none overflow-hidden bg-transparent outline-none placeholder:text-base-content/50 ${drawsName ? 'library-ghost' : ''} ${caretInName ? 'caret-transparent' : ''}`}
        style={typedAt}
        role="combobox"
        aria-label={label}
        aria-expanded={open}
        aria-autocomplete="list"
        aria-controls={`${id}-options`}
        aria-activedescendant={open ? `${id}-option-${current}` : undefined}
        aria-invalid={notes.length > 0}
        aria-describedby={notes.map((_, index) => `${id}-note-${index}`).join(' ') || undefined}
        onChange={(event) => {
          onChange(rows ? event.target.value : event.target.value.replace(/\s*\n\s*/g, ' '));
          setCaret(event.target.selectionStart);
          setTyping(true);
          setPressed(null);
          setDismissed(false);
          setActive(0);
        }}
        onSelect={(event) => moveCaret(event.currentTarget)}
        onPointerDown={(event: PointerEvent) => {
          press.current = { x: event.clientX, y: event.clientY, at: event.timeStamp };
        }}
        onClick={onClick}
        onFocus={() => setFocused(true)}
        onBlur={(event) => {
          setFocused(false);
          setTyping(false);
          // Tab goes on into the links of what is open.
          const to = event.relatedTarget;
          if (!popover.current?.contains(to) && !panel?.contains(to)) setPressed(null);
          onBlur?.();
        }}
        onKeyDown={(event) => {
          if (event.nativeEvent.isComposing) return;
          const option = options[current];
          if (event.key === 'ArrowDown' && event.altKey) {
            event.preventDefault();
            if (!open && clauses[at]?.breakdown) setPressed(at);
            return;
          }
          if (event.key === 'Escape' && explained) {
            event.stopPropagation();
            setPressed(null);
            return;
          }
          // The phone's panel is last in the page, so Tab has to be taken there.
          const link =
            event.key === 'Tab' && !event.shiftKey && explained && !open
              ? panel?.querySelector<HTMLElement>('a[href]')
              : null;
          if (link) {
            event.preventDefault();
            link.focus();
            return;
          }
          if (!open || !option) {
            if (event.key !== 'Enter' || rows) return;
            event.preventDefault();
            onEnter?.();
            return;
          }
          if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
            event.preventDefault();
            const step = event.key === 'ArrowDown' ? 1 : -1;
            setActive((current + step + options.length) % options.length);
          } else if (event.key === 'Enter' || event.key === 'Tab') {
            event.preventDefault();
            pick(option);
          } else if (event.key === 'Escape') {
            event.stopPropagation();
            setDismissed(true);
          }
        }}
      />
      {open && (
        <SuggestionList
          id={id}
          label={`${label} suggestions`}
          options={options.map(({ name, detail }) => ({ key: name, title: name, detail }))}
          current={current}
          onPick={(index) => {
            const option = options[index];
            if (option) pick(option);
          }}
          strip={strip}
          overlay={overlay}
          className="max-h-64 w-72"
          style={anchor}
        />
      )}
      {explained &&
        clauses[pressed ?? 0] &&
        (panel ? (
          createPortal(
            <span
              className="rule-breakdown"
              onKeyDown={(event) => {
                const all = event.currentTarget.querySelectorAll('a[href]');
                const end = event.shiftKey ? all[0] : all[all.length - 1];
                const leaving = event.key === 'Tab' && event.target === end;
                if (event.key !== 'Escape' && !leaving) return;
                event.preventDefault();
                event.stopPropagation();
                field.current?.focus();
                // Forward out of the last link closes, so the next Tab moves on.
                if (event.key === 'Escape' || !event.shiftKey) setPressed(null);
              }}
              onBlur={(event) => {
                if (event.currentTarget.contains(event.relatedTarget)) return;
                if (event.relatedTarget !== field.current) setPressed(null);
              }}
            >
              <RuleParts breakdown={explained} {...(links && { links })} />
            </span>,
            panel,
          )
        ) : (
          // Only its links take keys, and Escape gives the caret back.
          <span
            onKeyDown={(event) => {
              if (event.key !== 'Escape') return;
              event.stopPropagation();
              setPressed(null);
              field.current?.focus();
            }}
            onBlur={(event) => {
              if (event.currentTarget.contains(event.relatedTarget)) return;
              if (event.relatedTarget !== field.current) setPressed(null);
            }}
          >
            <BreakdownPopover
              key={pressed}
              id={`${id}-parts`}
              label={text.slice(clauses[pressed ?? 0]?.start, clauses[pressed ?? 0]?.end)}
              mark={markOf}
              popover={popover}
              lift={lift}
            >
              <RuleParts breakdown={explained} {...(links && { links })} />
            </BreakdownPopover>
          </span>
        ))}
      <span aria-live="polite" className="sr-only">
        {explained ? breakdownText(explained) : ''}
      </span>
    </span>
  );
  return (
    <>
      {shared ? (
        <span className="library-field">
          {before}
          {control}
          {after}
        </span>
      ) : (
        control
      )}
      {notes.length > 0 && (
        <div className="order-1 basis-full" aria-live="polite">
          {notes.map((note, index) => (
            <div key={`${note.start}.${note.message}`} className="library-note">
              <svg width="17" height="17" viewBox="0 0 24 24" aria-hidden="true">
                <circle cx="12" cy="12" r="9.5" />
                <path d="M12 7v6M12 16.8v.1" />
              </svg>
              <span id={`${id}-note-${index}`}>
                {notes.length > 1 && (
                  <span className="sr-only">{text.slice(note.start, note.end)}: </span>
                )}
                {(note.fixes.length > 0 && note.brief) || note.message}
              </span>
              {note.fixes.map((fix) => (
                <button
                  key={fix.text}
                  type="button"
                  className="library-fix"
                  onClick={() => applyFix(note, fix)}
                >
                  {fixText(fix)}
                </button>
              ))}
            </div>
          ))}
        </div>
      )}
    </>
  );
}
