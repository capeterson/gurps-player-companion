import { promotedInventoryLocation } from '../../shared/domain/inventoryAvailability.ts';
import { sharedGearRatings } from '../../shared/domain/sharedGear.ts';
import { campaignMediaPatch } from '../../shared/schemas/media.ts';
import { prepareActiveEffects } from './activeEffects.ts';
import {
  assertEmptyInventoryContainer,
  assertInventoryContainer,
  enforceEquippedOnPlayer,
} from './inventoryContainment.ts';
import { lockLibraryReferenceScope, prepareLibraryReference } from './libraryReferences.ts';
import { prepareMediaAttachment } from './media/service.ts';
import { prepareRace } from './races.ts';
/**
 * Per-operation dispatcher for /api/v1/sync/operations.
 *
 * Each client OperationEnvelope is mapped to a service function that
 * applies it to Postgres inside its own transaction.  Failures are
 * caught and returned as outcomes (rejected | unauthorized | conflict
 * | stale_base | transient) so a single bad op never poisons the rest
 * of the batch.
 *
 * Field-level patches are validated against per-entity-class
 * `WRITABLE_FIELDS` whitelists.  We carve per-field Zod parsers from
 * the existing `xxxUpdate.shape[field]` definitions in
 * `src/shared/schemas/*.ts` so the sync path enforces the exact same
 * constraints as the legacy CRUD routes.
 *
 * Every write runs inside withAudit() (src/server/db/auditContext.ts)
 * which sets the transaction-local session GUCs app.actor_id and
 * app.batch_id before the write.  The entity_history triggers read
 * those GUCs so every history row is properly attributed.
 */

import { isDeepStrictEqual } from 'node:util';
import { and, eq, exists, isNull, sql } from 'drizzle-orm';
import { HTTPException } from 'hono/http-exception';
import { z } from 'zod';
import { buildApplyCommand } from '../../shared/schemas/buildTemplate.ts';
import { characterCreate, characterSyncPatch } from '../../shared/schemas/character.ts';
import { combatStateUpdate } from '../../shared/schemas/combat.ts';
import { inventoryItemCreate, inventoryItemUpdate } from '../../shared/schemas/inventory.ts';
import { languageUpdate } from '../../shared/schemas/language.ts';
import { type LoadoutUpdate, loadoutCreate, loadoutUpdate } from '../../shared/schemas/loadout.ts';
import {
  sharedGearCreate,
  sharedGearOut,
  sharedGearTake,
  sharedGearUpdate,
} from '../../shared/schemas/sharedGear.ts';
import { skillUpdate } from '../../shared/schemas/skill.ts';
import { spellUpdate } from '../../shared/schemas/spell.ts';
import {
  type EntityClass,
  LIBRARY_ENTITY_CLASSES,
  type LibraryEntityClass,
  type OperationEnvelope,
  type OperationOutcome,
  isLibraryEntityClass,
} from '../../shared/schemas/sync.ts';
import { techniqueUpdate } from '../../shared/schemas/technique.ts';
import { traitUpdate } from '../../shared/schemas/trait.ts';
import {
  type CharacterAccess,
  assertWrite,
  loadCampaignOr403,
  loadCharacterOr403,
  lockCampaignOwner,
  requireCampaignOwner,
} from '../auth/permissions.ts';
import { type AuditTx, withAudit } from '../db/auditContext.ts';
import { getDb } from '../db/client.ts';
import { driverError, isUniqueViolation } from '../db/errors.ts';
import {
  campaignLibraryManeuvers,
  campaignMemberships,
  campaignSharedItems,
  campaigns,
  characterLoadouts,
  characters,
  entityHistory,
  inventoryItems,
} from '../db/schema.ts';
import {
  createLibraryEntry,
  deleteLibraryEntry,
  updateLibraryEntry,
} from '../routes/campaignLibraryCrud.ts';
import {
  type AnyLibraryEntityConfig,
  libraryEntityConfig,
  libraryRowOut,
} from '../routes/campaignLibraryEntities.ts';
import {
  type AttributeCapPatch,
  assertAttributeCaps,
  touchesAttributeCaps,
} from './attributeCapValidation.ts';
import { applyBuild } from './buildTemplateApply/index.ts';
import {
  type AnyLibraryLinkedChild,
  CHARACTER_CHILD_TABLES,
  LIBRARY_LINKED_CHILDREN,
  type LibraryLinkedChildClass,
  childRowWhere,
  deleteCharacterChild,
  insertCharacterChild,
  isCharacterChildClass,
} from './characterChildren.ts';
import { CombatManeuverRejection, writeCombatState } from './combatState.ts';
import { characterInsertValues, inventoryInsertValues } from './entityWrites.ts';
import { publishLibraryInvalidation } from './libraryInvalidation.ts';
import {
  applyEquipmentSwitch,
  createLoadout,
  deleteLoadout,
  prepareLoadoutUpdate,
} from './loadouts.ts';
import { detachLibraryReferencesForTransfer } from './ownedLibraryMechanics.ts';
import { binCharacter } from './recycleBin.ts';
import {
  createSharedGear,
  deleteSharedGear,
  lockGroupGearCampaign,
  sharedGearRowOut,
  sharedGearWhere,
  takeSharedGear,
} from './sharedGear.ts';
import { publish as wsPublish } from './wsBus.ts';

/**
 * Per-entity field whitelist.  Each entry is the partial Zod object
 * whose `.shape[field]` we use to parse the incoming `attemptedValue`.
 * This is intentionally narrow: any field path the user could send
 * that isn't enumerated below comes back as `rejected` with reason
 * "field not writable".
 */
const FIELD_VALIDATORS = {
  // characterSyncPatch = characterUpdate + dismissedWarnings: the client
  // patches dismissed warnings as a plain field through the outbox
  // (REST uses the dedicated /warnings/dismiss endpoint instead).
  character: characterSyncPatch,
  campaign: campaignMediaPatch,
  character_trait: traitUpdate,
  character_skill: skillUpdate,
  character_spell: spellUpdate,
  character_language: languageUpdate,
  character_technique: techniqueUpdate,
  character_inventory: inventoryItemUpdate,
  character_combat: combatStateUpdate,
  character_loadout: loadoutUpdate,
  campaign_shared_item: sharedGearUpdate,
} as const;

type WritableEntityClass = keyof typeof FIELD_VALIDATORS;

const WRITABLE_FOR_PATCH: Record<EntityClass, readonly string[] | null> = {
  character: Object.keys(characterSyncPatch.shape) as readonly string[],
  character_trait: Object.keys(traitUpdate.shape) as readonly string[],
  character_skill: Object.keys(skillUpdate.shape) as readonly string[],
  character_spell: Object.keys(spellUpdate.shape) as readonly string[],
  character_language: Object.keys(languageUpdate.shape) as readonly string[],
  character_technique: Object.keys(techniqueUpdate.shape) as readonly string[],
  character_inventory: Object.keys(inventoryItemUpdate.shape) as readonly string[],
  character_combat: Object.keys(combatStateUpdate.shape) as readonly string[],
  character_loadout: Object.keys(loadoutUpdate.shape) as readonly string[],
  // A command, not a row: create only, dispatched by dispatchBuildApplication.
  character_build_application: null,
  // Only the campaign cover is outbox-backed; other settings remain REST-only.
  campaign: ['coverAssetId'],
  campaign_membership: null,
  // Library classes accept whole-entry patches only (AGENTS.md S13); their
  // body is validated by the entity's REST update schema in dispatchLibrary.
  campaign_library_trait: null,
  campaign_library_skill: null,
  campaign_library_spell: null,
  campaign_library_item: null,
  campaign_library_language: null,
  campaign_library_technique: null,
  campaign_library_style: null,
  campaign_library_enchantment: null,
  campaign_library_race: null,
  campaign_library_maneuver: null,
  campaign_library_build_template: null,
  campaign_library_active_effect: null,
  campaign_library_source: null,
  campaign_library_modifier: null,
  // Field patches; the `take` transfer is dispatched before this whitelist.
  campaign_shared_item: Object.keys(sharedGearUpdate.shape) as readonly string[],
  adventure_log: null,
};

