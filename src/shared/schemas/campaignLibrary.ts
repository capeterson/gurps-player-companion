import { z } from 'zod';
import { MANA_LEVELS } from '../constants/magic.ts';
import { portableLibraryEntry } from '../yaml/sourceReferences.ts';
import {
  activeEffectDefinitionCreate,
  activeEffectDefinitionOut,
  activeEffectDefinitionUpdate,
} from './activeEffects.ts';
import {
  libraryBuildTemplateCreate,
  libraryBuildTemplateOut,
  libraryBuildTemplateUpdate,
} from './buildTemplate.ts';
import { calculationDefinition } from './calculation.ts';
import { campaignHouseRules } from './campaign.ts';
import { patchOf, timestamps, uuid } from './common.ts';
import { libraryTraitEffect } from './effects.ts';
import { itemTechLevel, legalityClass } from './equipmentRatings.ts';
import {
  armorData,
  enchantmentApplicability,
  enchantmentEffect,
  enchantmentLevels,
  enchantmentRef,
  enchantmentStackingPolicy,
  magicItemData,
  powerstoneData,
  weaponData,
} from './inventory.ts';
import {
  libraryMetadata,
  libraryMetadataShape,
  libraryModifierCreate,
  libraryModifierOut,
  libraryModifierUpdate,
  librarySourceCreate,
  librarySourceOut,
  librarySourceUpdate,
} from './libraryMetadata.ts';
import { libraryManeuverCreate, libraryManeuverOut, libraryManeuverUpdate } from './maneuver.ts';
import { libraryRaceCreate, libraryRaceOut, libraryRaceUpdate } from './race.ts';
import {
  situationalModifier,
  skillAttributeEnum,
  skillDefaults,
  skillDifficultyEnum,
  skillPrerequisites,
  skillTechLevelPolicy,
} from './skill.ts';
import { skillProcedures } from './skillProcedures.ts';
import { spellDifficulty, spellResistanceText } from './spell.ts';
import { spellClassesSchema } from './spellClasses.ts';
import { techniqueDifficulty } from './technique.ts';
import { libraryTraitModifier, traitKindEnum, traitVariant } from './trait.ts';

export const tagList = z.array(z.string().min(1).max(40)).max(100).default([]);

export const librarySkillSpecialization = z
  .object({
    name: z.string().trim().min(1).max(160),
    description: z.string().max(20_000).nullable().optional(),
    prerequisites: z.string().max(20_000).nullable().optional(),
    prerequisiteRules: skillPrerequisites.optional(),
    defaults: skillDefaults.optional(),
  })
  .strict();

const specializationCatalog = z
  .array(librarySkillSpecialization)
  .min(1)
  .max(100)
  .superRefine((options, ctx) => {
    const seen = new Set<string>();
    options.forEach((option, index) => {
      const key = option.name.trim().replace(/\s+/g, ' ').toLowerCase();
      if (seen.has(key)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: [index, 'name'],
          message: 'specialization names must be unique',
        });
      }
      seen.add(key);
    });
  });

/** Whether a copied library skill accepts or requires a specialization. */
export const librarySkillSpecializationPolicy = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('none') }).strict(),
  z.object({ kind: z.literal('required_freeform') }).strict(),
  z.object({ kind: z.literal('optional_freeform') }).strict(),
  z.object({ kind: z.literal('required_catalog'), options: specializationCatalog }).strict(),
  z.object({ kind: z.literal('optional_catalog'), options: specializationCatalog }).strict(),
]);
export type LibrarySkillSpecializationPolicy = z.infer<typeof librarySkillSpecializationPolicy>;

export const libraryEnchantmentOut = libraryMetadata.extend({
  id: uuid,
  campaignId: uuid,
  name: z.string().min(1).max(160),
  description: z.string().max(20_000).nullable(),
  source: z.string().max(40).nullable(),
  tags: tagList,
  applicability: enchantmentApplicability,
  effects: z.array(enchantmentEffect).max(30),
  levels: enchantmentLevels,
  stackingPolicy: enchantmentStackingPolicy,
  revision: z.number().int().min(0),
  ...timestamps,
});

export const libraryEnchantmentCreate = z
  .object({
    ...libraryMetadataShape,
    name: z.string().min(1).max(160).trim(),
    description: z.string().max(20_000).nullable().optional(),
    source: z.string().max(40).trim().nullable().optional(),
    tags: tagList,
    applicability: enchantmentApplicability.default('any'),
    effects: z.array(enchantmentEffect).max(30).default([]),
    levels: enchantmentLevels.default([]),
    stackingPolicy: enchantmentStackingPolicy.default({ kind: 'stack' }),
  })
  .strict();
export const libraryEnchantmentUpdate = patchOf(libraryEnchantmentCreate);

// ---------- Library entities (server-side persisted shape) ----------

