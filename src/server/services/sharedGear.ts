/**
 * Group gear (campaign shared inventory). REST routes and the /sync
 * dispatcher share these services, so both doors apply the same
 * authorization, feature gate and validation (AGENTS.md S12). Every function
 * runs inside the caller's `withAudit` transaction.
 *
 * Any campaign member may write group gear while the campaign has it turned
 * on. Moving items to or from a character additionally needs write access to
 * that character, through the same lock path as inventory writes.
 */
import { isDeepStrictEqual } from 'node:util';
import { and, asc, eq, inArray, isNull, sql } from 'drizzle-orm';
import { HTTPException } from 'hono/http-exception';
import { groupGearEnabled } from '../../shared/domain/campaignRules.ts';
import {
  type SharedGearEntryFields,
  SharedGearTransferError,
  inventoryFromSharedGear,
  newSharedGearItem,
  sharedGearFromInventory,
  sharedGearRatings,
  sharedGearTakeQuantity,
} from '../../shared/domain/sharedGear.ts';
import {
  type SharedGearCreate,
  type SharedGearOut,
  type SharedGearSource,
  type SharedGearTake,
  type SharedGearUpdate,
  sharedGearDetails,
  sharedGearOut,
} from '../../shared/schemas/sharedGear.ts';
import { assertWrite, loadCharacterOr403 } from '../auth/permissions.ts';
import type { AuditTx } from '../db/auditContext.ts';
import {
  type DbCampaign,
  type DbCampaignSharedItem,
  campaignLibraryItems,
  campaignMemberships,
  campaignSharedItems,
  campaigns,
  inventoryItems,
} from '../db/schema.ts';
import { inventoryInsertValues } from './entityWrites.ts';
import { lockLibraryReferenceScope } from './libraryReferences.ts';

export const GROUP_GEAR_TURNED_OFF = 'Group gear is turned off for this campaign.';

type ReadTx = Pick<AuditTx, 'select'>;

/** The REST, MCP and cursor projection: numeric columns as numbers. */
export function sharedGearRowOut(row: DbCampaignSharedItem): SharedGearOut {
  return {
    id: row.id,
    campaignId: row.campaignId,
    name: row.name,
    quantity: row.quantity,
    weightLbs: Number(row.weightLbs),
    cost: Number(row.cost),
    ...sharedGearRatings(row),
    notes: row.notes,
    details: row.details,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
    revision: Number(row.revision),
  };
}

function transferError<T>(fn: () => T): T {
  try {
    return fn();
  } catch (err) {
    if (err instanceof SharedGearTransferError)
      throw new HTTPException(400, { message: err.message });
    throw err;
  }
}

/**
 * Authorize a group gear write: the campaign exists outside the recycle bin,
 * the actor holds any role in it, and group gear is turned on. The campaign
 * row stays share-locked until commit, so turning the feature off waits for
 * in-flight writes and every later write sees it off.
 */
export async function lockGroupGearCampaign(
  tx: AuditTx,
  campaignId: string,
  userId: string,
): Promise<DbCampaign> {
  const [campaign] = await tx
    .select()
    .from(campaigns)
    .where(and(eq(campaigns.id, campaignId), isNull(campaigns.deletedAt)))
    .for('share');
  if (!campaign) throw new HTTPException(404, { message: 'campaign not found' });
  if (campaign.ownerId !== userId) {
    const [membership] = await tx
      .select({ role: campaignMemberships.role })
      .from(campaignMemberships)
      .where(
        and(eq(campaignMemberships.campaignId, campaignId), eq(campaignMemberships.userId, userId)),
      )
      .for('share');
    if (!membership) throw new HTTPException(403, { message: 'forbidden' });
  }
  if (!groupGearEnabled(campaign.houseRules))
    throw new HTTPException(409, { message: GROUP_GEAR_TURNED_OFF });
  return campaign;
}

/**
 * Lock a character for an inventory transfer: the actor must be able to edit
 * it (inventory's write path) and it must belong to this campaign.
 */
async function lockTransferCharacter(
  tx: AuditTx,
  userId: string,
  campaignId: string,
  characterId: string,
): Promise<void> {
  assertWrite(await loadCharacterOr403(characterId, userId));
  const { parent } = await lockLibraryReferenceScope(tx, characterId, userId);
  if (parent.campaignId !== campaignId.toLowerCase())
    throw new HTTPException(400, { message: 'That character is not in this campaign.' });
}

export async function listSharedGear(tx: ReadTx, campaignId: string): Promise<SharedGearOut[]> {
  const rows = await tx
    .select()
    .from(campaignSharedItems)
    .where(eq(campaignSharedItems.campaignId, campaignId))
    .orderBy(asc(campaignSharedItems.name), asc(campaignSharedItems.id));
  return rows.map(sharedGearRowOut);
}