const NUMERIC_INVENTORY_FIELDS = new Set(['weightLbs', 'cost', 'hideawayCapacityLbs']);

interface DispatchContext {
  readonly userId: string;
  readonly batchId?: string | undefined;
  /** Per-request state shared by every op in one /sync/operations batch. */
  readonly batch?: DispatchBatch | undefined;
}

/**
 * State shared by the ops of one /sync/operations request.
 *
 * - Character access decisions are reused by child-class ops. Every
 *   character-class op bypasses the cache and clears it, because only
 *   those ops (ownership, campaign assignment, attributes) change what a
 *   cached decision or row would say within the batch.
 * - WS invalidations are collected and published once, after the loop,
 *   instead of re-resolving recipients and sending a frame per op.
 */
export interface DispatchBatch {
  readonly access: Map<string, Promise<CharacterAccess>>;
  readonly invalidations: Invalidation[];
}

type Invalidation =
  | { readonly kind: 'library'; readonly campaignId: string }
  | { readonly kind: 'character'; readonly op: OperationEnvelope };

export function createDispatchBatch(): DispatchBatch {
  return { access: new Map(), invalidations: [] };
}

function loadChildParentAccess(
  ctx: DispatchContext,
  characterId: string,
): Promise<CharacterAccess> {
  if (!ctx.batch) return loadCharacterOr403(characterId, ctx.userId);
  let access = ctx.batch.access.get(characterId);
  if (!access) {
    access = loadCharacterOr403(characterId, ctx.userId);
    // A failed lookup (403/404) is not cached: the next op re-checks.
    access.catch(() => ctx.batch?.access.delete(characterId));
    ctx.batch.access.set(characterId, access);
  }
  return access;
}

/** Entity classes that have a write dispatcher below. */
const DISPATCHABLE_CLASSES = new Set<EntityClass>([
  'character',
  'campaign',
  'character_trait',
  'character_skill',
  'character_spell',
  'character_language',
  'character_technique',
  'character_inventory',
  'character_combat',
  'character_loadout',
  'character_build_application',
  'campaign_library_trait',
  'campaign_library_skill',
  'campaign_library_spell',
  'campaign_library_item',
  'campaign_library_language',
  'campaign_library_technique',
  'campaign_library_style',
  'campaign_library_enchantment',
  'campaign_library_race',
  'campaign_library_maneuver',
  'campaign_library_build_template',
  'campaign_library_active_effect',
  'campaign_library_source',
  'campaign_library_modifier',
  'campaign_shared_item',
]);

/**
 * Rejections that need no DB access at all.  Returned before opening the
 * withAudit transaction so an unsupported op (or a delete on the
 * non-deletable combat state) never checks out a pooled connection.  The
 * matching branches inside dispatchOperationInner stay as defensive
 * duplicates.
 */
function dbFreeRejection(op: OperationEnvelope): OperationOutcome | null {
  if (!DISPATCHABLE_CLASSES.has(op.entityClass)) {
    return {
      clientOpId: op.clientOpId,
      status: 'rejected',
      reason: `entity class ${op.entityClass} not yet supported by /sync`,
    };
  }
  if (op.entityClass === 'character_combat' && op.command === 'delete') {
    return {
      clientOpId: op.clientOpId,
      status: 'rejected',
      reason: 'combat state is not deletable',
    };
  }
  if (op.entityClass === 'character_build_application' && op.command !== 'create') {
    return {
      clientOpId: op.clientOpId,
      status: 'rejected',
      reason: 'a build is applied once and cannot be edited',
    };
  }
  if (isLibraryEntityClass(op.entityClass)) {
    if (typeof op.parentId !== 'string') {
      return {
        clientOpId: op.clientOpId,
        status: 'rejected',
        reason: 'campaign id required for library operations',
      };
    }
    if (op.command === 'patch' && op.fieldPath !== undefined) {
      return {
        clientOpId: op.clientOpId,
        status: 'rejected',
        reason: 'library entries accept whole-entry patches only',
      };
    }
  }
  if (op.entityClass === 'campaign_shared_item' && typeof op.parentId !== 'string') {
    return {
      clientOpId: op.clientOpId,
      status: 'rejected',
      reason: 'campaign id required for group gear operations',
    };
  }
  return null;
}

/**
 * Apply one operation.  Returns the outcome — never throws.
 * The shape mirrors what the client outbox needs to advance state:
 * `applied` carries the new `revision`; `rejected | unauthorized` carry
 * a reason; `stale_base | conflict` may carry the latest server entity.
 */
export async function dispatchOperation(
  ctx: DispatchContext,
  op: OperationEnvelope,
): Promise<OperationOutcome> {
  // Reject DB-free cases before opening a transaction so they don't
  // borrow a pooled connection just to roll back.
  const early = dbFreeRejection(op);
  if (early) return early;

  // Use the op's batchId if present, fall back to clientOpId so even
  // singleton edits have a stable non-null batch_id in entity_history.
  const batchId = op.batchId ?? op.clientOpId;
  // Both rewrite the character row that cached access decisions were read from.
  if (op.entityClass === 'character' || op.entityClass === 'character_build_application')
    ctx.batch?.access.clear();
  try {
    // The audit fallback identifies one operation, not an explicit user gesture.
    // Only an explicit batch controls notification grouping; singleton ops use bursts.
    const outcome = await withAudit(
      ctx.userId,
      batchId,
      (tx) => dispatchOperationInner({ ...ctx, batchId }, op, tx),
      op.batchId ?? null,
    );
    if (outcome.status === 'applied' && ctx.batch) {
      ctx.batch.invalidations.push(
        isLibraryEntityClass(op.entityClass)
          ? { kind: 'library', campaignId: op.parentId as string }
          : { kind: 'character', op },
      );
    } else if (outcome.status === 'applied' && isLibraryEntityClass(op.entityClass)) {
      // Every campaign member reads the library; nudge them all (and the
      // owner's other devices). The cursor pull remains the source of truth.
      await publishLibraryInvalidation(op.parentId as string);
    } else if (outcome.status === 'applied') {
      // Wake the actor's other tabs/devices AND every other user who
      // can see the affected character (owner, campaign GM, campaign
      // members) so a GM editing a player's sheet -- or vice versa --
      // doesn't wait up to 30s for the periodic pull.  WS messages
      // carry no row data (rule S8) — every recipient still reconciles
      // via /sync/cursor.
      await publishSyncInvalidation(ctx.userId, op);
    }
    return outcome;
  } catch (err) {
    if (err instanceof CombatManeuverRejection) {
      return {
        clientOpId: op.clientOpId,
        status: 'rejected',
        maneuverFailure: err.maneuverFailure,
        reason: err.message,
        ...(err.latestEntity === undefined ? {} : { latestEntity: err.latestEntity }),
      };
    }
    // The first create may have committed before its response was lost. A
    // retry can now fail source validation (deleted source, moved campaign,
    // removed membership) before reaching the unique constraint. Resolve the
    // saved, still-writable entity after rollback before classifying the error.
    if (op.command === 'create') {
      const replayed = await resolveReplayedCreate(ctx.userId, op);
      if (replayed) return replayed;
    }
    if (err instanceof HTTPException) {
      // 403 / 404 → unauthorized (the client doesn't get to see the
      // distinction; "you can't touch this" is the only useful signal).
      if (err.status === 403 || err.status === 404) {
        return { clientOpId: op.clientOpId, status: 'unauthorized', reason: err.message };
      }
      if (err.status === 422 || err.status === 400 || err.status === 409) {
        return { clientOpId: op.clientOpId, status: 'rejected', reason: err.message };
      }
    }
    if (err instanceof z.ZodError) {
      return {
        clientOpId: op.clientOpId,
        status: 'rejected',
        reason: err.issues[0]?.message ?? 'invalid value',
      };
    }
    if (isUniqueViolation(err)) {
      // Authorized replays were resolved above; this is a genuine collision.
      return { clientOpId: op.clientOpId, status: 'conflict', reason: 'unique constraint' };
    }
    // Network / serialization / unexpected: tell the client to retry. Report
    // the driver's message, never Drizzle's wrapper with the SQL and params.
    const cause = driverError(err);
    return {
      clientOpId: op.clientOpId,
      status: 'transient',
      reason: cause instanceof Error ? cause.message : 'transient error',
    };
  }
}

