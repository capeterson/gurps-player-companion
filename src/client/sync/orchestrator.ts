import { raceName } from '../../shared/domain/race.ts';
import {
  activeEffectDefinitionOut,
  activeEffectsField,
} from '../../shared/schemas/activeEffects.ts';
import { localInventoryPromotionUndo } from '../../shared/schemas/inventory.ts';
import { type InventorySwitchState, equipmentSwitch } from '../../shared/schemas/loadout.ts';
import type { ManeuverIntent } from '../../shared/schemas/maneuver.ts';
import { characterRace } from '../../shared/schemas/race.ts';
import { HUMAN_RACE } from '../../shared/schemas/race.ts';
import { drainOneImage, mediaLookupFailures, warmMediaManifests } from './mediaUploads.ts';
import { patchKeys, patchesOverlap, unsettledPatch } from './patchKeys.ts';
/**
 * Sync orchestrator -- the long-lived singleton that:
 *   - drains the Dexie outbox into POST /sync/operations,
 *   - pulls upsert/tombstone changes via POST /sync/cursor,
 *   - bootstraps Dexie on first login (full snapshot before UI shows),
 *   - emits sync state to the indicator (`SyncStateStore`) and async
 *     rollback events to inputs (`flashBus`),
 *   - handles online/offline detection, exponential backoff, and
 *     multi-tab safety via `navigator.locks`.
 *
 * Mutation handlers in the UI never touch the network -- they only
 * call `enqueueFieldPatch` / `enqueueCreate` / `enqueueDelete` from
 * outbox.ts.  This module is the only thing that talks to /sync/*.
 *
 * Local-first invariant: server cursor data NEVER overwrites a row
 * that has a `pending`, `in_flight`, or `transient_retry` outbox op
 * for the same (entityId, fieldPath).  See `applyServerRow`.
 */

import { liveQuery } from 'dexie';
import { libraryMechanics } from '../../shared/schemas/libraryMechanics.ts';
import {
  type EntityClass,
  LIBRARY_ENTITY_CLASSES,
  type OperationEnvelope,
  type OperationOutcome,
  type SyncCursorChange,
  type SyncCursorResponse,
  type SyncOperationsResponse,
  isLibraryEntityClass,
} from '../../shared/schemas/sync.ts';
import { requestClientUpdate } from '../../sw/registerSW.ts';
import {
  ALL_STORE_NAMES,
  LIBRARY_STORE_NAMES,
  type LocalCampaignSharedItem,
  type LocalCharacter,
  type LocalCharacterCombat,
  type LocalCharacterInventory,
  type OutboxEntry,
  type RejectionRecord,
  SYNCED_ENTITY_CLASSES,
  type TombstoneRow,
  coalesceKey,
  getLocalDb,
  storeForEntityClass,
} from '../db/dexie.ts';
import {
  readSyncEntity,
  stampSyncEntityRevision,
  syncEntityTable,
  updateSyncEntity,
  writableSyncEntityTable,
} from '../db/syncEntityStore.ts';
import {
  type DraftAccessSweep,
  type LostLibraryEntry,
  applyLibraryDraftAccess,
  sweepDraftAccess,
} from '../drafts/draftStore.ts';
import { ApiError, api } from '../lib/api.ts';
import { connectionStore } from '../lib/connectionState.ts';
import { isNetworkError } from '../lib/networkErrors.ts';
import { tokenStore } from '../lib/tokenStore.ts';
import { clearActiveUser } from './activeUser.ts';
import {
  buildFlashKeys,
  protectPendingBuild,
  rebasePendingBuild,
  revertBuildApply,
  settleBuildApply,
} from './buildApply.ts';
import { buildPlannedOn, isBuildApply } from './buildApplyOps.ts';
import { flashBus, makeFlashKey } from './flashBus.ts';
import {
  isCampaignContentClass,
  isGroupGearGive,
  isGroupGearTake,
  isGroupGearTransfer,
} from './groupGearOps.ts';
import {
  campaignTransferStores,
  localCampaignReferenceUndo,
  mergeCampaignTransferUndo,
  rebaseLocalManeuverAssignment,
  restoreLocalCampaignReferences,
} from './localCampaignTransfer.ts';
import {
  MANEUVER_ACCESS_LOST,
  MANEUVER_DEFINITION_CHANGED,
  MANEUVER_FIELD,
  MANEUVER_PREDECESSOR_CHANGED,
  MANEUVER_SCOPE_CHANGED,
  type ManeuverProjection,
  acknowledgeManeuverDefinition,
  activeManeuverPatches,
  clearManeuversForCharacter,
  emptyManeuver,
  isManeuverPatch,
  maneuverDefinitionId,
  maneuverProjection,
  maneuverScope,
  redactManeuverDefinitions,
  sameManeuverScope,
  sameManeuverValue,
  selectionScope,
  withheldManeuver,
} from './localManeuvers.ts';
import { characterIdsToMinimize } from './minimalViewSweep.ts';
import {
  backoffMs,
  claimDrainableOps,
  compositionPatch,
  countPending,
  enqueueEntityPatch,
  enqueueFieldPatch,
  isEquipmentSwitchOp,
  nextOutboxAttemptDelay,
  readDrainableOps,
  recoverStaleInFlight,
  setOutboxStatus,
  switchPlannedOn,
} from './outbox.ts';
import { syncStateStore } from './state.ts';
import {
  type NewSyncLogEntry,
  appendSyncLog,
  appendSyncLogEntries,
  forgetRegainedAccess,
  invalidatePendingSyncLogWrites,
  pruneRejectionToasts,
  redactSyncLogForCampaigns,
  redactSyncLogForCharacters,
  rememberRevokedCampaigns,
  rememberRevokedCharacters,
  rememberSuccessfulSync,
  snapshotValue,
} from './syncLog.ts';

import { focusedSyncLogValues, syncEntityName } from './syncLogPresentation.ts';

const ALL_ENTITY_CLASSES: readonly EntityClass[] = SYNCED_ENTITY_CLASSES;

interface ServerRowOptions {
  readonly ignoreOutboxConflict?: boolean;
  /** The local row and tombstone the caller already read for this entity. */
  readonly known?: {
    readonly entityId: string;
    readonly row: Record<string, unknown> | undefined;
    readonly tombstone: TombstoneRow | undefined;
  };
}

/** A whole-entry patch (AGENTS.md S13): no fieldPath, the full body in attemptedValue. */
function isEntityPatch(op: OutboxEntry): boolean {
  return op.command === 'patch' && op.fieldPath === undefined;
}

