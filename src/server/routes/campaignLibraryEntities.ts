import { fixedCalculation, legacyTraitCalculation } from '../../shared/domain/calculation.ts';
import { libraryEntryKey, libraryMetadataValues } from '../../shared/domain/libraryIdentity.ts';
import { validateRaceDefinition } from '../../shared/domain/race.ts';
import { withLegacyModifiers } from '../../shared/domain/skillProcedures.ts';
import { normalizeWeaponData } from '../../shared/domain/weaponModes.ts';
import {
  activeEffectDefinitionCreate,
  activeEffectDefinitionOut,
  activeEffectDefinitionUpdate,
} from '../../shared/schemas/activeEffects.ts';
import {
  type LibraryMetadata,
  libraryModifierCreate,
  libraryModifierOut,
  libraryModifierUpdate,
  librarySourceCreate,
  librarySourceOut,
  librarySourceUpdate,
} from '../../shared/schemas/libraryMetadata.ts';
import {
  type LibraryManeuverCreate,
  type LibraryManeuverOut,
  libraryManeuverCreate,
  libraryManeuverOut,
  libraryManeuverUpdate,
} from '../../shared/schemas/maneuver.ts';
import { libraryRaceCreate, libraryRaceOut, libraryRaceUpdate } from '../../shared/schemas/race.ts';
import { campaignLibraryModifiers, campaignLibrarySources } from '../db/schema.ts';
import { campaignLibraryRaces } from '../db/schema.ts';
import { campaignLibraryActiveEffects } from '../db/schema.ts';
import { buildTemplateEntity } from '../services/buildTemplateLibrary/entity.ts';
/**
 * Per-entity configuration for every campaign-library category.  `campaignLibraryCrud.ts` consumes these configs
 * to register the POST/PATCH/DELETE routes and drive the YAML
 * upsert-by-key import loop generically; `campaignLibrary.ts` uses them
 * for the GET list, YAML export, and import handlers.
 *
 * Each config centralizes, in one place per entity, the four things that
 * used to be hand-duplicated: the row→DTO mapper, the insert-values
 * builder (shared by POST and YAML import-insert), the full-replace
 * editable-fields builder (shared by YAML import-update), and the
 * row→YAML-create mapper (used by export).
 */

import type { z } from '@hono/zod-openapi';
import { type SQL, asc } from 'drizzle-orm';
import type { AnyPgColumn, PgTable } from 'drizzle-orm/pg-core';
import { HTTPException } from 'hono/http-exception';
import { validateLibrarySkillSpecializationDefault } from '../../shared/domain/librarySkillSpecializations.ts';
import {
  type LibraryEnchantmentCreate,
  type LibraryEnchantmentOut,
  type LibraryEnchantmentUpdate,
  type LibraryItemCreate,
  type LibraryItemOut,
  type LibraryItemUpdate,
  type LibraryLanguageCreate,
  type LibraryLanguageOut,
  type LibraryLanguageUpdate,
  type LibrarySectionKey,
  type LibrarySkillCreate,
  type LibrarySkillOut,
  type LibrarySkillUpdate,
  type LibrarySpellCreate,
  type LibrarySpellOut,
  type LibrarySpellUpdate,
  type LibraryStyleCreate,
  type LibraryStyleOut,
  type LibraryStyleUpdate,
  type LibraryTechniqueCreate,
  type LibraryTechniqueOut,
  type LibraryTechniqueUpdate,
  type LibraryTraitCreate,
  type LibraryTraitOut,
  type LibraryTraitUpdate,
  libraryEnchantmentCreate,
  libraryEnchantmentOut,
  libraryEnchantmentUpdate,
  libraryItemCreate,
  libraryItemOut,
  libraryItemUpdate,
  libraryLanguageCreate,
  libraryLanguageOut,
  libraryLanguageUpdate,
  librarySkillCreate,
  librarySkillOut,
  librarySkillUpdate,
  librarySpellCreate,
  librarySpellOut,
  librarySpellUpdate,
  libraryStyleCreate,
  libraryStyleOut,
  libraryStyleUpdate,
  libraryTechniqueCreate,
  libraryTechniqueOut,
  libraryTechniqueUpdate,
  libraryTraitCreate,
  libraryTraitOut,
  libraryTraitUpdate,
} from '../../shared/schemas/campaignLibrary.ts';
import type { LibraryEntityClass } from '../../shared/schemas/sync.ts';
import type { AuditTx } from '../db/auditContext.ts';
import {
  campaignLibraryEnchantments,
  campaignLibraryItems,
  campaignLibraryLanguages,
  campaignLibraryManeuvers,
  campaignLibrarySkills,
  campaignLibrarySpells,
  campaignLibraryStyles,
  campaignLibraryTechniques,
  campaignLibraryTraits,
} from '../db/schema.ts';
import { hydrateItemEnchantmentDefinitions } from '../services/libraryReferences.ts';

/** The columns every campaign-library table needs for the generic factory. */
export type LibraryTable = PgTable & {
  readonly id: AnyPgColumn;
  readonly campaignId: AnyPgColumn;
};

export interface LibraryEntityConfig<
  TTable extends LibraryTable,
  TCreate,
  TUpdate,
  TOut,
  TParamName extends string = string,