/**
 * Fan out a `sync_invalidate` WS nudge to every user who can see the
 * change: the actor (their other tabs/devices), the character's owner,
 * the campaign owner (GM), and campaign members when the character
 * belongs to a campaign.
 *
 * Resolves the character id for the op (entityId for `character`,
 * `requireParentId` for child classes) and does at most one query for
 * the character row and one for campaign owner+members.  Both the
 * parent-id resolution and the queries are wrapped so a failure here
 * (deleted character, missing parentId, DB hiccup) can never affect the
 * outcome already returned to the client — WS is acceleration only
 * (rule S8).  When the character row can't be resolved (e.g. it was
 * just deleted), we fall back to publishing to the actor alone; other
 * members converge via the periodic pull plus the accessible-set prune.
 */
async function publishSyncInvalidation(actorId: string, op: OperationEnvelope): Promise<void> {
  const recipients = await characterInvalidationRecipients(actorId, op);
  const message = {
    kind: 'sync_invalidate' as const,
    entityClasses: invalidatedClasses(op),
    emittedAt: new Date().toISOString(),
  };
  for (const userId of recipients) {
    wsPublish(userId, message);
  }
}

/** The character whose inventory a group gear give or take changed. */
function groupGearCharacterId(op: OperationEnvelope): string | undefined {
  if (op.entityClass !== 'campaign_shared_item') return undefined;
  const value = op.attemptedValue as
    | { characterId?: unknown; from?: { characterId?: unknown } | null }
    | null
    | undefined;
  const characterId =
    op.command === 'create'
      ? value?.from?.characterId
      : op.fieldPath === 'take'
        ? value?.characterId
        : undefined;
  return typeof characterId === 'string' ? characterId : undefined;
}

function invalidatedClasses(op: OperationEnvelope): EntityClass[] {
  if (op.entityClass === 'character_build_application')
    return [
      'character',
      'character_trait',
      'character_skill',
      'character_spell',
      'character_language',
    ];
  if (groupGearCharacterId(op)) return [op.entityClass, 'character_inventory'];
  if (
    op.entityClass === 'character' &&
    op.command === 'patch' &&
    (op.fieldPath === 'campaignId' ||
      (!op.fieldPath &&
        op.attemptedValue &&
        typeof op.attemptedValue === 'object' &&
        'campaignId' in op.attemptedValue))
  ) {
    return [op.entityClass, 'character_combat'];
  }
  return [op.entityClass];
}

async function characterInvalidationRecipients(
  actorId: string,
  op: OperationEnvelope,
): Promise<Set<string>> {
  const recipients = new Set<string>([actorId]);
  if (op.entityClass === 'campaign') {
    try {
      for (const id of await campaignRecipients(op.entityId)) recipients.add(id);
    } catch {
      // A failed post-commit nudge must not turn an applied cover edit into rejection.
    }
    return recipients;
  }
  if (op.entityClass === 'campaign_shared_item') {
    // Every member reads group gear. A give or take also changes a
    // character's inventory, whose viewers are those members plus its owner.
    try {
      for (const id of await campaignRecipients(requireParentId(op))) recipients.add(id);
      const characterId = groupGearCharacterId(op);
      if (characterId) {
        const [charRow] = await getDb()
          .select({ ownerId: characters.ownerId })
          .from(characters) // recycle-bin: includes binned: nudge recipients
          .where(eq(characters.id, characterId));
        if (charRow) recipients.add(charRow.ownerId);
      }
    } catch {
      // A failed post-commit nudge must not turn an applied write into rejection.
    }
    return recipients;
  }
  if (DISPATCHABLE_CLASSES.has(op.entityClass)) {
    try {
      const characterId = op.entityClass === 'character' ? op.entityId : requireParentId(op);
      const db = getDb();
      const [charRow] = await db
        .select({ ownerId: characters.ownerId, campaignId: characters.campaignId })
        .from(characters) // recycle-bin: includes binned: replay detection and nudge recipients
        .where(eq(characters.id, characterId));
      if (charRow) {
        recipients.add(charRow.ownerId);
        if (charRow.campaignId) {
          for (const userId of await campaignRecipients(charRow.campaignId)) {
            recipients.add(userId);
          }
        }
      }
    } catch {
      // Row gone, parentId missing (combat/character delete), or a
      // transient DB error -- fall back to the actor-only recipient
      // set already seeded above.
    }
  }
  return recipients;
}

/** The campaign owner (GM) and every member. */
async function campaignRecipients(campaignId: string): Promise<string[]> {
  const db = getDb();
  const [campaignRow] = await db
    .select({ ownerId: campaigns.ownerId })
    .from(campaigns) // recycle-bin: includes binned: replay detection and nudge recipients
    .where(eq(campaigns.id, campaignId));
  const members = await db
    .select({ userId: campaignMemberships.userId })
    .from(campaignMemberships)
    .where(eq(campaignMemberships.campaignId, campaignId));
  return [...(campaignRow ? [campaignRow.ownerId] : []), ...members.map((m) => m.userId)];
}

const LIBRARY_INVALIDATION_CLASSES: readonly string[] = [
  'character_trait',
  'character_skill',
  'character_combat',
  ...LIBRARY_ENTITY_CLASSES,
];

/**
 * Publish one merged `sync_invalidate` per recipient for everything a
 * /sync/operations batch applied. Recipients are resolved once per
 * affected character and campaign rather than once per op. Post-commit
 * acceleration only (rule S8): a failure here never affects outcomes.
 */
