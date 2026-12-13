/**
 * IncomingDamageDialog — resolve a hit landing on THIS character: basic
 * damage − DR(location)/divisor → penetrating × wounding multiplier =
 * injury (B378-379), then apply the injury to HP through the shared
 * pool bumpers. The selected target, facing, type, and divisor are read-only
 * context from Incoming attack so the injury calculation cannot diverge from
 * the defense calculation. DR belongs to the defender, and this is a
 * single-character companion, so "incoming damage" lives on the
 * defender's own sheet rather than an attack-side damage-vs-DR flow.
 *
 * Limb/extremity HP loss is capped at the minimum crippling injury
 * (B421). Conditions remain manual; hints retain the full pre-cap injury.
 */

import { type FormEvent, useMemo, useState } from 'react';
import {
  type ArmorFacing,
  armorLayerStacks,
  armorLayering,
  describeArmorLayerStacks,
  effectiveDrByLocation,
} from '../../../../../shared/domain/armorDr.ts';
import {
  applyDamage,
  parseArmorDivisor,
  woundingMultiplier,
} from '../../../../../shared/domain/injuryCalc.ts';
import { InfoTooltip } from '../../../../components/ui/InfoTooltip.tsx';
import { useDialogState } from '../../../../hooks/useDialogState.ts';
import { mechanicsUnavailableReason } from '../../mechanicsUnavailableReason.ts';
import type { EffectAwareCharacterDetail as CharacterDetail } from '../../useCharacterDetail.ts';
import { ARMOR_DIVISORS, DAMAGE_TYPES, locationLabel } from './armorViewOptions.ts';

export interface IncomingDamageDialogProps {
  open: boolean;
  character: CharacterDetail;
  canWrite: boolean;
  hpMax: number;
  bumpHp: (delta: number) => void;
  onClose: () => void;
  onApplied?: () => void;
  location: string;
  facing: ArmorFacing;
  type: string;
  divisor: string;
  defenseUsed?: string | null;
}

