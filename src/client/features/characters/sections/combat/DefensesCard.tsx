import type { ReactNode } from 'react';
import { useEffect, useState } from 'react';
import { type ArmorFacing, resolveArmorDb } from '../../../../../shared/domain/armorDr.ts';
import {
  type AllOutDefenseOption,
  combatAdjustments,
} from '../../../../../shared/domain/combatAdjustments.ts';
import {
  blockFromSkill,
  effectiveDodge,
  parryFromSkill,
  parseParryString,
  pickShield,
  resolveWeaponSkill,
  skillDisplayName,
  stShortfallPenalty,
} from '../../../../../shared/domain/defenseCalc.ts';
import { availableEquipment } from '../../../../../shared/domain/inventoryAvailability.ts';
import { magicalDefenseBonus } from '../../../../../shared/domain/inventoryDefenseBonus.ts';
import { weaponModes } from '../../../../../shared/domain/weaponModes.ts';
import { formatSigned } from '../../../../../shared/format/number.ts';
import type {
  CharacterDetail,
  ResolvedEffectOut,
} from '../../../../../shared/schemas/character.ts';
import { InfoTooltip } from '../../../../components/ui/InfoTooltip.tsx';
import { InventoryAnchorLink } from '../../InventoryAnchorLink.tsx';
import type { RollRequest } from '../rollTypes.ts';
import {
  ModifierBreakdownContent,
  WeaponEffectDiagnostics,
  effectTotal,
  skillEffectsForRow,
  weaponEffectsForRow,
} from './weaponEffectView.tsx';

export interface DefensesCardProps {
  character: CharacterDetail;
  openRoll: (req: RollRequest) => void;
  onDefenseUsed?: (defense: { id: string; label: string; target: number }) => void;
  selectedDefenseId?: string | null;
  selectedDefenseTarget?: number | null;
  onDefenseInvalidated?: () => void;
  /** Shared with armor and incoming damage so DB uses the same selected hit context. */
  hitLocation?: string;
  facing?: ArmorFacing | undefined;
}

interface ParryRow {
  itemId: string;
  readonly key: string;
  readonly name: string;
  readonly skill: string;
  readonly value: number | null;
  readonly caption: string | undefined;
  readonly unavailableReason?: string;
  readonly baseValue?: number;
  readonly skillEffects: readonly ResolvedEffectOut[];
  readonly weaponEffects: readonly ResolvedEffectOut[];
}

interface DefenseRow {
  id: string;
  itemId?: string;
  label: string;
  skill: string;
  beforeDb: number | string;
  final: number | string;
  rollTarget?: number | undefined;
  reason?: string | null;
  detail?: ReactNode;
}

function modifierCaption(value: number): string {
  return value ? ` ${value > 0 ? '+' : '−'} ${Math.abs(value)} defense modifiers` : '';
}

export function DefensesCard(props: DefensesCardProps) {
  return <DefenseList key={props.character.id} {...props} />;
}

