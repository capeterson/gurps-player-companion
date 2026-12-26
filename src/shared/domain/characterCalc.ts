/**
 * GURPS 4e character math: derived stats and the point ledger.
 *
 * Every value here is reproducible from the character's mutable inputs
 * (base attrs, secondary mods, temporary mods, traits, skills) — there
 * is no persisted derived state.  The server stores inputs only; this
 * module renders them into derived values consistently.
 *
 * Reference: Basic Set p. 14-16 (attribute cost tables), p. 17
 * (secondary modifications).
 */

import {
  ATTRIBUTE_BASE,
  PRIMARY_ATTRIBUTES,
  PRIMARY_COST_PER_LEVEL,
  SECONDARY_COST_PER_LEVEL,
  SPEED_COST_PER_QUARTER,
} from '../constants/attributes.ts';
import { damageForSt, formatDamageDice } from '../constants/damage.ts';
import {
  ADVANTAGE_KINDS,
  DISADVANTAGE_KINDS,
  LANGUAGE_TRAIT_KINDS,
  QUIRK_KINDS,
  type TraitKind,
} from '../constants/traits.ts';
import { TEMP_STAT_AXES, type TempEffect, type TempStatAxis } from '../schemas/character.ts';

export interface CharacterAttrs {
  readonly st: number;
  readonly dx: number;
  readonly iq: number;
  readonly ht: number;

  readonly hpMod: number;
  readonly willMod: number;
  readonly perMod: number;
  readonly fpMod: number;
  readonly speedQuarterMod: number;
  readonly moveMod: number;

  readonly tempEffects: readonly TempEffect[];

  /**
   * Defense / DR / fright-check modifiers contributed by trait & skill
   * effects (see domain/traitEffects.ts). These are NOT user-edited
   * like `tempEffects` above — they're derived from the character's
   * attached library traits and default to 0 when no effects apply.
   */
  readonly dodgeMod: number;
  readonly parryMod: number;
  readonly blockMod: number;
  readonly drMod: number;
  readonly frightCheckMod: number;
  /** Flat adds to final ST-based damage, after temporary ST is applied. */
  readonly damageThrustMod?: number;
  readonly damageSwingMod?: number;
}

/**
 * Sum every temporary effect's per-axis modifiers into one totals
 * record. Pure, unclamped: bounds are enforced only at validation
 * time (`tempEffectsField`'s `superRefine`), not here -- a reducer
 * that silently clamped would hide a data problem instead of letting
 * the write boundary reject it.  Missing axes default to 0 so callers
 * can always index every axis unconditionally.
 */
export function sumTempMods(effects: readonly TempEffect[]): Record<TempStatAxis, number> {
  const totals = Object.fromEntries(TEMP_STAT_AXES.map((axis) => [axis, 0])) as Record<
    TempStatAxis,
    number
  >;
  for (const effect of effects) {
    for (const axis of TEMP_STAT_AXES) {
      const v = effect.mods[axis];
      if (v === undefined) continue;
      totals[axis] += v;
    }
  }
  return totals;
}

export interface CharacterTraitInput {
  readonly kind: TraitKind;
  readonly points: number;
  /** Campaign-required: left out of the disadvantage limit, still paid for. */
  readonly disadvantageLimitExempt?: boolean | undefined;
}

export interface CharacterSkillInput {
  readonly points: number;
}

/** One `character_languages` row's contribution to the point ledger. */
export interface CharacterLanguageInput {
  readonly points: number;
}

/** One `character_techniques` row's contribution to the point ledger. */
export interface CharacterTechniqueInput {
  readonly points: number;
}

/** One `character_spells` row's contribution to the point ledger. */
export interface CharacterSpellInput {
  readonly points: number;
}

export interface DerivedStats {
  readonly effectiveSt: number;
  readonly effectiveDx: number;
  readonly effectiveIq: number;
  readonly effectiveHt: number;
  /** From base ST (not effectiveSt) + hpMod + temporary HP effects. */
  readonly hp: number;
  readonly will: number;
  readonly per: number;
  /** From base HT (not effectiveHt) + fpMod + temporary FP effects. */
  readonly fp: number;
  readonly basicSpeedQuarters: number;
  readonly basicSpeed: number;
  readonly basicMove: number;
  readonly dodge: number;
  readonly basicLift: number;
  /** Basic thrust damage from ST, e.g. "1d-2" (B16). */
  readonly thrust: string;
  /** Basic swing damage from ST, e.g. "1d" (B16). */
  readonly swing: string;
  /** Active dodge before encumbrance penalty, including dodgeMod from effects. */
  readonly dodgeBase: number;
  /** Per-weapon parry depends on weapon skill, but the +N from traits is global. */
  readonly parryMod: number;
  /** Per-shield block depends on Shield skill; the +N from traits is global. */
  readonly blockMod: number;
  /** Unscoped innate DR; location-specific effects remain in the resolved effect list. */
  readonly traitDr: number;
  /** Aggregate fright-check bonus from traits (Combat Reflexes, etc.). */
  readonly frightCheckMod: number;
}

