import type { ArmorFacing } from '../../../../../shared/domain/armorDr.ts';
import type { DefenseUse } from '../../../../../shared/domain/combatAdjustments.ts';
import {
  blockFromSkill,
  parryFromSkill,
  parseParryString,
  resolveDodge,
  resolveWeaponSkill,
  stShortfallPenalty,
} from '../../../../../shared/domain/defenseCalc.ts';
import { availableEquipment } from '../../../../../shared/domain/inventoryAvailability.ts';
import { weaponModes } from '../../../../../shared/domain/weaponModes.ts';
import type {
  CharacterDetail,
  ResolvedEffectOut,
} from '../../../../../shared/schemas/character.ts';
import { skillCandidatesOf } from './attackLine.ts';
import { effectTotal, skillEffectsForRow, weaponEffectsForRow } from './weaponEffectView.tsx';

export interface DefenseConfirmations {
  readonly againstFirearm?: boolean | undefined;
  readonly firearmDodgeDeclared?: boolean | undefined;
  readonly usedKick?: boolean | undefined;
  readonly usedNonArm?: boolean | undefined;
  /** Most sources are equipment; expanded Move and Attack separately tracks the arms used to parry. */
  readonly attackSources?: ReadonlyMap<string, boolean>;
}
export interface DefenseContext {
  /** Shared with armor and incoming damage so DB uses the same selected hit context. */
  readonly hitLocation: string;
  readonly facing?: ArmorFacing | undefined;
  readonly confirmations?: DefenseConfirmations;
}
export interface DefenseRow {
  readonly id: string;
  readonly kind: 'dodge' | 'parry' | 'block';
  readonly itemId?: string;
  readonly label: string;
  readonly skill: string;
  readonly beforeDb: number | null;
  /** Null while it cannot be rolled; `reason` says why. */
  readonly target: number | null;
  /** Shown even when it cannot be rolled. */
  readonly final: number | null;
  readonly reason?: string | null;
  readonly caption?: string | undefined;
  readonly baseValue?: number;
  readonly skillEffects?: readonly ResolvedEffectOut[];
  readonly weaponEffects?: readonly ResolvedEffectOut[];
}
function modifierCaption(value: number): string {
  return value ? ` ${value > 0 ? '+' : '−'} ${Math.abs(value)} defense modifiers` : '';
}

