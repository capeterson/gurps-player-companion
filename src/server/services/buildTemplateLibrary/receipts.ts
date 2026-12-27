/**
 * Immutable build receipts. Server order for Apply: find the receipt before any
 * stale check, so an authorized identical retry succeeds even after the
 * template is gone; otherwise apply and insert in the same audited transaction.
 */
import { isDeepStrictEqual } from 'node:util';
import { eq, sql } from 'drizzle-orm';
import {
  type BuildApplyCommandV1,
  type BuildReceiptV1,
  buildReceipt,
} from '../../../shared/schemas/buildTemplate.ts';
import type { AuditTx } from '../../db/auditContext.ts';
import { characterBuildReceipts } from '../../db/schema.ts';

export interface StoredBuildReceipt {
  readonly characterId: string;
  readonly receipt: BuildReceiptV1;
}

/**
 * Serializes attempts with one applicationId until the transaction ends, then
 * returns what an earlier attempt stored. Call after the campaign and character
 * locks, and authorize the caller before acting on the result.
 */
export async function findBuildReceipt(
  tx: AuditTx,
  applicationId: string,
): Promise<StoredBuildReceipt | null> {
  await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${applicationId}::text, 0))`);
  const [row] = await tx
    .select()
    .from(characterBuildReceipts)
    .where(eq(characterBuildReceipts.id, applicationId));
  return row ? { characterId: row.characterId, receipt: buildReceipt.parse(row.receipt) } : null;
}

/** A retry is the same actor, character and command; anything else reuses the ID. */
export function isBuildRetry(
  stored: StoredBuildReceipt,
  actorId: string,
  characterId: string,
  command: BuildApplyCommandV1,
): boolean {
  return (
    stored.characterId === characterId &&
    stored.receipt.actorId === actorId &&
    // Compare as stored: jsonb drops undefined members.
    isDeepStrictEqual(stored.receipt.command, JSON.parse(JSON.stringify(command)))
  );
}

/** Keyed by `command.applicationId`; a second insert raises a unique violation. */
export async function insertBuildReceipt(tx: AuditTx, receipt: BuildReceiptV1): Promise<void> {
  const value = buildReceipt.parse(receipt);
  await tx.insert(characterBuildReceipts).values({
    id: value.command.applicationId,
    characterId: value.command.review.characterId,
    receipt: value,
  });
}
