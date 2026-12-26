import type { InventoryItemUpdate } from '../schemas/inventory.ts';

/** The item categories a player can add; inventory tags and filters derive from this list. */
export const CATEGORY_LABELS = {
  armor: 'Armor',
  weapon: 'Weapon',
  container: 'Container',
  powerstone: 'Powerstone',
  magicItem: 'Magic item',
  enchantments: 'Enchantments',
} as const;
export type ItemCategory = keyof typeof CATEGORY_LABELS;

/** Type filter value for items without any category. */
export const INVENTORY_OTHER_TYPE = 'Other';

/** Type filter values and type sections, in display order. */
export const INVENTORY_TYPE_LABELS: readonly string[] = [
  ...Object.values(CATEGORY_LABELS),
  INVENTORY_OTHER_TYPE,
];

/** The item's category labels, so new categories join the type filter automatically. */
export function inventoryTypeLabels(item: InventoryItemUpdate): string[] {
  const labels = categories(item).map((category) => CATEGORY_LABELS[category]);
  return labels.length > 0 ? labels : [INVENTORY_OTHER_TYPE];
}

export function categories(item: InventoryItemUpdate): ItemCategory[] {
  return (Object.keys(CATEGORY_LABELS) as ItemCategory[]).filter((category) => {
    switch (category) {
      case 'armor':
        return item.isArmor;
      case 'weapon':
        return item.weaponData != null;
      case 'container':
        return item.isContainer;
      case 'powerstone':
        return item.powerstoneData != null;
      case 'magicItem':
        return item.magicItemData != null;
      case 'enchantments':
        return (item.enchantments?.length ?? 0) > 0;
    }
  });
}