export async function publishBatchInvalidations(
  actorId: string,
  batch: DispatchBatch,
): Promise<void> {
  if (batch.invalidations.length === 0) return;
  const byUser = new Map<string, { classes: Set<string>; campaignIds: Set<string> }>();
  const add = (userId: string, classes: Iterable<string>, campaignId?: string) => {
    let entry = byUser.get(userId);
    if (!entry) {
      entry = { classes: new Set(), campaignIds: new Set() };
      byUser.set(userId, entry);
    }
    for (const cls of classes) entry.classes.add(cls);
    if (campaignId) entry.campaignIds.add(campaignId);
  };

  const libraryCampaigns = new Set<string>();
  const characterOps = new Map<string, { op: OperationEnvelope; classes: Set<string> }>();
  for (const invalidation of batch.invalidations) {
    if (invalidation.kind === 'library') {
      libraryCampaigns.add(invalidation.campaignId);
      continue;
    }
    const { op } = invalidation;
    const key =
      op.entityClass === 'character'
        ? op.entityId
        : op.entityClass === 'campaign_shared_item'
          ? `${op.parentId}|${groupGearCharacterId(op) ?? ''}`
          : (op.parentId ?? op.entityId);
    const group = characterOps.get(key);
    if (group) for (const cls of invalidatedClasses(op)) group.classes.add(cls);
    else characterOps.set(key, { op, classes: new Set(invalidatedClasses(op)) });
  }

  for (const { op, classes } of characterOps.values()) {
    for (const userId of await characterInvalidationRecipients(actorId, op)) {
      add(userId, classes);
    }
  }
  for (const campaignId of libraryCampaigns) {
    add(actorId, LIBRARY_INVALIDATION_CLASSES, campaignId);
    try {
      for (const userId of await campaignRecipients(campaignId)) {
        add(userId, LIBRARY_INVALIDATION_CLASSES, campaignId);
      }
    } catch {
      // A failed optional nudge cannot turn a committed edit into a failure.
    }
  }

  const emittedAt = new Date().toISOString();
  for (const [userId, { classes, campaignIds }] of byUser) {
    const [onlyCampaignId] = campaignIds.size === 1 ? [...campaignIds] : [];
    wsPublish(userId, {
      kind: 'sync_invalidate',
      entityClasses: [...classes],
      ...(onlyCampaignId ? { campaignId: onlyCampaignId } : {}),
      emittedAt,
    });
  }
}

/**
 * Check whether a failed `create` is a replay of an op the
 * server already applied.  Returns an `applied` outcome carrying the
 * existing row's revision when the entity with the client-supplied id
 * exists and the user is allowed to write it; null otherwise (genuine
 * conflict).  Read-only — runs after the failed insert's transaction
 * rolled back.
 */
async function resolveReplayedCreate(
  userId: string,
  op: OperationEnvelope,
): Promise<OperationOutcome | null> {
  try {
    const db = getDb();
    switch (op.entityClass) {
      case 'character': {
        const [row] = await db.select().from(characters).where(eq(characters.id, op.entityId)); // recycle-bin: includes binned: replay detection and nudge recipients
        return row && row.ownerId === userId ? appliedOutcome(op, Number(row.revision)) : null;
      }
      case 'campaign_shared_item': {
        // Any member may write group gear; the entry must be in this campaign.
        const campaignId = requireParentId(op);
        await loadCampaignOr403(campaignId, userId);
        const [row] = await db
          .select({ revision: campaignSharedItems.revision })
          .from(campaignSharedItems)
          .where(sharedGearWhere(campaignId, op.entityId));
        return row ? appliedOutcome(op, Number(row.revision)) : null;
      }
      default: {
        if (isCharacterChildClass(op.entityClass)) {
          const characterId = requireParentId(op);
          assertWrite(await loadCharacterOr403(characterId, userId));
          const table = CHARACTER_CHILD_TABLES[op.entityClass];
          const [row] = await db
            .select({ revision: table.revision })
            .from(table)
            .where(childRowWhere(table, characterId, op.entityId));
          return row ? appliedOutcome(op, Number(row.revision)) : null;
        }
        if (!isLibraryEntityClass(op.entityClass)) {
          // character_combat creates are upserts (no unique violation);
          // other classes have no create dispatcher.
          return null;
        }
        const campaignId = requireParentId(op);
        const cfg = libraryEntityConfig(op.entityClass);
        if (op.entityClass === 'campaign_library_maneuver') {
          // A replay discloses a definition only if the caller still owns it
          // and originally created this row with this operation or audit batch.
          const [found] = await db
            .select({ entry: campaignLibraryManeuvers })
            .from(campaignLibraryManeuvers)
            .innerJoin(campaigns, eq(campaignLibraryManeuvers.campaignId, campaigns.id))
            .where(
              and(
                eq(campaignLibraryManeuvers.id, op.entityId),
                eq(campaignLibraryManeuvers.campaignId, campaignId),
                eq(campaigns.ownerId, userId),
                isNull(campaigns.deletedAt),
                exists(
                  db
                    .select({ id: entityHistory.id })
                    .from(entityHistory)
                    .where(
                      and(
                        eq(entityHistory.entityClass, 'campaign_library_maneuver'),
                        eq(entityHistory.entityId, campaignLibraryManeuvers.id),
                        eq(entityHistory.campaignId, campaignId),
                        eq(entityHistory.actorUserId, userId),
                        eq(entityHistory.batchId, op.batchId ?? op.clientOpId),
                        eq(entityHistory.op, 'insert'),
                        sql`${entityHistory.newRow}->>'revision' = ${campaignLibraryManeuvers.revision}::text`,
                      ),
                    ),
                ),
              ),
            );
          return found ? appliedLibraryOutcome(op, cfg, found.entry) : null;
        }
        await requireCampaignOwner(campaignId, userId);
        const [row] = (await db
          .select()
          // biome-ignore lint/suspicious/noExplicitAny: generic library table runtime object
          .from(cfg.table as any)
          .where(
            and(eq(cfg.table.id, op.entityId), eq(cfg.table.campaignId, campaignId)),
          )) as Array<{ revision: unknown }>;
        return row ? appliedOutcome(op, Number(row.revision)) : null;
      }
    }
  } catch {
    // Any access/parent-resolution failure means this is not a clean
    // replay — fall through to the normal conflict outcome.
    return null;
  }
}

async function dispatchOperationInner(
  ctx: DispatchContext,
  op: OperationEnvelope,
  tx: AuditTx,
): Promise<OperationOutcome> {
  switch (op.entityClass) {
    case 'campaign':
      await requireCampaignOwner(op.entityId, ctx.userId);
      if (op.command !== 'patch')
        return {
          clientOpId: op.clientOpId,
          status: 'rejected',
          reason: 'Only campaign cover patches are supported',
        };
      return patchEntity({
        op,
        userId: ctx.userId,
        entityClass: 'campaign',
        tx,
        table: campaigns,
        childWhere: () => eq(campaigns.id, op.entityId),
        prepareUpdates: (updates) => prepareMediaAttachment(tx, 'campaign', op.entityId, updates),
      });
    case 'character':
      return dispatchCharacter(ctx, op, tx);
    case 'character_trait':
    case 'character_skill':
    case 'character_spell':
    case 'character_language':
    case 'character_technique':
      return dispatchCharacterChild(ctx, op, tx, op.entityClass);
    case 'character_inventory':
      return dispatchInventory(ctx, op, tx);
    case 'character_combat':
      return dispatchCombat(ctx, op, tx);
    case 'character_loadout':
      return dispatchLoadout(ctx, op, tx);
    case 'character_build_application':
      return dispatchBuildApplication(ctx, op);
    case 'campaign_shared_item':
      return dispatchSharedGear(ctx, op, tx);
    case 'campaign_library_trait':
    case 'campaign_library_skill':
    case 'campaign_library_spell':
    case 'campaign_library_item':
    case 'campaign_library_language':
    case 'campaign_library_technique':
    case 'campaign_library_style':
    case 'campaign_library_enchantment':
    case 'campaign_library_race':
    case 'campaign_library_maneuver':
    case 'campaign_library_build_template':
    case 'campaign_library_active_effect':
    case 'campaign_library_source':
    case 'campaign_library_modifier':
      return dispatchLibrary(ctx, op, op.entityClass, tx);
    default:
      return {
        clientOpId: op.clientOpId,
        status: 'rejected',
        reason: `entity class ${op.entityClass} not yet supported by /sync`,
      };
  }
}

// ---------- character ----------

