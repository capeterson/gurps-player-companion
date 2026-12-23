import { parseDerivedDamage } from '../../../../../shared/constants/damage.ts';
import { convertsDamageAddsToDice } from '../../../../../shared/domain/campaignRules.ts';
import { characterCombatAdjustments } from '../../../../../shared/domain/combatAdjustments.ts';
import {
  type DamageMode,
  canTargetVitals,
  parseDamageSpec,
  resolveDamage,
} from '../../../../../shared/domain/damageParse.ts';
import {
  resolveWeaponSkill,
  skillDisplayName,
  skillReferencesMatch,
  stShortfallPenalty,
} from '../../../../../shared/domain/defenseCalc.ts';
import { resolveRangedRange } from '../../../../../shared/domain/rangedRange.ts';
import {
  weaponDamageBases,
  weaponStrengthKind,
} from '../../../../../shared/domain/weaponDamage.ts';
import { weaponModes } from '../../../../../shared/domain/weaponModes.ts';
import type { CharacterDetail } from '../../../../../shared/schemas/character.ts';
import type { WeaponData } from '../../../../../shared/schemas/inventory.ts';
import type { SkillOut } from '../../../../../shared/schemas/skill.ts';
import type { AttackRollSpec, DamageRollSpec, SheetNumbers } from '../rollTypes.ts';
import { effectTotal, skillEffectsForRow, weaponEffectsForRow } from './weaponEffectView.tsx';

/**
 * The weapon's damage lines, primary first, then each alternate mode.
 *
 * The primary line is unnamed (it IS the weapon); alternates carry the
 * mode name so "Swing" and "Thrust" are distinguishable in the chip row.
 * An alternate that leaves `reach` unset inherits the weapon's — a swing
 * and a thrust with the same reach only state it once.
 */
export interface DamageLine {
  readonly modeKey?: string;
  readonly weaponMode?: ReturnType<typeof weaponModes>[number];
  readonly key: string;
  readonly modeName: string | null;
  readonly damage: string | undefined;
  readonly reach: string | null | undefined;
}

export function damageLinesFor(weaponName: string, wd: WeaponData): DamageLine[] {
  const lines: DamageLine[] = weaponModes(wd).map((mode, i) => ({
    key: `${weaponName}:mode:${mode.key}`,
    modeKey: mode.key,
    modeName: i === 0 && mode.name === 'Primary' ? null : mode.name,
    damage: mode.damage,
    reach: mode.reach,
    weaponMode: mode,
  }));
  // A weapon whose primary line carries no damage at all (alternates-only
  // data entry) shouldn't render an empty leading row.
  return lines.filter((line, i) => i > 0 || line.damage !== undefined || lines.length === 1);
}

/** effectiveLevel folds in trait and skill effects, as the Skills tab rolls. */
export const skillCandidatesOf = (character: Pick<CharacterDetail, 'skills'>) =>
  character.skills.map((skill) => ({
    name: skillDisplayName(skill.name, skill.specialization),
    level: skill.effectiveLevel ?? skill.level,
  }));
/** The owned skill of this name; the best one when several share it. */
export function skillNamed(
  character: Pick<CharacterDetail, 'skills'>,
  name: string | null | undefined,
): SkillOut | undefined {
  if (!name) return undefined;
  return character.skills
    .filter((skill) =>
      skillReferencesMatch(skillDisplayName(skill.name, skill.specialization), name),
    )
    .sort((a, b) => (b.effectiveLevel ?? -1000) - (a.effectiveLevel ?? -1000))[0];
}

