import { afterEach, describe, expect, it } from 'vitest';
import type { OutboxEntry, RejectionRecord, SyncLogEntry } from '../db/dexie.ts';
import { getLocalDb, resetLocalDb } from '../db/dexie.ts';
import { tokenStore } from '../lib/tokenStore.ts';
import { buildSyncDebugDump } from './debugDump.ts';
import { syncStateStore } from './state.ts';
import { appendSyncLog } from './syncLog.ts';

function jwtForUser(userId: string): string {
  const enc = (value: unknown) =>
    btoa(JSON.stringify(value)).replace(/=/g, '').replace(/\+/g, '-').replace(/\//g, '_');
  return `${enc({ alg: 'none', typ: 'JWT' })}.${enc({ sub: userId })}.signature`;
}

afterEach(async () => {
  await resetLocalDb();
  tokenStore.clear();
  syncStateStore.reset('synced');
});

describe('buildSyncDebugDump', () => {
  it('exports gzip-backed records as readable JSON and masks them before decoding on access loss', async () => {
    const db = getLocalDb();
    await db.characters.put({ id: 'hero', ownerId: 'me', name: 'Hero', revision: 42 } as never);
    const secret = 'Private appearance notes. '.repeat(60);
    await appendSyncLog({
      id: 'compressed',
      direction: 'push',
      result: 'synced',
      entityClass: 'character',
      entityId: 'hero',
      command: 'patch',
      previousValue: secret,
      newValue: secret,
      details: { status: 'applied', newRevision: 42 },
    });
    expect((await db.syncLog.get('compressed'))?.payloadStored).toBe(true);
    const readable = await buildSyncDebugDump();
    expect(readable.syncLog[0]?.newValue).toBe(secret);
    expect(readable.syncLog[0]?.details).toEqual({ status: 'applied', newRevision: 42 });
    expect(JSON.stringify(readable)).not.toContain('payloadStored');
    // No sweep: read-time masking must protect the bytes and restored values.
    await db.characters.update('hero', { minimalViewMasked: true });
    const masked = await buildSyncDebugDump();
    expect(masked.syncLog[0]?.redacted).toBe(true);
    expect(masked.syncLog[0]?.newValue).toBeUndefined();
    expect(JSON.stringify(masked)).not.toContain('Private appearance notes');
  });

  it('exports other entries when one compressed body is missing', async () => {
    const db = getLocalDb();
    await db.characters.put({ id: 'hero', ownerId: 'me', name: 'Hero', revision: 42 } as never);
    await appendSyncLog({
      id: 'missing',
      direction: 'push',
      result: 'synced',
      entityClass: 'character',
      entityId: 'hero',
      command: 'patch',
      newValue: 'Notes. '.repeat(200),
    });
    await db.syncLogBodies.delete('missing');
    await appendSyncLog({
      id: 'healthy',
      direction: 'pull',
      result: 'synced',
      details: { revision: 43 },
    });
    const dump = await buildSyncDebugDump();
    expect(dump.syncLog).toHaveLength(2);
    expect(dump.syncLog.find(({ id }) => id === 'missing')?.details).toEqual({
      unavailable: 'Recorded sync details are no longer available',
    });
    expect(dump.syncLog.find(({ id }) => id === 'healthy')?.details).toEqual({ revision: 43 });
  });

  it('includes metadata, pending counts, and every diagnostic store', async () => {
    const db = getLocalDb();
    tokenStore.write({
      accessToken: jwtForUser('user-123'),
      refreshToken: 'refresh',
      accessTokenExpiresIn: 900,
    });
    syncStateStore.reset('error');

    const pendingOp: OutboxEntry = {
      clientOpId: 'op-pending',
      entityClass: 'character',
      entityId: 'char-1',
      command: 'patch',
      coalesceKey: 'char-1|name',
      fieldPath: 'name',
      attemptedValue: 'New Name',
      validationVersion: 1,
      status: 'pending',
      enqueuedAt: new Date().toISOString(),
      attemptCount: 0,
    };
    const retryingOp: OutboxEntry = {
      ...pendingOp,
      clientOpId: 'op-retrying',
      coalesceKey: 'char-1|st',
      fieldPath: 'st',
      status: 'transient_retry',
      attemptCount: 2,
    };
    await db.outbox.bulkAdd([pendingOp, retryingOp]);

    const rejection: RejectionRecord = {
      id: 'rej-1',
      clientOpId: 'op-old',
      entityClass: 'character',
      entityId: 'char-1',
      reason: 'ST must be >= 1',
      status: 'rejected',
      createdAt: new Date().toISOString(),
    };
    await db.rejectionToasts.add(rejection);

    const logEntry: SyncLogEntry = {
      id: 'log-1',
      direction: 'push',
      result: 'synced',
      entityClass: 'character',
      entityId: 'char-1',
      command: 'patch',
      occurredAt: new Date().toISOString(),
    };
    await db.syncLog.add(logEntry);

    await db.syncCursors.add({ entityClass: 'character', revision: 42 });
    await db.characters.add({
      id: 'char-1',
      ownerId: 'user-123',
      campaignId: null,
      name: 'Someone Else Entirely',
    } as never);

    const dump = await buildSyncDebugDump();

    expect(dump.meta.userId).toBe('user-123');
    expect(dump.meta.syncIndicatorState).toBe('error');
    expect(dump.meta.onLine).toBe(true);
    expect(dump.meta.pendingCounts).toEqual({ pending: 1, inFlight: 0, transientRetry: 1 });
    expect(dump.meta.storeCounts.characters).toBe(1);
    expect(dump.meta.storeCounts.outbox).toBe(2);
    expect(dump.meta.storeCounts.rejectionToasts).toBe(1);
    expect(dump.meta.storeCounts.syncLog).toBe(1);

    expect(dump.outbox).toHaveLength(2);
    expect(dump.rejectionToasts).toHaveLength(1);
    expect(dump.syncLog).toHaveLength(1);
    expect(dump.syncCursors).toHaveLength(1);
  });

  it('never leaks the access token, and excludes entity-row payloads', async () => {
    const db = getLocalDb();
    const secretToken = 'super-secret-access-token-value';
    tokenStore.write({
      accessToken: `${btoa(JSON.stringify({ alg: 'none' }))}.${btoa(
        JSON.stringify({ sub: 'user-456' }),
      )}.${secretToken}`,
      refreshToken: 'refresh-should-also-never-appear',
      accessTokenExpiresIn: 900,
    });
    await db.characters.add({
      id: 'char-private',
      ownerId: 'user-456',
      campaignId: null,
      name: 'Private Character Name Should Not Leak',
    } as never);

    const dump = await buildSyncDebugDump();
    const serialized = JSON.stringify(dump);

    expect(serialized).not.toContain(secretToken);
    expect(serialized).not.toContain('refresh-should-also-never-appear');
    expect(serialized).not.toContain('Private Character Name Should Not Leak');
    // No entity-store keys on the dump at all -- only counts.
    expect(dump).not.toHaveProperty('characters');
    expect(dump).not.toHaveProperty('characterInventory');
  });

  it('reports null userId when no session is present', async () => {
    const dump = await buildSyncDebugDump();
    expect(dump.meta.userId).toBeNull();
  });

  it('masks queued values for a character the viewer lost access to', async () => {
    // A GM/manager can queue an edit against a player's sheet, so "the
    // user's own attempted edits" is not the same as "values the user
    // may still see" -- and this file gets handed to someone else.
    const db = getLocalDb();
    await db.characters.add({
      id: 'char-masked',
      ownerId: 'another-player',
      campaignId: 'camp-1',
      name: 'Masked',
      minimalViewMasked: true,
    } as never);
    await db.outbox.add({
      clientOpId: 'op-masked',
      entityClass: 'character_inventory',
      entityId: 'inv-1',
      parentId: 'char-masked',
      command: 'patch',
      coalesceKey: 'inv-1|notes',
      fieldPath: 'notes',
      attemptedValue: 'PRIVATE-AFTER-VALUE',
      prevValue: 'PRIVATE-BEFORE-VALUE',
      validationVersion: 1,
      status: 'pending',
      enqueuedAt: new Date().toISOString(),
      attemptCount: 0,
    } as never);

    const serialized = JSON.stringify(await buildSyncDebugDump());

    expect(serialized).not.toContain('PRIVATE-AFTER-VALUE');
    expect(serialized).not.toContain('PRIVATE-BEFORE-VALUE');
    // The op itself is still reported -- only its payload is masked.
    expect(serialized).toContain('op-masked');
  });

  it('masks a patch whose character was pruned entirely', async () => {
    const db = getLocalDb();
    await db.outbox.add({
      clientOpId: 'op-orphan',
      entityClass: 'character',
      entityId: 'char-gone',
      command: 'patch',
      coalesceKey: 'char-gone|st',
      fieldPath: 'st',
      attemptedValue: 'ORPHAN-VALUE',
      validationVersion: 1,
      status: 'pending',
      enqueuedAt: new Date().toISOString(),
      attemptCount: 0,
    } as never);

    const serialized = JSON.stringify(await buildSyncDebugDump());

    expect(serialized).not.toContain('ORPHAN-VALUE');
  });

  it('masks a queued child delete whose parent character was pruned', async () => {
    // enqueueDelete stores the entire removed row in prevValue, so a GM
    // deleting another player's trait leaves that whole row queued.
    const db = getLocalDb();
    await db.outbox.add({
      clientOpId: 'op-del',
      entityClass: 'character_trait',
      entityId: 'trait-1',
      parentId: 'char-gone',
      command: 'delete',
      coalesceKey: 'trait-1|',
      prevValue: { id: 'trait-1', name: 'DELETED-TRAIT-SECRET', notes: 'PRIVATE-NOTE' },
      validationVersion: 1,
      status: 'pending',
      enqueuedAt: new Date().toISOString(),
      attemptCount: 0,
    } as never);

    const serialized = JSON.stringify(await buildSyncDebugDump());

    expect(serialized).not.toContain('DELETED-TRAIT-SECRET');
    expect(serialized).not.toContain('PRIVATE-NOTE');
    expect(serialized).toContain('op-del');
  });

  it('masks rejection records for a masked character', async () => {
    // humanName on a child rejection reads `skill "Stealth"` / `item
    // "..."` -- private content, and this file gets handed to someone
    // else.
    const db = getLocalDb();
    await db.characters.add({
      id: 'char-masked',
      ownerId: 'another-player',
      campaignId: 'camp-1',
      name: 'Masked',
      minimalViewMasked: true,
    } as never);
    await db.rejectionToasts.add({
      id: 'rej-1',
      clientOpId: 'rej-1',
      entityClass: 'character_skill',
      entityId: 'skill-1',
      parentId: 'char-masked',
      humanName: 'skill "SECRET-SKILL-NAME"',
      reason: 'newer server revision',
      status: 'rejected',
      createdAt: new Date().toISOString(),
    } as never);

    const serialized = JSON.stringify(await buildSyncDebugDump());

    expect(serialized).not.toContain('SECRET-SKILL-NAME');
    expect(serialized).toContain('rej-1');
  });

  it('masks a journal snapshot written after the last sweep ran', async () => {
    // The offline-revert window: redactSyncLogForCharacters only runs
    // after a successful pull, so the export re-checks at read time.
    const db = getLocalDb();
    await db.characters.add({
      id: 'char-masked-2',
      ownerId: 'another-player',
      campaignId: 'camp-1',
      name: 'Masked',
      minimalViewMasked: true,
    } as never);
    await db.syncLog.add({
      id: 'log-fresh',
      direction: 'local',
      result: 'reverted',
      entityClass: 'character_trait',
      entityId: 'trait-1',
      parentId: 'char-masked-2',
      command: 'patch',
      previousValue: 'FRESH-SECRET-BEFORE',
      newValue: 'FRESH-SECRET-AFTER',
      occurredAt: new Date().toISOString(),
    } as never);

    const serialized = JSON.stringify(await buildSyncDebugDump());

    expect(serialized).not.toContain('FRESH-SECRET-BEFORE');
    expect(serialized).not.toContain('FRESH-SECRET-AFTER');
  });

  it('scrubs the private label, not just the values', async () => {
    // humanName is the row title and reads `item "Hidden Blade"` --
    // hiding before/after while exporting the label defeats the point.
    const db = getLocalDb();
    await db.characters.add({
      id: 'char-label',
      ownerId: 'another-player',
      campaignId: 'camp-1',
      name: 'Masked',
      minimalViewMasked: true,
    } as never);
    await db.outbox.add({
      clientOpId: 'op-label',
      entityClass: 'character_inventory',
      entityId: 'inv-9',
      parentId: 'char-label',
      command: 'patch',
      coalesceKey: 'inv-9|notes',
      fieldPath: 'notes',
      attemptedValue: 'x',
      humanName: 'item "HIDDEN-BLADE-NAME"',
      validationVersion: 1,
      status: 'pending',
      enqueuedAt: new Date().toISOString(),
      attemptCount: 0,
    } as never);

    const serialized = JSON.stringify(await buildSyncDebugDump());

    expect(serialized).not.toContain('HIDDEN-BLADE-NAME');
  });

  it('never exports build rollback rows or a masked review', async () => {
    const db = getLocalDb();
    await db.characters.put({ id: 'hero', ownerId: 'other', revision: 42 } as never);
    await db.outbox.add({
      clientOpId: 'apply',
      entityClass: 'character_build_application',
      entityId: 'build',
      parentId: 'hero',
      command: 'create',
      coalesceKey: 'build|:create',
      attemptedValue: { review: 'private review' },
      validationVersion: 1,
      status: 'pending',
      enqueuedAt: new Date().toISOString(),
      attemptCount: 0,
      localBuildUndo: {
        stats: { before: {}, after: {} },
        rows: [
          {
            kind: 'skill',
            id: 'skill',
            before: { notes: 'private notes' },
            after: { points: 4 },
          },
        ],
      },
    });
    expect(JSON.stringify(await buildSyncDebugDump())).not.toContain('private notes');
    await db.characters.update('hero', { minimalViewMasked: true });
    expect(JSON.stringify(await buildSyncDebugDump())).not.toContain('private');
    expect((await db.outbox.get('apply'))?.localBuildUndo?.rows[0]?.before?.notes).toBe(
      'private notes',
    );
  });

  it('masks a character kept only because its op is unsettled', async () => {
    // pruneInaccessibleLocally retains it, so the row is present and
    // minimalViewMasked is false -- accessRevoked is the only signal.
    const db = getLocalDb();
    await db.characters.add({
      id: 'char-revoked',
      ownerId: 'another-player',
      campaignId: 'camp-1',
      name: 'Revoked',
      accessRevoked: true,
    } as never);
    await db.outbox.add({
      clientOpId: 'op-revoked',
      entityClass: 'character',
      entityId: 'char-revoked',
      command: 'patch',
      coalesceKey: 'char-revoked|st',
      fieldPath: 'st',
      attemptedValue: 'REVOKED-SECRET-VALUE',
      validationVersion: 1,
      status: 'pending',
      enqueuedAt: new Date().toISOString(),
      attemptCount: 0,
    } as never);

    const serialized = JSON.stringify(await buildSyncDebugDump());

    expect(serialized).not.toContain('REVOKED-SECRET-VALUE');
  });

  it('leaves a speculative create alone — its row is absent by design', async () => {
    const db = getLocalDb();
    await db.outbox.add({
      clientOpId: 'op-create',
      entityClass: 'character',
      entityId: 'char-new',
      command: 'create',
      coalesceKey: 'char-new|',
      attemptedValue: { name: 'BRAND-NEW-CHARACTER' },
      validationVersion: 1,
      status: 'pending',
      enqueuedAt: new Date().toISOString(),
      attemptCount: 0,
    } as never);

    const serialized = JSON.stringify(await buildSyncDebugDump());

    expect(serialized).toContain('BRAND-NEW-CHARACTER');
  });
});
