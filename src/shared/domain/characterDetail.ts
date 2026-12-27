import type { ActiveEffectInstance } from '../schemas/activeEffects.ts';
import type { PricingResolution } from '../schemas/calculation.ts';
import { type CharacterRace, HUMAN_RACE } from '../schemas/race.ts';
import { resolveActiveEffects } from './activeEffects.ts';
import {
  type ArmorLayerMessage,
  armorLayerAffectsDx,
  armorLayerMessage,
  armorLayerStacks,
} from './armorDr.ts';
import { projectCampaignRulesForEvaluation } from './campaignRules.ts';
import { inventoryAvailability } from './inventoryAvailability.ts';
import { racialProfile } from './race.ts';
import { sameRule } from './ruleText.ts';
import {
  type Declared,
  type SituationGroups,
  type SituationState,
  evaluateRules,
  listSituations,
  ruleSituations,
  situationGroups,
  situationState,
} from './situations.ts';
import { actionTarget, benefitUnlocked } from './skillProcedures.ts';
import type { ResolvedEffect } from './traitEffects.ts';
/**
 * Build the full CharacterDetail response shape from raw row data.
 *
 * Lives in `shared/` (not `server/`) because the local-first client
 * also has to derive CharacterDetail from Dexie rows -- per
 * useLiveQuery the UI reads raw rows + computes derived stats /
 * points / warnings on the fly.  Keeping a single builder means the
 * server's `/characters/{id}` HTTP response and the client's
 * `useCharacterDetail` hook can never disagree about derived values.
 *
 * The builder accepts ISO strings OR Date instances for the
 * `createdAt` / `updatedAt` fields so it works in both Bun (Date) and
 * the browser (Dexie returns ISO strings).
 */

import type { ManaLevel } from '../constants/magic.ts';
import type { SpellDifficulty } from '../constants/skills.ts';
import { type CampaignHouseRules, campaignHouseRules } from '../schemas/campaign.ts';
import type { CharacterDetail, ResolvedEffectOut, TempEffect } from '../schemas/character.ts';
import type { CombatStateOut } from '../schemas/combat.ts';
import type { TraitEffect } from '../schemas/effects.ts';
import type { ItemTechLevel } from '../schemas/equipmentRatings.ts';
import { type InventoryItemOut, armorData, weaponData } from '../schemas/inventory.ts';
import type { LanguageOut } from '../schemas/language.ts';
import type { LibraryMechanics } from '../schemas/libraryMechanics.ts';
import { libraryMechanics } from '../schemas/libraryMechanics.ts';
import type { SkillDefaults, SkillOut } from '../schemas/skill.ts';
import type { SpellOut } from '../schemas/spell.ts';
import type { SpellClasses } from '../schemas/spellClasses.ts';
import type { TechniqueDifficulty, TechniqueOut } from '../schemas/technique.ts';
import type { TraitModifier, TraitOut } from '../schemas/trait.ts';
import {
  type CharacterAttrs,
  type CharacterLanguageInput,
  type CharacterSkillInput,
  type CharacterSpellInput,
  type CharacterTechniqueInput,
  type CharacterTraitInput,
  computeCapUsage,
  computeDerived,
  computePointBreakdown,
} from './characterCalc.ts';
import { type InventoryItemRow, computeEncumbrance, computeWeights } from './encumbrance.ts';
import { type ItemEnchantmentResolution, resolveItemEnchantments } from './itemEnchantments.ts';
import {
  attributeLevelFor,
  computeSkillLevel,
  defaultSituations,
  resolveSkillLevels,
  unresolvedDefaultConditionMessages,
} from './skillCalc.ts';
import { evaluateSkillPrerequisite, failedPrerequisiteMessages } from './skillRules.ts';
import {
  computeSpellLevel,
  effectiveCastingCost,
  effectiveMaintenanceCost,
  mageryLevel,
  manaSkillModifier,
} from './spellCalc.ts';
import { computeTechniqueLevel, resolveDefaultSkillLevel } from './techniqueCalc.ts';
import {
  applyEffectsToAttrs,
  resolveEffects,
  resolveWeaponEffectMatches,
  skillBonusFor,
} from './traitEffects.ts';
import { type CampaignCaps, evaluateWarnings } from './warnings.ts';
import { normalizeWeaponData } from './weaponModes.ts';

/**
 * Minimal row shape the builder needs.  Both server (Drizzle) rows
 * and client (Dexie) rows satisfy this -- the difference is that
 * server rows have `Date` for timestamps and the bigserial as a
 * `number | bigint` for revision; client rows already store ISO
 * strings + plain numbers.  The builder normalizes both.
 */
export interface CharacterDetailInputCharacter {
  portraitAssetId?: string | null | undefined;
  id: string;
  ownerId: string;
  campaignId: string | null;
  maneuverAssignment?: number;
  name: string;
  height: string | null;
  weight: string | null;
  age: number | null;
  birthdate: string | null;
  appearance: string | null;
  st: number;
  dx: number;
  iq: number;
  ht: number;
  earnedPoints?: number;
  hpMod: number;
  willMod: number;
  perMod: number;
  fpMod: number;
  speedQuarterMod: number;
  moveMod: number;
  /** Optional: stale local Dexie rows and pre-migration server rows
   * may lack this column; adapters default it to `[]`. */
  tempEffects?: TempEffect[];
  race?: CharacterRace | undefined;
  activeEffects?: ActiveEffectInstance[];
  dismissedWarnings: string[];
  /** Optional — defaults to []. Pre-Phase-2 rows may not have this field. */
  activeConditionGroups?: string[];
  createdAt: Date | string;
  updatedAt: Date | string;
  revision: number | bigint;
}

export interface CharacterDetailInputTrait {
  id: string;
  characterId: string;
  kind: 'advantage' | 'disadvantage' | 'perk' | 'quirk' | 'language' | 'cultural_familiarity';
  name: string;
  points: number;
  level: number | null;
  /** Selected library variant name, or null for the base form. */
  variantName?: string | null;
  notes: string | null;
  modifiers: unknown[] | null;
  pricingResolution?: PricingResolution | null | undefined;
  libraryTraitId: string | null;
  libraryMechanics?: LibraryMechanics | null;
  customEffects?: TraitEffect[];
  disadvantageLimitExempt?: boolean | undefined;
  /**
   * Effect declarations from the matching library_trait row, joined by
   * libraryTraitId at fetch time.  Empty array if the trait has no
   * library reference or the library entry has no declared effects.
   */
  libraryEffects?: TraitEffect[];
  createdAt: Date | string;
  updatedAt: Date | string;
}

