import { useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { RuleFix, RuleNote, RuleRead } from '../../../shared/domain/ruleText.ts';
import { useViewportBoundedOverlay } from '../../hooks/useViewportBoundedOverlay.ts';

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

type Mark = { start: number; end: number; className: string };

/**
 * One line of an entry, worded as the book prints it and edited in place.
 *
 * Typing happens in a native text area, so selection, undo, spelling, phone
 * keyboards and composition are the browser's own. The marks behind it are
 * drawn by a copy of the same text; the caller owns the text and its reading.
 */
export function RuleLine({
  label,
  text,
  read,
  suggestions,
  onChange,
  onFocus,
  onBlur,
  onEnter,
  fieldKey,
  rows = false,
  autoFocus = false,
}: {
  label: string;
  text: string;
  read: RuleRead<unknown>;
  suggestions: readonly RuleSuggestion[];
  onChange: (text: string) => void;
  onFocus?: () => void;
  onBlur?: () => void;
  /** Enter ends a line of one row. */
  onEnter?: () => void;
  /** Lets the page find this field again, as `data-entry-field`. */
  fieldKey?: string;
  /** The text may run over several rows. */
  rows?: boolean;
  autoFocus?: boolean;
}) {
  const id = useId();
  const field = useRef<HTMLTextAreaElement>(null);
  const caretMark = useRef<HTMLSpanElement>(null);
  const [caret, setCaret] = useState(text.length);
  const [focused, setFocused] = useState(false);
  const [dismissed, setDismissed] = useState(false);
  const [active, setActive] = useState(0);
  const [anchor, setAnchor] = useState({ left: 0, top: 0 });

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
  const overlay = useViewportBoundedOverlay<HTMLDivElement>(open);

  // biome-ignore lint/correctness/useExhaustiveDependencies: the mark moves with the text.
  useLayoutEffect(() => {
    const mark = caretMark.current;
    if (open && mark)
      setAnchor({ left: mark.offsetLeft, top: mark.offsetTop + mark.offsetHeight + 4 });
  }, [open, nameStart, text]);

  // A line still being typed is unfinished, not wrong.
  const typingAt = (note: RuleNote) =>
    focused && caret >= note.start && caret >= text.trimEnd().length;
  const notes = read.ok || typingAt(read.problem) ? [] : [read.problem];
  const marks: Mark[] = [
    ...(read.ok
      ? read.links.map((link) => ({ ...link, className: 'underline decoration-primary/50' }))
      : []),
    ...notes.map((note) => ({
      start: note.start,
      end: note.end,
      className: 'underline decoration-wavy decoration-error',
    })),
  ].sort((a, b) => a.start - b.start);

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

  const pieces = [];
  let at = 0;
  for (const mark of marks) {
    if (mark.start < at) continue;
    pieces.push(text.slice(at, mark.start));
    pieces.push(
      <span
        key={`${mark.start}-${mark.end}`}
        className={`decoration-[1.5px] underline-offset-4 ${mark.className}`}
      >
        {text.slice(mark.start, mark.end)}
      </span>,
    );
    at = mark.end;
  }
  pieces.push(text.slice(at));

  const shared =
    'col-start-1 row-start-1 m-0 min-w-0 w-full border-0 p-0 text-base leading-relaxed whitespace-pre-wrap [overflow-wrap:anywhere]';
  return (
    <div className="flex min-w-0 flex-wrap items-baseline gap-x-2 rounded-field px-2 py-0.5 focus-within:bg-primary/10 sm:flex-nowrap">
      <label htmlFor={id} className="shrink-0 font-semibold leading-relaxed">
        {label}
        <span aria-hidden="true">:</span>
      </label>
      <div className="relative min-w-0 flex-1 basis-60">
        <div className="grid min-w-0">
          <div aria-hidden="true" className={`${shared} text-transparent`}>
            {pieces}
            {'\u200b'}
          </div>
          {open && (
            <div aria-hidden="true" className={`${shared} invisible`}>
              {text.slice(0, nameStart)}
              <span ref={caretMark}>{'\u200b'}</span>
              {text.slice(nameStart)}
            </div>
          )}
          <textarea
            ref={field}
            id={id}
            data-entry-field={fieldKey}
            rows={1}
            value={text}
            spellCheck={false}
            autoCapitalize="off"
            autoCorrect="off"
            className={`${shared} resize-none overflow-hidden bg-transparent outline-none`}
            role="combobox"
            aria-expanded={open}
            aria-autocomplete="list"
            aria-controls={`${id}-options`}
            aria-activedescendant={open ? `${id}-option-${current}` : undefined}
            aria-invalid={!read.ok && notes.length > 0}
            aria-describedby={notes.length ? `${id}-notes` : undefined}
            onChange={(event) => {
              onChange(rows ? event.target.value : event.target.value.replace(/\s*\n\s*/g, ' '));
              setCaret(event.target.selectionStart);
              setDismissed(false);
              setActive(0);
            }}
            onSelect={(event) => setCaret(event.currentTarget.selectionStart)}
            onFocus={() => {
              setFocused(true);
              onFocus?.();
            }}
            onBlur={() => {
              setFocused(false);
              onBlur?.();
            }}
            onKeyDown={(event) => {
              if (event.nativeEvent.isComposing) return;
              const option = options[current];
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
        </div>
        {open && (
          <div
            ref={overlay}
            id={`${id}-options`}
            // biome-ignore lint/a11y/useSemanticElements: a combobox list follows the caret.
            role="listbox"
            tabIndex={-1}
            aria-label={`${label} suggestions`}
            className="absolute z-30 max-h-64 w-72 max-w-(--viewport-overlay-available-width) overflow-y-auto rounded-box border border-base-300 bg-base-100 p-1 shadow-lg"
            style={{ ...anchor, transform: 'translateX(var(--viewport-overlay-shift-x, 0px))' }}
          >
            {options.map((option, index) => (
              <div
                key={option.name}
                id={`${id}-option-${index}`}
                // biome-ignore lint/a11y/useSemanticElements: see the listbox above.
                role="option"
                tabIndex={-1}
                aria-selected={index === current}
                className={`flex min-h-10 cursor-pointer items-center justify-between gap-4 rounded-field px-3 ${index === current ? 'bg-primary/15' : ''}`}
                onPointerDown={(event) => event.preventDefault()}
                onClick={() => pick(option)}
                onKeyDown={() => {}}
              >
                <span className="font-semibold">{option.name}</span>
                <span className="text-sm text-base-content/70">{option.detail}</span>
              </div>
            ))}
          </div>
        )}
        {notes.length > 0 && (
          <div id={`${id}-notes`} className="space-y-1 pb-1 text-sm" aria-live="polite">
            {notes.map((note) => (
              <div key={note.start} className="flex flex-wrap items-center gap-2">
                <span className="text-error">{note.message}</span>
                {note.fixes.map((fix) => (
                  <button
                    key={fix.text}
                    type="button"
                    className="btn btn-xs h-auto min-h-8 whitespace-normal text-left"
                    onClick={() => applyFix(note, fix)}
                  >
                    {fix.label}
                  </button>
                ))}
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