> {
  /** URL segment: `/campaigns/{id}/library/{pathSegment}`. */
  readonly pathSegment: string;
  /** Path param name for the item id, e.g. `traitId`. */
  readonly paramName: TParamName;
  /** Singular label used in 404 messages: `"<entityLabel> not found"`. */
  readonly entityLabel: string;
  /** Key into the YAML doc's `library` object and the import-result payload. */
  readonly yamlKey: LibrarySectionKey;
  readonly table: TTable;
  /** List ordering for `GET /campaigns/{id}/library`. */
  readonly orderBy: readonly SQL[];
  // The `any` third (Input) type param is deliberate: these fields hold the
  // real exported schemas (e.g. `libraryTraitCreate`), whose Zod *input*
  // type (pre-default-resolution) differs from its *output* type (T).
  // Constraining Input to `T` here would reject every schema with a
  // `.default()`, so only the output shape — the one callers actually see
  // from `.parse()` / `c.req.valid()` — is pinned.
  readonly createSchema: z.ZodType<TCreate, unknown>;
  readonly updateSchema: z.ZodType<TUpdate, unknown>;
  readonly outSchema: z.ZodType<TOut, unknown>;
  /** Numeric/decimal columns that need `String(...)` before a Drizzle `.set()`. */
  readonly stringifyKeys?: readonly string[];
  readonly summaries: {
    readonly post: string;
    readonly patch: string;
    readonly delete: string;
  };
  readonly toOut: (row: TTable['$inferSelect']) => TOut;
  /** Cross-field checks that require either the full create body or persisted row. */
  readonly validateCreate?: (body: TCreate) => void;
  readonly validateRow?: (row: TTable['$inferSelect']) => void;
  /** Natural key for YAML upsert matching (lowercased name, +kind for traits). */
  readonly keyOf: (
    input: LibraryMetadata & {
      readonly id?: string;
      readonly name: string;
      readonly kind?: string;
    },
  ) => string;
  /** Values for a new row — shared by the POST route and YAML import-insert. */
  readonly toInsertValues: (campaignId: string, body: TCreate) => TTable['$inferInsert'];
  /** Full-replace editable fields — used by YAML import-update (not PATCH, which diffs via `buildPatchSet`). */
  readonly toUpdateValues: (body: TCreate) => Record<string, unknown>;
  /** Normalize compatibility fields before a partial REST/MCP PATCH. */
  readonly normalizePatch?: (body: TUpdate) => Record<string, unknown>;
  /** Resolve campaign-local references inside an audited transaction. */
  readonly prepareValues?: (
    tx: AuditTx,
    campaignId: string,
    body: TCreate | TUpdate,
    existing?: TTable['$inferSelect'],
  ) => Promise<TCreate | TUpdate>;
  /** Row → YAML-create shape, used by the export mapper. */
  readonly rowToCreate: (row: TTable['$inferSelect']) => TCreate;
}

// ===================== traits =====================

function traitEditableFields(body: LibraryTraitCreate) {
  return {
    calculation:
      body.calculation ??
      ((body.status ?? 'complete') === 'complete'
        ? legacyTraitCalculation(body.basePoints, body.pointsPerLevel, body.maxLevel)
        : null),
    ...libraryMetadataValues(body),
    basePoints: body.basePoints ?? 0,
    pointsPerLevel: body.pointsPerLevel ?? null,
    maxLevel: body.maxLevel ?? null,
    description: body.description ?? null,
    source: body.source ?? null,
    availableModifiers: (body.availableModifiers ?? []).map((m) => ({
      ...m,
      calculation:
        m.calculation ??
        fixedCalculation({
          modifier: { value: m.costValue, unit: m.costType === 'flat' ? 'points' : 'percentage' },
        }),
    })),
    variants: body.variants ?? [],
    effects: body.effects ?? [],
    tags: body.tags ?? [],
  } satisfies Record<Exclude<keyof LibraryTraitCreate, 'name' | 'kind'>, unknown>;
}

export const traitEntity: LibraryEntityConfig<
  typeof campaignLibraryTraits,
  LibraryTraitCreate,
  LibraryTraitUpdate,
  LibraryTraitOut,
  'traitId'
> = {
  pathSegment: 'traits',
  paramName: 'traitId',
  entityLabel: 'trait',
  yamlKey: 'traits',
  table: campaignLibraryTraits,
  orderBy: [asc(campaignLibraryTraits.kind), asc(campaignLibraryTraits.name)],
  createSchema: libraryTraitCreate,
  updateSchema: libraryTraitUpdate,
  outSchema: libraryTraitOut,
  summaries: {
    post: 'Add a library trait (owner only)',
    patch: 'Update a library trait (owner only)',
    delete: 'Delete a library trait (owner only)',
  },
  toOut: (row) =>
    libraryTraitOut.parse({
      calculation: row.calculation,
      ...libraryMetadataValues(row),
      revision: Number(row.revision),
      id: row.id,
      campaignId: row.campaignId,
      name: row.name,
      kind: row.kind,
      basePoints: row.basePoints,
      pointsPerLevel: row.pointsPerLevel,
      maxLevel: row.maxLevel,
      description: row.description,
      source: row.source,
      availableModifiers: row.availableModifiers ?? [],
      variants: row.variants ?? [],
      effects: row.effects ?? [],
      tags: row.tags ?? [],
      createdAt: row.createdAt.toISOString(),
      updatedAt: row.updatedAt.toISOString(),
    }),
  keyOf: libraryEntryKey,
  toInsertValues: (campaignId, body) => ({
    campaignId,
    name: body.name,
    kind: body.kind,
    ...traitEditableFields(body),
  }),
  toUpdateValues: (body) => traitEditableFields(body),
  rowToCreate: (row) =>
    libraryTraitCreate.parse({
      calculation: row.calculation,
      ...libraryMetadataValues(row),
      name: row.name,
      kind: row.kind,
      basePoints: row.basePoints,
      pointsPerLevel: row.pointsPerLevel ?? undefined,
      maxLevel: row.maxLevel ?? undefined,
      description: row.description ?? undefined,
      source: row.source ?? undefined,
      availableModifiers: row.availableModifiers ?? [],
      variants: row.variants ?? [],
      effects: row.effects ?? [],
      tags: row.tags ?? [],
    }),
};

