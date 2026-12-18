import {
  type CSSProperties,
  type ComponentProps,
  type ReactNode,
  createContext,
  useCallback,
  useContext,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { createPortal } from 'react-dom';
import {
  VIEWPORT_OVERLAY_SHIFT_PROPERTY,
  horizontalViewportShift,
  useViewportBoundedOverlay,
} from '../../hooks/useViewportBoundedOverlay.ts';
/** Shared table filtering. Presentation preferences never enter the API/outbox. */
import { AppIcon } from './AppIcon.tsx';

export type TableValues = Readonly<Record<string, string | number | null | readonly string[]>>;
/** Inclusive numeric bounds; `null` leaves that end open so new extremes stay visible. */
export interface TableRangeFilter {
  min: number | null;
  max: number | null;
}
type ColumnFilter = string[] | TableRangeFilter;
/** A presentation-only alternative offered beside a column's value filter. */
export interface TableColumnGrouping {
  label: string;
  active: boolean;
  onChange: (active: boolean) => void;
}
type Filters = Record<string, ColumnFilter>;
const isRangeFilter = (filter: ColumnFilter): filter is TableRangeFilter => !Array.isArray(filter);
const isBound = (value: unknown): value is number | null =>
  value === null || (typeof value === 'number' && Number.isFinite(value));
const PREFIX = 'gpc:table-filters:v1:';
const valuesFor = (value: TableValues[string] | undefined): readonly string[] =>
  Array.isArray(value) ? value : [value == null ? '—' : String(value)];

function readFilters(key: string): Filters {
  try {
    const parsed: unknown = JSON.parse(localStorage.getItem(PREFIX + key) ?? '{}');
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    return Object.fromEntries(
      Object.entries(parsed).filter((entry): entry is [string, ColumnFilter] => {
        const value: unknown = entry[1];
        if (Array.isArray(value)) {
          return value.length > 0 && value.every((item: unknown) => typeof item === 'string');
        }
        if (!value || typeof value !== 'object') return false;
        const { min, max } = value as Record<string, unknown>;
        return isBound(min) && isBound(max) && (min !== null || max !== null);
      }),
    );
  } catch {
    return {};
  }
}

export function clearAllTableFilters() {
  try {
    for (const key of Object.keys(localStorage)) {
      if (key.startsWith(PREFIX)) localStorage.removeItem(key);
    }
  } catch {}
}

interface TableState {
  enabled: boolean;
  filters: Filters;
  rows: readonly TableValues[];
  setColumn: (column: string, enabled: boolean, label: string) => void;
  /** Each heading's filter button, so removing a filter can return focus to the table. */
  triggers: { current: Map<string, { current: HTMLButtonElement | null }> };
  register: (id: string, values: TableValues | null) => void;
  open: (
    key: string,
    label: string,
    trigger: HTMLElement,
    rangeStep?: number,
    grouping?: TableColumnGrouping,
  ) => void;
}
const TableContext = createContext<TableState | null>(null);
const skipRegistration = () => {};

export interface TableProps extends ComponentProps<'table'> {
  /** Stable per-table/entity identity for device-only persistence. */
  preferenceKey: string;
  /** Filtering is on by default. */
  filterable?: boolean;
  /** Supply all source rows when search, pagination or folding limits mounted rows. */
  filterRows?: readonly TableValues[];
  /**
   * The subset of `filterRows` the owner's own search leaves in play. Column filters
   * apply to these rows for counts and the no-match message while `filterRows` keeps
   * supplying every column's full option list. Defaults to all source rows.
   */
  searchRows?: readonly TableValues[];
  /**
   * Reports how many `searchRows` pass the column filters. A table whose owner shows
   * its own result count passes this; the table then omits its own count.
   */
  onMatchCountChange?: (count: number) => void;
}

const ACTION_TARGET = 'min-h-6 pointer-coarse:min-h-11';
/**
 * A coarse pointer reaches the 20px heading funnel through an invisible hit area
 * that stays inside the heading's padding, so dense headings keep their layout.
 * The funnel's hit area sits below every visible heading control (`-z-1` inside
 * the heading's isolated row); a sort button layers its own extension with
 * itself (`z-0`), below the later funnel. So when the funnel wraps under a sort
 * button neither extension can take a tap that lands on the other control.
 */
const FILTER_TRIGGER_TOUCH =
  'relative pointer-events-auto pointer-coarse:after:absolute pointer-coarse:after:-inset-x-1.5 pointer-coarse:after:-inset-y-2 pointer-coarse:after:-z-1';
const bounds = (range: TableRangeFilter) =>
  range.min !== null && range.max !== null
    ? `${formatBound(range.min)}–${formatBound(range.max)}`
    : range.min !== null
      ? `≥ ${formatBound(range.min)}`
      : `≤ ${formatBound(range.max ?? 0)}`;
const describeFilter = (filter: ColumnFilter) =>
  isRangeFilter(filter)
    ? bounds(filter)
    : filter.map((value) => (value === '' ? '(Blank)' : value)).join(', ');

export function Table({ preferenceKey, ...props }: TableProps) {
  // Remount preference state if the owning character/campaign/table changes.
  return <TableImpl key={preferenceKey} preferenceKey={preferenceKey} {...props} />;
}

function TableImpl({
  preferenceKey,
  filterable = true,
  filterRows,
  searchRows,
  onMatchCountChange,
  children,
  ...props
}: TableProps) {
  const [filters, setFilters] = useState(() => readFilters(preferenceKey));
  const [registered, setRegistered] = useState<Record<string, TableValues>>({});
  const [menu, setMenu] = useState<{
    key: string;
    label: string;
    trigger: HTMLElement;
    rangeStep?: number;
    grouping?: TableColumnGrouping;
  } | null>(null);
  const [disabledColumns, setDisabledColumns] = useState<readonly string[]>([]);
  const [columnLabels, setColumnLabels] = useState<Readonly<Record<string, string>>>({});
  const triggers = useRef(new Map<string, { current: HTMLButtonElement | null }>());
  const setColumn = useCallback((column: string, enabled: boolean, label: string) => {
    setColumnLabels((current) =>
      current[column] === label ? current : { ...current, [column]: label },
    );
    setDisabledColumns((current) => {
      if (enabled)
        return current.includes(column) ? current.filter((key) => key !== column) : current;
      return current.includes(column) ? current : [...current, column];
    });
  }, []);
  const effectiveFilters: Filters = filterable
    ? Object.fromEntries(Object.entries(filters).filter(([key]) => !disabledColumns.includes(key)))
    : {};
  const [saveFailed, setSaveFailed] = useState(false);
  const register = useMemo(
    () => (id: string, values: TableValues | null) => {
      setRegistered((current) => {
        const next = { ...current };
        if (values) next[id] = values;
        else delete next[id];
        return next;
      });
    },
    [],
  );
  function save(next: Filters) {
    setFilters(next);
    try {
      localStorage.setItem(PREFIX + preferenceKey, JSON.stringify(next));
      setSaveFailed(false);
    } catch {
      setSaveFailed(true);
    }
  }
  const state: TableState = {
    enabled: filterable,
    filters: effectiveFilters,
    setColumn,
    triggers,
    rows: filterRows ?? Object.values(registered),
    register: filterRows ? skipRegistration : register,
    open: (key, label, trigger, rangeStep, grouping) =>
      setMenu({
        key,
        label,
        trigger,
        ...(rangeStep ? { rangeStep } : {}),
        ...(grouping ? { grouping } : {}),
      }),
  };
  const closeMenu = useCallback(() => {
    setMenu(null);
    menu?.trigger.focus();
  }, [menu]);
  const activeEntries = Object.entries(effectiveFilters);
  const activeCount = activeEntries.length;
  const candidateRows = searchRows ?? state.rows;
  const matchCount = candidateRows.filter((row) => rowMatchesFilters(row, effectiveFilters)).length;
  const reportMatchCount = useRef(onMatchCountChange);
  reportMatchCount.current = onMatchCountChange;
  useLayoutEffect(() => {
    reportMatchCount.current?.(matchCount);
  }, [matchCount]);
  useLayoutEffect(() => () => reportMatchCount.current?.(0), []);
  /** The removed chip (or the bar) leaves the page; keep keyboard focus in the table. */
  const [refocus, setRefocus] = useState(0);
  const bar = useRef<HTMLFieldSetElement>(null);
  useLayoutEffect(() => {
    if (!refocus) return;
    const remaining = bar.current?.querySelector<HTMLElement>('button');
    if (remaining) {
      remaining.focus();
      return;
    }
    for (const trigger of triggers.current.values()) {
      const button = trigger.current;
      if (
        button?.isConnected &&
        (typeof button.checkVisibility !== 'function' || button.checkVisibility())
      ) {
        button.focus();
        return;
      }
    }
  }, [refocus]);
  function removeFilter(key: string) {
    const next = { ...filters };
    delete next[key];
    save(next);
    setRefocus((count) => count + 1);
  }
  return (
    <TableContext.Provider value={state}>
      {activeCount > 0 && (
        <fieldset
          ref={bar}
          aria-label="Active filters"
          className="flex flex-wrap items-center gap-2 px-3 py-2 text-xs min-w-0"
        >
          {activeEntries.map(([key, filter]) => {
            const text = `${columnLabels[key] ?? key}: ${describeFilter(filter)}`;
            return (
              <button
                key={key}
                type="button"
                className={`btn btn-outline btn-primary btn-xs h-auto max-w-full gap-1 whitespace-normal px-2 py-0.5 text-left font-normal [overflow-wrap:anywhere] ${ACTION_TARGET}`}
                aria-label={`Remove filter ${text}`}
                onClick={() => removeFilter(key)}
              >
                <span className="min-w-0">{text}</span>
                <span aria-hidden="true">✕</span>
              </button>
            );
          })}
          <button
            type="button"
            className={`btn btn-ghost btn-xs ${ACTION_TARGET}`}
            onClick={() => {
              save({});
              setRefocus((count) => count + 1);
            }}
          >
            Clear all filters
          </button>
          {!onMatchCountChange && (
            <output aria-live="polite" className="text-base-content/60">
              {matchCount} of {state.rows.length} shown
            </output>
          )}
        </fieldset>
      )}
      {saveFailed && (
        <output className="block px-3 text-xs text-warning">
          This browser could not remember table filters. They will reset when you leave.
        </output>
      )}
      <table {...props}>{children}</table>
      {activeCount > 0 && candidateRows.length > 0 && matchCount === 0 && (
        <output className="block px-3 py-4 text-sm text-base-content/60">
          {candidateRows.length < state.rows.length
            ? 'No rows match the search and column filters.'
            : 'No rows match the column filters.'}
        </output>
      )}
      {filterable && menu?.rangeStep && (
        <ColumnRangeMenu
          key={menu.key}
          label={menu.label}
          trigger={menu.trigger}
          step={menu.rangeStep}
          values={state.rows.flatMap((row) => numericValue(row[menu.key]) ?? [])}
          selected={rangeFilterFor(filters[menu.key])}
          onChange={(range) => {
            const next = { ...filters };
            if (range.min !== null || range.max !== null) next[menu.key] = range;
            else delete next[menu.key];
            save(next);
          }}
          onClose={closeMenu}
        />
      )}
      {filterable && menu && !menu.rangeStep && (
        <ColumnFilterMenu
          key={menu.key}
          label={menu.label}
          trigger={menu.trigger}
          values={[
            ...new Set([
              ...state.rows.flatMap((row) => valuesFor(row[menu.key])),
              ...valueFilterFor(filters[menu.key]),
            ]),
          ].sort((a, b) => a.localeCompare(b, undefined, { numeric: true }))}
          selected={valueFilterFor(filters[menu.key])}
          {...(menu.grouping ? { grouping: menu.grouping } : {})}
          onChange={(selected) => {
            const next = { ...filters };
            if (selected.length) next[menu.key] = selected;
            else delete next[menu.key];
            save(next);
          }}
          onClose={closeMenu}
        />
      )}
    </TableContext.Provider>
  );
}

/**
 * Every filterable heading gets one visible filter button beside its label or
 * sort button. Right-click, Alt-click and Shift+F10 on the heading remain
 * alternative ways to open the same menu.
 */
export function TableHeader({
  column,
  label,
  filterLabel = label,
  rangeStep,
  grouping,
  filterable = true,
  indicatorClassName = '',
  children,
  ...props
}: ComponentProps<'th'> & {
  column: string;
  label: string;
  /** Names what the filter selects when it differs from the heading, e.g. "Item type". */
  filterLabel?: string;
  /** Filter this numeric column with a range slider in steps of this size. */
  rangeStep?: number;
  /** Offer grouping rows by this column's values in its filter menu. */
  grouping?: TableColumnGrouping;
  filterable?: boolean;
  indicatorClassName?: string;
}) {
  const table = useContext(TableContext);
  const setTableColumn = table?.setColumn;
  useLayoutEffect(() => {
    setTableColumn?.(column, filterable, filterLabel);
    return () => setTableColumn?.(column, true, filterLabel);
  }, [column, filterable, filterLabel, setTableColumn]);
  const filterButton = useRef<HTMLButtonElement>(null);
  const triggers = table?.triggers;
  useLayoutEffect(() => {
    triggers?.current.set(column, filterButton);
    return () => {
      triggers?.current.delete(column);
    };
  }, [column, triggers]);
  const enabled = filterable && table?.enabled;
  const active = enabled && column in table.filters;
  const open = (heading: HTMLElement) => {
    if (!enabled) return;
    // Anchor to the filter button so focus returns there; a heading whose
    // controls are hidden at this width anchors to the heading itself.
    const button = filterButton.current;
    const visible =
      button && (typeof button.checkVisibility !== 'function' || button.checkVisibility());
    table.open(column, filterLabel, visible ? button : heading, rangeStep, grouping);
  };
  if (!enabled) {
    // Isolated so a sort button's touch extension stays above the heading.
    return (
      <th {...props} className={`isolate align-top ${props.className ?? ''}`} scope="col">
        {children ?? label}
      </th>
    );
  }
  const alignRight = props.className?.includes('text-right') ?? false;
  return (
    <th
      {...props}
      className={`align-top ${props.className ?? ''}`}
      scope="col"
      onContextMenu={(event) => {
        event.preventDefault();
        open(event.currentTarget);
      }}
      onClickCapture={(event) => {
        if (event.altKey) {
          event.preventDefault();
          event.stopPropagation();
          open(event.currentTarget);
        }
      }}
      onKeyDown={(event) => {
        if ((event.shiftKey && event.key === 'F10') || event.key === 'ContextMenu') {
          event.preventDefault();
          open(event.currentTarget);
        }
      }}
    >
      {/* Right-aligned headings render the filter button first so the label's
          edge lines up with the values; it wraps below a label that fills a
          narrow column instead of overflowing. Headings align to the top so a
          wrapped funnel hangs below its label instead of lifting that label
          above its neighbors. The row is isolated so touch
          extensions paint above the heading but below its visible controls;
          the label and funnel wrapper let those extensions take their taps. */}
      <span
        className={`isolate flex min-w-0 flex-wrap items-center gap-x-0.5 pointer-coarse:gap-x-3 pointer-coarse:gap-y-1 [&>button]:w-auto ${alignRight ? 'flex-row-reverse' : ''}`}
      >
        {children ?? (
          <span className="min-w-0 break-words py-1 font-semibold pointer-coarse:pointer-events-none">
            {label}
          </span>
        )}
        <span className={`shrink-0 pointer-coarse:pointer-events-none ${indicatorClassName}`}>
          <button
            ref={filterButton}
            type="button"
            className={`btn btn-ghost btn-xs btn-square size-5 min-h-0 p-0 ${FILTER_TRIGGER_TOUCH} ${active ? 'text-primary' : 'text-base-content/50 hover:text-base-content'}`}
            aria-label={`Filter ${filterLabel}`}
            title={`Filter ${filterLabel} (or right-click, Alt-click or Shift+F10 on the heading)`}
            onClick={(event) => open(event.currentTarget.closest('th') ?? event.currentTarget)}
          >
            {active ? (
              <span role="img" aria-label={`${label} filtered`} className="inline-flex">
                <AppIcon name="filter" size={12} className="fill-current" />
              </span>
            ) : (
              <AppIcon name="filter" size={12} />
            )}
          </button>
        </span>
      </span>
    </th>
  );
}

export function useTableFiltersActive(): boolean {
  const table = useContext(TableContext);
  return Boolean(table?.enabled && Object.keys(table.filters).length);
}

/** Let hierarchical tables retain matching rows' ancestors without duplicating filters. */
export function useTableRowMatches(): (values: TableValues) => boolean {
  const table = useContext(TableContext);
  return (values) => !table?.enabled || rowMatchesFilters(values, table.filters);
}

/** Render grouped/folded source rows open while a column filter is active. */
export function TableFilterScope({ children }: { children: (filtering: boolean) => ReactNode }) {
  return children(useTableFiltersActive());
}

function rowMatchesFilters(values: TableValues, filters: Filters) {
  return Object.entries(filters).every(([key, filter]) => {
    if (!isRangeFilter(filter)) {
      return valuesFor(values[key]).some((value) => filter.includes(value));
    }
    const value = numericValue(values[key]);
    return (
      value !== null &&
      (filter.min === null || value >= filter.min) &&
      (filter.max === null || value <= filter.max)
    );
  });
}

function numericValue(value: TableValues[string] | undefined): number | null {
  if (value == null || Array.isArray(value) || value === '') return null;
  const number = Number(value);
  return Number.isFinite(number) ? number : null;
}

const valueFilterFor = (filter: ColumnFilter | undefined): string[] =>
  filter && !isRangeFilter(filter) ? filter : [];
const rangeFilterFor = (filter: ColumnFilter | undefined): TableRangeFilter =>
  filter && isRangeFilter(filter) ? filter : { min: null, max: null };

/** A row inside a `TableBody` shares that body's registration, so it is counted once. */
const InsideBody = createContext(false);

function useFilteredRow(values: TableValues | undefined, registers: boolean) {
  const table = useContext(TableContext);
  const id = useId();
  const serialized = JSON.stringify(values);
  const register = table?.register;
  useLayoutEffect(() => {
    if (!register || !serialized || !registers) return;
    register(id, JSON.parse(serialized) as TableValues);
    return () => register(id, null);
  }, [register, id, serialized, registers]);
  return Boolean(table?.enabled && values && !rowMatchesFilters(values, table.filters));
}

/** Group a summary with its editor/details so filtering preserves mounted drafts. */
export function TableBody({
  filterValues,
  hidden,
  ...props
}: ComponentProps<'tbody'> & {
  filterValues?: TableValues;
}) {
  const filtered = useFilteredRow(filterValues, true);
  return (
    <InsideBody.Provider value={true}>
      <tbody {...props} hidden={hidden || filtered} />
    </InsideBody.Provider>
  );
}

export function TableRow({
  filterValues,
  hidden,
  ...props
}: ComponentProps<'tr'> & {
  filterValues?: TableValues;
}) {
  const inBody = useContext(InsideBody);
  const filtered = useFilteredRow(filterValues, !inBody);
  return <tr {...props} hidden={hidden || filtered} />;
}

/** Shared anchored dialog for column filters: viewport-bounded, focus-trapped, dismissible. */
function FilterDialog({
  label,
  trigger,
  onClose,
  children,
}: {
  label: string;
  trigger: HTMLElement;
  onClose: () => void;
  children: ReactNode;
}) {
  const ref = useViewportBoundedOverlay<HTMLDialogElement>();
  useLayoutEffect(() => {
    // Touch screens would raise the on-screen keyboard over the values, so the
    // dialog itself takes focus there; typing starts with a tap on the search.
    if (window.matchMedia?.('(pointer: coarse)').matches) ref.current?.focus();
    else
      (
        ref.current?.querySelector<HTMLInputElement>('input[type="search"]') ??
        ref.current?.querySelector<HTMLInputElement>('input')
      )?.focus();
    const position = () => {
      const element = ref.current;
      if (!element) return;
      const viewport = window.visualViewport;
      const top = viewport?.offsetTop ?? 0;
      const height = viewport?.height ?? window.innerHeight;
      const box = trigger.getBoundingClientRect();
      element.style.left = `${box.left}px`;
      element.style.maxHeight = `${Math.max(0, height - 16)}px`;
      const currentShift =
        Number.parseFloat(element.style.getPropertyValue(VIEWPORT_OVERLAY_SHIFT_PROPERTY)) || 0;
      const shift = horizontalViewportShift(
        element.getBoundingClientRect(),
        { left: viewport?.offsetLeft ?? 0, width: viewport?.width ?? window.innerWidth },
        currentShift,
      );
      element.style.setProperty(VIEWPORT_OVERLAY_SHIFT_PROPERTY, `${shift}px`);
      element.style.top = `${Math.max(top + 8, Math.min(box.bottom, top + height - element.offsetHeight - 8))}px`;
    };
    position();
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(position);
    if (ref.current) observer?.observe(ref.current);
    const outside = (event: PointerEvent) => {
      if (!ref.current?.contains(event.target as Node)) onClose();
    };
    window.addEventListener('pointerdown', outside);
    window.addEventListener('scroll', position, true);
    window.addEventListener('resize', position);
    window.visualViewport?.addEventListener('resize', position);
    window.visualViewport?.addEventListener('scroll', position);
    return () => {
      observer?.disconnect();
      window.removeEventListener('pointerdown', outside);
      window.removeEventListener('scroll', position, true);
      window.removeEventListener('resize', position);
      window.visualViewport?.removeEventListener('resize', position);
      window.visualViewport?.removeEventListener('scroll', position);
    };
  }, [trigger, ref, onClose]);
  return createPortal(
    <dialog
      open
      ref={ref}
      tabIndex={-1}
      aria-label={`Filter ${label}`}
      className="dropdown-content fixed m-0 z-[100] flex w-72 focus:outline-none max-w-[min(calc(100dvw-1rem),var(--viewport-overlay-available-width,calc(100dvw-1rem)))] max-h-[calc(100dvh-1rem)] flex-col gap-2 overflow-y-auto rounded-box border border-base-300 bg-base-100 p-3 text-base-content shadow-xl"
      style={{
        left: trigger.getBoundingClientRect().left,
        transform: 'translateX(var(--viewport-overlay-shift-x, 0px))',
      }}
      onKeyDown={(event) => {
        if (event.key === 'Escape') {
          event.preventDefault();
          onClose();
        }
        if (event.key === 'Tab') {
          const controls = ref.current?.querySelectorAll<HTMLElement>('button, input');
          const first = controls?.[0];
          const last = controls?.[controls.length - 1];
          if (document.activeElement === ref.current) {
            event.preventDefault();
            (event.shiftKey ? last : first)?.focus();
          } else if (event.shiftKey && document.activeElement === first) {
            event.preventDefault();
            last?.focus();
          } else if (!event.shiftKey && document.activeElement === last) {
            event.preventDefault();
            first?.focus();
          }
        }
      }}
    >
      <div className="flex items-start justify-between gap-2">
        <strong className="min-w-0 break-words">Filter {label}</strong>
        <button
          type="button"
          className="btn btn-ghost btn-xs pointer-coarse:h-11 pointer-coarse:min-w-11"
          onClick={onClose}
          aria-label="Close filter"
        >
          ✕
        </button>
      </div>
      {children}
    </dialog>,
    document.body,
  );
}

function ColumnFilterMenu({
  label,
  trigger,
  values,
  selected,
  grouping,
  onChange,
  onClose,
}: {
  label: string;
  trigger: HTMLElement;
  values: readonly string[];
  selected: readonly string[];
  grouping?: TableColumnGrouping;
  onChange: (values: string[]) => void;
  onClose: () => void;
}) {
  const [query, setQuery] = useState('');
  // The menu opens from a snapshot of the header; mirror the choice locally.
  const [grouped, setGrouped] = useState(grouping?.active ?? false);
  const normalized = query.toLocaleLowerCase();
  return (
    <FilterDialog label={label} trigger={trigger} onClose={onClose}>
      {grouping && (
        <label className="flex shrink-0 cursor-pointer items-center gap-2 rounded-field border border-base-300 p-2 text-sm pointer-coarse:min-h-11">
          <input
            type="checkbox"
            role="switch"
            aria-checked={grouped}
            className="toggle toggle-sm toggle-primary shrink-0"
            checked={grouped}
            onChange={(event) => {
              setGrouped(event.target.checked);
              grouping.onChange(event.target.checked);
            }}
          />
          <span className="min-w-0 break-words">{grouping.label}</span>
        </label>
      )}
      <input
        type="search"
        className="input input-sm w-full shrink-0"
        aria-label={`Search ${label} values`}
        placeholder="Search values…"
        value={query}
        onChange={(event) => setQuery(event.target.value)}
      />
      <p className="text-xs text-base-content/60">
        {selected.length ? `${selected.length} selected` : 'All values shown'}
      </p>
      <button
        type="button"
        className={`btn btn-ghost btn-xs self-start shrink-0 ${ACTION_TARGET}`}
        onClick={() => onChange([])}
      >
        Clear column filter
      </button>
      <div className="space-y-1">
        {values
          .filter((value) => value.toLocaleLowerCase().includes(normalized))
          .map((value) => (
            <label
              key={value}
              className="flex cursor-pointer items-start gap-2 rounded-field p-1 text-sm hover:bg-base-200 pointer-coarse:min-h-11 pointer-coarse:items-center"
            >
              <input
                type="checkbox"
                className="checkbox checkbox-sm shrink-0"
                checked={selected.includes(value)}
                onChange={(event) =>
                  onChange(
                    event.target.checked
                      ? [...selected, value]
                      : selected.filter((item) => item !== value),
                  )
                }
              />
              <span className="min-w-0 break-words">{value === '' ? '(Blank)' : value}</span>
            </label>
          ))}
        {!values.some((value) => value.toLocaleLowerCase().includes(normalized)) && (
          <p className="text-sm">No matching values.</p>
        )}
      </div>
    </FilterDialog>
  );
}

/** Snap to the step grid without binary floating-point residue (0.1 + 0.2). */
function snap(value: number, step: number): number {
  const decimals = Math.max(0, -Math.floor(Math.log10(step)));
  return Number((Math.round(value / step) * step).toFixed(decimals));
}

const formatBound = (value: number) =>
  value.toLocaleString(undefined, { maximumFractionDigits: 2 });

/** Two-thumb slider from zero to the column's current highest value, plus exact inputs. */
function ColumnRangeMenu({
  label,
  trigger,
  step,
  values,
  selected,
  onChange,
  onClose,
}: {
  label: string;
  trigger: HTMLElement;
  step: number;
  values: readonly number[];
  selected: TableRangeFilter;
  onChange: (range: TableRangeFilter) => void;
  onClose: () => void;
}) {
  const highest = Math.max(0, ...values, selected.min ?? 0, selected.max ?? 0);
  const top = Math.max(step, snap(Math.ceil(highest / step) * step, step));
  const low = Math.min(selected.min ?? 0, top);
  const high = Math.min(selected.max ?? top, top);
  const [lowDraft, setLowDraft] = useState<string | null>(null);
  const [highDraft, setHighDraft] = useState<string | null>(null);
  const apply = (nextLow: number, nextHigh: number) => {
    const [min, max] = nextLow <= nextHigh ? [nextLow, nextHigh] : [nextHigh, nextLow];
    // A thumb resting at either end leaves that side open, so a later
    // heavier/pricier item is not silently excluded.
    onChange({ min: min <= 0 ? null : min, max: max >= top ? null : max });
  };
  const commit = (draft: string | null, side: 'low' | 'high') => {
    if (draft === null) return;
    const parsed = Number(draft);
    if (draft.trim() !== '' && Number.isFinite(parsed)) {
      const bounded = Math.max(0, Math.min(parsed, top));
      if (side === 'low') apply(bounded, high);
      else apply(low, bounded);
    }
    if (side === 'low') setLowDraft(null);
    else setHighDraft(null);
  };
  const percent = (value: number) => `${(value / top) * 100}%`;
  const filtered = selected.min !== null || selected.max !== null;
  return (
    <FilterDialog label={label} trigger={trigger} onClose={onClose}>
      <p className="text-xs text-base-content/60">
        {filtered ? `${formatBound(low)} to ${formatBound(high)}` : 'All values shown'}
      </p>
      <button
        type="button"
        className={`btn btn-ghost btn-xs self-start shrink-0 ${ACTION_TARGET}`}
        onClick={() => onChange({ min: null, max: null })}
      >
        Clear column filter
      </button>
      <div
        className="table-range-slider"
        style={
          {
            '--range-low': percent(low),
            '--range-high': percent(high),
          } as CSSProperties
        }
      >
        <input
          type="range"
          min={0}
          max={top}
          step={step}
          value={low}
          aria-label={`Minimum ${label}`}
          // Keep the low thumb reachable when both thumbs rest at the top.
          style={low >= top ? { zIndex: 2 } : undefined}
          onChange={(event) => apply(Math.min(Number(event.target.value), high), high)}
        />
        <input
          type="range"
          min={0}
          max={top}
          step={step}
          value={high}
          aria-label={`Maximum ${label}`}
          onChange={(event) => apply(low, Math.max(Number(event.target.value), low))}
        />
      </div>
      <div className="flex justify-between text-xs text-base-content/60 num">
        <span>0</span>
        <span>{formatBound(top)}</span>
      </div>
      <div className="flex items-center gap-2 text-sm">
        <input
          type="number"
          inputMode="decimal"
          className="input input-sm w-0 min-w-0 flex-1 num"
          min={0}
          max={top}
          step={step}
          aria-label={`Minimum ${label} value`}
          value={lowDraft ?? String(low)}
          onChange={(event) => setLowDraft(event.target.value)}
          onBlur={() => commit(lowDraft, 'low')}
          onKeyDown={(event) => {
            if (event.key === 'Enter') commit(lowDraft, 'low');
          }}
        />
        <span className="text-base-content/60">to</span>
        <input
          type="number"
          inputMode="decimal"
          className="input input-sm w-0 min-w-0 flex-1 num"
          min={0}
          max={top}
          step={step}
          aria-label={`Maximum ${label} value`}
          value={highDraft ?? String(high)}
          onChange={(event) => setHighDraft(event.target.value)}
          onBlur={() => commit(highDraft, 'high')}
          onKeyDown={(event) => {
            if (event.key === 'Enter') commit(highDraft, 'high');
          }}
        />
      </div>
    </FilterDialog>
  );
}

/** Extract labels only from declarative cell content, never mounted editor DOM. */
export function tableCellText(node: ReactNode): string {
  if (node == null || typeof node === 'boolean') return '';
  if (typeof node === 'string' || typeof node === 'number') return String(node);
  if (Array.isArray(node)) return node.map(tableCellText).join('');
  if (typeof node === 'object' && 'props' in node) {
    return tableCellText((node.props as { children?: ReactNode }).children);
  }
  return '';
}
