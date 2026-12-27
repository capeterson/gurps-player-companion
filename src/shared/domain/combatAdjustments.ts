/** Combat state adjustments, shared by live rolls, gear estimates and the public sheet. */
import type { Posture } from '../constants/combat.ts';
import type { CharacterDetail } from '../schemas/character.ts';
import type { ManeuverMechanics, ManeuverSelection } from '../schemas/maneuver.ts';
import { conditionsInclude } from './conditions.ts';
import { resolveManeuver } from './maneuvers.ts';

export type DefenseKind = 'dodge' | 'parry' | 'block';
export interface CombatAdjustmentInput {
  hp: number;
  maxHp: number;
  fp: number;
  maxFp: number;
  posture: Posture;
  conditions: readonly string[];
  maneuver: string | null;
  maneuverSelection?: ManeuverSelection | null | undefined;
  maneuverWithheld?: boolean;
  restrictedFirearmDodge?: boolean;
}

export interface DefenseUse {
  /** Whether this defending weapon or limb was used to attack this interval. */
  readonly usedToAttack?: boolean;
  readonly usedKick?: boolean;
  /** Expanded Move and Attack allows Dodge only if no non-arm body part attacked. */
  readonly usedNonArm?: boolean;
  readonly unbalanced?: boolean;
  /** True only when the optional firearm Dodge procedure has been satisfied. */
  readonly firearmDodgeDeclared?: boolean;
  readonly againstFirearm?: boolean;
}

export function characterCombatAdjustments({
  combat,
  derived,
  houseRules,
}: Pick<CharacterDetail, 'combat' | 'derived'> & Partial<Pick<CharacterDetail, 'houseRules'>>) {
  return combatAdjustments({
    hp: combat?.currentHp ?? derived.hp,
    maxHp: derived.hp,
    fp: combat?.currentFp ?? derived.fp,
    maxFp: derived.fp,
    posture: combat?.posture ?? 'standing',
    conditions: combat?.conditions ?? [],
    maneuver: combat?.maneuver ?? null,
    maneuverSelection: combat?.maneuverSelection,
    maneuverWithheld: combat?.maneuverWithheld === true,
    restrictedFirearmDodge: houseRules?.combatOptions?.restricted_firearm_dodge !== undefined,
  });
}

export interface ManeuverAttackContext {
  readonly ranged: boolean;
  readonly bulk?: number | null | undefined;
}
export function capAttackTarget(target: number, cap: number | undefined): number {
  return cap === undefined ? target : Math.min(target, cap);
}

