/** V1 wire contracts. A plan describes purchases; it is never a character patch. */
import { z } from '@hono/zod-openapi';
import { calculationInputs, calculationKey as key } from './calculation.ts';
import { TEMP_STAT_AXES } from './character.ts';
import { isoTimestamp, patchOf, revision, timestamps, uuid } from './common.ts';
import { fluencyLevel } from './language.ts';
import { libraryMetadataShape } from './libraryMetadata.ts';
import { skillAttributeEnum, skillDifficultyEnum } from './skill.ts';
import { spellDifficulty } from './spell.ts';
import { traitKindEnum } from './trait.ts';

const integer = z.number().int();
const count = integer.min(0).max(200);
const axis = z.enum(TEMP_STAT_AXES);
const selfControl = z.literal([6, 9, 12, 15]);
const value = z.union([
  integer,
  z.strictObject({ min: integer, max: integer }).refine((r) => r.min <= r.max, 'Reversed range'),
]);
/** Null means explicitly unsourced. Only an open filter may omit the edition. */
const reference = z.strictObject({ key, sourceId: uuid.nullable() });
const filter = { namePrefix: key.optional(), sourceId: uuid.nullable().optional() };
const classified = { ...filter, tag: key.optional() };
const modifier = z.strictObject({
  rule: z.union([reference, z.strictObject({ localKey: key })]),
  inputs: calculationInputs.optional(),
  levels: value.optional(),
});
const training = { unit: z.enum(['points', 'level', 'relative']), value };

/** Ranges and lists are player choices, not multiple purchases. Values use integer
 * quarters for Basic Speed. `add` modifies the assembled plan, never the live row. */
export const buildTarget = z
  .discriminatedUnion('kind', [
    z.strictObject({
      kind: z.literal('stat'),
      axis,
      basis: z.enum(['score', 'adjustment', 'add']),
      value,
    }),
    z.strictObject({
      kind: z.literal('trait'),
      traitKind: traitKindEnum.exclude(['language', 'cultural_familiarity']),
      entry: z.union([reference, z.strictObject(classified)]),
      levels: value.optional(),
      variants: z.array(key).min(1).max(100).optional(),
      selfControl: z.array(selfControl).min(1).max(4).optional(),
      inputs: calculationInputs.optional(),
      modifiers: z.array(modifier).max(50).optional(),
    }),
    z.strictObject({
      kind: z.literal('culture'),
      entry: z.union([reference, z.strictObject(classified)]),
      origin: z.enum(['home', 'same_species', 'other_species']),
    }),
    z.strictObject({
      kind: z.literal('language'),
      entry: z.union([reference, z.strictObject(filter)]),
      spoken: z.array(fluencyLevel).min(1).max(5),
      written: z.array(fluencyLevel).min(1).max(5),
    }),
    z.strictObject({
      kind: z.literal('skill'),
      entry: z.union([
        reference,
        z.strictObject({
          ...classified,
          group: key.optional(),
          attribute: skillAttributeEnum.optional(),
          difficulty: skillDifficultyEnum.optional(),
        }),
      ]),
      specialty: key.optional(),
      techLevel: integer.min(0).max(12).optional(),
      ...training,
    }),
    z.strictObject({
      kind: z.literal('spell'),
      entry: z.union([
        reference,
        z.strictObject({
          ...filter,
          college: key.optional(),
          difficulty: spellDifficulty.optional(),
        }),
      ]),
      ...training,
    }),
  ])
  .openapi('BuildTarget');
export type BuildTarget = z.infer<typeof buildTarget>;

const node = { id: key, label: key.optional() };
const children = z.array(key).min(1).max(200);
const buildNode = z.discriminatedUnion('kind', [
  z.strictObject({ ...node, kind: z.literal('all'), children }),
  z.strictObject({
    ...node,
    kind: z.literal('choose'),
    children,
    min: count,
    max: count.positive(),
  }),
  z.strictObject({ ...node, kind: z.literal('spend'), children, points: integer }),
  // A lens is one option of a choose group, not a cross-template reference.
  z.strictObject({
    ...node,
    kind: z.literal('lens'),
    label: key,
    children,
    excludes: z.array(key).max(200).optional(),
    printedPoints: integer.optional(),
  }),
  z.strictObject({
    ...node,
    kind: z.literal('buy'),
    target: buildTarget,
    repeat: count.positive().optional(),
    match: z.enum(['exact', 'at_least']).optional(),
  }),
  z.strictObject({ ...node, kind: z.literal('check'), target: buildTarget }),
]);
export type BuildNode = z.infer<typeof buildNode>;

/** Ordered rooted tree in a flat wire format. A repeatable buy offers distinct
 * candidates to its immediate selector; an entire package occupies one slot. */