// ===================== skills =====================

function skillEditableFields(body: LibrarySkillCreate) {
  const techLevelPolicy =
    body.techLevelPolicy ??
    (body.techLevel == null
      ? { kind: 'not_applicable' as const }
      : { kind: 'fixed' as const, techLevel: body.techLevel });
  return {
    ...libraryMetadataValues(body),
    attribute: body.attribute,
    difficulty: body.difficulty,
    techLevel: techLevelPolicy.kind === 'fixed' ? techLevelPolicy.techLevel : null,
    techLevelPolicy,
    description: body.description ?? null,
    source: body.source ?? null,
    defaultSpecialization: body.defaultSpecialization ?? null,
    specializationPolicy:
      body.specializationPolicy ??
      (body.defaultSpecialization
        ? { kind: 'optional_freeform' as const }
        : { kind: 'none' as const }),
    defaults: body.defaults ?? null,
    prerequisites: body.prerequisites ?? null,
    prerequisiteRules: body.prerequisiteRules ?? null,
    groups: body.groups ?? [],
    tags: body.tags ?? [],
    procedures: body.procedures ?? withLegacyModifiers(undefined, body.situationalModifiers ?? []),
    situationalModifiers: body.situationalModifiers ?? [],
    effects: body.effects ?? [],
  } satisfies Record<Exclude<keyof LibrarySkillCreate, 'name'>, unknown>;
}

export const skillEntity: LibraryEntityConfig<
  typeof campaignLibrarySkills,
  LibrarySkillCreate,
  LibrarySkillUpdate,
  LibrarySkillOut,
  'skillId'
> = {
  pathSegment: 'skills',
  paramName: 'skillId',
  entityLabel: 'skill',
  yamlKey: 'skills',
  table: campaignLibrarySkills,
  orderBy: [asc(campaignLibrarySkills.name)],
  createSchema: librarySkillCreate,
  updateSchema: librarySkillUpdate,
  outSchema: librarySkillOut,
  summaries: {
    post: 'Add a library skill (owner only)',
    patch: 'Update a library skill (owner only)',
    delete: 'Delete a library skill (owner only)',
  },
  toOut: (row) =>
    librarySkillOut.parse({
      ...libraryMetadataValues(row),
      id: row.id,
      campaignId: row.campaignId,
      name: row.name,
      attribute: row.attribute,
      difficulty: row.difficulty,
      techLevel: row.techLevel,
      techLevelPolicy: row.techLevelPolicy,
      description: row.description,
      source: row.source,
      defaultSpecialization: row.defaultSpecialization,
      specializationPolicy: row.specializationPolicy,
      defaults: row.defaults,
      prerequisites: row.prerequisites,
      prerequisiteRules: row.prerequisiteRules,
      groups: row.groups,
      tags: row.tags,
      procedures: row.procedures,
      situationalModifiers: row.situationalModifiers ?? [],
      effects: row.effects ?? [],
      createdAt: row.createdAt.toISOString(),
      updatedAt: row.updatedAt.toISOString(),
    }),
  validateCreate: (body) => {
    try {
      validateLibrarySkillSpecializationDefault(
        body.name,
        body.specializationPolicy,
        body.defaultSpecialization,
      );
    } catch (error) {
      throw new HTTPException(400, { message: (error as Error).message });
    }
  },
  validateRow: (row) => {
    try {
      validateLibrarySkillSpecializationDefault(
        row.name,
        row.specializationPolicy,
        row.defaultSpecialization,
      );
    } catch (error) {
      throw new HTTPException(400, { message: (error as Error).message });
    }
  },
  keyOf: libraryEntryKey,
  toInsertValues: (campaignId, body) => ({
    campaignId,
    name: body.name,
    ...skillEditableFields(body),
  }),
  toUpdateValues: (body) => skillEditableFields(body),
  prepareValues: async (_tx, _campaignId, body, existing) =>
    body.situationalModifiers !== undefined && body.procedures === undefined
      ? {
          ...body,
          procedures: withLegacyModifiers(existing?.procedures, body.situationalModifiers),
        }
      : body,
  normalizePatch: (body) => {
    const normalized = { ...body } as Record<string, unknown>;

    if (body.techLevelPolicy !== undefined) {
      normalized.techLevel =
        body.techLevelPolicy.kind === 'fixed' ? body.techLevelPolicy.techLevel : null;
    } else if (body.techLevel !== undefined) {
      normalized.techLevelPolicy =
        body.techLevel == null
          ? { kind: 'not_applicable' as const }
          : { kind: 'fixed' as const, techLevel: body.techLevel };
    }
    return normalized;
  },
  rowToCreate: (row) =>
    librarySkillCreate.parse({
      ...libraryMetadataValues(row),
      name: row.name,
      attribute: row.attribute,
      difficulty: row.difficulty,
      techLevel: row.techLevel ?? undefined,
      techLevelPolicy: row.techLevelPolicy,
      description: row.description ?? undefined,
      source: row.source ?? undefined,
      defaultSpecialization: row.defaultSpecialization ?? undefined,
      specializationPolicy: row.specializationPolicy,
      defaults: row.defaults,
      prerequisites: row.prerequisites ?? undefined,
      prerequisiteRules: row.prerequisiteRules ?? undefined,
      groups: row.groups ?? [],
      tags: row.tags ?? [],
      procedures: row.procedures,
      situationalModifiers: row.situationalModifiers ?? [],
      effects: row.effects ?? [],
    }),
};