export function computeDerived(attrs: CharacterAttrs): DerivedStats {
  const t = sumTempMods(attrs.tempEffects);
  const effectiveSt = attrs.st + t.st;
  const effectiveDx = attrs.dx + t.dx;
  const effectiveIq = attrs.iq + t.iq;
  const effectiveHt = attrs.ht + t.ht;

  // HP and FP are derived from BASE ST/HT, not effective (temp-boosted)
  // ST/HT. Canonical temporary attribute boosts (e.g. Might/Vigor spells,
  // M37) explicitly do NOT change HP or FP maxima -- only effects on the
  // dedicated HP/FP axes do that. Temp ST still drives
  // Basic Lift, thrust/swing damage, and effectiveSt itself (exactly
  // what a Might-type boost is meant to affect).
  const hp = attrs.st + attrs.hpMod + t.hp;
  const will = effectiveIq + attrs.willMod + t.will;
  const per = effectiveIq + attrs.perMod + t.per;
  const fp = attrs.ht + attrs.fpMod + t.fp;

  const basicSpeedQuarters = effectiveDx + effectiveHt + attrs.speedQuarterMod + t.speedQuarter;
  const basicSpeed = basicSpeedQuarters / 4;
  const basicMove = Math.floor(basicSpeed) + attrs.moveMod + t.move;
  // Dodge base = floor(BasicSpeed) + 3 + trait-supplied dodgeMod. The
  // `dodge` field stays as an alias for dodgeBase so existing UI keeps
  // working; encumbrance penalty is still applied separately downstream.
  const dodgeBase = Math.floor(basicSpeed) + 3 + attrs.dodgeMod;
  const dodge = dodgeBase;
  // Basic Lift = ST²/5; round to the nearest whole number once BL
  // reaches 10 (B15).  Below 10 the fraction is kept as printed.
  const rawBasicLift = (effectiveSt * effectiveSt) / 5;
  const basicLift = rawBasicLift >= 10 ? Math.round(rawBasicLift) : rawBasicLift;
  const damage = damageForSt(effectiveSt);

  return {
    effectiveSt,
    effectiveDx,
    effectiveIq,
    effectiveHt,
    hp,
    will,
    per,
    fp,
    basicSpeedQuarters,
    basicSpeed,
    basicMove,
    dodge,
    dodgeBase,
    basicLift,
    thrust: formatDamageDice({
      ...damage.thrust,
      adds: damage.thrust.adds + (attrs.damageThrustMod ?? 0),
    }),
    swing: formatDamageDice({
      ...damage.swing,
      adds: damage.swing.adds + (attrs.damageSwingMod ?? 0),
    }),
    parryMod: attrs.parryMod,
    blockMod: attrs.blockMod,
    traitDr: attrs.drMod,
    frightCheckMod: attrs.frightCheckMod,
  };
}

export interface PointBreakdown {
  readonly race?: number;
  readonly attributes: number;
  readonly secondary: number;
  readonly advantages: number;
  readonly disadvantages: number;
  readonly quirks: number;
  /** `character_languages` rows (plus legacy `kind='language'` traits). */
  readonly languages: number;
  readonly skills: number;
  /** `character_spells` rows — their own bucket, not lumped with skills. */
  readonly spells: number;
  /** `character_techniques` rows — bought up from a default skill. */
  readonly techniques: number;
  readonly total: number;
  /**
   * `campaign.pointTarget - total`. Positive = points still to spend,
   * negative = over budget. 0 when the campaign sets no target (or the
   * character is campaignless) — there is nothing to be unspent against.
   * Derived for display; never persisted.
   */
  readonly unspent: number;
}

/**
 * Point cost of base attributes (excluding temporary boosts, which never
 * count toward point cost).
 */
export function computeAttributePoints(attrs: CharacterAttrs): number {
  let total = 0;
  for (const attr of PRIMARY_ATTRIBUTES) {
    const value = attrs[attr.toLowerCase() as 'st' | 'dx' | 'iq' | 'ht'];
    total += (value - ATTRIBUTE_BASE) * PRIMARY_COST_PER_LEVEL[attr];
  }
  return total;
}

