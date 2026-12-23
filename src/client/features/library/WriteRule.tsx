import { type KeyboardEvent, useId, useState } from 'react';
import type { EntryLine } from '../../../shared/domain/entryText/contract.ts';
import { useViewportBoundedOverlay } from '../../hooks/useViewportBoundedOverlay.ts';
import { SuggestionList } from './SuggestionList.tsx';

/** The quiet place at the end of an entry where another kind of line begins. */
export function WriteRule({
  lines,
  onStart,
  strip,
  text,
  onChange,
}: {
  /** Kinds that may still be written, in the order the entry prints them. */
  lines: readonly EntryLine[];
  onStart: (line: EntryLine, text: string) => void;
  text: string;
  onChange: (text: string) => void;
  /** Where the kinds are listed instead of under the field. */
  strip: HTMLElement | null;
}) {
  const id = useId();
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);
  const [focused, setFocused] = useState(false);
  const unread = !focused && text.trim() !== '';
  const overlay = useViewportBoundedOverlay<HTMLDivElement>(open, undefined, {
    shiftVertically: true,
  });

  // "Defaults: IQ−5" may be typed or pasted whole.
  const colon = text.indexOf(':');
  const wanted = (colon < 0 ? text : text.slice(0, colon)).trim().toLowerCase();
  const typedText = colon < 0 ? '' : text.slice(colon + 1).trimStart();
  const exact = lines.find((line) => line.label.toLowerCase() === wanted);
  const prefixes: EntryLine[] = [];
  const matches: EntryLine[] = [];
  const examples: EntryLine[] = [];
  if (!exact) {
    for (const line of lines) {
      const label = line.label.toLowerCase();
      if (label.startsWith(wanted)) prefixes.push(line);
      else if (label.includes(wanted)) matches.push(line);
      else if (line.examples.some(({ text }) => text.toLowerCase().includes(wanted)))
        examples.push(line);
    }
  }
  const options = exact ? [exact] : [...prefixes, ...matches, ...examples];
  const current = Math.min(active, options.length - 1);

  function start(line: EntryLine) {
    onStart(line, typedText);
    setOpen(false);
    setActive(0);
  }
  function onKeyDown(event: KeyboardEvent) {
    if (event.nativeEvent.isComposing) return;
    const option = options[current];
    if (event.key === 'Escape' && open) {
      event.stopPropagation();
      setOpen(false);
    } else if ((event.key === 'ArrowDown' || event.key === 'ArrowUp') && option) {
      event.preventDefault();
      setOpen(true);
      const step = event.key === 'ArrowDown' ? 1 : -1;
      setActive(open ? (current + step + options.length) % options.length : 0);
    } else if (event.key === 'Enter') {
      event.preventDefault();
      if (open && option) start(option);
    }
  }

  if (!lines.length && !text) return null;
  return (
    <div className="relative" data-line="write">
      <textarea
        rows={1}
        role="combobox"
        aria-label="Write a rule"
        aria-expanded={open}
        aria-autocomplete="list"
        aria-controls={`${id}-options`}
        aria-activedescendant={open && options.length ? `${id}-option-${current}` : undefined}
        data-entry-field="write"
        placeholder="Write a rule"
        autoComplete="off"
        // Words that no rule has taken block saving, so they are not left looking like text.
        aria-invalid={unread}
        className="block field-sizing-content w-full resize-none bg-transparent py-1.5 text-base outline-none placeholder:text-base-content/60"
        value={text}
        onChange={(event) => {
          onChange(event.target.value);
          setOpen(true);
          setActive(0);
        }}
        onFocus={() => {
          setFocused(true);
          setOpen(true);
        }}
        onClick={() => setOpen(true)}
        onBlur={() => {
          setFocused(false);
          setOpen(false);
        }}
        onKeyDown={onKeyDown}
      />
      {open && (
        <SuggestionList
          id={id}
          label="Kinds of rules"
          options={options.map((line) => ({
            key: line.id,
            title: line.label,
            detail: line.examples[0]?.text,
          }))}
          current={current}
          onPick={(index) => {
            const option = options[index];
            if (option) start(option);
          }}
          strip={strip}
          overlay={overlay}
          className="top-full left-0 max-h-80 w-[34rem]"
        />
      )}
    </div>
  );
}