async function insertSharedGear(
  tx: AuditTx,
  campaignId: string,
  fields: SharedGearEntryFields,
  id: string | undefined,
): Promise<DbCampaignSharedItem> {
  const [created] = await tx
    .insert(campaignSharedItems)
    .values({
      ...(id ? { id } : {}),
      campaignId,
      name: fields.name,
      quantity: fields.quantity,
      weightLbs: String(fields.weightLbs),
      cost: String(fields.cost),
      ...sharedGearRatings(fields),
      notes: fields.notes,
      details: fields.details,
    })
    .returning();
  if (!created) throw new HTTPException(500, { message: 'insert failed' });
  return created;
}

/**
 * Add an entry, or give one from a character's inventory when `body.from` is
 * set. A give builds the stored entry from the character's rows (the body's
 * other fields are the client's optimistic copy) and removes what moved.
 */
export async function createSharedGear(
  tx: AuditTx,
  userId: string,
  campaignId: string,
  body: SharedGearCreate,
  id?: string,
): Promise<DbCampaignSharedItem> {
  const campaign = await lockGroupGearCampaign(tx, campaignId, userId);
  const { from, ...fields } = body;
  if (!from)
    return insertSharedGear(
      tx,
      campaignId,
      {
        ...fields,
        ...newSharedGearItem(fields, campaign.enforceLegalityClass),
        notes: fields.notes ?? null,
      },
      id,
    );
  return giveSharedGear(tx, userId, campaignId, from, id, fields);
}

async function giveSharedGear(
  tx: AuditTx,
  userId: string,
  campaignId: string,
  from: SharedGearSource,
  id: string | undefined,
  preview: Omit<SharedGearCreate, 'from'>,
): Promise<DbCampaignSharedItem> {
  await lockTransferCharacter(tx, userId, campaignId, from.characterId);
  const items = await tx
    .select()
    .from(inventoryItems)
    .where(eq(inventoryItems.characterId, from.characterId));
  const { entry, movedIds, partial } = transferError(() =>
    sharedGearFromInventory(items, from.inventoryItemId, from.quantity),
  );
  // An offline give must not publish notes or contents added on another
  // device since confirmation. REST gives request the current stored item.
  if (
    id &&
    preview.details &&
    (preview.name !== entry.name ||
      (preview.notes ?? null) !== entry.notes ||
      !isDeepStrictEqual(sharedGearRatings(preview), sharedGearRatings(entry)) ||
      !isDeepStrictEqual(preview.details, entry.details))
  )
    throw new HTTPException(409, {
      message: 'This item changed since you chose to give it. Review its details and try again.',
    });
  const created = await insertSharedGear(tx, campaignId, entry, id);
  if (partial)
    await tx
      .update(inventoryItems)
      .set({ quantity: sql`${inventoryItems.quantity} - ${entry.quantity}`, updatedAt: new Date() })
      .where(
        and(
          eq(inventoryItems.id, from.inventoryItemId),
          eq(inventoryItems.characterId, from.characterId),
        ),
      );
  else
    await tx
      .delete(inventoryItems)
      .where(
        and(inArray(inventoryItems.id, movedIds), eq(inventoryItems.characterId, from.characterId)),
      );
  return created;
}

/** Field edits. Returns null when the entry is not in this campaign. */
export async function updateSharedGear(
  tx: AuditTx,
  userId: string,
  campaignId: string,
  id: string,
  body: SharedGearUpdate,
): Promise<DbCampaignSharedItem | null> {
  const campaign = await lockGroupGearCampaign(tx, campaignId, userId);
  const [updated] = await tx
    .update(campaignSharedItems)
    .set(sharedGearUpdateValues(body, campaign.enforceLegalityClass))
    .where(sharedGearWhere(campaignId, id))
    .returning();
  return updated ?? null;
}

/** Column updates for a validated `sharedGearUpdate` body. */
function sharedGearUpdateValues(
  body: SharedGearUpdate,
  enforceLegalityClass: boolean,
): Partial<typeof campaignSharedItems.$inferInsert> {
  return {
    ...(body.name !== undefined ? { name: body.name } : {}),
    ...(body.quantity !== undefined ? { quantity: body.quantity } : {}),
    ...(body.weightLbs !== undefined ? { weightLbs: String(body.weightLbs) } : {}),
    ...(body.cost !== undefined ? { cost: String(body.cost) } : {}),
    ...(body.techLevel !== undefined ? { techLevel: body.techLevel } : {}),
    ...(body.superscience !== undefined ? { superscience: body.superscience } : {}),
    ...(enforceLegalityClass && body.legalityClass !== undefined
      ? { legalityClass: body.legalityClass }
      : {}),
    ...(body.notes !== undefined ? { notes: body.notes } : {}),
    updatedAt: new Date(),
  };
}

export function sharedGearWhere(campaignId: string, id: string) {
  return and(eq(campaignSharedItems.id, id), eq(campaignSharedItems.campaignId, campaignId));
}

/** Remove an entry. Returns false when it is not in this campaign. */
export async function deleteSharedGear(
  tx: AuditTx,
  userId: string,
  campaignId: string,
  id: string,
): Promise<boolean> {
  await lockGroupGearCampaign(tx, campaignId, userId);
  const removed = await tx
    .delete(campaignSharedItems)
    .where(sharedGearWhere(campaignId, id))
    .returning({ id: campaignSharedItems.id });
  return removed.length > 0;
}