async function dispatchCharacter(
  ctx: DispatchContext,
  op: OperationEnvelope,
  tx: AuditTx,
): Promise<OperationOutcome> {
  if (op.command === 'create') {
    const body = characterCreate.parse(op.attemptedValue);
    let enforceAttributeCaps = false;
    if (body.campaignId) {
      const { campaign } = await loadCampaignOr403(body.campaignId, ctx.userId);
      enforceAttributeCaps = campaign.enforceAttributeCaps;
    }
    assertAttributeCaps(enforceAttributeCaps, body);
    await prepareRace(tx, ctx.userId, null, body.campaignId ?? null, body);
    await prepareActiveEffects(tx, ctx.userId, null, body.campaignId ?? null, body);
    // Honor a client-supplied id so the local Dexie row keeps its
    // identity after the create round-trips.  If the id is already
    // taken, the unique index returns conflict via isUniqueViolation.
    const [created] = await tx
      .insert(characters)
      .values(characterInsertValues(body, { ownerId: ctx.userId, id: op.entityId }))
      .returning();
    if (!created) throw new HTTPException(500, { message: 'insert failed' });
    return appliedOutcome(op, Number(created.revision));
  }

  if (op.command === 'delete') {
    const access = await loadCharacterOr403(op.entityId, ctx.userId);
    assertWrite(access);
    // Deleting moves the character to the recycle bin. It leaves the cursor's
    // `accessible` set, so every device prunes it on its next pull; no
    // tombstone exists until the 30-day purge hard-deletes it.
    await binCharacter(tx, op.entityId, ctx.userId);
    return { clientOpId: op.clientOpId, status: 'applied' };
  }

  // patch
  //
  // loadCharacterOr403 grants READ access to campaign members
  // (canWrite=false); without the assertWrite below, any member of the
  // same campaign could patch someone else's character through /sync
  // even though the REST PATCH route forbids it.
  const access = await loadCharacterOr403(op.entityId, ctx.userId);
  assertWrite(access);
  if (op.fieldPath === 'lastEquipmentSwitch') {
    // One loadout switch: every item change and the Last Equipped record
    // commit together, sharing REST's validation (services/loadouts.ts).
    return appliedOutcome(
      op,
      await applyEquipmentSwitch(tx, ctx.userId, op.entityId, op.attemptedValue),
    );
  }
  if (!op.fieldPath) {
    const body = characterSyncPatch.parse(op.attemptedValue) as AttributeCapPatch;
    await assertCharacterPatchCaps(ctx.userId, access.character, body);
  } else if (
    op.fieldPath === 'campaignId' ||
    op.fieldPath === 'dx' ||
    op.fieldPath === 'iq' ||
    op.fieldPath === 'ht' ||
    op.fieldPath === 'willMod' ||
    op.fieldPath === 'perMod'
  ) {
    const shape = characterSyncPatch.shape as Record<string, z.ZodTypeAny>;
    const parsed = shape[op.fieldPath]?.parse(op.attemptedValue);
    await assertCharacterPatchCaps(ctx.userId, access.character, {
      [op.fieldPath]: parsed,
    } as AttributeCapPatch);
  }
  return await patchEntity({
    op,
    userId: ctx.userId,
    entityClass: 'character',
    tx,
    table: characters,
    prepareUpdates: async (updates) => {
      await prepareMediaAttachment(tx, 'character', op.entityId, updates);
      await prepareRace(
        tx,
        ctx.userId,
        op.entityId,
        updates.campaignId === undefined
          ? access.character.campaignId
          : (updates.campaignId as string | null),
        updates,
      );
      await prepareActiveEffects(
        tx,
        ctx.userId,
        op.entityId,
        updates.campaignId === undefined
          ? access.character.campaignId
          : (updates.campaignId as string | null),
        updates,
      );
      await detachLibraryReferencesForTransfer(tx, op.entityId, updates);
    },
    childWhere: () => eq(characters.id, op.entityId),
    valueTransform: (field, value) => {
      if (field === 'campaignId' && value !== null && value !== undefined) {
        return loadCampaignOr403(value as string, ctx.userId).then(() => value);
      }
      return value;
    },
  });
}

async function assertCharacterPatchCaps(
  userId: string,
  current: typeof characters.$inferSelect,
  patch: AttributeCapPatch,
): Promise<void> {
  if (!touchesAttributeCaps(patch)) return;
  const campaignId = patch.campaignId === undefined ? current.campaignId : patch.campaignId;
  const campaign = campaignId ? (await loadCampaignOr403(campaignId, userId)).campaign : null;
  assertAttributeCaps(campaign?.enforceAttributeCaps ?? false, current, patch);
}

/**
 * The offline form of Apply: one command, one transaction, the same service as
 * REST. The service recognizes an identical retry, so lost replies are safe.
 */
async function dispatchBuildApplication(
  ctx: DispatchContext,
  op: OperationEnvelope,
): Promise<OperationOutcome> {
  const command = buildApplyCommand.parse(op.attemptedValue);
  if (command.applicationId !== op.entityId)
    return {
      clientOpId: op.clientOpId,
      status: 'rejected',
      reason: 'application id does not match the operation',
    };
  const applied = await applyBuild(ctx.userId, requireParentId(op), command);
  return appliedOutcome(op, applied.revision);
}

/** Keep child sync writes on the same authorization and lock path. */
async function dispatchLibraryChild(
  ctx: DispatchContext,
  op: OperationEnvelope,
  tx: AuditTx,
  handlers: {
    create: (characterId: string) => Promise<number>;
    remove: (characterId: string) => Promise<void>;
    patch: (characterId: string) => Promise<OperationOutcome>;
  },
): Promise<OperationOutcome> {
  const characterId = requireParentId(op);
  const access = await loadChildParentAccess(ctx, characterId);
  assertWrite(access);
  if (op.command === 'create') {
    const revision = await handlers.create(characterId);
    return appliedOutcome(op, revision);
  }
  if (op.command === 'delete') {
    // Replayed deletes are idempotent after parent write access is established.
    await handlers.remove(characterId);
    return { clientOpId: op.clientOpId, status: 'applied' };
  }
  // Recheck permissions under locks before stale-base can return private row data.
  await lockLibraryReferenceScope(tx, characterId, ctx.userId);
  return handlers.patch(characterId);
}

// ---------- campaign library ----------

/**
 * Library writes share the REST route's service functions
 * (`createLibraryEntry` / `updateLibraryEntry` / `deleteLibraryEntry`), so
 * validation, reference preparation, owned-snapshot refresh and the campaign
 * revision fan-out are identical on both doors (AGENTS.md S12). Only the
 * campaign owner may write, exactly like the REST routes; the row must belong
 * to the campaign named by the envelope's `parentId`.
 */
