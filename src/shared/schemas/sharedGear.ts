import { z } from 'zod';
import { pricingResolution } from './calculation.ts';
import { revision, timestamps, uuid } from './common.ts';
import {
  armorData,
  enchantmentRef,
  inventoryItemCreate,
  magicItemData,
  powerstoneData,
  weaponData,
} from './inventory.ts';

/** Most nested items one group gear entry may carry with it. */
export const SHARED_GEAR_CONTENTS_MAX = 500;

const itemName = z.string().trim().min(1).max(160);
const itemQuantity = z.number().int().min(1).max(1_000_000);
const unitWeight = inventoryItemCreate.shape.weightLbs.unwrap();
const unitCost = inventoryItemCreate.shape.cost.unwrap();
const itemNotes = inventoryItemCreate.shape.notes.unwrap();
const equipmentRatings = inventoryItemCreate.pick({
  techLevel: true,
  superscience: true,
  legalityClass: true,
}).shape;

/**
 * Everything an inventory row carries besides its name, quantity, unit weight,
 * unit cost, notes, location and equipped state. Preserved verbatim while the
 * item sits in group gear so taking it back restores the same item.
 */
const sharedGearItemData = {
  isContainer: z.boolean().default(false),
  hideawayCapacityLbs: z.number().min(0).max(1_000_000).default(0),
  weightReductionPercent: z.number().int().min(0).max(100).default(0),
  isArmor: z.boolean().default(false),
  armor: armorData.nullable().default(null),
  weaponData: weaponData.nullable().default(null),
  powerstoneData: powerstoneData.nullable().default(null),
  magicItemData: magicItemData.nullable().default(null),
  enchantments: z.array(enchantmentRef).max(50).default([]),
  libraryItemId: uuid.nullable().default(null),
  pricingResolution: pricingResolution.nullable().default(null),
};

/**
 * One item nested inside a group gear entry. `key` is local to the entry;
 * `parentKey` names the containing item (`null` = directly inside the entry).
 * A flat list keeps the stored and documented shape non-recursive.
 */
export const sharedGearContent = z
  .object({
    key: z.string().min(1).max(40),
    parentKey: z.string().min(1).max(40).nullable(),
    name: itemName,
    // Contents keep zero-quantity rows exactly as the character stored them.
    quantity: z.number().int().min(0).max(1_000_000),
    weightLbs: unitWeight,
    cost: unitCost,
    ...equipmentRatings,
    notes: itemNotes.default(null),
    ...sharedGearItemData,
  })
  .strict();

/**
 * `campaign_shared_items.details`: the preserved item data of the entry
 * itself plus its nested contents. Validated at every write boundary.
 */
export const sharedGearDetails = z
  .object({
    ...sharedGearItemData,
    contents: z.array(sharedGearContent).max(SHARED_GEAR_CONTENTS_MAX).default([]),
  })
  .strict()
  .superRefine((details, ctx) => {
    const parents = new Map<string, string | null>();
    const containers = new Set<string>();
    for (const content of details.contents) {
      if (parents.has(content.key))
        ctx.addIssue({ code: 'custom', message: 'duplicate content key', path: ['contents'] });
      parents.set(content.key, content.parentKey);
      if (content.isContainer) containers.add(content.key);
    }
    // Accept any ordering, but every path must end at the root. Memoize
    // checked paths so even a deeply nested bundle takes one pass.
    const checked = new Set<string>();
    for (const content of details.contents) {
      const path = new Set<string>();
      let key: string | null = content.key;
      while (key !== null && !checked.has(key)) {
        if (path.has(key)) {
          ctx.addIssue({ code: 'custom', message: 'circular content parent', path: ['contents'] });
          return;
        }
        path.add(key);
        key = parents.get(key) ?? null;
        if (key !== null && !containers.has(key)) {
          ctx.addIssue({
            code: 'custom',
            message: 'content parent must be a container in this entry',
            path: ['contents'],
          });
          return;
        }
      }
      for (const visited of path) checked.add(visited);
    }
    if (details.contents.length > 0 && !details.isContainer)
      ctx.addIssue({
        code: 'custom',
        message: 'only a container can hold contents',
        path: ['contents'],
      });
  });

/** Move part or all of a character's inventory item into group gear. */
export const sharedGearSource = z
  .object({
    characterId: uuid,
    inventoryItemId: uuid,
    /** Omitted: the whole stack. A container moves whole, with its contents. */
    quantity: itemQuantity.optional(),
  })
  .strict();

