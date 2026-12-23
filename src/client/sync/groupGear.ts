/**
 * Group gear (a campaign's shared inventory) through the outbox (AGENTS.md
 * S1). Add and remove are ordinary `campaign_shared_item` creates and
 * deletes; field edits use `enqueueFieldPatch` with the campaign id.
 *
 * A give or take moves items between a character's inventory and the pool
 * as ONE operation the server applies in one transaction. Both sides change
 * locally in one Dexie transaction with that operation, built by the same
 * shared functions the server uses so the optimistic result matches its own.
 * The operation carries a local-only undo journal: a refusal restores both
 * sides (`revertGroupGear` in the orchestrator).
 */
import { groupGearEnabled } from '../../shared/domain/campaignRules.ts';
import {
  SharedGearTransferError,
  inventoryFromSharedGear,
  inventorySubtree,
  newSharedGearItem,
  sharedGearFromInventory,
  sharedGearLabel,
  sharedGearRatings,
  sharedGearTakeQuantity,
} from '../../shared/domain/sharedGear.ts';
import {
  type SharedGearCreate,
  type SharedGearOut,
  localGroupGearUndo,
  sharedGearCreate,
} from '../../shared/schemas/sharedGear.ts';
import { type LocalCharacterInventory, coalesceKey, getLocalDb } from '../db/dexie.ts';
import { draftValuesEqual } from '../drafts/draftValues.ts';
import { assertWritableSession } from '../lib/guestSession.ts';
import { makeFlashKey } from './flashBus.ts';
import { GROUP_GEAR_TAKE_FIELD } from './groupGearOps.ts';
import {
  enqueueCreate,
  enqueueDelete,
  inventoryOrderTime,
  newBatchId,
  newClientId,
} from './outbox.ts';

/** Refuse a change if group gear is off; return the separate LC setting. */
async function assertGroupGearOn(campaignId: string): Promise<boolean> {
  const campaign = await getLocalDb().campaigns.get(campaignId);
  if (campaign && !groupGearEnabled(campaign.houseRules))
    throw new SharedGearTransferError('Group gear is turned off for this campaign.');
  return campaign?.enforceLegalityClass !== false;
}

/** Transfers need the feature and a character in the entry's campaign. */
async function assertTransferAllowed(campaignId: string, characterId: string): Promise<void> {
  await assertGroupGearOn(campaignId);
  const character = await getLocalDb().characters.get(characterId);
  if (!character) throw new SharedGearTransferError('That character is not available here.');
  if (character.campaignId?.toLowerCase() !== campaignId.toLowerCase())
    throw new SharedGearTransferError(`${character.name} isn't in this campaign.`);
}

export async function enqueueAddGroupGear(args: {
  campaignId: string;
  entityId: string;
  body: Omit<SharedGearCreate, 'from'>;
}): Promise<void> {
  assertWritableSession();
  const enforceLegalityClass = await assertGroupGearOn(args.campaignId);
  const body = sharedGearCreate.parse(args.body);
  await enqueueCreate({
    entityClass: 'campaign_shared_item',
    entityId: args.entityId,
    campaignId: args.campaignId,
    // The stored row's shape, so the speculative row reads like a synced one.
    attemptedValue: {
      name: body.name,
      quantity: body.quantity,
      weightLbs: body.weightLbs,
      cost: body.cost,
      notes: body.notes ?? null,
      ...newSharedGearItem(body, enforceLegalityClass),
    },
    humanName: `group gear "${body.name}"`,
  });
}

/** Throws SharedGearTransferError (no queueing) when the local inventory shows the give is invalid. */
export async function enqueueGiveToGroupGear(args: {
  campaignId: string;
  characterId: string;
  inventoryItemId: string;
  quantity?: number | undefined;
  reviewed?: readonly Pick<
    LocalCharacterInventory,
    | 'id'
    | 'parentId'
    | 'name'
    | 'quantity'
    | 'notes'
    | 'equipped'
    | 'techLevel'
    | 'superscience'
    | 'legalityClass'
  >[];
  entityId?: string;
}): Promise<{ entryId: string; label: string }> {
  assertWritableSession();
  const db = getLocalDb();
  const entryId = args.entityId ?? newClientId();
  return db.transaction(
    'rw',
    [db.outbox, db.campaigns, db.characters, db.characterInventory, db.campaignSharedItems],
    async () => {
      await assertTransferAllowed(args.campaignId, args.characterId);
      const items = await db.characterInventory
        .where('characterId')
        .equals(args.characterId)
        .toArray();
      if (args.reviewed) {
        const current = inventorySubtree(items, args.inventoryItemId);
        if (
          current.length !== args.reviewed.length ||
          args.reviewed.some((seen, index) => {
            const item = current[index];
            return (
              !item ||
              item.id !== seen.id ||
              item.parentId !== seen.parentId ||
              item.name !== seen.name ||
              item.notes !== seen.notes ||
              item.quantity !== seen.quantity ||
              item.equipped !== seen.equipped ||
              !draftValuesEqual(sharedGearRatings(item), sharedGearRatings(seen))
            );
          })
        )
          throw new SharedGearTransferError(
            'Inventory changed. Close this dialog and review the item before giving it.',
          );
      }
      const { entry, movedIds, partial } = sharedGearFromInventory(
        items,
        args.inventoryItemId,
        args.quantity,
      );
      const byId = new Map(items.map((item) => [item.id.toLowerCase(), item]));
      const source = byId.get(args.inventoryItemId.toLowerCase()) as LocalCharacterInventory;
      const now = await inventoryOrderTime(args.characterId, entryId);
      const inventory = partial
        ? [{ before: source, after: { quantity: source.quantity - entry.quantity } }]
        : movedIds.map((id) => ({
            before: byId.get(id.toLowerCase()) as LocalCharacterInventory,
            after: null,
          }));
      if (partial)
        await db.characterInventory.update(source.id, {
          quantity: source.quantity - entry.quantity,
          updatedAt: now,
        });
      else await db.characterInventory.bulkDelete(movedIds);
      await db.campaignSharedItems.add({
        id: entryId,
        campaignId: args.campaignId,
        ...entry,
        createdAt: now,
        updatedAt: now,
        revision: -1,
      });
      const label = sharedGearLabel(entry.name, entry.quantity);
      await db.outbox.add({
        clientOpId: newClientId(),
        entityClass: 'campaign_shared_item',
        entityId: entryId,
        command: 'create',
        coalesceKey: `${coalesceKey(entryId, undefined)}:create`,
        // The server rebuilds the entry from its own rows; the body is the
        // optimistic copy it validates.
        attemptedValue: {
          ...entry,
          from: {
            characterId: args.characterId,
            inventoryItemId: source.id,
            quantity: entry.quantity,
          },
        },
        parentId: args.campaignId,
        validationVersion: 1,
        status: 'pending',
        enqueuedAt: now,
        attemptCount: 0,
        humanName: `Give ${label}`,
        batchId: newBatchId(),
        localGroupGearUndo: localGroupGearUndo.parse({ inventory }),
      });
      return { entryId, label };
    },
  );
}

