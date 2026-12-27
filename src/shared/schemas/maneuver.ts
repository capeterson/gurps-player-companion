import { z } from '@hono/zod-openapi';
import { patchOf, timestamps, uuid } from './common.ts';
import { libraryMetadataShape } from './libraryMetadata.ts';

export const maneuverLabel = z.string().trim().min(1).max(80);
export const maneuverKey = z
  .string()
  .max(80)
  .regex(/^[a-z][a-z0-9_]*$/);
export const defenseKind = z.enum(['dodge', 'parry', 'block']);
export const maneuverDefenseMask = z
  .array(defenseKind)
  .max(3)
  .refine((list) => new Set(list).size === list.length, 'List each unavailable defense only once.');

export const maneuverMovement = z.strictObject({
  allowance: z.enum(['none', 'step', 'two_steps', 'half', 'full']),
  forwardOnly: z.boolean().optional(),
});
export const maneuverAttack = z.strictObject({
  mode: z.enum(['none', 'any', 'melee', 'ranged', 'move_and_attack', 'table']),
  skillBonus: z.number().int().min(-20).max(20).optional(),
  swingThrustBonus: z.enum(['all_out_strong', 'committed_strong', 'defensive']).optional(),
});
export const maneuverDefense = z.strictObject({
  unavailable: maneuverDefenseMask.optional(),
  bonus: z
    .strictObject({ kind: defenseKind, amount: z.number().int().min(-20).max(20) })
    .optional(),
  penalty: z.number().int().min(-20).max(0).optional(),
  retreat: z.literal(false).optional(),
  source: z
    .enum([
      'not_attacking_source',
      'parry_not_attacking_source',
      'committed_attack',
      'expanded_move_and_attack',
      'table',
    ])
    .optional(),
});
export const maneuverMechanics = z
  .strictObject({
    movement: maneuverMovement.optional(),
    attack: maneuverAttack.optional(),
    defense: maneuverDefense.optional(),
  })
  .openapi('ManeuverMechanics');
export type ManeuverMechanics = z.infer<typeof maneuverMechanics>;

// A table step carries its own timing, which facts the table must supply, and
// an optional relationship to previous steps. Instructions never execute.
export const maneuverProcedure = z
  .strictObject({
    phase: z.enum(['declaration', 'action', 'defense', 'carryover', 'trigger']),
    operation: z.enum([
      'choose',
      'move',
      'attack',
      'defend',
      'contest',
      'roll',
      'ready',
      'spend',
      'convert',
      'resolve',
    ]),
    relation: z
      .enum(['next', 'simultaneous', 'substitution', 'on_success', 'on_failure'])
      .optional(),
    target: z.enum(['same', 'first', 'different', 'chosen']).optional(),
    inputs: z
      .array(
        z.enum([
          'limb',
          'weapon',
          'mode',
          'skill',
          'training',
          'target',
          'range',
          'posture',
          'terrain',
          'outcome',
          'history',
          'fatigue',
        ]),
      )
      .max(12)
      .optional(),
    guidance: z.string().trim().min(1).max(1000),
  })
  .openapi('ManeuverProcedure');
export const maneuverVariant = z
  .strictObject({
    key: maneuverKey,
    name: maneuverLabel,
    mechanics: maneuverMechanics.optional(),
    procedures: z.array(maneuverProcedure).max(16).optional(),
  })
  .openapi('ManeuverVariant');
export const maneuverVariants = z
  .array(maneuverVariant)
  .max(16)
  .refine(
    (rows) => new Set(rows.map(({ key }) => key)).size === rows.length,
    'Use a distinct key for each variant.',
  );

const maneuverEntryShape = {
  ...libraryMetadataShape,
  name: maneuverLabel,
  description: z.string().max(20000).nullable().optional(),
  source: z.string().max(160).nullable().optional(),
  eligibility: z.string().trim().min(1).max(1000).nullable().optional(),
  mechanics: maneuverMechanics.nullable().optional(),
  procedures: z.array(maneuverProcedure).max(16).nullable().optional(),
  variants: maneuverVariants.nullable().optional(),
};
export const libraryManeuverCreate = z
  .strictObject(maneuverEntryShape)
  .openapi('LibraryManeuverCreate');
export const libraryManeuverUpdate =
  patchOf(libraryManeuverCreate).openapi('LibraryManeuverUpdate');
export const libraryManeuverOut = z
  .object({
    ...maneuverEntryShape,
    id: uuid,
    campaignId: uuid,
    revision: z.number().int(),
    ...timestamps,
  })
  .openapi('LibraryManeuverOut');
export type LibraryManeuverCreate = z.infer<typeof libraryManeuverCreate>;
export type LibraryManeuverOut = z.infer<typeof libraryManeuverOut>;
export type ManeuverProcedure = z.infer<typeof maneuverProcedure>;
export type ManeuverVariant = z.infer<typeof maneuverVariant>;

const declarationId = { declarationId: uuid };
const label = { ...declarationId, label: maneuverLabel };
const effects = {
  ...label,
  variant: maneuverKey.optional(),
  variantLabel: maneuverLabel.optional(),
  mechanics: maneuverMechanics,
};
const boundScope = { campaignId: uuid, assignment: z.number().int().nonnegative() };
const wait = z.strictObject({
  trigger: z.string().trim().min(1).max(500),
  response: z.enum(['attack', 'feint', 'all_out_attack', 'ready']),
  variant: maneuverKey.optional(),
  triggerId: uuid.optional(),
});
const catalogScope = z.strictObject(boundScope);
const optionSource = z.enum(['revised', 'martial_arts']);
export const maneuverSelection = z
  .discriminatedUnion('kind', [
    z.strictObject({ kind: z.literal('clear'), ...declarationId }),
    z.strictObject({ kind: z.literal('custom'), ...label }),
    z.strictObject({
      kind: z.literal('catalog'),
      ...effects,
      key: maneuverKey,
      scope: catalogScope.optional(),
      wait: wait.optional(),
      source: optionSource.optional(),
    }),
    z.strictObject({
      kind: z.literal('campaign'),
      ...effects,
      ...boundScope,
      definitionId: uuid,
      definitionRevision: z.number().int().nonnegative(),
    }),
  ])
  .openapi('ManeuverSelection');
export type ManeuverSelection = z.infer<typeof maneuverSelection>;

const intent = { ...declarationId, previousId: uuid.nullable(), assignment: boundScope.assignment };
export const maneuverIntent = z
  .discriminatedUnion('kind', [
    z.strictObject({ kind: z.literal('clear'), ...intent }),
    z.strictObject({ kind: z.literal('custom'), ...intent, label: maneuverLabel }),
    z.strictObject({
      kind: z.literal('catalog'),
      ...intent,
      key: maneuverKey,
      variant: maneuverKey.optional(),
      scope: z.strictObject({ campaignId: uuid, source: optionSource }).optional(),
      wait: wait.omit({ triggerId: true }).optional(),
    }),
    z.strictObject({
      kind: z.literal('campaign'),
      ...intent,
      campaignId: uuid,
      definitionId: uuid,
      definitionRevision: z.number().int().nonnegative(),
      variant: maneuverKey.optional(),
    }),
    z.strictObject({ kind: z.literal('trigger_wait'), ...intent, defended: z.boolean() }),
  ])
  .openapi('ManeuverIntent');
export type ManeuverIntent = z.infer<typeof maneuverIntent>;