const sharedGearFields = {
  name: itemName,
  quantity: itemQuantity.default(1),
  weightLbs: unitWeight.default(0),
  cost: unitCost.default(0),
  ...equipmentRatings,
  notes: itemNotes.optional(),
};

/**
 * Create a group gear entry. With `from`, the server builds the entry from
 * the character's stored item (the body's other fields are the client's
 * optimistic copy) and removes the moved quantity from that character in the
 * same transaction.
 */
export const sharedGearCreate = z
  .object({
    ...sharedGearFields,
    details: sharedGearDetails.optional(),
    from: sharedGearSource.optional(),
  })
  .strict();

/** Field edits; details and contents move only with the item. */
export const sharedGearUpdate = z
  .object({
    name: itemName.optional(),
    quantity: itemQuantity.optional(),
    weightLbs: unitWeight.optional(),
    cost: unitCost.optional(),
    ...equipmentRatings,
    notes: itemNotes.optional(),
  })
  .strict();

/**
 * Take part or all of an entry into a character's inventory. `itemIds` are
 * the new inventory row ids: the taken item first, then each content in
 * `details.contents` order. Clients generate them so the rows render at once.
 */
export const sharedGearTake = z
  .object({
    characterId: uuid,
    quantity: itemQuantity.optional(),
    /** Root location of the new item: on the player (default) or stashed. */
    location: z.enum(['carried', 'stashed']).default('carried'),
    itemIds: z
      .array(uuid)
      .min(1)
      .max(SHARED_GEAR_CONTENTS_MAX + 1)
      .optional(),
  })
  .strict();

export const sharedGearOut = z.object({
  id: uuid,
  campaignId: uuid,
  name: z.string(),
  quantity: z.number().int(),
  weightLbs: z.number(),
  cost: z.number(),
  ...equipmentRatings,
  notes: z.string().nullable(),
  details: sharedGearDetails,
  ...timestamps,
  revision,
});

export const sharedGearTakeOut = z.object({
  /** The remaining entry, or null when the whole entry was taken. */
  entry: sharedGearOut.nullable(),
  /** The new inventory item ids, taken item first. */
  inventoryItemIds: z.array(uuid),
});

export type SharedGearContent = z.infer<typeof sharedGearContent>;
export type SharedGearDetails = z.infer<typeof sharedGearDetails>;
export type SharedGearSource = z.infer<typeof sharedGearSource>;
export type SharedGearCreate = z.infer<typeof sharedGearCreate>;
export type SharedGearUpdate = z.infer<typeof sharedGearUpdate>;
export type SharedGearTake = z.infer<typeof sharedGearTake>;
export type SharedGearOut = z.infer<typeof sharedGearOut>;

// Device-only preimages for a rejected give. The cursor may carry decimal
// columns as strings, whereas locally created items already use numbers.
const localGivenItem = z.object({
  ...sharedGearItemData,
  id: uuid,
  characterId: uuid,
  name: itemName,
  quantity: inventoryItemCreate.shape.quantity,
  weightLbs: z.coerce.number().pipe(unitWeight),
  cost: z.coerce.number().pipe(unitCost),
  ...equipmentRatings,
  hideawayCapacityLbs: z.coerce.number().pipe(unitWeight),
  notes: itemNotes,
  externalLocation: inventoryItemCreate.shape.externalLocation.unwrap(),
  parentId: uuid.nullable(),
  /** A remainder's stack source; restored with the row so it rejoins its stack. */
  splitFromId: uuid.nullable().optional(),
  worn: z.boolean(),
  equipped: z.boolean(),
  ...timestamps,
  revision: z.number().int().min(-1),
});

export const localGroupGearUndo = z
  .object({
    inventory: z
      .array(
        z.object({
          before: localGivenItem,
          after: z.object({ quantity: itemQuantity }).nullable(),
        }),
      )
      .min(1)
      .max(SHARED_GEAR_CONTENTS_MAX + 1)
      .optional(),
    createdInventoryIds: sharedGearTake.shape.itemIds,
  })
  .strict()
  .refine((undo) => Boolean(undo.inventory) !== Boolean(undo.createdInventoryIds));
export type LocalGroupGearUndo = z.infer<typeof localGroupGearUndo>;
