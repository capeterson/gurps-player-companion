/**
 * Shared free-text picker built on React Aria's ComboBox.
 *
 * Typing reports through `onChange`; choosing a suggestion reports only
 * through `onPick` (callers that want the input to show the pick update their
 * own value there). React Aria provides the combobox semantics, virtual focus,
 * keyboard navigation and scrolling of the highlighted option. On top of that:
 *
 * - The selection stays uncommitted (`selectedKey` null) so a pick never echoes
 *   the option text back through `onChange`, which would clear the caller's
 *   library link.
 * - After a pick, Escape or blur the list stays closed until the user types or
 *   focuses the field again; late results never reopen it.
 * - `staleOptions` keeps older results visible but not selectable while the
 *   current query is still loading.
 * - `failureMessage` replaces the list when suggestions could not be loaded, so
 *   a failure is not mistaken for "no matches" (an empty list stays closed).
 * - Scrolling the page never dismisses the panel: React Aria closes a non-modal
 *   popover when an ancestor of its trigger scrolls, which would drop the list
 *   whenever the sheet reflows and the field is scrolled back into view. The
 *   popover is open exactly while the ComboBox is, and only Escape, blur, a pick
 *   or empty results close it.
 * - The keyboard-active option is scrolled into the list's visible area in the
 *   same commit that moves `aria-activedescendant`. React Aria's own scroll
 *   waits for the next animation frame, so the announced option could sit
 *   outside the list until then.
 * - The panel portals into an enclosing native dialog so it stays inside the
 *   modal's top layer and focus trap, and the shared viewport hook keeps it
 *   within the visual viewport. A field hidden by a closing disclosure closes it.
 */