export const libraryTraitOut = libraryMetadata.extend({
  revision: z.number().int().optional(),
  calculation: calculationDefinition.nullable().optional(),
  id: uuid,
  campaignId: uuid,
  name: z.string().min(1).max(160),
  kind: traitKindEnum,
  basePoints: z.number().int(),
  /**
   * Cost per level above level 0.  When non-null the trait is "leveled"
   * and `points = basePoints + level * pointsPerLevel` (Magery: base 5 +
   * 10/level; Acute Vision: base 0 + 2/level; Damage Resistance: base 0
   * + 5/level).  Null for fixed-cost traits like Combat Reflexes.
   */
  pointsPerLevel: z.number().int().min(-1000).max(1000).nullable(),
  /** Optional level cap; UI clamps the picker. */
  maxLevel: z.number().int().min(1).max(99).nullable(),
  description: z.string().max(20_000).nullable(),
  source: z.string().max(40).nullable(),
  availableModifiers: z.array(libraryTraitModifier).default([]),
  /**
   * Named alternative forms of the trait.  Character picks at most one
   * variant; the variant's cost adjustment applies after level scaling
   * and before per-instance modifiers.
   */
  variants: z.array(traitVariant).default([]),
  effects: z.array(libraryTraitEffect).default([]),
  tags: tagList,
  ...timestamps,
});

export const libraryTraitCreate = z
  .object({
    ...libraryMetadataShape,
    calculation: calculationDefinition.nullable().optional(),
    name: z.string().min(1).max(160).trim(),
    kind: traitKindEnum,
    basePoints: z.number().int().min(-1000).max(1000).default(0),
    pointsPerLevel: z.number().int().min(-1000).max(1000).nullable().optional(),
    maxLevel: z.number().int().min(1).max(99).nullable().optional(),
    description: z.string().max(20_000).nullable().optional(),
    source: z.string().max(40).trim().nullable().optional(),
    availableModifiers: z.array(libraryTraitModifier).default([]),
    variants: z.array(traitVariant).default([]),
    effects: z.array(libraryTraitEffect).default([]),
    tags: tagList,
  })
  .strict();

export const libraryTraitUpdate = patchOf(libraryTraitCreate);

export const librarySkillOut = libraryMetadata.extend({
  id: uuid,
  campaignId: uuid,
  name: z.string().min(1).max(160),
  attribute: skillAttributeEnum,
  difficulty: skillDifficultyEnum,
  techLevel: z.number().int().min(0).max(12).nullable(),
  techLevelPolicy: skillTechLevelPolicy.optional(),
  description: z.string().max(20_000).nullable(),
  source: z.string().max(40).nullable(),
  defaultSpecialization: z.string().max(160).nullable(),
  specializationPolicy: librarySkillSpecializationPolicy,
  defaults: skillDefaults.optional(),
  prerequisites: z.string().max(20_000).nullable(),
  prerequisiteRules: skillPrerequisites.optional(),
  groups: tagList,
  tags: tagList,
  procedures: skillProcedures.optional(),
  situationalModifiers: z.array(situationalModifier).default([]),
  effects: z.array(libraryTraitEffect).default([]),
  ...timestamps,
});

export const librarySkillCreate = z
  .object({
    ...libraryMetadataShape,
    name: z.string().min(1).max(160).trim(),
    attribute: skillAttributeEnum,
    difficulty: skillDifficultyEnum,
    techLevel: z.number().int().min(0).max(12).nullable().optional(),
    techLevelPolicy: skillTechLevelPolicy.optional(),
    description: z.string().max(20_000).nullable().optional(),
    source: z.string().max(40).nullable().optional(),
    defaultSpecialization: z.string().max(160).nullable().optional(),
    specializationPolicy: librarySkillSpecializationPolicy.optional(),
    defaults: skillDefaults.optional(),
    prerequisites: z.string().max(20_000).nullable().optional(),
    prerequisiteRules: skillPrerequisites.optional(),
    groups: tagList,
    tags: tagList,
    procedures: skillProcedures.optional(),
    situationalModifiers: z.array(situationalModifier).default([]),
    effects: z.array(libraryTraitEffect).default([]),
  })
  .strict();

export const librarySkillUpdate = patchOf(librarySkillCreate);

/**
 * Library spells mirror the per-character spell shape minus the
 * per-character bits (points, character id): the library records the
 * book data a player copies when learning the spell.
 */
export const librarySpellOut = libraryMetadata.extend({
  id: uuid,
  campaignId: uuid,
  name: z.string().min(1).max(160),
  college: z.string().max(80).nullable(),
  spellClasses: spellClassesSchema.nullable().optional(),
  resistedBy: spellResistanceText.nullable().optional(),
  difficulty: spellDifficulty,
  baseEnergyCost: z.number().int().min(0).max(99),
  maintenanceCost: z.number().int().min(0).max(99).nullable(),
  castingTime: z.string().max(40).nullable(),
  duration: z.string().max(40).nullable(),
  /** Capped at the character-spell limit (spellCreate.prerequisites,
   * 2000) because learning a library spell copies this value verbatim
   * into the character row -- a longer value would import fine and
   * then be rejected every time someone learns the spell. */
  prerequisites: z.string().max(2000).nullable(),
  description: z.string().max(20_000).nullable(),
  source: z.string().max(40).nullable(),
  ...timestamps,
});

