import {
  type CSSProperties,
  type ReactNode,
  type RefObject,
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from 'react';
import { createPortal } from 'react-dom';
import { COMMON_CONDITIONS, MANEUVERS, POSTURES } from '../../../../../shared/constants/combat.ts';
import { conditionLabel, conditionsInclude } from '../../../../../shared/domain/conditions.ts';
import type { SituationSheet } from '../../../../../shared/domain/rollSituations.ts';
import { useCharacterHeaderChrome } from '../../../../components/CharacterHeaderChromeContext.tsx';
import { ConditionChip } from '../../../../components/ui/ConditionChip.tsx';
import { InfoTooltip } from '../../../../components/ui/InfoTooltip.tsx';
import { getLocalDb } from '../../../../db/dexie.ts';
import { DRAFT_FIELD_CLASS, useDraftField } from '../../../../hooks/useDraftField.ts';
import { useFlashState } from '../../../../hooks/useFlashState.ts';
import { useViewportBoundedOverlay } from '../../../../hooks/useViewportBoundedOverlay.ts';
import type { StatusBarPreferences } from '../../../../lib/statusBarPreferences.ts';
import { makeFlashKey } from '../../../../sync/flashBus.ts';
import { RollableRow } from '../RollableRow.tsx';
import { hpVarFor } from '../hpColor.ts';
import type { RollRequest } from '../rollTypes.ts';
import { SituationsOn } from '../situations/SituationsOn.tsx';
import { useSituationSwitch } from '../situations/useSituationSwitch.ts';
import type { CombatPatch } from '../useCombatPatch.ts';
import { useConditionsToggle } from '../useConditionsToggle.ts';
import type { PoolBumpers } from '../usePoolBumpers.ts';

type StatusPanel = 'HP' | 'FP' | 'posture' | 'maneuver' | 'conditions';

interface CurrentStatusBarProps {
  character: SituationSheet;
  bumpers: PoolBumpers;
  canWrite: boolean;
  patchCombat: CombatPatch;
  openRoll: (request: RollRequest) => void;
  top?: number;
  onHeightChange?: (height: number) => void;
  preferences?: StatusBarPreferences;
  embedded?: boolean;
}

interface RangePoint {
  value: number;
  label: string;
}

interface HpCheck {
  label: 'Stay conscious' | 'Death check';
  target: number;
  from: NonNullable<RollRequest['from']>;
}

/** Match a caption to the range thumb's numeric position, including uneven thresholds. */
export function rangePointPercent(value: number, minimum: number, maximum: number): number {
  if (maximum <= minimum) return 0;
  return Math.max(0, Math.min(100, ((value - minimum) / (maximum - minimum)) * 100));
}

interface PoolTriggerProps {
  label: 'HP' | 'FP';
  current: number;
  max: number;
  warning?: string | undefined;
  flashProps: ReturnType<typeof useFlashState>['flashProps'];
  open: boolean;
  panelId: string;
  onToggle: (trigger: HTMLButtonElement) => void;
  compact?: boolean;
}

function PoolTrigger({
  label,
  current,
  max,
  warning,
  flashProps,
  open,
  panelId,
  onToggle,
  compact = false,
}: PoolTriggerProps) {
  const compactValue = `${current}/${max}`;
  const longCompactValue = compactValue.length >= 9;
  return (
    <button
      type="button"
      {...flashProps}
      className={`field-rollback-flash btn btn-sm min-h-11 w-full min-w-0 px-1 ${compact ? 'btn-ghost h-auto flex-col justify-center gap-0 rounded-none px-0.5 text-center max-[1279px]:border-0! max-[1279px]:shadow-none! min-[1280px]:h-9 min-[1280px]:min-h-9 min-[1280px]:w-auto min-[1280px]:flex-row min-[1280px]:items-center min-[1280px]:gap-1 min-[1280px]:whitespace-nowrap min-[1280px]:rounded-field min-[1280px]:px-2.5' : 'flex-wrap gap-0.5 gap-y-0 whitespace-normal min-[1280px]:min-h-10 min-[1280px]:w-auto min-[1280px]:gap-1 min-[1280px]:px-2.5'}`}
      aria-label={`Adjust ${label}, current ${current} of ${max}${warning ? `, ${warning}` : ''}`}
      aria-expanded={open}
      aria-controls={panelId}
      onClick={(event) => onToggle(event.currentTarget)}
    >
      {compact ? (
        <>
          <span
            className={`flex w-full min-w-0 justify-center leading-none min-[1280px]:hidden ${longCompactValue ? 'flex-col items-center gap-0' : 'items-baseline gap-1'}`}
          >
            <span className="shrink-0 text-[10px] font-semibold text-base-content/70">{label}</span>
            <span className="num flex min-w-0 max-w-full flex-wrap justify-center text-[13px] font-bold tracking-tight">
              <span className="whitespace-nowrap">{current}</span>
              <span className="whitespace-nowrap">/{max}</span>
            </span>
          </span>
          {warning && (
            <span
              className={`w-full whitespace-normal text-center font-semibold leading-tight text-warning min-[1280px]:hidden ${warning.length > 10 ? 'text-[10px] tracking-tight' : 'text-[11px]'}`}
            >
              {warning}
            </span>
          )}
          <span className="hidden items-center gap-0.5 text-[10px] leading-none min-[1280px]:flex">
            <span className="font-semibold">{label}</span>
            {warning && <span className="font-semibold text-warning">{warning}</span>}
          </span>
          <span className="num hidden whitespace-nowrap text-base font-semibold min-[1280px]:inline">
            {current} <span className="text-muted">/ {max}</span>
          </span>
          <span aria-hidden="true" className="hidden text-[10px] text-dim min-[1280px]:inline">
            {open ? '▴' : '▾'}
          </span>
        </>
      ) : (
        <>
          <span className="font-semibold">{label}</span>
          <span className="num text-base">{current}</span>
          <span className="num text-xs text-base-content/60">/ {max}</span>
          {warning && (
            <span className="badge badge-warning badge-xs max-w-full truncate min-[1280px]:ml-1">
              {warning}
            </span>
          )}
          <span aria-hidden="true" className="text-[10px] text-dim">
            {open ? '▴' : '▾'}
          </span>
        </>
      )}
    </button>
  );
}

interface PoolAdjustmentPanelProps {
  id: string;
  label: 'HP' | 'FP';
  current: number;
  max: number;
  canWrite: boolean;
  points: readonly RangePoint[];
  recovery: string;
  footnote: string;
  onDelta: (delta: number) => void;
  onReset: () => void;
  onSetValue: (value: number) => void;
  panelTop: number;
  hpCheck?: HpCheck | undefined;
  openRoll: (request: RollRequest) => void;
  embedded?: boolean;
}

function PoolAdjustmentPanel({
  id,
  label,
  current,
  max,
  canWrite,
  points,
  recovery,
  footnote,
  onDelta,
  onReset,
  onSetValue,
  panelTop,
  hpCheck,
  openRoll,
  embedded = false,
}: PoolAdjustmentPanelProps) {
  const listId = useId();
  const minimum = -max;
  const sliderValue = Math.max(minimum, Math.min(max, current));
  const panelStyle = {
    '--pool-panel-top': `${panelTop}px`,
    maxHeight:
      'min(calc(100dvh - var(--pool-panel-top) - 1rem), var(--viewport-overlay-available-height, calc(100dvh - var(--pool-panel-top) - 1rem)))',
  } as CSSProperties;
  const panelRef = useViewportBoundedOverlay<HTMLFieldSetElement>(true, undefined, {
    constrainHeight: true,
  });

  return (
    <fieldset
      ref={panelRef}
      id={id}
      aria-label={`${label} adjustment`}
      style={panelStyle}
      className={`dropdown-content fixed! left-1/2! right-auto! top-[var(--pool-panel-top)]! z-50 max-h-[calc(100dvh_-_var(--pool-panel-top)_-_1rem)] w-[calc(100dvw_-_2rem)] max-w-[min(32rem,var(--viewport-overlay-available-width,calc(100dvw-1rem)))] translate-x-[calc(-50%+var(--viewport-overlay-shift-x,0px))] overflow-y-auto overscroll-contain rounded-box border border-base-300 bg-base-100 p-4 shadow-arcane-lg min-[1280px]:absolute! min-[1280px]:left-0! min-[1280px]:right-auto! min-[1280px]:top-full! ${embedded ? 'min-[1280px]:mt-[13px]' : 'min-[1280px]:mt-[9px]'} min-[1280px]:w-[32rem] min-[1280px]:max-w-[min(calc(100dvw_-_2rem),var(--viewport-overlay-available-width,calc(100dvw_-_2rem)))] min-[1280px]:translate-x-[var(--viewport-overlay-shift-x,0px)]`}
    >
      <div className="mb-3">
        <div className="flex items-start justify-between gap-3">
          <div>
            <p className="font-semibold">{label === 'HP' ? 'Hit Points' : 'Fatigue Points'}</p>
          </div>
          {!canWrite && <strong className="num text-xl">{current}</strong>}
        </div>
        {canWrite && (
          <div
            className="join mt-3 grid w-full grid-cols-[minmax(2.75rem,1fr)_auto_minmax(2.75rem,1fr)]"
            aria-label={`${label} step controls`}
          >
            <button
              type="button"
              className="btn btn-sm join-item min-h-11 w-full px-2"
              aria-label={`Decrease ${label} by 1`}
              onClick={() => onDelta(-1)}
            >
              −1
            </button>
            <output
              aria-label={`Current ${label}`}
              className="join-item num flex min-h-11 min-w-20 items-center justify-center border-y border-base-300 bg-base-200 px-3 text-xl font-bold"
            >
              {current}
            </output>
            <button
              type="button"
              className="btn btn-sm join-item min-h-11 w-full px-2"
              aria-label={`Increase ${label} by 1`}
              onClick={() => onDelta(1)}
            >
              +1
            </button>
          </div>
        )}
      </div>
      <input
        type="range"
        min={minimum}
        max={max}
        step={1}
        list={listId}
        value={sliderValue}
        disabled={!canWrite}
        aria-label={`Set ${label}`}
        className={`range range-sm w-full ${label === 'HP' ? 'range-error' : 'range-info'}`}
        onChange={(event) => onSetValue(event.currentTarget.valueAsNumber)}
      />
      <datalist id={listId}>
        {points.map((point) => (
          <option key={`${point.value}:${point.label}`} value={point.value} label={point.label} />
        ))}
      </datalist>
      <div
        aria-hidden="true"
        className="relative h-16 text-base-content/40"
        style={{ marginInline: 'calc(var(--size-selector, 0.25rem) * 2.5)' }}
      >
        {points.map((point, index) => {
          const percent = rangePointPercent(point.value, minimum, max);
          const anchor = percent === 0 ? 'start' : percent === 100 ? 'end' : 'center';
          const alignment =
            anchor === 'start'
              ? 'translate-x-0 text-left'
              : anchor === 'end'
                ? '-translate-x-full text-right'
                : '-translate-x-1/2 text-center';
          return (
            <div key={`${point.value}:${point.label}`}>
              <span
                data-range-point={point.value}
                className="absolute top-0 h-1.5 w-px -translate-x-1/2 bg-current"
                style={{ left: `${percent}%` }}
              />
              <span
                data-range-label={point.value}
                data-range-anchor={anchor}
                className={`absolute ${index % 2 === 0 ? 'top-2' : 'top-9'} ${alignment} whitespace-nowrap text-[10px] leading-tight text-muted`}
                style={{ left: `${percent}%` }}
              >
                <span className="num block font-semibold text-base-content/80">{point.value}</span>
                <span>{point.label}</span>
              </span>
            </div>
          );
        })}
      </div>
      <p className="mt-2 text-xs text-base-content/70">{recovery}</p>
      <p className="mt-1 text-xs text-dim">{footnote}</p>
      {canWrite && (
        <button type="button" className="btn btn-sm mt-3 w-full" onClick={onReset}>
          Reset
        </button>
      )}
      {label === 'HP' && hpCheck && (
        <div className="mt-3 border-t border-base-300 pt-3">
          <RollableRow
            label={hpCheck.label}
            baseTarget={hpCheck.target}
            from={hpCheck.from}
            openRoll={openRoll}
          />
        </div>
      )}
      {label === 'FP' && current <= -max && (
        <p className="mt-3 text-xs text-warning">
          FP floor reached — further fatigue costs 1 HP per FP (B426).
        </p>
      )}
    </fieldset>
  );
}

function poolWarnings(bumpers: PoolBumpers): { hp?: string; fp?: string } {
  const result: { hp?: string; fp?: string } = {};
  if (bumpers.hpMax > 0 && bumpers.hp < Math.ceil(bumpers.hpMax / 3)) result.hp = 'Reeling';
  if (bumpers.hp <= 0) result.hp = 'Stay conscious';
  if (bumpers.hp <= -bumpers.hpMax) result.hp = 'Death checks';
  if (bumpers.fpMax > 0 && bumpers.fp < Math.ceil(bumpers.fpMax / 3)) result.fp = 'Tired';
  if (bumpers.fp <= 0) result.fp = 'Exhausted';
  return result;
}

function nullableTextParser(value: string): string | null {
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

/**
 * Invisible stand-in for a pool button at its widest reachable state: HP's
 * longest warning ("Stay conscious") at the −5×max floor, FP's at −max. The header layout is measured against this, so stepping
 * HP or FP never changes whether the status strip sits inline.
 */
function PoolWidthProbe({
  label,
  warning,
  floor,
  max,
}: {
  label: string;
  warning: string;
  floor: number;
  max: number;
}) {
  return (
    <span
      aria-hidden="true"
      data-pool-probe
      className="btn btn-sm btn-ghost pointer-events-none invisible absolute top-0 left-0 hidden h-9 min-h-9 items-center gap-1 whitespace-nowrap px-2.5 min-[1280px]:inline-flex"
    >
      <span className="flex items-center gap-0.5 text-[10px] leading-none">
        <span className="font-semibold">{label}</span>
        <span className="font-semibold">{warning}</span>
      </span>
      <span className="num whitespace-nowrap text-base font-semibold">
        {floor} / {max}
      </span>
      <span className="text-[10px]">▾</span>
    </span>
  );
}

function StateTrigger({
  label,
  summary,
  open,
  panelId,
  onToggle,
  flat = false,
}: {
  label: string;
  summary: string;
  open: boolean;
  panelId: string;
  onToggle: (trigger: HTMLButtonElement) => void;
  flat?: boolean;
}) {
  return (
    <button
      type="button"
      className={`btn btn-sm min-h-11 w-full min-w-0 justify-between gap-1 px-1.5 text-left ${flat ? 'min-[1280px]:h-9 min-[1280px]:min-h-9' : 'min-[1280px]:min-h-10'} min-[1280px]:gap-2 min-[1280px]:px-2 ${flat ? 'btn-ghost rounded-none max-[1279px]:border-0! max-[1279px]:shadow-none! min-[1280px]:rounded-field' : ''}`}
      aria-label={`Change ${label.toLowerCase()}, current ${summary}`}
      aria-expanded={open}
      aria-controls={panelId}
      onClick={(event) => onToggle(event.currentTarget)}
    >
      <span className="min-w-0 min-[1280px]:flex min-[1280px]:items-baseline min-[1280px]:gap-2">
        <span className="label-eyebrow block text-[10px] min-[1280px]:shrink-0">{label}</span>
        <span className="block truncate text-xs font-semibold" title={summary}>
          {summary}
        </span>
      </span>
      <span aria-hidden="true" className="shrink-0 text-[10px] text-base-content/50">
        {open ? '▴' : '▾'}
      </span>
    </button>
  );
}

function ChoicePanel({
  id,
  panelTop,
  title,
  description,
  alignEnd = false,
  embedded = false,
  children,
}: {
  id: string;
  panelTop: number;
  title: string;
  description?: string;
  alignEnd?: boolean;
  embedded?: boolean;
  children: ReactNode;
}) {
  const panelStyle = {
    '--status-panel-top': `${panelTop}px`,
    maxHeight:
      'min(calc(100dvh - var(--status-panel-top) - 1rem), var(--viewport-overlay-available-height, 100dvh))',
  } as CSSProperties;
  const panelRef = useViewportBoundedOverlay<HTMLElement>(true, undefined, {
    constrainHeight: true,
  });
  return (
    <section
      ref={panelRef}
      id={id}
      style={panelStyle}
      className={`dropdown-content fixed! left-1/2! top-[var(--status-panel-top)]! z-50 max-h-[calc(100dvh_-_var(--status-panel-top)_-_1rem)] w-[calc(100dvw_-_2rem)] max-w-[min(32rem,var(--viewport-overlay-available-width,calc(100dvw-1rem)))] translate-x-[calc(-50%+var(--viewport-overlay-shift-x,0px))] overflow-y-auto overscroll-contain rounded-box border border-base-300 bg-base-100 p-4 shadow-arcane-lg min-[1280px]:absolute! min-[1280px]:top-full! ${embedded ? 'min-[1280px]:mt-[13px]' : 'min-[1280px]:mt-[9px]'} min-[1280px]:w-96 min-[1280px]:translate-x-[var(--viewport-overlay-shift-x,0px)] ${alignEnd ? 'min-[1280px]:left-auto! min-[1280px]:right-0!' : 'min-[1280px]:left-0! min-[1280px]:right-auto!'}`}
    >
      <h2 className="font-display text-lg">{title}</h2>
      {description && <p className="mt-1 text-xs text-base-content/60">{description}</p>}
      <div className="mt-3">{children}</div>
    </section>
  );
}

/** Inline trigger cells are w-44 (11rem) with gap-2 (0.5rem) between the three. */
const INLINE_STRIP_REM = 3 * 11 + 2 * 0.5;
const INLINE_HYSTERESIS = 16;

function px(value: string): number {
  return Number.parseFloat(value) || 0;
}

/** Natural width of the growing left group (brand + nav), floored at its min-width. */
function leftGroupWidth(left: HTMLElement): number {
  const nav = left.querySelector('nav');
  const pieces = [...left.children] as HTMLElement[];
  let natural = px(getComputedStyle(left).columnGap) * Math.max(0, pieces.length - 1);
  for (const piece of pieces) {
    if (piece !== nav) {
      natural += piece.offsetWidth;
      continue;
    }
    const groups = [...piece.children] as HTMLElement[];
    natural += px(getComputedStyle(piece).columnGap) * Math.max(0, groups.length - 1);
    for (const group of groups) natural += group.offsetWidth;
  }
  return Math.max(natural, px(getComputedStyle(left).minWidth));
}

/**
 * Posture/Maneuver/Conditions join the header row only when the row has room
 * left for them beside its natural content (the character name truncates
 * first, so its untruncated width, up to the link's max-width, counts).
 * Otherwise they keep their own strip. The result does not depend on the
 * current mode, so a small hysteresis band keeps the layout from flickering
 * at the boundary.
 */
function shouldInlineStatusStrip(header: Element, wasInline: boolean): boolean {
  const style = getComputedStyle(header);
  const available = header.clientWidth - px(style.paddingLeft) - px(style.paddingRight);
  const rowGap = px(style.columnGap);
  const items = [...header.querySelectorAll<HTMLElement>('[data-header-row-item]')];
  const name = header.querySelector<HTMLElement>('[data-header-name]');
  const nameMax = name ? px(getComputedStyle(name).maxWidth) || Number.POSITIVE_INFINITY : 0;
  const truncated = name ? Math.max(0, Math.min(name.scrollWidth, nameMax) - name.clientWidth) : 0;
  let used = rowGap * Math.max(0, items.length - 1) + truncated;
  for (const item of items) {
    if (item.hasAttribute('data-header-left')) {
      used += leftGroupWidth(item);
      continue;
    }
    // Pools count at their widest state so HP/FP changes cannot flip the layout.
    const probe = item.querySelector<HTMLElement>('[data-pool-probe]');
    used += Math.max(item.offsetWidth, probe?.offsetWidth ?? 0);
  }
  const rootFont = px(getComputedStyle(document.documentElement).fontSize) || 16;
  const needed = rootFont * INLINE_STRIP_REM + rowGap + (wasInline ? 0 : INLINE_HYSTERESIS);
  return available - used >= needed;
}

/**
 * The trigger of the open panel. A layout-mode change re-parents the strip and
 * detaches the stored trigger, so fall back to whichever trigger is expanded.
 */
function currentTrigger(
  ref: RefObject<HTMLButtonElement | null>,
  panelId: string,
): HTMLButtonElement | null {
  if (ref.current?.isConnected) return ref.current;
  return document.querySelector<HTMLButtonElement>(
    `button[aria-expanded="true"][aria-controls="${CSS.escape(panelId)}"]`,
  );
}

export function CurrentStatusBar({
  character,
  bumpers,
  canWrite,
  patchCombat,
  openRoll,
  top = 64,
  onHeightChange,
  preferences = { showStatusHeader: false },
  embedded = false,
}: CurrentStatusBarProps) {
  const mobileChrome = useCharacterHeaderChrome();
  const hpFlash = useFlashState(makeFlashKey('character_combat', character.id, 'currentHp'));
  const fpFlash = useFlashState(makeFlashKey('character_combat', character.id, 'currentFp'));
  const [openPanel, setOpenPanel] = useState<StatusPanel | null>(null);
  const [customManeuver, setCustomManeuver] = useState(false);
  const barRef = useRef<HTMLElement>(null);
  const lastTrigger = useRef<HTMLButtonElement | null>(null);
  const { conditions, toggle: toggleCondition } = useConditionsToggle(
    character,
    canWrite,
    patchCombat,
  );
  const switches = useSituationSwitch(character);
  const situations = character.situations ?? [];
  const leftOn = situations.filter(({ active }) => active).length;
  const posture = character.combat?.posture ?? 'standing';
  const postureSummary = `${posture.charAt(0).toUpperCase()}${posture.slice(1)}`;
  const storedManeuver = character.combat?.maneuver ?? null;
  const activeManeuver = MANEUVERS.find(
    (entry) =>
      storedManeuver != null && entry.label.toLowerCase() === storedManeuver.trim().toLowerCase(),
  );
  const warnings = poolWarnings(bumpers);
  const hpColor = hpVarFor(bumpers.hpMax > 0 ? bumpers.hp / bumpers.hpMax : 0);
  const fpColor = hpVarFor(bumpers.fpMax > 0 ? bumpers.fp / bumpers.fpMax : 0);
  const panelId = useId();
  const conditionSummary =
    conditions.length === 0
      ? 'None'
      : `${conditionLabel(conditions[0] as string)}${conditions.length > 1 ? ` +${conditions.length - 1}` : ''}`;
  const reelingSuggested =
    canWrite &&
    bumpers.hpMax > 0 &&
    bumpers.hp < Math.ceil(bumpers.hpMax / 3) &&
    !conditionsInclude(conditions, 'reeling');

  const maneuverField = useDraftField<string | null>({
    name: 'maneuver',
    serverValue: storedManeuver,
    format: (value) => value ?? '',
    parse: nullableTextParser,
    onSave: (value) => patchCombat('maneuver', value),
    enqueueOnCommit: {
      readCommitted: async () => {
        const db = getLocalDb();
        return db.transaction('r', [db.characters, db.characterCombat], async () => {
          const characterRow = await db.characters.get(character.id);
          if (!characterRow) throw new Error('Character no longer exists');
          return (await db.characterCombat.get(character.id))?.maneuver ?? null;
        });
      },
    },
    flashKey: makeFlashKey('character_combat', character.id, 'maneuver'),
  });
  const commitManeuver = maneuverField.commit;
  const commitPendingCustomManeuver = useCallback(() => {
    if (openPanel === 'maneuver' && customManeuver && canWrite) commitManeuver();
  }, [canWrite, commitManeuver, customManeuver, openPanel]);

  const hpPoints = [
    { value: -bumpers.hpMax, label: 'Death check' },
    { value: 0, label: 'Stay conscious' },
    { value: Math.ceil(bumpers.hpMax / 3), label: 'Reeling ends' },
    { value: bumpers.hpMax, label: 'Full' },
  ] as const;
  const fpPoints = [
    { value: -bumpers.fpMax, label: 'Unconscious' },
    { value: 0, label: 'Exhausted' },
    { value: Math.ceil(bumpers.fpMax / 3), label: 'Tired ends' },
    { value: bumpers.fpMax, label: 'Rested' },
  ] as const;
  const hpCheck: HpCheck | undefined =
    bumpers.hp <= 0
      ? {
          label: bumpers.hp <= -bumpers.hpMax ? 'Death check' : 'Stay conscious',
          target: character.derived.effectiveHt,
          from: ({ derived }) => ({ target: derived.effectiveHt }),
        }
      : undefined;
  const activePool =
    openPanel === 'HP'
      ? {
          label: 'HP' as const,
          current: bumpers.hp,
          max: bumpers.hpMax,
          points: hpPoints,
          recovery: 'Recovery: make one HT roll per day; success restores 1 HP (B424).',
          footnote: `At 0 HP or less, roll HT each turn to stay conscious. Death checks begin at −${bumpers.hpMax} HP and repeat at each full −${bumpers.hpMax} HP threshold; certain death is −${5 * bumpers.hpMax} HP.`,
          onDelta: bumpers.bumpHp,
          onReset: bumpers.resetHp,
          onSetValue: bumpers.setHp,
          hpCheck,
        }
      : openPanel === 'FP'
        ? {
            label: 'FP' as const,
            current: bumpers.fp,
            max: bumpers.fpMax,
            points: fpPoints,
            recovery: 'Recovery: normally regain 1 FP per 10 minutes of rest (B426).',
            footnote: `At −${bumpers.fpMax} FP, further fatigue loss is paid from HP instead.`,
            onDelta: bumpers.bumpFp,
            onReset: bumpers.resetFp,
            onSetValue: bumpers.setFp,
          }
        : null;

  useLayoutEffect(() => {
    const bar = barRef.current;
    if (!bar || !onHeightChange) return;
    const report = () => onHeightChange(bar.getBoundingClientRect().height);
    report();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(report);
    observer.observe(bar);
    return () => observer.disconnect();
  }, [onHeightChange]);

  useEffect(() => {
    if (openPanel === null) return;
    const dismissOutside = (event: PointerEvent) => {
      const activeDropdown = currentTrigger(lastTrigger, panelId)?.closest('.dropdown');
      if (!activeDropdown?.contains(event.target as Node)) {
        commitPendingCustomManeuver();
        setOpenPanel(null);
      }
    };
    const dismissWithEscape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      commitPendingCustomManeuver();
      setOpenPanel(null);
      requestAnimationFrame(() => currentTrigger(lastTrigger, panelId)?.focus());
    };
    document.addEventListener('pointerdown', dismissOutside);
    document.addEventListener('keydown', dismissWithEscape);
    return () => {
      document.removeEventListener('pointerdown', dismissOutside);
      document.removeEventListener('keydown', dismissWithEscape);
    };
  }, [commitPendingCustomManeuver, openPanel, panelId]);

  const showStatusHeader = preferences.showStatusHeader;
  // compact: below 1280px (the strip lives in the mobile grid); strip: its own
  // header line after the right-hand controls; inline: inside the header row.
  const [mode, setMode] = useState<'compact' | 'strip' | 'inline'>('compact');
  const inline = mode === 'inline';
  useLayoutEffect(() => {
    const header = barRef.current?.closest('header');
    if (!embedded || !showStatusHeader || !header) {
      setMode('compact');
      return;
    }
    const wide = window.matchMedia('(min-width: 1280px)');
    const measure = () =>
      setMode((was) => {
        if (!wide.matches) return 'compact';
        // Situations left on need the strip's room beside Conditions.
        return !leftOn && shouldInlineStatusStrip(header, was === 'inline') ? 'inline' : 'strip';
      });
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(measure);
    observer.observe(header);
    for (const item of header.querySelectorAll(
      '[data-header-row-item], [data-header-name], [data-pool-probe]',
    )) {
      observer.observe(item);
    }
    wide.addEventListener('change', measure);
    void document.fonts?.ready.then(measure);
    return () => {
      observer.disconnect();
      wide.removeEventListener('change', measure);
    };
  }, [embedded, showStatusHeader, leftOn]);
  useEffect(() => {
    if (showStatusHeader) return;
    if (openPanel === 'maneuver') commitPendingCustomManeuver();
    if (openPanel === 'posture' || openPanel === 'maneuver' || openPanel === 'conditions') {
      setOpenPanel(null);
    }
  }, [commitPendingCustomManeuver, openPanel, showStatusHeader]);

  const closeAndFocus = () => {
    setOpenPanel(null);
    requestAnimationFrame(() => currentTrigger(lastTrigger, panelId)?.focus());
  };
  const togglePanel = (panel: StatusPanel, trigger: HTMLButtonElement) => {
    lastTrigger.current = trigger;
    setOpenPanel((current) => (current === panel ? null : panel));
  };
  // Fixed overlays must start on the first whole pixel after the bar. Using
  // the fractional bottom directly can round the panel upward by one device
  // pixel and leave it overlapping the bar at zoomed/boundary widths.
  const panelTop = Math.ceil(barRef.current?.getBoundingClientRect().bottom ?? top + 120);
  // In strip mode the strip is portaled after the header's right-hand controls so
  // keyboard order follows the visual order (row 1 first, then the strip).
  const stripHost =
    mode === 'strip' ? document.getElementById('character-status-header-strip-slot') : null;
  // Strip cells share their own line; inline cells have a fixed width that
  // INLINE_STRIP_REM accounts for.
  const stateCell = embedded
    ? inline
      ? 'min-[1280px]:w-44 min-[1280px]:flex-none'
      : 'min-[1280px]:min-w-36 min-[1280px]:flex-[0_1_16rem]'
    : 'min-[1280px]:flex-1';

  const statusStrip = showStatusHeader && (
    <fieldset
      aria-label="Status header"
      className={
        embedded
          ? `m-0 min-w-0 border-0 p-0 order-last col-span-full grid grid-cols-3 gap-0 border-t border-base-300/60 min-[1280px]:flex min-[1280px]:gap-2 ${
              inline
                ? 'min-[1280px]:order-2 min-[1280px]:shrink-0 min-[1280px]:border-t-0'
                : 'min-[1280px]:order-6 min-[1280px]:mt-2 min-[1280px]:w-full min-[1280px]:pt-2'
            }`
          : 'm-0 min-w-0 border-0 p-0 col-span-2 grid grid-cols-3 gap-0 min-[1280px]:contents'
      }
    >
      <div
        className={`dropdown min-w-0 ${stateCell} ${openPanel === 'posture' ? 'dropdown-open' : ''}`}
      >
        <StateTrigger
          label="Posture"
          summary={postureSummary}
          open={openPanel === 'posture'}
          panelId={panelId}
          onToggle={(trigger) => togglePanel('posture', trigger)}
          flat={embedded}
        />
        {openPanel === 'posture' && (
          <ChoicePanel id={panelId} panelTop={panelTop} title="Posture" embedded={embedded}>
            <div className="flex flex-wrap gap-2">
              {POSTURES.map((entry) => (
                <ConditionChip
                  key={entry}
                  label={entry}
                  active={posture === entry}
                  className="capitalize"
                  onClick={() => {
                    void patchCombat('posture', entry);
                    closeAndFocus();
                  }}
                  disabled={!canWrite}
                />
              ))}
            </div>
          </ChoicePanel>
        )}
      </div>
      <div
        className={`dropdown min-w-0 ${stateCell} ${openPanel === 'maneuver' ? 'dropdown-open' : ''}`}
      >
        <StateTrigger
          label="Maneuver"
          summary={storedManeuver ?? 'None'}
          open={openPanel === 'maneuver'}
          panelId={panelId}
          onToggle={(trigger) => togglePanel('maneuver', trigger)}
          flat={embedded}
        />
        {openPanel === 'maneuver' && (
          <ChoicePanel id={panelId} panelTop={panelTop} title="Maneuver" embedded={embedded}>
            <div className="mb-3 flex gap-2">
              <button
                type="button"
                className={`btn btn-xs ${customManeuver ? '' : 'btn-primary'}`}
                onClick={() => setCustomManeuver(false)}
              >
                Presets
              </button>
              <button
                type="button"
                className={`btn btn-xs ${customManeuver ? 'btn-primary' : ''}`}
                onClick={() => setCustomManeuver(true)}
              >
                Custom
              </button>
            </div>
            {customManeuver ? (
              <input
                aria-label="Custom maneuver"
                className={`${DRAFT_FIELD_CLASS} input input-bordered input-sm w-full`}
                placeholder="e.g. Ready — draw sword"
                disabled={!canWrite}
                {...maneuverField.inputProps}
              />
            ) : (
              <div className="flex flex-wrap gap-2">
                {MANEUVERS.map((entry) => (
                  <ConditionChip
                    key={entry.id}
                    label={entry.label}
                    active={activeManeuver?.id === entry.id}
                    onClick={() => {
                      void patchCombat(
                        'maneuver',
                        activeManeuver?.id === entry.id ? null : entry.label,
                      );
                      closeAndFocus();
                    }}
                    disabled={!canWrite}
                  />
                ))}
              </div>
            )}
            {activeManeuver && (
              <p className="mt-3 text-xs text-base-content/70">{activeManeuver.blurb}</p>
            )}
          </ChoicePanel>
        )}
      </div>
      <div
        className={`dropdown dropdown-end min-w-0 ${stateCell} ${openPanel === 'conditions' ? 'dropdown-open' : ''}`}
      >
        <StateTrigger
          label="Conditions"
          summary={conditionSummary}
          open={openPanel === 'conditions'}
          panelId={panelId}
          onToggle={(trigger) => togglePanel('conditions', trigger)}
          flat={embedded}
        />
        {openPanel === 'conditions' && (
          <ChoicePanel
            id={panelId}
            panelTop={panelTop}
            title="Conditions"
            alignEnd
            embedded={embedded}
          >
            <div className="flex flex-wrap gap-2">
              {COMMON_CONDITIONS.map((entry) => (
                <ConditionChip
                  key={entry}
                  label={conditionLabel(entry)}
                  active={conditions.some(
                    (condition) => condition.trim().toLowerCase() === entry.toLowerCase(),
                  )}
                  onClick={() => toggleCondition(entry)}
                  disabled={!canWrite}
                />
              ))}
            </div>
            {situations.length > 0 && (
              <div
                {...switches.flashProps}
                className="field-rollback-flash mt-3 flex flex-wrap gap-2 border-t border-base-300 pt-3"
              >
                {situations.map((situation) => (
                  <ConditionChip
                    key={situation.group}
                    label={situation.label}
                    active={situation.active}
                    onClick={() => void switches.set(situation, !situation.active)}
                    disabled={!canWrite}
                    className="max-w-full text-left [overflow-wrap:anywhere]"
                  />
                ))}
              </div>
            )}
            {reelingSuggested && (
              <p className="mt-3 text-xs text-warning">
                <InfoTooltip
                  content={`HP (${bumpers.hp}) is below one-third of maximum (B419). Move and Dodge are already halved numerically; Reeling is a manual reminder and adds no extra penalty.`}
                >
                  Reeling suggested
                </InfoTooltip>
              </p>
            )}
            <div className="mt-4 flex justify-end">
              <button type="button" className="btn btn-primary btn-sm" onClick={closeAndFocus}>
                Done
              </button>
            </div>
          </ChoicePanel>
        )}
      </div>
      {leftOn > 0 && (
        <SituationsOn
          character={character}
          canWrite={canWrite}
          className="col-span-full px-1.5 py-1 min-[1280px]:max-w-1/2 min-[1280px]:flex-[1_0_auto] min-[1280px]:p-0"
        />
      )}
    </fieldset>
  );

  // Without the status header one fits in the row; more get a line of their own.
  const wideSlot =
    embedded && !showStatusHeader && leftOn > 1
      ? document.getElementById('character-status-header-strip-slot')
      : null;
  const onLine = !showStatusHeader && leftOn > 0 && (
    <>
      <SituationsOn
        character={character}
        canWrite={canWrite}
        className={
          embedded
            ? `order-last col-span-full border-t border-base-300/60 px-1.5 py-1 min-[1280px]:max-w-56 min-[1280px]:border-0 min-[1280px]:p-0 ${wideSlot ? 'min-[1280px]:hidden' : 'min-[1280px]:order-2 min-[1280px]:shrink-0'}`
            : 'col-span-2'
        }
      />
      {wideSlot &&
        createPortal(
          <SituationsOn
            character={character}
            canWrite={canWrite}
            className="order-6 w-full pt-2"
          />,
          wideSlot,
        )}
    </>
  );

  return (
    <aside
      ref={barRef}
      className={
        embedded
          ? 'relative w-full bg-base-100 min-[1280px]:contents'
          : 'fixed inset-x-0 z-40 border-b border-base-300 bg-base-100 shadow-md'
      }
      style={embedded ? undefined : { top }}
      aria-label="Current Status"
    >
      <div
        className={`mx-auto grid max-w-[80rem] ${embedded ? 'grid-cols-[max-content_repeat(2,minmax(2.75rem,8rem))_1fr_max-content] gap-0 min-[1280px]:contents' : `grid-cols-2 gap-1 px-2 py-1 min-[1280px]:flex min-[1280px]:items-center min-[1280px]:gap-2 min-[1280px]:px-7 ${showStatusHeader ? 'min-[1280px]:py-2' : 'min-[1280px]:py-1'}`}`}
      >
        {embedded && <div className="min-w-0 min-[1280px]:hidden">{mobileChrome?.menu}</div>}
        {!embedded && (
          <div className="hidden min-[1280px]:block min-[1280px]:min-w-28">
            <span className="label-eyebrow">Current Status</span>
          </div>
        )}
        {inline && statusStrip}
        {onLine}
        <div
          data-header-row-item
          className={`dropdown dropdown-start relative min-w-0 before:absolute before:inset-y-2 before:left-0 before:w-px before:bg-base-300/70 before:content-[''] min-[1280px]:before:hidden ${embedded ? 'min-[1280px]:order-3 min-[1280px]:shrink-0' : ''} ${openPanel === 'HP' ? 'dropdown-open' : ''}`}
          style={{ color: hpColor }}
        >
          <PoolTrigger
            label="HP"
            current={bumpers.hp}
            max={bumpers.hpMax}
            warning={warnings.hp}
            flashProps={hpFlash.flashProps}
            open={openPanel === 'HP'}
            panelId={panelId}
            onToggle={(trigger) => togglePanel('HP', trigger)}
            compact={embedded}
          />
          {embedded && (
            <PoolWidthProbe
              label="HP"
              warning="Stay conscious"
              floor={-5 * bumpers.hpMax}
              max={bumpers.hpMax}
            />
          )}
          {activePool?.label === 'HP' && (
            <PoolAdjustmentPanel
              key={activePool.label}
              id={panelId}
              {...activePool}
              canWrite={canWrite}
              panelTop={panelTop}
              openRoll={openRoll}
              embedded={embedded}
            />
          )}
        </div>
        <div
          data-header-row-item
          className={`dropdown dropdown-start relative min-w-0 before:absolute before:inset-y-2 before:left-0 before:w-px before:bg-base-300/70 before:content-[''] min-[1280px]:before:hidden ${embedded ? 'min-[1280px]:order-4 min-[1280px]:shrink-0' : ''} ${openPanel === 'FP' ? 'dropdown-open' : ''}`}
          style={{ color: fpColor }}
        >
          <PoolTrigger
            label="FP"
            current={bumpers.fp}
            max={bumpers.fpMax}
            warning={warnings.fp}
            flashProps={fpFlash.flashProps}
            open={openPanel === 'FP'}
            panelId={panelId}
            onToggle={(trigger) => togglePanel('FP', trigger)}
            compact={embedded}
          />
          {embedded && (
            <PoolWidthProbe
              label="FP"
              warning="Exhausted"
              floor={-bumpers.fpMax}
              max={bumpers.fpMax}
            />
          )}
          {activePool?.label === 'FP' && (
            <PoolAdjustmentPanel
              key={activePool.label}
              id={panelId}
              {...activePool}
              canWrite={canWrite}
              panelTop={panelTop}
              openRoll={openRoll}
              embedded={embedded}
            />
          )}
        </div>
        {embedded && (
          <div className="col-start-5 min-w-0 min-[1280px]:hidden">{mobileChrome?.actions}</div>
        )}
        {mode === 'compact' && statusStrip}
        {mode === 'strip' && !stripHost && statusStrip}
        {mode === 'strip' && stripHost && createPortal(statusStrip, stripHost)}
      </div>
    </aside>
  );
}