function DefenseList({
  character,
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

  const state = combatAdjustments({
    hp: character.combat?.currentHp ?? character.derived.hp,
    maxHp: character.derived.hp,
    fp: character.combat?.currentFp ?? character.derived.fp,
    maxFp: character.derived.fp,
    posture: character.combat?.posture ?? 'standing',
    conditions: character.combat?.conditions ?? [],
    maneuver: character.combat?.maneuver ?? null,
  });
  const equippedItems = availableEquipment(character.inventory);
  const weapons = equippedItems.filter((item) => item.weaponData != null);
  const shield = pickShield(character.inventory, facing);
  const shieldDb = shield?.db ?? 0;
  const armorDbSource = resolveArmorDb(character.inventory, hitLocation, facing);
  const magicalDb = magicalDefenseBonus(character.inventory);
  const db = shieldDb + (armorDbSource?.db ?? 0) + magicalDb;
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

  const dodgeBeforeDb = effectiveDodge(character.derived.dodge, character.encumbrance.dodgePenalty);
  const dodge = state.defense('dodge', dodgeBeforeDb, defenseOption, db);
  const skillCandidates = character.skills.map((skill) => ({
    name: skillDisplayName(skill.name, skill.specialization),
    level: skill.effectiveLevel ?? skill.level,
  }));

  const parryRows: ParryRow[] = weapons
    .flatMap((item) => {
      if (!item.weaponData) return [];
      const distinct = new Map(
        weaponModes(item.weaponData)
          .filter((mode) => mode.parry != null && mode.parry.trim() !== '')
          .map((mode) => [JSON.stringify([mode.skill, mode.parry, mode.stRequired]), mode]),
      );
      return [...distinct.values()].map((mode) => ({
        ...item,
        defenseKey: `${item.id}:${mode.key}`,
        defenseName: distinct.size > 1 ? `${item.name} (${mode.name})` : item.name,
        weaponData: { ...item.weaponData, ...mode },
      }));
    })
    .filter((item) => item.weaponData?.parry != null && item.weaponData.parry.trim() !== '')
    .map((item) => {
      const weaponData = item.weaponData;
      const raw = (weaponData?.parry ?? '').trim();
      const parsed = parseParryString(raw);
      if (parsed == null || parsed.kind === 'no') {
        return {
          key: item.defenseKey,
          itemId: item.id,
          name: item.defenseName,
          skill: weaponData?.skill?.trim() || '—',
          value: null,
          caption: undefined,
          unavailableReason: parsed
            ? `${item.defenseName} lists Parry as “No”. This mode does not allow a parry roll.`
            : `The Parry entry “${raw}” is not a recognized modifier.`,
          skillEffects: [],
          weaponEffects: [],
        };
      }
      const resolution = resolveWeaponSkill(item.name, weaponData?.skill, skillCandidates);
      if (resolution.kind === 'matched') {
        const adjusted =
          resolution.level -
          stShortfallPenalty(weaponData?.stRequired, state.strength(character.derived.effectiveSt));
        const weaponEffects = weaponEffectsForRow(
          effects,
          item.id,
          'weapon_parry',
          weaponData?.name,
          weaponData?.key,
          weaponData?.skill ?? null,
        );
        const skillEffects = skillEffectsForRow(effects, resolution.name);
        const fencingPenalty = parsed.fencing ? (character.encumbrance.level ?? 0) : 0;
        const baseValue = parryFromSkill(adjusted, parsed.mod) - fencingPenalty;
        return {
          key: item.defenseKey,
          itemId: item.id,
          name: item.defenseName,
          skill: resolution.name,
          value: parryFromSkill(
            adjusted,
            parsed.mod,
            (character.derived.parryMod ?? 0) + effectTotal(weaponEffects) - fencingPenalty,
          ),
          caption: `via ${resolution.name}–${adjusted}${modifierCaption(character.derived.parryMod)}${fencingPenalty ? ` −${fencingPenalty} fencing encumbrance (B376)` : ''}`,
          baseValue,
          skillEffects,
          weaponEffects,
        };
      }
      return {
        key: item.defenseKey,
        itemId: item.id,
        name: item.defenseName,
        skill: resolution.kind === 'missing' ? resolution.skillName : '—',
        value: null,
        caption: undefined,
        unavailableReason:
          resolution.kind === 'missing'
            ? `No usable level for ${resolution.skillName} on this sheet.`
            : 'No matching skill was found. Choose a governing skill in Inventory.',
        skillEffects: [],
        weaponEffects: [],
      };
    });

  const blockResolution = shield
    ? resolveWeaponSkill(shield.name, shield.weaponData.skill, skillCandidates)
    : null;

  const rows: DefenseRow[] = [
    {
      id: 'dodge',
      label: 'Dodge',
      skill: 'Basic Speed',
      beforeDb: dodgeBeforeDb,
      final: dodge ?? '—',
      rollTarget: dodge ?? undefined,
      reason: state.reason('dodge'),
      detail:
        character.encumbrance.dodgePenalty !== 0
          ? `${character.derived.dodge} base − ${-character.encumbrance.dodgePenalty} ${character.encumbrance.label} encumbrance`
          : null,
    },
    ...parryRows.map((row): DefenseRow => {
      const final =
        row.value == null ? '—' : (state.defense('parry', row.value, defenseOption, db) ?? '—');
      const reason = row.unavailableReason ?? state.reason('parry');
      return {
        id: `parry:${row.key}`,
        itemId: row.itemId,
        label: `Parry (${row.name})`,
        skill: row.skill,
        beforeDb: row.value ?? '—',
        final,
        rollTarget: typeof final === 'number' && !reason ? final : undefined,
        reason,
        detail: (
          <>
            {row.caption}
            {row.value != null && (
              <ModifierBreakdownContent
                baseLabel="Weapon Parry"
                baseValue={row.baseValue ?? row.value}
                inputEffects={row.skillEffects}
                globalEffects={effects.filter(
                  (effect) => effect.target === 'parry' && effect.active,
                )}
                weaponEffects={row.weaponEffects}
                finalValue={final}
              />
            )}
          </>
        ),
      };
    }),
  ];

  if (shield && blockResolution?.kind === 'matched') {
    const weaponEffects = weaponEffectsForRow(effects, shield.id ?? '', 'weapon_block');
    const beforeDb = blockFromSkill(
      blockResolution.level,
      (character.derived.blockMod ?? 0) + effectTotal(weaponEffects),
    );
    const final = state.defense('block', beforeDb, defenseOption, db) ?? '—';
    const reason = state.reason('block');
    rows.push({
      id: `block:${shield.id}`,
      ...(shield.id ? { itemId: shield.id } : {}),
      label: `Block (${shield.name})`,
      skill: blockResolution.name,
      beforeDb,
      final,
      rollTarget: typeof final === 'number' && !reason ? final : undefined,
      reason,
      detail: (
        <>
          via {blockResolution.name}–{blockResolution.level}
          {modifierCaption(character.derived.blockMod)}
          <ModifierBreakdownContent
            baseLabel="Shield Block"
            baseValue={blockFromSkill(blockResolution.level)}
            inputEffects={skillEffectsForRow(effects, blockResolution.name)}
            globalEffects={effects.filter((effect) => effect.target === 'block' && effect.active)}
            weaponEffects={weaponEffects}
            finalValue={final}
          />
        </>
      ),
    });
  }

  const selectedRowTarget = rows.find((row) => row.id === selectedDefenseId)?.rollTarget;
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
    const target = row.rollTarget;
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
          {row.beforeDb !== '—' && row.detail && (
            <div className="text-xs text-muted">{row.detail}</div>
          )}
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
              {row.detail}
            </div>
          </details>
        </div>
        <button
          type="button"
          className="btn btn-soft btn-primary num min-h-11 min-w-11 text-lg font-bold"
          aria-label={`${row.label} ${target}`}
          onClick={() => {
            onDefenseUsed?.({ id: row.id, label: row.label, target });
            openRoll({ label: row.label, baseTarget: target });
          }}
        >
          {target}
        </button>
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