export const librarySpellCreate = z
  .object({
    ...libraryMetadataShape,
    name: z.string().min(1).max(160).trim(),
    college: z.string().max(80).trim().nullable().optional(),
    spellClasses: spellClassesSchema.nullable().optional(),
    resistedBy: spellResistanceText.nullable().optional(),
    difficulty: spellDifficulty.default('H'),
    baseEnergyCost: z.number().int().min(0).max(99).default(1),
    maintenanceCost: z.number().int().min(0).max(99).nullable().optional(),
    castingTime: z.string().max(40).trim().nullable().optional(),
    duration: z.string().max(40).trim().nullable().optional(),
    /** Must fit spellCreate.prerequisites (2000) -- see librarySpellOut. */
    prerequisites: z.string().max(2000).nullable().optional(),
    description: z.string().max(20_000).nullable().optional(),
    source: z.string().max(40).trim().nullable().optional(),
  })
  .strict();

export const librarySpellUpdate = patchOf(librarySpellCreate);

/**
 * Library languages hold the book-level definition (name, blurb, source)
 * that a character copies when adding the language to their sheet.
 * Fluency and points are per-character and live on `character_languages`.
 */
export const libraryLanguageOut = libraryMetadata.extend({
  id: uuid,
  campaignId: uuid,
  name: z.string().min(1).max(160),
  description: z.string().max(20_000).nullable(),
  source: z.string().max(40).nullable(),
  /** Sign languages have no written form; the UI defaults their written
   * fluency to `'n/a'` when the language is copied onto a sheet. */
  isSignLanguage: z.boolean(),
  ...timestamps,
});

export const libraryLanguageCreate = z
  .object({
    ...libraryMetadataShape,
    name: z.string().min(1).max(160).trim(),
    description: z.string().max(20_000).nullable().optional(),
    source: z.string().max(40).trim().nullable().optional(),
    isSignLanguage: z.boolean().default(false),
  })
  .strict();

export const libraryLanguageUpdate = patchOf(libraryLanguageCreate);

/**
 * Library technique: the book definition a character copies onto their
 * sheet.  Per-character state (points invested) lives on
 * `character_techniques`.
 */
export const libraryTechniqueOut = libraryMetadata.extend({
  id: uuid,
  campaignId: uuid,
  name: z.string().min(1).max(160),
  defaultSkillName: z.string().min(1).max(160),
  difficulty: techniqueDifficulty,
  /** Default cap on the bonus above the default skill; null = uncapped. */
  maxLevel: z.number().int().min(0).max(20).nullable(),
  /** The technique's default line below its governing skill; 0 = full skill. */
  defaultModifier: z.number().int().min(-99).max(0).default(0),
  description: z.string().max(20_000).nullable(),
  source: z.string().max(40).nullable(),
  /** Capped at the character-technique note limit -- copied verbatim on learn. */
  prereq: z.string().max(2000).nullable(),
  ...timestamps,
});

export const libraryTechniqueCreate = z
  .object({
    ...libraryMetadataShape,
    name: z.string().min(1).max(160).trim(),
    defaultSkillName: z.string().min(1).max(160).trim(),
    difficulty: techniqueDifficulty.default('A'),
    maxLevel: z.number().int().min(0).max(20).nullable().optional(),
    defaultModifier: z.number().int().min(-99).max(0).default(0),
    description: z.string().max(20_000).nullable().optional(),
    source: z.string().max(40).trim().nullable().optional(),
    prereq: z.string().max(2000).nullable().optional(),
  })
  .strict();

export const libraryTechniqueUpdate = patchOf(libraryTechniqueCreate);

/**
 * One technique named by a style.  Denormalized (name + default skill +
 * difficulty rather than a `campaign_library_techniques` id) so a style
 * stays valid through a YAML round trip into a campaign that doesn't
 * have the matching technique rows yet -- adopting the style creates the
 * character techniques directly from these entries.
 *
 * Validates `campaign_library_styles.techniques` (jsonb) -- see
 * docs/specs/json-fields.md.
 */
export const styleTechniqueRef = z
  .object({
    name: z.string().min(1).max(160).trim(),
    defaultSkillName: z.string().min(1).max(160).trim(),
    difficulty: techniqueDifficulty.default('A'),
    maxLevel: z.number().int().min(0).max(20).nullable().optional(),
    defaultModifier: z.number().int().min(-99).max(0).default(0),
  })
  .strict();
