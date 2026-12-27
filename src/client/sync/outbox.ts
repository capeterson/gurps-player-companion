import { promotedInventoryLocation } from '../../shared/domain/inventoryAvailability.ts';
import { inventoryStackKey } from '../../shared/domain/inventoryStacks.ts';
import {
  type PlannedSwitch,
  applySwitchRows,
  equipmentSwitchProblem,
  isRedundantSwitch,
} from '../../shared/domain/loadouts.ts';
import {
  catalogScopeRequired,
  maneuverDisplay,
  resolveManeuverIntent,
} from '../../shared/domain/maneuvers.ts';
import { localInventoryPromotionUndo } from '../../shared/schemas/inventory.ts';
import { type EquipmentSwitch, equipmentSwitch } from '../../shared/schemas/loadout.ts';
import {
  type ManeuverIntent,
  maneuverIntent,
  maneuverLabel,
} from '../../shared/schemas/maneuver.ts';
import { HUMAN_RACE, characterRace } from '../../shared/schemas/race.ts';
import { buildOrderHeld, buildPlannedOn, isBuildApply } from './buildApplyOps.ts';
import {
  groupGearTransferCharacter,
  isCampaignContentClass,
  isGroupGearTake,
  isGroupGearTransfer,
} from './groupGearOps.ts';
import { libraryDependencyHeld } from './libraryDependencies.ts';
import { patchesOverlap, unsettledPatch } from './patchKeys.ts';
/**
 * Outbox: the durable queue of pending mutations.
 *
 * `enqueueOp` writes the local entity row AND the outbox entry inside
 * one Dexie transaction so a mutation is either fully durable
 * (visible in `useLiveQuery` AND queued for replay) or not at all.
 *
 * Coalescing (AGENTS.md rule 1): when a safe-to-replace `pending` or
 * server-confirmed transient patch exists for the same field, we delete it
 * and insert the latest value. A delivery-uncertain retry is retained as an
 * ordered predecessor because the server may already have applied it.
 * `create` and `delete` are never coalesced.
 */

import { type LibraryMechanics, libraryMechanics } from '../../shared/schemas/libraryMechanics.ts';
import {
  type EntityClass,
  type LibraryEntityClass,
  type OperationCommand,
  isLibraryEntityClass,
} from '../../shared/schemas/sync.ts';
import {
  type LocalCharacterCombat,
  type LocalCharacterInventory,
  type OutboxEntry,
  type OutboxStatus,
  coalesceKey,
  getLocalDb,
} from '../db/dexie.ts';
import {
  deleteSyncEntity,
  readSyncEntity,
  syncEntityTable,
  updateSyncEntity,
  writableSyncEntityTable,
} from '../db/syncEntityStore.ts';
import { canEditCharacter } from '../features/characters/useCharacterAccess.ts';
import { assertWritableSession } from '../lib/guestSession.ts';
import { readUserIdFromToken } from '../lib/tokenStore.ts';
import { makeFlashKey } from './flashBus.ts';
import {
  campaignTransferStores,
  detachLocalCampaignReferences,
  mergeCampaignTransferUndo,
  rebaseLocalManeuverAssignment,
  restoreLocalCampaignReferences,
} from './localCampaignTransfer.ts';
import {
  LocalManeuverError,
  MANEUVER_ACCESS_LOST,
  MANEUVER_FIELD,
  MANEUVER_PREDECESSOR_CHANGED,
  MANEUVER_SCOPE_CHANGED,
  type ManeuverProposal,
  type ManeuverScope,
  activeManeuverPatches,
  isManeuverPatch,
  maneuverDefinitionId,
  maneuverScope,
  readManeuverDefinition,
  sameManeuverScope,
} from './localManeuvers.ts';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const BROKEN_FALLBACK_UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{0,3}-8[0-9a-f]{0,3}-[0-9a-f]{12}$/i;