export interface CharacterDetailInputSkill {
  id: string;
  characterId: string;
  name: string;
  attribute: 'ST' | 'DX' | 'IQ' | 'HT' | 'Will' | 'Per' | 'Other';
  difficulty: 'E' | 'A' | 'H' | 'VH';
  points: number;
  techLevel: number | null;
  specialization: string | null;
  notes: string | null;
  librarySkillId: string | null;
  libraryMechanics?: LibraryMechanics | null;
  defaults?: SkillDefaults;
  /** Library skill effects, joined by librarySkillId.  Defaults to []. */
  libraryEffects?: TraitEffect[];
  createdAt: Date | string;
  updatedAt: Date | string;
}

export interface CharacterDetailInputInventory {
  id: string;
  characterId: string;
  name: string;
  quantity: number;
  weightLbs: number | string;
  cost: number | string;
  techLevel?: ItemTechLevel | null | undefined;
  superscience?: boolean | undefined;
  legalityClass?: number | null | undefined;
  notes: string | null;
  parentId: string | null;
  externalLocation: string | null;
  worn: boolean;
  equipped: boolean;
  isContainer: boolean;
  hideawayCapacityLbs: number | string;
  weightReductionPercent: number;
  isArmor: boolean;
  armor: unknown | null;
  weaponData: unknown | null;
  powerstoneData: unknown | null;
  magicItemData: unknown | null;
  enchantments: unknown | null;
  libraryItemId: string | null;
  splitFromId?: string | null | undefined;
  pricingResolution?: PricingResolution | null | undefined;
  createdAt: Date | string;
  updatedAt: Date | string;
}

export interface CharacterDetailInputSpell {
  id: string;
  characterId: string;
  name: string;
  college: string | null;
  spellClasses?: SpellClasses | null | undefined;
  resistedBy?: string | null | undefined;
  /** Optional: local rows synced before the column existed lack it;
   * `buildSpellOut` defaults missing values to 'H'. */
  difficulty?: SpellDifficulty;
  points: number;
  baseEnergyCost: number;
  maintenanceCost: number | null;
  castingTime: string | null;
  duration: string | null;
  prerequisites: string | null;
  notes: string | null;
  librarySpellId: string | null;
  createdAt: Date | string;
  updatedAt: Date | string;
}

export interface CharacterDetailInputLanguage {
  id: string;
  characterId: string;
  name: string;
  spokenFluency: 'none' | 'broken' | 'accented' | 'native' | 'n/a';
  writtenFluency: 'none' | 'broken' | 'accented' | 'native' | 'n/a';
  points: number;
  notes: string | null;
  libraryLanguageId: string | null;
  createdAt: Date | string;
  updatedAt: Date | string;
}

export interface CharacterDetailInputTechnique {
  id: string;
  characterId: string;
  name: string;
  defaultSkillName: string;
  difficulty: TechniqueDifficulty;
  points: number;
  defaultModifier: number;
  maxLevel: number | null;
  notes: string | null;
  libraryTechniqueId: string | null;
  createdAt: Date | string;
  updatedAt: Date | string;
}

export interface CharacterDetailInputCombat {
  id: string;
  characterId: string;
  currentHp: number;
  currentFp: number;
  conditions: string[];
  maneuver: string | null;
  maneuverSelection?: CombatStateOut['maneuverSelection'];
  maneuverWithheld?: boolean | undefined;
  posture: 'standing' | 'prone' | 'kneeling' | 'crawling' | 'sitting' | 'crouching' | 'lying';
  createdAt: Date | string;
  updatedAt: Date | string;
}

export interface CharacterDetailInputCampaign {
  /** Timed effects require explicit campaign opt-in. Situations never do. */
  experimentalActiveEffects?: boolean;
  skillPrerequisitePolicy?: 'block' | 'warn';
  houseRules?: CampaignHouseRules;
  pointTarget: number | null;
  disadvantageCap: number | null;
  quirkCap: number | null;
  /** Optional: rows from before the mana column default to 'normal'. */
  manaLevel?: ManaLevel | null;
  /** Optional: rows from before the campaign tech-level column exist. */
  techLevel?: number | null;
  /** Optional on older campaign rows, which still use Legality Class. */
  enforceLegalityClass?: boolean;
}

export interface CharacterDetailInput {
  now?: number;
  /** Only the local sheet needs presentation links; keep them out of wire responses. */
  linkWarningItems?: boolean;
  readonly character: CharacterDetailInputCharacter;
  readonly traits: readonly CharacterDetailInputTrait[];
  readonly skills: readonly CharacterDetailInputSkill[];
  readonly spells: readonly CharacterDetailInputSpell[];
  readonly languages: readonly CharacterDetailInputLanguage[];
  readonly techniques: readonly CharacterDetailInputTechnique[];
  readonly inventory: readonly CharacterDetailInputInventory[];
  readonly combat: CharacterDetailInputCombat | null;
  readonly campaign: CharacterDetailInputCampaign | null;
}

/** A snapshot is read several times in one build, and a sheet is built for each situation. */
const parsedMechanics = new WeakMap<object, ReturnType<typeof libraryMechanics.safeParse>>();
function mechanicsOf(snapshot: unknown) {
  if (snapshot === null || typeof snapshot !== 'object')
    return libraryMechanics.safeParse(snapshot);
  const known = parsedMechanics.get(snapshot) ?? libraryMechanics.safeParse(snapshot);
  parsedMechanics.set(snapshot, known);
  return known;
}

function toIso(d: Date | string): string {
  return d instanceof Date ? d.toISOString() : d;
}