async function dispatchLibrary(
  ctx: DispatchContext,
  op: OperationEnvelope,
  entityClass: LibraryEntityClass,
  tx: AuditTx,
): Promise<OperationOutcome> {
  const campaignId = op.parentId;
  if (typeof campaignId !== 'string') {
    return { clientOpId: op.clientOpId, status: 'rejected', reason: 'campaign id required' };
  }
  const cfg = libraryEntityConfig(entityClass);
  await lockCampaignOwner(tx, campaignId, ctx.userId);

  if (op.command === 'create') {
    const body = cfg.createSchema.parse(op.attemptedValue);
    const created = await createLibraryEntry(tx, cfg, campaignId, body, op.entityId);
    return appliedLibraryOutcome(op, cfg, created);
  }

  if (op.command === 'delete') {
    // Replayed deletes are idempotent once campaign ownership is established.
    await deleteLibraryEntry(tx, cfg, campaignId, op.entityId);
    return { clientOpId: op.clientOpId, status: 'applied' };
  }

  if (op.fieldPath !== undefined) {
    return {
      clientOpId: op.clientOpId,
      status: 'rejected',
      reason: 'library entries accept whole-entry patches only',
    };
  }
  const body = cfg.updateSchema.parse(op.attemptedValue);
  const result = await updateLibraryEntry(tx, cfg, campaignId, op.entityId, body, {
    baseRevision: op.baseRevision,
  });
  if (result.kind === 'not_found') {
    return { clientOpId: op.clientOpId, status: 'unauthorized', reason: 'not found' };
  }
  if (result.kind === 'stale') {
    if (entityClass === 'campaign_library_maneuver' && !op.batchId) {
      // Only a proven retry of this exact still-current revision is applied;
      // returning a newer row as the acknowledgement could silently rebind an
      // offline declaration to a definition the player did not choose.
      const [receipt] = await tx
        .select({ id: entityHistory.id })
        .from(entityHistory)
        .where(
          and(
            eq(entityHistory.entityClass, entityClass),
            eq(entityHistory.entityId, op.entityId),
            eq(entityHistory.campaignId, campaignId),
            eq(entityHistory.actorUserId, ctx.userId),
            eq(entityHistory.batchId, op.clientOpId),
            eq(entityHistory.op, 'update'),
            sql`${entityHistory.newRow}->>'revision' = ${String(result.current.revision)}`,
          ),
        )
        .limit(1);
      if (receipt) return appliedLibraryOutcome(op, cfg, result.current);
    }
    return {
      clientOpId: op.clientOpId,
      status: 'stale_base',
      reason: 'newer server revision',
      // The client compares this against its whole-entry prevValue, which is
      // the same public projection the cursor emits.
      latestEntity: libraryRowOut(cfg, result.current),
    };
  }
  return appliedLibraryOutcome(op, cfg, result.row);
}

function appliedLibraryOutcome(
  op: OperationEnvelope,
  cfg: AnyLibraryEntityConfig,
  row: Record<string, unknown>,
): OperationOutcome {
  const outcome = appliedOutcome(op, Number(row.revision));
  return op.entityClass === 'campaign_library_maneuver'
    ? { ...outcome, latestEntity: libraryRowOut(cfg, row) }
    : outcome;
}

// ---------- library-linked children (trait/skill/spell/language/technique) ----------

async function dispatchCharacterChild(
  ctx: DispatchContext,
  op: OperationEnvelope,
  tx: AuditTx,
  entityClass: LibraryLinkedChildClass,
): Promise<OperationOutcome> {
  const cfg: AnyLibraryLinkedChild = LIBRARY_LINKED_CHILDREN[entityClass];
  return dispatchLibraryChild(ctx, op, tx, {
    create: async (characterId) => {
      const body = cfg.createSchema.parse(op.attemptedValue);
      const created = await insertCharacterChild(
        tx,
        ctx.userId,
        cfg,
        characterId,
        body,
        op.entityId,
      );
      return Number(created.revision);
    },
    remove: async (characterId) => {
      await deleteCharacterChild(tx, cfg, characterId, op.entityId);
    },
    patch: async (characterId) =>
      patchEntity({
        op,
        userId: ctx.userId,
        entityClass,
        tx,
        table: cfg.table,
        prepareUpdates: async (updates) => {
          await prepareLibraryReference(
            tx,
            ctx.userId,
            characterId,
            cfg.referenceKind,
            updates,
            op.entityId,
          );
        },
        childWhere: () => childRowWhere(cfg.table, characterId, op.entityId),
      }),
  });
}

// ---------- character_inventory ----------

async function dispatchInventory(
  ctx: DispatchContext,
  op: OperationEnvelope,
  tx: AuditTx,
): Promise<OperationOutcome> {
  if (op.command === 'create') {
    const body = inventoryItemCreate.parse(op.attemptedValue);
    const characterId = requireParentId(op);
    const access = await loadChildParentAccess(ctx, characterId);
    assertWrite(access);
    // Lock the character row to prevent race conditions on inventory parent
    // validation, then validate the parent item if specified.
    await lockLibraryReferenceScope(tx, characterId, ctx.userId);
    if (body.parentId) await assertInventoryContainer(tx, body.parentId, characterId);
    const [created] = await tx
      .insert(inventoryItems)
      .values(
        await prepareLibraryReference(
          tx,
          ctx.userId,
          characterId,
          'items',
          inventoryInsertValues(body, { characterId, id: op.entityId }),
        ),
      )
      .returning();
    if (!created) throw new HTTPException(500, { message: 'insert failed' });
    await enforceEquippedOnPlayer(tx, characterId, created.equipped ? [created.id] : []);
    return appliedOutcome(op, Number(created.revision));
  }

  if (op.command === 'delete') {
    const characterId = requireParentId(op);
    const access = await loadChildParentAccess(ctx, characterId);
    assertWrite(access);
    // Use the same character-scoped tree lock as REST create/patch/delete
    // and the sync create/patch paths. The lock is held through reparenting
    // and deletion, so a move cannot validate against a tree that is being
    // changed underneath it.
    await lockLibraryReferenceScope(tx, characterId, ctx.userId);
    const [doomed] = await tx
      .select()
      .from(inventoryItems)
      .where(and(eq(inventoryItems.id, op.entityId), eq(inventoryItems.characterId, characterId)));
    if (!doomed) {
      // Idempotent delete — see the trait dispatcher for rationale.
      return { clientOpId: op.clientOpId, status: 'applied' };
    }
    await tx
      .update(inventoryItems)
      .set({ ...promotedInventoryLocation(doomed), updatedAt: new Date() })
      .where(
        and(eq(inventoryItems.parentId, op.entityId), eq(inventoryItems.characterId, characterId)),
      );
    await tx
      .delete(inventoryItems)
      .where(and(eq(inventoryItems.id, op.entityId), eq(inventoryItems.characterId, characterId)));
    return { clientOpId: op.clientOpId, status: 'applied' };
  }

  // patch
  const characterId = requireParentId(op);
  const access = await loadChildParentAccess(ctx, characterId);
  assertWrite(access);
  // Serialize inventory-tree checks with REST mutations for this character.
  // Validation and the write must share this transaction; otherwise two
  // concurrent reparent operations can both approve a cycle.
  await lockLibraryReferenceScope(tx, characterId, ctx.userId);
  const outcome = await patchEntity({
    op,
    userId: ctx.userId,
    entityClass: 'character_inventory',
    tx,
    table: inventoryItems,
    prepareUpdates: async (updates) => {
      await prepareLibraryReference(tx, ctx.userId, characterId, 'items', updates, op.entityId);
    },
    childWhere: () =>
      and(eq(inventoryItems.id, op.entityId), eq(inventoryItems.characterId, characterId)),
    valueTransform: (field, value) => {
      // numeric columns expect strings (drizzle decimal mapping)
      if (NUMERIC_INVENTORY_FIELDS.has(field)) return String(value);
      return value;
    },
    extraValidate: async (field, value) => {
      if (field === 'isContainer' && value === false)
        await assertEmptyInventoryContainer(tx, op.entityId, characterId);
      if (field === 'parentId') {
        // PostgreSQL accepts uppercase UUID literals but normalizes stored UUIDs
        // to lowercase. Compare canonical strings so a crafted case variant
        // cannot bypass the self/descendant checks before the write.
        const itemId = op.entityId.toLowerCase();
        if (value !== null && value !== undefined && typeof value !== 'string') {
          throw new HTTPException(400, { message: 'parentId must be a UUID' });
        }
        const parentId = typeof value === 'string' ? value.toLowerCase() : value;
        if (parentId === itemId) {
          throw new HTTPException(400, { message: 'an item cannot be its own parent' });
        }
        if (parentId !== null && parentId !== undefined) {
          // The parent must be an item on the SAME character.  The
          // cycle walk below scopes its lookups to this character, so
          // a foreign parent id would simply "not be found" and pass —
          // silently creating a cross-character containment link (the
          // REST patch route checks this via
          // assertParentBelongsToCharacter; mirror it here).
          await assertInventoryContainer(tx, parentId, characterId);
          await assertNoCycle(tx, itemId, parentId, characterId);
        }
      }
    },
  });
  if (outcome.status !== 'applied') return outcome;
  // Same rule as REST: equipping off the player is rejected, and a move off
  // the player unequips. The outcome keeps the patch's own revision, so the
  // cursor still delivers any later unequip to this device.
  const equips =
    op.fieldPath === undefined
      ? (op.attemptedValue as { equipped?: unknown } | null)?.equipped === true
      : op.fieldPath === 'equipped' && op.attemptedValue === true;
  await enforceEquippedOnPlayer(tx, characterId, equips ? [op.entityId] : []);
  return outcome;
}