export type StyleTechniqueRef = z.infer<typeof styleTechniqueRef>;

/** Validates `campaign_library_styles.perks` / `.skills` (jsonb). */
export const styleNameList = z.array(z.string().min(1).max(160).trim()).max(100).default([]);

/**
 * A martial-arts style (Martial Arts p. 139): a named package of
 * techniques, perks, and skills.  Campaign-library-only -- characters
 * "adopt" a style by adding its constituent pieces individually, so
 * there is no per-character style join table.
 */
export const libraryStyleOut = libraryMetadata.extend({
  id: uuid,
  campaignId: uuid,
  name: z.string().min(1).max(160),
  description: z.string().max(20_000).nullable(),
  source: z.string().max(40).nullable(),
  techniques: z.array(styleTechniqueRef).max(100).default([]),
  perks: styleNameList,
  skills: styleNameList,
  ...timestamps,
});

export const libraryStyleCreate = z
  .object({
    ...libraryMetadataShape,
    name: z.string().min(1).max(160).trim(),
    description: z.string().max(20_000).nullable().optional(),
    source: z.string().max(40).trim().nullable().optional(),
    techniques: z.array(styleTechniqueRef).max(100).default([]),
    perks: styleNameList,
    skills: styleNameList,
  })
  .strict();

export const libraryStyleUpdate = patchOf(libraryStyleCreate);

export const libraryItemOut = libraryMetadata.extend({
  revision: z.number().int().optional(),
  calculation: calculationDefinition.nullable().optional(),
  id: uuid,
  campaignId: uuid,
  name: z.string().min(1).max(160),
  category: z.string().max(40),
  defaultQuantity: z.number().int().min(0).max(1_000_000),
  weightLbs: z.number().min(0).max(1_000_000),
  cost: z.number().min(0).max(100_000_000_000),
  techLevel: itemTechLevel.nullable().optional(),
  superscience: z.boolean().optional(),
  legalityClass: legalityClass.nullable().optional(),
  description: z.string().max(20_000).nullable(),
  source: z.string().max(40).nullable(),
  isArmor: z.boolean(),
  armor: armorData.nullable(),
  weaponData: weaponData.nullable(),
  isContainer: z.boolean(),
  hideawayCapacityLbs: z.number().min(0).max(1_000_000),
  weightReductionPercent: z.number().int().min(0).max(100),
  powerstoneData: powerstoneData.nullable(),
  magicItemData: magicItemData.nullable(),
  /** Enchantment instances and owned mechanical snapshots carried onto inventory copies. */
  enchantments: z.array(enchantmentRef).max(50).default([]),
  ...timestamps,
});

export const libraryItemCreate = z
  .object({
    ...libraryMetadataShape,
    calculation: calculationDefinition.nullable().optional(),
    name: z.string().min(1).max(160).trim(),
    category: z.string().max(40).trim().default('general'),
    defaultQuantity: z.number().int().min(0).max(1_000_000).default(1),
    weightLbs: z.number().min(0).max(1_000_000).default(0),
    cost: z.number().min(0).max(100_000_000_000).default(0),
    techLevel: itemTechLevel.nullable().optional(),
    superscience: z.boolean().optional(),
    legalityClass: legalityClass.nullable().optional(),
    description: z.string().max(20_000).nullable().optional(),
    source: z.string().max(40).trim().nullable().optional(),
    isArmor: z.boolean().default(false),
    armor: armorData.nullable().optional(),
    weaponData: weaponData.nullable().optional(),
    isContainer: z.boolean().default(false),
    hideawayCapacityLbs: z.number().min(0).max(1_000_000).default(0),
    weightReductionPercent: z.number().int().min(0).max(100).default(0),
    powerstoneData: powerstoneData.nullable().optional(),
    magicItemData: magicItemData.nullable().optional(),
    enchantments: z.array(enchantmentRef).max(50).default([]),
  })
  .strict();

export const libraryItemUpdate = patchOf(libraryItemCreate);

// ---------- Import / Export ----------

export const importMode = z.enum(['merge', 'replace']);

export const importSectionResult = z.object({
  created: z.number().int().nonnegative(),
  updated: z.number().int().nonnegative(),
  deleted: z.number().int().nonnegative(),
});

export const importResult = z.object({
  editionDecisions: z
    .array(
      z.object({
        section: z.string(),
        key: z.string(),
        sourceId: uuid.nullable(),
        decision: z.enum(['update_edition', 'create_separate_edition']),
      }),
    )
    .optional(),
  sources: importSectionResult.optional(),
  modifiers: importSectionResult.optional(),
  incomplete: z.number().int().nonnegative().optional(),
  mode: importMode,
  traits: importSectionResult,
  skills: importSectionResult,
  spells: importSectionResult,
  items: importSectionResult,
  languages: importSectionResult,
  techniques: importSectionResult,
  styles: importSectionResult,
  enchantments: importSectionResult,
  activeEffects: importSectionResult,
  races: importSectionResult.optional(),
  maneuvers: importSectionResult,
  buildTemplates: importSectionResult.optional(),
  /** Whether the opt-in `applyCampaignSettings` flag actually updated the
   * campaigns row (false when the flag was off or the doc had no `campaign`
   * block). */
  campaignSettingsApplied: z.boolean(),
});

