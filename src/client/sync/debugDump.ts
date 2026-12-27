/**
 * Assembles a JSON snapshot of client-side sync diagnostics so a player
 * can attach it to a bug report. Pure data assembly from Dexie -- no
 * DOM, no network -- so it works offline and is easy to unit test.
 *
 * Deliberately excludes entity stores (characters, traits, skills,
 * etc.): a dump attached to a bug report must not carry other players'
 * cached character sheets. Access tokens are never included; only the
 * derived userId (see `readUserIdFromToken`).
 *
 * Outbox values get the same share-gate treatment the sync dialog
 * applies: a GM or manager can queue an edit against a player's sheet,
 * so "this user's own attempted edits" is not the same as "values this
 * user is still allowed to see". Ops whose character has been masked
 * or pruned have their values replaced with a marker -- this file is
 * meant to be handed to someone else, which makes it the surface where
 * that matters most.
 */

import type { OutboxEntry, RejectionRecord, SyncCursor, SyncLogEntry } from '../db/dexie.ts';
import { getLocalDb } from '../db/dexie.ts';
import { type ConnectionStatus, connectionStore } from '../lib/connectionState.ts';
import { readUserIdFromToken } from '../lib/tokenStore.ts';
import {
  type LocalCharacterAccess,
  characterAccessFrom,
  isOutboxAccessRestricted,
  isRecordAccessRestricted,
} from './minimalViewSweep.ts';
import type { SyncIndicatorState } from './state.ts';
import { syncStateStore } from './state.ts';
import { readRevokedCampaigns, readRevokedCharacters } from './syncLog.ts';
import { loadSyncLogEntry } from './syncLogPayload.ts';

export interface SyncDebugDump {
  meta: {
    generatedAt: string;
    userAgent: string;
    onLine: boolean;
    connection: ConnectionStatus;
    userId: string | null;
    syncIndicatorState: SyncIndicatorState;
    pendingCounts: {
      pending: number;
      inFlight: number;
      transientRetry: number;
    };
    storeCounts: Record<string, number>;
    mode: string;
  };
  syncCursors: SyncCursor[];
  outbox: OutboxEntry[];
  rejectionToasts: RejectionRecord[];
  syncLog: SyncLogEntry[];
}

const HIDDEN = '[hidden — no access to this character]';

/**
 * Apply the share gate to queued ops, using the same decision the sync
 * dialog renders with (`isOutboxAccessRestricted`) so the two can't
 * drift.  This is the surface where it matters most: the dump is a file
 * the user hands to someone else.
 */
function maskRestrictedOps(outbox: OutboxEntry[], access: LocalCharacterAccess): OutboxEntry[] {
  return outbox.map((op) => {
    // A build's undo contains full sheet rows, including unrelated private
    // notes. It isn't a diagnostic request value, even for an authorized viewer.
    if (op.localBuildUndo) Reflect.deleteProperty(op, 'localBuildUndo');
    if (!isOutboxAccessRestricted(op, access)) return op;
    return {
      ...op,
      attemptedValue: HIDDEN,
      prevValue: HIDDEN,
      humanName: undefined,
      serverReason: undefined,
      lastError: undefined,
    };
  });
}

/**
 * Journal entries are scrubbed at rest by `redactSyncLogForCharacters`,
 * but only when a sweep runs -- and a revert performed offline writes a
 * fresh snapshot after the last sweep, with no later pull to clean it.
 * Re-check at export time.
 */
function maskRestrictedLog(entries: SyncLogEntry[], access: LocalCharacterAccess): SyncLogEntry[] {
  return entries.map((entry) =>
    isRecordAccessRestricted(entry, access)
      ? {
          ...entry,
          previousValue: undefined,
          newValue: undefined,
          details: undefined,
          request: undefined,
          payloadStored: undefined,
          payloadMetadata: undefined,
          humanName: undefined,
          entityName: undefined,
          fieldPath: undefined,
          redacted: true,
        }
      : entry,
  );
}