// ===================== spells =====================

function spellEditableFields(body: LibrarySpellCreate) {
  return {
    ...libraryMetadataValues(body),
    college: body.college ?? null,
    spellClasses: body.spellClasses ?? null,
    resistedBy: body.resistedBy ?? null,
    difficulty: body.difficulty ?? 'H',
    baseEnergyCost: body.baseEnergyCost ?? 1,
    maintenanceCost: body.maintenanceCost ?? null,
    castingTime: body.castingTime ?? null,
    duration: body.duration ?? null,
    prerequisites: body.prerequisites ?? null,
    description: body.description ?? null,
    source: body.source ?? null,
  } satisfies Record<Exclude<keyof LibrarySpellCreate, 'name'>, unknown>;
}

export const spellEntity: LibraryEntityConfig<
  typeof campaignLibrarySpells,
  LibrarySpellCreate,
  LibrarySpellUpdate,
  LibrarySpellOut,
  'spellId'
> = {
  pathSegment: 'spells',
  paramName: 'spellId',
  entityLabel: 'spell',
  yamlKey: 'spells',
  table: campaignLibrarySpells,
  orderBy: [asc(campaignLibrarySpells.name)],
  createSchema: librarySpellCreate,
  updateSchema: librarySpellUpdate,
  outSchema: librarySpellOut,
  summaries: {
    post: 'Add a library spell (owner only)',
    patch: 'Update a library spell (owner only)',
    delete: 'Delete a library spell (owner only)',
  },
  toOut: (row) =>
    librarySpellOut.parse({
      ...libraryMetadataValues(row),
      id: row.id,
      campaignId: row.campaignId,
      name: row.name,
      college: row.college,
      spellClasses: row.spellClasses,
      resistedBy: row.resistedBy,
      difficulty: row.difficulty,
      baseEnergyCost: row.baseEnergyCost,
      maintenanceCost: row.maintenanceCost,
      castingTime: row.castingTime,
      duration: row.duration,
      prerequisites: row.prerequisites,
      description: row.description,
      source: row.source,
      createdAt: row.createdAt.toISOString(),
      updatedAt: row.updatedAt.toISOString(),
    }),
  keyOf: libraryEntryKey,
  toInsertValues: (campaignId, body) => ({
    campaignId,
    name: body.name,
    ...spellEditableFields(body),
  }),
  toUpdateValues: (body) => spellEditableFields(body),
  rowToCreate: (row) =>
    librarySpellCreate.parse({
      ...libraryMetadataValues(row),
      name: row.name,
      college: row.college ?? undefined,
      spellClasses: row.spellClasses ?? undefined,
      resistedBy: row.resistedBy ?? undefined,
      difficulty: row.difficulty,
      baseEnergyCost: row.baseEnergyCost,
      maintenanceCost: row.maintenanceCost ?? undefined,
      castingTime: row.castingTime ?? undefined,
      duration: row.duration ?? undefined,
      prerequisites: row.prerequisites ?? undefined,
      description: row.description ?? undefined,
      source: row.source ?? undefined,
    }),
};

// ===================== enchantments =====================

function enchantmentEditableFields(body: LibraryEnchantmentCreate) {
  return {
    ...libraryMetadataValues(body),
    description: body.description ?? null,
    source: body.source ?? null,
    tags: body.tags ?? [],
    applicability: body.applicability ?? 'any',
    effects: body.effects ?? [],
    levels: body.levels ?? [],
    stackingPolicy: body.stackingPolicy ?? { kind: 'stack' as const },
  } satisfies Record<Exclude<keyof LibraryEnchantmentCreate, 'name'>, unknown>;
}

export const enchantmentEntity: LibraryEntityConfig<
  typeof campaignLibraryEnchantments,
  LibraryEnchantmentCreate,
  LibraryEnchantmentUpdate,
  LibraryEnchantmentOut,
  'enchantmentId'
> = {
  pathSegment: 'enchantments',
  paramName: 'enchantmentId',
  entityLabel: 'enchantment',
  yamlKey: 'enchantments',
  table: campaignLibraryEnchantments,
  orderBy: [asc(campaignLibraryEnchantments.name)],
  createSchema: libraryEnchantmentCreate,
  updateSchema: libraryEnchantmentUpdate,
  outSchema: libraryEnchantmentOut,
  summaries: {
    post: 'Add a library enchantment (owner only)',
    patch: 'Update a library enchantment (owner only)',
    delete: 'Delete a library enchantment (owner only)',
  },
  toOut: (row) =>
    libraryEnchantmentOut.parse({
      ...libraryMetadataValues(row),
      id: row.id,
      campaignId: row.campaignId,
      name: row.name,
      description: row.description,
      source: row.source,
      tags: row.tags,
      applicability: row.applicability,
      effects: row.effects,
      levels: row.levels,
      stackingPolicy: row.stackingPolicy,
      revision: Number(row.revision),
      createdAt: row.createdAt.toISOString(),
      updatedAt: row.updatedAt.toISOString(),
    }),
  keyOf: libraryEntryKey,
  toInsertValues: (campaignId, body) => ({
    campaignId,
    name: body.name,
    ...enchantmentEditableFields(body),
  }),
  toUpdateValues: (body) => enchantmentEditableFields(body),
  rowToCreate: (row) =>
    libraryEnchantmentCreate.parse({
      ...libraryMetadataValues(row),
      name: row.name,
      description: row.description ?? undefined,
      source: row.source ?? undefined,
      tags: row.tags,
      applicability: row.applicability,
      effects: row.effects,
      levels: row.levels,
      stackingPolicy: row.stackingPolicy,
    }),
};