function entrySchemas<C extends z.ZodObject, U extends z.ZodObject, O extends z.ZodObject>(
  createSchema: C,
  updateSchema: U,
  outSchema: O,
) {
  return { createSchema, updateSchema, outSchema };
}

/**
 * The editor, outbox and server use the same schema triple for each section.
 * Order matters: sourcebooks must exist before entries that refer to them.
 */
export const LIBRARY_SCHEMAS = {
  sources: entrySchemas(librarySourceCreate, librarySourceUpdate, librarySourceOut),
  modifiers: entrySchemas(libraryModifierCreate, libraryModifierUpdate, libraryModifierOut),
  traits: entrySchemas(libraryTraitCreate, libraryTraitUpdate, libraryTraitOut),
  skills: entrySchemas(librarySkillCreate, librarySkillUpdate, librarySkillOut),
  spells: entrySchemas(librarySpellCreate, librarySpellUpdate, librarySpellOut),
  items: entrySchemas(libraryItemCreate, libraryItemUpdate, libraryItemOut),
  languages: entrySchemas(libraryLanguageCreate, libraryLanguageUpdate, libraryLanguageOut),
  techniques: entrySchemas(libraryTechniqueCreate, libraryTechniqueUpdate, libraryTechniqueOut),
  styles: entrySchemas(libraryStyleCreate, libraryStyleUpdate, libraryStyleOut),
  enchantments: entrySchemas(
    libraryEnchantmentCreate,
    libraryEnchantmentUpdate,
    libraryEnchantmentOut,
  ),
  activeEffects: entrySchemas(
    activeEffectDefinitionCreate,
    activeEffectDefinitionUpdate,
    activeEffectDefinitionOut,
  ),
  races: entrySchemas(libraryRaceCreate, libraryRaceUpdate, libraryRaceOut),
  maneuvers: entrySchemas(libraryManeuverCreate, libraryManeuverUpdate, libraryManeuverOut),
  buildTemplates: entrySchemas(
    libraryBuildTemplateCreate,
    libraryBuildTemplateUpdate,
    libraryBuildTemplateOut,
  ),
} as const;
export type LibrarySectionKey = keyof typeof LIBRARY_SCHEMAS;
export const LIBRARY_SECTIONS = Object.keys(LIBRARY_SCHEMAS) as readonly LibrarySectionKey[];
export const librarySectionKey = z.enum(LIBRARY_SECTIONS);

/** Sourcebook records accompany their definitions, so they cannot be excluded. */
export const libraryImportExcludableSection = librarySectionKey.exclude(['sources']);

/** Campaign settings an import may apply; `name` is never imported. */
export const LIBRARY_IMPORT_CAMPAIGN_SETTINGS = [
  'description',
  'pointTarget',
  'disadvantageCap',
  'quirkCap',
  'manaLevel',
  'techLevel',
  'skillPrerequisitePolicy',
  'houseRules',
  'enforceAttributeCaps',
  'enforceLegalityClass',
] as const;
export type LibraryImportCampaignSetting = (typeof LIBRARY_IMPORT_CAMPAIGN_SETTINGS)[number];

const expectedEntryRevisions = z
  .array(
    z
      .object({
        id: uuid,
        revision: z.number().int().min(0),
        /** Display name, so a removal conflict can name the entry. */
        name: z.string().max(200).optional(),
      })
      .strict(),
  )
  .max(50_000);

/**
 * The library state the reviewer confirmed. Each listed section names every
 * entry the reviewer saw within the import scope; an added, removed or
 * re-revisioned entry in that scope rejects the import with 409. Campaign
 * settings compare the listed values with the current campaign row.
 */
export const libraryImportExpectation = z
  .object({
    entries: z.partialRecord(librarySectionKey, expectedEntryRevisions).default({}),
    campaign: z.partialRecord(z.enum(LIBRARY_IMPORT_CAMPAIGN_SETTINGS), z.unknown()).optional(),
  })
  .strict();
export type LibraryImportExpectation = z.infer<typeof libraryImportExpectation>;

export const libraryImportRequest = z.object({
  yaml: z
    .string()
    .min(1)
    .max(20 * 1024 * 1024),
  mode: importMode.default('merge'),
  sourceKeys: z.array(z.string().min(1).max(160)).min(1).max(30).optional(),
  /** Opt-in: apply settings from the doc's `campaign` block, never its `name`.
   * Default off so a routine content import can't silently rewrite campaign settings. */
  applyCampaignSettings: z.boolean().default(false),
  /**
   * Categories left exactly as they are at apply time, whatever the document
   * carries for them (including the `traits`/`skills`/`items` defaults). Replace
   * never prunes an excluded category.
   */
  excludeSections: z.array(libraryImportExcludableSection).max(12).optional(),
  /** Optional optimistic-concurrency precondition; see `libraryImportExpectation`. */
  expected: libraryImportExpectation.optional(),
});
export type LibraryImportRequest = z.input<typeof libraryImportRequest>;

