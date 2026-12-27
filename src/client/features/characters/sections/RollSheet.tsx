import { AppIcon } from '../../../components/ui/AppIcon.tsx';
/**
 * RollSheet — the actual dice roller. Rendered by the Combat tab
 * whenever `rollRequest` is non-null. Bottom sheet on mobile
 * (`.roll-sheet-back` overrides `.modal-back`'s centering to anchor
 * to the bottom edge below the `md` breakpoint), centered dialog on
 * larger screens.
 *
 * Two variants share the shell:
 *   - Check rolls (default): 3d6 vs an effective target, the ± steppers
 *     adjust the target modifier, presets replace it (single-select).
 *   - Damage rolls (`request.damage` present): NdM+adds with no target;
 *     the ± steppers adjust the flat adds (e.g. All-Out Attack +2) and
 *     presets are hidden.
 *
 * Every defense row in the Combat tab (Dodge/Parry/Block) is also routed
 * through this sheet with `evaluateRoll` as-is. GURPS defenses don't
 * actually use the skill-roll crit table (a defense "critical" is a
 * roll of 3-4 automatic success or 17-18 automatic failure,
 * independent of the defender's score) — reusing `evaluateRoll` here
 * is a deliberate simplification for this feature pass, not a rules
 * engine. Good enough for "did it work, and by how much."
 */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { formatDamageDice } from '../../../../shared/constants/damage.ts';
import {
  HIT_LOCATION_AIM_PENALTY,
  type HitLocation,
  locationLabel,
} from '../../../../shared/constants/hitLocations.ts';
import { capAttackTarget } from '../../../../shared/domain/combatAdjustments.ts';
import { convertDamageAdds, minBasicDamageFor } from '../../../../shared/domain/damageParse.ts';
import {
  type CritKind,
  evaluateRoll,
  roll3d6,
  rollDamageDice,
} from '../../../../shared/domain/diceRoll.ts';
import { maneuverIdentity } from '../../../../shared/domain/maneuvers.ts';
import { rangeBandForYards } from '../../../../shared/domain/rangedRange.ts';
import {
  type RollSource,
  type SituationSheet,
  amountContext,
  leftOn,
  rollChips,
  rollDice,
  rollParts,
  rollTotals,
  signed,
} from '../../../../shared/domain/rollSituations.ts';
import type { SituationState } from '../../../../shared/domain/situations.ts';
import { evaluateActionOutcomes } from '../../../../shared/domain/skillProcedures.ts';
import { formatSigned } from '../../../../shared/format/number.ts';
import type { CharacterDetail } from '../../../../shared/schemas/character.ts';
import { InfoTooltip } from '../../../components/ui/InfoTooltip.tsx';
import { newClientId } from '../../../sync/outbox.ts';
import { SkillActionDetails, amountsOf } from './SkillActionDetails.tsx';
import { HitLocationMap } from './combat/ArmorLocationMap.tsx';
import { pushRoll } from './rollHistory.ts';
import type { RollRequest, SheetNumbers } from './rollTypes.ts';
import { RollChips } from './situations/RollChips.tsx';
import './combat/armor.css';

export interface RollSheetProps {
  request: RollRequest;
  character: SituationSheet;
  /** What an attack was made with, for its damage roll. */
  carried?: SituationState | undefined;
  /** `left` is what was left on when the roll was opened. */
  onRolled?: (state: SituationState, left: SituationState['on']) => void;
  lastDistance?: number | null;
  onDistanceRolled?: (yards: number) => void;
  onClose: () => void;
}

// -25 (not -10) so the deepest range-penalty preset (-12, B550) is not
// silently clamped to a different value than its chip advertises, AND
// there's headroom to further compose it with the ± stepper toward a
// deep hit-location penalty (e.g. 200 yd + Eye = -12 + -9 = -21) —
// presets are single-select (see applyPreset), so stacking a second
// penalty on top of a chosen preset is the stepper's job.
const MOD_MIN = -25;
const MOD_MAX = 10;

function clampMod(n: number): number {
  return Math.max(MOD_MIN, Math.min(MOD_MAX, n));
}