/** One attack worked out from one state of the sheet: the table and the roll both use this. */
export function attackLine(
  character: CharacterDetail & { libraryEffectsKnown?: boolean | undefined },
  item: CharacterDetail['inventory'][number],
  wd: WeaponData,
  line: DamageLine,
  mode: DamageMode | null,
) {
  const effects = character.effects ?? [];
  const state = characterCombatAdjustments(character);
  // Consume the shared derived result, which already includes damage effects.
  // Rebuilding from ST here would silently drop those flat adds.
  const effectsKnown = character.libraryEffectsKnown !== false;
  const thrust = effectsKnown ? parseDerivedDamage(character.derived.thrust) : null;
  const swing = effectsKnown ? parseDerivedDamage(character.derived.swing) : null;
  const strength = state.strength(character.derived.effectiveSt);
  const currentMode = line.weaponMode;
  const ranged = currentMode?.ranged;
  const written = currentMode ? currentMode.skill : wd.skill;
  const resolution = resolveWeaponSkill(item.name, written, skillCandidatesOf(character));
  const stPenalty = stShortfallPenalty(
    currentMode && weaponStrengthKind(currentMode) === 'crossbow' && currentMode.weaponSt == null
      ? null
      : currentMode?.stRequired,
    strength,
  );
  const weaponEffects = (target: Parameters<typeof weaponEffectsForRow>[2]) =>
    weaponEffectsForRow(
      effects,
      item.id,
      target,
      line.modeName ?? 'primary',
      line.modeKey,
      written ?? null,
    );
  const damageEffects = weaponEffects('weapon_damage');
  const attackEffects = weaponEffects('weapon_attack');
  const accuracyEffects = weaponEffects('weapon_accuracy');
  const accuracy = (ranged?.acc ?? 0) + effectTotal(accuracyEffects);
  const bowTooStrong =
    !!currentMode &&
    weaponStrengthKind(currentMode) === 'bow' &&
    (currentMode.weaponSt ?? currentMode.stRequired ?? 0) > strength;
  const bases = weaponDamageBases(currentMode, character.derived.effectiveSt, thrust, swing);
  const convertAddsToDice = convertsDamageAddsToDice(character.houseRules);
  const resolved = mode
    ? resolveDamage(mode, bases.thrust, bases.swing, {
        flatBonus: effectTotal(damageEffects),
        convertAddsToDice,
      })
    : null;
  const divisor = item.effectiveArmorDivisor ?? resolved?.armorDivisor;
  const attack: AttackRollSpec = {
    ranged: !!ranged,
    range: resolveRangedRange(
      ranged?.range,
      strength,
      currentMode?.weaponSt ?? currentMode?.stRequired,
    ),
    accuracy,
    canTargetVitals: mode === null || canTargetVitals(mode.type),
  };
  const damage: DamageRollSpec | null = resolved && {
    dice: resolved.dice,
    ...(convertAddsToDice ? { unconvertedDice: resolved.unconvertedDice } : {}),
    damageType: resolved.type,
    armorDivisor: divisor == null ? null : String(divisor),
  };
  return {
    resolution,
    /** The governing skill, even while it has no level. */
    skill: skillNamed(character, resolution.kind === 'matched' ? resolution.name : written),
    stPenalty,
    skillEffects: resolution.kind === 'matched' ? skillEffectsForRow(effects, resolution.name) : [],
    damageEffects,
    attackEffects,
    accuracyEffects,
    accuracy,
    bowTooStrong,
    target:
      resolution.kind === 'matched' && !bowTooStrong
        ? resolution.level - stPenalty + effectTotal(attackEffects)
        : null,
    resolved,
    divisor,
    attack,
    damage,
  };
}

/** The same attack on another state of the sheet. */
export function attackNumbers(
  character: CharacterDetail,
  itemId: string,
  lineKey: string,
  modeIndex: number,
  adjustment = 0,
): SheetNumbers {
  const item = character.inventory.find(({ id }) => id === itemId);
  const wd = item?.weaponData;
  const line = item && wd && damageLinesFor(item.name, wd).find(({ key }) => key === lineKey);
  if (!item || !wd || !line) return { target: null };
  const mode = (line.damage ? parseDamageSpec(line.damage) : [])[modeIndex] ?? null;
  const { target, skill, attack, damage } = attackLine(character, item, wd, line, mode);
  return {
    target: target === null ? null : target + adjustment,
    accuracy: attack.accuracy,
    skill,
    attack,
    damage,
  };
}