export function IncomingDamageDialog({
  open,
  character,
  canWrite,
  hpMax,
  bumpHp,
  onClose,
  onApplied,
  location,
  facing,
  type,
  divisor,
  defenseUsed,
}: IncomingDamageDialogProps) {
  const ref = useDialogState(open);
  const [basicRaw, setBasicRaw] = useState('');
  const enforceLayering = character.houseRules?.armorLayeringLimits ?? true;
  const invalidLayers = armorLayering(character.inventory, facing, {
    limits: enforceLayering,
  }).invalidLocations.includes(location);
  const effectsKnown =
    character.libraryEffectsKnown !== false &&
    character.houseRulesKnown !== false &&
    !invalidLayers;
  const protectNaturalDr = character.houseRules?.protectNaturalDr ?? true;

  const drMap = useMemo(
    () => effectiveDrByLocation(character.inventory, character.effects, facing, enforceLayering),
    [character.inventory, character.effects, facing, enforceLayering],
  );

  const validBasic = /^\d+$/.test(basicRaw.trim()) && Number.isSafeInteger(Number(basicRaw));
  const basic = validBasic ? Number(basicRaw) : 0;
  const validDivisor = !divisor.trim() || parseArmorDivisor(divisor) != null;
  const fatigueType = type.trim().toLowerCase() === 'fat';
  const valid = validBasic && validDivisor && !fatigueType;
  const result = applyDamage(
    basic,
    type,
    location,
    drMap,
    divisor.trim() || null,
    hpMax,
    protectNaturalDr,
  );
  const cripplingHint = result.destroyed
    ? `Pre-cap injury is at least twice the crippling threshold: the body part is destroyed${type.trim().toLowerCase() === 'cut' ? ' (severed by cutting damage)' : ''}. Apply the condition manually (B421).`
    : result.crippled
      ? 'This injury cripples the body part. Apply the condition manually (B421).'
      : null;

  function handleApply(e: FormEvent) {
    e.preventDefault();
    if (!canWrite || !effectsKnown || !valid || result.injury <= 0) return;
    bumpHp(-result.injury);
    onApplied?.();
    onClose();
  }

  const divisorText =
    protectNaturalDr && (parseArmorDivisor(divisor) ?? 1) > 1
      ? ' (armor penetration; natural DR unchanged)'
      : result.drAtLocation === 0 && result.effectiveDr === 1
        ? ' (unprotected target: DR 1, B379)'
        : parseArmorDivisor(divisor) === Number.POSITIVE_INFINITY
          ? ' (bypassed)'
          : result.effectiveDr !== result.drAtLocation
            ? `/${divisor.trim()}`
            : '';
  const typeLabel = DAMAGE_TYPES.find(([value]) => value === type)?.[1] ?? type;
  const baseMultiplier = woundingMultiplier(type, 'torso');
  const breakdown = !effectsKnown
    ? invalidLayers
      ? `Resolve overlapping armor layers in Inventory before applying damage (B286). ${describeArmorLayerStacks(armorLayerStacks(character.inventory, facing, enforceLayering).filter((stack) => stack.invalid && stack.locations.includes(location)))}`
      : `${mechanicsUnavailableReason(character)} Reconnect and load the missing rules before applying damage.`
    : basic > 0
      ? `${basic} ${type} − DR ${result.drAtLocation}${divisorText}${
          divisorText ? `=${result.effectiveDr}` : ''
        } → ${result.penetrating} × ${result.multiplier} = ${result.preCapInjury} injury${
          result.preCapInjury !== result.injury ? `; capped at ${result.injury} HP loss` : ''
        }`
      : 'Enter incoming basic damage.';

  return (
    <dialog
      ref={ref}
      className="modal"
      aria-label="Incoming damage"
      onClose={onClose}
      onCancel={onClose}
    >
      <div className="modal-box bg-base-100 border border-base-300/60 rounded-2xl max-w-md">
        <h3 className="font-display text-xl font-semibold">Incoming damage</h3>
        <form onSubmit={handleApply} className="mt-3 space-y-3 text-sm">
          <p
            className="rounded-lg border border-base-300/60 bg-base-200/40 px-3 py-2 text-xs text-base-content/80"
            aria-label="Incoming attack context"
          >
            <strong>{locationLabel(location)}</strong> · {facing} · {typeLabel} ·{' '}
            {ARMOR_DIVISORS.find(([value]) => value === divisor)?.[1] ?? `Divisor ${divisor}`}
            {defenseUsed && <span className="block mt-1">Selected defense: {defenseUsed}.</span>}
          </p>
          <label className="flex flex-col gap-1">
            <span className="label-eyebrow">Basic damage</span>
            <input
              value={basicRaw}
              inputMode="numeric"
              onChange={(e) => setBasicRaw(e.target.value)}
              className="num input input-sm input-bordered text-right"
              placeholder="0"
              // biome-ignore lint/a11y/noAutofocus: first field of a small purpose-built dialog.
              autoFocus
            />
          </label>
          {basicRaw.trim() && !validBasic && (
            <p role="alert" className="text-xs text-error">
              Basic damage must be a non-negative whole number.
            </p>
          )}
          {fatigueType && (
            <p role="alert" className="text-xs text-warning">
              Fatigue damage affects FP. Use the Fatigue pool controls instead of applying HP
              injury.
            </p>
          )}

          <div className="num break-words rounded-lg border border-base-300/60 bg-base-200/40 px-3 py-2 text-xs text-base-content/80">
            {effectsKnown && valid && basic > 0 ? (
              <InfoTooltip
                scrollable
                containerClassName="w-full"
                triggerClassName="cursor-help text-left underline decoration-dotted underline-offset-4"
                contentClassName="w-full font-sans"
                content={
                  <>
                    {typeLabel} multiplies damage that gets through DR by {baseMultiplier} (B379).
                    {baseMultiplier !== result.multiplier &&
                      ` ${locationLabel(location)} replaces ×${baseMultiplier} with ×${result.multiplier} (B398–400).`}
                    {result.penetrating * result.multiplier !== result.preCapInjury &&
                      ' Round down, with a minimum of 1 injury if damage penetrates.'}
                  </>
                }
              >
                {breakdown}
              </InfoTooltip>
            ) : (
              breakdown
            )}
          </div>
          {effectsKnown && cripplingHint && (
            <p className="text-[11px] text-warning">{cripplingHint}</p>
          )}

          <div className="flex justify-end gap-2 pt-1">
            <button type="button" className="btn btn-ghost btn-sm" onClick={onClose}>
              Cancel
            </button>
            <button
              type="submit"
              className="btn btn-sm btn-error"
              disabled={!canWrite || !effectsKnown || !valid || result.injury <= 0}
            >
              {effectsKnown ? `Apply −${result.injury} HP` : 'Damage unavailable'}
            </button>
          </div>
        </form>
      </div>
    </dialog>
  );
}
