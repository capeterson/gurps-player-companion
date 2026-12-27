import { characterCombatAdjustments } from '../../../shared/domain/combatAdjustments.ts';
import { effectiveDodge } from '../../../shared/domain/defenseCalc.ts';
import { effectiveMove } from '../../../shared/domain/encumbrance.ts';
import { CharacterCard } from '../characters/CharacterCard.tsx';
import { MechanicsUnavailable } from '../characters/MechanicsUnavailable.tsx';
import type { EffectAwareCharacterDetail as CharacterDetail } from '../characters/useCharacterDetail.ts';
import { resolveSkillLookup } from './skillLookup.ts';

interface Props {
  character: CharacterDetail;
  /** Name of the skill or stat currently selected via the GM skill lookup, if any. */
  lookup?: string | null;
}

export function GmCharacterCard({ character, lookup }: Props) {
  if (character.libraryEffectsKnown === false)
    return (
      <CharacterCard character={character} hideAttributes showCampaign={false} openInNewTab>
        <MechanicsUnavailable character={character} />
      </CharacterCard>
    );
  const { derived, combat, encumbrance } = character;
  const state = combat?.maneuverWithheld ? null : characterCombatAdjustments(character);
  const title = state?.declaration.label;
  const variant = combat?.maneuverSelection;
  const currentHp = combat?.currentHp ?? derived.hp;
  const currentFp = combat?.currentFp ?? derived.fp;
  const hpPercent = Math.max(0, Math.min(100, (currentHp / Math.max(1, derived.hp)) * 100));
  const fpPercent = Math.max(0, Math.min(100, (currentFp / Math.max(1, derived.fp)) * 100));
  const lookupResult = lookup ? resolveSkillLookup(character, lookup) : null;

  return (
    <CharacterCard
      character={{
        ...character,
        st: derived.effectiveSt,
        dx: derived.effectiveDx,
        iq: derived.effectiveIq,
        ht: derived.effectiveHt,
      }}
      showCampaign={false}
      openInNewTab
    >
      {character.techLevel != null && <p className="text-xs text-muted">TL{character.techLevel}</p>}

      {lookup && (
        <div className="flex items-center justify-between rounded-md bg-primary/10 px-2 py-1.5 text-xs">
          <span className="truncate font-medium">{lookupResult?.label ?? lookup}</span>
          {lookupResult ? (
            <strong className="num text-sm">{lookupResult.level ?? '—'}</strong>
          ) : (
            <span className="text-muted">not known</span>
          )}
        </div>
      )}

      <div className="grid grid-cols-2 gap-3 text-xs">
        <Pool
          label="HP"
          current={currentHp}
          maximum={derived.hp}
          percent={hpPercent}
          danger={currentHp <= derived.hp / 3}
        />
        <Pool
          label="FP"
          current={currentFp}
          maximum={derived.fp}
          percent={fpPercent}
          danger={currentFp <= derived.fp / 3}
        />
      </div>

      <dl className="grid grid-cols-4 gap-2 text-center text-xs">
        <Stat
          label="Move"
          value={state?.movement(effectiveMove(derived.basicMove, encumbrance)) ?? '—'}
        />
        <Stat
          label="Dodge"
          value={
            state?.defense('dodge', effectiveDodge(derived.dodge, encumbrance.dodgePenalty)) ?? '—'
          }
        />
        <Stat label="Will" value={derived.will} />
        <Stat label="Per" value={derived.per} />
      </dl>

      <div className="flex flex-wrap gap-1">
        {combat?.posture && combat.posture !== 'standing' && (
          <span className="chip text-xs">{combat.posture}</span>
        )}
        {title && (
          <span className="chip text-xs on">
            {title}
            {variant &&
            (variant.kind === 'catalog' || variant.kind === 'campaign') &&
            variant.variantLabel
              ? ` — ${variant.variantLabel}`
              : ''}
          </span>
        )}
        {combat?.conditions.map((condition) => (
          <span key={condition} className="chip text-xs">
            {condition.replaceAll('_', ' ')}
          </span>
        ))}
        {!combat && <span className="text-xs text-muted">Combat state not loaded</span>}
        {combat && !combat.maneuver && !combat.conditions.length && (
          <span className="text-xs text-muted">No active conditions</span>
        )}
      </div>
    </CharacterCard>
  );
}

function Pool({
  label,
  current,
  maximum,
  percent,
  danger,
}: { label: string; current: number; maximum: number; percent: number; danger: boolean }) {
  return (
    <div>
      <div className="mb-1 flex justify-between">
        <span>{label}</span>
        <strong className={danger ? 'text-error' : ''}>
          {current} / {maximum}
        </strong>
      </div>
      <progress
        className={`progress w-full ${danger ? 'progress-error' : 'progress-primary'}`}
        value={percent}
        max="100"
      />
    </div>
  );
}

function Stat({ label, value }: { label: string; value: number | '—' }) {
  return (
    <div>
      <dt className="text-muted">{label}</dt>
      <dd className="num font-semibold">{value}</dd>
    </div>
  );
}