export const buildPlan = z
  .strictObject({
    version: z.literal(1),
    root: key,
    nodes: z.array(buildNode).min(1).max(500),
  })
  .superRefine(({ root, nodes }, ctx) => {
    const byId = new Map(nodes.map((n) => [n.id, n]));
    const seen = new Set<string>();
    function visit(id: string, depth: number, parent?: BuildNode['kind']): boolean {
      const n = byId.get(id);
      if (!n || depth > 12 || seen.has(id)) return false;
      seen.add(id);
      const selector = parent === 'choose' || parent === 'spend';
      if (n.kind === 'buy') return !n.repeat || selector;
      if (n.kind === 'check') return !selector;
      if (
        n.kind === 'lens' &&
        (parent !== 'choose' ||
          n.excludes?.some((other) => other === id || byId.get(other)?.kind !== 'lens'))
      )
        return false;
      if (n.kind === 'choose') {
        const slots = n.children.reduce((sum, child) => {
          const option = byId.get(child);
          return sum + (option?.kind === 'buy' ? (option.repeat ?? 1) : 1);
        }, 0);
        if (n.min > n.max || n.max > slots) return false;
      }
      return n.children.every((child) => visit(child, depth + 1, n.kind));
    }
    if (byId.get(root)?.kind !== 'all' || !visit(root, 1) || seen.size !== nodes.length) {
      ctx.addIssue({
        code: 'custom',
        path: ['nodes'],
        message:
          'Use one All root, unique reachable lines up to 12 deep and valid choices and lens references.',
      });
    }
  })
  .openapi('BuildPlanV1');
export type BuildPlanV1 = z.infer<typeof buildPlan>;

export const libraryBuildTemplateCreate = z
  .strictObject({
    ...libraryMetadataShape,
    name: key,
    plan: buildPlan,
    printedPoints: integer.nullable().optional(),
    description: z.string().max(20000).nullable().optional(),
    source: key.nullable().optional(),
    tags: z.array(z.string().trim().min(1).max(40)).max(100).default([]),
  })
  .openapi('LibraryBuildTemplateCreate');
export const libraryBuildTemplateUpdate = patchOf(libraryBuildTemplateCreate).openapi(
  'LibraryBuildTemplateUpdate',
);
export const libraryBuildTemplateOut = z
  .strictObject({
    ...libraryBuildTemplateCreate.shape,
    id: uuid,
    campaignId: uuid,
    revision,
    ...timestamps,
  })
  .openapi('LibraryBuildTemplateOut');
export type LibraryBuildTemplateCreate = z.infer<typeof libraryBuildTemplateCreate>;
export type LibraryBuildTemplateUpdate = z.infer<typeof libraryBuildTemplateUpdate>;
export type LibraryBuildTemplateOut = z.infer<typeof libraryBuildTemplateOut>;

/** Each active occurrence has a stable answer ID, even after reordering. Absence
 * is unanswered, not Skip. `add` uses a parent group; `swap` replaces a line. */
const pick = z.strictObject({
  entry: reference.optional(),
  value: integer.optional(),
  variant: key.optional(),
  selfControl: selfControl.optional(),
  specialty: key.optional(),
  techLevel: integer.min(0).max(12).optional(),
  spoken: fluencyLevel.optional(),
  written: fluencyLevel.optional(),
  inputs: calculationInputs.optional(),
  modifiers: z.array(modifier).max(50).optional(),
  ownedId: uuid.optional(),
  resolution: z.enum(['keep_mine', 'use_template']).optional(),
});
const decision = { id: key, nodeId: key };
const answer = z.discriminatedUnion('action', [
  z.strictObject({ ...decision, action: z.literal('select'), pick: pick.optional() }),
  z.strictObject({ ...decision, action: z.literal('skip') }),
  z.strictObject({
    ...decision,
    action: z.literal('adjust_group'),
    unit: z.enum(['count', 'points']),
    value: integer,
  }),
  z.strictObject({
    ...decision,
    action: z.enum(['adjust', 'swap', 'add']),
    target: buildTarget,
    pick: pick.optional(),
  }),
]);
/** Allowances identify an owned row or a proposed purchase, never a price. */
const entitlement = z.union([z.strictObject({ ownedId: uuid }), z.strictObject({ answerId: key })]);
export const buildAnswers = z
  .strictObject({
    version: z.literal(1),
    mode: z.enum(['build', 'combine']),
    decisions: z
      .array(answer)
      .max(500)
      .refine((rows) => new Set(rows.map((r) => r.id)).size === rows.length, 'Duplicate answer ID'),
    nativeSpoken: entitlement.optional(),
    nativeWritten: entitlement.optional(),
    homeCulture: entitlement.optional(),
  })
  .openapi('BuildAnswersV1');
export type BuildAnswersV1 = z.infer<typeof buildAnswers>;
export type BuildAnswer = z.infer<typeof answer>;

