import { memo } from 'react';
import { resolveDodge } from '../../../../../shared/domain/defenseCalc.ts';
import { effectiveMove, lighterEncumbrance } from '../../../../../shared/domain/encumbrance.ts';
import type { PlannedSwitch } from '../../../../../shared/domain/loadouts.ts';
import { formatEquipmentNumber } from '../../../../../shared/format/number.ts';
import type { EncumbranceOut } from '../../../../../shared/schemas/character.ts';
import { mechanicsUnavailableReason } from '../../mechanicsUnavailableReason.ts';
import type { EffectAwareCharacterDetail as CharacterDetail } from '../../useCharacterDetail.ts';
import { projectLoadout } from './loadoutPresentation.ts';

export function LoadoutThreshold({ encumbrance }: { encumbrance: EncumbranceOut }) {
  const { level, basicLift, playerWeightLbs } = encumbrance;
  const lighter = lighterEncumbrance(level, basicLift);
  if (basicLift <= 0) return null;
  return (
    <span className="text-xs text-base-content/70 tabular-nums">
      {lighter
        ? `Remove ${formatEquipmentNumber(playerWeightLbs - lighter.maxWeightLbs)} lb to reach ${lighter.label}.`
        : `${formatEquipmentNumber(basicLift - playerWeightLbs)} lb remaining before Light.`}
    </span>
  );
}

function scores(
  character: Pick<CharacterDetail, 'combat' | 'derived' | 'inventory' | 'encumbrance'>,
) {
  const { state, dodge, db } = resolveDodge(character, 'torso', 'front');
  const move = state.movement(effectiveMove(character.derived.basicMove, character.encumbrance));
  return { move, dodge, db, unavailable: state.reason('dodge') };
}

export const LoadoutPreview = memo(function LoadoutPreview({
  character,
  plan,
  compact = false,
}: {
  character: CharacterDetail;
  plan: PlannedSwitch;
  compact?: boolean;
}) {
  const projected = projectLoadout(character, plan);
  if (!projected) {
    const reason = mechanicsUnavailableReason(character);
    return (
      <span className="block text-xs font-normal text-base-content/75 [overflow-wrap:anywhere]">
        Loadout preview unavailable. {reason || 'Campaign mana is unknown.'}
      </span>
    );
  }

  const after = scores(projected);
  const { playerWeightLbs, label } = projected.encumbrance;
  const weight = `${formatEquipmentNumber(playerWeightLbs)} lb`;
  const threshold = <LoadoutThreshold encumbrance={projected.encumbrance} />;
  const delta = playerWeightLbs - character.encumbrance.playerWeightLbs;
  const difference = delta !== 0 && (
    <span className="text-base-content/70">
      ({delta > 0 ? '+' : '−'}
      {formatEquipmentNumber(Math.abs(delta))} lb)
    </span>
  );

  if (compact) {
    return (
      <span className="block text-xs font-normal text-base-content/80 tabular-nums [overflow-wrap:anywhere]">
        <span className="flex flex-wrap items-baseline gap-x-2">
          <span className="font-medium text-base-content">{weight}</span>
          {difference}
          <span>{label}</span>
          <span className="whitespace-nowrap">Move {after.move}</span>
          <span className="whitespace-nowrap">
            Dodge {after.dodge ?? '—'}
            {after.dodge !== null && after.db !== 0 && ' (front)'}
          </span>
        </span>
        {threshold}
        {after.unavailable && <span className="block">{after.unavailable}</span>}
      </span>
    );
  }

  const before = projected === character ? after : scores(character);
  return (
    <output
      aria-label="Loadout preview: current to projected"
      className="block text-sm tabular-nums [overflow-wrap:anywhere]"
    >
      <span className="flex flex-wrap gap-x-4 gap-y-1">
        <span>
          Carried weight{' '}
          <span className="font-semibold">
            {formatEquipmentNumber(character.encumbrance.playerWeightLbs)} lb → {weight}
          </span>{' '}
          {difference}
        </span>
        <span>
          Encumbrance{' '}
          <span className="font-semibold">
            {character.encumbrance.label} → {label}
          </span>
        </span>
        <span>
          Move{' '}
          <span className="font-semibold">
            {before.move} → {after.move}
          </span>
        </span>
        <span>
          Dodge{' '}
          <span className="font-semibold">
            {before.dodge ?? '—'} → {after.dodge ?? '—'}
          </span>
          {(before.db !== 0 || after.db !== 0) && after.dodge !== null && ' (front)'}
        </span>
      </span>
      {threshold}
      {after.unavailable && <span className="block text-xs">{after.unavailable}</span>}
    </output>
  );
});