function characterAttrsFromRow(c: CharacterDetailInputCharacter): CharacterAttrs {
  return {
    st: c.st,
    dx: c.dx,
    iq: c.iq,
    ht: c.ht,
    hpMod: c.hpMod,
    willMod: c.willMod,
    perMod: c.perMod,
    fpMod: c.fpMod,
    speedQuarterMod: c.speedQuarterMod,
    moveMod: c.moveMod,
    tempEffects: c.tempEffects ?? [],
    // Trait-effect deltas; resolveEffects + applyEffectsToAttrs populate
    // these in buildCharacterDetail before computeDerived runs.
    dodgeMod: 0,
    parryMod: 0,
    blockMod: 0,
    drMod: 0,
    frightCheckMod: 0,
  };
}

function inventoryRowFor(
  i: CharacterDetailInputInventory,
  enchantments?: ItemEnchantmentResolution,
  mana: ManaLevel = 'normal',
): InventoryItemRow {
  return {
    id: i.id,
    parentId: i.parentId,
    weightLbs: Number(i.weightLbs),
    quantity: i.quantity,
    worn: i.worn,
    equipped: i.equipped,
    isArmor: i.isArmor,
    weaponData: i.weaponData as InventoryItemOut['weaponData'],
    externalLocation: i.externalLocation,
    isContainer: i.isContainer,
    hideawayCapacityLbs: mana === 'none' ? 0 : Number(i.hideawayCapacityLbs),
    weightReductionPercent: enchantments?.weightReductionPercent ?? i.weightReductionPercent,
  };
}

export function buildTraitOut(trait: CharacterDetailInputTrait): TraitOut {
  return {
    id: trait.id,
    characterId: trait.characterId,
    kind: trait.kind,
    name: trait.name,
    points: trait.points,
    level: trait.level,
    variantName: trait.variantName ?? null,
    notes: trait.notes,
    modifiers: (trait.modifiers ?? []) as TraitModifier[],
    pricingResolution: trait.pricingResolution ?? null,
    libraryTraitId: trait.libraryTraitId,
    libraryMechanics: trait.libraryMechanics ?? null,
    customEffects: trait.customEffects ?? [],
    disadvantageLimitExempt: trait.disadvantageLimitExempt ?? false,
    createdAt: toIso(trait.createdAt),
    updatedAt: toIso(trait.updatedAt),
  };
}

export function buildLanguageOut(language: CharacterDetailInputLanguage): LanguageOut {
  return {
    id: language.id,
    characterId: language.characterId,
    name: language.name,
    spokenFluency: language.spokenFluency,
    writtenFluency: language.writtenFluency,
    points: language.points,
    notes: language.notes,
    libraryLanguageId: language.libraryLanguageId,
    createdAt: toIso(language.createdAt),
    updatedAt: toIso(language.updatedAt),
  };
}

/**
 * `defaultSkillLevel` comes from resolving `defaultSkillName` against the
 * character's already-computed skill levels (see `resolveDefaultSkillLevel`);
 * pass null when the skill isn't on the sheet, which is what makes the
 * technique's own `level` null.
 */
export function buildTechniqueOut(
  technique: CharacterDetailInputTechnique,
  defaultSkillLevel: number | null,
): TechniqueOut {
  return {
    id: technique.id,
    characterId: technique.characterId,
    name: technique.name,
    defaultSkillName: technique.defaultSkillName,
    difficulty: technique.difficulty,
    points: technique.points,
    defaultModifier: technique.defaultModifier,
    maxLevel: technique.maxLevel,
    notes: technique.notes,
    libraryTechniqueId: technique.libraryTechniqueId,
    defaultSkillLevel,
    level: computeTechniqueLevel(
      technique.points,
      defaultSkillLevel,
      technique.difficulty,
      technique.maxLevel,
      technique.defaultModifier,
    ),
    createdAt: toIso(technique.createdAt),
    updatedAt: toIso(technique.updatedAt),
  };
}

export function buildCombatStateOut(state: CharacterDetailInputCombat): CombatStateOut {
  return {
    id: state.id,
    characterId: state.characterId,
    currentHp: state.currentHp,
    currentFp: state.currentFp,
    conditions: state.conditions,
    maneuver: state.maneuver,
    maneuverSelection: state.maneuverSelection ?? null,
    ...(state.maneuverWithheld ? { maneuverWithheld: true } : {}),
    posture: state.posture,
    createdAt: toIso(state.createdAt),
    updatedAt: toIso(state.updatedAt),
  };
}

export function buildSkillOut(
  skill: CharacterDetailInputSkill,
  derived: ReturnType<typeof computeDerived>,
  skillBonus = 0,
  level = computeSkillLevel(
    skill.attribute,
    skill.difficulty,
    skill.points,
    derived,
    skill.defaults,
  ),
): SkillOut {
  const mechanics = mechanicsOf(skill.libraryMechanics);
  return {
    id: skill.id,
    characterId: skill.characterId,
    name: skill.name,
    attribute: skill.attribute,
    difficulty: skill.difficulty,
    points: skill.points,
    techLevel: skill.techLevel,
    specialization: skill.specialization,
    notes: skill.notes,
    librarySkillId: skill.librarySkillId,
    libraryMechanics: mechanics.success ? mechanics.data : (skill.libraryMechanics ?? null),
    defaults: skill.defaults ?? null,
    ...(mechanics.success && mechanics.data.skillRules?.procedures
      ? { procedures: mechanics.data.skillRules.procedures }
      : {}),
    level,
    // No usable declared default means there is no bonus target to apply against.
    effectiveLevel: level === null ? null : level + skillBonus,
    createdAt: toIso(skill.createdAt),
    updatedAt: toIso(skill.updatedAt),
  };
}