async function assertNoCycle(
  tx: AuditTx,
  itemId: string,
  proposedParent: string,
  characterId: string,
) {
  const seen = new Set<string>();
  let current: string | null = proposedParent;
  while (current !== null) {
    if (current === itemId) {
      throw new HTTPException(400, { message: 'parent change would create an inventory cycle' });
    }
    if (seen.has(current)) {
      throw new HTTPException(400, { message: 'detected existing inventory cycle' });
    }
    seen.add(current);
    const [row] = await tx
      .select({ parentId: inventoryItems.parentId })
      .from(inventoryItems)
      .where(and(eq(inventoryItems.id, current), eq(inventoryItems.characterId, characterId)));
    if (!row) break;
    current = row.parentId;
  }
}

// ---------- character_loadout ----------

async function dispatchLoadout(
  ctx: DispatchContext,
  op: OperationEnvelope,
  tx: AuditTx,
): Promise<OperationOutcome> {
  const characterId = requireParentId(op);
  const access = await loadChildParentAccess(ctx, characterId);
  assertWrite(access);
  if (op.command === 'create') {
    const body = loadoutCreate.parse(op.attemptedValue);
    const created = await createLoadout(tx, ctx.userId, characterId, body, op.entityId);
    return appliedOutcome(op, Number(created.revision));
  }
  if (op.command === 'delete') {
    // Replayed deletes are idempotent once write access is established.
    await deleteLoadout(tx, characterId, op.entityId);
    return { clientOpId: op.clientOpId, status: 'applied' };
  }
  return patchEntity({
    op,
    userId: ctx.userId,
    entityClass: 'character_loadout',
    tx,
    table: characterLoadouts,
    prepareUpdates: async (updates) => {
      const { updatedAt: _updatedAt, ...fields } = updates;
      Object.assign(
        updates,
        await prepareLoadoutUpdate(
          tx,
          ctx.userId,
          characterId,
          op.entityId,
          fields as LoadoutUpdate,
        ),
      );
    },
    childWhere: () => childRowWhere(characterLoadouts, characterId, op.entityId),
  });
}

// ---------- campaign_shared_item (group gear) ----------

const reviewedRemoval = sharedGearOut.omit({ revision: true, createdAt: true, updatedAt: true });

function sharedGearRemovalSnapshot(value: unknown) {
  const entry = reviewedRemoval.parse(value);
  return { ...entry, ...sharedGearRatings(entry) };
}

/**
 * Group gear writes share REST's services (services/sharedGear.ts). Any
 * campaign member may write while the campaign has group gear turned on; the
 * entry must belong to the campaign named by the envelope's `parentId`.
 */
async function dispatchSharedGear(
  ctx: DispatchContext,
  op: OperationEnvelope,
  tx: AuditTx,
): Promise<OperationOutcome> {
  const campaignId = requireParentId(op);
  // A lost response may be retried after someone has already moved or
  // removed the destination. Its live row can no longer prove delivery.
  // Match the original audited insert, not just a client-supplied batch id.
  const take =
    op.command === 'patch' && op.fieldPath === 'take'
      ? sharedGearTake.parse(op.attemptedValue)
      : null;
  if (op.command === 'create' || take) {
    const insertedId = take ? take.itemIds?.[0] : op.entityId;
    if (insertedId) {
      const [receipt] = await tx
        .select({ id: entityHistory.id })
        .from(entityHistory)
        .where(
          and(
            eq(entityHistory.batchId, op.batchId ?? op.clientOpId),
            eq(entityHistory.actorUserId, ctx.userId),
            eq(entityHistory.entityClass, take ? 'character_inventory' : 'campaign_shared_item'),
            eq(entityHistory.entityId, insertedId),
            eq(entityHistory.op, 'insert'),
            take
              ? eq(entityHistory.characterId, take.characterId)
              : eq(entityHistory.campaignId, campaignId),
          ),
        )
        .limit(1);
      if (receipt) {
        await lockGroupGearCampaign(tx, campaignId, ctx.userId);
        const [entry] = await tx
          .select({ revision: campaignSharedItems.revision })
          .from(campaignSharedItems)
          .where(sharedGearWhere(campaignId, op.entityId));
        return entry
          ? appliedOutcome(op, Number(entry.revision))
          : { clientOpId: op.clientOpId, status: 'applied' };
      }
    }
  }
  if (op.command === 'create') {
    const body = sharedGearCreate.parse(op.attemptedValue);
    const created = await createSharedGear(tx, ctx.userId, campaignId, body, op.entityId);
    return appliedOutcome(op, Number(created.revision));
  }
  if (op.command === 'delete') {
    // A confirmation can predate another member's edits, or our own
    // earlier queued patches. Compare what the player actually reviewed
    // under the delete lock; an acknowledgement alone changes the revision.
    if (op.prevValue !== undefined || op.baseRevision !== undefined) {
      await lockGroupGearCampaign(tx, campaignId, ctx.userId);
      const [current] = await tx
        .select()
        .from(campaignSharedItems)
        .where(sharedGearWhere(campaignId, op.entityId))
        .for('update');
      if (current) {
        const latest = sharedGearRowOut(current);
        if (
          (op.baseRevision !== undefined && op.baseRevision !== latest.revision) ||
          (op.prevValue !== undefined &&
            !isDeepStrictEqual(
              sharedGearRemovalSnapshot(op.prevValue),
              sharedGearRemovalSnapshot(latest),
            ))
        )
          return {
            clientOpId: op.clientOpId,
            status: 'conflict',
            latestEntity: latest,
            reason: 'This item changed. Review it before removing it.',
          };
      }
    }
    // Replayed deletes are idempotent once membership and the feature hold.
    await deleteSharedGear(tx, ctx.userId, campaignId, op.entityId);
    return { clientOpId: op.clientOpId, status: 'applied' };
  }
  if (take) {
    // Client ids let the new inventory rows render at once and make a
    // retried take recognizable (AGENTS.md S7).
    if (!take.itemIds)
      return { clientOpId: op.clientOpId, status: 'rejected', reason: 'itemIds are required' };
    const { entry } = await takeSharedGear(
      tx,
      ctx.userId,
      campaignId,
      op.entityId,
      take,
      op.prevValue,
    );
    return entry
      ? appliedOutcome(op, Number(entry.revision))
      : { clientOpId: op.clientOpId, status: 'applied' };
  }
  const campaign = await lockGroupGearCampaign(tx, campaignId, ctx.userId);
  return patchEntity({
    op,
    userId: ctx.userId,
    entityClass: 'campaign_shared_item',
    tx,
    table: campaignSharedItems,
    prepareUpdates: async (updates) => {
      if (!campaign.enforceLegalityClass) updates.legalityClass = undefined;
    },
    childWhere: () => sharedGearWhere(campaignId, op.entityId),
    valueTransform: (field, value) => (NUMERIC_INVENTORY_FIELDS.has(field) ? String(value) : value),
    latestEntityOut: sharedGearRowOut,
  });
}