export interface SharedGearTakeResult {
  /** The remaining entry; null when the whole entry was taken. */
  readonly entry: DbCampaignSharedItem | null;
  readonly inventoryItemIds: string[];
}

// Stock can change between review and replay: take the explicit quantity
// if still available, but never substitute a different item or new notes.
const reviewedTake = sharedGearOut.pick({
  name: true,
  notes: true,
  weightLbs: true,
  cost: true,
  techLevel: true,
  superscience: true,
  legalityClass: true,
  details: true,
});

/**
 * Take part or all of an entry into a character's inventory. Omitted
 * `itemIds` are generated by the database. A retried take whose item ids
 * already exist on the character is recognized as applied and changes
 * nothing.
 */
export async function takeSharedGear(
  tx: AuditTx,
  userId: string,
  campaignId: string,
  id: string,
  body: SharedGearTake,
  reviewed?: unknown,
): Promise<SharedGearTakeResult> {
  await lockGroupGearCampaign(tx, campaignId, userId);
  await lockTransferCharacter(tx, userId, campaignId, body.characterId);
  const [current] = await tx
    .select()
    .from(campaignSharedItems)
    .where(sharedGearWhere(campaignId, id))
    .for('update');

  const requestedIds = body.itemIds?.map((itemId) => itemId.toLowerCase());
  if (requestedIds && new Set(requestedIds).size !== requestedIds.length)
    throw new HTTPException(400, { message: 'The new inventory ids must be distinct.' });
  if (requestedIds) {
    const existing = await tx
      .select({ id: inventoryItems.id, characterId: inventoryItems.characterId })
      .from(inventoryItems)
      .where(inArray(inventoryItems.id, requestedIds));
    if (existing.length > 0) {
      const root = existing.find((item) => item.id === requestedIds[0]);
      if (root?.characterId === body.characterId.toLowerCase())
        return { entry: current ?? null, inventoryItemIds: requestedIds };
      throw new HTTPException(409, { message: 'Those inventory item ids are already in use.' });
    }
  }
  if (!current) throw new HTTPException(404, { message: 'That item is no longer in group gear.' });

  const fields = {
    name: current.name,
    quantity: current.quantity,
    weightLbs: Number(current.weightLbs),
    cost: Number(current.cost),
    ...sharedGearRatings(current),
    notes: current.notes,
    details: sharedGearDetails.parse(current.details),
  };
  if (reviewed !== undefined) {
    const { quantity: _stock, ...item } = fields;
    const seen = reviewedTake.parse(reviewed);
    if (!isDeepStrictEqual({ ...seen, ...sharedGearRatings(seen) }, item))
      throw new HTTPException(409, { message: 'This item changed. Review it before taking it.' });
  }
  const quantity = transferError(() => sharedGearTakeQuantity(fields, body.quantity));
  const itemIds =
    requestedIds ??
    (
      await tx.execute<{ id: string }>(
        sql`select uuidv7() as id from generate_series(1, ${fields.details.contents.length + 1})`,
      )
    ).rows.map((row) => row.id);
  const rows = transferError(() =>
    inventoryFromSharedGear(fields, { quantity, itemIds, location: body.location }),
  );

  // Library links survive only while the definition still exists in this
  // campaign. The item is owned data, not a new library adoption.
  const linked = [
    ...new Set(rows.flatMap((row) => (row.libraryItemId ? [row.libraryItemId] : []))),
  ];
  const known = new Set(
    linked.length === 0
      ? []
      : (
          await tx
            .select({ id: campaignLibraryItems.id })
            .from(campaignLibraryItems)
            .where(
              and(
                inArray(campaignLibraryItems.id, linked),
                eq(campaignLibraryItems.campaignId, campaignId),
                eq(campaignLibraryItems.restricted, false),
                eq(campaignLibraryItems.status, 'complete'),
                inArray(campaignLibraryItems.role, ['definition', 'template']),
              ),
            )
        ).map((row) => row.id),
  );
  await tx.insert(inventoryItems).values(
    rows.map((row) =>
      inventoryInsertValues(
        {
          ...row,
          libraryItemId:
            row.libraryItemId && known.has(row.libraryItemId.toLowerCase())
              ? row.libraryItemId
              : null,
        },
        { characterId: body.characterId, id: row.id },
      ),
    ),
  );

  if (quantity === current.quantity) {
    await tx.delete(campaignSharedItems).where(sharedGearWhere(campaignId, id));
    return { entry: null, inventoryItemIds: itemIds };
  }
  const [remaining] = await tx
    .update(campaignSharedItems)
    .set({ quantity: current.quantity - quantity, updatedAt: new Date() })
    .where(sharedGearWhere(campaignId, id))
    .returning();
  return { entry: remaining ?? null, inventoryItemIds: itemIds };
}
