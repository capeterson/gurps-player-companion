/**
 * CombatTab — the live-gameplay surface, rendered as a dock destination on
 * the character sheet. Attacks, defenses, armor, and the optional solo
 * tracker stay inline on `/characters/:id` so the player taps
 * between live combat and the editable sheet without a route hop.
 *
 * Full-width status, attacks, incoming attack, and tracker sections avoid
 * independent columns growing lopsided. Each section folds independently
 * on this device; incoming attack contains defenses, armor, and damage.
 *
 * Current HP/FP, posture, conditions, and maneuver live in the sheet-level
 * Current Status bar supplied by CombatStatusProvider. The provider owns the
 * one pool-bumper instance so every section shares the same queued intent.
 */

import { maneuverIdentity } from '../../../../../shared/domain/maneuvers.ts';
import type { CharacterDetail } from '../../../../../shared/schemas/character.ts';
import { LoadoutsMenu } from '../inventory/LoadoutsMenu.tsx';
import { useCharacterLoadouts } from '../inventory/useCharacterLoadouts.ts';
import { ActiveEffectsPanel } from './ActiveEffectsPanel.tsx';
import { AttacksCard } from './AttacksCard.tsx';
import { useCombatStatus } from './CombatStatusProvider.tsx';
import { DrSummaryCard } from './DrSummaryCard.tsx';
import { DualWeaponProvider } from './DualWeaponContext.tsx';
import { SoloTrackerCard } from './SoloTrackerCard.tsx';

export interface CombatTabProps {
  character: CharacterDetail;
  canWrite: boolean;
  anchorActiveEffectId?: string | null;
  experimentalTurnTracker?: boolean;
  experimentalActiveEffects?: boolean;
}

function CombatLoadouts({ character, canWrite }: Pick<CombatTabProps, 'character' | 'canWrite'>) {
  const data = useCharacterLoadouts(character.id);
  if (!data.loadouts.length && !(canWrite && data.lastSwitch)) return null;
  return <LoadoutsMenu character={character} canWrite={canWrite} data={data} />;
}

export function CombatTab({
  character,
  canWrite,
  anchorActiveEffectId = null,
  experimentalTurnTracker = false,
  experimentalActiveEffects = false,
}: CombatTabProps) {
  const { bumpers, openRoll } = useCombatStatus();

  return (
    <DualWeaponProvider
      characterId={character.id}
      maneuver={maneuverIdentity(character.combat?.maneuver, character.combat?.maneuverSelection)}
    >
      <div className="space-y-4 pb-4">
        <AttacksCard
          character={character}
          openRoll={openRoll}
          loadoutMenu={<CombatLoadouts character={character} canWrite={canWrite} />}
        />
        <DrSummaryCard
          key={character.id}
          character={character}
          canWrite={canWrite}
          hpMax={bumpers.hpMax}
          bumpHp={(delta) => bumpers.bumpHp(delta, { separateGesture: true })}
          openRoll={openRoll}
        />
        {experimentalActiveEffects && (
          <ActiveEffectsPanel
            character={character}
            canWrite={canWrite}
            anchorActiveEffectId={anchorActiveEffectId}
          />
        )}
        {experimentalTurnTracker && (
          <SoloTrackerCard characterId={character.id} canWrite={canWrite} />
        )}
      </div>
    </DualWeaponProvider>
  );
}
