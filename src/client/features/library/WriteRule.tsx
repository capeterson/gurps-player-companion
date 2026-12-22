import { type KeyboardEvent, useId, useState } from 'react';
import type { EntryLine } from '../../../shared/domain/entryText/contract.ts';
import { useViewportBoundedOverlay } from '../../hooks/useViewportBoundedOverlay.ts';

/** The quiet place at the end of an entry where another kind of line begins. */
export function WriteRule({
  lines,
  onStart,
}: {
  /** Kinds that may still be written, in the order the entry prints them. */
  lines: readonly EntryLine[];
  onStart: (line: EntryLine, text: string) => void;
}) {
  const id = useId();
  const [text, setText] = useState('');
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);
  const overlay = useViewportBoundedOverlay<HTMLDivElement>(open);

  // "Defaults: IQ−5" may be typed or pasted whole.
  const [, typedLabel = '', typedText = ''] = /^\s*([^:]*?)\s*(?::\s*(.*))?$/s.exec(text) ?? [];
  const wanted = typedLabel.toLowerCase();
  const exact = lines.find((line) => line.label.toLowerCase() === wanted);
  const options = exact
    ? [exact]
    : lines.filter(({ label, examples }) =>
        [label, examples[0]?.text ?? ''].some((words) => words.toLowerCase().includes(wanted)),
      );
  const current = Math.min(active, options.length - 1);

  function start(line: EntryLine) {
    onStart(line, line === exact ? typedText : '');
    setText('');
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

  if (!lines.length) return null;
  return (
    <div className="relative px-2">
      <input
        type="text"
        role="combobox"
        aria-label="Write a rule"
        aria-expanded={open}
        aria-autocomplete="list"
        aria-controls={`${id}-kinds`}
        aria-activedescendant={open && options.length ? `${id}-kind-${current}` : undefined}
        data-entry-field="write"
        placeholder="Write a rule"
        autoComplete="off"
        className="w-full bg-transparent py-1.5 text-base outline-none placeholder:text-base-content/60"
        value={text}
        onChange={(event) => {
          setText(event.target.value);
          setOpen(true);
          setActive(0);
        }}
        onFocus={() => setOpen(true)}
        onClick={() => setOpen(true)}
        onBlur={() => setOpen(false)}
        onKeyDown={onKeyDown}
      />
      {open && (
        <div
          ref={overlay}
          id={`${id}-kinds`}
          // biome-ignore lint/a11y/useSemanticElements: a combobox list with an example per option.
          role="listbox"
          tabIndex={-1}
          aria-label="Kinds of rules"
          className="absolute top-full left-2 z-30 max-h-80 w-[34rem] max-w-(--viewport-overlay-available-width) overflow-y-auto rounded-box border border-base-300 bg-base-100 p-1 shadow-lg"
          style={{ transform: 'translateX(var(--viewport-overlay-shift-x, 0px))' }}
        >
          {options.map((line, index) => (
            <div
              key={line.id}
              id={`${id}-kind-${index}`}
              // biome-ignore lint/a11y/useSemanticElements: see the listbox above.
              role="option"
              tabIndex={-1}
              aria-selected={index === current}
              className={`flex min-h-11 cursor-pointer flex-wrap items-center gap-x-4 rounded-field px-3 py-1.5 ${index === current ? 'bg-primary/15' : ''}`}
              onPointerDown={(event) => event.preventDefault()}
              onClick={() => start(line)}
              onKeyDown={() => {}}
            >
              <span className="font-semibold">{line.label}:</span>
              <span className="min-w-0 text-base-content/75 [overflow-wrap:anywhere]">
                {line.examples[0]?.text}
              </span>
            </div>
          ))}
          {!options.length && (
            <p className="px-3 py-2 text-base-content/75">No kind of rule by that name.</p>
          )}
        </div>
      )}
    </div>
  );
}