import {
  type ContextType,
  type KeyboardEvent,
  type ReactNode,
  type RefObject,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import {
  ComboBox,
  ComboBoxStateContext,
  Input,
  type InputProps,
  ListBox,
  ListBoxItem,
  Popover,
} from 'react-aria-components';
import { useViewportBoundedOverlay } from '../../hooks/useViewportBoundedOverlay.ts';

type PickerState = NonNullable<ContextType<typeof ComboBoxStateContext>>;

export type PickerInputProps = Omit<
  InputProps,
  'value' | 'defaultValue' | 'onChange' | 'type' | 'className' | 'style' | 'children'
> & {
  className?: string;
  'data-flashing'?: string;
  'data-flash-parity'?: string;
};

export interface PickerComboboxProps<T> {
  value: string;
  /** User typing only; picks never echo here. */
  onChange: (value: string) => void;
  onPick: (option: T) => void;
  options: readonly T[];
  /** The options belong to an earlier query: show them, but do not allow selection. */
  staleOptions?: boolean;
  /** Shown in place of the list when suggestions could not be loaded. */
  failureMessage?: string | null;
  /** A query is loading and no options are shown yet. */
  busy?: boolean;
  getOptionKey: (option: T) => string;
  /** Plain text for the option, used for announcements. */
  getOptionText: (option: T) => string;
  renderOption: (option: T, highlighted: boolean) => ReactNode;
  'aria-label'?: string | undefined;
  placeholder?: string | undefined;
  className?: string;
  inputClassName?: string;
  inputProps?: PickerInputProps | undefined;
  disabled?: boolean | undefined;
  /** Controls rendered after the input inside the picker. */
  children?: ReactNode;
}

interface Item<T> {
  id: string;
  option: T;
}

const NO_ITEMS: never[] = [];

/** Exposes React Aria's combobox state to the picker that owns the ComboBox. */
function StateBridge({ stateRef }: { stateRef: RefObject<PickerState | null> }) {
  const state = useContext(ComboBoxStateContext);
  useLayoutEffect(() => {
    stateRef.current = state;
  });
  return null;
}

/**
 * Keeps the active option inside the scrolling list's visible area. Runs as a
 * layout effect so the scroll lands before the browser paints or reports
 * geometry for the commit that changed the active option.
 */
function ActiveOptionInView({
  inputRef,
  listRef,
}: {
  inputRef: RefObject<HTMLInputElement | null>;
  listRef: RefObject<HTMLDivElement | null>;
}) {
  const state = useContext(ComboBoxStateContext);
  const isOpen = state?.isOpen ?? false;
  const focusedKey = state?.selectionManager.focusedKey ?? null;
  const collection = state?.collection;
  useLayoutEffect(() => {
    if (!isOpen || focusedKey == null || !collection) return;
    const list = listRef.current;
    const optionId = inputRef.current?.getAttribute('aria-activedescendant');
    const option = optionId ? document.getElementById(optionId) : null;
    if (!list || !option || !list.contains(option)) return;
    const visibleTop = list.getBoundingClientRect().top + list.clientTop;
    const visibleBottom = visibleTop + list.clientHeight;
    const { top, bottom } = option.getBoundingClientRect();
    if (top < visibleTop) list.scrollTop -= visibleTop - top;
    else if (bottom > visibleBottom) list.scrollTop += bottom - visibleBottom;
  }, [isOpen, focusedKey, collection, inputRef, listRef]);
  return null;
}

export function PickerCombobox<T>({
  value,
  onChange,
  onPick,
  options,
  staleOptions = false,
  failureMessage = null,
  busy = false,
  getOptionKey,
  getOptionText,
  renderOption,
  'aria-label': ariaLabel,
  placeholder,
  className = '',
  inputClassName = '',
  inputProps,
  disabled = false,
  children,
}: PickerComboboxProps<T>) {
  const inputRef = useRef<HTMLInputElement | null>(null);
  const stateRef = useRef<PickerState | null>(null);
  const [focused, setFocused] = useState(false);
  const [open, setOpen] = useState(false);
  // Closed by the user (Escape, blur, pick) or by an empty result: stay closed
  // until they type or focus again.
  const [quiet, setQuiet] = useState(false);
  // A pick hides its suggestions until the user edits the text again.
  const [picked, setPicked] = useState(false);
  const panelRef = useViewportBoundedOverlay<HTMLDivElement>(open);
  const listRef = useRef<HTMLDivElement | null>(null);
  // Callers pass inline key functions; rebuild the collection only when the options change.
  const optionKey = useRef(getOptionKey);
  optionKey.current = getOptionKey;

  const items = useMemo<Item<T>[]>(
    () =>
      picked ? NO_ITEMS : options.map((option) => ({ id: optionKey.current(option), option })),
    [picked, options],
  );
  const failure = picked ? null : failureMessage;
  const disabledKeys = useMemo(
    () => (staleOptions ? items.map((item) => item.id) : NO_ITEMS),
    [staleOptions, items],
  );

  useEffect(() => {
    if (!focused || quiet || (items.length === 0 && !failure)) return;
    const state = stateRef.current;
    if (state && !state.isOpen) state.open(null, 'manual');
  }, [focused, quiet, items, failure]);

  useEffect(() => {
    if (!open) return;
    const closeWhenHidden = () => {
      if (inputRef.current?.closest('details:not([open]), [hidden]')) stateRef.current?.close();
    };
    document.addEventListener('toggle', closeWhenHidden, true);
    return () => document.removeEventListener('toggle', closeWhenHidden, true);
  }, [open]);

  const { className: extraInputClassName, onKeyDown, ...restInputProps } = inputProps ?? {};
  const dialog = open ? inputRef.current?.closest('dialog') : null;

  return (
    <ComboBox
      {...(ariaLabel ? { 'aria-label': ariaLabel } : {})}
      allowsCustomValue
      allowsEmptyCollection={failure !== null}
      items={items}
      disabledKeys={disabledKeys}
      selectedKey={null}
      inputValue={value}
      onInputChange={(next) => {
        setQuiet(false);
        setPicked(false);
        onChange(next);
      }}
      onSelectionChange={(key) => {
        if (key == null || staleOptions) return;
        const item = items.find((entry) => entry.id === key);
        if (!item) return;
        setPicked(true);
        onPick(item.option);
      }}
      onOpenChange={(isOpen) => {
        setOpen(isOpen);
        if (!isOpen) setQuiet(true);
      }}
      onFocus={() => {
        setQuiet(false);
        setPicked(false);
        setFocused(true);
      }}
      onBlur={() => setFocused(false)}
      isDisabled={disabled}
      className={`relative min-w-0 ${className}`}
    >
      <StateBridge stateRef={stateRef} />
      <span className="relative block min-w-0">
        <Input
          {...restInputProps}
          ref={inputRef}
          onKeyDown={(event: KeyboardEvent<HTMLInputElement>) => {
            // Dismiss only the suggestions, not an enclosing modal dialog.
            if (event.key === 'Escape' && stateRef.current?.isOpen) event.preventDefault();
            onKeyDown?.(event);
          }}
          className={`input input-bordered input-sm w-full min-w-0 ${inputClassName} ${extraInputClassName ?? ''}`}
          placeholder={placeholder ?? ''}
        />
        {busy && (
          <span
            aria-hidden="true"
            className="pointer-events-none absolute right-2 top-1/2 -translate-y-1/2 text-xs text-dim"
          >
            …
          </span>
        )}
      </span>
      {children}
      <Popover
        ref={panelRef}
        isOpen={open}
        // The ComboBox owns open state; ignore the popover's own scroll and
        // outside-interaction dismissals (blur already closes the ComboBox).
        onOpenChange={() => {}}
        placement="bottom start"
        offset={4}
        maxHeight={320}
        {...(dialog ? { UNSTABLE_portalContainer: dialog } : {})}
        className="flex w-[var(--trigger-width)] max-h-[calc(100dvh-1rem)] max-w-[min(calc(100dvw-1rem),var(--viewport-overlay-available-width,calc(100dvw-1rem)))] flex-col overflow-hidden rounded-box border border-base-300 bg-base-100 shadow-lg [translate:var(--viewport-overlay-shift-x,0px)_0]"
      >
        <ListBox<Item<T>>
          ref={listRef}
          className="min-h-0 flex-1 overflow-y-auto overscroll-contain p-1 outline-none"
          items={items}
          renderEmptyState={() =>
            failure ? <p className="px-3 py-1.5 text-sm text-error">{failure}</p> : null
          }
        >
          {(item) => (
            <ListBoxItem
              id={item.id}
              textValue={getOptionText(item.option)}
              className="cursor-pointer break-words rounded-field px-3 py-1.5 text-left text-sm text-base-content outline-none data-[focused]:bg-primary/10 data-[focused]:outline-2 data-[focused]:-outline-offset-2 data-[focused]:outline-primary data-[disabled]:cursor-default data-[disabled]:opacity-60"
            >
              {({ isFocused }) => renderOption(item.option, isFocused)}
            </ListBoxItem>
          )}
        </ListBox>
      </Popover>
      <ActiveOptionInView inputRef={inputRef} listRef={listRef} />
    </ComboBox>
  );
}