function formatUuidV4(bytes: Uint8Array): string {
  bytes[6] = ((bytes[6] ?? 0) & 0x0f) | 0x40;
  bytes[8] = ((bytes[8] ?? 0) & 0x3f) | 0x80;
  const hex = Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20, 32)}`;
}

/** Generate an RFC 4122 UUID for local entity, operation, and batch identity. */
export function newClientId(): string {
  const runtimeCrypto = globalThis.crypto;
  if (typeof runtimeCrypto?.randomUUID === 'function') {
    const id = runtimeCrypto.randomUUID();
    if (UUID_RE.test(id)) return id;
  }

  const bytes = new Uint8Array(16);
  if (typeof runtimeCrypto?.getRandomValues === 'function') {
    runtimeCrypto.getRandomValues(bytes);
  } else {
    // Very old/non-browser environments still need a structurally valid id.
    // These ids are deduplication keys, not authentication secrets.
    for (let index = 0; index < bytes.length; index += 1) {
      bytes[index] = Math.floor(Math.random() * 256);
    }
  }
  return formatUuidV4(bytes);
}

function wasGeneratedByBrokenUuidFallback(value: string | undefined): value is string {
  return value !== undefined && !UUID_RE.test(value) && BROKEN_FALLBACK_UUID_RE.test(value);
}

export interface EnqueueFieldPatchArgs {
  /** Draft saves compare inside the write transaction, including pending intent. */
  readonly skipIfUnchanged?: boolean;
  readonly localMediaUploadId?: string;
  /** Internal retry metadata; never part of the wire value. */
  readonly localCampaignTransferUndo?: OutboxEntry['localCampaignTransferUndo'];
  /** Server-confirmed generation used to retry a stale campaign assignment. */
  readonly campaignAssignmentBase?: number | undefined;
  /** Internal stale-base replay retains the current assignment generation. */
  readonly preserveCampaignCreateDependencies?: boolean;
  readonly entityClass: EntityClass;
  readonly entityId: string;
  readonly fieldPath: string;
  readonly attemptedValue: unknown;
  /**
   * Optional explicit prev-value override.  When omitted (the common
   * case) `enqueueFieldPatch` reads the field's current value from
   * Dexie inside the transaction so a server rejection can rollback
   * cleanly without the caller having to track the prior value.
   */
  readonly prevValue?: unknown;
  readonly baseRevision?: number | undefined;
  readonly humanName?: string | undefined;
  readonly flashKey?: string | undefined;
  /** Optional parent for child entity classes (trait/skill/inventory/combat). */
  readonly characterId?: string | undefined;
  /** Owning campaign of group gear (the envelope's `parentId`). */
  readonly campaignId?: string | undefined;
  /** Groups mutations from one user gesture for history fold-grouping. */
  readonly batchId?: string | undefined;
  /** Optional local-only deadline before this operation may be sent. */
  readonly nextEarliestAttemptAt?: string | undefined;
}

export function newLocalCombat(characterId: string, hp: number, fp: number): LocalCharacterCombat {
  const now = new Date().toISOString();
  return {
    id: characterId,
    characterId,
    currentHp: hp,
    currentFp: fp,
    conditions: [],
    maneuver: null,
    posture: 'standing',
    createdAt: now,
    updatedAt: now,
    revision: -1,
  };
}

/** A declaration's speculative projection and its bare intent become durable together. */
export async function enqueueManeuver(
  characterId: string,
  renderedScope: ManeuverScope,
  defaults: { hp: number; fp: number },
  proposal: ManeuverProposal,
  declarationId = newClientId(),
): Promise<void> {
  assertWritableSession();
  const db = getLocalDb();
  const viewerId = readUserIdFromToken();
  await db.transaction(
    'rw',
    [db.characters, db.characterCombat, db.campaigns, db.campaignLibraryManeuvers, db.outbox],
    async () => {
      const character = await db.characters.get(characterId);
      const campaign = character?.campaignId
        ? await db.campaigns.get(character.campaignId)
        : undefined;
      if (
        !character ||
        character.accessRevoked ||
        character.minimalViewMasked ||
        !canEditCharacter(
          character.ownerId,
          viewerId,
          campaign
            ? {
                ownerId: campaign.ownerId,
                ...(campaign.viewerRole ? { viewerRole: campaign.viewerRole } : {}),
                allowGmCharacterEditing: campaign.allowGmCharacterEditing === true,
              }
            : undefined,
        )
      )
        throw new LocalManeuverError(MANEUVER_ACCESS_LOST);
      const scope = maneuverScope(character);
      if (!sameManeuverScope(scope, renderedScope))
        throw new LocalManeuverError(MANEUVER_SCOPE_CHANGED);

      const stored = await db.characterCombat.get(characterId);
      const current = stored ?? newLocalCombat(characterId, defaults.hp, defaults.fp);
      const currentSelection = current.maneuverWithheld
        ? null
        : (current.maneuverSelection ?? null);
      if (
        proposal.kind === 'trigger_wait' &&
        currentSelection?.declarationId !== proposal.expectedId
      )
        throw new LocalManeuverError(MANEUVER_PREDECESSOR_CHANGED);
      const previous = {
        maneuver: current.maneuver,
        maneuverSelection: currentSelection,
        maneuverWithheld: current.maneuverWithheld === true,
      };
      const declaration = {
        declarationId,
        previousId: currentSelection?.declarationId ?? null,
        assignment: scope.assignment,
      };
      if (proposal.kind === 'custom' && !maneuverLabel.safeParse(proposal.label).success) {
        throw new LocalManeuverError('Enter a custom maneuver of 1–80 characters.');
      }
      const choice =
        proposal.kind === 'campaign'
          ? await readManeuverDefinition(proposal, campaign, viewerId)
          : undefined;
      let intent: ManeuverIntent;
      if (proposal.kind === 'campaign' && choice) {
        intent = maneuverIntent.parse({
          ...declaration,
          kind: 'campaign',
          campaignId: choice.definition.campaignId,
          definitionId: choice.definition.id,
          // A speculative selection is resolved locally, but this envelope
          // isn't drainable until its exact definition has been acknowledged.
          definitionRevision: Math.max(0, choice.definition.revision),
          variant: proposal.variant,
        });
      } else if (proposal.kind === 'catalog') {
        const { source, ...catalogChoice } = proposal;
        const scoped = catalogScopeRequired(catalogChoice.key, catalogChoice.variant);
        if (scoped && (!scope.campaignId || !source))
          throw new LocalManeuverError('This combat option is no longer available as selected.');
        intent = maneuverIntent.parse({
          ...catalogChoice,
          ...declaration,
          ...(scoped ? { scope: { campaignId: scope.campaignId, source } } : {}),
        });
      } else {
        const input =
          proposal.kind === 'trigger_wait'
            ? { kind: proposal.kind, defended: proposal.defended }
            : proposal;
        intent = maneuverIntent.parse({ ...input, ...declaration });
      }
      const selection = resolveManeuverIntent(intent, {
        current: currentSelection,
        ...scope,
        ...(campaign?.houseRules?.combatOptions
          ? { options: campaign.houseRules.combatOptions }
          : {}),
        ...(choice
          ? {
              definition: {
                ...choice.definition,
                revision: Math.max(0, choice.definition.revision),
              },
            }
          : {}),
      });
      // Keep no wire revision at rest until the exact optimistic write
      // resolves. The nonnegative placeholder above is only a local resolver
      // input, never a promise about the version to be sent.
      let attemptedValue: unknown = intent;
      if (choice?.dependency && intent.kind === 'campaign') {
        const { definitionRevision: _localOnly, ...unversioned } = intent;
        attemptedValue = unversioned;
      }
      const projection = {
        maneuver: maneuverDisplay(selection),
        maneuverWithheld: false,
        maneuverSelection:
          choice?.dependency && selection.kind === 'campaign'
            ? { ...selection, definitionRevision: -1 }
            : selection,
      };
      const predecessor = (await activeManeuverPatches(characterId)).at(-1);
      const baselineTime = await nextPatchTime(characterId);
      const exactWrites = choice?.dependency
        ? await db.outbox.bulkGet(choice.dependency.remaining)
        : [];
      const now = new Date(
        Math.max(
          Date.parse(baselineTime),
          ...exactWrites.map((write) => (write ? Date.parse(write.enqueuedAt) + 1 : 0)),
        ),
      ).toISOString();
      if (stored) await db.characterCombat.update(characterId, { ...projection, updatedAt: now });
      else await db.characterCombat.add({ ...current, ...projection, updatedAt: now });
      await db.outbox.add({
        clientOpId: declaration.declarationId,
        entityClass: 'character_combat',
        entityId: characterId,
        parentId: characterId,
        command: 'patch',
        fieldPath: MANEUVER_FIELD,
        coalesceKey: coalesceKey(characterId, MANEUVER_FIELD),
        attemptedValue,
        prevValue: previous,
        baseRevision: current.revision < 0 ? undefined : current.revision,
        validationVersion: 1,
        status: 'pending',
        enqueuedAt: now,
        attemptCount: 0,
        humanName: 'maneuver',
        flashKey: makeFlashKey('character_combat', characterId, MANEUVER_FIELD),
        predecessorClientOpId: predecessor?.clientOpId,
        localManeuver: { scope, projection, definition: choice?.dependency },
      });
    },
  );
}

/**
 * Patch one field on one entity.  Coalesces against any pending patch
 * for the same (entityId, fieldPath).
 */
export async function enqueueFieldPatch(args: EnqueueFieldPatchArgs): Promise<void> {
  await enqueueFieldPatches([args]);
}

/** One gesture's fields become durable together. Each retains its raw value,
 * coalescing key and rollback/flash behavior; batchId groups their audit history.
 */
export async function enqueueFieldPatches(
  patches: readonly EnqueueFieldPatchArgs[],
): Promise<void> {
  assertWritableSession();
  if (patches.length === 0) return;
  const db = getLocalDb();
  const batchId = patches.length > 1 ? newBatchId() : undefined;
  const stores = patches.flatMap((args) =>
    storesForOp(args.entityClass).map((store) => store.name),
  );
  if (
    patches.some((patch) => patch.entityClass === 'character' && patch.fieldPath === 'campaignId')
  )
    stores.push(db.characterCombat.name);
  await db.transaction('rw', [db.outbox, ...stores], async () => {
    for (const args of patches) {
      await enqueueFieldPatchInTransaction({ ...args, batchId: args.batchId ?? batchId });
    }
  });
}

async function enqueueFieldPatchInTransaction(input: EnqueueFieldPatchArgs): Promise<void> {
  let args = input;
  if (args.entityClass === 'character' && args.fieldPath === 'race') {
    args = { ...args, attemptedValue: characterRace.parse(args.attemptedValue) };
  }
  if (args.entityClass === 'character' && args.fieldPath === 'campaignId') {
    args = {
      ...args,
      attemptedValue:
        typeof args.attemptedValue === 'string'
          ? args.attemptedValue.toLowerCase()
          : args.attemptedValue,
      prevValue: typeof args.prevValue === 'string' ? args.prevValue.toLowerCase() : args.prevValue,
    };
  }
  const db = getLocalDb();
  if (args.entityClass === 'campaign' && args.fieldPath !== 'coverAssetId')
    throw new Error('Only campaign cover images use the outbox');
  if (args.entityClass === 'character_combat' && args.fieldPath === MANEUVER_FIELD)
    throw new Error('Declare maneuvers with enqueueManeuver');
  if (args.skipIfUnchanged) {
    const row = await readFieldPatchRow(args);
    if (!row) throw new Error('This entry is no longer available');
    if (JSON.stringify(row[args.fieldPath]) === JSON.stringify(args.attemptedValue)) return;
  }
  const ckey = coalesceKey(args.entityId, args.fieldPath);
  const now =
    args.entityClass === 'character_loadout' &&
    (args.fieldPath === 'mode' || args.fieldPath === 'includedLoadoutIds') &&
    args.characterId
      ? await compositionOrderTime(args.characterId, await nextPatchTime(args.entityId))
      : await afterInventoryBarriers(
          args.entityClass === 'character_inventory' ? args.characterId : undefined,
          await nextPatchTime(args.entityId),
        );
  // 1. Find any pending/transient_retry op(s) for the same field so we
  //    can coalesce them away -- AND, critically, carry forward the
  //    OLDEST one's prevValue instead of re-reading the local row.
  //    Bug this guards against (PR #46 review): the local row already
  //    holds the about-to-be-deleted op's optimistic attemptedValue,
  //    so reading "current local value" here would capture that
  //    unsynced intermediate value as the surviving op's prevValue.
  //    If the surviving op is later rejected, the orchestrator writes
  //    prevValue straight back into the row (S2) -- rolling back to a
  //    value the server never actually had, which then only heals on
  //    a later cursor pull (S4's pending-op skip no longer protects
  //    it once the outbox row is gone). Carrying forward the oldest
  //    delete's prevValue keeps rollback anchored to the last
  //    server-confirmed value through any number of coalesced taps.
  //    Affects every rapid-tap surface that patches a field more than
  //    once in quick succession (conditions toggles, pool bumpers,
  //    temp-effect steppers).
  const dupes = await db.outbox.where('coalesceKey').equals(ckey).toArray();
  if (
    args.entityClass === 'character' &&
    args.fieldPath === 'campaignId' &&
    !args.preserveCampaignCreateDependencies &&
    !dupes.some((op) => ['pending', 'in_flight', 'transient_retry'].includes(op.status))
  ) {
    // A new assignment generation starts only after the previous one settled.
    // Existing creates now belong before this move, even if they originally
    // waited for the previous assignment. Reclassify in the enqueue transaction
    // so a drain can never observe the new move with stale dependency flags.
    await db.outbox
      .filter(
        (op) =>
          op.command === 'create' &&
          op.parentId === args.entityId &&
          op.localWaitForCampaignAssignment === true,
      )
      .modify({ localWaitForCampaignAssignment: false });
  }
  const { coalescable, carriedPrev, predecessorClientOpId } = await coalesceSameKeyOps(dupes);
  let localCampaignTransferUndo = args.localCampaignTransferUndo;
  let localManeuverAssignment: OutboxEntry['localManeuverAssignment'];
  for (const entry of coalescable) {
    localCampaignTransferUndo = mergeCampaignTransferUndo(
      localCampaignTransferUndo,
      entry.localCampaignTransferUndo,
    );
  }

  // 2. prevValue precedence: an explicit caller override always wins
  //    (e.g. the orchestrator's stale_base self-heal passes the
  //    server-confirmed current value when refreshing a superseding
  //    op -- see orchestrator.ts's `newerPending` branch, which
  //    applies the exact same "carry the true original value forward"
  //    idea by hand). Otherwise carry forward the root coalesced op's
  //    prevValue. Only when nothing was pending for this field
  //    do we fall back to reading the local row fresh -- there's
  //    nothing to coalesce, so the local row's current value IS the
  //    last-synced value.
  // null is a confirmed empty field (e.g. armor before its first edit),
  // not a missing override. Losing it makes a second stale-base retry
  // compare the server against our optimistic value and falsely roll back.
  let prev =
    args.prevValue !== undefined
      ? args.prevValue
      : carriedPrev
        ? carriedPrev.value
        : await readFieldValue(args);
  if (args.entityClass === 'character' && args.fieldPath === 'race' && prev === undefined)
    prev = structuredClone(HUMAN_RACE);
  if (
    args.entityClass === 'character' &&
    args.fieldPath === 'campaignId' &&
    typeof prev === 'string'
  )
    prev = prev.toLowerCase();
  // baseRevision does NOT need the same carry-forward treatment:
  // applyLocalPatch (step 3 below) only ever touches `fieldPath` and
  // `updatedAt` on the local row, never `revision` -- local writes
  // don't bump it. So re-reading the local row's revision here
  // returns exactly the same last-known-server revision the coalesced
  // op captured, unless a cursor pull landed a newer one in between,
  // in which case picking up the fresher revision is correct, not a
  // bug.
  const baseRev = args.baseRevision ?? (await readEntityRevision(args));
  if (args.entityClass === 'character' && args.fieldPath === 'campaignId') {
    const current = await db.characters.get(args.entityId);
    const before =
      args.campaignAssignmentBase ??
      coalescable.sort((a, b) => a.enqueuedAt.localeCompare(b.enqueuedAt))[0]
        ?.localManeuverAssignment?.before ??
      current?.maneuverAssignment ??
      0;
    const changesAssignment = prev !== args.attemptedValue;
    localManeuverAssignment = { before, after: before + Number(changesAssignment) };
    if (current && (current.campaignId?.toLowerCase() ?? null) !== args.attemptedValue) {
      await db.characters.update(args.entityId, {
        maneuverAssignment: localManeuverAssignment.after,
      });
      localCampaignTransferUndo = mergeCampaignTransferUndo(
        localCampaignTransferUndo,
        await detachLocalCampaignReferences(
          args.entityId,
          current.campaignId?.toLowerCase() ?? null,
        ),
      );
    } else if (current) {
      await rebaseLocalManeuverAssignment(current, localManeuverAssignment.after);
    }
    // A coalesced return to the unchanged server campaign cancels the detach.
    if (args.attemptedValue === prev && !dupes.some((op) => op.status === 'in_flight'))
      await restoreLocalCampaignReferences(localCampaignTransferUndo ?? [], prev);
  }

  // 3. Apply the local row mutation immediately so `useLiveQuery`
  //    sees the user's typed value before the server even hears
  //    about it.  For child entities we need to know which parent
  //    table to touch -- the entityClass alone tells us.
  await applyLocalPatch(args);
  // 4. Insert the outbox row last so any rollback of step 3 (Dexie
  //    transaction abort) also drops the queued op.
  const op: OutboxEntry = {
    clientOpId: newClientId(),
    entityClass: args.entityClass,
    entityId: args.entityId,
    command: 'patch',
    coalesceKey: ckey,
    fieldPath: args.fieldPath,
    // attemptedValue is the raw new field value -- wrapping it with
    // a parent hint here would mean the orchestrator's rollback
    // path (which writes prevValue back into the local row) would
    // need to know to unwrap.  Carry the parent on `parentId`
    // instead so attemptedValue / prevValue stay primitive.
    attemptedValue: args.attemptedValue,
    prevValue: prev,
    baseRevision: baseRev,
    parentId: parentIdFor(args.entityClass, args.characterId, args.entityId, args.campaignId),
    validationVersion: 1,
    status: 'pending',
    enqueuedAt: now,
    attemptCount: 0,
    humanName: args.humanName,
    flashKey: args.flashKey,
    batchId: args.batchId,
    nextEarliestAttemptAt: args.nextEarliestAttemptAt,
    predecessorClientOpId,
    localCampaignTransferUndo,
    ...(localManeuverAssignment ? { localManeuverAssignment } : {}),
    localMediaUploadId: args.localMediaUploadId,
    localMediaReady: false,
  };
  await db.outbox.add(op);
}

/**
 * Coalesce the outbox rows that share one coalesce key (AGENTS.md S3).
 *
 * Safe-to-replace rows (`pending`, or a server-confirmed transient retry) are
 * deleted, and the ROOT one's prevValue is carried forward so a later
 * rollback lands on the last server-confirmed value rather than on an
 * unsynced intermediate. A delivery-uncertain row may already have been
 * applied, so it stays queued as the successor's ordered predecessor.
 * Callers must run inside the enqueue transaction.
 */
/** Race adoption resolves against the campaign at this point in the user's edit order. */
function raceCampaignOrder(a: OutboxEntry, b: OutboxEntry): boolean {
  return (
    a.entityClass === 'character' &&
    b.entityClass === 'character' &&
    a.entityId === b.entityId &&
    a.command === 'patch' &&
    b.command === 'patch' &&
    ((a.fieldPath === 'race' && b.fieldPath === 'campaignId') ||
      (a.fieldPath === 'campaignId' && b.fieldPath === 'race'))
  );
}

export function compositionPatch(op: OutboxEntry): boolean {
  return (
    op.entityClass === 'character_loadout' &&
    op.command === 'patch' &&
    (op.fieldPath === 'mode' || op.fieldPath === 'includedLoadoutIds')
  );
}

async function compositionOrderTime(characterId: string, at: string): Promise<string> {
  const prior = await getLocalDb()
    .outbox.filter((op) => op.parentId === characterId)
    .toArray();
  return new Date(
    Math.max(
      Date.parse(at),
      ...prior
        .filter(
          (op) =>
            compositionPatch(op) && ['pending', 'in_flight', 'transient_retry'].includes(op.status),
        )
        .map((op) => Date.parse(op.enqueuedAt) + 1),
    ),
  ).toISOString();
}

async function coalesceSameKeyOps(
  dupes: readonly OutboxEntry[],
  /** An earlier op the newer one cannot stand in for. */
  mustKeep: (op: OutboxEntry) => boolean = () => false,
): Promise<{
  coalescable: OutboxEntry[];
  carriedPrev: { value: unknown } | undefined;
  predecessorClientOpId: string | undefined;
}> {
  const unsettled = (await getLocalDb().outbox.toArray()).filter((op) =>
    ['pending', 'in_flight', 'transient_retry'].includes(op.status),
  );
  const mixed = unsettled.filter(unsettledPatch);
  const transfers = unsettled.filter(isGroupGearTransfer);
  const protectedIds = new Set(
    dupes
      .filter(
        (d) =>
          mustKeep(d) ||
          mixed.some(
            (other) =>
              other.fieldPath !== d.fieldPath &&
              other.enqueuedAt > d.enqueuedAt &&
              (patchesOverlap(d, other) || raceCampaignOrder(d, other)),
          ) ||
          // A later give, take or loadout switch was planned on this edit's
          // value; coalescing would move the edit behind it.
          transfers.some(
            (transfer) => transfer.enqueuedAt > d.enqueuedAt && transferPlannedOn(transfer, d),
          ) ||
          unsettled.some(
            (other) =>
              switchPlannedOn(other, d) ||
              buildPlannedOn(other, d) ||
              other.localManeuver?.definition?.remaining.includes(d.clientOpId),
          ) ||
          (compositionPatch(d) &&
            unsettled.some(
              (other) =>
                compositionPatch(other) &&
                other.parentId === d.parentId &&
                other.entityId !== d.entityId &&
                other.enqueuedAt > d.enqueuedAt,
            )),
      )
      .map((d) => d.clientOpId),
  );
  const coalescable = dupes.filter(
    (d) =>
      !protectedIds.has(d.clientOpId) &&
      (d.status === 'pending' || (d.status === 'transient_retry' && d.deliveryUncertain === false)),
  );
  const predecessors = dupes.filter(
    (d) =>
      protectedIds.has(d.clientOpId) ||
      d.status === 'in_flight' ||
      (d.status === 'transient_retry' && d.deliveryUncertain !== false),
  );
  let carriedPrev: { value: unknown } | undefined;
  let predecessorClientOpId = [...predecessors]
    .sort((a, b) => a.enqueuedAt.localeCompare(b.enqueuedAt))
    .at(-1)?.clientOpId;
  if (coalescable.length > 0) {
    // A confirmed-transient predecessor and its pending successor can both
    // become safe to replace. Follow their ancestry rather than trusting wall
    // clock order, which can tie or move backward.
    const coalescableIds = new Set(coalescable.map((entry) => entry.clientOpId));
    const roots = coalescable.filter(
      (entry) => !entry.predecessorClientOpId || !coalescableIds.has(entry.predecessorClientOpId),
    );
    const baselineCandidates = roots.length > 0 ? roots : coalescable;
    const baselineRoot = baselineCandidates.reduce((a, b) =>
      a.enqueuedAt < b.enqueuedAt || (a.enqueuedAt === b.enqueuedAt && a.clientOpId <= b.clientOpId)
        ? a
        : b,
    );
    carriedPrev = { value: baselineRoot.prevValue };
    predecessorClientOpId ??= baselineRoot.predecessorClientOpId;
  }
  const db = getLocalDb();
  for (const d of coalescable) {
    await db.outbox.delete(d.clientOpId);
  }
  return { coalescable, carriedPrev, predecessorClientOpId };
}

export interface EnqueueEntityPatchArgs {
  readonly entityClass: LibraryEntityClass | 'character_trait' | 'character_inventory';
  readonly entityId: string;
  /** Owning campaign; carried as the envelope's `parentId`. */
  readonly campaignId?: string;
  readonly characterId?: string;
  /**
   * The entry's full update body. The server validates it as one unit, and
   * every key stays protected from cursor overwrites until the op settles.
   */
  readonly attemptedValue: Record<string, unknown>;
  /**
   * Server-confirmed baseline override, used by the orchestrator's
   * stale-base resend. Normally read from the coalesced root or local row.
   */
  readonly prevValue?: Record<string, unknown> | undefined;
  /** Fields of the baseline that an earlier queued edit will have changed (`localSettledPrev`). */
  readonly settledPrev?: (baseline: unknown) => Readonly<Record<string, unknown>>;
  readonly baseRevision?: number | undefined;
  readonly humanName?: string | undefined;
  readonly batchId?: string | undefined;
}

/**
 * Whole-entry patch (AGENTS.md S13) for entities edited as one form whose
 * fields the server validates together. Same durability, coalescing and
 * predecessor rules as `enqueueFieldPatch`; `prevValue` is the full row.
 */
export async function enqueueEntityPatch(args: EnqueueEntityPatchArgs): Promise<void> {
  assertWritableSession();
  const db = getLocalDb();
  const table = writableSyncEntityTable(args.entityClass);
  const parentId = parentIdFor(args.entityClass, args.characterId, args.entityId, args.campaignId);
  if (!parentId) throw new Error('An owning character or campaign is required');
  await db.transaction('rw', [db.outbox, table], async () => {
    const current = await table.get(args.entityId);
    if (!current) throw new Error(`${args.humanName ?? 'This entry'} no longer exists`);
    const ckey = coalesceKey(args.entityId, undefined);
    const dupes = (await db.outbox.where('coalesceKey').equals(ckey).toArray()).filter(
      (op) => op.command === 'patch' && op.fieldPath === undefined,
    );
    // A patch may name only some fields (bulk changes do). It replaces an
    // earlier one only when it restates all of them; otherwise that one stays
    // queued ahead of it, in its place among other entries' edits. A retained
    // edit whose book key never resolved can never be sent, so it is replaced.
    const { carriedPrev, predecessorClientOpId } = await coalesceSameKeyOps(
      dupes,
      (op) =>
        !op.localSourceMigrationUnknown &&
        !Object.keys(op.attemptedValue as Record<string, unknown>).every((key) =>
          Object.hasOwn(args.attemptedValue, key),
        ),
    );
    const at = await nextPatchTime(args.entityId);
    const now =
      args.entityClass === 'campaign_library_maneuver'
        ? await afterManeuverDeclarations(args.entityId, at)
        : await afterInventoryBarriers(
            args.entityClass === 'character_inventory' ? args.characterId : undefined,
            at,
          );
    await table.put({ ...current, ...args.attemptedValue, updatedAt: now });
    const prevValue = args.prevValue ?? (carriedPrev ? carriedPrev.value : current);
    await db.outbox.add({
      clientOpId: newClientId(),
      entityClass: args.entityClass,
      entityId: args.entityId,
      command: 'patch',
      coalesceKey: ckey,
      attemptedValue: args.attemptedValue,
      prevValue,
      ...(args.settledPrev ? { localSettledPrev: args.settledPrev(prevValue) } : {}),
      baseRevision: args.baseRevision ?? (current.revision === -1 ? undefined : current.revision),
      parentId,
      validationVersion: 1,
      status: 'pending',
      enqueuedAt: now,
      attemptCount: 0,
      humanName: args.humanName,
      batchId: args.batchId,
      predecessorClientOpId,
    });
  });
}

/** A give or take was planned on the result of `edit` (an earlier patch). */
function transferPlannedOn(transfer: OutboxEntry, edit: OutboxEntry): boolean {
  if (edit.entityClass === 'campaign_shared_item') return edit.entityId === transfer.entityId;
  return (
    edit.entityClass === 'character_inventory' &&
    edit.parentId !== undefined &&
    edit.parentId === groupGearTransferCharacter(transfer)
  );
}

/**
 * A loadout switch was planned on the result of `edit`, an earlier inventory
 * edit of its character: the edit must stay ahead of it, never coalesced into
 * or requeued behind it.
 */
export function switchPlannedOn(op: OutboxEntry, edit: OutboxEntry): boolean {
  return (
    isEquipmentSwitchOp(op) &&
    edit.entityClass === 'character_inventory' &&
    edit.parentId === op.entityId &&
    op.enqueuedAt > edit.enqueuedAt
  );
}

/**
 * Resolve the canonical parent id for an outbox row: the character for
 * character children, the campaign for library classes and group gear (S6).
 * For combat the entityId IS the characterId (1:1 keyed), so we fall back
 * to it when the caller didn't pass `characterId` explicitly.  For
 * character / campaign rows the parent concept doesn't apply.
 */
function parentIdFor(
  entityClass: EntityClass,
  characterId: string | undefined,
  entityId: string,
  campaignId?: string,
): string | undefined {
  if (entityClass === 'character' || entityClass === 'campaign') return undefined;
  if (isCampaignContentClass(entityClass)) {
    if (!campaignId) throw new Error(`${entityClass} operations need their campaign id`);
    return campaignId;
  }
  if (characterId) return characterId;
  if (entityClass === 'character_combat') return entityId;
  return undefined;
}

/**
 * Field patches read their prior value and base revision from the local
 * character-family or group gear row. Library entries use whole-entry
 * patches and campaigns are cursor-only, so neither has a field-patch base
 * here.
 */
const FIELD_PATCH_CLASSES: ReadonlySet<EntityClass> = new Set([
  'campaign',
  'character',
  'character_trait',
  'character_skill',
  'character_spell',
  'character_language',
  'character_technique',
  'character_inventory',
  'character_combat',
  'character_loadout',
  'campaign_shared_item',
]);

async function readFieldPatchRow(
  args: EnqueueFieldPatchArgs,
): Promise<Record<string, unknown> | undefined> {
  if (!FIELD_PATCH_CLASSES.has(args.entityClass)) return undefined;
  return readSyncEntity(args.entityClass, args.entityId);
}

async function readFieldValue(args: EnqueueFieldPatchArgs): Promise<unknown> {
  return (await readFieldPatchRow(args))?.[args.fieldPath];
}

async function readEntityRevision(args: EnqueueFieldPatchArgs): Promise<number | undefined> {
  const rev = (await readFieldPatchRow(args))?.revision as number | undefined;
  return rev === -1 ? undefined : rev;
}

/** The character field that carries a loadout switch (Last Equipped). */
export const EQUIPMENT_SWITCH_FIELD = 'lastEquipmentSwitch';

/** True for the outbox row of a loadout switch. */
export function isEquipmentSwitchOp(
  op: Pick<OutboxEntry, 'entityClass' | 'command' | 'fieldPath'>,
): boolean {
  return (
    op.entityClass === 'character' &&
    op.command === 'patch' &&
    op.fieldPath === EQUIPMENT_SWITCH_FIELD
  );
}

/** A stored inventory row with the identity of the stack its units merge into. */
export type SwitchInventoryItem = LocalCharacterInventory & { readonly stackKey: string | null };

export interface EnqueueEquipmentSwitchArgs {
  readonly characterId: string;
  /** Toast label, e.g. "Equip Melee". */
  readonly humanName: string;
  /** Plans the switch from the stored inventory, inside the enqueue transaction. */
  readonly plan: (
    items: readonly SwitchInventoryItem[],
    current: EquipmentSwitch | null,
  ) => PlannedSwitch;
}

/**
 * Queue one loadout switch (Equip or Restore Last Equipped). Every changed
 * inventory row and the character's Last Equipped record update locally in
 * one transaction with ONE operation, which the server applies atomically:
 * remainders split off a stack appear as speculative rows (`revision: -1`)
 * copied from their source, and rows merged back into their source vanish.
 * Switches are never coalesced: each record's `before` values describe the
 * state the previous switch produced, so they replay strictly in order (and
 * in order with the character's other inventory operations; see
 * `readDrainableOps`). A rejection restores every item (orchestrator).
 */
export async function enqueueEquipmentSwitch(
  args: EnqueueEquipmentSwitchArgs,
): Promise<PlannedSwitch> {
  assertWritableSession();
  const db = getLocalDb();
  return db.transaction('rw', [db.outbox, db.characters, db.characterInventory], async () => {
    const character = await db.characters.get(args.characterId);
    if (!character) throw new Error('This character is not available on this device');
    const rows = await db.characterInventory
      .where('characterId')
      .equals(args.characterId)
      .toArray();
    const items = rows.map((row) => ({ ...row, stackKey: inventoryStackKey(row) }));
    const planned = args.plan(items, character.lastEquipmentSwitch ?? null);
    // A repeated tap must not replace the last useful undo record.
    if (isRedundantSwitch(planned, character.lastEquipmentSwitch ?? null)) return planned;
    const record = equipmentSwitch.parse(planned.record);
    const problem = equipmentSwitchProblem(items, record);
    if (problem) throw new Error(problem);
    // Strictly after the character's queued inventory operations and group
    // gear transfers: replay order between them is decided by this timestamp.
    const now = await inventoryOrderTime(args.characterId, args.characterId);
    const applied = new Map(
      applySwitchRows(rows, record).map((row) => [row.id.toLowerCase(), row]),
    );
    const written: LocalCharacterInventory[] = [];
    const removed: string[] = [];
    for (const change of record.changes) {
      const row = applied.get(change.itemId.toLowerCase());
      if (!row) removed.push(change.itemId);
      else if (change.before === null)
        written.push({ ...row, createdAt: now, updatedAt: now, revision: -1 });
      else written.push({ ...row, updatedAt: now });
    }
    await db.characterInventory.bulkDelete(removed);
    await db.characterInventory.bulkPut(written);
    await db.characters.update(args.characterId, { lastEquipmentSwitch: record, updatedAt: now });
    const clientOpId = newClientId();
    await db.outbox.add({
      clientOpId,
      entityClass: 'character',
      entityId: args.characterId,
      command: 'patch',
      // Unique: a later switch must queue behind this one, never replace it.
      coalesceKey: `${coalesceKey(args.characterId, EQUIPMENT_SWITCH_FIELD)}:${clientOpId}`,
      fieldPath: EQUIPMENT_SWITCH_FIELD,
      attemptedValue: record,
      prevValue: character.lastEquipmentSwitch ?? null,
      baseRevision: character.revision === -1 ? undefined : character.revision,
      validationVersion: 1,
      status: 'pending',
      enqueuedAt: now,
      attemptCount: 0,
      humanName: args.humanName,
      flashKey: makeFlashKey('character', args.characterId, EQUIPMENT_SWITCH_FIELD),
    });
    return planned;
  });
}

export interface EnqueueCreateArgs<T> {
  readonly entityClass: EntityClass;
  /** Client-generated id (uuidv7).  Carried into the server as the canonical id. */
  readonly entityId: string;
  /** Full entity payload to insert into the local store and POST to /sync. */
  readonly attemptedValue: T;
  /** Local-only selected declarations; never included in the operation envelope. */
  readonly localLibraryMechanics?: LibraryMechanics | null | undefined;
  readonly humanName?: string | undefined;
  readonly characterId?: string | undefined;
  /** Owning campaign for library classes (the envelope's `parentId`). */
  readonly campaignId?: string | undefined;
  readonly batchId?: string | undefined;
}

export async function enqueueCreate<T extends Record<string, unknown>>(
  args: EnqueueCreateArgs<T>,
): Promise<void> {
  assertWritableSession();
  const db = getLocalDb();
  const now = new Date().toISOString();
  const op: OutboxEntry = {
    clientOpId: newClientId(),
    entityClass: args.entityClass,
    entityId: args.entityId,
    command: 'create',
    coalesceKey: `${coalesceKey(args.entityId, undefined)}:create`,
    // For creates we also include `characterId` on the body so the
    // server can read the parent off `attemptedValue` (the legacy
    // path); the new top-level `parentId` is the canonical lookup
    // but we keep both for forward compatibility with older servers.
    attemptedValue: args.characterId
      ? { ...args.attemptedValue, characterId: args.characterId }
      : args.attemptedValue,
    parentId: parentIdFor(args.entityClass, args.characterId, args.entityId, args.campaignId),
    validationVersion: 1,
    status: 'pending',
    enqueuedAt: now,
    attemptCount: 0,
    humanName: args.humanName,
    batchId: args.batchId,
  };
  await db.transaction('rw', [db.outbox, ...storesForOp(args.entityClass)], async () => {
    if (op.parentId && !isCampaignContentClass(args.entityClass)) {
      op.localWaitForCampaignAssignment = Boolean(
        await db.outbox
          .where('entityId')
          .equals(op.parentId)
          .filter(
            (entry) =>
              entry.entityClass === 'character' &&
              entry.command === 'patch' &&
              entry.fieldPath === 'campaignId' &&
              ['pending', 'in_flight', 'transient_retry'].includes(entry.status),
          )
          .first(),
      );
    }
    op.enqueuedAt = await afterInventoryBarriers(
      args.entityClass === 'character_inventory' ? op.parentId : undefined,
      op.enqueuedAt,
    );
    await applyLocalCreate(args);
    await db.outbox.add(op);
  });
}

export interface EnqueueDeleteArgs {
  readonly entityClass: EntityClass;
  readonly entityId: string;
  readonly humanName?: string | undefined;
  readonly characterId?: string | undefined;
  /** Owning campaign for library classes (the envelope's `parentId`). */
  readonly campaignId?: string | undefined;
  readonly prevValue?: unknown;
  readonly batchId?: string | undefined;
}

export async function enqueueDelete(args: EnqueueDeleteArgs): Promise<void> {
  assertWritableSession();
  const db = getLocalDb();
  await db.transaction('rw', [db.outbox, ...storesForOp(args.entityClass)], async () => {
    await enqueueDeleteInTransaction(args);
  });
}

/**
 * Delete one gesture's entities atomically and retain one history batch id.
 * They replay in the given order even within one millisecond: a rule must be
 * gone before the entry it refers to.
 */
export async function enqueueDeletes(args: readonly EnqueueDeleteArgs[]): Promise<void> {
  assertWritableSession();
  if (args.length === 0) return;
  const db = getLocalDb();
  const batchId = args.length > 1 ? newBatchId() : undefined;
  const stores = args.flatMap((entry) => storesForOp(entry.entityClass).map((store) => store.name));
  await db.transaction('rw', [db.outbox, ...stores], async () => {
    let previous = 0;
    for (const entry of args)
      previous = await enqueueDeleteInTransaction(
        { ...entry, batchId: entry.batchId ?? batchId },
        previous + 1,
      );
  });
}

/** Returns the enqueue time, which is at least `earliest` (epoch milliseconds). */
async function enqueueDeleteInTransaction(args: EnqueueDeleteArgs, earliest = 0): Promise<number> {
  const db = getLocalDb();
  const at = new Date(
    Math.max(
      earliest,
      args.entityClass === 'campaign_shared_item' ||
        args.entityClass === 'campaign_library_maneuver'
        ? Date.parse(await nextPatchTime(args.entityId))
        : Date.now(),
    ),
  ).toISOString();
  const now =
    args.entityClass === 'campaign_library_maneuver'
      ? await afterManeuverDeclarations(args.entityId, at)
      : await afterInventoryBarriers(
          args.entityClass === 'character_inventory' ? args.characterId : undefined,
          at,
        );
  const prevValue =
    args.prevValue === undefined
      ? await readLocalEntity(args.entityClass, args.entityId)
      : args.prevValue;
  const op: OutboxEntry = {
    clientOpId: newClientId(),
    entityClass: args.entityClass,
    entityId: args.entityId,
    command: 'delete',
    coalesceKey: `${coalesceKey(args.entityId, undefined)}:delete`,
    attemptedValue: args.characterId ? { characterId: args.characterId } : null,
    prevValue,
    parentId: parentIdFor(args.entityClass, args.characterId, args.entityId, args.campaignId),
    validationVersion: 1,
    status: 'pending',
    enqueuedAt: now,
    attemptCount: 0,
    humanName: args.humanName,
    batchId: args.batchId,
  };
  if (args.entityClass === 'character_inventory') {
    const doomed = await db.characterInventory.get(args.entityId);
    if (doomed) {
      const children = await db.characterInventory
        .where('parentId')
        .equals(args.entityId)
        .filter((child) => child.characterId === doomed.characterId)
        .toArray();
      const after = promotedInventoryLocation(doomed);
      op.localInventoryPromotionUndo = localInventoryPromotionUndo.parse(
        children.map((child) => ({
          id: child.id,
          before: {
            parentId: child.parentId,
            worn: child.worn,
            externalLocation: child.externalLocation,
          },
          after,
        })),
      );
      for (const child of children) await db.characterInventory.update(child.id, after);
    }
  }
  await applyLocalDelete(args.entityClass, args.entityId);
  await db.outbox.add(op);
  return Date.parse(now);
}

async function readLocalEntity(entityClass: EntityClass, entityId: string): Promise<unknown> {
  return readSyncEntity(entityClass, entityId);
}

/**
 * Run multiple enqueue* calls under a single shared batchId.  Every op
 * enqueued within `fn` that passes the returned `batchId` will share the
 * same group id so the history UI can fold them into one expandable entry.
 *
 * Usage:
 *   const batchId = newBatchId();
 *   await enqueueFieldPatch({ ..., batchId });
 *   await enqueueFieldPatch({ ..., batchId });
 */
export function newBatchId(): string {
  return newClientId();
}

// ---------- internal: local writers ----------

function storesForOp(entityClass: EntityClass) {
  const table = syncEntityTable(entityClass);
  if (!table) return [];
  return entityClass === 'character' ? [table, ...campaignTransferStores()] : [table];
}

async function applyLocalPatch(args: EnqueueFieldPatchArgs): Promise<void> {
  await updateSyncEntity(args.entityClass, args.entityId, {
    [args.fieldPath]: args.attemptedValue,
    ...(args.entityClass === 'character_combat' && args.fieldPath === 'maneuver'
      ? { maneuverSelection: null, maneuverWithheld: false }
      : {}),
    updatedAt: new Date().toISOString(),
  });
}

async function applyLocalCreate<T extends Record<string, unknown>>(
  args: EnqueueCreateArgs<T>,
): Promise<void> {
  const now = new Date().toISOString();
  const base = {
    id: args.entityId,
    createdAt: now,
    updatedAt: now,
    /**
     * Sentinel revision for locally-created rows that haven't sync'd
     * yet.  -1 lets the cursor pull "if revision <= 0 don't overwrite
     * with server-side data unless the server confirms ownership of
     * this id".  Once /sync/operations returns `applied` with a real
     * revision, the orchestrator overwrites this.
     */
    revision: -1,
    ...args.attemptedValue,
    // Campaign content is looked up by campaign; the id travels as parentId,
    // never inside the (strict) create body.
    ...(isCampaignContentClass(args.entityClass) && args.campaignId
      ? { campaignId: args.campaignId }
      : {}),
  } as Record<string, unknown>;
  if (args.entityClass === 'character_trait' || args.entityClass === 'character_skill') {
    const snapshot =
      args.localLibraryMechanics == null
        ? null
        : libraryMechanics.parse(args.localLibraryMechanics);
    const field = args.entityClass === 'character_trait' ? 'libraryTraitId' : 'librarySkillId';
    if (snapshot && (snapshot.sourceId !== base[field] || snapshot.detached))
      throw new Error('Selected library rules do not match the new copy');
    base.libraryMechanics = snapshot;
  }
  const table = writableSyncEntityTable(args.entityClass);
  await table.put(
    args.entityClass === 'character_combat'
      ? ({ ...base, characterId: args.entityId } as unknown as {
          id: string;
          revision: number;
          [key: string]: unknown;
        })
      : (base as unknown as { id: string; revision: number; [key: string]: unknown }),
  );
}

async function applyLocalDelete(entityClass: EntityClass, entityId: string): Promise<void> {
  await deleteSyncEntity(entityClass, entityId);
}

// ---------- queries used by the orchestrator ----------

/**
 * Ops eligible to drain right now.
 *
 * Includes BOTH `pending` (never tried) AND `transient_retry`
 * (previous attempt failed transiently, waiting for backoff to elapse)
 * rows.  Without the second status, an op that hits a single network
 * blip would get stuck in `transient_retry` forever -- the orchestrator
 * never re-promotes them to `pending`, so a status filter that only
 * matches `pending` would silently drop them.
 *
 * Rows with a future `nextEarliestAttemptAt` are held back so the
 * backoff window is honored.  Crucially, holding back a `create` also
 * holds back every later op that depends on it: patches/deletes on the
 * same entity and any op whose `parentId` is the held-back entity.
 * Without that gate, a child patch could drain while its parent create
 * was still backing off -- the server answers `unauthorized: not found`
 * and the orchestrator rolls the user's queued edit back (data loss)
 * even though the create would have succeeded seconds later.
 *
 * Campaign assignments wait for older creates and gate destination creates until
 * acknowledged: even a parent
 * patch included earlier in the same batch can fail transiently, so its children
 * must wait for a later drain. Ordinary independent field patches stay parallel.
 */
export async function resolveLegacyCampaignDependency(
  clientOpId: string,
  wait: boolean,
): Promise<void> {
  const db = getLocalDb();
  await db.transaction('rw', [db.outbox, db.characters], async () => {
    const op = await db.outbox.get(clientOpId);
    if (!op?.localCampaignDependencyUnknown) return;
    const assignments = (
      await db.outbox
        .where('entityId')
        .equals(op.parentId ?? '')
        .toArray()
    )
      .filter(
        (entry) =>
          entry.entityClass === 'character' &&
          entry.command === 'patch' &&
          entry.fieldPath === 'campaignId' &&
          ['pending', 'in_flight', 'transient_retry'].includes(entry.status),
      )
      .sort((a, b) => a.enqueuedAt.localeCompare(b.enqueuedAt));
    const current = (await db.characters.get(op.parentId ?? ''))?.campaignId;
    const chosen =
      assignments.length > 0
        ? wait
          ? assignments.at(-1)?.attemptedValue
          : assignments[0]?.prevValue
        : current;
    if (op.localRequiredCampaignId !== undefined && chosen !== op.localRequiredCampaignId)
      throw new Error(
        'Move the character to the library addition’s campaign before confirming its order.',
      );
    await db.outbox.update(clientOpId, {
      localWaitForCampaignAssignment: wait,
      localCampaignDependencyUnknown: false,
      ...(typeof chosen === 'string' || chosen === null ? { localRequiredCampaignId: chosen } : {}),
    });
  });
}

export async function readDrainableOps(limit: number, nowMs = Date.now()): Promise<OutboxEntry[]> {
  const db = getLocalDb();
  const now = new Date(nowMs).toISOString();
  const unsettled = await db.outbox
    .where('status')
    .anyOf(['pending', 'transient_retry', 'in_flight'])
    .toArray();
  const assignmentOps = unsettled
    .filter(
      (op) =>
        op.entityClass === 'character' && op.command === 'patch' && op.fieldPath === 'campaignId',
    )
    .sort((a, b) => a.enqueuedAt.localeCompare(b.enqueuedAt));
  const assignmentsByCharacter = new Map<string, OutboxEntry[]>();
  for (const op of assignmentOps) {
    const moves = assignmentsByCharacter.get(op.entityId);
    if (moves) moves.push(op);
    else assignmentsByCharacter.set(op.entityId, [op]);
  }
  const assignmentsFor = (parentId: string | undefined) =>
    (parentId === undefined ? undefined : assignmentsByCharacter.get(parentId)) ?? [];
  const campaignCreateReady = new Set<string>();
  for (const op of unsettled) {
    if (op.command !== 'create' || op.localRequiredCampaignId === undefined) continue;
    const moves = assignmentsFor(op.parentId);
    const current =
      moves.length > 0
        ? moves[0]?.prevValue
        : (await db.characters.get(op.parentId ?? ''))?.campaignId;
    if (
      current === op.localRequiredCampaignId &&
      !moves.some((move) => move.status === 'in_flight')
    )
      campaignCreateReady.add(op.clientOpId);
    else if (
      current !== op.localRequiredCampaignId &&
      !moves.some((move) => move.attemptedValue === op.localRequiredCampaignId)
    ) {
      // A rejected/coalesced prerequisite must not release a linked create
      // against the wrong campaign or strand it without recovery guidance.
      op.localCampaignDependencyUnknown = true;
      await db.outbox.update(op.clientOpId, { localCampaignDependencyUnknown: true });
    }
  }
  const all = unsettled.filter((op) => op.status !== 'in_flight');
  const builds = unsettled.filter(isBuildApply);
  // Campaigns that a still-unsettled linked create requires its character
  // to be in, keyed by that character: a move away from one must wait.
  const requiredCampaignsByCharacter = new Map<string, Set<unknown>>();
  for (const child of unsettled) {
    if (
      child.command !== 'create' ||
      child.parentId === undefined ||
      child.localRequiredCampaignId === undefined
    )
      continue;
    const required = requiredCampaignsByCharacter.get(child.parentId) ?? new Set<unknown>();
    required.add(child.localRequiredCampaignId);
    requiredCampaignsByCharacter.set(child.parentId, required);
  }
  const parentsWithEarlierCreates = new Set(
    unsettled
      .filter(
        (op) =>
          op.command === 'create' &&
          // A build waits for earlier moves itself; a move must not wait for it.
          !isBuildApply(op) &&
          (op.localSourceMigrationUnknown ||
            op.localCampaignDependencyUnknown ||
            (op.localRequiredCampaignId === undefined && !op.localWaitForCampaignAssignment)) &&
          op.parentId !== undefined,
      )
      .map((op) => op.parentId),
  );
  // Deterministic replay order: enqueue time, then create < patch <
  // delete so a create+patch enqueued in the same millisecond can never
  // invert (the server applies the batch in array order).
  const commandRank: Record<OperationCommand, number> = { create: 0, patch: 1, delete: 2 };
  all.sort((a, b) => {
    if (a.enqueuedAt !== b.enqueuedAt) return a.enqueuedAt < b.enqueuedAt ? -1 : 1;
    if (a.command !== b.command) return commandRank[a.command] - commandRank[b.command];
    return a.clientOpId < b.clientOpId ? -1 : 1;
  });
  const heldBackCreates = new Set<string>();
  const unsettledCreates = new Set(
    unsettled
      .filter((candidate) => candidate.command === 'create')
      .map((candidate) => candidate.entityId),
  );
  const unsettledClientOpIds = new Set(unsettled.map((candidate) => candidate.clientOpId));
  const libraryWrites = unsettled.filter((candidate) =>
    isLibraryEntityClass(candidate.entityClass),
  );
  const campaignsByCharacter = new Map<string, string | undefined>();
  const ready: OutboxEntry[] = [];
  for (const op of all) {
    const backingOff = op.nextEarliestAttemptAt !== undefined && op.nextEarliestAttemptAt > now;
    // Inventory containment is carried in the create body / parentId field,
    // not in the envelope's parentId (that is the character id). Do not send
    // a child or reparent operation until a speculative container create has
    // been acknowledged and removed from the outbox. Using a later drain also
    // prevents a transient parent outcome from turning its dependent into a
    // permanent server rejection in the same request.
    const inventoryContainerId =
      op.entityClass === 'character_inventory' &&
      ((op.command === 'create' &&
        op.attemptedValue &&
        typeof op.attemptedValue === 'object' &&
        typeof (op.attemptedValue as { parentId?: unknown }).parentId === 'string') ||
        (op.command === 'patch' &&
          op.fieldPath === 'parentId' &&
          typeof op.attemptedValue === 'string'))
        ? op.command === 'create'
          ? (op.attemptedValue as { parentId: string }).parentId
          : (op.attemptedValue as string)
        : undefined;
    const mixedPatchHeld =
      op.command === 'patch' &&
      unsettled.some(
        (previous) =>
          previous.clientOpId !== op.clientOpId &&
          unsettledPatch(previous) &&
          previous.enqueuedAt < op.enqueuedAt &&
          (previous.fieldPath === undefined || op.fieldPath === undefined) &&
          patchesOverlap(previous, op),
      );
    let libraryCampaignId = isCampaignContentClass(op.entityClass) ? op.parentId : undefined;
    const libraryCharacterId = op.entityClass === 'character' ? op.entityId : op.parentId;
    if (libraryWrites.length && !isCampaignContentClass(op.entityClass) && libraryCharacterId) {
      if (!campaignsByCharacter.has(libraryCharacterId))
        campaignsByCharacter.set(
          libraryCharacterId,
          (await db.characters.get(libraryCharacterId))?.campaignId ?? undefined,
        );
      libraryCampaignId =
        op.localRequiredCampaignId ?? campaignsByCharacter.get(libraryCharacterId);
    }
    const earlierRaceCampaignPatch = unsettled.some(
      (previous) => previous.enqueuedAt < op.enqueuedAt && raceCampaignOrder(previous, op),
    );
    const compositionHeld =
      compositionPatch(op) &&
      unsettled.some(
        (previous) =>
          compositionPatch(previous) &&
          previous.parentId === op.parentId &&
          previous.enqueuedAt < op.enqueuedAt,
      );
    // A loadout switch or group gear transfer was planned against the
    // inventory its character's earlier operations produced, and later
    // inventory edits (including edits of taken items) were made on top of
    // it. Each waits until the other kind has settled.
    const orderCharacter = inventoryOrderCharacter(op);
    const inventoryOrderHeld =
      orderCharacter !== undefined &&
      unsettled.some(
        (previous) =>
          previous.clientOpId !== op.clientOpId &&
          previous.enqueuedAt < op.enqueuedAt &&
          inventoryOrderCharacter(previous) === orderCharacter &&
          (isInventoryBarrier(previous) || isInventoryBarrier(op)),
      );
    // A group gear entry's edits, takes and removal wait for its unsettled
    // create, and never pass a take. Removal also waits for the edits
    // included in the player's confirmation, even across a retry.
    // A transfer also waits for an earlier move of its character between
    // campaigns: the server checks the character belongs to the entry's.
    const groupGearHeld =
      (op.entityClass === 'campaign_shared_item' &&
        op.command !== 'create' &&
        (unsettledCreates.has(op.entityId) ||
          unsettled.some(
            (previous) =>
              previous.clientOpId !== op.clientOpId &&
              previous.entityClass === 'campaign_shared_item' &&
              previous.entityId === op.entityId &&
              previous.enqueuedAt < op.enqueuedAt &&
              (op.command === 'delete' || isGroupGearTake(previous) || isGroupGearTake(op)),
          ))) ||
      (isGroupGearTransfer(op) &&
        assignmentsFor(groupGearTransferCharacter(op)).some(
          (move) => move.enqueuedAt < op.enqueuedAt,
        ));
    const maneuverOrderHeld = isManeuverPatch(op)
      ? assignmentsByCharacter.has(op.entityId) ||
        unsettled.some(
          (previous) =>
            previous.entityId === op.entityId &&
            isManeuverPatch(previous) &&
            previous.enqueuedAt < op.enqueuedAt,
        ) ||
        !!op.localManeuver?.definition ||
        op.localManeuver?.awaitingBaseline === true ||
        !!op.localManeuver?.failure
      : op.entityClass === 'campaign_library_maneuver' &&
        unsettled.some(
          (previous) =>
            previous.enqueuedAt < op.enqueuedAt && maneuverDefinitionId(previous) === op.entityId,
        );
    const dependencyHeld =
      buildOrderHeld(op, unsettled) ||
      maneuverOrderHeld ||
      earlierRaceCampaignPatch ||
      compositionHeld ||
      inventoryOrderHeld ||
      groupGearHeld ||
      Boolean(op.localMediaUploadId && !op.localMediaReady) ||
      (libraryWrites.length > 0 && libraryDependencyHeld(op, libraryWrites, libraryCampaignId)) ||
      mixedPatchHeld ||
      (op.predecessorClientOpId !== undefined &&
        unsettledClientOpIds.has(op.predecessorClientOpId)) ||
      op.localSourceMigrationUnknown === true ||
      op.localCampaignDependencyUnknown === true ||
      (op.entityClass === 'character' &&
        op.fieldPath === 'campaignId' &&
        (parentsWithEarlierCreates.has(op.entityId) ||
          requiredCampaignsByCharacter.get(op.entityId)?.has(op.prevValue) === true)) ||
      heldBackCreates.has(op.entityId) ||
      (op.parentId !== undefined && heldBackCreates.has(op.parentId)) ||
      (op.command === 'create' &&
        op.localRequiredCampaignId !== undefined &&
        !campaignCreateReady.has(op.clientOpId)) ||
      (op.command === 'create' &&
        op.localRequiredCampaignId === undefined &&
        op.localWaitForCampaignAssignment === true &&
        op.parentId !== undefined &&
        // A destination create that a build already used belongs before
        // moves beyond that build. Waiting for those moves would deadlock:
        // the build waits for the create, and the move waits for the build.
        assignmentsFor(op.parentId).some(
          (move) =>
            !builds.some(
              (build) => buildPlannedOn(build, op) && build.enqueuedAt < move.enqueuedAt,
            ),
        )) ||
      (inventoryContainerId !== undefined && unsettledCreates.has(inventoryContainerId));
    if (!backingOff && !dependencyHeld && ready.length < limit) {
      ready.push(op);
    } else if (op.command === 'create') {
      // Anything created under (or on) this entity must wait its turn.
      heldBackCreates.add(op.entityId);
    }
  }
  return ready;
}

async function afterManeuverDeclarations(definitionId: string, at: string): Promise<string> {
  const latest = (
    await getLocalDb()
      .outbox.filter((op) => unsettledPatch(op) && maneuverDefinitionId(op) === definitionId)
      .sortBy('enqueuedAt')
  ).at(-1);
  return latest && latest.enqueuedAt >= at
    ? new Date(Date.parse(latest.enqueuedAt) + 1).toISOString()
    : at;
}

/** The character whose inventory replay order an operation joins, if any. */
function inventoryOrderCharacter(op: OutboxEntry): string | undefined {
  if (isEquipmentSwitchOp(op)) return op.entityId;
  if (op.entityClass === 'character_inventory') return op.parentId;
  return groupGearTransferCharacter(op);
}

/** Loadout switches and group gear transfers order a character's inventory operations. */
function isInventoryBarrier(op: OutboxEntry): boolean {
  return isEquipmentSwitchOp(op) || isGroupGearTransfer(op);
}

/**
 * Enqueue time for an operation that joins `characterId`'s inventory order
 * (a loadout switch or group gear transfer): strictly after every unsettled
 * operation of that order and every unsettled patch of `entityId`.
 */
export async function inventoryOrderTime(characterId: string, entityId: string): Promise<string> {
  const unsettled = await getLocalDb()
    .outbox.where('status')
    .anyOf(['pending', 'in_flight', 'transient_retry'])
    .toArray();
  return new Date(
    Math.max(
      Date.parse(await nextPatchTime(entityId)),
      ...unsettled
        .filter((op) => isBuildApply(op) || inventoryOrderCharacter(op) === characterId)
        .map((op) => Date.parse(op.enqueuedAt) + 1),
    ),
  ).toISOString();
}

/** Milliseconds until the next explicitly delayed pending/retry row becomes eligible. */
export async function nextOutboxAttemptDelay(nowMs = Date.now()): Promise<number | undefined> {
  const rows = await getLocalDb()
    .outbox.where('status')
    .anyOf(['pending', 'transient_retry'])
    .toArray();
  let earliest: number | undefined;
  for (const row of rows) {
    if (!row.nextEarliestAttemptAt) continue;
    const at = Date.parse(row.nextEarliestAttemptAt);
    if (!Number.isFinite(at) || at <= nowMs) continue;
    earliest = earliest === undefined ? at : Math.min(earliest, at);
  }
  return earliest === undefined ? undefined : Math.max(1, earliest - nowMs);
}

/**
 * Repair ids emitted by the pre-#132 Math.random fallback. That fallback
 * repeated a short random fragment and could produce UUID groups shorter
 * than the wire schema permits. Re-key before selection so an already-stuck
 * operation retries immediately after a client upgrade instead of requiring
 * the player to make another edit.
 */
async function repairBrokenFallbackIdsInTransaction(): Promise<void> {
  const db = getLocalDb();
  const entries = await db.outbox
    .where('status')
    .anyOf(['pending', 'transient_retry', 'in_flight'])
    .toArray();
  const usedClientIds = new Set(entries.map((entry) => entry.clientOpId));
  const repairedBatchIds = new Map<string, string>();
  const repairedClientIds = new Map<string, string>();

  const freshClientId = () => {
    let id = newClientId();
    while (usedClientIds.has(id)) id = newClientId();
    usedClientIds.add(id);
    return id;
  };

  for (const entry of entries) {
    if (wasGeneratedByBrokenUuidFallback(entry.clientOpId)) {
      repairedClientIds.set(entry.clientOpId, freshClientId());
    }
  }

  for (const entry of entries) {
    const nextClientOpId = repairedClientIds.get(entry.clientOpId) ?? entry.clientOpId;
    const repairClientId = nextClientOpId !== entry.clientOpId;
    const repairBatchId = wasGeneratedByBrokenUuidFallback(entry.batchId);
    const nextPredecessorClientOpId = entry.predecessorClientOpId
      ? (repairedClientIds.get(entry.predecessorClientOpId) ?? entry.predecessorClientOpId)
      : undefined;
    const repairPredecessor = nextPredecessorClientOpId !== entry.predecessorClientOpId;
    if (!repairClientId && !repairBatchId && !repairPredecessor) continue;

    let nextBatchId = entry.batchId;
    if (repairBatchId && entry.batchId) {
      nextBatchId = repairedBatchIds.get(entry.batchId);
      if (!nextBatchId) {
        nextBatchId = freshClientId();
        repairedBatchIds.set(entry.batchId, nextBatchId);
      }
    }
    const repaired: OutboxEntry = {
      ...entry,
      clientOpId: nextClientOpId,
      batchId: nextBatchId,
      predecessorClientOpId: nextPredecessorClientOpId,
      deliveryUncertain: undefined,
      status: 'pending',
      attemptCount: 0,
      lastAttemptAt: undefined,
      nextEarliestAttemptAt: undefined,
      serverReason: undefined,
      lastError: undefined,
    };

    if (repairClientId) {
      await db.outbox.delete(entry.clientOpId);
      await db.outbox.add(repaired);
    } else {
      await db.outbox.put(repaired);
    }
  }
}

/**
 * Upgrade outboxes written before delivery uncertainty and predecessor links
 * were persisted. A legacy retry may have reached the server, so treating an
 * absent flag as safe would let a newer same-field patch overtake it.
 */
async function normalizeLegacyDeliveryChainsInTransaction(): Promise<void> {
  const db = getLocalDb();
  const rows = (await db.outbox.toArray()).filter(
    (entry) => entry.command === 'patch' && entry.fieldPath !== undefined,
  );
  const groups = new Map<string, OutboxEntry[]>();
  for (const row of rows) {
    const group = groups.get(row.coalesceKey) ?? [];
    group.push(row);
    groups.set(row.coalesceKey, group);
  }
  for (const group of groups.values()) {
    for (const row of group) {
      if (row.status === 'transient_retry' && row.deliveryUncertain === undefined) {
        row.deliveryUncertain = true;
        await db.outbox.update(row.clientOpId, { deliveryUncertain: true });
      }
    }
    group.sort((a, b) => {
      const blockerRank = (entry: OutboxEntry) =>
        entry.status === 'in_flight' ||
        (entry.status === 'transient_retry' && entry.deliveryUncertain)
          ? 0
          : 1;
      const byRank = blockerRank(a) - blockerRank(b);
      if (byRank !== 0) return byRank;
      const byTime = a.enqueuedAt.localeCompare(b.enqueuedAt);
      return byTime !== 0 ? byTime : a.clientOpId.localeCompare(b.clientOpId);
    });
    let predecessor: string | undefined;
    for (const row of group) {
      if (predecessor && !row.predecessorClientOpId) {
        row.predecessorClientOpId = predecessor;
        await db.outbox.update(row.clientOpId, { predecessorClientOpId: predecessor });
      }
      if (
        row.status === 'in_flight' ||
        (row.status === 'transient_retry' && row.deliveryUncertain)
      ) {
        predecessor = row.clientOpId;
      }
    }
  }
}

/**
 * Select and claim one outbound batch atomically. Enqueue coalescing sees
 * every selected row as `in_flight`; a replacement therefore queues behind
 * it instead of deleting an op whose stale in-memory envelope will be sent.
 * Network I/O remains outside this short transaction.
 */
export async function claimDrainableOps(limit: number, nowMs = Date.now()): Promise<OutboxEntry[]> {
  const db = getLocalDb();
  return db.transaction('rw', [db.outbox, db.characters], async () => {
    await repairBrokenFallbackIdsInTransaction();
    await normalizeLegacyDeliveryChainsInTransaction();
    const selected = await readDrainableOps(limit, nowMs);
    const claimedAt = new Date().toISOString();
    const claimed: OutboxEntry[] = [];
    for (const op of selected) {
      const current = await db.outbox.get(op.clientOpId);
      if (!current || (current.status !== 'pending' && current.status !== 'transient_retry'))
        continue;
      await db.outbox.update(op.clientOpId, {
        status: 'in_flight',
        lastAttemptAt: claimedAt,
        attemptCount: current.attemptCount + 1,
      });
      // Keep the pre-claim attemptCount: outcome/backoff code computes the
      // completed attempt as op.attemptCount + 1.
      // Outcome handling needs the pre-claim status to distinguish the first
      // transition into retry from later attempts in the same failure streak.
      // The durable row is still `in_flight`; only this send-time snapshot
      // retains the status that was atomically claimed.
      claimed.push({ ...current, lastAttemptAt: claimedAt });
    }
    return claimed;
  });
}

/**
 * Recover stale `in_flight` rows as delivery-uncertain retries.
 *
 * MUST be called while holding the cross-tab drain lock: under the
 * lock, no tab can have a /sync/operations POST outstanding, so any
 * row still marked `in_flight` was orphaned by a crash, tab close, or
 * an error between marking and settling.  Without this sweep those
 * rows are invisible to `readDrainableOps` forever -- the edit never
 * syncs and `countPending` pins the indicator at 'syncing'.
 *
 * A newer same-field patch is held behind this retry so client replay order
 * cannot put an older value after the newer one. Creates are replay-safe by
 * stable entity id, and deletes of already-deleted rows are no-ops.
 */
export async function recoverStaleInFlight(): Promise<number> {
  const db = getLocalDb();
  const stale = await db.outbox.where('status').equals('in_flight').primaryKeys();
  for (const clientOpId of stale) {
    await db.outbox.update(clientOpId, {
      status: 'transient_retry',
      deliveryUncertain: true,
      serverReason: 'recovered from interrupted send',
    });
  }
  return stale.length;
}

export async function countPending(): Promise<number> {
  const db = getLocalDb();
  return await db.outbox.where('status').anyOf(['pending', 'transient_retry', 'in_flight']).count();
}

export async function setOutboxStatus(
  clientOpId: string,
  status: OutboxStatus,
  patch: Partial<OutboxEntry> = {},
): Promise<void> {
  await getLocalDb().outbox.update(clientOpId, { status, ...patch });
}

/**
 * Compute the next-attempt timestamp for a `transient` outcome.
 * Exponential backoff with jitter, capped at 60s while the op is
 * "fresh" and relaxing to a 5-minute cap once it has burned through
 * MAX_ATTEMPTS.  Transient failures never give up entirely -- a
 * durable outbox that silently stops retrying would leave the local
 * row diverged from the server forever with no path back; a slow
 * retry cadence self-heals the moment the server recovers.  Pure so
 * the orchestrator tests can stub time.
 */
export function backoffMs(attemptCount: number): number {
  const cap = attemptCount > MAX_ATTEMPTS ? 300_000 : 60_000;
  const base = Math.min(cap, 2 ** attemptCount * 500);
  const jitter = Math.random() * Math.min(1000, base * 0.25);
  return base + jitter;
}

export const MAX_ATTEMPTS = 8;

/**
 * A character's inventory operations replay after its earlier loadout
 * switches and group gear transfers, and edits replay after an earlier build
 * application (see `readDrainableOps`), so never let them share a timestamp.
 */
async function afterInventoryBarriers(characterId: string | undefined, at: string) {
  const barriers = (
    await getLocalDb()
      .outbox.where('status')
      .anyOf(['pending', 'in_flight', 'transient_retry'])
      .toArray()
  ).filter(
    (op) =>
      isBuildApply(op) ||
      (characterId !== undefined &&
        isInventoryBarrier(op) &&
        inventoryOrderCharacter(op) === characterId),
  );
  return new Date(
    Math.max(Date.parse(at), ...barriers.map((op) => Date.parse(op.enqueuedAt) + 1)),
  ).toISOString();
}

/** Preserve gesture order across whole-entry and field patches even within one millisecond. */
async function nextPatchTime(entityId: string): Promise<string> {
  const prior = await getLocalDb().outbox.where('entityId').equals(entityId).toArray();
  return new Date(
    Math.max(
      Date.now(),
      ...prior.filter(unsettledPatch).map((op) => Date.parse(op.enqueuedAt) + 1),
    ),
  ).toISOString();
}