/** Throws SharedGearTransferError when the local entry shows the take is invalid. */
export async function enqueueTakeFromGroupGear(args: {
  campaignId: string;
  entryId: string;
  characterId: string;
  reviewed?: SharedGearOut;
  quantity?: number | undefined;
  location: 'carried' | 'stashed';
}): Promise<{ inventoryItemIds: string[]; label: string }> {
  assertWritableSession();
  const db = getLocalDb();
  return db.transaction(
    'rw',
    [db.outbox, db.campaigns, db.characters, db.characterInventory, db.campaignSharedItems],
    async () => {
      await assertTransferAllowed(args.campaignId, args.characterId);
      const entry = await db.campaignSharedItems.get(args.entryId);
      if (!entry || entry.campaignId.toLowerCase() !== args.campaignId.toLowerCase())
        throw new SharedGearTransferError('That item is no longer in group gear.');
      if (
        args.reviewed &&
        (entry.name !== args.reviewed.name ||
          entry.notes !== args.reviewed.notes ||
          entry.cost !== args.reviewed.cost ||
          entry.weightLbs !== args.reviewed.weightLbs ||
          !draftValuesEqual(sharedGearRatings(entry), sharedGearRatings(args.reviewed)) ||
          !draftValuesEqual(entry.details, args.reviewed.details))
      )
        throw new SharedGearTransferError(
          'This item changed. Close this dialog and review the item before taking it.',
        );
      const quantity = sharedGearTakeQuantity(entry, args.quantity);
      const itemIds = [entry, ...entry.details.contents].map(() => newClientId());
      const now = await inventoryOrderTime(args.characterId, entry.id);
      const rows = inventoryFromSharedGear(entry, {
        quantity,
        itemIds,
        location: args.location,
      });
      // The shared builder fills every stored column; its create type only
      // marks the schema defaults optional.
      await db.characterInventory.bulkAdd(
        rows.map(
          (row) =>
            ({
              ...row,
              characterId: args.characterId,
              createdAt: now,
              updatedAt: now,
              revision: -1,
            }) as LocalCharacterInventory,
        ),
      );
      if (quantity === entry.quantity) await db.campaignSharedItems.delete(entry.id);
      else
        await db.campaignSharedItems.update(entry.id, {
          quantity: entry.quantity - quantity,
          updatedAt: now,
        });
      const label = sharedGearLabel(entry.name, quantity);
      const clientOpId = newClientId();
      await db.outbox.add({
        clientOpId,
        entityClass: 'campaign_shared_item',
        entityId: entry.id,
        command: 'patch',
        // Unique: a later take queues behind this one, never replaces it.
        coalesceKey: `${coalesceKey(entry.id, GROUP_GEAR_TAKE_FIELD)}:${clientOpId}`,
        fieldPath: GROUP_GEAR_TAKE_FIELD,
        attemptedValue: {
          characterId: args.characterId,
          quantity,
          location: args.location,
          itemIds,
        },
        // The whole entry before the take, restored if the take is refused.
        prevValue: entry,
        parentId: args.campaignId,
        validationVersion: 1,
        status: 'pending',
        enqueuedAt: now,
        attemptCount: 0,
        humanName: `Take ${label}`,
        flashKey: makeFlashKey('campaign_shared_item', entry.id, 'entry'),
        batchId: newBatchId(),
        localGroupGearUndo: localGroupGearUndo.parse({ createdInventoryIds: itemIds }),
      });
      return { inventoryItemIds: itemIds, label };
    },
  );
}

export async function enqueueRemoveGroupGear(args: {
  campaignId: string;
  entryId: string;
  reviewed: SharedGearOut;
}): Promise<void> {
  assertWritableSession();
  const db = getLocalDb();
  await db.transaction('rw', [db.outbox, db.campaigns, db.campaignSharedItems], async () => {
    await assertGroupGearOn(args.campaignId);
    const entry = await db.campaignSharedItems.get(args.entryId);
    if (!entry || entry.campaignId !== args.campaignId)
      throw new SharedGearTransferError('That item is no longer in group gear.');
    if (!draftValuesEqual(entry, args.reviewed))
      throw new SharedGearTransferError('This item changed. Review it before removing it.');
    await enqueueDelete({
      entityClass: 'campaign_shared_item',
      entityId: entry.id,
      campaignId: args.campaignId,
      prevValue: entry,
      humanName: `group gear "${entry.name}"`,
    });
  });
}
