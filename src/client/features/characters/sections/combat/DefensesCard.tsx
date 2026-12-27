import type { ReactNode } from 'react';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { ArmorFacing } from '../../../../../shared/domain/armorDr.ts';
import { maneuverIdentity } from '../../../../../shared/domain/maneuvers.ts';
import {
  type SituationSheet,
  signed,
  standingOf,
} from '../../../../../shared/domain/rollSituations.ts';
import { formatSigned } from '../../../../../shared/format/number.ts';
import { InfoTooltip } from '../../../../components/ui/InfoTooltip.tsx';
import { InventoryAnchorLink } from '../../InventoryAnchorLink.tsx';
import type { RollRequest } from '../rollTypes.ts';
import { SituationTag, isOn } from '../situations/SituationTag.tsx';
import { skillNamed } from './attackLine.ts';
import {
  type DefenseConfirmations,
  type DefenseContext,
  type DefenseRow,
  defenseRows,
  defenseTarget,
} from './defenseRows.ts';
import { ModifierBreakdownContent, WeaponEffectDiagnostics } from './weaponEffectView.tsx';

export interface DefensesCardProps {
  character: SituationSheet;
  /** Situations can be left on only by someone who can change the sheet. */
  canWrite?: boolean;
  openRoll: (req: RollRequest) => void;
  onDefenseUsed?: (defense: { id: string; label: string; target: number }) => void;
  selectedDefenseId?: string | null;
  selectedDefenseTarget?: number | null;
  onDefenseInvalidated?: () => void;
  /** Other incoming attack inputs that scope table confirmations. */
  incomingAttackContext?: string;
  /** Shared with armor and incoming damage so DB uses the same selected hit context. */
  hitLocation?: string;
  facing?: ArmorFacing | undefined;
}

const BASE_LABELS = { parry: 'Weapon Parry', block: 'Shield Block' } as const;

export function DefensesCard(props: DefensesCardProps) {
  const { character } = props;
  const declaration = maneuverIdentity(
    character.combat?.maneuver,
    character.combat?.maneuverSelection,
  );
  const scope = JSON.stringify([
    character.id,
    declaration,
    character.combat?.maneuverWithheld,
    character.houseRules?.combatOptions?.restricted_firearm_dodge,
    props.canWrite,
    props.hitLocation,
    props.facing,
    props.incomingAttackContext,
  ]);
  return <DefenseList key={scope} {...props} declaration={declaration} />;
}

function DefenseFact({
  label,
  value,
  onChange,
}: {
  label: string;
  value: boolean | undefined;
  onChange: (value: boolean | undefined) => void;
}) {
  return (
    <label className="grid min-w-0 gap-1">
      <span>{label}</span>
      <select
        className="select select-sm select-bordered w-full"
        value={value === undefined ? '' : value ? 'yes' : 'no'}
        onChange={(event) => {
          const selected = event.currentTarget.value;
          onChange(selected === '' ? undefined : selected === 'yes');
        }}
      >
        <option value="">Unknown</option>
        <option value="yes">Yes</option>
        <option value="no">No</option>
      </select>
    </label>
  );
}