export const libraryImportConflict = z.object({
  section: z.union([librarySectionKey, z.literal('campaign')]),
  /** Entry UUID, or the campaign setting name. */
  id: z.string(),
  name: z.string(),
  change: z.enum(['added', 'changed', 'removed']),
});
export type LibraryImportConflict = z.infer<typeof libraryImportConflict>;

export const libraryImportConflictBody = z.object({
  error: z.string(),
  conflicts: z.array(libraryImportConflict),
});

// ---------- YAML doc shape (versioned) ----------

/**
 * v1 docs (pre-effects), v2 docs (effects on traits/skills), v3 docs
 * (container/powerstone/magic-item item fields + campaign.manaLevel), v4
 * docs (languages + techniques + styles sections), v5 docs (item enchantments),
 * v6 docs (explicit skill defaults), v7 docs (weapon-scoped effects), and v8
 * docs (skill specialization policies and structured default matchers) all parse.
 * Schema unions on a literal version
 * field so older library files keep round-tripping without mutation.
 * Older docs that omit the newer fields get their defaults (empty
 * array / false / null) via the library*Create schemas.
 */
export const libraryYamlVersion = z.union([
  z.literal(1),
  z.literal(2),
  z.literal(3),
  z.literal(4),
  z.literal(5),
  z.literal(6),
  z.literal(7),
  z.literal(8),
  z.literal(9),
  z.literal(10),
  z.literal(11),
  z.literal(12),
  z.literal(13),
  z.literal(14),
  z.literal(15),
  z.literal(16),
  z.literal(17),
]);

export const librarySourceScope = z
  .object({
    kind: z.literal('sources'),
    sourceKeys: z.array(z.string().trim().min(1).max(160)).min(1).max(30),
  })
  .strict();

export const libraryYamlDoc = z
  .object({
    version: libraryYamlVersion,
    scope: librarySourceScope.optional(),
    campaign: z
      .object({
        name: z.string().min(1).max(120).optional(),
        description: z.string().max(20_000).nullable().optional(),
        pointTarget: z.number().int().nullable().optional(),
        disadvantageCap: z.number().int().nullable().optional(),
        quirkCap: z.number().int().nullable().optional(),
        /** Ambient mana level (Basic Set p. 235); reuses the campaign schema's enum. */
        manaLevel: z.enum(MANA_LEVELS).optional(),
        houseRules: campaignHouseRules.optional(),
        /** Campaign-wide tech level (Basic Set p. 513). */
        techLevel: z.number().int().min(0).max(12).nullable().optional(),
        skillPrerequisitePolicy: z.enum(['block', 'warn']).optional(),
        /** Purchased-attribute cap enforcement (Basic Set pp. B14-B16). */
        enforceAttributeCaps: z.boolean().optional(),
        enforceLegalityClass: z.boolean().optional(),
      })
      .strict()
      .optional(),
    library: z
      .object({
        sources: z
          .array(librarySourceCreate.extend({ key: z.string().trim().min(1).max(160) }))
          .optional(),
        modifiers: z.array(portableLibraryEntry(libraryModifierCreate)).optional(),
        traits: z.array(portableLibraryEntry(libraryTraitCreate)).default([]),
        skills: z.array(portableLibraryEntry(librarySkillCreate)).default([]),
        /** Optional (no default): pre-spell-library exports lack this
         * section, and a replace-mode import must be able to tell "no
         * spells section" (leave existing spells alone) apart from an
         * explicit empty list (delete them all). */
        spells: z.array(portableLibraryEntry(librarySpellCreate)).optional(),
        items: z.array(portableLibraryEntry(libraryItemCreate)).default([]),
        /** Optional for the same reason as `spells`: pre-v4 exports have no
         * languages section, and a replace-mode import of one of those files
         * must not wipe the campaign's language library. */
        languages: z.array(portableLibraryEntry(libraryLanguageCreate)).optional(),
        /** Optional for the same reason as `languages`. */
        techniques: z.array(portableLibraryEntry(libraryTechniqueCreate)).optional(),
        /** Optional for the same reason as `languages`. */
        styles: z.array(portableLibraryEntry(libraryStyleCreate)).optional(),
        /** Reusable typed enchantment definitions were added in v10. */
        enchantments: z.array(portableLibraryEntry(libraryEnchantmentCreate)).optional(),
        activeEffects: z.array(portableLibraryEntry(activeEffectDefinitionCreate)).optional(),
        races: z.array(portableLibraryEntry(libraryRaceCreate)).optional(),
        /** Omitting this section preserves existing maneuvers even in replace mode. */
        maneuvers: z.array(portableLibraryEntry(libraryManeuverCreate)).optional(),
        /** Build templates were added in v17. */
        buildTemplates: z.array(portableLibraryEntry(libraryBuildTemplateCreate)).optional(),
      })
      .strict(),
  })
  .strict();