/** `humanName` embeds private content (`skill "Stealth"`, `item "..."`). */
function maskRestrictedRejections(
  records: RejectionRecord[],
  access: LocalCharacterAccess,
): RejectionRecord[] {
  return records.map((rec) =>
    isRecordAccessRestricted(rec, access)
      ? { ...rec, humanName: undefined, fieldPath: undefined, redacted: true }
      : rec,
  );
}

export async function buildSyncDebugDump(): Promise<SyncDebugDump> {
  const db = getLocalDb();
  const [rawOutbox, characterRows, rawRejections, rawSyncLog, syncCursors, storeCounts] =
    await Promise.all([
      db.outbox.toArray(),
      db.characters.toArray(),
      db.rejectionToasts.toArray(),
      db.syncLog.orderBy('occurredAt').toArray(),
      db.syncCursors.toArray(),
      Promise.all([
        db.characters.count(),
        db.characterTraits.count(),
        db.characterSkills.count(),
        db.characterSpells.count(),
        db.characterLanguages.count(),
        db.characterTechniques.count(),
        db.characterInventory.count(),
        db.characterCombat.count(),
        db.characterLoadouts.count(),
        db.campaigns.count(),
        db.tombstones.count(),
        db.outbox.count(),
        db.rejectionToasts.count(),
        db.syncLog.count(),
        db.syncLogBodies.count(),
      ]).then(
        ([
          characters,
          characterTraits,
          characterSkills,
          characterSpells,
          characterLanguages,
          characterTechniques,
          characterInventory,
          characterCombat,
          characterLoadouts,
          campaigns,
          tombstones,
          outboxCount,
          rejectionToastsCount,
          syncLogCount,
          syncLogBodiesCount,
        ]) => ({
          characters,
          characterTraits,
          characterSkills,
          characterSpells,
          characterLanguages,
          characterTechniques,
          characterInventory,
          characterCombat,
          characterLoadouts,
          campaigns,
          tombstones,
          outbox: outboxCount,
          rejectionToasts: rejectionToastsCount,
          syncLog: syncLogCount,
          syncLogBodies: syncLogBodiesCount,
        }),
      ),
    ]);
  const access = characterAccessFrom(
    characterRows,
    await readRevokedCharacters(),
    await readRevokedCampaigns(),
  );
  const outbox = maskRestrictedOps(rawOutbox, access);
  const syncLog: SyncLogEntry[] = [];
  // Apply the gate before opening any bodies. Decode sequentially so exporting
  // a 1,000-row journal doesn't create 1,000 decompression streams at once.
  for (const entry of maskRestrictedLog(rawSyncLog, access)) {
    try {
      syncLog.push(await loadSyncLogEntry(entry));
    } catch (error) {
      const { payloadStored: _stored, payloadMetadata: _metadata, ...metadata } = entry;
      syncLog.push({
        ...metadata,
        details: { unavailable: error instanceof Error ? error.message : 'Could not read details' },
      });
    }
  }
  const rejectionToasts = maskRestrictedRejections(rawRejections, access);
  // An export can take longer than an access sweep. Check again after decoding,
  // before returning any recovered private values to the downloadable file.
  const finalAccess = characterAccessFrom(
    await db.characters.toArray(),
    await readRevokedCharacters(),
    await readRevokedCampaigns(),
  );

  return {
    meta: {
      generatedAt: new Date().toISOString(),
      userAgent: typeof navigator !== 'undefined' ? navigator.userAgent : 'unknown',
      onLine: typeof navigator !== 'undefined' ? navigator.onLine : true,
      connection: connectionStore.status,
      userId: readUserIdFromToken(),
      syncIndicatorState: syncStateStore.value,
      pendingCounts: {
        pending: outbox.filter((op) => op.status === 'pending').length,
        inFlight: outbox.filter((op) => op.status === 'in_flight').length,
        transientRetry: outbox.filter((op) => op.status === 'transient_retry').length,
      },
      storeCounts,
      mode: import.meta.env.MODE,
    },
    syncCursors,
    outbox: maskRestrictedOps(outbox, finalAccess),
    rejectionToasts: maskRestrictedRejections(rejectionToasts, finalAccess),
    syncLog: maskRestrictedLog(syncLog, finalAccess),
  };
}