// ===================== items =====================

function itemEditableFields(body: LibraryItemCreate) {
  return {
    calculation:
      body.calculation ??
      ((body.status ?? 'complete') === 'complete'
        ? fixedCalculation({
            cost: { value: body.cost, unit: 'currency' },
            weightLbs: { value: body.weightLbs, unit: 'pounds' },
          })
        : null),
    ...libraryMetadataValues(body),
    category: body.category ?? 'general',
    defaultQuantity: body.defaultQuantity ?? 1,
    weightLbs: String(body.weightLbs ?? 0),
    cost: String(body.cost ?? 0),
    techLevel: body.techLevel,
    superscience: body.superscience,
    legalityClass: body.legalityClass,
    description: body.description ?? null,
    source: body.source ?? null,
    isArmor: body.isArmor ?? false,
    armor: body.armor ?? null,
    weaponData: normalizeWeaponData(body.weaponData),
    isContainer: body.isContainer ?? false,
    hideawayCapacityLbs: String(body.hideawayCapacityLbs ?? 0),
    weightReductionPercent: body.weightReductionPercent ?? 0,
    powerstoneData: body.powerstoneData ?? null,
    magicItemData: body.magicItemData ?? null,
    enchantments: body.enchantments ?? [],
  } satisfies Record<Exclude<keyof LibraryItemCreate, 'name'>, unknown>;
}

export const itemEntity: LibraryEntityConfig<
  typeof campaignLibraryItems,
  LibraryItemCreate,
  LibraryItemUpdate,
  LibraryItemOut,
  'itemId'
> = {
  pathSegment: 'items',
  paramName: 'itemId',
  entityLabel: 'item',
  yamlKey: 'items',
  table: campaignLibraryItems,
  orderBy: [asc(campaignLibraryItems.name)],
  createSchema: libraryItemCreate,
  updateSchema: libraryItemUpdate,
  outSchema: libraryItemOut,
  stringifyKeys: ['weightLbs', 'cost', 'hideawayCapacityLbs'],
  summaries: {
    post: 'Add a library item (owner only)',
    patch: 'Update a library item (owner only)',
    delete: 'Delete a library item (owner only)',
  },
  prepareValues: (tx, campaignId, body, existing) =>
    hydrateItemEnchantmentDefinitions(tx, campaignId, body, existing),
  toOut: (row) =>
    libraryItemOut.parse({
      revision: Number(row.revision),
      calculation: row.calculation,
      ...libraryMetadataValues(row),
      id: row.id,
      campaignId: row.campaignId,
      name: row.name,
      category: row.category,
      defaultQuantity: row.defaultQuantity,
      weightLbs: Number(row.weightLbs),
      cost: Number(row.cost),
      techLevel: row.techLevel,
      superscience: row.superscience,
      legalityClass: row.legalityClass,
      description: row.description,
      source: row.source,
      isArmor: row.isArmor,
      armor: row.armor ?? null,
      weaponData: normalizeWeaponData(row.weaponData),
      isContainer: row.isContainer,
      hideawayCapacityLbs: Number(row.hideawayCapacityLbs),
      weightReductionPercent: row.weightReductionPercent,
      powerstoneData: row.powerstoneData ?? null,
      magicItemData: row.magicItemData ?? null,
      enchantments: row.enchantments ?? [],
      createdAt: row.createdAt.toISOString(),
      updatedAt: row.updatedAt.toISOString(),
    }),
  keyOf: libraryEntryKey,
  toInsertValues: (campaignId, body) => ({
    campaignId,
    name: body.name,
    ...itemEditableFields(body),
  }),
  toUpdateValues: (body) => itemEditableFields(body),
  rowToCreate: (row) =>
    libraryItemCreate.parse({
      calculation: row.calculation,
      ...libraryMetadataValues(row),
      name: row.name,
      category: row.category,
      defaultQuantity: row.defaultQuantity,
      weightLbs: Number(row.weightLbs),
      cost: Number(row.cost),
      techLevel: row.techLevel,
      superscience: row.superscience,
      legalityClass: row.legalityClass,
      description: row.description ?? undefined,
      source: row.source ?? undefined,
      isArmor: row.isArmor,
      armor: row.armor ?? undefined,
      weaponData: normalizeWeaponData(row.weaponData),
      isContainer: row.isContainer,
      hideawayCapacityLbs: Number(row.hideawayCapacityLbs),
      weightReductionPercent: row.weightReductionPercent,
      powerstoneData: row.powerstoneData ?? undefined,
      magicItemData: row.magicItemData ?? undefined,
      enchantments: row.enchantments ?? [],
    }),
};

// ===================== languages =====================

function languageEditableFields(body: LibraryLanguageCreate) {
  return {
    ...libraryMetadataValues(body),
    description: body.description ?? null,
    source: body.source ?? null,
    isSignLanguage: body.isSignLanguage ?? false,
  } satisfies Record<Exclude<keyof LibraryLanguageCreate, 'name'>, unknown>;
}

export const languageEntity: LibraryEntityConfig<
  typeof campaignLibraryLanguages,
  LibraryLanguageCreate,
  LibraryLanguageUpdate,
  LibraryLanguageOut,
  'languageId'