// ---------- character_combat ----------

async function dispatchCombat(
  ctx: DispatchContext,
  op: OperationEnvelope,
  tx: AuditTx,
): Promise<OperationOutcome> {
  if (op.command === 'delete') {
    return {
      clientOpId: op.clientOpId,
      status: 'rejected',
      reason: 'combat state is not deletable',
    };
  }
  const characterId = requireParentId(op);
  const candidate =
    op.command === 'patch' && op.fieldPath
      ? { [op.fieldPath]: op.attemptedValue }
      : op.attemptedValue;
  if (op.fieldPath && !Object.hasOwn(combatStateUpdate.shape, op.fieldPath)) {
    return {
      clientOpId: op.clientOpId,
      status: 'rejected',
      reason: `field "${op.fieldPath}" not writable on character_combat`,
    };
  }
  const body = combatStateUpdate.parse(candidate);
  const row = await writeCombatState(tx, ctx.userId, characterId, body);
  return appliedOutcome(op, Number(row.revision));
}

// ---------- shared patch helper ----------

interface PatchEntityArgs {
  readonly op: OperationEnvelope;
  readonly userId: string;
  readonly entityClass: WritableEntityClass;
  readonly tx: AuditTx;
  // biome-ignore lint/suspicious/noExplicitAny: drizzle table object
  readonly table: any;
  // biome-ignore lint/suspicious/noExplicitAny: drizzle expression
  readonly childWhere: () => any;
  readonly valueTransform?: (field: string, value: unknown) => unknown | Promise<unknown>;
  readonly extraValidate?: (field: string, value: unknown) => Promise<void> | void;
  readonly prepareUpdates?: (updates: Record<string, unknown>) => Promise<void>;
  /** The client's row shape for `stale_base`; defaults to the raw DB row. */
  // biome-ignore lint/suspicious/noExplicitAny: drizzle row of `table`
  readonly latestEntityOut?: (row: any) => unknown;
}

async function patchEntity(args: PatchEntityArgs): Promise<OperationOutcome> {
  const { op, entityClass, tx, table, childWhere, valueTransform, extraValidate } = args;
  const latestEntityOut = args.latestEntityOut ?? ((row: unknown) => row);
  const writableFields = WRITABLE_FOR_PATCH[entityClass];
  if (!writableFields) {
    return { clientOpId: op.clientOpId, status: 'rejected', reason: 'entity class not writable' };
  }

  const fieldPath = op.fieldPath;
  if (!fieldPath) {
    // Whole-body patch: validate against the partial schema and apply
    // every present field.  Used for create-style upserts (combat) and
    // for legacy clients that don't bother with per-field paths.
    //
    // Deliberately NOT built with `buildPatchSet`: `valueTransform` is
    // async and per-field (e.g. the character dispatcher re-validates a
    // patched `campaignId` against the actor's membership before it's
    // allowed through), which `buildPatchSet`'s synchronous
    // value-copy-or-stringify shape can't express.
    const validator = FIELD_VALIDATORS[entityClass];
    const body = validator.parse(op.attemptedValue);
    const updates: Record<string, unknown> = { updatedAt: new Date() };
    for (const [k, v] of Object.entries(body)) {
      if (v === undefined) continue;
      // Whole-body patches are not exempt from cross-field/entity
      // validation.  In particular, inventory parent changes need the same
      // ownership and cycle checks as field-path patches.
      if (extraValidate) await extraValidate(k, v);
      const transformed = valueTransform ? await valueTransform(k, v) : v;
      updates[k] = transformed;
    }
    // Lock the target row on the same transaction used for the update.
    // A pooled read followed by an unqualified UPDATE lets two devices
    // both accept the same base revision and silently overwrite each other.
    const [current] = await tx.select().from(table).where(childWhere()).for('update');
    if (!current) return { clientOpId: op.clientOpId, status: 'unauthorized', reason: 'not found' };
    if (current && op.baseRevision !== undefined && Number(current.revision) > op.baseRevision) {
      return {
        clientOpId: op.clientOpId,
        status: 'stale_base',
        reason: 'newer server revision',
        latestEntity: latestEntityOut(current),
      };
    }
    await args.prepareUpdates?.(updates);
    const result = await tx.update(table).set(updates).where(childWhere()).returning();
    const updated = result[0];
    if (!updated) return { clientOpId: op.clientOpId, status: 'unauthorized', reason: 'not found' };
    return appliedOutcome(op, Number(updated.revision));
  }

  if (!writableFields.includes(fieldPath)) {
    return {
      clientOpId: op.clientOpId,
      status: 'rejected',
      reason: `field "${fieldPath}" not writable on ${entityClass}`,
    };
  }

  const validator = FIELD_VALIDATORS[entityClass];
  const fieldShape = (validator.shape as Record<string, z.ZodTypeAny>)[fieldPath];
  if (!fieldShape) {
    return {
      clientOpId: op.clientOpId,
      status: 'rejected',
      reason: `no validator for field ${fieldPath}`,
    };
  }
  const parsed = fieldShape.parse(op.attemptedValue);
  if (extraValidate) await extraValidate(fieldPath, parsed);

  const [current] = await tx.select().from(table).where(childWhere()).for('update');
  if (!current) return { clientOpId: op.clientOpId, status: 'unauthorized', reason: 'not found' };
  if (current && op.baseRevision !== undefined && Number(current.revision) > op.baseRevision) {
    return {
      clientOpId: op.clientOpId,
      status: 'stale_base',
      reason: 'newer server revision',
      latestEntity: latestEntityOut(current),
    };
  }

  const transformed = valueTransform ? await valueTransform(fieldPath, parsed) : parsed;
  const updates: Record<string, unknown> = {
    [fieldPath]: transformed,
    updatedAt: new Date(),
  };
  await args.prepareUpdates?.(updates);
  const result = await tx.update(table).set(updates).where(childWhere()).returning();
  const updated = result[0];
  if (!updated) return { clientOpId: op.clientOpId, status: 'unauthorized', reason: 'not found' };
  return appliedOutcome(op, Number(updated.revision));
}

function appliedOutcome(op: OperationEnvelope, newRevision: number): OperationOutcome {
  return { clientOpId: op.clientOpId, status: 'applied', newRevision };
}

function requireParentId(op: OperationEnvelope): string {
  // Prefer the top-level `parentId` field on the envelope -- it's the
  // canonical home for child-entity routing.  We still fall back to
  // `attemptedValue.characterId` / `prevValue.characterId` so legacy
  // create envelopes (which include the parent on the body itself)
  // continue to work.
  if (typeof op.parentId === 'string') return op.parentId;
  const fromAttempted = (op.attemptedValue as { characterId?: string } | undefined)?.characterId;
  if (typeof fromAttempted === 'string') return fromAttempted;
  const fromPrev = (op.prevValue as { characterId?: string } | undefined)?.characterId;
  if (typeof fromPrev === 'string') return fromPrev;
  throw new HTTPException(400, {
    message: 'characterId required for child entity operations',
  });
}