export function computeSecondaryPoints(attrs: CharacterAttrs): number {
  return (
    attrs.hpMod * SECONDARY_COST_PER_LEVEL.hp +
    attrs.willMod * SECONDARY_COST_PER_LEVEL.will +
    attrs.perMod * SECONDARY_COST_PER_LEVEL.per +
    attrs.fpMod * SECONDARY_COST_PER_LEVEL.fp +
    attrs.speedQuarterMod * SPEED_COST_PER_QUARTER +
    attrs.moveMod * SECONDARY_COST_PER_LEVEL.move
  );
}

/** Points counted against the disadvantage and quirk limits, as positive totals. */
export interface CapUsage {
  readonly disadvantages: number;
  readonly quirks: number;
}

/**
 * Every negative personal purchase counts on its own: low attributes, lowered
 * secondary characteristics, disadvantages and language deficits (B11, B120).
 * Positive purchases never offset them. Quirks have their own limit (B162).
 * Racial costs are exempt (B11): pass personal scores and owned entries only.
 * Campaign-required disadvantages are exempt where marked (B11, B120).
 */
export function computeCapUsage(
  attrs: CharacterAttrs,
  traits: readonly CharacterTraitInput[],
  languages: readonly CharacterLanguageInput[] = [],
): CapUsage {
  let disadvantages = 0;
  let quirks = 0;
  const count = (points: number) => {
    if (points < 0) disadvantages -= points;
  };
  for (const attr of PRIMARY_ATTRIBUTES) {
    const value = attrs[attr.toLowerCase() as 'st' | 'dx' | 'iq' | 'ht'];
    count((value - ATTRIBUTE_BASE) * PRIMARY_COST_PER_LEVEL[attr]);
  }
  count(attrs.hpMod * SECONDARY_COST_PER_LEVEL.hp);
  count(attrs.willMod * SECONDARY_COST_PER_LEVEL.will);
  count(attrs.perMod * SECONDARY_COST_PER_LEVEL.per);
  count(attrs.fpMod * SECONDARY_COST_PER_LEVEL.fp);
  count(attrs.speedQuarterMod * SPEED_COST_PER_QUARTER);
  count(attrs.moveMod * SECONDARY_COST_PER_LEVEL.move);
  for (const t of traits) {
    if (!QUIRK_KINDS.has(t.kind)) {
      if (!t.disadvantageLimitExempt) count(t.points);
    } else if (t.points < 0) quirks -= t.points;
  }
  for (const language of languages) count(language.points);
  return { disadvantages, quirks };
}

export function computePointBreakdown(
  attrs: CharacterAttrs,
  traits: readonly CharacterTraitInput[],
  skills: readonly CharacterSkillInput[],
  languages: readonly CharacterLanguageInput[] = [],
  techniques: readonly CharacterTechniqueInput[] = [],
  spells: readonly CharacterSpellInput[] = [],
  campaignPointTarget: number | null = null,
  racePoints = 0,
): PointBreakdown {
  const attributes = computeAttributePoints(attrs);
  const secondary = computeSecondaryPoints(attrs);

  let advantages = 0;
  let disadvantages = 0;
  let quirks = 0;
  // Legacy `kind='language'` trait rows bill to the languages bucket, not
  // advantages -- see LANGUAGE_TRAIT_KINDS.
  let languageTraitPoints = 0;
  for (const t of traits) {
    if (LANGUAGE_TRAIT_KINDS.has(t.kind)) languageTraitPoints += t.points;
    else if (ADVANTAGE_KINDS.has(t.kind)) advantages += t.points;
    else if (DISADVANTAGE_KINDS.has(t.kind)) disadvantages += t.points;
    else if (QUIRK_KINDS.has(t.kind)) quirks += t.points;
  }

  const skillPoints = skills.reduce((sum, s) => sum + s.points, 0);
  const languagePoints = languageTraitPoints + languages.reduce((sum, l) => sum + l.points, 0);
  const techniquePoints = techniques.reduce((sum, t) => sum + t.points, 0);
  const spellPoints = spells.reduce((sum, sp) => sum + sp.points, 0);

  const total =
    attributes +
    secondary +
    advantages +
    disadvantages +
    quirks +
    languagePoints +
    skillPoints +
    spellPoints +
    techniquePoints +
    racePoints;

  return {
    ...(racePoints ? { race: racePoints } : {}),
    attributes,
    secondary,
    advantages,
    disadvantages,
    quirks,
    languages: languagePoints,
    skills: skillPoints,
    spells: spellPoints,
    techniques: techniquePoints,
    total,
    unspent: campaignPointTarget === null ? 0 : campaignPointTarget - total,
  };
}