> = {
  pathSegment: 'languages',
  paramName: 'languageId',
  entityLabel: 'language',
  yamlKey: 'languages',
  table: campaignLibraryLanguages,
  orderBy: [asc(campaignLibraryLanguages.name)],
  createSchema: libraryLanguageCreate,
  updateSchema: libraryLanguageUpdate,
  outSchema: libraryLanguageOut,
  summaries: {
    post: 'Add a library language (owner only)',
    patch: 'Update a library language (owner only)',
    delete: 'Delete a library language (owner only)',
  },
  toOut: (row) =>
    libraryLanguageOut.parse({
      ...libraryMetadataValues(row),
      id: row.id,
      campaignId: row.campaignId,
      name: row.name,
      description: row.description,
      source: row.source,
      isSignLanguage: row.isSignLanguage,
      createdAt: row.createdAt.toISOString(),
      updatedAt: row.updatedAt.toISOString(),
    }),
  keyOf: libraryEntryKey,
  toInsertValues: (campaignId, body) => ({
    campaignId,
    name: body.name,
    ...languageEditableFields(body),
  }),
  toUpdateValues: (body) => languageEditableFields(body),
  rowToCreate: (row) =>
    libraryLanguageCreate.parse({
      ...libraryMetadataValues(row),
      name: row.name,
      description: row.description ?? undefined,
      source: row.source ?? undefined,
      isSignLanguage: row.isSignLanguage,
    }),
};

// ===================== techniques =====================

function techniqueEditableFields(body: LibraryTechniqueCreate) {
  return {
    ...libraryMetadataValues(body),
    defaultSkillName: body.defaultSkillName,
    difficulty: body.difficulty ?? 'A',
    maxLevel: body.maxLevel ?? null,
    defaultModifier: body.defaultModifier ?? 0,
    description: body.description ?? null,
    source: body.source ?? null,
    prereq: body.prereq ?? null,
  } satisfies Record<Exclude<keyof LibraryTechniqueCreate, 'name'>, unknown>;
}

export const techniqueEntity: LibraryEntityConfig<
  typeof campaignLibraryTechniques,
  LibraryTechniqueCreate,
  LibraryTechniqueUpdate,
  LibraryTechniqueOut,
  'techniqueId'
> = {
  pathSegment: 'techniques',
  paramName: 'techniqueId',
  entityLabel: 'technique',
  yamlKey: 'techniques',
  table: campaignLibraryTechniques,
  orderBy: [asc(campaignLibraryTechniques.name)],
  createSchema: libraryTechniqueCreate,
  updateSchema: libraryTechniqueUpdate,
  outSchema: libraryTechniqueOut,
  summaries: {
    post: 'Add a library technique (owner only)',
    patch: 'Update a library technique (owner only)',
    delete: 'Delete a library technique (owner only)',
  },
  toOut: (row) =>
    libraryTechniqueOut.parse({
      ...libraryMetadataValues(row),
      id: row.id,
      campaignId: row.campaignId,
      name: row.name,
      defaultSkillName: row.defaultSkillName,
      difficulty: row.difficulty,
      maxLevel: row.maxLevel,
      defaultModifier: row.defaultModifier,
      description: row.description,
      source: row.source,
      prereq: row.prereq,
      createdAt: row.createdAt.toISOString(),
      updatedAt: row.updatedAt.toISOString(),
    }),
  keyOf: libraryEntryKey,
  toInsertValues: (campaignId, body) => ({
    campaignId,
    name: body.name,
    ...techniqueEditableFields(body),
  }),
  toUpdateValues: (body) => techniqueEditableFields(body),
  rowToCreate: (row) =>
    libraryTechniqueCreate.parse({
      ...libraryMetadataValues(row),
      name: row.name,
      defaultSkillName: row.defaultSkillName,
      difficulty: row.difficulty,
      maxLevel: row.maxLevel ?? undefined,
      defaultModifier: row.defaultModifier,
      description: row.description ?? undefined,
      source: row.source ?? undefined,
      prereq: row.prereq ?? undefined,
    }),
};

// ===================== styles =====================

function styleEditableFields(body: LibraryStyleCreate) {
  return {
    ...libraryMetadataValues(body),
    description: body.description ?? null,
    source: body.source ?? null,
    techniques: body.techniques ?? [],
    perks: body.perks ?? [],
    skills: body.skills ?? [],
  } satisfies Record<Exclude<keyof LibraryStyleCreate, 'name'>, unknown>;
}

export const styleEntity: LibraryEntityConfig<
  typeof campaignLibraryStyles,
  LibraryStyleCreate,
  LibraryStyleUpdate,
  LibraryStyleOut,
  'styleId'
> = {
  pathSegment: 'styles',
  paramName: 'styleId',
  entityLabel: 'style',
  yamlKey: 'styles',
  table: campaignLibraryStyles,
  orderBy: [asc(campaignLibraryStyles.name)],
  createSchema: libraryStyleCreate,
  updateSchema: libraryStyleUpdate,
  outSchema: libraryStyleOut,
  summaries: {
    post: 'Add a library style (owner only)',
    patch: 'Update a library style (owner only)',
    delete: 'Delete a library style (owner only)',
  },
  toOut: (row) =>
    libraryStyleOut.parse({
      ...libraryMetadataValues(row),
      id: row.id,
      campaignId: row.campaignId,
      name: row.name,
      description: row.description,
      source: row.source,
      techniques: row.techniques ?? [],
      perks: row.perks ?? [],
      skills: row.skills ?? [],
      createdAt: row.createdAt.toISOString(),
      updatedAt: row.updatedAt.toISOString(),
    }),
  keyOf: libraryEntryKey,
  toInsertValues: (campaignId, body) => ({
    campaignId,
    name: body.name,
    ...styleEditableFields(body),
  }),
  toUpdateValues: (body) => styleEditableFields(body),
  rowToCreate: (row) =>
    libraryStyleCreate.parse({
      ...libraryMetadataValues(row),
      name: row.name,
      description: row.description ?? undefined,
      source: row.source ?? undefined,
      techniques: row.techniques ?? [],
      perks: row.perks ?? [],
      skills: row.skills ?? [],
    }),
};

