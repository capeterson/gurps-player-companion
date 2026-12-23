import type { ReactNode } from 'react';
import { useEffect, useState } from 'react';
import type { ArmorFacing } from '../../../../../shared/domain/armorDr.ts';
import type { AllOutDefenseOption } from '../../../../../shared/domain/combatAdjustments.ts';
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
import { type DefenseContext, type DefenseRow, defenseRows, defenseTarget } from './defenseRows.ts';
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
  /** Shared with armor and incoming damage so DB uses the same selected hit context. */
  hitLocation?: string;
  facing?: ArmorFacing | undefined;
}

const BASE_LABELS = { parry: 'Weapon Parry', block: 'Shield Block' } as const;

export function DefensesCard(props: DefensesCardProps) {
  return <DefenseList key={props.character.id} {...props} />;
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
}: DefensesCardProps) {
  const effects = character.effects ?? [];
  const [defenseOption, setDefenseOption] = useState<AllOutDefenseOption>(null);

  // biome-ignore lint/correctness/useExhaustiveDependencies: changing character or maneuver ends this local turn option.
  useEffect(() => {
    setDefenseOption(null);
  }, [character.id, character.combat?.maneuver]);

  const context: DefenseContext = { hitLocation, facing, option: defenseOption };
  const { state, shield, shieldDb, armorDbSource, magicalDb, db, rows, blockResolution } =
    defenseRows(character, context);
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
    const standing = standingOf(character, (sheet) => defenseTarget(sheet, context, row.id));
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
              onDefenseUsed?.({ id: row.id, label: row.label, target });
              openRoll({
                label: row.label,
                baseTarget: target,
                defense: true,
                from: (sheet) => ({
                  target: defenseTarget(sheet, context, row.id),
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
      {state.allOutDefense && (
        <div className="flex flex-wrap gap-2" aria-label="All-Out Defense option">
          {(['dodge', 'parry', 'block', 'double'] as const).map((option) => (
            <button
              key={option}
              type="button"
              className={`chip${defenseOption === option ? ' on' : ''}`}
              aria-pressed={defenseOption === option}
              onClick={() => setDefenseOption(option)}
            >
              {option === 'double' ? 'Double defense' : `+2 ${option}`}
            </button>
          ))}
        </div>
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
