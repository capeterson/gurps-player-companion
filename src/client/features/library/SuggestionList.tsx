import { type CSSProperties, type ReactNode, type Ref, useLayoutEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { AppIcon } from '../../components/ui/AppIcon.tsx';

export interface Suggestion {
  readonly key: string;
  readonly title: ReactNode;
  readonly detail?: ReactNode;
}

/**
 * The options of an editor field: a list under the caret, or, on small screens,
 * a strip that sits on the keyboard and opens into the same list. Pressing an
 * option never takes the caret out of its field.
 */
export function SuggestionList({
  id,
  label,
  options,
  current,
  onPick,
  strip,
  overlay,
  className = '',
  style,
}: {
  /** Prefixes `-options` and each `-option-N`, for the field's ARIA attributes. */
  id: string;
  label: string;
  options: readonly Suggestion[];
  current: number;
  onPick: (index: number) => void;
  /** The strip to show the options in, when there is one. */
  strip: HTMLElement | null;
  overlay: Ref<HTMLDivElement>;
  className?: string;
  style?: CSSProperties;
}) {
  const [expanded, setExpanded] = useState(false);
  const inStrip = strip !== null;
  const chips = inStrip && !expanded;
  useLayoutEffect(() => {
    const option = document.getElementById(`${id}-option-${current}`);
    const list = option?.parentElement;
    if (!option || !list) return;
    const rect = option.getBoundingClientRect();
    const box = list.getBoundingClientRect();
    if (rect.left < box.left) list.scrollLeft += rect.left - box.left;
    else if (rect.right > box.right)
      // An option wider than the strip keeps its start in view.
      list.scrollLeft += Math.min(rect.right - box.right, rect.left - box.left);
    if (rect.top < box.top) list.scrollTop += rect.top - box.top;
    else if (rect.bottom > box.bottom) list.scrollTop += rect.bottom - box.bottom;
  }, [id, current]);
  const list = (
    <div
      ref={inStrip ? undefined : overlay}
      id={`${id}-options`}
      // biome-ignore lint/a11y/useSemanticElements: a combobox list follows the caret.
      role="listbox"
      tabIndex={-1}
      aria-label={label}
      className={
        chips
          ? 'flex min-w-0 flex-1 gap-2 overflow-x-auto [scrollbar-width:none]'
          : inStrip
            ? 'max-h-[40dvh] min-w-0 flex-1 overflow-y-auto'
            : `absolute z-30 max-w-(--viewport-overlay-available-width) overflow-y-auto rounded-box border border-base-300 bg-base-100 p-1 shadow-lg ${className}`
      }
      style={
        inStrip
          ? undefined
          : {
              ...style,
              maxHeight: 'min(16rem, var(--viewport-overlay-available-height, 40dvh))',
              transform:
                'translate(var(--viewport-overlay-shift-x, 0px), var(--viewport-overlay-shift-y, 0px))',
            }
      }
    >
      {options.map((option, index) => (
        <div
          key={option.key}
          id={`${id}-option-${index}`}
          // biome-ignore lint/a11y/useSemanticElements: see the listbox above.
          role="option"
          tabIndex={-1}
          aria-selected={index === current}
          className={
            chips
              ? `flex min-h-10 max-w-full shrink-0 cursor-pointer items-center whitespace-nowrap rounded-field border border-base-300 px-3 font-semibold ${index === current ? 'bg-primary/15' : 'bg-base-100'}`
              : `flex min-h-10 cursor-pointer flex-wrap items-center gap-x-4 rounded-field px-3 py-1.5 ${index === current ? 'bg-primary/15' : ''}`
          }
          onPointerDown={(event) => event.preventDefault()}
          onClick={() => onPick(index)}
          onKeyDown={(event) => {
            if (event.key === 'Enter' || event.key === ' ') {
              event.preventDefault();
              onPick(index);
            }
          }}
        >
          <span className={chips ? 'truncate font-semibold' : 'font-semibold'}>{option.title}</span>
          {!chips && option.detail && (
            <span className="min-w-0 text-base-content/75 [overflow-wrap:anywhere]">
              {option.detail}
            </span>
          )}
        </div>
      ))}
      {!options.length && <p className="px-3 py-2 text-base-content/75">Nothing by that name.</p>}
    </div>
  );
  if (!inStrip) return list;
  return createPortal(
    <>
      {list}
      <button
        type="button"
        aria-label={expanded ? 'Show fewer' : 'Show all with details'}
        aria-expanded={expanded}
        className="btn btn-ghost btn-square btn-sm min-h-10 min-w-10 self-end"
        onPointerDown={(event) => event.preventDefault()}
        onClick={() => setExpanded((open) => !open)}
      >
        <AppIcon name="chevronDown" size={18} className={expanded ? '' : 'rotate-180'} />
      </button>
    </>,
    strip,
  );
}
