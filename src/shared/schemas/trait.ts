import { z } from '@hono/zod-openapi';
import { MODIFIER_CATEGORIES, MODIFIER_COST_TYPES, TRAIT_KINDS } from '../constants/traits.ts';
import { calculationDefinition, pricingResolution } from './calculation.ts';
import { patchOf, timestamps, uuid } from './common.ts';
import { traitEffect } from './effects.ts';
import { libraryMechanics } from './libraryMechanics.ts';

export const traitKindEnum = z.enum(TRAIT_KINDS);
export const modifierCategoryEnum = z.enum(MODIFIER_CATEGORIES);
export const modifierCostTypeEnum = z.enum(MODIFIER_COST_TYPES);

/** Cultural Familiarity by how alien the culture is; the home culture is free (B23). */
export const CULTURAL_FAMILIARITY_POINTS = {
  home: 0,
  same_species: 1,
  other_species: 2,
} as const;
export type CultureOrigin = keyof typeof CULTURAL_FAMILIARITY_POINTS;

export const traitModifier = z
  .object({
    name: z.string().min(1).max(160),
    category: modifierCategoryEnum,
    costType: modifierCostTypeEnum,
    costValue: z.number().finite().min(-200).max(100000),
    calculation: calculationDefinition.optional(),
    pricingResolution: pricingResolution.optional(),
    description: z.string().max(20000).optional(),
    group: z.string().max(80).optional(),
  })
  .strict()
  .openapi('TraitModifier');

/** A definition has a fixed value or an actual rule; an omitted unknown cost is never zero. */
export const libraryTraitModifier = z
  .union([
    traitModifier.omit({ pricingResolution: true }),
    traitModifier.omit({ pricingResolution: true }).extend({
      calculation: calculationDefinition,
      costValue: traitModifier.shape.costValue.default(0),
    }),
  ])
  .openapi('LibraryTraitModifier');

/**
 * A named variant of a trait — e.g. Damage Resistance has "Hardened",
 * "Tough Skin", "Limited (Crushing)" variants that share the base entry
 * but adjust the final cost.  Variants are discrete picks (radio-button
 * style); a character has at most one variant of a given trait.
 *
 * For leveled traits, the variant adjustment applies AFTER level scaling:
 * `total = (basePoints + level * pointsPerLevel) * variantMultiplier + variantDelta`.
 * Then existing trait modifiers (enhancements/limitations) apply on top
 * via `computeTraitCost` in domain/modifierMath.ts.
 */
export const traitVariant = z
  .object({
    name: z.string().min(1).max(80),
    description: z.string().max(2000).optional(),
    /** Multiplier applied to the leveled cost.  Omit for 1.0. */
    pointCostMultiplier: z.number().min(0.05).max(20).optional(),
    /** Flat delta added after the multiplier.  Omit for 0. */
    pointCostDelta: z.number().int().min(-1000).max(1000).optional(),
  })
  .strict();

export const traitOut = z.object({
  pricingResolution: pricingResolution.nullable().optional(),
  id: uuid,
  characterId: uuid,
  kind: traitKindEnum,
  name: z.string().min(1).max(160),
  points: z.number().int().min(-1000).max(1000),
  level: z.number().int().min(0).max(99).nullable(),
  /** Selected variant name (must match a library variant's `name`).  Null = base. */
  variantName: z.string().min(1).max(80).nullable(),
  notes: z.string().max(20_000).nullable(),
  modifiers: z.array(traitModifier).default([]),
  libraryTraitId: uuid.nullable(),
  libraryMechanics: libraryMechanics.nullable().optional(),
  /** Character-owned declarations, including exact inventory-item bindings. */
  customEffects: z
    .array(traitEffect)
    .max(50)
    .optional()
    .describe(
      'Character-owned mechanics. May use inventory_item selectors that bind exact inventory UUIDs.',
    ),
  disadvantageLimitExempt: z.boolean().optional(),
  ...timestamps,
});

export const traitCreate = z.object({
  pricingResolution: pricingResolution.nullable().optional(),
  kind: traitKindEnum,
  name: z.string().min(1).max(160).trim(),
  points: z.number().int().min(-1000).max(1000).default(0),
  level: z.number().int().min(0).max(99).nullable().optional(),
  variantName: z.string().min(1).max(80).trim().nullable().optional(),
  notes: z.string().max(20_000).nullable().optional(),
  modifiers: z.array(traitModifier).default([]),
  libraryTraitId: uuid.nullable().optional(),
  customEffects: z
    .array(traitEffect)
    .max(50)
    .default([])
    .describe(
      'Character-owned mechanics. May use inventory_item selectors that bind exact inventory UUIDs.',
    ),
  disadvantageLimitExempt: z
    .boolean()
    .default(false)
    .describe(
      "Campaign-required disadvantage that doesn't count toward the disadvantage limit (B11).",
    ),
});

export const traitUpdate = patchOf(traitCreate);

export type TraitOut = z.infer<typeof traitOut>;
export type TraitCreate = z.infer<typeof traitCreate>;
export type TraitUpdate = z.infer<typeof traitUpdate>;
export type TraitModifier = z.infer<typeof traitModifier>;
export type TraitVariant = z.infer<typeof traitVariant>;