export function buildInventoryItemOut(
  item: CharacterDetailInputInventory,
  perItemEffective: Map<string, number>,
  enchantmentResolution?: ItemEnchantmentResolution,
): InventoryItemOut {
  const baseArmor = item.armor == null ? null : armorData.parse(item.armor);
  const baseWeaponData =
    item.weaponData == null ? null : normalizeWeaponData(weaponData.parse(item.weaponData));
  const resolved =
    enchantmentResolution ??
    resolveItemEnchantments({
      ...item,
      armor: baseArmor,
      weaponData: baseWeaponData,
      weightReductionPercent: item.weightReductionPercent,
      enchantments: (item.enchantments as InventoryItemOut['enchantments']) ?? [],
    });
  return {
    id: item.id,
    characterId: item.characterId,
    name: item.name,
    quantity: item.quantity,
    weightLbs: Number(item.weightLbs),
    cost: Number(item.cost),
    techLevel: item.techLevel ?? null,
    superscience: item.superscience ?? false,
    legalityClass: item.legalityClass ?? null,
    notes: item.notes,
    parentId: item.parentId,
    externalLocation: item.externalLocation,
    worn: item.worn,
    equipped: item.equipped,
    isContainer: item.isContainer,
    hideawayCapacityLbs: Number(item.hideawayCapacityLbs),
    weightReductionPercent: item.weightReductionPercent,
    isArmor: item.isArmor,
    armor: resolved.armor,
    weaponData: normalizeWeaponData(resolved.weaponData),
    baseArmor,
    baseWeaponData,
    effectiveArmorDivisor: resolved.armorDivisor,
    effectiveWeightReductionPercent: resolved.weightReductionPercent,
    enchantmentBreakdown: resolved.breakdown,
    powerstoneData: (item.powerstoneData as InventoryItemOut['powerstoneData']) ?? null,
    magicItemData: (item.magicItemData as InventoryItemOut['magicItemData']) ?? null,
    enchantments: (item.enchantments as InventoryItemOut['enchantments']) ?? [],
    libraryItemId: item.libraryItemId,
    splitFromId: item.splitFromId ?? null,
    pricingResolution: item.pricingResolution ?? null,
    effectiveWeightLbs: perItemEffective.get(item.id) ?? Number(item.weightLbs) * item.quantity,
    createdAt: toIso(item.createdAt),
    updatedAt: toIso(item.updatedAt),
  };
}

export function buildSpellOut(
  spell: CharacterDetailInputSpell,
  iq: number,
  magery: number,
  mana: ManaLevel = 'normal',
  skillBonus = 0,
): SpellOut {
  const difficulty = spell.difficulty ?? 'H';
  // Null when the spell has no points invested (no default in GURPS);
  // an unknown spell gets no skill discount either.
  const baseLevel = computeSpellLevel(spell.points, iq, magery, difficulty);
  const level = baseLevel == null ? null : baseLevel + manaSkillModifier(mana) + skillBonus;
  return {
    id: spell.id,
    characterId: spell.characterId,
    name: spell.name,
    college: spell.college,
    spellClasses: spell.spellClasses ?? null,
    resistedBy: spell.resistedBy ?? null,
    difficulty,
    points: spell.points,
    baseEnergyCost: spell.baseEnergyCost,
    maintenanceCost: spell.maintenanceCost,
    castingTime: spell.castingTime,
    duration: spell.duration,
    prerequisites: spell.prerequisites,
    notes: spell.notes,
    librarySpellId: spell.librarySpellId,
    level,
    effectiveCost:
      level == null ? spell.baseEnergyCost : effectiveCastingCost(spell.baseEnergyCost, level),
    effectiveMaintenanceCost:
      level == null
        ? spell.maintenanceCost
        : effectiveMaintenanceCost(spell.maintenanceCost, level),
    createdAt: toIso(spell.createdAt),
    updatedAt: toIso(spell.updatedAt),
  };
}

export type CalculatedCharacterDetail = Omit<CharacterDetail, 'warnings'> & {
  warnings: (CharacterDetail['warnings'][number] & ArmorLayerMessage)[];
};

/** Every situation a character's traits, race, skills and effects name, whether or not it applies. */
function declaredSituations(input: CharacterDetailInput): Declared[] {
  const effects = (list: readonly TraitEffect[] | undefined) =>
    (list ?? []).flatMap(({ conditionGroup, conditionLabel }) =>
      conditionGroup ? [{ group: conditionGroup, label: conditionLabel, sheet: true }] : [],
    );
  const racial = racialProfile(input.character.race);
  return [
    ...input.traits.flatMap((trait) => [
      ...effects(trait.libraryEffects),
      ...effects(trait.customEffects),
    ]),
    ...effects(racial.effects),
    ...racial.traits.flatMap((trait) => effects(trait.effects)),
    ...input.skills.flatMap((skill) => {
      const procedures = skillProceduresOf(skill);
      return [
        ...effects(skill.libraryEffects),
        ...(procedures?.benefits ?? []).flatMap((benefit) => effects(benefit.effects)),
        ...ruleSituations({ id: skill.id, procedures }, {}),
        ...(skill.defaults ?? []).flatMap(({ conditions = [] }) =>
          conditions.flatMap((item) =>
            item.kind === 'task'
              ? [{ label: item.task, sheet: true }]
              : item.kind === 'character_fact'
                ? [{ label: item.fact.replaceAll('_', ' '), sheet: true }]
                : [],
          ),
        ),
      ];
    }),
    ...(input.character.activeEffects ?? []).flatMap((effect) => [
      ...effects(effect.effects),
      ...effect.capabilities.flatMap(({ conditionGroup, conditionLabel }) =>
        conditionGroup ? [{ group: conditionGroup, label: conditionLabel, sheet: true }] : [],
      ),
    ]),
  ];
}
function skillProceduresOf(skill: CharacterDetailInputSkill) {
  const mechanics = mechanicsOf(skill.libraryMechanics);
  return mechanics.success ? mechanics.data.skillRules?.procedures : undefined;
}
/** One sheet is rebuilt many times while a roll is open; its situations never change. */
const groupsByInput = new WeakMap<CharacterDetailInput, SituationGroups>();
function groupsOf(input: CharacterDetailInput): SituationGroups {
  const known = groupsByInput.get(input) ?? situationGroups(declaredSituations(input));
  groupsByInput.set(input, known);
  return known;
}
/**
 * Whether two inputs give every set of situations the same numbers. HP, FP and the rest of
 * the combat row stand beside the calculation, and what is left on is asked for by state.
 */