export type LibraryTraitOut = z.infer<typeof libraryTraitOut>;
export type LibraryTraitCreate = z.infer<typeof libraryTraitCreate>;
export type LibraryTraitUpdate = z.infer<typeof libraryTraitUpdate>;
export type LibrarySkillOut = z.infer<typeof librarySkillOut>;
export type LibrarySkillCreate = z.infer<typeof librarySkillCreate>;
export type LibrarySkillUpdate = z.infer<typeof librarySkillUpdate>;
export type LibrarySpellOut = z.infer<typeof librarySpellOut>;
export type LibrarySpellCreate = z.infer<typeof librarySpellCreate>;
export type LibrarySpellUpdate = z.infer<typeof librarySpellUpdate>;
export type LibraryTechniqueOut = z.infer<typeof libraryTechniqueOut>;
export type LibraryTechniqueCreate = z.infer<typeof libraryTechniqueCreate>;
export type LibraryTechniqueUpdate = z.infer<typeof libraryTechniqueUpdate>;
export type LibraryStyleOut = z.infer<typeof libraryStyleOut>;
export type LibraryStyleCreate = z.infer<typeof libraryStyleCreate>;
export type LibraryStyleUpdate = z.infer<typeof libraryStyleUpdate>;
export type LibraryLanguageOut = z.infer<typeof libraryLanguageOut>;
export type LibraryLanguageCreate = z.infer<typeof libraryLanguageCreate>;
export type LibraryLanguageUpdate = z.infer<typeof libraryLanguageUpdate>;
export type LibraryItemOut = z.infer<typeof libraryItemOut>;
export type LibraryItemCreate = z.infer<typeof libraryItemCreate>;
export type LibraryItemUpdate = z.infer<typeof libraryItemUpdate>;
export type LibraryEnchantmentOut = z.infer<typeof libraryEnchantmentOut>;
export type LibraryEnchantmentCreate = z.infer<typeof libraryEnchantmentCreate>;
export type LibraryEnchantmentUpdate = z.infer<typeof libraryEnchantmentUpdate>;
export type ImportMode = z.infer<typeof importMode>;
export type ImportResult = z.infer<typeof importResult>;
export type LibraryImportConflictBody = z.infer<typeof libraryImportConflictBody>;
export type LibraryYamlDoc = z.infer<typeof libraryYamlDoc>;

/**
 * Exhaustive portability manifest. `satisfies Record<keyof …, true>` makes a
 * schema field addition a compile error until import/export ownership is made
 * explicit; the YAML tests also compare these keys to the runtime Zod shapes.
 */