export function combatAdjustments(input: CombatAdjustmentInput) {
  const lowHp = input.maxHp > 0 && input.hp * 3 < input.maxHp;
  const lowFp = input.maxFp > 0 && input.fp * 3 < input.maxFp;
  const poolDivisor = (lowHp ? 2 : 1) * (lowFp ? 2 : 1);
  const stunned = conditionsInclude(input.conditions, 'stunned');
  const unconscious =
    conditionsInclude(input.conditions, 'unconscious') ||
    conditionsInclude(input.conditions, 'sleeping') ||
    (input.maxFp > 0 && input.fp <= -input.maxFp);
  const declaration = resolveManeuver(input.maneuver, input.maneuverSelection);
  const { mechanics } = declaration;
  const posturePenalty = ['prone', 'lying', 'crawling'].includes(input.posture)
    ? -3
    : ['kneeling', 'sitting'].includes(input.posture)
      ? -2
      : 0;
  const defensePenalty = posturePenalty + (stunned ? -4 : 0) + (mechanics.defense?.penalty ?? 0);
  const incapacity = unconscious ? 'Unconscious or asleep: no active defenses' : null;
  const notes: string[] = [];
  if (lowHp) notes.push('HP below one-third: halve Move and Dodge');
  if (lowFp) notes.push('FP below one-third: halve Move, Dodge, and ST for direct rolls');
  if (poolDivisor > 1)
    notes.push('Round pool reductions up after encumbrance; add DB and roll modifiers afterward');
  if (posturePenalty) notes.push(`${input.posture}: ${posturePenalty} to defenses`);
  if (stunned) notes.push('Stunned: choose Do Nothing; −4 to defenses and no retreat');
  if (incapacity) notes.push(incapacity);
  if (mechanics.defense?.unavailable?.length === 3)
    notes.push(`${declaration.label}: no active defenses`);
  else if (mechanics.defense?.unavailable?.length)
    notes.push(`${declaration.label}: ${mechanics.defense.unavailable.join(', ')} unavailable`);
  if (mechanics.movement?.forwardOnly) notes.push('Movement is forward only');
  if (mechanics.defense?.retreat === false) notes.push('No retreat');
  if (mechanics.defense?.bonus) {
    const { kind, amount } = mechanics.defense.bonus;
    notes.push(`${declaration.label}: ${amount > 0 ? '+' : ''}${amount} ${kind}`);
  }
  if (declaration.variant === 'double' && declaration.key === 'all_out_defense')
    notes.push(
      'After a failed defense, resolve one different legal defense against the same attack.',
    );

  function reason(kind: DefenseKind, context?: DefenseUse): string | null {
    if (incapacity) return incapacity;
    if (input.maneuverWithheld) return 'This maneuver is unavailable to you.';
    if (declaration.kind === 'clear')
      return 'No maneuver is tracked. Declare your next maneuver to roll a defense.';
    if (mechanics.defense?.unavailable?.includes(kind)) {
      if (mechanics.defense.unavailable.length === 3)
        return `${declaration.label}: no active defenses`;
      return `${declaration.label}: ${kind[0]?.toUpperCase()}${kind.slice(1)} unavailable`;
    }
    if (kind === 'dodge' && input.restrictedFirearmDodge) {
      if (context?.againstFirearm === undefined)
        return 'Confirm whether this attack is from a firearm (B577).';
      if (context.againstFirearm && context.firearmDodgeDeclared !== true)
        return context.firearmDodgeDeclared === false
          ? 'No qualifying firearm Dodge was declared at the table (B577).'
          : 'Confirm the firearm Dodge declaration at the table (B577).';
    }
    if (kind !== 'dodge' && mechanics.defense?.source === 'table')
      return 'Resolve the defending source at the table.';
    const source = mechanics.defense?.source;
    if (kind === 'dodge' && source === 'committed_attack') {
      if (context?.usedKick) return 'Cannot Dodge after kicking with Committed Attack.';
      if (context?.usedKick === undefined)
        return 'Confirm that Committed Attack did not use a kick.';
    }
    if (kind === 'dodge' && source === 'expanded_move_and_attack') {
      if (context?.usedNonArm)
        return 'Cannot Dodge after attacking with a body part other than an arm.';
      if (context?.usedNonArm === undefined)
        return 'Confirm whether a body part other than an arm was used to attack.';
    }
    if (
      (kind !== 'dodge' &&
        (source === 'not_attacking_source' ||
          source === 'committed_attack' ||
          source === 'expanded_move_and_attack')) ||
      (kind === 'parry' && source === 'parry_not_attacking_source')
    ) {
      if (context?.usedToAttack === true) return 'The attacking weapon or limb cannot defend.';
      if (context?.usedToAttack === undefined)
        return 'Confirm that this weapon or limb did not attack.';
    }
    if (
      kind === 'parry' &&
      context?.unbalanced &&
      mechanics.attack?.mode !== 'none' &&
      declaration.kind !== 'untracked'
    ) {
      if (context.usedToAttack === true) return 'This unbalanced weapon already attacked.';
      if (context.usedToAttack === undefined)
        return 'Confirm that this unbalanced weapon did not attack.';
    }
    return null;
  }

  return {
    lowHp,
    lowFp,
    poolDivisor,
    stunned,
    unconscious,
    declaration,
    notes,
    canRetreat: !unconscious && !stunned && mechanics.defense?.retreat !== false,
    defense(kind: DefenseKind, score: number, rollBonus = 0, context?: DefenseUse): number | null {
      if (reason(kind, context)) return null;
      const poolScore =
        kind === 'dodge' && poolDivisor > 1 ? Math.ceil(score / poolDivisor) : score;
      const bonus = mechanics.defense?.bonus;
      return poolScore + rollBonus + defensePenalty + (bonus?.kind === kind ? bonus.amount : 0);
    },
    reason,
    contestStrength(st: number) {
      return lowFp ? Math.ceil(st / 2) : st;
    },
    movement(score: number) {
      let move = score > 0 && poolDivisor > 1 ? Math.ceil(score / poolDivisor) : score;
      if (input.posture === 'sitting' || stunned || unconscious) return 0;
      if (input.posture === 'prone' || input.posture === 'lying') move = Math.min(move, 1);
      if (input.posture === 'kneeling' || input.posture === 'crawling')
        move = move > 0 ? Math.max(1, Math.floor(move / 3)) : 0;
      if (input.posture === 'crouching')
        move = move > 0 ? Math.max(1, Math.floor((move * 2) / 3)) : 0;
      switch (mechanics.movement?.allowance) {
        case 'none':
          return 0;
        case 'half':
          return Math.ceil(move / 2); // B386 tactical exception to B9
        case 'step':
        case 'two_steps':
          return move > 0
            ? Math.ceil(move / 10) * (mechanics.movement.allowance === 'two_steps' ? 2 : 1)
            : 0;
        default:
          return move;
      }
    },
    attack({ ranged, bulk }: ManeuverAttackContext): {
      readonly reason?: string;
      readonly skillBonus?: number;
      readonly skillCap?: number;
      readonly preventsAim?: boolean;
      readonly damageRule?: NonNullable<ManeuverMechanics['attack']>['swingThrustBonus'];
    } {
      if (unconscious) return { reason: 'Unconscious or asleep: no attack.' };
      if (stunned) return { reason: 'Stunned: choose Do Nothing.' };
      if (input.maneuverWithheld) return { reason: 'This maneuver is unavailable to you.' };
      const rule = mechanics.attack;
      switch (rule?.mode) {
        case 'none':
          return { reason: `${declaration.label}: no attack.` };
        case 'table':
          return {
            reason:
              declaration.kind === 'legacy' && declaration.key === 'all_out_attack'
                ? 'Choose an All-Out Attack variant to calculate the attack.'
                : 'Resolve this maneuver’s attack at the table.',
          };
        case 'melee':
          if (ranged) return { reason: 'This variant requires a melee attack.' };
          break;
        case 'ranged':
          if (!ranged) return { reason: 'This variant requires a ranged attack.' };
          break;
        case 'move_and_attack': {
          const damageRule = rule.swingThrustBonus;
          const adjustment = rule.skillBonus ?? 0;
          const damage = damageRule ? { damageRule } : {};
          if (!ranged) return { skillBonus: -4 + adjustment, skillCap: 9, ...damage };
          if (bulk == null)
            return { reason: 'Enter the weapon’s Bulk for Move and Attack.', preventsAim: true };
          return { skillBonus: Math.min(-2, bulk) + adjustment, preventsAim: true, ...damage };
        }
      }
      return {
        ...(rule?.skillBonus ? { skillBonus: rule.skillBonus } : {}),
        ...(rule?.swingThrustBonus ? { damageRule: rule.swingThrustBonus } : {}),
      };
    },
  };
}