function DefenseList({
  character,
  canWrite = false,
  openRoll,
  onDefenseUsed,
  selectedDefenseId,
  selectedDefenseTarget,
  onDefenseInvalidated,
  hitLocation = 'torso',
  facing,
  declaration,
}: DefensesCardProps & { declaration: string | null }) {
  const effects = character.effects ?? [];
  const [confirmations, setConfirmations] = useState<DefenseConfirmations>({});
  const currentConfirmations = useRef<DefenseConfirmations | null>(null);
  useLayoutEffect(() => {
    currentConfirmations.current = confirmations;
    return () => {
      currentConfirmations.current = null;
    };
  }, [confirmations]);

  function updateConfirmations(next: DefenseConfirmations) {
    currentConfirmations.current = next;
    setConfirmations(next);
    onDefenseInvalidated?.();
  }

  const context: DefenseContext = { hitLocation, facing, confirmations };
  const {
    state,
    shield,
    shieldDb,
    armorDbSource,
    magicalDb,
    db,
    rows,
    blockResolution,
    confirmFirearm,
    dodgeAttackFact,
    attackQuestions,
  } = defenseRows(character, context);
  const dbCaption = (
    <>
      {shield && shieldDb > 0 && (
        <>
          {' '}
          + {shieldDb} DB (
          {shield.id ? (
            <InventoryAnchorLink itemId={shield.id}>{shield.name}</InventoryAnchorLink>
          ) : (
            shield.name
          )}
          )
        </>
      )}
      {magicalDb !== 0 && <> {formatSigned(magicalDb)} enchanted DB (M67)</>}
      {armorDbSource && (
        <>
          {' '}
          + {armorDbSource.db} armor DB (
          <InventoryAnchorLink itemId={armorDbSource.itemId}>
            {armorDbSource.itemName}
          </InventoryAnchorLink>
          )
        </>
      )}
    </>
  );

  const detailOf = ({
    kind,
    caption,
    beforeDb,
    baseValue,
    skillEffects,
    weaponEffects,
    final,
  }: DefenseRow) =>
    kind === 'dodge' ? (
      caption
    ) : (
      <>
        {caption}
        {beforeDb !== null && (
          <ModifierBreakdownContent
            baseLabel={BASE_LABELS[kind]}
            baseValue={baseValue ?? beforeDb}
            inputEffects={skillEffects ?? []}
            globalEffects={effects.filter((effect) => effect.target === kind && effect.active)}
            weaponEffects={weaponEffects ?? []}
            finalValue={final ?? '—'}
          />
        )}
      </>
    );

  const selectedRowTarget = rows.find((row) => row.id === selectedDefenseId)?.target;
  useEffect(() => {
    if (
      selectedDefenseId &&
      (selectedRowTarget == null || selectedRowTarget !== selectedDefenseTarget)
    ) {
      onDefenseInvalidated?.();
    }
  }, [selectedDefenseId, selectedDefenseTarget, selectedRowTarget, onDefenseInvalidated]);

  const available: ReactNode[] = [];
  const unavailable: ReactNode[] = [];
  for (const row of rows) {
    const { target } = row;
    const detail = detailOf(row);
    const attackDefense = (sheet: SituationSheet) => defenseTarget(sheet, context, row.id);
    const standing = standingOf(character, attackDefense);
    const tag = (
      <SituationTag
        character={character}
        canWrite={canWrite}
        name={row.label}
        standing={standing}
      />
    );
    const label = row.itemId ? (
      <InventoryAnchorLink itemId={row.itemId} className="link link-hover font-medium">
        {row.label}
      </InventoryAnchorLink>
    ) : (
      <span className="font-medium">{row.label}</span>
    );
    if (target == null) {
      unavailable.push(
        <li key={row.id} className="py-2">
          {label} —{' '}
          <InfoTooltip
            portal
            scrollable
            ariaLabel={`Why is ${row.label} unavailable?`}
            content={row.reason}
          >
            Unavailable
          </InfoTooltip>
          {tag}
          {row.beforeDb !== null && detail && <div className="text-xs text-muted">{detail}</div>}
        </li>,
      );
      continue;
    }
    available.push(
      <li key={row.id} className="grid grid-cols-[minmax(0,1fr)_auto] items-start gap-2 py-1">
        <div className="min-w-0 self-center">
          {label}
          <details className="text-xs text-muted">
            <summary
              className="cursor-pointer py-1"
              aria-label={`Breakdown for ${row.label}: ${row.skill}`}
            >
              {row.skill}
            </summary>
            <div className="space-y-1 pb-2">
              <p>
                Base {row.beforeDb}
                {db !== 0 && ` · DB ${formatSigned(db)}`}
              </p>
              {detail}
            </div>
          </details>
        </div>
        <div className="flex items-center gap-0.5">
          {standing.added !== 0 && (
            <span
              className={`num text-xs ${standing.added > 0 ? 'situation-raised' : 'text-muted'}`}
            >
              {target - standing.added} {signed(standing.added)}
            </span>
          )}
          {tag}
          <button
            type="button"
            className={`btn btn-soft btn-primary num min-h-11 min-w-11 text-lg font-bold ${isOn(standing) && standing.added > 0 ? 'text-warning' : ''}`}
            aria-label={`${row.label} ${target}`}
            onClick={() => {
              const isCurrent = () => currentConfirmations.current === confirmations;
              onDefenseUsed?.({ id: row.id, label: row.label, target });
              openRoll({
                label: row.label,
                baseTarget: target,
                defense: true,
                maneuverIdentity: declaration,
                isCurrent,
                from: (sheet) => ({
                  target: isCurrent() ? attackDefense(sheet) : null,
                  skill: skillNamed(sheet, row.skill),
                }),
              });
            }}
          >
            {target}
          </button>
        </div>
      </li>,
    );
  }

  return (
    <div className="space-y-2 text-sm [overflow-wrap:anywhere]">
      {canWrite && (confirmFirearm || dodgeAttackFact || attackQuestions.size > 0) && (
        <details className="text-sm">
          <summary className="cursor-pointer py-1 font-medium">Confirm defense facts</summary>
          <div className="space-y-2 py-2">
            {dodgeAttackFact && (
              <DefenseFact
                label={
                  dodgeAttackFact === 'usedKick'
                    ? 'Kicked during Committed Attack?'
                    : 'Did you attack with a body part other than an arm?'
                }
                value={confirmations[dodgeAttackFact]}
                onChange={(value) =>
                  updateConfirmations({ ...confirmations, [dodgeAttackFact]: value })
                }
              />
            )}
            {confirmFirearm && (
              <DefenseFact
                label="Firearm attack?"
                value={confirmations.againstFirearm}
                onChange={(againstFirearm) =>
                  updateConfirmations({
                    ...confirmations,
                    againstFirearm,
                    firearmDodgeDeclared: undefined,
                  })
                }
              />
            )}
            {confirmFirearm && confirmations.againstFirearm === true && (
              <>
                <DefenseFact
                  label="Firearm Dodge declared at the table?"
                  value={confirmations.firearmDodgeDeclared}
                  onChange={(firearmDodgeDeclared) =>
                    updateConfirmations({ ...confirmations, firearmDodgeDeclared })
                  }
                />
                <p className="text-xs text-muted">
                  Confirm the qualifying declaration for this shooter (B577). Resolve any required
                  check at the table.
                </p>
              </>
            )}
            {Array.from(attackQuestions, ([id, label]) => (
              <DefenseFact
                key={id}
                label={label}
                value={confirmations.attackSources?.get(id)}
                onChange={(usedToAttack) => {
                  const answers = new Map(confirmations.attackSources);
                  if (usedToAttack === undefined) answers.delete(id);
                  else answers.set(id, usedToAttack);
                  updateConfirmations({ ...confirmations, attackSources: answers });
                }}
              />
            ))}
            {(confirmations.againstFirearm !== undefined ||
              (dodgeAttackFact && confirmations[dodgeAttackFact] !== undefined) ||
              !!confirmations.attackSources?.size) && (
              <button
                type="button"
                className="btn btn-ghost btn-sm"
                onClick={() => updateConfirmations({})}
              >
                Clear confirmations
              </button>
            )}
          </div>
        </details>
      )}
      {available.length > 0 && (
        <ul aria-label="Defenses" className="divide-y divide-base-300">
          {available}
        </ul>
      )}
      {(shieldDb > 0 || magicalDb !== 0 || armorDbSource) && (
        <details className="text-xs">
          <summary className="cursor-pointer py-1 font-medium">
            Defense bonus {formatSigned(db, { zero: 'plain' })}
          </summary>
          <p className="text-muted">{dbCaption}</p>
        </details>
      )}
      {unavailable.length > 0 && (
        <details className="text-sm text-muted">
          <summary className="cursor-pointer py-1">
            Unavailable defenses ({unavailable.length})
          </summary>
          <ul className="divide-y divide-base-300">{unavailable}</ul>
        </details>
      )}
      {state.notes.length > 0 && (
        <p className="text-xs text-base-content/70">{state.notes.join(' · ')}</p>
      )}
      {state.declaration.key === 'all_out_defense' && state.declaration.kind === 'legacy' && (
        <p className="text-xs text-muted">Choose an All-Out Defense variant to declare again.</p>
      )}
      {shield && blockResolution && blockResolution.kind !== 'matched' && (
        <p className="text-xs text-base-content/60">
          {shield.id ? (
            <InventoryAnchorLink itemId={shield.id}>{shield.name}</InventoryAnchorLink>
          ) : (
            shield.name
          )}{' '}
          is equipped but has no usable Shield skill —{' '}
          {blockResolution.kind === 'missing'
            ? `skill '${blockResolution.skillName}' is not on the sheet.`
            : 'bind its skill in the Inventory tab.'}
        </p>
      )}
      <WeaponEffectDiagnostics
        effects={effects.filter((effect) =>
          ['weapon_parry', 'weapon_block'].includes(effect.target),
        )}
        inventory={character.inventory}
      />
    </div>
  );
}
