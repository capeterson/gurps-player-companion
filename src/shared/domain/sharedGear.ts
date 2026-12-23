import type { InventoryItemCreate } from '../schemas/inventory.ts';
import {
  SHARED_GEAR_CONTENTS_MAX,
  type SharedGearDetails,
  sharedGearDetails,
} from '../schemas/sharedGear.ts';

/**
 * Group gear (campaign shared inventory) transfers. Shared by the server,
 * which applies a transfer in one transaction, and the client, which applies
 * the same transfer optimistically to IndexedDB. Both sides must build
 * identical entries, so ordering here is deterministic.
 */

type SharedGearRatings = Pick<InventoryItemCreate, 'techLevel' | 'superscience' | 'legalityClass'>;

/** Normalize absent values on old local rows and transfer previews. */
export function sharedGearRatings(item: SharedGearRatings) {
  return {
    techLevel: item.techLevel ?? null,
    superscience: item.superscience ?? false,
    legalityClass: item.legalityClass ?? null,
  };
}

/** A manual addition is an acquisition, including any bundled contents. */
export function newSharedGearItem(
  item: SharedGearRatings & { readonly details?: SharedGearDetails | undefined },
  enforceLegalityClass: boolean,
) {
  const ratings = sharedGearRatings(item);
  const details = item.details ?? sharedGearDetails.parse({});
  if (enforceLegalityClass) return { ...ratings, details };
  return {
    ...ratings,
    legalityClass: null,
    details: details.contents.some((content) => content.legalityClass != null)
      ? {
          ...details,
          contents: details.contents.map((content) =>
            content.legalityClass == null ? content : { ...content, legalityClass: null },
          ),
        }
      : details,
  };
}

/** The inventory row fields a transfer reads; numeric columns may be strings. */
export interface SharedGearInventoryRow extends SharedGearRatings {
  readonly id: string;
  readonly parentId: string | null;
  readonly name: string;
  readonly quantity: number;
  readonly weightLbs: number | string;
  readonly cost: number | string;
  readonly notes: string | null;
  readonly isContainer: boolean;
  readonly hideawayCapacityLbs: number | string;
  readonly weightReductionPercent: number;
  readonly isArmor: boolean;
  readonly armor: unknown;
  readonly weaponData: unknown;
  readonly powerstoneData: unknown;
  readonly magicItemData: unknown;
  readonly enchantments: unknown;
  readonly libraryItemId: string | null;
  readonly pricingResolution?: unknown;
}

/** The stored fields of a group gear entry. */
export interface SharedGearEntryFields extends SharedGearRatings {
  readonly name: string;
  readonly quantity: number;
  readonly weightLbs: number;
  readonly cost: number;
  readonly notes: string | null;
  readonly details: SharedGearDetails;
}

export type SharedGearTakeLocation = 'carried' | 'stashed';

/** A transfer the client can tell is invalid before queueing it. */
export class SharedGearTransferError extends Error {}

/** `root` and its descendants: root first, then depth-first with siblings by id. */
export function inventorySubtree<
  T extends { readonly id: string; readonly parentId: string | null },
>(items: readonly T[], rootId: string): T[] {
  const key = (id: string) => id.toLowerCase();
  const root = items.find((item) => key(item.id) === key(rootId));
  if (!root) return [];
  const byParent = new Map<string, T[]>();
  for (const item of items) {
    if (!item.parentId) continue;
    const siblings = byParent.get(key(item.parentId)) ?? [];
    siblings.push(item);
    byParent.set(key(item.parentId), siblings);
  }
  const out: T[] = [];
  const seen = new Set<string>();
  const visit = (item: T) => {
    if (seen.has(key(item.id))) return;
    seen.add(key(item.id));
    out.push(item);
    const children = byParent.get(key(item.id));
    if (!children) return;
    children.sort((a, b) => key(a.id).localeCompare(key(b.id)));
    for (const child of children) visit(child);
  };
  visit(root);
  return out;
}

function itemData(row: SharedGearInventoryRow) {
  return {
    isContainer: row.isContainer,
    hideawayCapacityLbs: Number(row.hideawayCapacityLbs),
    weightReductionPercent: row.weightReductionPercent,
    isArmor: row.isArmor,
    armor: row.armor ?? null,
    weaponData: row.weaponData ?? null,
    powerstoneData: row.powerstoneData ?? null,
    magicItemData: row.magicItemData ?? null,
    enchantments: row.enchantments ?? [],
    libraryItemId: row.libraryItemId ?? null,
    pricingResolution: row.pricingResolution ?? null,
  };
}

/**
 * Whether part of a stack may move on its own. Containers holding items move
 * whole, and so do items with stored state (a powerstone's energy) that a
 * split would duplicate.
 */
export function canSplitStack(item: {
  readonly quantity: number;
  readonly powerstoneData?: unknown;
  readonly hasContents: boolean;
}): boolean {
  return item.quantity > 1 && !item.hasContents && (item.powerstoneData ?? null) === null;
}

/**
 * Build the group gear entry for giving `quantity` of an inventory item
 * (omitted: the whole stack). Nested items travel with a whole container.
 * Content keys are the source row ids, so the result is order-independent.
 */