const budget = z.strictObject({
  total: integer,
  available: integer.nullable(),
  disadvantages: integer.nonnegative(),
  quirks: integer.nonnegative(),
});
const origin = { nodeId: key, answerId: key.optional() };
const line = z.strictObject({
  ...origin,
  label: key,
  targetPoints: integer.nullable(),
  matchedPoints: integer.nullable(),
  matchedBy: z.enum(['sheet', 'race', 'both']).optional(),
  ownedIds: z.array(uuid).max(200),
  deviation: z.string().max(1000).optional(),
});
const issue = z.strictObject({
  nodeId: key.optional(),
  answerId: key.optional(),
  kind: z.enum(['unanswered', 'illegal', 'unavailable', 'gm_review', 'warning']),
  message: z.string().min(1).max(2000),
});
/** One change per purchase, never netted. Row IDs include speculative creates.
 * The evaluator must flag non-price reductions too, e.g. a lost fluency level. */
const change = z
  .strictObject({
    ...origin,
    subject: z.union([
      z.strictObject({ axis }),
      z.strictObject({ kind: z.enum(['trait', 'skill', 'spell', 'language']), id: uuid }),
    ]),
    before: z.string().max(1000).nullable(),
    after: z.string().max(1000).nullable(),
    delta: integer,
    reduction: z.boolean(),
  })
  .refine((c) => c.before !== null || c.after !== null, 'Missing purchase');
export type BuildChange = z.infer<typeof change>;

/** `basis` binds answers, resolved definitions, existing and absent matches,
 * campaign policy and permanent sheet inputs by content, including offline rows.
 * Clients compare it; the server always recomputes it and the entire projection. */
const reviewShape = {
  version: z.literal(1),
  campaignId: uuid,
  characterId: uuid,
  templateId: uuid,
  templateRevision: integer.min(-1),
  basis: key,
  earnedPoints: integer,
  printedPoints: integer.nullable(),
  disadvantageCap: integer.nullable(),
  quirkCap: integer.nullable(),
  before: budget,
  lines: z.array(line).max(1000),
  issues: z.array(issue).max(1000),
};
const settled = {
  ...reviewShape,
  customizedPoints: integer,
  matchedPoints: integer,
  after: budget,
};
const ready = z.strictObject({
  ...settled,
  state: z.literal('ready'),
  changes: z.array(change).min(1).max(1000),
  creationConfirmationRequired: z.boolean(),
});
const unchanged = z.strictObject({
  ...settled,
  state: z.literal('unchanged'),
  changes: z.array(change).max(0),
});
const blocked = z.strictObject({
  ...reviewShape,
  state: z.literal('blocked'),
  customizedPoints: integer.nullable(),
  matchedPoints: integer.nullable(),
  after: budget.nullable(),
  changes: z.array(change).max(1000),
});
function validReview(review: z.infer<typeof ready | typeof unchanged | typeof blocked>): boolean {
  const blockedByIssue = review.issues.some((i) => i.kind !== 'gm_review' && i.kind !== 'warning');
  const creationOnly = review.changes.some((c) => c.reduction || c.delta < 0 || c.after === null);
  if (review.state === 'blocked') return blockedByIssue;
  return (
    !blockedByIssue &&
    (!creationOnly || review.earnedPoints === 0) &&
    (review.state !== 'ready' || review.creationConfirmationRequired === creationOnly) &&
    review.after.total - review.before.total === review.changes.reduce((sum, c) => sum + c.delta, 0)
  );
}
export const buildReview = z
  .discriminatedUnion('state', [blocked, unchanged, ready])
  .refine(validReview, 'Review does not agree with the proposed changes or creation policy')
  .openapi('BuildReviewV1');
export type BuildReviewV1 = z.infer<typeof buildReview>;

/** One immutable application ID doubles as the history batch and retry key.
 * Confirmation belongs to this exact review, never to saved answers. The review
 * is an expectation, not write authority. Re-evaluate under lock before applying. */
export const buildApplyCommand = z
  .strictObject({
    version: z.literal(1),
    applicationId: uuid,
    answers: buildAnswers,
    review: ready.refine(validReview, 'Cannot apply this review'),
    stillBeingCreated: z.boolean(),
  })
  .refine(
    (c) => c.stillBeingCreated === c.review.creationConfirmationRequired,
    'Confirm creation only for a review that requires it',
  )
  .openapi('BuildApplyCommandV1');
export type BuildApplyCommandV1 = z.infer<typeof buildApplyCommand>;

/** Private audit snapshot. Retain the exact authorized request for lost-ack
 * replay, even when no child was created or the template later disappears. */
export const buildReceipt = z
  .strictObject({
    version: z.literal(1),
    actorId: uuid,
    appliedAt: isoTimestamp,
    templateName: key,
    source: key.nullable(),
    command: buildApplyCommand,
  })
  .openapi('BuildReceiptV1');
export type BuildReceiptV1 = z.infer<typeof buildReceipt>;