interface RollResult {
  readonly manaDisaster: boolean;
  readonly dice: readonly [number, number, number];
  readonly total: number;
  readonly margin: number;
  readonly crit: CritKind;
  readonly success: boolean;
  /** Effective target the roll was made against, so a displayed result
   * is self-describing even after the modifier changes underneath it. */
  readonly target: number;
}

interface DamageResult {
  readonly rolls: readonly number[];
  readonly total: number;
  /** Formula the roll was made with, self-describing like `target` above. */
  readonly formula: string;
}

export function RollSheet({
  request,
  character,
  carried,
  onRolled,
  onClose,
  lastDistance,
  onDistanceRolled,
}: RollSheetProps) {
  const [modifier, setModifier] = useState(0);
  const [left] = useState(() => leftOn(character));
  const [state, setState] = useState(carried ?? left);
  const source = useMemo(
    (): (Omit<RollSource, 'from'> & { from: (detail: CharacterDetail) => SheetNumbers }) | null =>
      request.from
        ? {
            from: request.from,
            rolls: request.damage
              ? 'damage'
              : request.attack
                ? 'attack'
                : request.defense
                  ? 'defense'
                  : 'skill',
            contest: Boolean(request.action?.contest),
            amounts: request.action ? amountsOf(request.action) : [],
          }
        : null,
    [request],
  );
  const { totals, chips, footer } = useMemo(() => {
    if (!source) return { totals: null, chips: [], footer: null };
    const chips = rollChips(character, state, source);
    return {
      totals: rollTotals(character, state, source),
      chips,
      footer: request.attack ? rollParts(character, state, source, chips) : null,
    };
  }, [character, state, source, request.attack]);
  const numbers = source && totals ? source.from(totals.detail) : null;
  const baseTarget = totals ? totals.target : request.baseTarget;
  const damage =
    request.damage && (numbers?.damage === null ? null : (numbers?.damage ?? request.damage));
  const attack = request.attack && (numbers?.attack ?? request.attack);
  const context = amountContext(
    numbers?.skill?.procedureContext ?? {},
    source?.amounts ?? [],
    state,
  );
  // Single-select: picking a preset REPLACES the modifier with its
  // value; tapping the same preset again clears back to +0. This
  // keeps "aim at the skull, then the face" a one-tap gesture instead
  // of requiring a manual reset between picks. Documented simplifying
  // choice per the Phase C plan — a multi-select additive stack would
  // need its own UI to show which presets are contributing.
  const [activePreset, setActivePreset] = useState<string | null>(null);
  const [badAmounts, setBadAmounts] = useState<ReadonlySet<string>>(new Set());
  const markAmount = useCallback((id: string, invalid: boolean) => {
    setBadAmounts((old) => {
      const next = new Set(old);
      if (invalid) next.add(id);
      else next.delete(id);
      return next;
    });
  }, []);
  const [result, setResult] = useState<RollResult | null>(null);
  const defenseResolved =
    request.defense === true &&
    request.onDefenseSucceeded !== undefined &&
    result?.success === true;
  const closeResultButton = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (defenseResolved) closeResultButton.current?.focus({ preventScroll: true });
  }, [defenseResolved]);
  const [contextChanged, setContextChanged] = useState(false);
  const [damageResult, setDamageResult] = useState<DamageResult | null>(null);
  const range = attack?.range;
  const minRange = range?.minimumYards ?? 0;
  const maxRange = range?.maxYards ?? Number.POSITIVE_INFINITY;
  const [distanceDraft, setDistanceDraft] = useState(() =>
    String(lastDistance ?? Math.min(maxRange, Math.max(2, minRange))),
  );
  const [aimSeconds, setAimSeconds] = useState(0);
  const [hitLocation, setHitLocation] = useState<HitLocation>('torso');
  const rollButton = useRef<HTMLButtonElement>(null);

  // The default torso roll is one keypress away, just as it is one tap away.
  useEffect(() => {
    if (!request.attack) return;
    const trigger = document.activeElement;
    rollButton.current?.focus({ preventScroll: true });
    return () => {
      if (trigger instanceof HTMLElement) trigger.focus({ preventScroll: true });
    };
  }, [request.attack]);

  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      if (e.key === 'Escape') onClose();
    }
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  const distance = Number(distanceDraft);
  const rangeValid =
    !attack?.ranged ||
    (Number.isFinite(distance) && distance > 0 && distance >= minRange && distance <= maxRange);
  const band = attack?.ranged && rangeValid ? rangeBandForYards(distance) : null;
  const rangeMod = band?.penalty ?? 0;
  const previous = band ? band.lower : distance > maxRange ? maxRange : 0;
  const next = band ? Math.min(band.next, maxRange) : Math.max(minRange, Math.min(2, maxRange));
  const aimMod =
    attack?.ranged && !attack.preventsAim && aimSeconds > 0
      ? Math.max(0, attack.accuracy) + Math.min(aimSeconds - 1, 2)
      : 0;
  const locationMod = attack ? HIT_LOCATION_AIM_PENALTY[hitLocation] : 0;
  const effectiveTarget = capAttackTarget(
    Math.floor((baseTarget ?? 0) + modifier + rangeMod + aimMod + locationMod),
    attack?.skillCap,
  );
  const declarationChanged =
    request.maneuverIdentity !== undefined &&
    request.maneuverIdentity !==
      maneuverIdentity(character.combat?.maneuver, character.combat?.maneuverSelection);
  const staleRoll =
    contextChanged || request.isCurrent?.() === false
      ? `The attack context changed. Choose the ${request.defense ? 'defense' : 'attack'} again.`
      : declarationChanged
        ? `Maneuver changed. Choose the ${request.defense ? 'defense' : 'attack'} again.`
        : null;
  // B345: check eligibility before rolling, not when classifying a natural 3 or 4.
  const rollBlocked =
    staleRoll ??
    numbers?.blocked ??
    (badAmounts.size
      ? 'Fix the amount'
      : !rangeValid
        ? 'Enter a valid distance'
        : request.damage && !damage
          ? 'Damage is no longer available'
          : !damage && baseTarget === null
            ? request.defense
              ? 'Defense is no longer available'
              : 'Choose a situation'
            : attack && effectiveTarget < 3
              ? `Skill ${effectiveTarget} — minimum 3 to attack`
              : null);
  const targetKnown = rangeValid && baseTarget !== null && !staleRoll && !numbers?.blocked;
  // For damage rolls the modifier is flat adds on top of the dice.
  const baseDice = (totals && rollDice(totals)) ?? damage?.unconvertedDice ?? damage?.dice;
  const modifiedDice = baseDice ? { dice: baseDice.dice, adds: baseDice.adds + modifier } : null;
  // Re-resolve from the original adds, never feed converted dice back into B269.
  const effectiveDice =
    modifiedDice && damage?.unconvertedDice ? convertDamageAdds(modifiedDice) : modifiedDice;
  const damageSuffix = damage
    ? `${damage.damageType ? ` ${damage.damageType}` : ''}${damage.armorDivisor ? ` (${damage.armorDivisor})` : ''}`
    : '';

  function applyPreset(label: string, mod: number) {
    // Changing the effective target invalidates any displayed result --
    // it would otherwise show a margin/crit rolled against a target that
    // no longer matches what's on screen.
    setResult(null);
    if (activePreset === label) {
      setActivePreset(null);
      setModifier(0);
    } else {
      setActivePreset(label);
      setModifier(clampMod(mod));
    }
  }

  function step(delta: number) {
    setResult(null);
    setDamageResult(null);
    setActivePreset(null);
    setModifier((m) => clampMod(m + delta));
  }

  function resetModifier() {
    setResult(null);
    setDamageResult(null);
    setActivePreset(null);
    setModifier(0);
  }

  function selectDistance(value: string) {
    setDistanceDraft(value);
    setResult(null);
  }

  function selectLocation(location: HitLocation) {
    setHitLocation(location);
    setResult(null);
  }

  function doRoll() {
    if (defenseResolved) return;
    if (request.isCurrent?.() === false) {
      setContextChanged(true);
      return;
    }
    if (rollBlocked) return;
    // Pushed to device-only roll history directly in this click handler — never
    // in an effect — so a StrictMode double-invoke can't double-log a
    // roll, and "Roll again" is just another call to the same handler.
    onRolled?.(state, left.on);
    if (damage && effectiveDice) {
      const rolled = rollDamageDice(effectiveDice, minBasicDamageFor(damage.damageType));
      const formula = `${formatDamageDice(effectiveDice)}${damageSuffix}`;
      setDamageResult({ rolls: rolled.rolls, total: rolled.total, formula });
      pushRoll({
        id: newClientId(),
        at: new Date(),
        characterId: character.id,
        label: request.label,
        kind: 'damage',
        dice: rolled.rolls,
        total: rolled.total,
        damageType: damage.damageType,
      });
      return;
    }
    if (band) onDistanceRolled?.(distance);
    const { dice, total } = roll3d6();
    const outcome = evaluateRoll(effectiveTarget, total);
    const veryHighFailure = request.spellManaLevel === 'very_high' && !outcome.success;
    const crit = veryHighFailure ? 'failure' : outcome.crit;
    const manaDisaster = veryHighFailure && outcome.crit === 'failure';
    setResult({
      manaDisaster,
      dice,
      total,
      margin: outcome.margin,
      crit,
      success: outcome.success,
      target: effectiveTarget,
    });
    pushRoll({
      id: newClientId(),
      at: new Date(),
      characterId: character.id,
      label: request.label,
      kind: 'check',
      target: effectiveTarget,
      dice,
      total,
      margin: outcome.margin,
      crit,
      manaDisaster,
    });
    if (request.defense && outcome.success) request.onDefenseSucceeded?.();
  }

  const situations = (
    <RollChips
      chips={chips}
      onInvalid={markAmount}
      onChange={(change) => {
        // A result belongs to the numbers it was rolled with.
        setResult(null);
        setDamageResult(null);
        setState((from) => change(from));
      }}
    />
  );
  const heading = (
    <h2 className="min-w-0 wrap-anywhere font-display text-2xl font-semibold">{request.label}</h2>
  );

  // Portaled to <body>: rendered in place, the fixed overlay is trapped in
  // <main>'s stacking context and the sticky app header covers its top,
  // including the Close button.
  return createPortal(
    <div
      className="modal-back roll-sheet-back"
      // biome-ignore lint/a11y/useSemanticElements: fixed-position aria-roled div, same
      // pattern as the other modal dialogs — Escape is wired via the global keydown listener above.
      role="dialog"
      aria-modal="true"
      aria-label={`Roll ${request.label}`}
    >
      <button
        type="button"
        aria-label="Close"
        onClick={onClose}
        className="absolute inset-0 cursor-default bg-transparent"
      />
      <div
        className={`card relative flex max-h-[min(92dvh,900px)] w-full flex-col overflow-hidden rounded-t-2xl shadow-arcane-lg md:max-w-[calc(100dvw-3rem)] md:rounded-2xl ${attack?.ranged ? 'md:w-[52rem]' : 'md:w-[30rem]'}`}
        style={{
          background: 'var(--color-base-100)',
        }}
      >
        <div hidden={defenseResolved} className="min-h-0 overflow-y-auto p-5 pb-3">
          <div className="mb-3 flex items-center justify-between gap-2">
            {attack ? (
              heading
            ) : (
              <p className="label-eyebrow flex items-center gap-2">
                <AppIcon name="dice" size={18} />
                {damage ? 'Roll damage' : 'Roll'}
              </p>
            )}
            <button
              type="button"
              onClick={onClose}
              className="btn btn-ghost btn-sm"
              aria-label="Close"
            >
              ×
            </button>
          </div>

          {!attack && <div className="mb-3">{heading}</div>}

          {attack && situations}
          <div
            className={
              attack?.ranged
                ? 'md:grid md:grid-cols-[minmax(0,3fr)_minmax(0,4fr)] md:gap-5'
                : undefined
            }
          >
            <div className="min-w-0">
              {(!attack || attack.ranged) && (
                <div
                  className={`mb-3 items-baseline justify-center rounded-2xl border border-base-300/60 py-4 ${attack ? 'hidden md:flex' : 'flex'}`}
                >
                  {damage && effectiveDice ? (
                    <span
                      className="num font-bold leading-none"
                      style={{ fontSize: '2.5rem' }}
                      aria-label={`Damage formula ${formatDamageDice(effectiveDice)}${damageSuffix}`}
                    >
                      {formatDamageDice(effectiveDice)}
                      {damageSuffix && (
                        <span className="text-base-content/60 text-2xl">{damageSuffix}</span>
                      )}
                    </span>
                  ) : (
                    <span
                      className="num font-bold leading-none"
                      style={{ fontSize: '4rem' }}
                      aria-label={
                        targetKnown ? `Effective target ${effectiveTarget}` : 'Target unavailable'
                      }
                    >
                      {targetKnown ? effectiveTarget : '—'}
                    </span>
                  )}
                </div>
              )}

              {attack?.ranged && (
                <section className="mb-4 space-y-2" aria-label="Range">
                  <div className="flex flex-wrap items-baseline justify-between gap-x-2 gap-y-1">
                    <span className="label-eyebrow">Range</span>
                    <div className="flex flex-wrap gap-x-3 text-xs text-muted">
                      {minRange > 0 && <span>Min {minRange} yd</span>}
                      {range?.halfDamageYards != null && <span>½D {range.halfDamageYards} yd</span>}
                      {range?.maxYards != null && <span>Max {maxRange} yd</span>}
                    </div>
                  </div>
                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      className="btn btn-square btn-soft size-11"
                      aria-label="Previous range band"
                      disabled={!distanceDraft || previous <= 0 || previous < minRange}
                      onClick={() => selectDistance(String(previous))}
                    >
                      <AppIcon name="chevronRight" className="rotate-180" />
                    </button>
                    <label className="input h-11 min-w-0 flex-1 gap-1 px-2">
                      <input
                        className="num min-w-0 flex-1 text-right text-lg"
                        type="number"
                        inputMode="decimal"
                        aria-label="Distance"
                        aria-invalid={!rangeValid}
                        min={minRange}
                        max={range?.maxYards ?? undefined}
                        step="any"
                        value={distanceDraft}
                        onChange={(event) => selectDistance(event.target.value)}
                      />
                      <span className="text-sm text-muted">yd</span>
                    </label>
                    <button
                      type="button"
                      className="btn btn-square btn-soft size-11"
                      aria-label="Next range band"
                      disabled={
                        !distanceDraft ||
                        (band != null && band.upper >= maxRange) ||
                        next <= distance ||
                        next > maxRange ||
                        !Number.isFinite(next)
                      }
                      onClick={() => selectDistance(String(next))}
                    >
                      <AppIcon name="chevronRight" />
                    </button>
                    {band ? (
                      <InfoTooltip
                        portal
                        scrollable
                        ariaLabel={`Range penalty ${formatSigned(rangeMod)}`}
                        triggerClassName="num min-h-11 min-w-12 cursor-help text-lg font-bold underline decoration-dotted underline-offset-4"
                        content={`Speed/Range Table (B550): ${distance} yd uses the ${band.upper} yd row (${formatSigned(rangeMod)}).`}
                      >
                        {formatSigned(rangeMod)}
                      </InfoTooltip>
                    ) : (
                      <span className="min-w-12 text-center">—</span>
                    )}
                  </div>
                  {band ? (
                    <p className="text-xs text-muted">
                      {band.lower ? `Over ${band.lower} through ${band.upper} yd` : 'Up to 2 yd'}
                    </p>
                  ) : distanceDraft ? (
                    <p role="alert" className="text-xs text-error">
                      {distance > maxRange
                        ? `Beyond maximum range of ${maxRange} yd.`
                        : minRange > 0
                          ? `Minimum range is ${minRange} yd.`
                          : 'Distance must be greater than zero.'}
                    </p>
                  ) : (
                    <p className="text-xs text-muted">Enter distance in yards.</p>
                  )}
                  {range?.maxYards == null && (
                    <p className="text-xs text-warning">
                      Range limits unknown. Check Range and ST in Inventory.
                    </p>
                  )}
                  {band && range?.halfDamageYards != null && distance >= range.halfDamageYards && (
                    <p className="text-xs text-warning">Half damage at this distance (B378).</p>
                  )}
                </section>
              )}

              {attack?.ranged && !attack.preventsAim && (
                <section className="mb-4 space-y-2" aria-label="Aim">
                  <p className="label-eyebrow">Aim</p>
                  <div className="flex flex-wrap gap-2">
                    {[0, 1, 2, 3].map((seconds) => (
                      <button
                        key={seconds}
                        type="button"
                        className={`btn btn-sm ${aimSeconds === seconds ? 'btn-primary' : 'btn-outline'}`}
                        aria-pressed={aimSeconds === seconds}
                        onClick={() => {
                          setAimSeconds(seconds);
                          setResult(null);
                        }}
                      >
                        {seconds === 0 ? 'None' : seconds === 3 ? '3+ sec' : `${seconds} sec`}
                      </button>
                    ))}
                  </div>
                  <p className="text-xs text-base-content/60">
                    Acc {attack.accuracy} · Aim {formatSigned(aimMod)}. Count only uninterrupted Aim
                    with this weapon against this target.
                  </p>
                </section>
              )}

              {!attack && situations}
              {request.action && (
                <SkillActionDetails
                  action={request.action}
                  context={context}
                  time={
                    totals?.time
                      ? `${chips
                          .filter(({ time }) => time)
                          .map(({ label }) => label)
                          .join(', ')} ${signed(totals.time)}`
                      : undefined
                  }
                />
              )}

              <div className="mb-3 flex flex-wrap items-center justify-center gap-3">
                {attack && <span className="text-sm">Other</span>}
                <button
                  type="button"
                  className="btn btn-circle btn-sm"
                  onClick={() => step(-1)}
                  aria-label={damage ? 'Decrease damage adds' : 'Decrease modifier'}
                >
                  −
                </button>
                <span className="num w-20 text-center text-sm text-base-content/70">
                  {damage ? `adds ${formatSigned(modifier)}` : formatSigned(modifier)}
                </span>
                <button
                  type="button"
                  className="btn btn-circle btn-sm"
                  onClick={() => step(1)}
                  aria-label={damage ? 'Increase damage adds' : 'Increase modifier'}
                >
                  +
                </button>
                {modifier !== 0 && (
                  <button type="button" className="btn btn-ghost btn-xs" onClick={resetModifier}>
                    Reset
                  </button>
                )}
              </div>
            </div>

            {attack && (
              <section className="min-w-0 space-y-2" aria-label="Hit location">
                <p className="label-eyebrow">Hit location</p>
                <HitLocationMap
                  selected={hitLocation}
                  onSelect={(loc) => selectLocation(loc as HitLocation)}
                  valueFor={(loc) => formatSigned(HIT_LOCATION_AIM_PENALTY[loc as HitLocation])}
                  ariaFor={(loc) =>
                    `${locationLabel(loc)} ${formatSigned(HIT_LOCATION_AIM_PENALTY[loc as HitLocation])}`
                  }
                  title="Choose hit location"
                  disabled={(loc) => !attack.canTargetVitals && (loc === 'vitals' || loc === 'eye')}
                />
              </section>
            )}
          </div>

          {!damage && !attack && request.presets && request.presets.length > 0 && (
            <div className="mb-3 flex flex-wrap justify-center gap-1.5">
              {request.presets.map((p) => (
                <button
                  key={p.label}
                  type="button"
                  className={`chip ${activePreset === p.label ? 'on' : ''}`}
                  onClick={() => applyPreset(p.label, p.mod)}
                >
                  {p.label}
                </button>
              ))}
            </div>
          )}
        </div>
        <div
          hidden={defenseResolved}
          className="shrink-0 border-t border-base-300/60 p-4"
          style={{ paddingBottom: 'calc(1rem + env(safe-area-inset-bottom))' }}
        >
          {attack && (
            <p className="mb-2 text-center text-xs text-base-content/70">
              Base {footer?.base ?? baseTarget ?? '—'}
              {footer?.parts.map(({ label, value }) => ` · ${label} ${signed(value)}`)}
              {attack.ranged &&
                ` · ${band ? `${distance} yd ${formatSigned(rangeMod)}` : 'Check distance'}`}
              {attack.ranged && !attack.preventsAim && ` · Aim ${formatSigned(aimMod)}`}
              {attack.skillCap !== undefined && ` · Maximum ${attack.skillCap}`}
              {' · '}
              {locationLabel(hitLocation)} {formatSigned(locationMod)} · Other{' '}
              {formatSigned(modifier)}
            </p>
          )}
          {staleRoll && <output className="sr-only">{staleRoll}</output>}
          <button
            ref={rollButton}
            type="button"
            className="btn btn-primary w-full disabled:text-base-content disabled:opacity-100"
            onClick={doRoll}
            disabled={!!rollBlocked}
          >
            {rollBlocked ??
              (damage
                ? damageResult
                  ? 'Roll again'
                  : `Roll ${effectiveDice ? formatDamageDice(effectiveDice) : 'damage'}`
                : `Roll vs ${effectiveTarget}`)}
          </button>
        </div>

        <div
          className={`min-h-0 overflow-y-auto px-5 pb-4 empty:hidden ${attack ? 'max-h-[40dvh] shrink-0' : ''}`}
        >
          {defenseResolved && <div className="pt-4">{heading}</div>}
          {damageResult && (
            <div className="mt-3 space-y-1.5 rounded-2xl border border-base-300/60 p-4 text-center">
              <div className="flex flex-wrap items-center justify-center gap-1.5">
                {damageResult.rolls.map((die, i) => (
                  <span
                    // biome-ignore lint/suspicious/noArrayIndexKey: dice faces have no identity beyond position.
                    key={i}
                    className="num flex h-9 w-9 items-center justify-center rounded-lg border border-base-300 bg-base-200 font-semibold"
                  >
                    {die}
                  </span>
                ))}
              </div>
              <p className="num text-3xl font-bold">{damageResult.total}</p>
              <p className="text-xs text-base-content/60">{damageResult.formula}</p>
            </div>
          )}

          {result && (
            <div className="mt-3 space-y-1.5 rounded-2xl border border-base-300/60 p-4 text-center">
              <div className="flex items-center justify-center gap-1.5">
                <span className="num flex h-9 w-9 items-center justify-center rounded-lg border border-base-300 bg-base-200 font-semibold">
                  {result.dice[0]}
                </span>
                <span className="num flex h-9 w-9 items-center justify-center rounded-lg border border-base-300 bg-base-200 font-semibold">
                  {result.dice[1]}
                </span>
                <span className="num flex h-9 w-9 items-center justify-center rounded-lg border border-base-300 bg-base-200 font-semibold">
                  {result.dice[2]}
                </span>
              </div>
              <p className="num text-3xl font-bold">{result.total}</p>
              <p className="text-xs text-base-content/60">vs {result.target}</p>
              <p
                className={`text-sm font-medium ${result.success ? 'text-success' : 'text-error'}`}
              >
                {result.success ? 'Success' : 'Failure'} · margin {formatSigned(result.margin)}
              </p>
              {result.crit && (
                <span
                  className={`badge ${result.crit === 'success' ? 'badge-success' : 'badge-error'}`}
                >
                  {result.crit === 'success' ? 'Critical success' : 'Critical failure'}
                </span>
              )}
              {request.action &&
                evaluateActionOutcomes(request.action, result, context).map((outcome, i) => (
                  <p key={`${outcome.on}:${i}`}>
                    {outcome.text}
                    {outcome.resolvedAmount === null ? '' : ` (${outcome.resolvedAmount})`}
                  </p>
                ))}
              {request.spellManaLevel === 'very_high' && !result.success && (
                <p className="text-sm text-error">
                  {result.manaDisaster
                    ? 'Very high mana: this rolled critical failure causes a spectacular disaster. Ask the GM to resolve it.'
                    : 'Very high mana turns this failure into a critical failure. Resolve the spell critical-failure consequences.'}
                </p>
              )}
              {!result.success && request.onIncomingDamage && !rollBlocked && (
                <button
                  type="button"
                  className="btn w-full"
                  onClick={() => {
                    if (request.isCurrent?.() === false) {
                      setContextChanged(true);
                      return;
                    }
                    onClose();
                    request.onIncomingDamage?.();
                  }}
                >
                  Incoming damage…
                </button>
              )}
            </div>
          )}
          {defenseResolved && (
            <button
              ref={closeResultButton}
              type="button"
              className="btn btn-primary mt-3 w-full"
              onClick={onClose}
            >
              Close
            </button>
          )}
        </div>
      </div>
    </div>,
    document.body,
  );
}