/** Reusable campaign effects; character instances retain owned mechanics. */
export const activeEffectEntity: LibraryEntityConfig<
  typeof campaignLibraryActiveEffects,
  z.infer<typeof activeEffectDefinitionCreate>,
  z.infer<typeof activeEffectDefinitionUpdate>,
  z.infer<typeof activeEffectDefinitionOut>,
  'effectId'
> = {
  pathSegment: 'active-effects',
  paramName: 'effectId',
  entityLabel: 'active effect',
  yamlKey: 'activeEffects',
  table: campaignLibraryActiveEffects,
  orderBy: [asc(campaignLibraryActiveEffects.name)],
  createSchema: activeEffectDefinitionCreate,
  updateSchema: activeEffectDefinitionUpdate,
  outSchema: activeEffectDefinitionOut,
  summaries: {
    post: 'Add a library active effect (owner only)',
    patch: 'Update a library active effect (owner only)',
    delete: 'Delete a library active effect (owner only)',
  },
  toOut: (row) =>
    activeEffectDefinitionOut.parse({
      ...row,
      revision: Number(row.revision),
      createdAt: row.createdAt.toISOString(),
      updatedAt: row.updatedAt.toISOString(),
    }),
  keyOf: libraryEntryKey,
  toInsertValues: (campaignId, body) => ({
    ...body,
    ...libraryMetadataValues(body),
    description: body.description ?? null,
    source: body.source ?? null,
    campaignId,
  }),
  toUpdateValues: (body) => ({ ...body, ...libraryMetadataValues(body) }),
  rowToCreate: (row) =>
    activeEffectDefinitionCreate.parse(
      Object.fromEntries(
        Object.keys(activeEffectDefinitionCreate.shape).map((key) => [
          key,
          row[key as keyof typeof row],
        ]),
      ),
    ),
};

export const raceEntity: LibraryEntityConfig<
  typeof campaignLibraryRaces,
  z.infer<typeof libraryRaceCreate>,
  z.infer<typeof libraryRaceUpdate>,
  z.infer<typeof libraryRaceOut>,
  'raceId'
> = {
  pathSegment: 'races',
  paramName: 'raceId',
  entityLabel: 'race',
  yamlKey: 'races',
  table: campaignLibraryRaces,
  orderBy: [asc(campaignLibraryRaces.name)],
  createSchema: libraryRaceCreate,
  updateSchema: libraryRaceUpdate,
  outSchema: libraryRaceOut,
  summaries: {
    post: 'Add a library race (owner only)',
    patch: 'Update a library race (owner only)',
    delete: 'Delete a library race (owner only)',
  },
  toOut: (row) =>
    libraryRaceOut.parse({
      ...row,
      revision: Number(row.revision),
      createdAt: row.createdAt.toISOString(),
      updatedAt: row.updatedAt.toISOString(),
    }),
  validateCreate: validateRaceDefinition,
  validateRow: validateRaceDefinition,
  keyOf: libraryEntryKey,
  toInsertValues: (campaignId, body) => ({
    ...body,
    ...libraryMetadataValues(body),
    description: body.description ?? null,
    source: body.source ?? null,
    campaignId,
  }),
  toUpdateValues: (body) => ({ ...body, ...libraryMetadataValues(body) }),
  rowToCreate: (row) =>
    libraryRaceCreate.parse(
      Object.fromEntries(
        Object.keys(libraryRaceCreate.shape).map((key) => [key, row[key as keyof typeof row]]),
      ),
    ),
};

function maneuverValues(body: LibraryManeuverCreate) {
  return {
    ...body,
    ...libraryMetadataValues(body),
    description: body.description ?? null,
    source: body.source ?? null,
    eligibility: body.eligibility ?? null,
    mechanics: body.mechanics ?? null,
    procedures: body.procedures ?? null,
    variants: body.variants ?? null,
  };
}

export const maneuverEntity: LibraryEntityConfig<
  typeof campaignLibraryManeuvers,
  LibraryManeuverCreate,
  z.infer<typeof libraryManeuverUpdate>,
  LibraryManeuverOut,
  'maneuverId'
> = {
  pathSegment: 'maneuvers',
  paramName: 'maneuverId',
  entityLabel: 'maneuver',
  yamlKey: 'maneuvers',
  table: campaignLibraryManeuvers,
  orderBy: [asc(campaignLibraryManeuvers.name)],
  createSchema: libraryManeuverCreate,
  updateSchema: libraryManeuverUpdate,
  outSchema: libraryManeuverOut,
  summaries: {
    post: 'Add a library maneuver (owner only)',
    patch: 'Update a library maneuver (owner only)',
    delete: 'Delete a library maneuver (owner only)',
  },
  toOut: (row) =>
    libraryManeuverOut.parse({
      ...row,
      revision: Number(row.revision),
      createdAt: row.createdAt.toISOString(),
      updatedAt: row.updatedAt.toISOString(),
    }),
  keyOf: libraryEntryKey,
  toInsertValues: (campaignId, body) => ({ ...maneuverValues(body), campaignId }),
  toUpdateValues: maneuverValues,
  rowToCreate: (row) =>
    libraryManeuverCreate.parse(
      Object.fromEntries(
        Object.keys(libraryManeuverCreate.shape).map((key) => [key, row[key as keyof typeof row]]),
      ),
    ),
};