/** The keys a whole-entry patch owns until it settles. */
function entityPatchKeys(op: OutboxEntry): string[] {
  const body = op.attemptedValue;
  return isEntityPatch(op) && body && typeof body === 'object' && !Array.isArray(body)
    ? Object.keys(body)
    : [];
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

const DRAIN_BATCH_SIZE = 50;
const PERIODIC_PULL_MS = 30_000;
// The idle drain loop wakes every five seconds. Its opportunistic cursor pull
// is skipped when any pull completed this recently, except for this long after
// a reconnect or WebSocket nudge (when it keeps its five-second cadence).
// Post-drain, periodic, manual and bootstrap pulls are unaffected.
const IDLE_LOOP_PULL_MIN_INTERVAL_MS = 15_000;
const BOOTSTRAP_RETRY_MS = 5_000;
// An explicit retry may skip the outbox's maximum five-minute backoff.
const MANUAL_RETRY_WINDOW_MS = 5 * 60_000 + 1_000;

/** Cursor bookkeeping is useful in `details`, but it is not a user-data patch. */
const PULL_LOG_METADATA_FIELDS = new Set([
  'id',
  'characterId',
  'createdAt',
  'updatedAt',
  'revision',
  'maneuverAssignment',
]);

/**
 * Cross-tab lock names.  Lock order is always DRAIN → CURSOR (the
 * drain loop pulls the cursor while holding the drain lock); no path
 * may acquire them in the opposite order or Web Locks will deadlock.
 */
const DRAIN_LOCK = 'sync-drain';
const CURSOR_LOCK = 'sync-cursor';

/**
 * Compare a server field value with the locally-stored prevValue.
 *
 * Drizzle returns DECIMAL/NUMERIC columns as strings (e.g. "2.5") while
 * Dexie stores them as numbers.  We coerce *only* when there is a
 * string↔number type mismatch so plain text fields (height, name, notes,
 * etc.) are still compared verbatim — changing "6" to "06" must not look
 * equal and trigger a silent overwrite instead of a conflict rollback.
 *
 * For jsonb columns (armor, weaponData, powerstoneData, magicItemData,
 * trait modifiers, etc.) the server returns a freshly-parsed object,
 * not the same reference the client stored.  We fall through to a
 * structural deep-equal so the stale-base reconciliation correctly
 * recognises "this field is unchanged from what I last knew" —
 * otherwise rapid jsonb edits race and rollback even when the server
 * value matches the queued prevValue.
 */
export function fieldValuesEqual(serverVal: unknown, storedVal: unknown): boolean {
  if (serverVal === storedVal) return true;
  // Coerce only on string↔number mismatch (Drizzle decimal string vs. Dexie number).
  if (typeof serverVal === 'string' && typeof storedVal === 'number') {
    const n = Number(serverVal);
    return Number.isFinite(n) && n === storedVal;
  }
  if (typeof serverVal === 'number' && typeof storedVal === 'string') {
    const n = Number(storedVal);
    return Number.isFinite(n) && n === serverVal;
  }
  if (Array.isArray(serverVal) && Array.isArray(storedVal)) {
    if (serverVal.length !== storedVal.length) return false;
    for (let i = 0; i < serverVal.length; i++) {
      if (!fieldValuesEqual(serverVal[i], storedVal[i])) return false;
    }
    return true;
  }
  if (
    serverVal !== null &&
    storedVal !== null &&
    typeof serverVal === 'object' &&
    typeof storedVal === 'object' &&
    !Array.isArray(serverVal) &&
    !Array.isArray(storedVal)
  ) {
    const a = serverVal as Record<string, unknown>;
    const b = storedVal as Record<string, unknown>;
    const keys = new Set([...Object.keys(a), ...Object.keys(b)]);
    for (const k of keys) {
      if (!fieldValuesEqual(a[k], b[k])) return false;
    }
    return true;
  }
  return false;
}

/**
 * Describe what a cursor row actually changed in Dexie.
 *
 * Cursor upserts are whole current rows and call every upsert a `patch`, so
 * the protocol cannot tell the journal which field changed. Comparing the
 * local row on either side of the merge is more accurate anyway: it excludes
 * server fields deliberately skipped because a pending outbox edit owns them.
 */
function pullLogEntry(
  change: SyncCursorChange,
  previousRow: Record<string, unknown> | undefined,
  currentRow: Record<string, unknown> | undefined,
): NewSyncLogEntry {
  const characterRow = currentRow ?? previousRow;
  const before = maneuverDiagnosticRow(change.entityClass, previousRow);
  const after = maneuverDiagnosticRow(change.entityClass, currentRow);
  // Character children are parented by their character, library rows and
  // group gear by their campaign (so a campaign's journal rows can be
  // redacted together).
  const parentId =
    typeof characterRow?.characterId === 'string'
      ? characterRow.characterId
      : isCampaignContentClass(change.entityClass) && typeof characterRow?.campaignId === 'string'
        ? characterRow.campaignId
        : undefined;
  const changedFields =
    before && after
      ? [...new Set([...Object.keys(before), ...Object.keys(after)])].filter(
          (field) =>
            !PULL_LOG_METADATA_FIELDS.has(field) && !fieldValuesEqual(before[field], after[field]),
        )
      : Object.keys(after ?? before ?? {}).filter((field) => !PULL_LOG_METADATA_FIELDS.has(field));

  const entry: NewSyncLogEntry = {
    direction: 'pull',
    result: 'synced',
    entityClass: change.entityClass,
    entityId: change.entityId,
    parentId,
    command: change.command,
    entityName:
      change.entityClass === 'campaign_library_maneuver' ? undefined : syncEntityName(characterRow),
    details: { revision: change.revision, appliedFields: changedFields },
  };

  if (!before && after) {
    entry.newValue = after;
  } else if (before && !after) {
    entry.previousValue = before;
  } else if (before && after && changedFields.length === 1) {
    const field = changedFields[0];
    if (field !== undefined) {
      entry.fieldPath = field;
      entry.previousValue = before[field];
      entry.newValue = after[field];
    }
  } else if (before && after && changedFields.length > 1) {
    entry.previousValue = Object.fromEntries(changedFields.map((field) => [field, before[field]]));
    entry.newValue = Object.fromEntries(changedFields.map((field) => [field, after[field]]));
  }

  const focused = focusedSyncLogValues(entry);
  // Focus the full values before applying the diagnostic snapshot cap.
  entry.previousValue = snapshotValue(focused.previousValue);
  entry.newValue = snapshotValue(focused.newValue);
  return entry;
}

class SyncOrchestrator {
  private started = false;
  private running = false;
  /** Latches signals that arrive while a drain cycle is still running. */
  private wakeRequested = false;
  private wakeUpResolve: (() => void) | null = null;
  private periodicTimer: ReturnType<typeof setInterval> | null = null;
  private outboxLiveSub: { unsubscribe(): void } | null = null;
  private cycleListeners = new Set<() => void>();
  private recoveryInProgress = false;
  private bootstrapRetryTimer: ReturnType<typeof setTimeout> | null = null;
  /**
   * The viewer's user id. Used by `enforceMinimalViewLocally` to figure
   * out which campaign-shared characters the viewer may see in detail,
   * and by `reportSessionLost` to tell "never signed in" apart from
   * "session vanished underneath us".
   *
   * Seeded by `setCurrentUser` on every authenticated mount, NOT only
   * at bootstrap: `SyncBootstrapGate` calls `bootstrap()` only when the
   * `bootstrap:<userId>` flag is absent, so on an ordinary reload — the
   * common path — this would otherwise stay null for the whole session,
   * silently disabling both of those.
   */
  private currentUserId: string | null = null;
  /** Latches `reportSessionLost` so a lost session logs once, not every cycle. */
  private sessionLostReported = false;
  /** Latches rejection prune+replay to once per signed-in session. */
  private rejectionHousekeepingDone = false;
  /**
   * False while a cycle failure is outstanding. Cleared only by a
   * cycle that actually succeeds -- see `refreshIndicator`.
   */
  private syncHealthy = true;
  /**
   * Set when the server answered 426: this build's sync protocol is too old.
   * Sync pauses (queued operations stay untouched) until the app reloads onto
   * the current build after the user chooses Reload in the persistent toast.
   */
  private clientOutdated = false;
  /** Invalidates every response that originated before logout/account switch. */
  private sessionGeneration = 0;
  private lastPullCompletedAt = 0;
  // A reconnect or WS nudge keeps the loop's five-second pulls going until
  // this time: the first pull after reconnecting can precede the server data.
  private fastPullUntil = 0;
  private sessionAbort = new AbortController();
  private purging = false;
  private unsubscribeConnection: (() => void) | null = null;

  private invalidateSessionWork(): void {
    this.sessionGeneration += 1;
    this.lastPullCompletedAt = 0;
    this.fastPullUntil = 0;
    this.sessionAbort.abort();
    this.sessionAbort = new AbortController();
  }

  private sessionIsCurrent(generation: number): boolean {
    return !this.purging && generation === this.sessionGeneration;
  }

  /** Idempotent.  Wires online/offline + outbox liveQuery + drain loop. */
  start(): void {
    if (this.started) return;
    this.started = true;

    this.unsubscribeConnection = connectionStore.subscribe(() => {
      if (connectionStore.canAttemptNetwork()) this.onOnline();
      else this.onOffline();
    });

    // Wake the drain loop whenever a new outbox row is added.  Using
    // `liveQuery` over `countPending` is cheaper than scanning the
    // outbox table on every Dexie change.
    this.outboxLiveSub = liveQuery(() => countPending()).subscribe({
      next: (n) => {
        if (n > 0) this.wake();
        this.refreshIndicator(n);
      },
      error: () => {
        /* swallow -- the loop will recover on the next signal */
      },
    });

    this.periodicTimer = setInterval(() => {
      void this.triggerCursorPull().catch(() => {
        /* logged inside pull */
      });
    }, PERIODIC_PULL_MS);

    void this.runLoop();
  }

  stop(): void {
    if (!this.started) return;
    this.started = false;
    this.running = false;
    this.unsubscribeConnection?.();
    this.unsubscribeConnection = null;
    if (this.periodicTimer) clearInterval(this.periodicTimer);
    this.periodicTimer = null;
    if (this.bootstrapRetryTimer) clearTimeout(this.bootstrapRetryTimer);
    this.bootstrapRetryTimer = null;
    this.outboxLiveSub?.unsubscribe();
    this.outboxLiveSub = null;
    this.wake();
  }

  /** Force the drain loop to re-evaluate immediately. */
  triggerDrain(): void {
    // A WS nudge means the server has news: the next idle pass must pull.
    this.fastPullUntil = Date.now() + IDLE_LOOP_PULL_MIN_INTERVAL_MS;
    this.wake();
  }

  /** Run an explicit HTTP outbox/cursor cycle and wait for its result. */
  async syncNow(): Promise<void> {
    if (!tokenStore.read()) throw new Error('Sign in to sync');
    if (!connectionStore.canAttemptNetwork()) throw new Error('Reconnect to sync');
    if (this.recoveryInProgress) throw new Error('A full re-sync is already in progress');
    if (this.isClientOutdated()) throw new Error('App update required before syncing');
    const generation = this.sessionGeneration;
    do {
      await this.maybeDrainOnce(true);
    } while (
      this.sessionIsCurrent(generation) &&
      tokenStore.read() &&
      !this.recoveryInProgress &&
      !this.isClientOutdated() &&
      connectionStore.canAttemptNetwork() &&
      (await readDrainableOps(1, Date.now() + MANUAL_RETRY_WINDOW_MS)).length > 0
    );
    if (!this.sessionIsCurrent(generation) || !tokenStore.read())
      throw new Error('Session changed while syncing');
    await this.triggerCursorPull(false, true);
    if (!this.sessionIsCurrent(generation) || this.isClientOutdated())
      throw new Error('Sync was interrupted');
  }

  /**
   * Record who is signed in.  Called on every authenticated mount, not
   * just at bootstrap -- see `currentUserId`.  Switching users re-arms
   * the session-loss latch so the new session can report its own loss.
   */
  setCurrentUser(userId: string): void {
    if (this.currentUserId === userId) {
      // Same user, but the notifier may only now be wired up.
      void this.maybeRunRejectionHousekeeping();
      return;
    }
    this.invalidateSessionWork();
    this.currentUserId = userId;
    this.sessionLostReported = false;
    this.rejectionHousekeepingDone = false;
    void this.maybeRunRejectionHousekeeping();
  }

  /**
   * Prune + replay open rejection toasts, once per signed-in session.
   *
   * This used to happen only inside `bootstrap()`, which the gate skips
   * whenever `bootstrap:<userId>` already exists — i.e. on every
   * ordinary reload. The consequences were that an undismissed rollback
   * toast did NOT survive a reload (the whole point of persisting it),
   * and that `pruneRejectionToasts` never ran for a long-lived account,
   * so the pile-up it exists to prevent came back.
   *
   * Waits for the notifier: `SyncProvider` registers it in a mount
   * effect that can land after the gate sets the user, and replaying
   * into a null notifier would silently drop every toast.
   */
  /** Called when a rejection notifier registers; see `setRejectionNotifier`. */
  async flushPendingRejectionReplay(): Promise<void> {
    await this.maybeRunRejectionHousekeeping();
  }

  private async maybeRunRejectionHousekeeping(): Promise<void> {
    if (this.rejectionHousekeepingDone) return;
    if (this.currentUserId === null) return;
    if (!hasRejectionNotifier()) return;
    this.rejectionHousekeepingDone = true;
    await this.replayRejectionToasts();
  }

  /**
   * Pull /sync/cursor for every known entity class and apply the
   * results into Dexie.  Safe to call repeatedly; each class's cursor
   * is the high-water mark seen so far.
   *
   * Serialized under CURSOR_LOCK so a periodic pull can never
   * interleave with bootstrap's cursor-clear (the race would persist
   * a stale pre-clear cursor and leave a permanent gap in local data).
   */
  async triggerCursorPull(force = false, requireRun = false): Promise<void> {
    const generation = this.sessionGeneration;
    const ran = await runWithLock(CURSOR_LOCK, async () => {
      if (!this.sessionIsCurrent(generation)) return false;
      return this.pullInner(force, generation);
    });
    if (requireRun && !ran) throw new Error('Sync was interrupted');
  }

  /**
   * The cursor-pull body.  Callers must hold CURSOR_LOCK.  Returns
   * true when the pull actually ran to completion, false when it was
   * skipped (recovery in progress, logged out, offline) -- bootstrap
   * uses the distinction to decide whether the per-user bootstrapped
   * flag may be written.
   */
  private async pullInner(force: boolean, generation = this.sessionGeneration): Promise<boolean> {
    if (!this.sessionIsCurrent(generation)) return false;
    if (this.recoveryInProgress && !force) return false;
    if (this.isClientOutdated()) return false;
    const session = tokenStore.read();
    if (!session) {
      // A session that vanished *after* bootstrap wasn't a sign-out --
      // something invalidated it underneath the user (see the refresh
      // handling in lib/api.ts).  Say so: every later cycle bails right
      // here without touching the indicator, so staying quiet freezes
      // the badge on its last value with nothing to explain it.
      if (this.currentUserId !== null) {
        this.reportSessionLost();
      }
      return false;
    }
    if (!connectionStore.canAttemptNetwork()) return false;
    // Don't flip the indicator to 'syncing' just to *check* for changes —
    // the periodic loop polls every 5s and would otherwise leave the
    // badge perpetually flickering between 'syncing' and 'synced' even
    // when nothing is actually moving. Defer the flip until we see a
    // response that actually carries rows to apply.
    let appliedAnything = false;
    let lastAccessible: SyncCursorResponse['accessible'];
    try {
      const db = getLocalDb();
      const awaiting = await db.outbox
        .filter((op) => op.localManeuver?.awaitingBaseline === true)
        .sortBy('enqueuedAt');
      const absentCombatRows = new Map<string, string>();
      for (const op of awaiting) {
        if (!absentCombatRows.has(op.entityId)) absentCombatRows.set(op.entityId, op.clientOpId);
      }
      // A retry starts the complete combat read again if an interrupted
      // backfill never proved a row absent for a held declaration.
      let followingCombatBackfill = absentCombatRows.size > 0;
      if (followingCombatBackfill) await db.syncCursors.delete('character_combat');
      let hasMore = true;
      while (hasMore) {
        const cursors = await this.readCursors();
        const res = await api<SyncCursorResponse>('/sync/cursor', {
          method: 'POST',
          body: { cursors, pageSize: 200 },
          signal: this.sessionAbort.signal,
        });
        if (!this.sessionIsCurrent(generation)) return false;
        // Revisions describe row changes, not permission changes. If the
        // authoritative access projection gains an old campaign/character,
        // its rows may sit below every local cursor. Persist the observed set
        // first, then restart from zero exactly once to backfill parents and
        // children without relying on an unrelated future edit.
        if (await this.resetCursorsForAccessExpansion(res.accessible)) {
          return await this.pullInner(force, generation);
        }
        if (!appliedAnything && res.changes && res.changes.length > 0) {
          syncStateStore.set('syncing');
          appliedAnything = true;
        }
        // A member promoted to GM has already advanced past the revisions of
        // Restricted library rows that were hidden from them. Rewind the
        // library cursors once after applying the ownership change so those
        // older rows are fetched with the new permission.
        const promotedToOwner = await this.hasNewlyOwnedCampaign(res.changes);
        await this.applyCursorResponse(res);
        if (followingCombatBackfill) {
          for (const change of res.changes ?? []) {
            if (change.entityClass === 'character_combat') absentCombatRows.delete(change.entityId);
          }
          followingCombatBackfill = res.hasMore?.character_combat === true;
        }
        if (promotedToOwner) {
          await getLocalDb().syncCursors.bulkDelete([...LIBRARY_ENTITY_CLASSES]);
          return await this.pullInner(force, generation);
        }
        lastAccessible = res.accessible;
        hasMore = Object.values(res.hasMore ?? {}).some((v) => v);
      }
      // After every successful pull, drop any private child rows that
      // were synced earlier but the viewer is no longer allowed to see
      // (campaign was just flipped to shareCharacterSheets=false). The
      // server stops emitting them as upserts; this sweep cleans up
      // what's already in Dexie.
      const needsRehydrate = await this.enforceMinimalViewLocally();
      if (needsRehydrate) {
        const db = getLocalDb();
        await db.syncCursors.bulkDelete([
          'character',
          'character_trait',
          'character_skill',
          'character_spell',
          'character_language',
          'character_technique',
          'character_inventory',
          'character_combat',
          'character_loadout',
        ]);
        return await this.pullInner(force, generation);
      }
      // Prune characters/campaigns the viewer has lost access to
      // entirely (removed from a campaign, campaign deleted, character
      // moved out of a shared campaign). Tombstones can't reach ex-
      // members -- they're scoped to campaigns the viewer *currently*
      // belongs to -- so the authoritative `accessible` set on the last
      // page is the only signal. Absent on old servers -> no-op.
      await this.pruneInaccessibleLocally(lastAccessible);
      if (!this.sessionIsCurrent(generation)) return false;
      // A preview rebuild replaces the party, not the guest account. Its still-valid
      // token can outlive the old campaign. Follow the single authoritative membership
      // only after the replacement has synced, never over a newer login or renewal.
      if (session.guest && lastAccessible?.campaignIds.length === 1) {
        const campaignId = lastAccessible.campaignIds[0];
        if (campaignId && session.guest.campaignId !== campaignId) {
          tokenStore.replaceIfCurrent(session, { ...session, guest: { campaignId } });
        }
      }
      await this.releaseAbsentManeuverBaselines(absentCombatRows, lastAccessible);
      await rememberSuccessfulSync(() => this.sessionIsCurrent(generation));
      if (!this.sessionIsCurrent(generation)) return false;
      this.fireCycleDone();
      // A pull that completed is the one thing that clears an
      // outstanding failure.
      this.syncHealthy = true;
      this.lastPullCompletedAt = Date.now();
      const pending = await countPending();
      this.refreshIndicator(pending);
      return true;
    } catch (err) {
      if (!this.sessionIsCurrent(generation)) return false;
      if (isClientOutdatedError(err)) {
        await this.handleClientOutdated(err);
        return false;
      }
      // Actionable pull failures need a reason without an outbox row or
      // rejection toast. Expected connection failures only mark offline.
      if (!isNetworkError(err)) this.markCycleFailed();
      await reportCycleFailure(err, 'Downloading server changes failed', 'pull');
      throw err;
    }
  }

  /**
   * The session disappeared mid-run.  Surfaces it once (not on every
   * 5s cycle) as a red badge with an actionable reason plus a journal
   * entry, instead of silently going quiet.
   */
  private reportSessionLost(): void {
    if (this.sessionLostReported) return;
    this.sessionLostReported = true;
    const reason = 'Signed out — sign in again to resume syncing';
    this.markCycleFailed();
    void appendSyncLog({ direction: 'local', result: 'failed', reason });
    syncStateStore.setError(reason);
  }

  /**
   * Initial-snapshot pull on a fresh login.  Same as `triggerCursorPull`
   * except it always starts from cursor 0 and writes a per-user
   * "bootstrapped" flag so the SyncBootstrapGate can render the UI
   * straight away on subsequent loads.
   *
   * The cursor-clear + pull + flag-write run as one CURSOR_LOCK
   * critical section: without it, a periodic pull that started before
   * the clear could persist its (previous-account or pre-clear) cursor
   * AFTER the clear, making the from-zero pull silently skip
   * everything below that revision — a permanent local data hole.
   *
   * If the pull is skipped (offline, recovery) or fails, the flag is
   * NOT written and a retry is scheduled, so a first login on a flaky
   * connection self-heals instead of leaving the gate spinning until
   * a manual reload.
   */
  async bootstrap(userId: string, forceCursorPull = false): Promise<boolean> {
    // Captured for `enforceMinimalViewLocally` — the periodic
    // cursor-pull doesn't otherwise know who's logged in.
    this.currentUserId = userId;
    const generation = this.sessionGeneration;
    const db = getLocalDb();
    const flagKey = `bootstrap:${userId}`;
    let completed = false;
    try {
      completed = await runWithLock(CURSOR_LOCK, async () => {
        if (!this.sessionIsCurrent(generation)) return false;
        const flag = await db.syncMeta.get(flagKey);
        if (!flag) {
          // Wipe any per-class cursors carried over from a previous
          // account so we definitely start at 0 and pull every owned row.
          await db.syncCursors.clear();
        }
        const ran = await this.pullInner(forceCursorPull, generation);
        if (ran) {
          await db.syncMeta.put({
            key: flagKey,
            value: { bootstrappedAt: new Date().toISOString() },
          });
        }
        return ran;
      });
    } finally {
      if (!completed) this.scheduleBootstrapRetry(userId);
    }
    if (!completed) return false;
    // Re-emit any persistent rejection toasts that survived the
    // reload so the user doesn't lose an open error.
    this.rejectionHousekeepingDone = true;
    await this.replayRejectionToasts();
    return true;
  }

  /**
   * Retry a skipped/failed bootstrap in the background.  The
   * SyncBootstrapGate fires `bootstrap()` exactly once per login; if
   * that attempt can't complete there is otherwise nothing to try
   * again, and the gate spins forever.
   */
  private scheduleBootstrapRetry(userId: string): void {
    if (this.bootstrapRetryTimer) return;
    this.bootstrapRetryTimer = setTimeout(() => {
      this.bootstrapRetryTimer = null;
      if (this.currentUserId !== userId) return;
      if (!tokenStore.read()) return;
      void this.bootstrap(userId).catch(() => {
        /* bootstrap re-schedules itself on failure */
      });
    }, BOOTSTRAP_RETRY_MS);
  }

  /**
   * Destructive recovery path for unrecoverable local sync errors.
   *
   * This intentionally discards pending outbox edits, clears the same
   * per-user Dexie tables as logout, resets the visible sync state, and
   * then runs a forced bootstrap from revision 0 for the supplied user.
   * Callers must require explicit user confirmation before invoking it.
   */
  async clearLocalAndFullResync(userId: string): Promise<void> {
    if (!tokenStore.read()) {
      throw new Error('Cannot resync without an authenticated session');
    }
    if (!connectionStore.canAttemptNetwork()) {
      throw new Error('Cannot resync while offline');
    }

    const wasStarted = this.started;
    this.recoveryInProgress = true;
    this.invalidateSessionWork();
    await this.mediaWork;
    await this.mediaWarm;
    this.running = false;
    this.wake();

    try {
      await runWithLock(DRAIN_LOCK, async () => {
        await this.clearAllLocalStores();
        syncStateStore.reset('syncing');
        this.currentUserId = userId;
        const completed = await this.bootstrap(userId, true);
        if (!completed) throw new Error('Fresh server data could not be downloaded');
      });
    } finally {
      this.recoveryInProgress = false;
      if (wasStarted) {
        this.running = false;
        void this.runLoop();
        this.wake();
      }
    }
  }

  /** Explicitly discard one repeatedly failing optimistic operation. */
  async revertFailedOperation(
    clientOpId: string,
  ): Promise<OutboxEntry & { preservedNewerEdit?: boolean }> {
    let reverted: (OutboxEntry & { preservedNewerEdit?: boolean }) | undefined;
    await runWithLock(DRAIN_LOCK, async () => {
      const db = getLocalDb();
      const op = await db.outbox.get(clientOpId);
      if (!op) throw new Error('This change is no longer pending');
      if (
        (op.status !== 'transient_retry' && op.status !== 'pending') ||
        (op.attemptCount < 4 && !op.localSourceMigrationUnknown)
      ) {
        throw new Error('This change is not eligible to be reverted');
      }
      let preservedNewerEdit = false;
      // What the local field actually ends up holding, for the journal.
      // Usually `prevValue`, but a superseding edit deliberately keeps
      // the user's newer value instead.
      let restoredValue: unknown = op.prevValue;
      if (op.command === 'patch') {
        const preserved = await this.revertLocal(op, {
          clientOpId: op.clientOpId,
          status: 'rejected',
        });
        preservedNewerEdit = preserved !== undefined;
        restoredValue = preserved ? preserved.preservedValue : op.prevValue;
      } else if (op.command === 'create') {
        await this.discardSpeculativeCreate(op);
      } else if (op.command === 'delete') {
        await db.transaction('rw', ALL_STORE_NAMES, async () => {
          await this.restoreInventoryPromotions(op);
          await this.reinsertLocal(op.entityClass, op.prevValue);
          await db.outbox.delete(op.clientOpId);
        });
      }
      if (!isBuildApply(op)) await db.outbox.delete(op.clientOpId);
      await appendSyncLog({
        direction: 'local',
        result: 'reverted',
        entityClass: op.entityClass,
        entityId: op.entityId,
        parentId: op.parentId,
        command: op.command,
        fieldPath: op.fieldPath,
        humanName: op.humanName,
        batchId: op.batchId,
        reason: op.localSourceMigrationUnknown
          ? `Retained sourcebook edit discarded by user${preservedNewerEdit ? '; newer local edit kept' : ''}`
          : preservedNewerEdit
            ? `Failed attempt discarded by user after ${op.attemptCount} attempts; a newer local edit was kept${
                op.serverReason ? ` — ${op.serverReason}` : ''
              }`
            : op.serverReason
              ? `Discarded by user after ${op.attemptCount} failed attempts — ${op.serverReason}`
              : `Discarded by user after ${op.attemptCount} failed attempts`,
        // Direction of travel is inverted here: the local row moved away
        // from `attemptedValue`.  It lands on `prevValue` normally, but
        // on the superseding-edit path it keeps the user's newer value
        // instead -- claiming it went back to the old server value would
        // contradict what the field visibly shows.
        previousValue: privateManeuverValues(op)
          ? undefined
          : preservedNewerEdit
            ? snapshotValue(restoredValue)
            : op.command === 'delete'
              ? undefined
              : snapshotValue(op.attemptedValue),
        newValue: privateManeuverValues(op) ? undefined : snapshotValue(restoredValue),
      });
      if (isGroupGearTransfer(op) || isBuildApply(op)) {
        for (const key of rollbackFlashKeys(op))
          flashBus.emit({ key, reason: 'Local change reverted by user' });
      } else if (op.fieldPath) {
        flashBus.emit({
          key: op.flashKey ?? makeFlashKey(op.entityClass, op.entityId, op.fieldPath),
          reason: 'Local change reverted by user',
          ...(isManeuverPatch(op) ? { operationId: op.clientOpId } : {}),
        });
      } else if (
        (isCampaignContentClass(op.entityClass) ||
          op.entityClass === 'character_trait' ||
          op.entityClass === 'character_inventory') &&
        op.command !== 'create'
      ) {
        flashBus.emit({
          key: makeFlashKey(op.entityClass, op.entityId, 'entry'),
          reason: 'Local change reverted by user',
        });
      }
      reverted = preservedNewerEdit ? { ...op, preservedNewerEdit } : op;
    });
    if (!reverted) throw new Error('Could not revert this change');
    this.wake();
    this.refreshIndicator(await countPending());
    return reverted;
  }

  /** Fence old work, then wipe Dexie under the global drain -> cursor lock order. */
  async purge(): Promise<void> {
    this.purging = true;
    this.invalidateSessionWork();
    await this.mediaWork;
    await this.mediaWarm;
    mediaLookupFailures.reset();
    this.currentUserId = null;
    this.rejectionHousekeepingDone = false;
    // The wiped Dexie no longer belongs to anyone.
    clearActiveUser();
    connectionStore.reset();
    if (this.bootstrapRetryTimer) clearTimeout(this.bootstrapRetryTimer);
    this.bootstrapRetryTimer = null;
    try {
      await runWithLock(DRAIN_LOCK, async () => {
        await runWithLock(CURSOR_LOCK, async () => {
          await this.clearAllLocalStores();
          syncStateStore.reset('synced');
        });
      });
    } finally {
      this.purging = false;
      this.wake();
    }
  }

  onCycleDone(cb: () => void): () => void {
    this.cycleListeners.add(cb);
    return () => {
      this.cycleListeners.delete(cb);
    };
  }

  // ---------- internals ----------

  private async clearAllLocalStores(): Promise<void> {
    invalidatePendingSyncLogWrites();
    const db = getLocalDb();
    const stores = ALL_STORE_NAMES.map((name) => db[name]);
    await db.transaction('rw', stores, async () => {
      for (const name of ALL_STORE_NAMES) {
        await db[name].clear();
      }
    });
  }

  private onOnline = (): void => {
    // Reconnecting must catch up now, not at the next throttle boundary.
    this.fastPullUntil = Date.now() + IDLE_LOOP_PULL_MIN_INTERVAL_MS;
    this.wake();
  };

  private onOffline = (): void => {
    // Indicator stays 'syncing' if outbox has work; otherwise idle.
    void countPending().then((n) => this.refreshIndicator(n));
  };

  private wake(): void {
    // A signal can arrive while maybeDrainOnce is awaiting the network,
    // before waitForSignal has installed its resolver. Remember it so a
    // same-field follow-up queued during that request drains immediately
    // after the current cycle instead of sleeping for the 5s safety poll.
    this.wakeRequested = true;
    if (this.wakeUpResolve) {
      const resolve = this.wakeUpResolve;
      this.wakeUpResolve = null;
      resolve();
    }
  }

  private async waitForSignal(timeoutMs: number): Promise<void> {
    if (this.wakeRequested) {
      this.wakeRequested = false;
      return;
    }
    await new Promise<void>((resolve) => {
      const finish = () => {
        this.wakeRequested = false;
        resolve();
      };
      this.wakeUpResolve = finish;
      setTimeout(() => {
        if (this.wakeUpResolve === finish) {
          this.wakeUpResolve = null;
          finish();
        }
      }, timeoutMs);
    });
  }

  private async runLoop(): Promise<void> {
    if (this.running) return;
    this.running = true;
    while (this.running) {
      let nextDelay = 5_000;
      try {
        nextDelay = (await this.maybeDrainOnce()) ?? 5_000;
      } catch (err) {
        // Anything the inner handlers didn't already account for --
        // recoverStaleInFlight, readDrainableOps, applyOutcomes, a
        // Dexie failure. A bare set('error') here would restore exactly
        // the unexplained red badge this whole change exists to remove.
        if (!isNetworkError(err)) this.markCycleFailed();
        await reportCycleFailure(err, 'Sync failed');
      }
      // Wait for an outbox change, an online event, or 5s, whichever
      // comes first.
      await this.waitForSignal(Math.max(1, Math.min(5_000, nextDelay)));
    }
  }

  private mediaWork: Promise<void> | null = null;
  private mediaWarm: Promise<void> | null = null;

  private startMediaWork(): void {
    if (
      !this.currentUserId ||
      this.sessionAbort.signal.aborted ||
      !connectionStore.canAttemptNetwork()
    )
      return;
    const userId = this.currentUserId;
    const signal = this.sessionAbort.signal;
    if (!this.mediaWork) {
      this.mediaWork = runWithLock('sync-media', async () => {
        if (signal.aborted) return;
        const worked = await drainOneImage(userId, signal, (op, reason) =>
          this.rollbackLocally(op, { clientOpId: op.clientOpId, status: 'rejected', reason }),
        );
        if (worked && !signal.aborted) this.wake();
      })
        .catch(() => undefined)
        .finally(() => {
          this.mediaWork = null;
        });
    }
    if (!this.mediaWarm) {
      this.mediaWarm = warmMediaManifests(signal)
        .catch(() => undefined)
        .finally(() => {
          this.mediaWarm = null;
        });
    }
  }

  private async maybeDrainOnce(manual = false): Promise<number | undefined> {
    const generation = this.sessionGeneration;
    if (!this.sessionIsCurrent(generation)) return;
    if (this.recoveryInProgress) return;
    if (this.isClientOutdated()) return;
    if (!tokenStore.read()) {
      if (this.currentUserId !== null) this.reportSessionLost();
      return;
    }
    // A session is back (re-login, or a refresh that finally succeeded)
    // -- re-arm the latch so a future loss is reported again.
    this.sessionLostReported = false;
    if (!connectionStore.canAttemptNetwork()) {
      // Can't drain while offline -- leave the indicator showing
      // 'syncing' if anything is pending so the user knows their
      // edits haven't reached the server yet.
      const pending = await countPending();
      if (pending > 0) syncStateStore.set('syncing');
      return;
    }

    this.startMediaWork();

    // Acquire an exclusive cross-tab lock so two open tabs don't both
    // POST the same outbox rows.  The other tab still reads from
    // Dexie via useLiveQuery -- we just serialize the outbound flush.
    return await runWithLock(DRAIN_LOCK, async () => {
      if (!this.sessionIsCurrent(generation)) return;
      // Under the drain lock no POST can be outstanding anywhere, so
      // any row still `in_flight` was orphaned (crash / tab close /
      // error between marking and settling).  Re-promote it so the
      // edit isn't stranded un-syncable forever.
      await recoverStaleInFlight();
      // Selection and deadline calculation share one clock snapshot. Otherwise
      // a deadline crossing between those reads could look neither drainable
      // nor future and fall through to the five-second safety poll.
      const schedulingNow = Date.now() + (manual ? MANUAL_RETRY_WINDOW_MS : 0);
      await this.rejectBrokenManeuverDependencies();
      const ops = await claimDrainableOps(DRAIN_BATCH_SIZE, schedulingNow);
      if (ops.length === 0) {
        const delayedBy = await nextOutboxAttemptDelay(schedulingNow);
        if (delayedBy !== undefined) return delayedBy;
        // Nothing to drain -- but if /sync/cursor hasn't run recently,
        // do that now to keep Dexie fresh.
        if (
          !manual &&
          (Date.now() < this.fastPullUntil ||
            Date.now() - this.lastPullCompletedAt >= IDLE_LOOP_PULL_MIN_INTERVAL_MS)
        ) {
          await this.triggerCursorPull();
        }
        return;
      }
      syncStateStore.set('syncing');
      let outcomes: OperationOutcome[] = [];
      try {
        const res = await api<SyncOperationsResponse>('/sync/operations', {
          method: 'POST',
          body: { operations: ops.map(toEnvelope) },
          signal: this.sessionAbort.signal,
        });
        if (!this.sessionIsCurrent(generation)) return;
        outcomes = res.outcomes ?? [];
      } catch (err) {
        if (!this.sessionIsCurrent(generation)) return;
        if (isClientOutdatedError(err)) {
          // The server refused the whole batch before reading it: nothing
          // was delivered, so restore each claim exactly (no attempt, no
          // delivery uncertainty) and let the current build send it.
          for (const op of ops) {
            await setOutboxStatus(op.clientOpId, op.status, { attemptCount: op.attemptCount });
          }
          await this.handleClientOutdated(err);
          return;
        }
        // Network or server error covering the whole batch.  Revert
        // status so the loop retries with backoff.
        for (const op of ops) {
          if (!this.sessionIsCurrent(generation)) return;
          const next = op.attemptCount + 1;
          await setOutboxStatus(op.clientOpId, 'transient_retry', {
            attemptCount: next,
            nextEarliestAttemptAt: new Date(Date.now() + backoffMs(next)).toISOString(),
            deliveryUncertain: true,
            serverReason: err instanceof Error ? err.message : 'network error',
            lastError: privateManeuverValues(op) ? undefined : errorDetails(err),
          });
        }
        if (!this.sessionIsCurrent(generation)) return;
        if (!isNetworkError(err)) this.markCycleFailed();
        // A 502 only delays the retry; it earns no journal entry.
        await appendSyncLogEntries(
          ops
            .filter((op) => op.status !== 'transient_retry' && !isBadGatewayError(err))
            .map((op) => ({
              direction: 'push',
              result: 'retrying',
              entityClass: op.entityClass,
              entityId: op.entityId,
              parentId: op.parentId,
              command: op.command,
              fieldPath: op.fieldPath,
              humanName: op.humanName,
              batchId: op.batchId,
              request: operationRequest(op),
              reason: failureReason(err, 'Upload will retry'),
              details: snapshotValue({
                error: privateManeuverValues(op) ? undefined : errorDetails(err),
                attemptCount: op.attemptCount + 1,
              }),
            })),
        );
        if (!this.sessionIsCurrent(generation)) return;
        await reportCycleFailure(err, 'Uploading changes failed', 'push', {
          operationCount: ops.length,
        });
        if (manual) throw err;
        return;
      }
      // A build may rewind protected revisions. A pull started before the
      // rewind must not be able to persist its old high-water mark afterwards.
      if (ops.some(isBuildApply)) {
        await runWithLock(CURSOR_LOCK, async () => {
          if (this.sessionIsCurrent(generation)) await this.applyOutcomes(ops, outcomes);
        });
      } else await this.applyOutcomes(ops, outcomes);
      if (manual) {
        if (
          ops.some(
            (op) =>
              !outcomes.some(
                (outcome) => outcome.clientOpId === op.clientOpId && outcome.status === 'applied',
              ),
          )
        ) {
          throw new Error('Some changes could not be saved');
        }
        return;
      }
      // Pull server-side changes immediately after draining so edits from
      // other devices appear right away rather than waiting up to 5 seconds
      // for the next loop iteration.  triggerCursorPull handles its own
      // fireCycleDone + refreshIndicator; the calls below are fallbacks for
      // the early-return paths (offline / no token) where it returns silently.
      let pullFailed = false;
      await this.triggerCursorPull().catch(() => {
        pullFailed = true;
      });
      this.fireCycleDone();
      // Only the *skipped* pull needs the fallback. A pull that FAILED
      // already reported a reason; refreshing the indicator here would
      // flip the badge straight back to 'synced' (the upload emptied the
      // outbox) and drop the banner explaining that downloads are still
      // broken.
      if (pullFailed) return;
      const pending = await countPending();
      this.refreshIndicator(pending);
    });
  }

  private async rejectBrokenManeuverDependencies(): Promise<void> {
    const db = getLocalDb();
    const unsettled = await db.outbox
      .where('status')
      .anyOf(['pending', 'transient_retry', 'in_flight'])
      .filter(
        (op) =>
          isManeuverPatch(op) ||
          op.entityClass === 'campaign_library_maneuver' ||
          (op.entityClass === 'character' && op.fieldPath === 'campaignId'),
      )
      .sortBy('enqueuedAt');
    const ids = new Set(unsettled.map((op) => op.clientOpId));
    const transfers = new Set(
      unsettled.filter((op) => op.entityClass === 'character').map((op) => op.entityId),
    );
    for (const op of unsettled) {
      const local = op.localManeuver;
      if (!local) {
        // A pre-upgrade bare-text patch has no assignment witness. It
        // cannot be delivered on the far side of a still-unsettled move.
        if (isManeuverPatch(op) && transfers.has(op.entityId)) {
          await db.transaction('rw', [db.outbox, db.characterCombat], async () => {
            await db.outbox.delete(op.clientOpId);
            const next = (await activeManeuverPatches(op.entityId)).find(
              (candidate) => candidate.localManeuver,
            );
            if (next) await this.setManeuverBaseline(next, emptyManeuver, undefined);
            else await db.characterCombat.update(op.entityId, emptyManeuver);
          });
        }
        continue;
      }
      const character = await db.characters.get(op.entityId);
      const reason =
        !character || character.accessRevoked || character.minimalViewMasked
          ? MANEUVER_ACCESS_LOST
          : !sameManeuverScope(local.scope, maneuverScope(character))
            ? MANEUVER_SCOPE_CHANGED
            : (local.failure ??
              (local.definition?.remaining.some((id) => !ids.has(id))
                ? MANEUVER_DEFINITION_CHANGED
                : undefined));
      if (reason)
        await this.rollbackLocally(op, {
          clientOpId: op.clientOpId,
          status: reason === MANEUVER_ACCESS_LOST ? 'unauthorized' : 'rejected',
          reason,
        });
    }
  }

  private async applyOutcomes(ops: OutboxEntry[], outcomes: OperationOutcome[]): Promise<void> {
    const db = getLocalDb();
    const byOpId = new Map(outcomes.map((o) => [o.clientOpId, o]));
    // Consecutive applied ops are settled as one group, flushed before any
    // other outcome is handled so per-op ordering is unchanged.
    let appliedRun: { op: OutboxEntry; outcome: OperationOutcome }[] = [];
    for (const op of ops) {
      if (isManeuverPatch(op) && !(await db.outbox.get(op.clientOpId))) continue;
      const rawOutcome = byOpId.get(op.clientOpId);
      const outcome =
        rawOutcome?.status === 'unauthorized' && isManeuverPatch(op)
          ? { ...rawOutcome, reason: MANEUVER_ACCESS_LOST }
          : rawOutcome;
      if (!outcome || outcome.status !== 'applied') {
        await this.settleApplied(appliedRun);
        appliedRun = [];
      }
      if (!outcome) {
        // Server didn't return an outcome for this op.  Treat as
        // transient -- the ack got lost; we'll retry the same op.
        const next = op.attemptCount + 1;
        if (op.status !== 'transient_retry') {
          await appendSyncLog({
            direction: 'push',
            result: 'retrying',
            entityClass: op.entityClass,
            entityId: op.entityId,
            parentId: op.parentId,
            command: op.command,
            fieldPath: op.fieldPath,
            humanName: op.humanName,
            batchId: op.batchId,
            request: operationRequest(op),
            details: snapshotValue({
              serverReason: 'no outcome returned',
              attemptCount: next,
              response: outcomes.map(({ clientOpId, status }) => ({ clientOpId, status })),
            }),
          });
        }
        await setOutboxStatus(op.clientOpId, 'transient_retry', {
          attemptCount: next,
          nextEarliestAttemptAt: new Date(Date.now() + backoffMs(next)).toISOString(),
          deliveryUncertain: true,
          serverReason: 'no outcome returned',
          lastError: { reason: 'no outcome returned' },
        });
        continue;
      }
      switch (outcome.status) {
        case 'applied':
          // Settled together with any adjacent applied ops (see
          // settleApplied) instead of three auto-committed writes each.
          appliedRun.push({ op, outcome });
          break;
        case 'rejected':
        case 'unauthorized':
        case 'conflict':
          await this.rollbackLocally(op, outcome);
          break;
        case 'stale_base': {
          if (op.localManeuver) {
            if (!(await this.requeueStaleManeuver(op, outcome)))
              await this.rollbackLocally(op, outcome);
            break;
          }
          // For patch ops: if the server returned the current entity, re-enqueue
          // with the updated revision rather than rolling back. This avoids error
          // toasts when patchMany enqueues multiple fields with the same snapshot
          // revision — the first op advances the server, making later ops stale
          // even though they are valid changes that haven't been applied yet.
          //
          // Two guards before re-enqueueing:
          //
          // 1. Only retry if `latestEntity[fieldPath] === op.prevValue` — i.e.
          //    the server hasn't independently changed *this* field (another
          //    tab or device). If someone else changed it we treat it as a real
          //    conflict and roll back normally.
          //
          // 2. Only retry if no newer pending op for the same coalesce key
          //    already exists. If the user queued a follow-up edit to the same
          //    field while this one was in-flight, re-enqueueing the older
          //    attemptedValue would clobber that newer pending op via the
          //    same-field coalescing in enqueueFieldPatch. Instead, just stamp
          //    the revision and delete our stale op; the newer op will cycle
          //    through this handler on the next drain with the updated revision.
          if (
            op.command === 'patch' &&
            op.fieldPath !== undefined &&
            !isGroupGearTake(op) &&
            outcome.latestEntity &&
            typeof outcome.latestEntity === 'object'
          ) {
            const entity = outcome.latestEntity as Record<string, unknown>;
            const newRevision = typeof entity.revision === 'number' ? entity.revision : undefined;
            // Guard 1: field not independently changed by another source.
            // fieldValuesEqual handles the Drizzle string↔Dexie number mismatch
            // for DECIMAL columns without false-equating text fields like "6"/"06".
            // A server already holding this value is our own lost acknowledgement.
            const fieldUnchanged =
              fieldValuesEqual(entity[op.fieldPath], op.prevValue) ||
              fieldValuesEqual(entity[op.fieldPath], op.attemptedValue);
            if (newRevision !== undefined && fieldUnchanged) {
              const fieldPath = op.fieldPath;
              await db.transaction('rw', ALL_STORE_NAMES, async () => {
                const stored = await db.outbox.get(op.clientOpId);
                const transferUndo = mergeCampaignTransferUndo(
                  stored?.localCampaignTransferUndo,
                  op.localCampaignTransferUndo,
                );
                const assignment = stored?.localManeuverAssignment ?? op.localManeuverAssignment;
                const campaignAssignmentBase =
                  op.entityClass === 'character' && fieldPath === 'campaignId'
                    ? typeof entity.maneuverAssignment === 'number'
                      ? entity.maneuverAssignment
                      : ((entity[fieldPath] === op.attemptedValue
                          ? assignment?.after
                          : assignment?.before) ?? 0)
                    : undefined;

                await this.stampRevision(op.entityClass, op.entityId, newRevision);
                const laterRace =
                  fieldPath === 'campaignId' &&
                  (await db.outbox
                    .where('entityId')
                    .equals(op.entityId)
                    .filter(
                      (candidate) =>
                        candidate.entityClass === 'character' &&
                        candidate.fieldPath === 'race' &&
                        candidate.enqueuedAt > op.enqueuedAt &&
                        ['pending', 'in_flight', 'transient_retry'].includes(candidate.status),
                    )
                    .first());
                if (
                  (op.entityClass === 'character' && (fieldPath === 'race' || laterRace)) ||
                  compositionPatch(op) ||
                  op.entityClass === 'campaign_library_maneuver' ||
                  (await this.plannedOnByLater(op))
                ) {
                  // These fields form a causal sequence: adoption resolves against the
                  // campaign at that moment, and a loadout switch was planned on this
                  // inventory edit. Moving a retry to the tail (or replacing it with a
                  // later same-field edit) would cross an intervening context edit.
                  await db.outbox.update(op.clientOpId, {
                    baseRevision: newRevision,
                    prevValue: entity[fieldPath],
                    status: 'pending',
                    deliveryUncertain: false,
                    nextEarliestAttemptAt: undefined,
                    localCampaignTransferUndo: transferUndo,
                  });
                  if (campaignAssignmentBase !== undefined)
                    await this.rebaseQueuedCampaignAssignments(
                      op.entityId,
                      entity[fieldPath],
                      campaignAssignmentBase,
                    );
                  await appendSyncLog({
                    direction: 'push',
                    result: 'requeued',
                    entityClass: op.entityClass,
                    entityId: op.entityId,
                    command: op.command,
                    fieldPath,
                    humanName: op.humanName,
                    batchId: op.batchId,
                    request: operationRequest(op),
                    details: { serverReason: outcome.reason, newRevision },
                  });
                  return;
                }
                await db.outbox.delete(op.clientOpId);
                await appendSyncLog({
                  direction: 'push',
                  result: 'requeued',
                  entityClass: op.entityClass,
                  entityId: op.entityId,
                  parentId: op.parentId,
                  command: op.command,
                  fieldPath: fieldPath,
                  humanName: op.humanName,
                  batchId: op.batchId,
                  request: operationRequest(op),
                  details: { serverReason: outcome.reason, newRevision },
                });
                // Guard 2: no newer pending op for this field already queued.
                const ckey = coalesceKey(op.entityId, fieldPath);
                const newerPending = await db.outbox
                  .where('coalesceKey')
                  .equals(ckey)
                  .filter((row) => row.status === 'pending' || row.status === 'transient_retry')
                  .first();
                if (!newerPending) {
                  await enqueueFieldPatch({
                    entityClass: op.entityClass,
                    entityId: op.entityId,
                    fieldPath: fieldPath,
                    attemptedValue: op.attemptedValue,
                    prevValue: entity[fieldPath],
                    baseRevision: newRevision,
                    humanName: op.humanName,
                    flashKey: op.flashKey,
                    ...(isCampaignContentClass(op.entityClass)
                      ? { campaignId: op.parentId }
                      : { characterId: op.parentId ?? undefined }),
                    // Preserve the original gesture's batch id so a stale_base
                    // retry of one patch in a bulk action (e.g. "Revert all
                    // temporary buffs") stays in the same history fold instead
                    // of falling back to a fresh clientOpId batch.
                    batchId: op.batchId,
                    localCampaignTransferUndo: transferUndo,
                    preserveCampaignCreateDependencies: true,
                    campaignAssignmentBase,
                  });
                } else {
                  // Refresh the superseding op so Guard 1 passes on its next
                  // drain: its prevValue was captured against an intermediate
                  // optimistic Dexie state, not the server's current value.
                  await db.outbox.update(newerPending.clientOpId, {
                    baseRevision: newRevision,
                    prevValue: entity[fieldPath],
                    localCampaignTransferUndo: mergeCampaignTransferUndo(
                      transferUndo,
                      newerPending.localCampaignTransferUndo,
                    ),
                  });
                  await restoreLocalCampaignReferences(
                    mergeCampaignTransferUndo(transferUndo, newerPending.localCampaignTransferUndo),
                    newerPending.attemptedValue,
                  );
                  if (campaignAssignmentBase !== undefined)
                    await this.rebaseQueuedCampaignAssignments(
                      op.entityId,
                      entity[fieldPath],
                      campaignAssignmentBase,
                    );
                }
              });
              break;
            }
          }
          if (isEntityPatch(op) && (await this.requeueStaleEntityPatch(op, outcome))) break;
          await this.rollbackLocally(op, outcome);
          break;
        }
        case 'transient': {
          // Transient failures retry forever -- backoffMs() relaxes to
          // a 5-minute cadence past MAX_ATTEMPTS.  Giving up would
          // strand the optimistic local value diverged from the server
          // with no reconciliation path; retrying self-heals as soon
          // as the server recovers.  The indicator honestly shows
          // 'syncing' the whole time because the op stays counted.
          if (op.status !== 'transient_retry') {
            // Log only on the transition INTO retry -- op.status here
            // still reflects the pre-drain DB state (setOutboxStatus
            // above doesn't mutate this in-memory object), so this
            // fires once per failure streak rather than flushing the
            // 1,000-row journal on every retry of a stubborn op.
            await appendSyncLog({
              direction: 'push',
              result: 'retrying',
              entityClass: op.entityClass,
              entityId: op.entityId,
              parentId: op.parentId,
              command: op.command,
              fieldPath: op.fieldPath,
              humanName: op.humanName,
              batchId: op.batchId,
              request: operationRequest(op),
              details: { serverReason: outcome.reason, attemptCount: op.attemptCount + 1 },
            });
          }
          const next = op.attemptCount + 1;
          await setOutboxStatus(op.clientOpId, 'transient_retry', {
            attemptCount: next,
            nextEarliestAttemptAt: new Date(Date.now() + backoffMs(next)).toISOString(),
            deliveryUncertain: false,
            serverReason: outcome.reason,
            lastError: maneuverDiagnosticOutcome(op, outcome),
          });
          break;
        }
        case 'suspended': {
          await this.failPermanently(op, outcome);
          break;
        }
      }
    }
    await this.settleApplied(appliedRun);
  }

  /**
   * Stamp each applied op's new server revision into its local row (so
   * future patches use it as their baseRevision) and drop the ops, in one
   * transaction. Per-op auto-committed writes woke every live query --
   * including the full character-detail rebuild -- three times per op.
   */
  private async settleApplied(
    run: readonly { op: OutboxEntry; outcome: OperationOutcome }[],
  ): Promise<void> {
    if (run.length === 0) return;
    const db = getLocalDb();
    const generation = this.sessionGeneration;
    const names = new Map(
      await Promise.all(
        run.map(
          async ({ op }) =>
            [
              op.clientOpId,
              privateManeuverValues(op)
                ? undefined
                : ((op.fieldPath === 'name' && typeof op.attemptedValue === 'string'
                    ? op.attemptedValue.slice(0, 200)
                    : undefined) ??
                  syncEntityName(asRow(op.attemptedValue)) ??
                  syncEntityName(await this.readLocalEntity(op.entityClass, op.entityId)) ??
                  syncEntityName(asRow(op.prevValue))),
            ] as const,
        ),
      ),
    );
    if (!this.sessionIsCurrent(generation)) return;
    await db.transaction('rw', ALL_STORE_NAMES, async () => {
      if (!this.sessionIsCurrent(generation)) return;
      for (const { op, outcome } of run) {
        // An application has no row of its own; its revision is the character's.
        if (isBuildApply(op)) {
          await settleBuildApply(op);
          if (op.parentId && typeof outcome.newRevision === 'number')
            await this.stampRevision('character', op.parentId, outcome.newRevision);
          continue;
        }
        if (isManeuverPatch(op) && !(await db.outbox.get(op.clientOpId))) continue;
        if (op.entityClass === 'campaign_library_maneuver' && op.command !== 'delete') {
          await acknowledgeManeuverDefinition(op, outcome.latestEntity, outcome.newRevision);
        }
        if (isManeuverPatch(op)) {
          const latest = asRecord(outcome.latestEntity);
          const projection = latest
            ? await this.incomingManeuverProjection(latest, await db.characters.get(op.entityId))
            : (op.localManeuver?.projection ?? {
                ...emptyManeuver,
                maneuver: typeof op.attemptedValue === 'string' ? op.attemptedValue : null,
              });
          const successor = (await activeManeuverPatches(op.entityId)).find(
            (next) => next.enqueuedAt > op.enqueuedAt,
          );
          if (successor) {
            await this.setManeuverBaseline(successor, projection, outcome.newRevision);
          } else if (latest) {
            await db.outbox.delete(op.clientOpId);
            await this.applyServerRow(op.entityClass, latest, { ignoreOutboxConflict: false });
          }
        }
        if (
          op.localManeuverAssignment &&
          op.localManeuverAssignment.before === op.localManeuverAssignment.after
        ) {
          await db.syncCursors.delete('character_combat');
        }
        if (op.localMediaUploadId) await db.mediaUploads.delete(op.localMediaUploadId);
        if (op.fieldPath === 'portraitAssetId' || op.fieldPath === 'coverAssetId')
          await db.mediaUploads
            .filter(
              (u) =>
                u.state === 'ready' &&
                u.assetId === op.attemptedValue &&
                u.targetId === op.entityId,
            )
            .delete();
        if (typeof outcome.newRevision === 'number') {
          await this.stampRevision(op.entityClass, op.entityId, outcome.newRevision);
        }
      }
      await db.outbox.bulkDelete(run.map(({ op }) => op.clientOpId));
    });
    if (!this.sessionIsCurrent(generation)) return;
    await appendSyncLogEntries(
      run.map(({ op, outcome }) => ({
        direction: 'push' as const,
        result: 'synced' as const,
        entityClass: op.entityClass,
        entityId: op.entityId,
        parentId: op.parentId,
        command: op.command,
        fieldPath: op.fieldPath,
        humanName: op.humanName,
        batchId: op.batchId,
        request: operationRequest(op),
        entityName: names.get(op.clientOpId),
        previousValue: snapshotValue(focusedOperation(op).previousValue),
        newValue: snapshotValue(focusedOperation(op).newValue),
        details: snapshotValue(maneuverDiagnosticOutcome(op, outcome)),
      })),
    );
  }

  /**
   * Revert the local Dexie row to the pre-mutation value when we have
   * one.  The server may also have returned a `latestEntity` (for
   * stale_base / conflict); prefer that since it's more recent.
   */
  private async revertLocal(
    originalOp: OutboxEntry,
    outcome: OperationOutcome,
  ): Promise<{ preservedValue: unknown } | undefined> {
    // Earlier outcomes in a batch can repair this operation's baseline
    // while retaining its intent (for example nested container deletions).
    const op = (await getLocalDb().outbox.get(originalOp.clientOpId)) ?? originalOp;
    if (isManeuverPatch(op)) return this.revertManeuver(op, outcome);
    if (isEquipmentSwitchOp(op)) {
      await this.revertEquipmentSwitch(op);
      return undefined;
    }
    if (isBuildApply(op)) {
      await this.revertBuild(op);
      return undefined;
    }
    if (
      op.entityClass === 'campaign_shared_item' &&
      (isGroupGearTransfer(op) || (op.command === 'create' && !outcome.latestEntity))
    ) {
      await this.revertGroupGear(op);
      return undefined;
    }
    if (op.command === 'patch' && op.fieldPath !== undefined) {
      const fieldPath = op.fieldPath;
      const db = getLocalDb();
      // Serialize reconciliation with local enqueues: a newer edit must never
      // slip between the lookup and rollback. Exclude only the rejected op
      // when merging a returned server row, preserving every other dirty field.
      return db.transaction('rw', ALL_STORE_NAMES, async () => {
        const transferUndo = mergeCampaignTransferUndo(
          (await db.outbox.get(op.clientOpId))?.localCampaignTransferUndo,
          op.localCampaignTransferUndo,
        );

        const [newer] = await db.outbox
          .where('entityId')
          .equals(op.entityId)
          .filter(
            (candidate) =>
              candidate.clientOpId !== op.clientOpId &&
              candidate.entityClass === op.entityClass &&
              patchKeys(candidate).includes(fieldPath) &&
              (candidate.status === 'pending' ||
                candidate.status === 'transient_retry' ||
                candidate.status === 'in_flight'),
          )
          .sortBy('enqueuedAt');
        const latest =
          outcome.latestEntity && typeof outcome.latestEntity === 'object'
            ? (outcome.latestEntity as Record<string, unknown>)
            : undefined;
        const restored = latest && fieldPath in latest ? latest[fieldPath] : op.prevValue;
        await db.outbox.delete(op.clientOpId);
        const build = await rebasePendingBuild(op, { [fieldPath]: restored }, newer ? [newer] : []);
        if (newer && !build.has(fieldPath)) {
          await db.outbox.update(newer.clientOpId, {
            prevValue:
              newer.fieldPath === undefined
                ? { ...asRecord(newer.prevValue), [fieldPath]: restored }
                : restored,
            localCampaignTransferUndo: mergeCampaignTransferUndo(
              transferUndo,
              newer.localCampaignTransferUndo,
            ),
            ...(typeof latest?.revision === 'number' ? { baseRevision: latest.revision } : {}),
          });
        }
        if (latest)
          await this.applyServerRow(op.entityClass, latest, { ignoreOutboxConflict: false });
        else if (!newer && !build.has(fieldPath) && restored !== undefined)
          await this.revertField(op.entityClass, op.entityId, fieldPath, restored);
        if (transferUndo)
          await restoreLocalCampaignReferences(
            transferUndo,
            newer ? newer.attemptedValue : restored,
          );
        if (op.localManeuverAssignment) {
          const assignment =
            typeof latest?.maneuverAssignment === 'number'
              ? latest.maneuverAssignment
              : op.localManeuverAssignment.before;
          await this.rebaseQueuedCampaignAssignments(op.entityId, restored, assignment);
          await db.syncCursors.delete('character_combat');
        }
        if (newer) return { preservedValue: newer.attemptedValue };
        return build.has(fieldPath) ? { preservedValue: build.get(fieldPath) } : undefined;
      });
    }
    if (isEntityPatch(op)) return this.revertEntityPatch(op, outcome);
    if (op.command === 'delete') await this.restoreInventoryPromotions(op);
    if (outcome.latestEntity && typeof outcome.latestEntity === 'object') {
      await this.applyServerRow(op.entityClass, outcome.latestEntity as Record<string, unknown>, {
        ignoreOutboxConflict: true,
      });
    } else if (op.command === 'create') {
      // Local row was speculative; remove it.
      await this.deleteLocal(op.entityClass, op.entityId);
    } else if (op.command === 'delete' && op.prevValue !== undefined) {
      // Re-insert the row we deleted locally.
      await this.reinsertLocal(op.entityClass, op.prevValue);
    }
    return undefined;
  }

  /** Reproject queued moves over the server's actual campaign and generation. */
  private async rebaseQueuedCampaignAssignments(
    characterId: string,
    confirmedCampaign: unknown,
    confirmedAssignment: number,
  ): Promise<void> {
    const db = getLocalDb();
    const moves = await db.outbox
      .where('entityId')
      .equals(characterId)
      .filter(
        (op) =>
          op.entityClass === 'character' && op.fieldPath === 'campaignId' && unsettledPatch(op),
      )
      .sortBy('enqueuedAt');
    let campaign = confirmedCampaign;
    let assignment = confirmedAssignment;
    for (const move of moves) {
      const after = assignment + Number(move.attemptedValue !== campaign);
      await db.outbox.update(move.clientOpId, {
        localManeuverAssignment: { before: assignment, after },
      });
      campaign = move.attemptedValue;
      assignment = after;
    }
    const character = await db.characters.get(characterId);
    if (character) await rebaseLocalManeuverAssignment(character, assignment);
  }

  /** A causal field patch retries in place without replacing later declarations. */
  private async requeueStaleManeuver(op: OutboxEntry, outcome: OperationOutcome): Promise<boolean> {
    const db = getLocalDb();
    const latest = asRecord(outcome.latestEntity);
    if (!latest || typeof latest.revision !== 'number') return false;
    const revision = latest.revision;
    return db.transaction('rw', ALL_STORE_NAMES, async () => {
      const current = await db.outbox.get(op.clientOpId);
      const character = await db.characters.get(op.entityId);
      if (
        !current?.localManeuver ||
        !character ||
        !sameManeuverScope(current.localManeuver.scope, maneuverScope(character))
      )
        return false;
      const baseline = await this.incomingManeuverProjection(latest, character);
      if (!sameManeuverValue(baseline, current.prevValue)) return false;
      await db.outbox.update(op.clientOpId, {
        baseRevision: revision,
        status: 'pending',
        deliveryUncertain: false,
        nextEarliestAttemptAt: undefined,
      });
      await this.applyServerRow(op.entityClass, latest, { ignoreOutboxConflict: false });
      return true;
    });
  }

  private async setManeuverBaseline(
    successor: OutboxEntry,
    previous: ManeuverProjection,
    revision: number | null | undefined,
  ): Promise<void> {
    const db = getLocalDb();
    const local = successor.localManeuver;
    if (!local) {
      await db.outbox.update(successor.clientOpId, {
        prevValue: previous.maneuver,
        baseRevision: revision ?? undefined,
      });
      return;
    }
    const intent = successor.attemptedValue as ManeuverIntent;
    const previousId = previous.maneuverSelection?.declarationId ?? null;
    const invalidWait = intent.kind === 'trigger_wait' && intent.previousId !== previousId;
    await db.outbox.update(successor.clientOpId, {
      prevValue: previous,
      ...(revision === undefined ? {} : { baseRevision: revision ?? undefined }),
      localManeuver: {
        ...local,
        observed: undefined,
        awaitingBaseline: undefined,
        ...(invalidWait ? { failure: MANEUVER_PREDECESSOR_CHANGED } : {}),
      },
      ...(!invalidWait ? { attemptedValue: { ...intent, previousId } } : {}),
    });
  }

  private async releaseAbsentManeuverBaselines(
    candidates: ReadonlyMap<string, string>,
    accessible: SyncCursorResponse['accessible'],
  ): Promise<void> {
    if (!candidates.size || !accessible) return;
    const db = getLocalDb();
    const readable = new Set(accessible.characterIds);
    await db.transaction('rw', [db.outbox, db.characters], async () => {
      for (const [characterId, opId] of candidates) {
        if (!readable.has(characterId)) continue;
        const character = await db.characters.get(characterId);
        if (!character || character.accessRevoked || character.minimalViewMasked) continue;
        const first = (await activeManeuverPatches(characterId))[0];
        const local = first?.localManeuver;
        if (
          first?.clientOpId === opId &&
          local?.awaitingBaseline &&
          sameManeuverScope(local.scope, maneuverScope(character))
        ) {
          // A complete from-zero class read omitted this readable character:
          // the row is absent, rather than a hidden projection or an unknown base.
          await this.setManeuverBaseline(first, emptyManeuver, null);
        }
      }
    });
  }

  private async revertManeuver(
    op: OutboxEntry,
    outcome: OperationOutcome,
  ): Promise<{ preservedValue: unknown } | undefined> {
    const db = getLocalDb();
    return db.transaction('rw', ALL_STORE_NAMES, async () => {
      if (!(await db.outbox.get(op.clientOpId))) return undefined;
      if (outcome.status === 'unauthorized') {
        await clearManeuversForCharacter(op.entityId, undefined, withheldManeuver);
        await db.syncCursors.delete('character_combat');
        return undefined;
      }
      const character = await db.characters.get(op.entityId);
      const sameScope =
        !!character &&
        !character.accessRevoked &&
        !character.minimalViewMasked &&
        (!op.localManeuver || sameManeuverScope(op.localManeuver.scope, maneuverScope(character)));
      await db.outbox.delete(op.clientOpId);
      if (!sameScope) return undefined;
      const newer = (await activeManeuverPatches(op.entityId)).find(
        (candidate) => candidate.enqueuedAt > op.enqueuedAt,
      );
      const latest = asRecord(outcome.latestEntity);
      const observed = op.localManeuver?.observed;
      const latestRevision = typeof latest?.revision === 'number' ? latest.revision : undefined;
      const unavailableDefinition = outcome.maneuverFailure === 'definition_unavailable';
      const useObserved =
        !unavailableDefinition &&
        observed &&
        (latestRevision === undefined || observed.revision > latestRevision);
      let projection = emptyManeuver;
      if (useObserved) projection = observed.projection;
      else if (latest) projection = await this.incomingManeuverProjection(latest, character);
      else if (!unavailableDefinition) {
        projection = op.localManeuver
          ? maneuverProjection(asRecord(op.prevValue))
          : {
              ...emptyManeuver,
              maneuver: typeof op.prevValue === 'string' ? op.prevValue : null,
            };
      }
      if (newer) {
        if (
          op.localManeuver?.awaitingBaseline &&
          newer.localManeuver &&
          !latest &&
          !useObserved &&
          !unavailableDefinition
        ) {
          await db.outbox.update(newer.clientOpId, {
            prevValue: withheldManeuver,
            localManeuver: { ...newer.localManeuver, awaitingBaseline: true },
          });
        } else {
          await this.setManeuverBaseline(
            newer,
            projection,
            useObserved ? observed.revision : latestRevision,
          );
        }
      }
      if (latest && !useObserved)
        await this.applyServerRow(op.entityClass, latest, { ignoreOutboxConflict: false });
      else if (!newer) await db.characterCombat.update(op.entityId, projection);
      // A predecessor rejection without a row may mean the server independently
      // changed the declaration. Even an already-consumed cursor then backfills it.
      if (!latest) await db.syncCursors.delete('character_combat');
      return newer ? { preservedValue: undefined } : undefined;
    });
  }

  /**
   * Undo a rejected loadout switch, unwinding everything built on it newest
   * first. Later switches of the same character were planned on top of it and
   * are withdrawn with it. Later quantity edits of the stacks those switches
   * split or merged counted units that now move back, and later group gear
   * gives of the remainders they created give rows that now disappear: both
   * are withdrawn with their own toast and flash rather than replayed. Each
   * other item field returns to its pre-switch value unless a newer queued
   * edit owns it; that edit inherits the restored value as its rollback
   * baseline. Remainders the switch split off leave with the work queued on
   * them, and rows it merged into their stack source return. The server row
   * may have moved on (the usual cause of a rejection), so the affected
   * classes are re-pulled from the start to converge.
   */
  private async revertEquipmentSwitch(op: OutboxEntry): Promise<void> {
    const db = getLocalDb();
    const flashes = new Map<string, string>();
    const notices: RejectionRecord[] = [];
    const live = ['pending', 'in_flight', 'transient_retry'];
    await db.transaction('rw', ALL_STORE_NAMES, async () => {
      const unsettled = await db.outbox
        .filter(
          (entry) =>
            (entry.entityId === op.entityId || entry.parentId === op.entityId) &&
            live.includes(entry.status),
        )
        .toArray();
      const switches = unsettled.filter(
        (entry) =>
          isEquipmentSwitchOp(entry) &&
          entry.clientOpId !== op.clientOpId &&
          entry.enqueuedAt > op.enqueuedAt,
      );
      const records = new Map(
        [...switches, op].map((entry) => [
          entry.clientOpId,
          equipmentSwitch.safeParse(entry.attemptedValue).data,
        ]),
      );
      const created = new Set<string>();
      const sourceByCreated = new Map<string, string>();
      const firstSwitch = new Map<string, string>();
      const items = await db.characterInventory.where('characterId').equals(op.entityId).toArray();
      for (const entry of [...switches, op].sort((a, b) =>
        a.enqueuedAt.localeCompare(b.enqueuedAt),
      )) {
        const touched = new Set<string>();
        for (const change of records.get(entry.clientOpId)?.changes ?? []) {
          const id = change.itemId.toLowerCase();
          if (change.before === null) {
            created.add(id);
            if (change.sourceId) sourceByCreated.set(id, change.sourceId.toLowerCase());
          }
          if (change.sourceId || change.before?.quantity !== undefined) {
            touched.add(id);
            if (change.sourceId) touched.add(change.sourceId.toLowerCase());
          }
        }
        let expanded = true;
        while (expanded) {
          expanded = false;
          for (const item of items) {
            if (!item.splitFromId) continue;
            const id = item.id.toLowerCase();
            const source = item.splitFromId.toLowerCase();
            if (touched.has(id) && !touched.has(source)) {
              touched.add(source);
              expanded = true;
            }
            if (touched.has(source) && !touched.has(id)) {
              touched.add(id);
              expanded = true;
            }
          }
        }
        for (const id of touched) if (!firstSwitch.has(id)) firstSwitch.set(id, entry.enqueuedAt);
      }
      const quantityEdits = unsettled.filter((entry) => {
        const first = firstSwitch.get(entry.entityId.toLowerCase());
        return (
          entry.entityClass === 'character_inventory' &&
          first !== undefined &&
          entry.enqueuedAt > first &&
          (entry.command === 'delete' ||
            (entry.command === 'patch' && entry.fieldPath === 'quantity'))
        );
      });
      const gives = (
        await db.outbox.where('status').anyOf(live).filter(isGroupGearGive).toArray()
      ).filter(
        (give) =>
          give.enqueuedAt > op.enqueuedAt &&
          give.localGroupGearUndo?.inventory?.some(({ before }) =>
            created.has(before.id.toLowerCase()),
          ) === true,
      );
      const withdrawnIds = new Set(
        [...switches, op, ...quantityEdits].map((entry) => entry.clientOpId),
      );
      const reason = `${op.humanName ?? 'A loadout switch'} was refused, so this change made after it was undone`;
      const steps = [...switches, op, ...quantityEdits, ...gives].sort((a, b) =>
        b.enqueuedAt.localeCompare(a.enqueuedAt),
      );
      for (const entry of steps) {
        if (isGroupGearGive(entry)) {
          // Returns the given remainder first; the switch step removes it.
          await this.revertGroupGear(entry);
          notices.push(await this.withdrawDependent(entry, reason, entry.humanName));
          for (const key of rollbackFlashKeys(entry)) flashes.set(key, reason);
          continue;
        }
        if (!isEquipmentSwitchOp(entry)) {
          const item = await db.characterInventory.get(entry.entityId);
          if (entry.command === 'delete') {
            if (entry.prevValue) await this.reinsertLocal(entry.entityClass, entry.prevValue);
            await this.restoreInventoryPromotions(entry);
          } else if (item && typeof entry.prevValue === 'number') {
            await db.characterInventory.update(entry.entityId, { quantity: entry.prevValue });
          }
          const name =
            item?.name ?? (entry.prevValue as LocalCharacterInventory | undefined)?.name ?? 'Item';
          notices.push(
            await this.withdrawDependent(
              entry,
              reason,
              `${name} ${entry.command === 'delete' ? 'deletion' : 'quantity'}`,
            ),
          );
          for (const key of rollbackFlashKeys(entry)) flashes.set(key, reason);
          const source = sourceByCreated.get(entry.entityId.toLowerCase());
          if (source) flashes.set(makeFlashKey('character_inventory', source, 'equipped'), reason);
          continue;
        }
        const removable: string[] = [];
        for (const change of records.get(entry.clientOpId)?.changes ?? []) {
          const { before, after } = change;
          if (before === null) {
            removable.push(change.itemId);
            continue;
          }
          const current = await db.characterInventory.get(change.itemId);
          const newer = unsettled.filter(
            (candidate) =>
              !withdrawnIds.has(candidate.clientOpId) &&
              candidate.entityClass === 'character_inventory' &&
              candidate.entityId === change.itemId &&
              candidate.enqueuedAt > entry.enqueuedAt,
          );
          const patch: Record<string, unknown> = {};
          for (const key of Object.keys(before) as (keyof InventorySwitchState)[]) {
            const owner = newer.find((candidate) => patchKeys(candidate).includes(key));
            if (owner) {
              const queued = await db.outbox.get(owner.clientOpId);
              if (queued?.fieldPath === key && queued.prevValue === after?.[key])
                await db.outbox.update(owner.clientOpId, { prevValue: before[key] });
              continue;
            }
            patch[key] = before[key];
          }
          const restored = 'Loadout switch reverted; equipment restored';
          if (current && Object.keys(patch).length) {
            await db.characterInventory.update(change.itemId, patch);
            flashes.set(makeFlashKey('character_inventory', change.itemId, 'equipped'), restored);
            if ('quantity' in patch && before.quantity !== after?.quantity)
              flashes.set(makeFlashKey('character_inventory', change.itemId, 'quantity'), restored);
          } else if (
            !current &&
            after === null &&
            (await this.restoreMergedItem(change.itemId, change.sourceId, before))
          ) {
            flashes.set(makeFlashKey('character_inventory', change.itemId, 'equipped'), restored);
          }
        }
        for (const id of removable) {
          const queued = await db.outbox.where('entityId').equals(id).toArray();
          for (const dependent of queued) {
            if (!live.includes(dependent.status) || withdrawnIds.has(dependent.clientOpId))
              continue;
            const item = await db.characterInventory.get(id);
            notices.push(
              await this.withdrawDependent(
                dependent,
                reason,
                dependent.humanName ??
                  `${item?.name ?? 'Item'} ${dependent.fieldPath ?? dependent.command}`,
              ),
            );
            const source = sourceByCreated.get(id.toLowerCase());
            if (source)
              flashes.set(makeFlashKey('character_inventory', source, 'equipped'), reason);
          }
        }
        await this.removeCreatedItems(removable);
      }
      if (switches.length) await db.outbox.bulkDelete(switches.map((entry) => entry.clientOpId));
      await db.characters.update(op.entityId, {
        lastEquipmentSwitch: equipmentSwitch
          .nullable()
          .catch(null)
          .parse(op.prevValue ?? null),
      });
      await db.syncCursors.bulkDelete(['character', 'character_inventory']);
    });
    for (const rec of notices) notifyRejection(rec);
    for (const [key, reason] of flashes) flashBus.emit({ key, reason });
  }

  /** Undo a refused build application; see `revertBuildApply`. */
  private async revertBuild(op: OutboxEntry): Promise<void> {
    const notices: RejectionRecord[] = [];
    const flashes = new Set<string>();
    let reason = '';
    await revertBuildApply(op, async (entry, why) => {
      reason = why;
      notices.push(await this.withdrawDependent(entry, why, entry.humanName));
      for (const key of rollbackFlashKeys(entry)) flashes.add(key);
    });
    for (const rec of notices) notifyRejection(rec);
    for (const key of flashes) flashBus.emit({ key, reason });
  }

  /**
   * Withdraw a queued operation built on a refused one: a persisted toast
   * explains why, and the operation is never sent.
   */
  private async withdrawDependent(
    entry: OutboxEntry,
    reason: string,
    humanName: string | undefined,
  ): Promise<RejectionRecord> {
    const rec = await this.recordRejection(
      { ...entry, humanName },
      { clientOpId: entry.clientOpId, status: 'rejected', reason },
    );
    await getLocalDb().outbox.delete(entry.clientOpId);
    return rec;
  }

  /**
   * Put back a row a reverted switch merged into its stack source: a copy of
   * the source in its recorded state, unconfirmed until the re-pull returns the
   * server's row. A row deleted on the server meanwhile stays deleted.
   */
  private async restoreMergedItem(
    id: string,
    sourceId: string | undefined,
    before: InventorySwitchState,
  ): Promise<boolean> {
    if (sourceId === undefined) return false;
    const db = getLocalDb();
    const source = await db.characterInventory.get(sourceId);
    if (!source || (await db.tombstones.get(['character_inventory', id]))) return false;
    await db.characterInventory.put({
      ...source,
      ...before,
      // The schema requires a removed row's quantity.
      quantity: before.quantity ?? 0,
      id,
      splitFromId: sourceId,
      revision: -1,
    });
    return true;
  }

  /**
   * Undo a refused group gear create or transfer, both sides at once. A
   * refused add or give removes the speculative entry and withdraws the
   * queued work built on it (a withdrawn take's items go too); a give also
   * returns its items to the character. A refused take removes the items it
   * created, with the queued work on them, and restores the entry. A
   * transfer then re-pulls inventory and group gear from the start, since
   * the server's rows may have moved on (the usual cause of a refusal).
   */
  private async revertGroupGear(op: OutboxEntry): Promise<void> {
    const db = getLocalDb();
    await db.transaction('rw', ALL_STORE_NAMES, async () => {
      if (op.command === 'create') {
        const built = (await db.outbox.where('entityId').equals(op.entityId).toArray()).filter(
          (entry) =>
            entry.clientOpId !== op.clientOpId &&
            ['pending', 'in_flight', 'transient_retry'].includes(entry.status),
        );
        for (const entry of built)
          if (isGroupGearTake(entry))
            await this.removeCreatedItems(entry.localGroupGearUndo?.createdInventoryIds ?? []);
        await db.outbox.bulkDelete(built.map((entry) => entry.clientOpId));
        await db.campaignSharedItems.delete(op.entityId);
        if (isGroupGearGive(op)) await this.restoreGivenItems(op);
      } else {
        await this.removeCreatedItems(op.localGroupGearUndo?.createdInventoryIds ?? []);
        await this.restoreTakenEntry(op);
      }
      if (isGroupGearTransfer(op))
        await db.syncCursors.bulkDelete(['character_inventory', 'campaign_shared_item']);
    });
  }

  /**
   * Remove the inventory items a refused take or loadout switch created, and
   * the queued work on them.
   */
  private async removeCreatedItems(createdIds: readonly string[]): Promise<void> {
    if (createdIds.length === 0) return;
    const db = getLocalDb();
    const queued = await db.outbox
      .where('status')
      .anyOf(['pending', 'in_flight', 'transient_retry'])
      .filter((entry) => entry.entityClass === 'character_inventory')
      .toArray();
    const removed = new Set(createdIds);
    // Items added to a removed container since leave with it; existing items
    // moved into it go back where they were.
    let containers = [...removed];
    while (containers.length > 0) {
      const inside = await db.characterInventory.where('parentId').anyOf(containers).toArray();
      containers = [];
      for (const item of inside) {
        if (removed.has(item.id)) continue;
        const move = queued.find(
          (entry) =>
            entry.entityId === item.id &&
            entry.command === 'patch' &&
            entry.fieldPath === 'parentId' &&
            typeof entry.attemptedValue === 'string' &&
            removed.has(entry.attemptedValue),
        );
        const created = queued.some(
          (entry) => entry.entityId === item.id && entry.command === 'create',
        );
        if (move && !created) {
          await db.characterInventory.update(item.id, {
            parentId: (move.prevValue as string | null | undefined) ?? null,
          });
          await db.outbox.delete(move.clientOpId);
          continue;
        }
        removed.add(item.id);
        containers.push(item.id);
      }
    }
    await db.characterInventory.bulkDelete([...removed]);
    await db.outbox.bulkDelete(
      queued.filter((entry) => removed.has(entry.entityId)).map((entry) => entry.clientOpId),
    );
  }

  /**
   * Return a refused give's items to the character. A newer queued edit of a
   * split stack keeps its value and inherits the restored rollback baseline;
   * an item deleted on the server meanwhile stays deleted.
   */
  private async restoreGivenItems(give: OutboxEntry): Promise<void> {
    const db = getLocalDb();
    const newer = await db.outbox
      .where('status')
      .anyOf(['pending', 'in_flight', 'transient_retry'])
      .filter(
        (entry) =>
          entry.entityClass === 'character_inventory' && entry.enqueuedAt > give.enqueuedAt,
      )
      .toArray();
    for (const { before, after } of give.localGroupGearUndo?.inventory ?? []) {
      const tombstone = await db.tombstones.get(['character_inventory', before.id]);
      if (tombstone && tombstone.revision >= before.revision) continue;
      const current = await db.characterInventory.get(before.id);
      if (!after) {
        if (!current) await db.characterInventory.put(before);
        continue;
      }
      const edits = newer.filter((entry) => entry.entityId === before.id);
      const restored: Partial<LocalCharacterInventory> = {};
      for (const key of Object.keys(after) as (keyof typeof after)[]) {
        for (const edit of edits) {
          const baseline = asRecord(edit.prevValue);
          if (edit.fieldPath === key && fieldValuesEqual(edit.prevValue, after[key]))
            await db.outbox.update(edit.clientOpId, { prevValue: before[key] });
          else if (!edit.fieldPath && baseline && fieldValuesEqual(baseline[key], after[key]))
            await db.outbox.update(edit.clientOpId, {
              prevValue: { ...baseline, [key]: before[key] },
            });
        }
        if (!edits.some((edit) => patchKeys(edit).includes(key))) restored[key] = before[key];
      }
      if (current && Object.keys(restored).length > 0)
        await db.characterInventory.update(before.id, restored);
    }
  }

  /**
   * Put back the entry a refused take changed. Later queued edits and takes
   * of it were made on the remaining stack: they replay onto the restored
   * entry, each inheriting the restored rollback baseline. An entry deleted
   * on the server meanwhile stays deleted.
   */
  private async restoreTakenEntry(take: OutboxEntry): Promise<void> {
    const db = getLocalDb();
    const prior = take.prevValue as LocalCampaignSharedItem | undefined;
    if (!prior) return;
    const tombstone = await db.tombstones.get(['campaign_shared_item', take.entityId]);
    if (tombstone && tombstone.revision >= prior.revision) return;
    const later = (await db.outbox.where('entityId').equals(take.entityId).toArray())
      .filter(
        (entry) =>
          entry.enqueuedAt > take.enqueuedAt &&
          ['pending', 'in_flight', 'transient_retry'].includes(entry.status),
      )
      .sort((a, b) => a.enqueuedAt.localeCompare(b.enqueuedAt));
    let entry: LocalCampaignSharedItem = { ...prior };
    for (const op of later) {
      if (isGroupGearTake(op)) {
        await db.outbox.update(op.clientOpId, { prevValue: entry });
        entry = {
          ...entry,
          quantity: entry.quantity - Number(asRecord(op.attemptedValue)?.quantity),
        };
      } else if (op.command === 'patch' && op.fieldPath) {
        if (op.fieldPath === 'quantity')
          await db.outbox.update(op.clientOpId, { prevValue: entry.quantity });
        entry = { ...entry, [op.fieldPath]: op.attemptedValue };
      }
    }
    if (later.some((op) => op.command === 'delete')) return;
    if (entry.quantity >= 1) await db.campaignSharedItems.put(entry);
    else await db.campaignSharedItems.delete(entry.id);
  }

  /**
   * Undo a rejected whole-entry patch (S13). Mirrors the field-patch branch
   * of `revertLocal`: a newer queued edit of the same entry keeps its value
   * and inherits the server-confirmed baseline; otherwise the changed keys
   * return to the server's `latestEntity` or to the pre-edit row.
   */
  private async revertEntityPatch(
    op: OutboxEntry,
    outcome: OperationOutcome,
  ): Promise<{ preservedValue: unknown } | undefined> {
    const db = getLocalDb();
    return db.transaction('rw', ALL_STORE_NAMES, async () => {
      const newer = await db.outbox
        .where('coalesceKey')
        .equals(coalesceKey(op.entityId, undefined))
        .filter(
          (candidate) =>
            candidate.clientOpId !== op.clientOpId &&
            candidate.entityClass === op.entityClass &&
            isEntityPatch(candidate) &&
            (candidate.status === 'pending' ||
              candidate.status === 'transient_retry' ||
              candidate.status === 'in_flight'),
        )
        .first();
      const latest = asRecord(outcome.latestEntity);
      const previous = asRecord(op.prevValue) ?? {};
      await db.outbox.delete(op.clientOpId);
      const pending = (await db.outbox.where('entityId').equals(op.entityId).toArray()).filter(
        (candidate) => unsettledPatch(candidate) && patchesOverlap(op, candidate),
      );
      const baseline = latest ?? previous;
      const keys = entityPatchKeys(op);
      const build = await rebasePendingBuild(
        op,
        Object.fromEntries(keys.map((key) => [key, baseline[key]])),
        pending,
      );
      for (const candidate of pending) {
        if (candidate.fieldPath !== undefined && build.has(candidate.fieldPath)) continue;
        const prevValue =
          candidate.fieldPath !== undefined
            ? baseline[candidate.fieldPath]
            : {
                ...asRecord(candidate.prevValue),
                ...Object.fromEntries(
                  keys
                    .filter((key) => !build.has(key) && patchKeys(candidate).includes(key))
                    .map((key) => [key, baseline[key]]),
                ),
              };
        await db.outbox.update(candidate.clientOpId, {
          prevValue,
          ...(typeof latest?.revision === 'number' ? { baseRevision: latest.revision } : {}),
        });
      }
      if (latest) {
        await this.applyServerRow(op.entityClass, latest, { ignoreOutboxConflict: false });
      } else {
        const protectedKeys = new Set(pending.flatMap(patchKeys));
        const restored = Object.fromEntries(
          keys
            .filter((key) => !build.has(key) && !protectedKeys.has(key))
            .map((key) => [key, previous[key]]),
        );
        await updateSyncEntity(op.entityClass, op.entityId, {
          ...restored,
          updatedAt: new Date().toISOString(),
        });
      }
      return newer ? { preservedValue: newer.attemptedValue } : undefined;
    });
  }

  /**
   * `stale_base` for a whole-entry patch: when the server has not changed
   * any key this edit owns since its baseline, resend it against the new
   * revision (or refresh a newer queued edit). Returns false when a patched
   * key moved underneath us, which is a real conflict and must roll back.
   */
  private async requeueStaleEntityPatch(
    op: OutboxEntry,
    outcome: OperationOutcome,
  ): Promise<boolean> {
    const latest = asRecord(outcome.latestEntity);
    const previous = asRecord(op.prevValue);
    const body = asRecord(op.attemptedValue);
    const newRevision = typeof latest?.revision === 'number' ? latest.revision : undefined;
    if (!latest || !previous || !body || newRevision === undefined || !op.parentId) return false;
    const settled = op.localSettledPrev ?? {};
    if (
      !entityPatchKeys(op).every(
        (key) =>
          fieldValuesEqual(latest[key], previous[key]) ||
          // Already what this edit wants: its own lost acknowledgement.
          fieldValuesEqual(latest[key], body[key]) ||
          (Object.hasOwn(settled, key) && fieldValuesEqual(latest[key], settled[key])),
      )
    )
      return false;
    if (
      !isLibraryEntityClass(op.entityClass) &&
      op.entityClass !== 'character_trait' &&
      op.entityClass !== 'character_inventory'
    )
      return false;
    const entityClass = op.entityClass;
    const campaignId = op.parentId;
    const db = getLocalDb();
    await db.transaction('rw', ALL_STORE_NAMES, async () => {
      await this.stampRevision(entityClass, op.entityId, newRevision);
      if (op.entityClass === 'campaign_library_maneuver' || (await this.plannedOnByLater(op))) {
        // Dependents may be pinned to this edit: retry it in its place.
        await db.outbox.update(op.clientOpId, {
          baseRevision: newRevision,
          prevValue: latest,
          status: 'pending',
          deliveryUncertain: false,
          nextEarliestAttemptAt: undefined,
        });
        return;
      }
      await db.outbox.delete(op.clientOpId);
      await appendSyncLog({
        direction: 'push',
        result: 'requeued',
        entityClass,
        entityId: op.entityId,
        parentId: op.parentId,
        command: op.command,
        humanName: op.humanName,
        batchId: op.batchId,
        request: operationRequest(op),
        details: { serverReason: outcome.reason, newRevision },
      });
      const [newer] = (
        await db.outbox
          .where('coalesceKey')
          .equals(coalesceKey(op.entityId, undefined))
          .filter(
            (row) =>
              isEntityPatch(row) && (row.status === 'pending' || row.status === 'transient_retry'),
          )
          .toArray()
      ).sort((a, b) => a.enqueuedAt.localeCompare(b.enqueuedAt));
      if (newer) {
        // The queued edit takes over this one, including fields it did not name.
        await db.outbox.update(newer.clientOpId, {
          baseRevision: newRevision,
          prevValue: latest,
          attemptedValue: { ...body, ...asRecord(newer.attemptedValue) },
        });
      } else {
        await enqueueEntityPatch({
          entityClass,
          entityId: op.entityId,
          ...(isLibraryEntityClass(entityClass) ? { campaignId } : { characterId: campaignId }),
          attemptedValue: body,
          prevValue: latest,
          baseRevision: newRevision,
          humanName: op.humanName,
          batchId: op.batchId,
        });
      }
    });
    return true;
  }

  /**
   * An unsettled loadout switch or build application was planned on the result
   * of `op`, so a retry of `op` must keep its place ahead of it.
   */
  private async plannedOnByLater(op: OutboxEntry): Promise<boolean> {
    const later = await getLocalDb()
      .outbox.where('status')
      .anyOf(['pending', 'in_flight', 'transient_retry'])
      .filter((candidate) => switchPlannedOn(candidate, op) || buildPlannedOn(candidate, op))
      .first();
    return later !== undefined;
  }

  private async rollbackLocally(op: OutboxEntry, outcome: OperationOutcome): Promise<void> {
    const db = getLocalDb();
    // Reconciliation and the durable notice commit together. A storage failure
    // leaves the optimistic row and operation intact for recovery/replay.
    const result = await db.transaction('rw', ALL_STORE_NAMES, async () => {
      if (isManeuverPatch(op) && !(await db.outbox.get(op.clientOpId))) return undefined;
      if (op.fieldPath === 'portraitAssetId' || op.fieldPath === 'coverAssetId')
        await db.mediaUploads
          .filter(
            (u) =>
              u.id === op.localMediaUploadId ||
              (u.assetId === op.attemptedValue && u.targetId === op.entityId),
          )
          .modify({ state: 'failed', reason: outcome.reason ?? 'Image attachment rejected' });
      const unavailableDefinition =
        outcome.maneuverFailure === 'definition_unavailable' ? maneuverDefinitionId(op) : undefined;
      let purged: RejectionRecord[] = [];
      if (unavailableDefinition) {
        const campaignId = op.localManeuver?.scope.campaignId ?? null;
        purged = await this.recordManeuverPurges(
          await redactManeuverDefinitions(new Set([unavailableDefinition]), undefined, op),
          MANEUVER_DEFINITION_CHANGED,
        );
        await db.campaignLibraryManeuvers.delete(unavailableDefinition);
        await applyLibraryDraftAccess(new Map([[unavailableDefinition, campaignId]]), new Set());
        await db.syncCursors.bulkDelete(['character_combat', 'campaign_library_maneuver']);
      }
      const preserved = await this.revertLocal(op, outcome);
      const rec = await this.recordRejection(op, outcome);
      if (!isBuildApply(op)) await db.outbox.delete(op.clientOpId);
      return { preserved, rec, purged };
    });
    if (!result) return;
    const { preserved, rec, purged } = result;
    notifyRejection(rec);
    notifyManeuverPurges(purged);
    syncStateStore.setError(
      `Couldn't sync ${op.humanName ?? op.entityClass} — ${outcome.reason ?? 'sync rejected'}`,
    );
    for (const key of rollbackFlashKeys(op))
      flashBus.emit({
        key,
        reason: outcome.reason ?? 'sync rejected',
        ...(isManeuverPatch(op) ? { operationId: op.clientOpId } : {}),
      });
    await appendSyncLog({
      direction: 'push',
      result: 'rolled_back',
      entityClass: op.entityClass,
      entityId: op.entityId,
      parentId: op.parentId,
      command: op.command,
      fieldPath: op.fieldPath,
      humanName: op.humanName,
      batchId: op.batchId,
      request: operationRequest(op),
      reason: outcome.reason ?? 'sync rejected',
      // Before/after describe the LOCAL ROW's movement, and a rollback
      // moves it the other way: away from the value the server refused,
      // back to whatever was restored. Recording the refused value as
      // "After" would show the user the rejected edit as their final
      // state and the restored one as discarded -- backwards.
      ...(preserved
        ? {
            previousValue: snapshotValue(preserved.preservedValue),
            newValue: snapshotValue(preserved.preservedValue),
          }
        : rollbackSnapshot(op, outcome)),
      details: snapshotValue(maneuverDiagnosticOutcome(op, outcome)),
    });
    await db.outbox.delete(op.clientOpId);
  }

  /**
   * Terminal failure (server `suspended` outcome).  Unlike the old
   * behaviour -- which parked the op as `failed_permanent` and left
   * the optimistic local value silently diverged from the server
   * forever -- this reverts the local row so client and server
   * converge, then surfaces the failure as a persistent toast + flash
   * (AGENTS.md rule 2: a rollback is a UX event).  The op row is
   * deleted; the rejectionToasts record is the durable audit trail,
   * same as the rejected/conflict paths.
   */
  private async failPermanently(op: OutboxEntry, outcome: OperationOutcome): Promise<void> {
    const db = getLocalDb();
    const result = await db.transaction('rw', ALL_STORE_NAMES, async () => {
      if (isManeuverPatch(op) && !(await db.outbox.get(op.clientOpId))) return undefined;
      if (op.fieldPath === 'portraitAssetId' || op.fieldPath === 'coverAssetId')
        await db.mediaUploads
          .filter(
            (u) =>
              u.id === op.localMediaUploadId ||
              (u.assetId === op.attemptedValue && u.targetId === op.entityId),
          )
          .modify({ state: 'failed', reason: outcome.reason ?? 'Image attachment rejected' });
      const preserved = await this.revertLocal(op, outcome);
      const rec = await this.recordRejection(op, outcome);
      if (!isBuildApply(op)) await db.outbox.delete(op.clientOpId);
      return { preserved, rec };
    });
    if (!result) return;
    const { preserved, rec } = result;
    notifyRejection(rec);
    syncStateStore.setError(`Couldn't sync ${rec.humanName ?? op.entityClass} — ${rec.reason}`);
    for (const key of rollbackFlashKeys(op))
      flashBus.emit({
        key,
        reason: outcome.reason ?? 'sync failed',
        ...(isManeuverPatch(op) ? { operationId: op.clientOpId } : {}),
      });
    await appendSyncLog({
      direction: 'push',
      result: 'rolled_back',
      entityClass: op.entityClass,
      entityId: op.entityId,
      command: op.command,
      fieldPath: op.fieldPath,
      parentId: op.parentId,
      humanName: op.humanName,
      batchId: op.batchId,
      request: operationRequest(op),
      reason: rec.reason,
      ...(preserved
        ? {
            previousValue: snapshotValue(preserved.preservedValue),
            newValue: snapshotValue(preserved.preservedValue),
          }
        : rollbackSnapshot(op, outcome)),
      details: snapshotValue(maneuverDiagnosticOutcome(op, outcome)),
    });
    await db.outbox.delete(op.clientOpId);
  }

  private async recordRejection(
    op: OutboxEntry,
    outcome: OperationOutcome,
  ): Promise<RejectionRecord> {
    const db = getLocalDb();
    const status: RejectionRecord['status'] =
      outcome.status === 'suspended'
        ? 'failed_permanent'
        : outcome.status === 'unauthorized' || outcome.status === 'conflict'
          ? outcome.status
          : 'rejected';
    const rec: RejectionRecord = {
      id: op.clientOpId,
      clientOpId: op.clientOpId,
      userId: this.currentUserId ?? undefined,
      entityClass: op.entityClass,
      entityId: op.entityId,
      parentId: op.parentId,
      fieldPath: op.fieldPath,
      humanName: op.humanName,
      reason: outcome.reason ?? 'sync failed',
      status,
      createdAt: new Date().toISOString(),
    };
    if (isGroupGearTake(op)) {
      // The outbox always records the explicit quantity, even for a whole stack.
      const { characterId, quantity, location } = op.attemptedValue as NonNullable<
        RejectionRecord['takeReview']
      >;
      rec.takeReview = { characterId, quantity, location };
    }
    await db.rejectionToasts.put(rec);
    return rec;
  }

  private async applyCursorResponse(res: SyncCursorResponse): Promise<void> {
    const db = getLocalDb();
    if (!res.changes || res.changes.length === 0) {
      if (!res.accessible) {
        await this.persistCursors(res.nextCursor);
        return;
      }
      // A revision-only page can still prove that access was revoked.
      const rejections = await db.transaction(
        'rw',
        [
          db.characters,
          db.campaigns,
          db.characterCombat,
          db.campaignLibraryManeuvers,
          db.outbox,
          db.tombstones,
          db.syncCursors,
          db.rejectionToasts,
          db.workingDrafts,
          db.syncMeta,
        ],
        async () => {
          const rejected = await this.purgeObservedManeuverAccess(res.accessible);
          await this.persistCursors(res.nextCursor);
          return rejected;
        },
      );
      notifyManeuverPurges(rejections);
      return;
    }
    // Apply in a single transaction so observers see one atomic update.
    const stores = [
      db.characters,
      db.characterTraits,
      db.characterSkills,
      db.characterSpells,
      db.characterLanguages,
      db.characterTechniques,
      db.characterInventory,
      db.characterCombat,
      db.characterLoadouts,
      db.campaigns,
      ...LIBRARY_STORE_NAMES.map((name) => db[name]),
      db.campaignSharedItems,
      db.tombstones,
      db.syncCursors,
      db.outbox,
      db.workingDrafts,
      db.syncMeta,
      db.rejectionToasts,
    ];
    const pullLogEntries: NewSyncLogEntry[] = [];
    const rejections: RejectionRecord[] = [];
    await db.transaction('rw', stores, async () => {
      const revokedManeuvers = new Set<string>();
      let restoredManeuverVisibility = false;
      // Library entries this page hides (deleted, or Restricted from this
      // account) or delivers again; the last change for an id wins.
      const hiddenLibrary = new Map<string, string | null>();
      const deliveredLibrary = new Set<string>();
      for (const change of res.changes) {
        const before = await this.readLocalEntity(change.entityClass, change.entityId);
        const priorTombstone = await db.tombstones.get([change.entityClass, change.entityId]);
        const localRevision = before?.revision;
        const staleChange =
          (typeof localRevision === 'number' && localRevision > change.revision) ||
          (priorTombstone !== undefined &&
            priorTombstone.revision >= change.revision &&
            !(
              priorTombstone.redacted &&
              change.command !== 'delete' &&
              priorTombstone.revision === change.revision
            ));
        const library = isLibraryEntityClass(change.entityClass) && !staleChange;
        if (library) {
          hiddenLibrary.delete(change.entityId);
          deliveredLibrary.delete(change.entityId);
          revokedManeuvers.delete(change.entityId);
          if (change.entityClass === 'campaign_library_maneuver' && change.redacted)
            revokedManeuvers.add(change.entityId);
        }
        if (change.command === 'delete') {
          if (library) {
            const campaignId = before?.campaignId;
            hiddenLibrary.set(change.entityId, typeof campaignId === 'string' ? campaignId : null);
          }
          if (!staleChange) {
            await this.deleteLocal(change.entityClass, change.entityId);
            await db.tombstones.put({
              entityClass: change.entityClass,
              entityId: change.entityId,
              revision: change.revision,
              deletedAt: change.deletedAt ?? new Date().toISOString(),
              ...(change.redacted ? { redacted: change.redacted } : {}),
            });
          }
        } else if (!staleChange && change.data && typeof change.data === 'object') {
          if (library) deliveredLibrary.add(change.entityId);
          if (change.entityClass === 'campaign_library_maneuver' && priorTombstone?.redacted)
            restoredManeuverVisibility = true;
          await this.applyServerRow(change.entityClass, change.data as Record<string, unknown>, {
            known: { entityId: change.entityId, row: before, tombstone: priorTombstone },
          });
        }
        const after = await this.readLocalEntity(change.entityClass, change.entityId);
        pullLogEntries.push(pullLogEntry(change, before, after));
      }
      // Same transaction: a failure leaves the cursor unadvanced for a retry.
      await applyLibraryDraftAccess(hiddenLibrary, deliveredLibrary);
      rejections.push(
        ...(await this.recordManeuverPurges(
          await redactManeuverDefinitions(revokedManeuvers),
          MANEUVER_DEFINITION_CHANGED,
        )),
      );
      rejections.push(...(await this.purgeObservedManeuverAccess(res.accessible)));
      await this.persistCursors(res.nextCursor);
      // The combat row may have been delivered before renewed library
      // visibility cleared the tombstone. Re-read it with the new witness.
      if (restoredManeuverVisibility) await db.syncCursors.delete('character_combat');
    });
    notifyManeuverPurges(rejections);
    await appendSyncLogEntries(pullLogEntries);
  }

  private async recordManeuverPurges(
    ops: readonly OutboxEntry[],
    reason: string,
  ): Promise<RejectionRecord[]> {
    const rejections: RejectionRecord[] = [];
    for (const op of ops)
      rejections.push(
        await this.recordRejection(op, {
          clientOpId: op.clientOpId,
          status: 'unauthorized',
          reason,
        }),
      );
    return rejections;
  }

  /** Privacy changes are effective on the page which proves them, even if a later page fails. */
  private async purgeObservedManeuverAccess(
    accessible: SyncCursorResponse['accessible'],
  ): Promise<RejectionRecord[]> {
    if (!accessible || !this.currentUserId) return [];
    const db = getLocalDb();
    const [combatIds, campaigns] = await Promise.all([
      db.characterCombat
        .filter((row) => row.maneuver !== null || row.maneuverSelection != null)
        .primaryKeys(),
      db.campaigns.toArray(),
    ]);
    const characters = (await db.characters.bulkGet(combatIds)).filter((row) => row !== undefined);
    const characterIds = new Set(accessible.characterIds);
    const campaignIds = new Set(accessible.campaignIds);
    const minimal = characterIdsToMinimize({ viewerId: this.currentUserId, characters, campaigns });
    const lostCampaigns = new Set(
      campaigns
        .filter((campaign) => campaign.revision >= 0 && !campaignIds.has(campaign.id))
        .map((campaign) => campaign.id),
    );
    const owners = new Map(campaigns.map((campaign) => [campaign.id, campaign.ownerId]));
    const unavailable = await db.campaignLibraryManeuvers
      .filter(
        (row) =>
          lostCampaigns.has(row.campaignId) ||
          (row.restricted === true &&
            owners.has(row.campaignId) &&
            owners.get(row.campaignId) !== this.currentUserId),
      )
      .toArray();
    const removed = new Set(unavailable.map((row) => row.id));
    const purged = await redactManeuverDefinitions(removed, lostCampaigns);
    if (removed.size) {
      await applyLibraryDraftAccess(
        new Map(unavailable.map((row) => [row.id, row.campaignId])),
        new Set(),
      );
      await db.campaignLibraryManeuvers.bulkDelete([...removed]);
      await db.tombstones.bulkPut(
        unavailable.map<TombstoneRow>((row) => ({
          entityClass: 'campaign_library_maneuver',
          entityId: row.id,
          revision: row.revision,
          deletedAt: new Date().toISOString(),
          redacted: true,
        })),
      );
    }
    for (const character of characters) {
      if (
        minimal.has(character.id) ||
        (character.revision >= 0 && !characterIds.has(character.id))
      ) {
        purged.push(
          ...(await clearManeuversForCharacter(character.id, undefined, withheldManeuver)),
        );
      }
    }
    return this.recordManeuverPurges(purged, MANEUVER_ACCESS_LOST);
  }

  private async persistCursors(
    next: Partial<Record<EntityClass, number>> | undefined,
  ): Promise<void> {
    if (!next) return;
    const db = getLocalDb();
    for (const [entityClass, revision] of Object.entries(next)) {
      if (typeof revision !== 'number') continue;
      await db.syncCursors.put({ entityClass: entityClass as EntityClass, revision });
    }
  }

  private async readCursors(): Promise<Array<{ entityClass: EntityClass; sinceRevision: number }>> {
    const db = getLocalDb();
    const existing = await db.syncCursors.toArray();
    const lookup = new Map(existing.map((c) => [c.entityClass, c.revision]));
    return ALL_ENTITY_CLASSES.map((entityClass) => ({
      entityClass,
      sinceRevision: lookup.get(entityClass) ?? 0,
    }));
  }

  private async hasNewlyOwnedCampaign(changes: SyncCursorResponse['changes']): Promise<boolean> {
    if (!this.currentUserId) return false;
    const db = getLocalDb();
    for (const change of changes) {
      if (change.entityClass !== 'campaign' || change.command === 'delete') continue;
      const data = change.data;
      if (!data || typeof data !== 'object' || !('ownerId' in data)) continue;
      if (data.ownerId !== this.currentUserId) continue;
      const previous = await db.campaigns.get(change.entityId);
      if (previous && previous.ownerId !== this.currentUserId) return true;
    }
    return false;
  }

  private async resetCursorsForAccessExpansion(
    accessible: SyncCursorResponse['accessible'],
  ): Promise<boolean> {
    if (!accessible || !this.currentUserId) return false;
    const db = getLocalDb();
    const key = `accessible:${this.currentUserId}`;
    return db.transaction('rw', [db.syncMeta, db.syncCursors], async () => {
      const previous = await db.syncMeta.get(key);
      const prior = previous?.value as
        | { characterIds?: unknown; campaignIds?: unknown }
        | undefined;
      const priorCharacters = new Set(
        Array.isArray(prior?.characterIds)
          ? prior.characterIds.filter((id): id is string => typeof id === 'string')
          : [],
      );
      const priorCampaigns = new Set(
        Array.isArray(prior?.campaignIds)
          ? prior.campaignIds.filter((id): id is string => typeof id === 'string')
          : [],
      );
      const hasExistingCursor = (await db.syncCursors.count()) > 0;
      const firstObservationNeedsBackfill = previous === undefined && hasExistingCursor;
      const expanded =
        firstObservationNeedsBackfill ||
        (previous !== undefined &&
          (accessible.characterIds.some((id) => !priorCharacters.has(id)) ||
            accessible.campaignIds.some((id) => !priorCampaigns.has(id))));
      await db.syncMeta.put({
        key,
        value: {
          characterIds: [...accessible.characterIds].sort(),
          campaignIds: [...accessible.campaignIds].sort(),
          observedAt: new Date().toISOString(),
        },
      });
      if (expanded) await db.syncCursors.clear();
      return expanded;
    });
  }

  private async stampRevision(
    entityClass: EntityClass,
    entityId: string,
    revision: number,
  ): Promise<void> {
    await stampSyncEntityRevision(entityClass, entityId, revision);
  }

  private async revertField(
    entityClass: EntityClass,
    entityId: string,
    fieldPath: string,
    prevValue: unknown,
  ): Promise<void> {
    await updateSyncEntity(entityClass, entityId, {
      [fieldPath]: prevValue,
      updatedAt: new Date().toISOString(),
    });
  }

  private async deleteLocal(entityClass: EntityClass, entityId: string): Promise<void> {
    await syncEntityTable(entityClass)?.delete(entityId);
  }

  /** Read the row that a cursor change is about, for an applied before/after journal snapshot. */
  private async readLocalEntity(
    entityClass: EntityClass,
    entityId: string,
  ): Promise<Record<string, unknown> | undefined> {
    return readSyncEntity(entityClass, entityId);
  }

  private async discardSpeculativeCreate(op: OutboxEntry): Promise<void> {
    if (op.entityClass === 'campaign_shared_item') return this.revertGroupGear(op);
    if (isBuildApply(op)) return runWithLock(CURSOR_LOCK, () => this.revertBuild(op));
    const db = getLocalDb();
    const relatedEntityIds = new Set([op.entityId]);
    if (op.entityClass === 'character_inventory') {
      let parents = [op.entityId];
      while (parents.length > 0) {
        const children = await db.characterInventory.where('parentId').anyOf(parents).toArray();
        parents = children.map((child) => child.id).filter((id) => !relatedEntityIds.has(id));
        for (const id of parents) relatedEntityIds.add(id);
      }
    }
    const candidateOps = await db.outbox
      .filter(
        (candidate) =>
          relatedEntityIds.has(candidate.entityId) ||
          (op.entityClass === 'character' && candidate.parentId === op.entityId),
      )
      .toArray();

    let speculativeInventoryIds: Set<string> | undefined;
    if (op.entityClass === 'character') {
      await db.characterTraits.where('characterId').equals(op.entityId).delete();
      await db.characterSkills.where('characterId').equals(op.entityId).delete();
      await db.characterSpells.where('characterId').equals(op.entityId).delete();
      await db.characterLanguages.where('characterId').equals(op.entityId).delete();
      await db.characterTechniques.where('characterId').equals(op.entityId).delete();
      await db.characterInventory.where('characterId').equals(op.entityId).delete();
      await db.characterLoadouts.where('characterId').equals(op.entityId).delete();
      await db.characterCombat.delete(op.entityId);
      await db.characterBuildReceipts.where('characterId').equals(op.entityId).delete();
    } else if (op.entityClass === 'character_inventory') {
      speculativeInventoryIds = new Set(
        candidateOps
          .filter((candidate) => candidate.command === 'create')
          .map((candidate) => candidate.entityId),
      );
      speculativeInventoryIds.add(op.entityId);

      for (const candidate of candidateOps) {
        if (
          !speculativeInventoryIds.has(candidate.entityId) &&
          candidate.command === 'patch' &&
          candidate.fieldPath === 'parentId'
        ) {
          await this.revertField(
            candidate.entityClass,
            candidate.entityId,
            candidate.fieldPath,
            candidate.prevValue,
          );
        }
      }
      await db.characterInventory.bulkDelete([...speculativeInventoryIds]);
    } else {
      await this.deleteLocal(op.entityClass, op.entityId);
    }
    if (op.entityClass === 'character') await this.deleteLocal(op.entityClass, op.entityId);
    const discardedOpIds = candidateOps
      .filter(
        (candidate) =>
          op.entityClass !== 'character_inventory' ||
          speculativeInventoryIds?.has(candidate.entityId) ||
          candidate.fieldPath === 'parentId' ||
          candidate.entityId === op.entityId,
      )
      .map((candidate) => candidate.clientOpId);
    await db.outbox.bulkDelete(discardedOpIds);
  }

  private async restoreInventoryPromotions(op: OutboxEntry): Promise<void> {
    const db = getLocalDb();
    for (const undo of localInventoryPromotionUndo.parse(op.localInventoryPromotionUndo ?? [])) {
      // Compose undo through later optimistic deletes/edits. The affected
      // child may no longer exist locally, but its recovery baseline must
      // still point to the original container if both deletes are rejected.
      const unsettled = await db.outbox
        .filter(
          (entry) =>
            entry.clientOpId !== op.clientOpId &&
            entry.entityClass === 'character_inventory' &&
            ['pending', 'in_flight', 'transient_retry'].includes(entry.status),
        )
        .toArray();
      for (const entry of unsettled) {
        const previous = asRecord(entry.prevValue);
        let changed = false;
        const nextPrevious = previous ? { ...previous } : undefined;
        let nextPrimitive = entry.prevValue;
        const nextUndo = structuredClone(entry.localInventoryPromotionUndo);
        for (const key of Object.keys(undo.after) as (keyof typeof undo.after)[]) {
          if (entry.entityId === undo.id) {
            if (entry.fieldPath === key && entry.prevValue === undo.after[key]) {
              nextPrimitive = undo.before[key];
              changed = true;
            } else if (!entry.fieldPath && nextPrevious && nextPrevious[key] === undo.after[key]) {
              nextPrevious[key] = undo.before[key];
              changed = true;
            }
          }
          for (const later of nextUndo ?? []) {
            if (later.id === undo.id && later.before[key] === undo.after[key]) {
              // Restore only the baseline, preserving the later promotion.
              Object.assign(later.before, { [key]: undo.before[key] });
              changed = true;
            }
          }
        }
        if (changed)
          await db.outbox.update(entry.clientOpId, {
            prevValue: entry.fieldPath ? nextPrimitive : (nextPrevious ?? entry.prevValue),
            ...(nextUndo
              ? { localInventoryPromotionUndo: localInventoryPromotionUndo.parse(nextUndo) }
              : {}),
          });
      }
      const current = await db.characterInventory.get(undo.id);
      if (!current) continue;
      const dirty = await db.outbox
        .where('entityId')
        .equals(undo.id)
        .filter((entry) => ['pending', 'in_flight', 'transient_retry'].includes(entry.status))
        .toArray();
      const patch: Record<string, unknown> = {};
      for (const key of Object.keys(undo.after) as (keyof typeof undo.after)[]) {
        if (dirty.some((entry) => patchKeys(entry).includes(key))) continue;
        if (current[key] === undo.after[key]) patch[key] = undo.before[key];
      }
      if (Object.keys(patch).length) {
        await db.characterInventory.update(undo.id, patch);
        flashBus.emit({
          key: makeFlashKey('character_inventory', undo.id, 'entry'),
          reason: 'Container deletion reverted; contents location restored',
        });
      }
    }
  }

  private async reinsertLocal(entityClass: EntityClass, prevValue: unknown): Promise<void> {
    if (!prevValue || typeof prevValue !== 'object') return;
    await this.applyServerRow(entityClass, prevValue as Record<string, unknown>, {
      ignoreOutboxConflict: true,
    });
  }

  /**
   * Write a server-shaped row into the appropriate Dexie store.  Skips
   * fields that have a pending/in_flight/transient_retry outbox op for
   * that (entityId, fieldPath) -- the local user intent always wins until
   * the server formally rejects it.  transient_retry ops are included
   * because they represent unconfirmed intent: the server may not have
   * applied them yet, and an immediate cursor pull must not silently
   * overwrite those fields with the pre-retry server value.
   */
  private async applyServerRow(
    entityClass: EntityClass,
    row: Record<string, unknown>,
    opts: ServerRowOptions,
  ): Promise<void> {
    const db = getLocalDb();
    await db.transaction(
      'rw',
      [
        db.outbox,
        db.characters,
        db.campaigns,
        db.characterCombat,
        db.characterLoadouts,
        db.tombstones,
        ...campaignTransferStores(),
        ...LIBRARY_STORE_NAMES.map((name) => db[name]),
        db.campaignSharedItems,
      ],
      () => this.mergeServerRow(entityClass, row, opts),
    );
  }

  private async incomingManeuverProjection(
    row: Record<string, unknown>,
    character: LocalCharacter | undefined,
  ) {
    const candidate = maneuverProjection(row);
    const bound = selectionScope(candidate.maneuverSelection);
    if (bound && character && !sameManeuverScope(bound, maneuverScope(character)))
      return withheldManeuver;
    if (candidate.maneuverSelection?.kind === 'campaign') {
      const tombstone = await getLocalDb().tombstones.get([
        'campaign_library_maneuver',
        candidate.maneuverSelection.definitionId,
      ]);
      if (tombstone?.redacted) return withheldManeuver;
    }
    return candidate;
  }

  private async mergeServerRow(
    entityClass: EntityClass,
    row: Record<string, unknown>,
    opts: ServerRowOptions,
  ): Promise<void> {
    const db = getLocalDb();
    const id =
      entityClass === 'character_combat'
        ? (row.characterId as string | undefined)
        : (row.id as string | undefined);
    if (!id) return;
    // A cursor page already read this row and its tombstone in the same
    // transaction; reuse them instead of reading each twice more.
    const known = opts.known?.entityId === id ? opts.known : undefined;
    const existingRow = known ? known.row : await this.readLocalEntity(entityClass, id);
    const incomingRevision = row.revision;
    const tombstone = known ? known.tombstone : await db.tombstones.get([entityClass, id]);
    if (
      typeof incomingRevision === 'number' &&
      ((typeof existingRow?.revision === 'number' && incomingRevision < existingRow.revision) ||
        (tombstone !== undefined &&
          (incomingRevision < tombstone.revision ||
            (incomingRevision === tombstone.revision && !tombstone.redacted))))
    ) {
      return;
    }
    if (
      tombstone !== undefined &&
      typeof incomingRevision === 'number' &&
      (incomingRevision > tombstone.revision ||
        (incomingRevision === tombstone.revision && tombstone.redacted))
    ) {
      await db.tombstones.delete([entityClass, id]);
    }
    let merged: Record<string, unknown> = { ...row };
    let maneuverProtected = false;
    if (!opts.ignoreOutboxConflict) {
      // `entityId` is indexed on the outbox (Dexie v3).  Do NOT wrap
      // this in a swallowing catch: if the query ever breaks again the
      // pull must fail loudly rather than silently clobbering pending
      // local edits (that exact bug shipped once — the index was
      // missing, Dexie threw SchemaError, and a `.catch(() => [])`
      // turned rule S4 into a no-op).
      const dirty = await db.outbox
        .where('entityId')
        .equals(id)
        .and(
          (o) =>
            o.entityClass === entityClass &&
            (o.status === 'pending' || o.status === 'in_flight' || o.status === 'transient_retry'),
        )
        .toArray();
      // A queued whole-entity delete has already removed the local row.
      // Do not let a bootstrap/from-zero cursor pull resurrect it before
      // the delete is acknowledged or rejected. Field-level protection
      // below is insufficient because delete operations have no fieldPath.
      if (dirty.some((op) => op.command === 'delete' && !op.fieldPath)) return;
      if (entityClass === 'character_combat') maneuverProtected = dirty.some(isManeuverPatch);
      if (entityClass === 'character' && dirty.some((op) => op.fieldPath === 'campaignId')) {
        const { maneuverAssignment: _optimisticAssignment, ...other } = merged;
        merged = other;
      }
      for (const op of dirty) {
        if (op.fieldPath && op.fieldPath in merged) {
          // Caller had a pending edit on this field; keep the local
          // value, drop the server's.
          delete merged[op.fieldPath];
        }
        // A whole-entry patch owns every key of its body (S13).
        for (const key of entityPatchKeys(op)) delete merged[key];
      }
      // An unsettled take owns its entry's quantity and keeps a wholly taken
      // entry removed until it settles.
      if (dirty.some(isGroupGearTake)) {
        if (!existingRow) return;
        Reflect.deleteProperty(merged, 'quantity');
      }
      // An unsettled build owns the fields it wrote and keeps removals removed.
      if (!(await protectPendingBuild(entityClass, id, merged, row.characterId))) return;
    }
    if (!opts.ignoreOutboxConflict && entityClass === 'character_inventory') {
      const deletes = await db.outbox
        .filter(
          (op) =>
            op.entityClass === 'character_inventory' &&
            op.command === 'delete' &&
            ['pending', 'in_flight', 'transient_retry'].includes(op.status) &&
            op.localInventoryPromotionUndo?.some((undo) => undo.id === id) === true,
        )
        .toArray();
      for (const op of deletes) {
        const undo = localInventoryPromotionUndo
          .parse(op.localInventoryPromotionUndo ?? [])
          .find((entry) => entry.id === id);
        if (undo) for (const key of Object.keys(undo.after)) delete merged[key];
      }
      // An unsettled loadout switch owns its items' switch fields (location,
      // equipped and a recorded quantity), exactly as a field patch owns its
      // field (S4), and keeps rows it merged into their stack source removed.
      if (typeof row.characterId === 'string') {
        const switches = await db.outbox
          .where('entityId')
          .equals(row.characterId)
          .filter(
            (op) =>
              isEquipmentSwitchOp(op) &&
              ['pending', 'in_flight', 'transient_retry'].includes(op.status),
          )
          .toArray();
        for (const op of switches) {
          const change = equipmentSwitch
            .safeParse(op.attemptedValue)
            .data?.changes.find((entry) => entry.itemId.toLowerCase() === id.toLowerCase());
          if (!change) continue;
          if (change.after === null) return;
          for (const key of Object.keys(change.after)) delete merged[key];
        }
      }
      // An unsettled give keeps the items it moved out removed and owns the
      // quantity it left of a split stack.
      const gives = await db.outbox
        .where('status')
        .anyOf(['pending', 'in_flight', 'transient_retry'])
        .filter(isGroupGearGive)
        .toArray();
      for (const op of gives) {
        const given = op.localGroupGearUndo?.inventory?.find((entry) => entry.before.id === id);
        if (!given) continue;
        if (!given.after) return;
        for (const key of Object.keys(given.after)) delete merged[key];
      }
    }
    // Campaign moves also change child links locally. Cursor rows must not
    // overwrite those side effects while the parent mutation is unconfirmed.
    if (!opts.ignoreOutboxConflict && typeof row.characterId === 'string') {
      const transfers = await db.outbox
        .where('entityId')
        .equals(row.characterId)
        .filter(
          (op) =>
            op.entityClass === 'character' &&
            op.fieldPath === 'campaignId' &&
            ['pending', 'in_flight', 'transient_retry'].includes(op.status),
        )
        .toArray();
      let protectedReference = false;
      // Rollback baselines follow authoritative rows even when an independent
      // child edit protects the visible reference from those server values.
      const serverFields = row;
      for (const op of transfers) {
        let undoChanged = false;
        for (const entry of op.localCampaignTransferUndo ?? []) {
          if (entry.entityId === id && entry.store === storeForEntityClass(entityClass)) {
            protectedReference = true;
            // Keep optimistic detachment visible, but don't lose a newer source
            // declaration after the cursor advances. Rejection must restore the
            // latest server state from the original campaign, not the old copy.
            const saved = libraryMechanics.safeParse(serverFields.libraryMechanics);
            const previous = libraryMechanics.safeParse(entry.before.libraryMechanics);
            const fields = Object.keys(entry.before);
            if (
              saved.success &&
              saved.data.campaignId === entry.campaignId &&
              fields.every((field) => field in serverFields) &&
              (!previous.success ||
                saved.data.sourceId !== previous.data.sourceId ||
                (saved.data.sourceRevision ?? -1) >= (previous.data.sourceRevision ?? -1))
            ) {
              entry.before = Object.fromEntries(
                fields.map((field) => [
                  field,
                  field === 'libraryMechanics' ? saved.data : serverFields[field],
                ]),
              );
              undoChanged = true;
            }
            for (const field of Object.keys(entry.after)) delete merged[field];
          }
        }
        if (undoChanged)
          await db.outbox.update(op.clientOpId, {
            localCampaignTransferUndo: op.localCampaignTransferUndo,
          });
      }
      const store = storeForEntityClass(entityClass);
      const table = campaignTransferStores().find((candidate) => candidate.name === store);
      if (!protectedReference && table && !(await table.get(id))) {
        // This child may have been created on another device before we moved
        // campaigns. Capture its undo as part of the same cursor transaction.
        const saved = libraryMechanics.safeParse(row.libraryMechanics);
        const transfer = transfers
          .sort((a, b) => a.enqueuedAt.localeCompare(b.enqueuedAt))
          .find(
            (op) =>
              op.prevValue !== op.attemptedValue &&
              saved.success &&
              saved.data.campaignId === op.prevValue,
          );
        if (transfer && (typeof transfer.prevValue === 'string' || transfer.prevValue === null)) {
          const entry = localCampaignReferenceUndo(table.name, merged, transfer.prevValue);
          if (entry) {
            await db.outbox.update(transfer.clientOpId, {
              localCampaignTransferUndo: mergeCampaignTransferUndo(
                transfer.localCampaignTransferUndo,
                [entry],
              ),
            });
            Object.assign(merged, entry.after);
          }
        }
      }
    }
    switch (entityClass) {
      case 'character': {
        if (merged.race !== undefined) merged.race = characterRace.parse(merged.race);
        // Full rows carry the owned race, while minimal rows carry its public
        // name. Do not retain an older masked name across full hydration.
        if (row.race !== undefined && row.raceName === undefined) merged.raceName = undefined;
        const existing = existingRow as LocalCharacter | undefined;
        if (merged.activeEffects !== undefined)
          merged.activeEffects = activeEffectsField
            .parse(merged.activeEffects)
            .map((entry) =>
              entry.definitionId &&
              entry.sourceCampaignId !== (merged.campaignId ?? existing?.campaignId ?? null)
                ? { ...entry, definitionId: null }
                : entry,
            );
        const updated = { ...(existing ?? {}), ...merged } as LocalCharacter;
        if (existing && !sameManeuverScope(maneuverScope(existing), maneuverScope(updated))) {
          await clearManeuversForCharacter(id, maneuverScope(updated));
        }
        await db.characters.put(updated);
        return;
      }
      case 'character_combat': {
        const characterId = (row.characterId as string) ?? id;
        const existing = existingRow;
        const character = await db.characters.get(characterId);
        if (character?.accessRevoked || character?.minimalViewMasked) return;
        const moving =
          !opts.ignoreOutboxConflict &&
          (await db.outbox
            .where('entityId')
            .equals(characterId)
            .filter(
              (op) =>
                op.entityClass === 'character' &&
                op.fieldPath === 'campaignId' &&
                unsettledPatch(op),
            )
            .first());
        const hasProjection =
          'maneuver' in row || 'maneuverSelection' in row || 'maneuverWithheld' in row;
        let projection: ManeuverProjection | undefined;
        if (!moving && hasProjection) {
          projection = await this.incomingManeuverProjection(row, character);
          if (!opts.ignoreOutboxConflict && typeof incomingRevision === 'number') {
            const first = (await activeManeuverPatches(characterId))[0];
            const local = first?.localManeuver;
            if (first && local) {
              if (
                opts.known &&
                local.awaitingBaseline &&
                character &&
                sameManeuverScope(local.scope, maneuverScope(character))
              ) {
                await this.setManeuverBaseline(first, projection, incomingRevision);
              } else {
                await db.outbox.update(first.clientOpId, {
                  localManeuver: { ...local, observed: { projection, revision: incomingRevision } },
                });
              }
            }
          }
        }
        if (moving || maneuverProtected) merged = withoutManeuverProjection(merged);
        else if (projection) Object.assign(merged, projection);
        await db.characterCombat.put({
          ...(existing ?? {}),
          ...merged,
          characterId,
        } as LocalCharacterCombat);
        return;
      }
      case 'campaign': {
        if (merged.activeEffectDefinitions !== undefined)
          merged.activeEffectDefinitions = activeEffectDefinitionOut
            .array()
            .parse(merged.activeEffectDefinitions);
        const existing = existingRow;
        await db.campaigns.put({ ...(existing ?? {}), ...merged } as Record<
          string,
          unknown
        > as never);
        return;
      }
      case 'character_trait':
      case 'character_skill':
        if ('libraryMechanics' in merged && merged.libraryMechanics !== null)
          merged.libraryMechanics = libraryMechanics.parse(merged.libraryMechanics);
        break;
    }
    // Every other id-keyed class (character children and library entries)
    // merges the server row over the local one in its own store.
    const table = syncEntityTable(entityClass);
    if (!table) return;
    await table.put({ ...(existingRow ?? {}), ...merged } as never);
  }

  private async replayRejectionToasts(): Promise<void> {
    const db = getLocalDb();
    // Auto-dismiss anything too old to be news and trim the table
    // before replaying, so bootstrap can't bury the user under months
    // of accumulated toasts.
    await pruneRejectionToasts();
    // Dexie's `.equals(undefined)` throws ("Keys must be of type string,
    // number, Date or Array"), so a where()/or() chain on `dismissedAt`
    // can't catch both the unset and explicit-empty-string states. Fall
    // back to a full-table filter — `rejectionToasts` is a small,
    // user-scoped set, so the cost is negligible.
    const viewerId = this.currentUserId;
    const open = await db.rejectionToasts
      .filter((r) => !r.dismissedAt)
      .toArray()
      .catch(() => [] as RejectionRecord[]);
    for (const r of open) {
      // Only this account's rejections. A session can end without a
      // purge (a refresh-token rejection just clears the tokens), so
      // signing in as someone else would otherwise surface the previous
      // account's toasts -- private skill/item labels included. Rows
      // with no userId predate the field and can't be attributed.
      if (r.userId === undefined || r.userId !== viewerId) continue;
      notifyRejection(r);
    }
  }

  /**
   * Walk local Dexie state and drop private child rows for any
   * character the viewer is now restricted to seeing in minimal form.
   * See `minimalViewSweep.ts` for the pure decision and the rationale
   * (Codex review on PR #22 — without this, share=false flips leave
   * already-cached private data reachable in IndexedDB).
   *
   * No-op when the orchestrator hasn't captured a user id yet (i.e.
   * before bootstrap finishes) — the periodic timer races with that
   * window and we don't want to mis-classify the empty user as
   * "non-owner non-GM of every campaign."
   */
  private async enforceMinimalViewLocally(): Promise<boolean> {
    const viewerId = this.currentUserId;
    if (!viewerId) return false;
    const db = getLocalDb();
    const [chars, camps] = await Promise.all([db.characters.toArray(), db.campaigns.toArray()]);
    const ids = characterIdsToMinimize({
      viewerId,
      characters: chars,
      campaigns: camps,
    });
    const restored = chars.filter(
      (character) => character.minimalViewMasked && !ids.has(character.id),
    );
    if (restored.length > 0) {
      await db.characters.bulkPut(
        restored.map((character) => ({ ...character, minimalViewMasked: false })),
      );
    }
    if (ids.size === 0) return restored.length > 0;
    const idArray = [...ids];
    // One transaction across the character row + every child table so
    // the purge is atomic — can't have skills present and the parent
    // row still carrying its real stats halfway through.
    //
    // The character-row rewrite is the **client half** of the share
    // gate (docs/specs/campaign-content-sharing.md). The server's
    // `projectCharacterRow` ships identity-only fields for minimal
    // rows, but `applyServerRow` is merge-into-existing — without this
    // rewrite the local row retains whatever `st` / `hpMod` /
    // `tempEffects` etc. were synced BEFORE the share flip (a share
    // flip bumps the campaign row's revision, not the character row's,
    // so the cursor doesn't repull the masked projection). The client
    // would then derive real HP/FP/derived from those stale caches and
    // — if the local campaign row hasn't resolved yet (or the viewer
    // isn't a campaign member at all, e.g. a stale-IndexedDB account)
    // — `useCharacterAccessLocal.isMinimal` returns false and the full
    // sheet renders with the leaked real values.
    await db.transaction(
      'rw',
      [
        db.characters,
        db.characterTraits,
        db.characterSkills,
        db.characterSpells,
        db.characterLanguages,
        db.characterTechniques,
        db.characterInventory,
        db.characterCombat,
        db.characterLoadouts,
        db.characterBuildReceipts,
        db.outbox,
      ],
      async () => {
        await db.characterBuildReceipts.where('characterId').anyOf(idArray).delete();
        for (const id of idArray) await clearManeuversForCharacter(id);
        await db.characterTraits.where('characterId').anyOf(idArray).delete();
        await db.characterSkills.where('characterId').anyOf(idArray).delete();
        await db.characterSpells.where('characterId').anyOf(idArray).delete();
        await db.characterLanguages.where('characterId').anyOf(idArray).delete();
        await db.characterTechniques.where('characterId').anyOf(idArray).delete();
        await db.characterInventory.where('characterId').anyOf(idArray).delete();
        await db.characterLoadouts.where('characterId').anyOf(idArray).delete();
        // Combat's primary key IS the characterId (1:1), so a straight
        // bulkDelete by pk works.  (`where('id')` is wrong here — `id`
        // isn't indexed on this store, and the resulting SchemaError
        // used to abort the sweep and wedge the pull in 'error'.)
        await db.characterCombat.bulkDelete(idArray);
        // Rewrite each minimal character's row down to identity-only
        // fields, mirroring `projectCharacterRow` on the server. The
        // identity columns (id / ownerId / campaignId / name / height /
        // weight / age / birthdate / appearance / timestamps / revision) are
        // preserved; every private column is reset to its schema
        // default so derived stats and the combat tab can't recover
        // the masked character's real state. Tech level is no longer a
        // character column — it's read from the (unmasked) campaign row.
        const now = new Date().toISOString();
        for (const id of idArray) {
          const existing = await db.characters.get(id);
          if (!existing) continue;
          await db.characters.put({
            ...existing,
            st: 10,
            dx: 10,
            iq: 10,
            ht: 10,
            earnedPoints: 0,
            hpMod: 0,
            willMod: 0,
            perMod: 0,
            fpMod: 0,
            speedQuarterMod: 0,
            moveMod: 0,
            tempEffects: [],
            raceName: existing.raceName ?? raceName(existing.race),
            race: structuredClone(HUMAN_RACE),
            activeEffects: [],
            dismissedWarnings: [],
            activeConditionGroups: [],
            lastEquipmentSwitch: null,
            maneuverAssignment: 0,
            updatedAt: now,
            minimalViewMasked: true,
          });
        }
      },
    );
    // Same reasoning as the row rewrite above: the sync journal is
    // another surface carrying character data, so a share=false flip
    // has to reach it too or the masked character's real values stay
    // readable in the sync dialog and the debug dump.
    await rememberRevokedCharacters(idArray);
    await redactSyncLogForCharacters(idArray);
    return restored.length > 0;
  }

  /**
   * Prune local characters/campaigns the viewer has completely lost
   * access to (removed from a campaign, campaign deleted, character
   * moved out of a shared campaign) using the authoritative `accessible`
   * set the cursor response carries on every page (see
   * `src/server/routes/sync.ts`).  The server simply stops emitting
   * these rows as upserts once access is gone, and tombstones can't
   * help either -- they're scoped to campaigns the viewer *currently*
   * belongs to, so an ex-member never sees the delete.  Without this
   * sweep the stale rows (and their child rows) live in IndexedDB
   * forever.
   *
   * Never prunes:
   *   - rows with `revision < 0` (speculative local create not yet
   *     acked -- AGENTS.md rule S7),
   *   - any entity with an outstanding outbox op (pending/in_flight/
   *     transient_retry) -- queued intent the server doesn't know
   *     about yet.
   *
   * No-op when `accessible` is absent (older server that doesn't send
   * the field yet).
   */
  private async pruneInaccessibleLocally(
    accessible: SyncCursorResponse['accessible'],
  ): Promise<void> {
    if (!accessible) return;
    const db = getLocalDb();
    const accessibleCharacterIds = new Set(accessible.characterIds);
    const accessibleCampaignIds = new Set(accessible.campaignIds);
    await forgetRegainedAccess(accessibleCharacterIds, accessibleCampaignIds);

    const [chars, camps] = await Promise.all([db.characters.toArray(), db.campaigns.toArray()]);

    // Clear the revoked mark first, and unconditionally: a character
    // whose access came back must recover even when nothing else is
    // stale (the early return below would otherwise skip it forever).
    const regained = chars.filter((c) => c.accessRevoked && accessibleCharacterIds.has(c.id));
    if (regained.length > 0) {
      // Marker only -- never rewrite the whole row from a snapshot that
      // may already be stale.
      await db.characters.bulkUpdate(
        regained.map((c) => ({ key: c.id, changes: { accessRevoked: false } })),
      );
    }

    const staleCharacterIds = chars
      .filter((c) => !accessibleCharacterIds.has(c.id) && c.revision >= 0)
      .map((c) => c.id);
    const staleCampaignIds = camps
      .filter((c) => !accessibleCampaignIds.has(c.id) && c.revision >= 0)
      .map((c) => c.id);
    // `enforceMinimalViewLocally` ran first, so the mask is current. A
    // minimal-view character is readable but no longer editable here.
    const minimalCharacterIds = chars
      .filter((c) => c.minimalViewMasked && accessibleCharacterIds.has(c.id))
      .map((c) => c.id);
    const minimal = new Set(minimalCharacterIds);

    // Explicit-save drafts go with lost access, including drafts for rows
    // kept below for queued intent; nothing restores them on regain. The
    // sweep shares the library prune's transaction (see there).
    await this.pruneInaccessibleLibrary(
      accessibleCampaignIds,
      new Set(
        camps
          .filter((campaign) => campaign.ownerId === this.currentUserId)
          .map((campaign) => campaign.id),
      ),
      {
        accessibleCharacterIds: new Set(accessible.characterIds.filter((id) => !minimal.has(id))),
        accessibleCampaignIds,
        localOnlyCharacterIds: new Set(chars.filter((c) => c.revision < 0).map((c) => c.id)),
        localOnlyCampaignIds: new Set(camps.filter((c) => c.revision < 0).map((c) => c.id)),
        lostCharacterIds: [...staleCharacterIds, ...minimalCharacterIds],
        lostCampaignIds: staleCampaignIds,
      },
    );

    if (staleCharacterIds.length === 0 && staleCampaignIds.length === 0) return;

    // Never prune an entity with unsent/unsettled local intent -- a
    // queued create/patch/delete means the server doesn't know about it
    // yet, or the user has an edit in flight.
    const candidateIds = [...staleCharacterIds, ...staleCampaignIds];
    const dirtyOps = await db.outbox
      .where('entityId')
      .anyOf(candidateIds)
      .filter(
        (o) => o.status === 'pending' || o.status === 'in_flight' || o.status === 'transient_retry',
      )
      .toArray();
    const dirtyEntityIds = new Set(dirtyOps.map((o) => o.entityId));
    // A build application is queued under its own id, not its character's.
    const builds = await db.outbox.filter(isBuildApply).toArray();
    for (const build of builds) if (build.parentId) dirtyEntityIds.add(build.parentId);

    const charIdsToDelete = staleCharacterIds.filter((id) => !dirtyEntityIds.has(id));
    const campaignIdsToDelete = staleCampaignIds.filter((id) => !dirtyEntityIds.has(id));

    // A character we deliberately KEEP (its op still has to be
    // delivered) would otherwise look present-and-unmasked, i.e. fully
    // accessible, to the share gate. Mark it so the dialog and the
    // debug dump can tell the difference; clear the mark for any
    // character whose access came back.
    //
    // Update ONLY the marker: `chars` was read before the awaited
    // outbox query above, so a full-row bulkPut would write that stale
    // snapshot back over any field another tab committed in between --
    // a silent, visible rollback of a value whose op is still pending.
    const retained = new Set(staleCharacterIds.filter((id) => dirtyEntityIds.has(id)));
    const newlyRevoked = chars.filter((c) => retained.has(c.id) && !c.accessRevoked);
    if (newlyRevoked.length > 0) {
      await db.characters.bulkUpdate(
        newlyRevoked.map((c) => ({ key: c.id, changes: { accessRevoked: true } })),
      );
    }

    if (charIdsToDelete.length === 0 && campaignIdsToDelete.length === 0) return;

    // Record revocation before deleting the rows. If the best-effort
    // journal scrub later fails, read-time masking still fails closed.
    await Promise.all([
      rememberRevokedCharacters(charIdsToDelete),
      rememberRevokedCampaigns(campaignIdsToDelete),
    ]);

    // Single transaction across every affected store so observers see
    // one atomic update.
    await db.transaction(
      'rw',
      [
        db.characters,
        db.characterTraits,
        db.characterSkills,
        db.characterSpells,
        db.characterLanguages,
        db.characterTechniques,
        db.characterInventory,
        db.characterCombat,
        db.characterLoadouts,
        db.characterBuildReceipts,
        db.campaigns,
      ],
      async () => {
        if (charIdsToDelete.length > 0) {
          await db.characterBuildReceipts.where('characterId').anyOf(charIdsToDelete).delete();
          await db.characterTraits.where('characterId').anyOf(charIdsToDelete).delete();
          await db.characterSkills.where('characterId').anyOf(charIdsToDelete).delete();
          await db.characterSpells.where('characterId').anyOf(charIdsToDelete).delete();
          await db.characterLanguages.where('characterId').anyOf(charIdsToDelete).delete();
          await db.characterTechniques.where('characterId').anyOf(charIdsToDelete).delete();
          await db.characterInventory.where('characterId').anyOf(charIdsToDelete).delete();
          await db.characterLoadouts.where('characterId').anyOf(charIdsToDelete).delete();
          // Combat's primary key IS the characterId -- bulkDelete by pk,
          // not `where('id')` (unindexed, throws SchemaError).
          await db.characterCombat.bulkDelete(charIdsToDelete);
          await db.characters.bulkDelete(charIdsToDelete);
        }
        if (campaignIdsToDelete.length > 0) {
          await db.campaigns.bulkDelete(campaignIdsToDelete);
        }
      },
    );
    // The journal holds before/after character values too; deleting the
    // rows while leaving those readable in the sync dialog and the
    // debug dump would defeat the purge.
    await Promise.all([
      redactSyncLogForCharacters(charIdsToDelete),
      redactSyncLogForCampaigns(campaignIdsToDelete),
    ]);
  }

  /**
   * Library rows and group gear belong to campaigns; tombstones cannot reach
   * an ex-member, so drop every synced row of a campaign outside the
   * authoritative accessible set. Rows with unsettled local intent are kept
   * (S7).
   *
   * The draft sweep runs in the same transaction, before the deletes: its
   * failure keeps the rows, so the next pull still finds and revokes them
   * instead of losing the revocation with the rows.
   */
  private async pruneInaccessibleLibrary(
    accessibleCampaignIds: ReadonlySet<string>,
    ownedCampaignIds: ReadonlySet<string>,
    drafts: Omit<DraftAccessSweep, 'lostLibraryEntries'>,
  ): Promise<void> {
    const db = getLocalDb();
    const stores = [...LIBRARY_STORE_NAMES.map((name) => db[name]), db.campaignSharedItems];
    await db.transaction(
      'rw',
      [db.outbox, db.workingDrafts, db.syncMeta, db.characterCombat, ...stores],
      async () => {
        for (const id of drafts.lostCharacterIds ?? []) await clearManeuversForCharacter(id);
        const lostManeuvers = new Set<string>();
        // Every unreadable library entry, including ones kept below for queued
        // intent. Group gear has no drafts beyond its campaign's scope.
        const lost: LostLibraryEntry[] = [];
        const deletions: Array<{ entityClass: EntityClass; ids: string[] }> = [];
        for (const entityClass of [...LIBRARY_ENTITY_CLASSES, 'campaign_shared_item'] as const) {
          const stale = await writableSyncEntityTable(entityClass)
            .filter(
              (row) =>
                (row.revision >= 0 || entityClass === 'campaign_library_maneuver') &&
                typeof row.campaignId === 'string' &&
                (!accessibleCampaignIds.has(row.campaignId) ||
                  ((row as { restricted?: boolean }).restricted === true &&
                    !ownedCampaignIds.has(row.campaignId))),
            )
            .toArray();
          if (stale.length === 0) continue;
          const ids = stale.map((row) => row.id);
          for (const { id, campaignId } of stale) {
            if (entityClass === 'campaign_library_maneuver') lostManeuvers.add(id);
            if (isLibraryEntityClass(entityClass) && typeof campaignId === 'string')
              lost.push({ entityId: id, campaignId });
          }
          const dirty = new Set(
            (
              await db.outbox
                .where('entityId')
                .anyOf(ids)
                .filter((o) => ['pending', 'in_flight', 'transient_retry'].includes(o.status))
                .toArray()
            ).map((o) => o.entityId),
          );
          deletions.push({
            entityClass,
            ids:
              entityClass === 'campaign_library_maneuver'
                ? ids
                : ids.filter((id) => !dirty.has(id)),
          });
        }
        await redactManeuverDefinitions(lostManeuvers, new Set(drafts.lostCampaignIds));
        await sweepDraftAccess({ ...drafts, lostLibraryEntries: lost });
        for (const { entityClass, ids } of deletions) {
          await writableSyncEntityTable(entityClass).bulkDelete(ids);
        }
      },
    );
  }

  private fireCycleDone(): void {
    for (const cb of this.cycleListeners) cb();
  }

  private refreshIndicator(pending: number): void {
    // An outstanding cycle failure outlives ANY outbox state. This runs
    // from the outbox liveQuery, so without the guard the delete that
    // settles a successful upload would flip the badge to 'synced', and
    // a fresh edit made *during* the outage would flip it to 'syncing'
    // -- either way dropping the reason and its banner without a single
    // successful cycle.
    if (!this.syncHealthy) return;
    syncStateStore.set(pending > 0 ? 'syncing' : 'synced');
  }

  /** A cycle failed; the badge must not go green until one succeeds. */
  private markCycleFailed(): void {
    this.syncHealthy = false;
  }

  private isClientOutdated(): boolean {
    return this.clientOutdated;
  }

  /**
   * The server no longer accepts this build's sync protocol. Queued edits
   * stay in the outbox until the user reloads onto the current build, whose
   * Dexie upgrades migrate them before they are sent.
   */
  private async handleClientOutdated(err: unknown): Promise<void> {
    const alreadyReported = this.isClientOutdated();
    this.clientOutdated = true;
    this.markCycleFailed();
    if (alreadyReported) return;
    const reason = 'App update required — choose Reload to sync your changes';
    await appendSyncLog({
      direction: 'local',
      result: 'failed',
      reason,
      details: snapshotValue({ error: errorDetails(err) }),
    });
    syncStateStore.setError(reason);
    requestClientUpdate();
  }
}

function asRow(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

function privateManeuverValues(op: OutboxEntry): boolean {
  return isManeuverPatch(op) || op.entityClass === 'campaign_library_maneuver';
}

function withoutManeuverProjection(row: Record<string, unknown>): Record<string, unknown> {
  const {
    maneuver: _display,
    maneuverSelection: _selection,
    maneuverWithheld: _withheld,
    ...other
  } = row;
  return other;
}

/** Journals never retain revocable maneuver snapshots or guide text. */
function maneuverDiagnosticRow(entityClass: EntityClass, row: Record<string, unknown> | undefined) {
  if (!row || entityClass === 'campaign_library_maneuver') return undefined;
  if (entityClass === 'character' && 'maneuverAssignment' in row) {
    const { maneuverAssignment: _scope, ...other } = row;
    return other;
  }
  return entityClass === 'character_combat' ? withoutManeuverProjection(row) : row;
}

function maneuverDiagnosticOutcome(op: OutboxEntry, outcome: OperationOutcome): OperationOutcome {
  const confidential = privateManeuverValues(op);
  if (!confidential && op.entityClass !== 'character_combat') return outcome;
  const { latestEntity, ...summary } = outcome;
  const row = confidential ? undefined : asRecord(latestEntity);
  return row ? { ...summary, latestEntity: withoutManeuverProjection(row) } : summary;
}

function focusedOperation(op: OutboxEntry) {
  if (privateManeuverValues(op)) return { previousValue: undefined, newValue: undefined };
  return focusedSyncLogValues({
    entityClass: op.entityClass,
    command: op.command,
    fieldPath: op.fieldPath,
    previousValue: op.prevValue,
    newValue: op.command === 'delete' ? undefined : op.attemptedValue,
  });
}

/** One submitted operation from its batch, without copying unrelated entity data. */
function operationRequest(op: OutboxEntry): unknown {
  let operation = toEnvelope(op);
  if (privateManeuverValues(op)) {
    const { attemptedValue: _intent, prevValue: _baseline, ...summary } = operation;
    operation = summary;
  }
  return {
    method: 'POST',
    path: '/api/v1/sync/operations',
    operation: snapshotValue(operation, 12_000),
  };
}

function toEnvelope(op: OutboxEntry): OperationEnvelope {
  return {
    clientOpId: op.clientOpId,
    entityClass: op.entityClass,
    entityId: op.entityId,
    command: op.command,
    fieldPath: op.fieldPath,
    attemptedValue: op.attemptedValue,
    prevValue: op.localManeuver ? undefined : op.prevValue,
    baseRevision: op.baseRevision,
    parentId: op.parentId,
    validationVersion: op.validationVersion,
    batchId: op.batchId,
    createdAt: op.enqueuedAt,
  };
}

/**
 * Where a rollback pulses (S5): the refused field, a refused create's add
 * button, or the row of a refused whole-entry patch or delete. A group gear
 * transfer also pulses the collection (the row may no longer be mounted)
 * and, for a give, every item returned to the character.
 */
function rollbackFlashKeys(op: OutboxEntry): string[] {
  if (isBuildApply(op)) return buildFlashKeys(op);
  if (
    op.entityClass === 'campaign_shared_item' &&
    (isGroupGearTransfer(op) || op.command === 'delete')
  )
    return [
      makeFlashKey('campaign_shared_item', op.entityId, 'entry'),
      ...(op.parentId ? [makeFlashKey('campaign_shared_item', op.parentId, 'collection')] : []),
      ...(op.localGroupGearUndo?.inventory ?? []).map(({ before }) =>
        makeFlashKey('character_inventory', before.id, 'entry'),
      ),
    ];
  if (isManeuverPatch(op)) return [makeFlashKey(op.entityClass, op.entityId, MANEUVER_FIELD)];
  if (op.fieldPath) return [makeFlashKey(op.entityClass, op.entityId, op.fieldPath)];
  if (op.command === 'create' && op.parentId)
    return [makeFlashKey(op.entityClass, op.parentId, 'create')];
  if (
    isCampaignContentClass(op.entityClass) ||
    op.entityClass === 'character_trait' ||
    op.entityClass === 'character_inventory' ||
    op.entityClass === 'character_loadout'
  )
    return [makeFlashKey(op.entityClass, op.entityId, 'entry')];
  return [];
}

/**
 * Before/after for a rollback, in the direction the local row actually
 * moved: from the refused `attemptedValue` back to whatever
 * `revertLocal` restored.  That is `prevValue` normally, but the
 * server's `latestEntity` when it returned one (conflict / stale_base),
 * since `revertLocal` prefers it as the more recent truth.
 */
function rollbackSnapshot(
  op: OutboxEntry,
  outcome: OperationOutcome,
): { previousValue: unknown; newValue: unknown } {
  if (privateManeuverValues(op)) return { previousValue: undefined, newValue: undefined };
  let restored = op.prevValue;
  if (outcome.latestEntity && typeof outcome.latestEntity === 'object') {
    restored = op.fieldPath
      ? (outcome.latestEntity as Record<string, unknown>)[op.fieldPath]
      : outcome.latestEntity;
  }
  return {
    previousValue: op.command === 'delete' ? undefined : snapshotValue(op.attemptedValue),
    newValue: snapshotValue(restored),
  };
}

/**
 * Errors already turned into a journal entry + indicator reason.  The
 * cursor-pull path reports and then rethrows, so `runLoop`'s catch sees
 * the same object again; without this it would log the failure twice.
 */
const reportedFailures = new WeakSet<object>();

/**
 * Actionable cycle failures get a journal entry and named indicator error;
 * expected connection failures only update reachability. Every cycle-ending
 * catch goes through here so errors never produce an unexplained red badge.
 */
async function reportCycleFailure(
  err: unknown,
  prefix: string,
  direction: 'push' | 'pull' | 'local' = 'local',
  extraDetails?: Record<string, unknown>,
): Promise<void> {
  // A 502 answered, so reachability is unchanged; it only delays the retry.
  if (isBadGatewayError(err)) return;
  if (isNetworkError(err)) {
    connectionStore.markUnavailable();
    return;
  }
  if (typeof err === 'object' && err !== null) {
    if (reportedFailures.has(err)) return;
    reportedFailures.add(err);
  }
  const reason = failureReason(err, prefix);
  await appendSyncLog({
    direction,
    result: 'failed',
    reason,
    // Capped like every other payload: `errorDetails` embeds the whole
    // `ApiError.body`, and a server returning a large non-2xx body on
    // every retry would otherwise fill the journal with copies of it.
    details: snapshotValue({ ...extraDetails, error: errorDetails(err) }),
  });
  syncStateStore.setError(reason);
}

/** A 502 means the proxy could not reach the server: a transient delay, not an audit event. */
function isBadGatewayError(err: unknown): boolean {
  return err instanceof ApiError && err.status === 502;
}

function isClientOutdatedError(err: unknown): boolean {
  return err instanceof ApiError && err.status === 426;
}

/**
 * A short, user-facing sentence for a whole-cycle failure.  HTTP status
 * is included because "HTTP 530" is the difference between "my server
 * is down" and "my edit was rejected" -- and the user is the one who
 * has to tell those apart when the badge goes red.
 */
function failureReason(err: unknown, prefix: string): string {
  if (err instanceof ApiError) {
    const detail = err.message === `HTTP ${err.status}` ? '' : ` — ${err.message}`;
    return `${prefix} (HTTP ${err.status})${detail}`;
  }
  if (err instanceof Error) return `${prefix} — ${err.message}`;
  return prefix;
}

function errorDetails(err: unknown): unknown {
  if (err instanceof ApiError) {
    return { name: err.name, message: err.message, status: err.status, body: err.body };
  }
  if (err instanceof Error) return { name: err.name, message: err.message, stack: err.stack };
  return err;
}

/**
 * Guarded against SSR / older browsers that don't support
 * navigator.locks.  Falls back to a same-tab promise queue.
 */
const sameTabLocks = new Map<string, Promise<void>>();

async function runWithLock<T>(name: string, fn: () => Promise<T>): Promise<T> {
  if (typeof navigator !== 'undefined' && 'locks' in navigator && navigator.locks?.request) {
    return await navigator.locks.request(name, async () => {
      return await fn();
    });
  }
  // Same-tab fallback: serialize via a per-name promise chain.  Doesn't
  // protect across tabs, but in dev/test this is enough.
  const prev = sameTabLocks.get(name) ?? Promise.resolve();
  let release!: () => void;
  const next = new Promise<void>((res) => {
    release = res;
  });
  sameTabLocks.set(
    name,
    prev.then(() => next),
  );
  try {
    await prev;
    return await fn();
  } finally {
    release();
  }
}

// ---------- toast bridge ----------
//
// The orchestrator runs outside React, but persistent rejection toasts
// need to be pushed through `useToasts()` (a Context).  We expose a
// pluggable handler that the SyncProvider sets at mount time so the
// orchestrator stays React-agnostic.

export type RejectionNotifier = (rec: RejectionRecord) => void;

let activeNotifier: RejectionNotifier | null = null;

export function setRejectionNotifier(notifier: RejectionNotifier | null): void {
  activeNotifier = notifier;
  // The gate may have set the user before this landed; flush any
  // replay that was waiting for somewhere to send toasts.
  if (notifier) void getSyncOrchestrator().flushPendingRejectionReplay();
}

function hasRejectionNotifier(): boolean {
  return activeNotifier !== null;
}

function notifyRejection(rec: RejectionRecord): void {
  activeNotifier?.(rec);
}

function notifyManeuverPurges(rejections: readonly RejectionRecord[]): void {
  for (const rejection of rejections) {
    notifyRejection(rejection);
    flashBus.emit({
      key: makeFlashKey('character_combat', rejection.entityId, MANEUVER_FIELD),
      reason: rejection.reason,
      operationId: rejection.clientOpId,
    });
  }
}

// ---------- singleton + accessor ----------

let orchestratorInstance: SyncOrchestrator | null = null;

export function getSyncOrchestrator(): SyncOrchestrator {
  if (!orchestratorInstance) orchestratorInstance = new SyncOrchestrator();
  return orchestratorInstance;
}

/** Test helper -- replace the singleton with a fresh one. */
export function resetSyncOrchestratorForTests(): void {
  if (orchestratorInstance) orchestratorInstance.stop();
  orchestratorInstance = null;
}

export type { OperationEnvelope, OperationOutcome };