export function sharedGearFromInventory(
  items: readonly SharedGearInventoryRow[],
  rootId: string,
  quantity?: number,
): { entry: SharedGearEntryFields; movedIds: string[]; partial: boolean } {
  const subtree = inventorySubtree(items, rootId);
  const root = subtree[0];
  if (!root) throw new SharedGearTransferError('That item is no longer in this inventory.');
  if (root.quantity < 1) throw new SharedGearTransferError(`${root.name} has no quantity to give.`);
  const contents = subtree.slice(1);
  if (contents.length > SHARED_GEAR_CONTENTS_MAX)
    throw new SharedGearTransferError(
      `${root.name} holds more than ${SHARED_GEAR_CONTENTS_MAX} items. Move some out first.`,
    );
  const moved = quantity ?? root.quantity;
  if (!Number.isInteger(moved) || moved < 1 || moved > root.quantity)
    throw new SharedGearTransferError(
      `Choose a quantity from 1 to ${root.quantity} for ${root.name}.`,
    );
  const partial = moved < root.quantity;
  if (
    partial &&
    !canSplitStack({
      quantity: root.quantity,
      powerstoneData: root.powerstoneData,
      hasContents: contents.length > 0,
    })
  )
    throw new SharedGearTransferError(`${root.name} can only be moved whole.`);
  const rootKey = root.id.toLowerCase();
  const details = sharedGearDetails.parse({
    ...itemData(root),
    contents: contents.map((item) => ({
      key: item.id.toLowerCase(),
      parentKey:
        item.parentId === null || item.parentId.toLowerCase() === rootKey
          ? null
          : item.parentId.toLowerCase(),
      name: item.name,
      quantity: item.quantity,
      weightLbs: Number(item.weightLbs),
      cost: Number(item.cost),
      notes: item.notes,
      // Absent/defaulted child ratings retain the shape of older transfer previews.
      ...(item.techLevel != null ? { techLevel: item.techLevel } : {}),
      ...(item.superscience ? { superscience: true } : {}),
      ...(item.legalityClass != null ? { legalityClass: item.legalityClass } : {}),
      ...itemData(item),
    })),
  });
  return {
    entry: {
      name: root.name,
      quantity: moved,
      weightLbs: Number(root.weightLbs),
      cost: Number(root.cost),
      ...sharedGearRatings(root),
      notes: root.notes,
      details,
    },
    movedIds: partial ? [] : subtree.map((item) => item.id),
    partial,
  };
}

/** New inventory rows for taking `quantity` of an entry, taken item first. */
export function inventoryFromSharedGear(
  entry: SharedGearEntryFields,
  args: {
    readonly quantity: number;
    readonly itemIds: readonly string[];
    readonly location: SharedGearTakeLocation;
  },
): Array<InventoryItemCreate & { id: string; parentId: string | null }> {
  const { contents, ...rootData } = entry.details;
  if (args.itemIds.length !== contents.length + 1)
    throw new SharedGearTransferError('The new inventory ids do not match the item and contents.');
  const ids = new Map<string, string>();
  contents.forEach((content, index) => ids.set(content.key, args.itemIds[index + 1] as string));
  const rootId = args.itemIds[0] as string;
  const root = {
    id: rootId,
    name: entry.name,
    quantity: args.quantity,
    weightLbs: entry.weightLbs,
    cost: entry.cost,
    ...sharedGearRatings(entry),
    notes: entry.notes,
    parentId: null,
    externalLocation: null,
    worn: args.location === 'carried',
    equipped: false,
    ...rootData,
  };
  return [
    root,
    ...contents.map(({ key, parentKey, ...content }) => ({
      ...content,
      id: ids.get(key) as string,
      parentId: parentKey === null ? rootId : (ids.get(parentKey) ?? rootId),
      externalLocation: null,
      worn: false,
      equipped: false,
    })),
  ];
}

/** Validate a take before applying it; returns the quantity taken. */
export function sharedGearTakeQuantity(
  entry: Pick<SharedGearEntryFields, 'name' | 'quantity' | 'details'>,
  requested: number | undefined,
): number {
  const quantity = requested ?? entry.quantity;
  if (!Number.isInteger(quantity) || quantity < 1)
    throw new SharedGearTransferError(`Choose a quantity of at least 1 for ${entry.name}.`);
  if (quantity > entry.quantity)
    throw new SharedGearTransferError(
      `Couldn't take ${quantity} × ${entry.name} — only ${entry.quantity} remain.`,
    );
  if (
    quantity < entry.quantity &&
    !canSplitStack({
      quantity: entry.quantity,
      powerstoneData: entry.details.powerstoneData,
      hasContents: entry.details.contents.length > 0,
    })
  )
    throw new SharedGearTransferError(`${entry.name} can only be taken whole.`);
  return quantity;
}

/** Gross weight and value of an entry: the stack plus everything inside it. */
export function sharedGearTotals(
  entry: Pick<SharedGearEntryFields, 'quantity' | 'weightLbs' | 'cost' | 'details'>,
): { weightLbs: number; value: number } {
  let weightLbs = entry.quantity * entry.weightLbs;
  let value = entry.quantity * entry.cost;
  for (const content of entry.details.contents) {
    weightLbs += content.quantity * content.weightLbs;
    value += content.quantity * content.cost;
  }
  return { weightLbs, value };
}

/** "4 × Healing potion" or "Travel chest". */
export function sharedGearLabel(name: string, quantity: number): string {
  return quantity === 1 ? name : `${quantity} × ${name}`;
}