export function sameCalculation(a: CharacterDetailInput, b: CharacterDetailInput): boolean {
  const counted = ({ combat: _combat, now, character, ...rest }: CharacterDetailInput) => {
    const { activeConditionGroups: _on, revision: _revision, updatedAt: _at, ...row } = character;
    return { ...rest, row, now: row.activeEffects?.length ? now : undefined };
  };
  return sameRule(counted(a), counted(b));
}
/** What the player has left on, by situation. */
export const situationsOn = (input: CharacterDetailInput) =>
  groupsOf(input).expand(input.character.activeConditionGroups ?? []);

/** Builds the sheet, for the situations left on or for those of one roll. */
export function buildCharacterDetail(
  input: CharacterDetailInput,
  state: SituationState = situationState(input.character.activeConditionGroups),
): CalculatedCharacterDetail {
  return calculate(input, { ...state, on: groupsOf(input).expand(state.on) });
}

function calculate(
  input: CharacterDetailInput,
  state: SituationState,
  procedureEffects?: ResolvedEffect[],
): CalculatedCharacterDetail {
  const { character, traits, skills, spells, languages, techniques, inventory, combat, campaign } =
    input;
  const evaluationRules =
    campaign?.houseRules === undefined
      ? undefined
      : projectCampaignRulesForEvaluation(campaign.houseRules);
  const baseAttrs = characterAttrsFromRow(character);

  // Resolve trait/skill effects FIRST.  Each character trait/skill carries
  // its libraryEffects (joined by libraryTraitId/librarySkillId at fetch
  // time).  The situations that are on gate conditional effects.
  const activeEffectsEnabled = campaign?.experimentalActiveEffects === true;
  const activeGroups = state.on;
  const manaLevel: ManaLevel = campaign?.manaLevel ?? 'normal';
  const availability = inventoryAvailability(inventory);
  const layeringRules = {
    limits: campaign?.houseRules?.armorLayeringLimits ?? true,
    dxPenalty: campaign?.houseRules?.armorLayeringDxPenalty ?? true,
  };
  const layerStacks = armorLayerStacks(
    inventory.map((item) => ({ ...item, armor: item.armor as InventoryItemOut['armor'] })),
    undefined,
    layeringRules.limits,
  );
  const dxPenalty = layeringRules.dxPenalty && layerStacks.some(armorLayerAffectsDx) ? 1 : 0;
  const itemEnchantments = new Map(
    inventory.map((item) => [
      item.id,
      resolveItemEnchantments(
        {
          ...item,
          equipped: availability.get(item.id)?.equipped ?? false,
          armor: (item.armor as InventoryItemOut['armor']) ?? null,
          weaponData: normalizeWeaponData(item.weaponData as InventoryItemOut['weaponData']),
          weightReductionPercent: item.weightReductionPercent,
          enchantments: (item.enchantments as InventoryItemOut['enchantments']) ?? [],
        },
        manaLevel,
      ),
    ]),
  );
  const activeResolution = resolveActiveEffects(
    activeEffectsEnabled ? (character.activeEffects ?? []) : [],
    activeGroups,
    input.now ?? Date.now(),
  );
  const racial = racialProfile(character.race);
  const racialAttrs = { ...baseAttrs };
  const racialAttributeFields = {
    st: 'st',
    dx: 'dx',
    iq: 'iq',
    ht: 'ht',
    hp: 'hpMod',
    will: 'willMod',
    per: 'perMod',
    fp: 'fpMod',
    speedQuarter: 'speedQuarterMod',
    move: 'moveMod',
  } as const;
  for (const [axis, field] of Object.entries(racialAttributeFields)) {
    const key = axis as keyof typeof racialAttributeFields;
    racialAttrs[field as (typeof racialAttributeFields)[typeof key]] +=
      racial.attributeModifiers[key] ?? 0;
  }
  const racialId = (key: string): string => {
    let hash = 14695981039346656037n;
    for (const char of key)
      hash = ((hash ^ BigInt(char.codePointAt(0) ?? 0)) * 1099511628211n) & ((1n << 48n) - 1n);
    return `${character.id.slice(0, 24)}${hash.toString(16).padStart(12, '0')}`;
  };
  const raceEffects = resolveEffects(
    [
      {
        id: racialId('profile'),
        name: character.race?.snapshot?.name ?? 'Human',
        level: null,
        libraryEffects: racial.effects,
      },
      ...racial.traits.map((trait) => ({
        id: racialId(`trait:${trait.key}`),
        name: trait.name,
        level: trait.level,
        libraryEffects: trait.effects,
      })),
    ],
    [],
    activeGroups,
  ).map((effect) => ({ ...effect, sourceKind: 'race' as const }));
  const resolved = [
    ...raceEffects,
    ...(procedureEffects ?? []),
    ...activeResolution.effects,
    ...resolveEffects(
      traits.map((t) => ({
        id: t.id,
        name: t.name,
        level: t.level,
        libraryEffects: [...(t.libraryEffects ?? []), ...(t.customEffects ?? [])],
      })),
      skills.map((s) => ({
        id: s.id,
        name: s.name,
        libraryEffects: s.libraryEffects ?? [],
      })),
      activeGroups,
    ),
    ...[...itemEnchantments.values()].flatMap((entry) => entry.effects),
  ];

  // Apply effects to attrs, THEN compute derived stats — so dodge / parry
  // / block / dr already include the trait contributions when the UI
  // reads them.
  const attrs = applyEffectsToAttrs(racialAttrs, resolved);
  const baseDerived = computeDerived(attrs);
  const derived = { ...baseDerived, effectiveDx: baseDerived.effectiveDx - dxPenalty };

  const traitInputs: CharacterTraitInput[] = traits.map((t) => ({
    kind: t.kind,
    points: t.points,
    disadvantageLimitExempt: t.disadvantageLimitExempt,
  }));
  const skillInputs: CharacterSkillInput[] = skills.map((s) => ({ points: s.points }));
  // Spells are mechanically IQ/H skills, but a printed sheet totals them
  // in their own column and so do we -- they get a `spells` bucket rather
  // than being folded into `skills` (which is what they used to do).
  const spellInputs: CharacterSpellInput[] = spells.map((s) => ({ points: s.points }));
  // Use BASE attrs for point cost — trait-granted bonuses are paid for
  // by the trait itself, not double-billed against attribute spend.
  const languageInputs: CharacterLanguageInput[] = languages.map((l) => ({ points: l.points }));
  const techniqueInputs: CharacterTechniqueInput[] = techniques.map((t) => ({ points: t.points }));
  const pointTarget =
    campaign?.pointTarget == null ? null : campaign.pointTarget + (character.earnedPoints ?? 0);
  const points = computePointBreakdown(
    baseAttrs,
    traitInputs,
    skillInputs,
    languageInputs,
    techniqueInputs,
    spellInputs,
    pointTarget,
    racial.points,
  );

  const weights = computeWeights(
    inventory.map((item) => inventoryRowFor(item, itemEnchantments.get(item.id), manaLevel)),
  );
  const encumbrance = computeEncumbrance(weights.playerWeightLbs, derived.basicLift);
  const inventoryOut = inventory.map((item) =>
    buildInventoryItemOut(item, weights.perItem, itemEnchantments.get(item.id)),
  );
  const traitsOut = traits.map(buildTraitOut);
  const raceSkillMatches = (a: CharacterDetailInputSkill, b: (typeof racial.skills)[number]) =>
    a.name.trim().toLowerCase() === b.name.trim().toLowerCase() &&
    a.attribute === b.attribute &&
    a.difficulty === b.difficulty &&
    a.techLevel === b.techLevel &&
    (a.specialization ?? '').trim().toLowerCase() === (b.specialization ?? '').trim().toLowerCase();
  const combinedSkills = skills.map((skill) => ({
    ...skill,
    points:
      skill.points +
      racial.skills
        .filter((row) => raceSkillMatches(skill, row))
        .reduce((sum, row) => sum + row.points, 0),
  }));
  // Racial training participates in defaults without creating editable child purchases.
  const virtualRacialSkills: CharacterDetailInputSkill[] = racial.skills.flatMap((skill) =>
    skill.attribute && skill.difficulty && !skills.some((row) => raceSkillMatches(row, skill))
      ? [
          {
            id: racialId(`skill:${skill.key}`),
            characterId: character.id,
            name: skill.name,
            attribute: skill.attribute,
            difficulty: skill.difficulty,
            points: skill.points,
            techLevel: skill.techLevel,
            specialization: skill.specialization,
            notes: skill.description,
            librarySkillId: null,
            createdAt: character.createdAt,
            updatedAt: character.updatedAt,
          },
        ]
      : [],
  );
  const defaultableSkills = [...combinedSkills, ...virtualRacialSkills].map((skill) => {
    const snapshot = mechanicsOf(skill.libraryMechanics);
    return {
      ...skill,
      ...(snapshot.success && snapshot.data.skillRules
        ? { groups: snapshot.data.skillRules.groups, tags: snapshot.data.skillRules.tags }
        : {}),
    };
  });
  const defaultConditionContext = {
    ...(evaluationRules ? { campaignRules: evaluationRules } : {}),
    situations: activeGroups,
  };
  const skillLevels = resolveSkillLevels(defaultableSkills, derived, defaultConditionContext);
  let skillsOut = [...skills, ...virtualRacialSkills].map((s) => {
    const virtual = virtualRacialSkills.some((row) => row.id === s.id);
    const training = racial.skills
      .filter((row) => raceSkillMatches(s, row))
      .reduce((sum, row) => sum + row.points, 0);
    return {
      ...buildSkillOut(
        { ...s, points: virtual ? 0 : s.points },
        derived,
        skillBonusFor(s.name, resolved, s.specialization).total,
        skillLevels.get(s.id) ?? null,
      ),
      ...(training ? { racialTrainingPoints: training } : {}),
      ...(virtual ? { raceGranted: true } : {}),
    };
  });
  const taskSituations: Declared[] = [];
  skillsOut = skillsOut.map((skill) => {
    const source = defaultableSkills.find((row) => row.id === skill.id);
    if (!source?.defaults?.some((item) => item.conditions?.length)) return skill;
    const judged = [
      source.defaults,
      defaultableSkills
        .filter((candidate) => candidate.id !== skill.id && candidate.points > 0)
        .flatMap((candidate) => {
          const level = skillLevels.get(candidate.id) ?? null;
          return level === null
            ? []
            : [
                {
                  name: candidate.name,
                  specialization: candidate.specialization,
                  level,
                  techLevel: candidate.techLevel,
                  ...(candidate.groups ? { groups: candidate.groups } : {}),
                  ...(candidate.tags ? { tags: candidate.tags } : {}),
                },
              ];
        }),
      skill.specialization,
      defaultConditionContext,
    ] as const;
    for (const label of defaultSituations(...judged)) taskSituations.push({ label, sheet: true });
    const messages = unresolvedDefaultConditionMessages(...judged);
    return messages.length ? { ...skill, defaultConditionMessages: messages } : skill;
  });
  skillsOut = skillsOut.map((skill) => {
    const source = skills.find((row) => row.id === skill.id);
    const snapshot = mechanicsOf(source?.libraryMechanics);
    const prerequisite = snapshot.success ? snapshot.data.skillRules?.prerequisites : null;
    if (!prerequisite) return skill;
    const evaluation = evaluateSkillPrerequisite(prerequisite, {
      skills: skillsOut
        .filter((candidate) => candidate.id !== skill.id)
        .map((candidate) => ({
          name: candidate.name,
          specialization: candidate.specialization,
          level: candidate.effectiveLevel,
          relativeLevel:
            candidate.effectiveLevel == null
              ? null
              : candidate.effectiveLevel - attributeLevelFor(candidate.attribute, derived),
          points: candidate.points + (candidate.racialTrainingPoints ?? 0),
        })),
      traits: [...traitsOut, ...racial.traits].map((trait) => ({
        name: trait.name,
        level: trait.level,
      })),
      attributes: {
        ST: derived.effectiveSt,
        DX: derived.effectiveDx,
        IQ: derived.effectiveIq,
        HT: derived.effectiveHt,
        Will: derived.will,
        Per: derived.per,
      },
      techLevel: campaign?.techLevel ?? null,
      ...(evaluationRules ? { campaignRules: evaluationRules } : {}),
      ...(snapshot.success && snapshot.data.skillRules?.gmPermissions
        ? { gmPermissions: new Set(snapshot.data.skillRules.gmPermissions) }
        : {}),
      targetSpecialization: skill.specialization,
    });
    return {
      ...skill,
      prerequisiteStatus: evaluation.truth,
      prerequisiteMessages: failedPrerequisiteMessages(evaluation),
    };
  });
  const magery = mageryLevel(
    [...traits, ...racial.traits].map((t) => ({ name: t.name, level: t.level })),
  );
  const techLevel: number | null = campaign?.techLevel ?? null;
  // A character in a campaign whose row we don't have yet (client-side,
  // before the campaign mirror lands in Dexie) gets the 'normal'
  // fallback above -- flag it so the UI can hold cast actions instead
  // of trusting a guess.  Campaignless characters are always 'known'.
  const manaLevelKnown = character.campaignId == null || campaign != null;
  const spellsOut = spells.map((s) =>
    buildSpellOut(s, derived.effectiveIq, magery, manaLevel, skillBonusFor(s.name, resolved).total),
  );
  const languagesOut = languages.map(buildLanguageOut);
  // Techniques default from a skill on the sheet, so they resolve against
  // the ALREADY-COMPUTED skill rows (effectiveLevel, i.e. after Talents
  // and other trait effects) rather than re-deriving levels here.
  const techniqueSkillCandidates = skillsOut.map((s) => ({
    name: s.name,
    specialization: s.specialization,
    level: s.effectiveLevel,
  }));
  const techniquesOut = techniques.map((t) =>
    buildTechniqueOut(t, resolveDefaultSkillLevel(t.defaultSkillName, techniqueSkillCandidates)),
  );
  const combatOut = combat ? buildCombatStateOut(combat) : null;

  // Benefits are evaluated once against the pre-benefit sheet; their own effects
  // cannot unlock themselves or create a circular attribute/skill feedback loop.
  if (procedureEffects === undefined) {
    const extra: ResolvedEffect[] = [];
    const statuses = new Map<string, Array<{ id: string; unlocked: boolean }>>();
    const context: Record<string, number | string | boolean> = {
      'character:ST': derived.effectiveSt,
      'character:DX': derived.effectiveDx,
      'character:IQ': derived.effectiveIq,
      'character:HT': derived.effectiveHt,
      'character:Will': derived.will,
      'character:Per': derived.per,
    };
    if (campaign?.techLevel != null) context['tech_level:campaign'] = campaign.techLevel;
    for (const [key, value] of Object.entries(evaluationRules ?? {}))
      if (['string', 'boolean', 'number'].includes(typeof value))
        context[`campaign:${key}`] = value as string | number | boolean;
    for (const trait of [...traits, ...racial.traits])
      context[`trait:${trait.name}`] = trait.level ?? 1;
    for (const skill of skillsOut)
      if (skill.effectiveLevel !== null)
        context[`skill:${skill.name}${skill.specialization ? `/${skill.specialization}` : ''}`] =
          skill.effectiveLevel;
    for (const skill of skillsOut) {
      const rules = skill.procedures;
      if (!rules) continue;
      const ownContext = {
        ...context,
        'character:points': skill.points + (skill.racialTrainingPoints ?? 0),
        ...(skill.techLevel == null ? {} : { 'tech_level:learned': skill.techLevel }),
      };
      const base = evaluateRules(skill, ownContext, state).filter(
        ({ rule }) => rule.appliesTo === 'base_level',
      );
      for (const entry of base)
        if (entry.applied)
          extra.push({
            sourceKind: 'skill',
            sourceName: `${skill.name}: ${entry.rule.label}`,
            sourceId: skill.id,
            target: 'skill',
            skillName: skill.name,
            ...(skill.specialization ? { skillSpecialty: skill.specialization } : {}),
            value: entry.value ?? 0,
            active: true,
          });
      const proceduralLevel =
        skill.effectiveLevel === null
          ? null
          : skill.effectiveLevel +
            base.filter((e) => e.applied).reduce((sum, e) => sum + (e.value ?? 0), 0);
      const unlocked = rules.benefits.map((benefit) => ({
        id: benefit.id,
        unlocked: benefitUnlocked(
          benefit,
          proceduralLevel,
          attributeLevelFor(skill.attribute, derived),
          skill.points,
          skill.specialization,
        ),
      }));
      statuses.set(skill.id, unlocked);
      for (const benefit of rules.benefits)
        if (unlocked.find((b) => b.id === benefit.id)?.unlocked)
          extra.push(
            ...resolveEffects(
              [],
              [
                {
                  id: skill.id,
                  name: `${skill.name}: ${benefit.label}`,
                  libraryEffects: benefit.effects,
                },
              ],
              activeGroups,
            ),
          );
    }
    if (extra.length) {
      const result = calculate(input, state, extra);
      result.skills = result.skills.map((s) => ({ ...s, benefitStatus: statuses.get(s.id) ?? [] }));
      return result;
    }
    skillsOut = skillsOut.map((s) => ({ ...s, benefitStatus: statuses.get(s.id) ?? [] }));
  }

  const procedureAttributes = {
    ST: derived.effectiveSt,
    DX: derived.effectiveDx,
    IQ: derived.effectiveIq,
    HT: derived.effectiveHt,
    Will: derived.will,
    Per: derived.per,
    Other: 10,
  };
  const procedureSkills = Object.fromEntries(
    skillsOut
      .filter((s) => s.effectiveLevel !== null)
      .map((s) => [
        s.name + (s.specialization ? `/${s.specialization}` : ''),
        s.effectiveLevel ?? 0,
      ]),
  );
  const sharedContext = {
    ...Object.fromEntries(
      Object.entries(evaluationRules ?? {})
        .filter(([, v]) => ['string', 'number', 'boolean'].includes(typeof v))
        .map(([k, v]) => [`campaign:${k}`, v as string | number | boolean]),
    ),
    ...Object.fromEntries(
      Object.entries(procedureAttributes).map(([k, v]) => [`character:${k}`, v]),
    ),
    ...Object.fromEntries(Object.entries(procedureSkills).map(([k, v]) => [`skill:${k}`, v])),
    ...Object.fromEntries(
      [...traits, ...racial.traits].map((t) => [`trait:${t.name}`, t.level ?? 1]),
    ),
    ...(campaign?.techLevel == null ? {} : { 'tech_level:campaign': campaign.techLevel }),
  };
  skillsOut = skillsOut.map((s) => ({
    ...s,
    procedureContext: {
      ...sharedContext,
      ...(s.techLevel == null ? {} : { 'tech_level:learned': s.techLevel }),
      'character:points': s.points + (s.racialTrainingPoints ?? 0),
    },
    actionTargets: Object.fromEntries(
      (s.procedures?.actions ?? []).map((action) => [
        action.id,
        actionTarget(action, s.effectiveLevel, procedureAttributes, procedureSkills),
      ]),
    ),
  }));

  const weaponMatches = resolveWeaponEffectMatches(resolved, inventoryOut);
  const effectsOut: ResolvedEffectOut[] = resolved.map((e) => {
    const weaponMatch = weaponMatches.find((match) => match.effect === e);
    return {
      sourceKind: e.sourceKind,
      sourceName: e.sourceName,
      sourceId: e.sourceId,
      target: e.target,
      value: e.value,
      skillName: e.skillName,
      skillSpecialty: e.skillSpecialty,
      hitLocation: e.hitLocation,
      damageType: e.damageType,
      weaponSelector: e.weaponSelector,
      matchedInventoryItemIds: weaponMatch ? [...weaponMatch.matchedInventoryItemIds] : undefined,
      weaponMatchStatus: weaponMatch?.matchStatus,
      conditionGroup: e.conditionGroup,
      conditionLabel: e.conditionLabel,
      active: e.active,
    };
  });

  const situations = listSituations(
    [
      ...resolved.flatMap(({ conditionGroup, conditionLabel }) =>
        conditionGroup ? [{ group: conditionGroup, label: conditionLabel, sheet: true }] : [],
      ),
      ...activeResolution.waiting,
      ...taskSituations,
      ...skillsOut.flatMap((skill) => ruleSituations(skill, skill.procedureContext ?? {})),
    ],
    groupsOf(input),
    state.on,
  );

  const caps: CampaignCaps = {
    pointTarget,
    disadvantageCap: campaign?.disadvantageCap ?? null,
    quirkCap: campaign?.quirkCap ?? null,
  };
  const dismissed = new Set(character.dismissedWarnings);
  const warnings: CalculatedCharacterDetail['warnings'] = evaluateWarnings(
    {
      attrs: {
        st: character.st,
        dx: character.dx,
        iq: character.iq,
        ht: character.ht,
        hpMod: character.hpMod,
        fpMod: character.fpMod,
      },
      points,
      capUsage: computeCapUsage(baseAttrs, traitInputs, languageInputs),
      permanentIq: racialAttrs.iq,
      languageCount: languages.length,
      encumbrance,
      campaign: caps,
    },
    dismissed,
  );

  if (!dismissed.has('inventory.armor_layers') && layerStacks.some((stack) => stack.invalid))
    warnings.push({
      code: 'inventory.armor_layers',
      severity: 'warn',
      ...armorLayerMessage(
        layerStacks.filter((stack) => stack.invalid),
        'Resolve overlapping armor layers in Inventory. ',
        ' Armor DR at these locations is unavailable until corrected (B286).',
        input.linkWarningItems,
      ),
    });
  if (dxPenalty && !dismissed.has('inventory.armor_layer_dx'))
    warnings.push({
      code: 'inventory.armor_layer_dx',
      severity: 'note',
      ...armorLayerMessage(
        layerStacks.filter(armorLayerAffectsDx),
        'Layered armor outside the head gives −1 DX and DX-based skills (B286). ',
        '',
        input.linkWarningItems,
      ),
    });

  return {
    view: 'full',
    earnedPoints: character.earnedPoints ?? 0,
    id: character.id,
    ownerId: character.ownerId,
    campaignId: character.campaignId,
    maneuverAssignment: character.maneuverAssignment ?? 0,
    name: character.name,
    height: character.height,
    weight: character.weight,
    age: character.age,
    birthdate: character.birthdate,
    appearance: character.appearance,
    portraitAssetId: character.portraitAssetId ?? null,
    st: character.st,
    dx: character.dx,
    iq: character.iq,
    ht: character.ht,
    hpMod: character.hpMod,
    willMod: character.willMod,
    perMod: character.perMod,
    fpMod: character.fpMod,
    speedQuarterMod: character.speedQuarterMod,
    moveMod: character.moveMod,
    tempEffects: character.tempEffects ?? [],
    race: character.race ?? structuredClone(HUMAN_RACE),
    racialSkills: racial.skills.map((skill) => {
      const held = defaultableSkills.find((row) => raceSkillMatches(row, skill));
      const level = held ? (skillLevels.get(held.id) ?? null) : null;
      return {
        ...skill,
        effectiveLevel:
          level == null
            ? null
            : level + skillBonusFor(skill.name, resolved, skill.specialization).total,
      };
    }),
    activeEffects: character.activeEffects ?? [],
    capabilities: activeResolution.capabilities,
    dismissedWarnings: character.dismissedWarnings,
    activeConditionGroups: character.activeConditionGroups ?? [],
    situations,
    createdAt: toIso(character.createdAt),
    updatedAt: toIso(character.updatedAt),
    revision: Number(character.revision),
    derived,
    points,
    encumbrance,
    warnings,
    manaLevel,
    manaLevelKnown,
    houseRules: campaignHouseRules.parse(campaign?.houseRules ?? {}),
    houseRulesKnown: character.campaignId == null || campaign?.houseRules != null,
    techLevel,
    enforceLegalityClass: campaign?.enforceLegalityClass !== false,
    traits: traitsOut,
    skills: skillsOut,
    spells: spellsOut,
    languages: languagesOut,
    techniques: techniquesOut,
    inventory: inventoryOut,
    combat: combatOut,
    effects: effectsOut,
  };
}