export const libraryPortableFieldManifest = {
  maneuvers: {
    key: true,
    sourceId: true,
    sourceLocator: true,
    status: true,
    role: true,
    preferredEdition: true,
    restricted: true,
    extraction: true,
    name: true,
    description: true,
    source: true,
    eligibility: true,
    mechanics: true,
    procedures: true,
    variants: true,
  } satisfies Record<keyof z.infer<typeof libraryManeuverCreate>, true>,
  buildTemplates: {
    key: true,
    sourceId: true,
    sourceLocator: true,
    status: true,
    role: true,
    preferredEdition: true,
    restricted: true,
    extraction: true,
    name: true,
    plan: true,
    printedPoints: true,
    description: true,
    source: true,
    tags: true,
  } satisfies Record<keyof z.infer<typeof libraryBuildTemplateCreate>, true>,
  races: {
    key: true,
    sourceId: true,
    sourceLocator: true,
    status: true,
    role: true,
    preferredEdition: true,
    restricted: true,
    extraction: true,
    name: true,
    description: true,
    source: true,
    kind: true,
    points: true,
    attributeModifiers: true,
    traits: true,
    skills: true,
    features: true,
    effects: true,
    variants: true,
    forms: true,
    compatibleRaceKeys: true,
    removesTraits: true,
    removesSkills: true,
    tags: true,
  } satisfies Record<keyof z.infer<typeof libraryRaceCreate>, true>,
  sources: {
    name: true,
    abbreviation: true,
    edition: true,
    priority: true,
    notes: true,
  } satisfies Record<keyof z.infer<typeof librarySourceCreate>, true>,
  modifiers: {
    key: true,
    sourceId: true,
    sourceLocator: true,
    status: true,
    role: true,
    preferredEdition: true,
    restricted: true,
    extraction: true,
    name: true,
    category: true,
    description: true,
    source: true,
    tags: true,
    group: true,
    costType: true,
    calculation: true,
    applicability: true,
  } satisfies Record<keyof z.infer<typeof libraryModifierCreate>, true>,
  activeEffects: {
    key: true,
    sourceId: true,
    sourceLocator: true,
    status: true,
    role: true,
    preferredEdition: true,
    restricted: true,
    extraction: true,
    name: true,
    description: true,
    source: true,
    tags: true,
    effects: true,
    capabilities: true,
    duration: true,
    stacking: true,
  } satisfies Record<keyof z.infer<typeof activeEffectDefinitionCreate>, true>,
  campaign: {
    name: true,
    description: true,
    pointTarget: true,
    disadvantageCap: true,
    quirkCap: true,
    manaLevel: true,
    houseRules: true,
    techLevel: true,
    skillPrerequisitePolicy: true,
    enforceAttributeCaps: true,
    enforceLegalityClass: true,
  } satisfies Record<keyof NonNullable<LibraryYamlDoc['campaign']>, true>,
  traits: {
    calculation: true,
    key: true,
    sourceId: true,
    sourceLocator: true,
    status: true,
    role: true,
    preferredEdition: true,
    restricted: true,
    extraction: true,
    name: true,
    kind: true,
    basePoints: true,
    pointsPerLevel: true,
    maxLevel: true,
    description: true,
    source: true,
    availableModifiers: true,
    variants: true,
    effects: true,
    tags: true,
  } satisfies Record<keyof LibraryTraitCreate, true>,
  skills: {
    key: true,
    sourceId: true,
    sourceLocator: true,
    status: true,
    role: true,
    preferredEdition: true,
    restricted: true,
    extraction: true,
    name: true,
    attribute: true,
    difficulty: true,
    techLevel: true,
    description: true,
    source: true,
    defaultSpecialization: true,
    specializationPolicy: true,
    defaults: true,
    prerequisites: true,
    prerequisiteRules: true,
    techLevelPolicy: true,
    groups: true,
    tags: true,
    procedures: true,
    situationalModifiers: true,
    effects: true,
  } satisfies Record<keyof LibrarySkillCreate, true>,
  spells: {
    key: true,
    sourceId: true,
    sourceLocator: true,
    status: true,
    role: true,
    preferredEdition: true,
    restricted: true,
    extraction: true,
    name: true,
    college: true,
    spellClasses: true,
    resistedBy: true,
    difficulty: true,
    baseEnergyCost: true,
    maintenanceCost: true,
    castingTime: true,
    duration: true,
    prerequisites: true,
    description: true,
    source: true,
  } satisfies Record<keyof LibrarySpellCreate, true>,
  items: {
    calculation: true,
    key: true,
    sourceId: true,
    sourceLocator: true,
    status: true,
    role: true,
    preferredEdition: true,
    restricted: true,
    extraction: true,
    name: true,
    category: true,
    defaultQuantity: true,
    weightLbs: true,
    cost: true,
    techLevel: true,
    superscience: true,
    legalityClass: true,
    description: true,
    source: true,
    isArmor: true,
    armor: true,
    weaponData: true,
    isContainer: true,
    hideawayCapacityLbs: true,
    weightReductionPercent: true,
    powerstoneData: true,
    magicItemData: true,
    enchantments: true,
  } satisfies Record<keyof LibraryItemCreate, true>,
  enchantments: {
    key: true,
    sourceId: true,
    sourceLocator: true,
    status: true,
    role: true,
    preferredEdition: true,
    restricted: true,
    extraction: true,
    name: true,
    description: true,
    source: true,
    tags: true,
    applicability: true,
    effects: true,
    levels: true,
    stackingPolicy: true,
  } satisfies Record<keyof LibraryEnchantmentCreate, true>,
  languages: {
    key: true,
    sourceId: true,
    sourceLocator: true,
    status: true,
    role: true,
    preferredEdition: true,
    restricted: true,
    extraction: true,
    name: true,
    description: true,
    source: true,
    isSignLanguage: true,
  } satisfies Record<keyof LibraryLanguageCreate, true>,
  techniques: {
    key: true,
    sourceId: true,
    sourceLocator: true,
    status: true,
    role: true,
    preferredEdition: true,
    restricted: true,
    extraction: true,
    name: true,
    defaultSkillName: true,
    difficulty: true,
    maxLevel: true,
    defaultModifier: true,
    description: true,
    source: true,
    prereq: true,
  } satisfies Record<keyof LibraryTechniqueCreate, true>,
  styles: {
    key: true,
    sourceId: true,
    sourceLocator: true,
    status: true,
    role: true,
    preferredEdition: true,
    restricted: true,
    extraction: true,
    name: true,
    description: true,
    source: true,
    techniques: true,
    perks: true,
    skills: true,
  } satisfies Record<keyof LibraryStyleCreate, true>,
} as const;
