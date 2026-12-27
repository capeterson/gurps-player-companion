import { damageForSt, parseDerivedDamage } from '../../../../../shared/constants/damage.ts';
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
import {
  DUAL_WEAPON_ATTACK_PENALTY,
  OFF_HAND_PENALTY,
  hasAmbidexterity,
  hasOffHandWeaponTraining,
} from '../../../../../shared/domain/dualWeaponAttack.ts';
import { inventoryAvailability } from '../../../../../shared/domain/inventoryAvailability.ts';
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
  const strength = character.derived.effectiveSt;
  const currentMode = line.weaponMode;
  const ranged = currentMode?.ranged;
  const maneuver = state.attack({ ranged: !!ranged, bulk: ranged?.bulk });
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
  const bases = weaponDamageBases(currentMode, strength, thrust, swing);
  const thrustBased = mode?.base === 'thr';
  const base = thrustBased ? bases.thrust : mode?.base === 'sw' ? bases.swing : null;
  let maneuverBase = base;
  let maneuverDamage = 0;
  if (base && !ranged && maneuver.damageRule) {
    maneuverDamage =
      maneuver.damageRule === 'defensive'
        ? -Math.max(2, base.dice)
        : maneuver.damageRule === 'committed_strong'
          ? Math.max(1, Math.floor(base.dice / 2))
          : Math.max(2, base.dice);
    if (
      maneuverDamage > 0 &&
      currentMode?.stRequired &&
      weaponStrengthKind(currentMode) === 'ordinary'
    ) {
      const maxSt = currentMode.stRequired * 3;
      const maximum = damageForSt(maxSt);
      const cap = thrustBased ? maximum.thrust : maximum.swing;
      const unmodified = damageForSt(Math.min(strength, maxSt));
      const raw = thrustBased ? unmodified.thrust : unmodified.swing;
      // At the weapon limit use the actual ST-table dice, not an oversized
      // flat bonus. Keep separate damage adds outside the maneuver's cap
      // (B269, Basic Set FAQ 3.4.5.1).
      const remainingDice = cap.dice - raw.dice;
      const remainingAdds = cap.adds - raw.adds;
      if (
        maneuverDamage >= remainingDice * 4 + remainingAdds ||
        maneuverDamage * 2 > remainingDice * 7 + remainingAdds * 2
      ) {
        maneuverBase = { dice: cap.dice, adds: cap.adds + base.adds - raw.adds };
        maneuverDamage = 0;
      }
    }
  }
  const convertAddsToDice = convertsDamageAddsToDice(character.houseRules);
  const resolved = mode
    ? resolveDamage(
        mode,
        thrustBased ? maneuverBase : bases.thrust,
        mode.base === 'sw' ? maneuverBase : bases.swing,
        {
          flatBonus: effectTotal(damageEffects) + maneuverDamage,
          convertAddsToDice,
        },
      )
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
    ...(maneuver.skillCap === undefined ? {} : { skillCap: maneuver.skillCap }),
    ...(maneuver.preventsAim ? { preventsAim: true } : {}),
  };
  const blocked =
    maneuver.reason ??
    (maneuver.damageRule && maneuver.damageRule !== 'all_out_strong' && !base
      ? 'Resolve the damage trade-off for this attack at the table.'
      : undefined);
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
    blocked,
    maneuverSkill: maneuver.skillBonus ?? 0,
    maneuverDamage,
    damageAtWeaponLimit: maneuverBase !== base,
    target:
      resolution.kind === 'matched' && !bowTooStrong && !blocked
        ? resolution.level - stPenalty + effectTotal(attackEffects) + (maneuver.skillBonus ?? 0)
        : null,
    resolved,
    divisor,
    attack,
    damage,
  };
}

export function dualWeaponModifiers(
  character: Pick<CharacterDetail, 'techniques' | 'traits'>,
  skill: { name: string; level: number },
  offHand: boolean,
) {
  let techniquePenalty = DUAL_WEAPON_ATTACK_PENALTY;
  for (const technique of character.techniques ?? []) {
    if (
      technique.level != null &&
      /^dual[- ]weapon attack(?:$|\s*\()/i.test(technique.name) &&
      skillReferencesMatch(technique.defaultSkillName, skill.name)
    ) {
      techniquePenalty = Math.max(techniquePenalty, Math.min(0, technique.level - skill.level));
    }
  }
  const traits = character.traits ?? [];
  const offHandPenalty =
    offHand && !hasAmbidexterity(traits) && !hasOffHandWeaponTraining(traits, skill.name)
      ? OFF_HAND_PENALTY
      : 0;
  return { techniquePenalty, offHandPenalty };
}

interface PairedAttack {
  readonly offHand: boolean;
  readonly handDeclared: boolean;
  readonly partner: { itemId: string; lineKey: string };
}

/** The same attack on another state of the sheet. */
export function attackNumbers(
  character: CharacterDetail,
  itemId: string,
  lineKey: string,
  modeIndex: number,
  dual?: PairedAttack,
): SheetNumbers {
  const available = inventoryAvailability(character.inventory);
  function findAttack(id: string, key: string) {
    if (!available.get(id)?.equipped) return null;
    const item = character.inventory.find((row) => row.id === id);
    const wd = item?.weaponData;
    if (!item || !wd) return null;
    const line = damageLinesFor(item.name, wd).find((row) => row.key === key);
    return line ? { item, wd, line } : null;
  }
  const current = findAttack(itemId, lineKey);
  if (!current) return { target: null, blocked: 'This weapon or attack is no longer ready.' };
  const { item, wd, line } = current;
  if (dual) {
    if (!dual.handDeclared && !hasAmbidexterity(character.traits ?? []))
      return { target: null, blocked: 'Choose which attack uses your off hand.' };
    const other = findAttack(dual.partner.itemId, dual.partner.lineKey);
    const pairChanged = 'Both attacks must still be ready for Dual-Weapon Attack.';
    if (!other) return { target: null, blocked: pairChanged };
    const mode = (other.line.damage ? parseDamageSpec(other.line.damage) : [])[0] ?? null;
    const partner = attackLine(character, other.item, other.wd, other.line, mode);
    if (partner.target === null) return { target: null, blocked: pairChanged };
  }
  const mode = (line.damage ? parseDamageSpec(line.damage) : [])[modeIndex] ?? null;
  const { target, skill, attack, damage, blocked, resolution, bowTooStrong } = attackLine(
    character,
    item,
    wd,
    line,
    mode,
  );
  const penalty =
    dual && resolution.kind === 'matched'
      ? dualWeaponModifiers(character, resolution, dual.offHand)
      : null;
  return {
    target:
      target === null
        ? null
        : target + (penalty ? penalty.techniquePenalty + penalty.offHandPenalty : 0),
    accuracy: attack.accuracy,
    skill,
    attack,
    damage,
    blocked: bowTooStrong ? 'Bow ST now exceeds usable ST (B275).' : blocked,
  };
}