/** All entity configs, in the order routes/list/export/import must process them. */
export const sourceEntity: LibraryEntityConfig<
  typeof campaignLibrarySources,
  z.infer<typeof librarySourceCreate>,
  z.infer<typeof librarySourceUpdate>,
  z.infer<typeof librarySourceOut>,
  'sourceId'
> = {
  pathSegment: 'sources',
  paramName: 'sourceId',
  entityLabel: 'source',
  yamlKey: 'sources',
  table: campaignLibrarySources,
  orderBy: [asc(campaignLibrarySources.priority), asc(campaignLibrarySources.name)],
  createSchema: librarySourceCreate,
  updateSchema: librarySourceUpdate,
  outSchema: librarySourceOut,
  summaries: {
    post: 'Add a library source (owner only)',
    patch: 'Update a library source (owner only)',
    delete: 'Delete a library source (owner only)',
  },
  keyOf: (source) => {
    if (!source.id) throw new Error('Sourcebooks require UUID translation before import');
    return source.id;
  },
  toOut: (row) =>
    librarySourceOut.parse({
      ...row,
      createdAt: row.createdAt.toISOString(),
      updatedAt: row.updatedAt.toISOString(),
    }),
  toInsertValues: (campaignId, body) => ({
    ...body,
    edition: body.edition ?? null,
    notes: body.notes ?? null,
    campaignId,
  }),
  toUpdateValues: (body) => ({ ...body }),
  rowToCreate: (row) =>
    librarySourceCreate.parse(
      Object.fromEntries(
        Object.keys(librarySourceCreate.shape).map((k) => [k, row[k as keyof typeof row]]),
      ),
    ),
};
export const modifierEntity: LibraryEntityConfig<
  typeof campaignLibraryModifiers,
  z.infer<typeof libraryModifierCreate>,
  z.infer<typeof libraryModifierUpdate>,
  z.infer<typeof libraryModifierOut>,
  'modifierId'
> = {
  pathSegment: 'modifiers',
  paramName: 'modifierId',
  entityLabel: 'modifier',
  yamlKey: 'modifiers',
  table: campaignLibraryModifiers,
  orderBy: [asc(campaignLibraryModifiers.name)],
  createSchema: libraryModifierCreate,
  updateSchema: libraryModifierUpdate,
  outSchema: libraryModifierOut,
  summaries: {
    post: 'Add a library modifier (owner only)',
    patch: 'Update a library modifier (owner only)',
    delete: 'Delete a library modifier (owner only)',
  },
  keyOf: libraryEntryKey,
  toOut: (row) =>
    libraryModifierOut.parse({
      ...row,
      createdAt: row.createdAt.toISOString(),
      updatedAt: row.updatedAt.toISOString(),
    }),
  toInsertValues: (campaignId, body) => ({
    ...body,
    ...libraryMetadataValues(body),
    description: body.description ?? null,
    source: body.source ?? null,
    group: body.group ?? null,
    calculation: body.calculation ?? null,
    campaignId,
  }),
  toUpdateValues: (body) => ({ ...body, ...libraryMetadataValues(body) }),
  rowToCreate: (row) =>
    libraryModifierCreate.parse(
      Object.fromEntries(
        Object.keys(libraryModifierCreate.shape).map((k) => [k, row[k as keyof typeof row]]),
      ),
    ),
};

/** Entity-class → config, shared by the sync dispatcher and cursor reader. */
export const LIBRARY_ENTITY_CONFIGS = {
  campaign_library_trait: traitEntity,
  campaign_library_skill: skillEntity,
  campaign_library_spell: spellEntity,
  campaign_library_item: itemEntity,
  campaign_library_language: languageEntity,
  campaign_library_technique: techniqueEntity,
  campaign_library_style: styleEntity,
  campaign_library_enchantment: enchantmentEntity,
  campaign_library_active_effect: activeEffectEntity,
  campaign_library_race: raceEntity,
  campaign_library_maneuver: maneuverEntity,
  campaign_library_build_template: buildTemplateEntity,
  campaign_library_source: sourceEntity,
  campaign_library_modifier: modifierEntity,
} as const satisfies Record<LibraryEntityClass, unknown>;

// biome-ignore lint/suspicious/noExplicitAny: heterogeneous configs are only used through the generic services.
export type AnyLibraryEntityConfig = LibraryEntityConfig<LibraryTable, any, any, any, string>;

export function libraryEntityConfig(entityClass: LibraryEntityClass): AnyLibraryEntityConfig {
  return LIBRARY_ENTITY_CONFIGS[entityClass] as unknown as AnyLibraryEntityConfig;
}

const CONFIGS_BY_SECTION = Object.fromEntries(
  Object.values(LIBRARY_ENTITY_CONFIGS).map((cfg) => [cfg.yamlKey, cfg]),
) as unknown as Readonly<Record<LibrarySectionKey, AnyLibraryEntityConfig>>;

export function librarySectionConfig(section: LibrarySectionKey): AnyLibraryEntityConfig {
  return CONFIGS_BY_SECTION[section];
}

/** The cursor/stale-base projection of a library row: its REST shape plus `revision`. */
export function libraryRowOut(cfg: AnyLibraryEntityConfig, row: unknown): Record<string, unknown> {
  return {
    ...(cfg.toOut(row as never) as Record<string, unknown>),
    revision: Number((row as { revision: unknown }).revision),
  };
}