/** Every active defense worked out from one state of the sheet: the list and the roll both use this. */
export function defenseRows(
  character: CharacterDetail,
  { hitLocation, facing, confirmations }: DefenseContext,
) {
  const effects = character.effects ?? [];
  const dodgeUse: DefenseUse = {
    ...(confirmations?.againstFirearm !== undefined
      ? { againstFirearm: confirmations.againstFirearm }
      : {}),
    ...(confirmations?.againstFirearm === true && confirmations.firearmDodgeDeclared !== undefined
      ? { firearmDodgeDeclared: confirmations.firearmDodgeDeclared }
      : {}),
    ...(confirmations?.usedKick !== undefined ? { usedKick: confirmations.usedKick } : {}),
    ...(confirmations?.usedNonArm !== undefined ? { usedNonArm: confirmations.usedNonArm } : {}),
  };
  const dodgeResult = resolveDodge(character, hitLocation, facing, dodgeUse);
  const { state, shield, db, dodgeBeforeDb, dodge } = dodgeResult;
  const source = state.declaration.mechanics.defense?.source;
  // Ask only about facts that can make an otherwise legal row available.
  const safeAttack = { usedKick: false, usedNonArm: false };
  const couldDodge = !state.reason('dodge', { ...safeAttack, againstFirearm: false });
  const confirmFirearm = couldDodge && !!state.reason('dodge', safeAttack);
  const dodgeAttackFact: 'usedKick' | 'usedNonArm' | undefined = !couldDodge
    ? undefined
    : source === 'committed_attack'
      ? 'usedKick'
      : source === 'expanded_move_and_attack'
        ? 'usedNonArm'
        : undefined;
  const attackQuestions = new Map<string, string>();
  function sourceUse(
    kind: 'block' | 'parry',
    id: string,
    name: string,
    use?: DefenseUse,
    arm?: { id: string; label: string },
  ) {
    if (state.reason(kind, use) && !state.reason(kind, { ...use, usedToAttack: false })) {
      // The shield can still Block if its arm attacked with something else.
      const key = arm?.id ?? id;
      attackQuestions.set(
        key,
        arm
          ? `Did you attack with an arm you’d use to Parry with ${arm.label}?`
          : `Was ${name} used to attack?`,
      );
      const usedToAttack = confirmations?.attackSources?.get(key);
      if (usedToAttack !== undefined) return { ...use, usedToAttack };
    }
    return use;
  }
  const skillCandidates = skillCandidatesOf(character);
  const rows: DefenseRow[] = [
    {
      id: 'dodge',
      kind: 'dodge',
      label: 'Dodge',
      skill: 'Basic Speed',
      beforeDb: dodgeBeforeDb,
      final: dodge,
      target: dodge,
      reason: state.reason('dodge', dodgeUse),
      caption:
        character.encumbrance.dodgePenalty !== 0
          ? `${character.derived.dodge} base − ${-character.encumbrance.dodgePenalty} ${character.encumbrance.label} encumbrance`
          : undefined,
    },
  ];
  const parry = (row: Omit<DefenseRow, 'kind' | 'final' | 'target'>, source?: DefenseUse) => {
    const final = row.beforeDb === null ? null : state.defense('parry', row.beforeDb, db, source);
    const reason = row.reason ?? state.reason('parry', source);
    rows.push({ ...row, kind: 'parry', final, reason, target: reason ? null : final });
  };
  for (const item of availableEquipment(character.inventory)) {
    if (!item.weaponData) continue;
    const distinct = new Map(
      weaponModes(item.weaponData)
        .filter((mode) => mode.parry != null && mode.parry.trim() !== '')
        .map((mode) => [JSON.stringify([mode.skill, mode.parry, mode.stRequired]), mode]),
    );
    for (const mode of distinct.values()) {
      const name = distinct.size > 1 ? `${item.name} (${mode.name})` : item.name;
      const common = {
        id: `parry:${item.id}:${mode.key}`,
        itemId: item.id,
        label: `Parry (${name})`,
      };
      const raw = (mode.parry ?? '').trim();
      const parsed = parseParryString(raw);
      if (parsed == null || parsed.kind === 'no') {
        parry({
          ...common,
          skill: mode.skill?.trim() || '—',
          beforeDb: null,
          reason: parsed
            ? `${name} lists Parry as “No”. This mode does not allow a parry roll.`
            : `The Parry entry “${raw}” is not a recognized modifier.`,
        });
        continue;
      }
      const resolution = resolveWeaponSkill(item.name, mode.skill, skillCandidates);
      if (resolution.kind !== 'matched') {
        parry({
          ...common,
          skill: resolution.kind === 'missing' ? resolution.skillName : '—',
          beforeDb: null,
          reason:
            resolution.kind === 'missing'
              ? `No usable level for ${resolution.skillName} on this sheet.`
              : 'No matching skill was found. Choose a governing skill in Inventory.',
        });
        continue;
      }
      const adjusted =
        resolution.level - stShortfallPenalty(mode.stRequired, character.derived.effectiveSt);
      const weaponEffects = weaponEffectsForRow(
        effects,
        item.id,
        'weapon_parry',
        mode.name,
        mode.key,
        mode.skill ?? null,
      );
      const fencingPenalty = parsed.fencing ? (character.encumbrance.level ?? 0) : 0;
      parry(
        {
          ...common,
          skill: resolution.name,
          beforeDb: parryFromSkill(
            adjusted,
            parsed.mod,
            (character.derived.parryMod ?? 0) + effectTotal(weaponEffects) - fencingPenalty,
          ),
          caption: `via ${resolution.name}–${adjusted}${modifierCaption(character.derived.parryMod)}${fencingPenalty ? ` −${fencingPenalty} fencing encumbrance (B376)` : ''}`,
          baseValue: parryFromSkill(adjusted, parsed.mod) - fencingPenalty,
          skillEffects: skillEffectsForRow(effects, resolution.name),
          weaponEffects,
        },
        sourceUse(
          'parry',
          item.id,
          item.name,
          { unbalanced: parsed.unbalanced },
          source === 'expanded_move_and_attack' ? { id: common.id, label: name } : undefined,
        ),
      );
    }
  }
  const blockResolution = shield
    ? resolveWeaponSkill(shield.name, shield.weaponData.skill, skillCandidates)
    : null;
  if (shield && blockResolution?.kind === 'matched') {
    const weaponEffects = weaponEffectsForRow(effects, shield.id ?? '', 'weapon_block');
    const beforeDb = blockFromSkill(
      blockResolution.level,
      (character.derived.blockMod ?? 0) + effectTotal(weaponEffects),
    );
    const use = shield.id ? sourceUse('block', shield.id, shield.name) : undefined;
    const final = state.defense('block', beforeDb, db, use);
    const reason = state.reason('block', use);
    rows.push({
      id: `block:${shield.id}`,
      kind: 'block',
      ...(shield.id ? { itemId: shield.id } : {}),
      label: `Block (${shield.name})`,
      skill: blockResolution.name,
      beforeDb,
      final,
      target: reason ? null : final,
      reason,
      caption: `via ${blockResolution.name}–${blockResolution.level}${modifierCaption(character.derived.blockMod)}`,
      baseValue: blockFromSkill(blockResolution.level),
      skillEffects: skillEffectsForRow(effects, blockResolution.name),
      weaponEffects,
    });
  }
  return {
    ...dodgeResult,
    rows,
    blockResolution,
    confirmFirearm,
    dodgeAttackFact,
    attackQuestions,
  };
}
export const defenseTarget = (character: CharacterDetail, context: DefenseContext, id: string) =>
  defenseRows(character, context).rows.find((row) => row.id === id)?.target ?? null;
