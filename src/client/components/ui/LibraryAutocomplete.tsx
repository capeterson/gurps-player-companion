/**
 * Free-text name input that suggests campaign library entries.
 *
 * Built on the shared `PickerCombobox`: typing reports through `onChange`,
 * choosing an entry reports only through `onPick` (parents set their own name
 * there, so a pick never clears the library link they just captured). The
 * query is debounced; results from an earlier query remain visible but cannot
 * be chosen until the current query's results arrive. A failed lookup shows
 * an error rather than looking like "no matches".
 *
 * Same-named entries from different publications are told apart by the
 * publication label the fetcher registers with `labelLibraryOptionEdition`.
 */

import { type ReactNode, useCallback, useEffect, useState } from 'react';
import { Text } from 'react-aria-components';
import { PickerCombobox, type PickerInputProps } from './PickerCombobox.tsx';

const optionEditions = new WeakMap<object, string>();

/**
 * Marks an option with the human publication label that distinguishes it from
 * same-named options. The option object itself is left untouched, so picks
 * still carry exactly the library row.
 */
export function labelLibraryOptionEdition(option: object, label: string): void {
  optionEditions.set(option, label);
}

export function editionOf(option: unknown): string | undefined {
  return typeof option === 'object' && option !== null ? optionEditions.get(option) : undefined;
}

function nameOf(option: unknown): string | undefined {
  if (typeof option !== 'object' || option === null || !('name' in option)) return undefined;
  return typeof option.name === 'string' ? option.name : undefined;
}

const FAILURE_MESSAGE = 'Couldn’t load library suggestions.';

interface Props<T> {
  sourceSelection?: { allSources: boolean; onChange: (value: boolean) => void } | undefined;
  /** Current text value of the input. */
  value: string;
  /** Called whenever the user types. */
  onChange: (v: string) => void;
  /** Called when the user picks a library entry from the dropdown. */
  onPick: (option: T) => void;
  /** Called to fetch suggestions for the current query. */
  fetchOptions: (query: string) => Promise<T[]>;
  /** Render one option in the dropdown list. */
  renderOption: (option: T, highlighted: boolean) => ReactNode;
  /** Stable key for an option (used as React key). */
  getOptionKey: (option: T) => string;
  /** Min characters before fetching. Default 1. */
  minChars?: number;
  /** Debounce in milliseconds. Default 200. */
  debounceMs?: number;
  placeholder?: string;
  className?: string;
  /** Forwarded to the inner <input>. */
  inputProps?: PickerInputProps;
  /** Disable the input + dropdown. */
  disabled?: boolean;
  'aria-label'?: string;
}

interface Results<T> {
  query: string;
  fetchOptions: (query: string) => Promise<T[]>;
  options: T[];
  failed: boolean;
}

export function LibraryAutocomplete<T>({
  value,
  sourceSelection,
  onChange,
  onPick,
  fetchOptions,
  renderOption,
  getOptionKey,
  minChars = 1,
  debounceMs = 200,
  placeholder,
  className = '',
  inputProps,
  disabled = false,
  'aria-label': ariaLabel,
}: Props<T>) {
  const [results, setResults] = useState<Results<T> | null>(null);
  const [pending, setPending] = useState(false);
  const active = !disabled && value.length >= minChars;

  // Each keystroke restarts the debounce; `cancelled` drops a stale query
  // that settles after the user kept typing.
  useEffect(() => {
    if (!active) {
      setResults(null);
      setPending(false);
      return;
    }
    let cancelled = false;
    setPending(true);
    const timer = setTimeout(() => {
      fetchOptions(value)
        .then(
          (options) => {
            if (!cancelled) setResults({ query: value, fetchOptions, options, failed: false });
          },
          () => {
            if (!cancelled) setResults({ query: value, fetchOptions, options: [], failed: true });
          },
        )
        .finally(() => {
          if (!cancelled) setPending(false);
        });
    }, debounceMs);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [active, value, debounceMs, fetchOptions]);

  const current =
    results !== null && results.query === value && results.fetchOptions === fetchOptions;
  const options = results?.options ?? [];

  const renderLabelledOption = useCallback(
    (option: T, highlighted: boolean) => {
      const edition = editionOf(option);
      if (!edition) return renderOption(option, highlighted);
      return (
        <>
          <Text slot="label" className="block">
            {renderOption(option, highlighted)}
          </Text>
          <Text slot="description" className="block text-xs text-base-content/70">
            {edition}
          </Text>
        </>
      );
    },
    [renderOption],
  );
  const optionText = useCallback(
    (option: T) => {
      const name = nameOf(option) ?? getOptionKey(option);
      const edition = editionOf(option);
      return edition ? `${name}, ${edition}` : name;
    },
    [getOptionKey],
  );

  return (
    <PickerCombobox<T>
      aria-label={ariaLabel}
      value={value}
      onChange={onChange}
      onPick={onPick}
      options={options}
      staleOptions={!current}
      failureMessage={current && results.failed ? FAILURE_MESSAGE : null}
      busy={pending && options.length === 0}
      getOptionKey={getOptionKey}
      getOptionText={optionText}
      renderOption={renderLabelledOption}
      placeholder={placeholder}
      className={className}
      inputProps={inputProps}
      disabled={disabled}
    >
      {sourceSelection && (
        <button
          type="button"
          className="btn btn-ghost btn-xs"
          aria-pressed={sourceSelection.allSources}
          onClick={(event) => {
            sourceSelection.onChange(!sourceSelection.allSources);
            // Back to the field, so the widened or narrowed suggestions show.
            event.currentTarget.parentElement?.querySelector('input')?.focus();
          }}
        >
          Other sources
        </button>
      )}
    </PickerCombobox>
  );
}
