import { buildInventoryItemOut } from '../../../../../shared/domain/characterDetail.ts';
import { inventoryAvailability } from '../../../../../shared/domain/inventoryAvailability.ts';
import { normalizeWeaponData } from '../../../../../shared/domain/weaponModes.ts';
import {
  type InventoryItemOut,
  type InventoryItemUpdate,
  armorData,
  inventoryItemOut,
  inventoryItemUpdate,
  weaponData,
} from '../../../../../shared/schemas/inventory.ts';
import { equipmentSwitch } from '../../../../../shared/schemas/loadout.ts';
import { getLocalDb } from '../../../../db/dexie.ts';
import { makeFlashKey } from '../../../../sync/flashBus.ts';
import { enqueueFieldPatches } from '../../../../sync/outbox.ts';

export {
  CATEGORY_LABELS,
  type ItemCategory,
  categories,
} from '../../../../../shared/domain/itemCategories.ts';
import {
  CATEGORY_LABELS,
  type ItemCategory,
  categories,
} from '../../../../../shared/domain/itemCategories.ts';
export type ItemSection = ItemCategory | 'basics' | 'add';

/** Read/modify/write in the same IndexedDB transaction. Two inputs editing
 * different properties of armor/weaponData must never overwrite one another
 * with JSON built from a stale React render. The wire still uses whole fields. */
export async function mutateItem(
  id: string,
  label: string,
  update: (current: InventoryItemOut) => InventoryItemUpdate,
): Promise<void> {
  const db = getLocalDb();
  await db.transaction('rw', [db.characterInventory, db.outbox], async () => {
    const stored = await db.characterInventory.get(id);
    if (!stored) throw new Error('This inventory item no longer exists');
    // Sync cursor rows retain Postgres numeric strings; use the same
    // normalization as the character sheet before validating/editing them.
    const displayed = buildInventoryItemOut(stored, new Map());
    // CharacterDetail exposes enchanted armor/weapon values for display, but
    // edits must always start from the persisted base blocks. Otherwise an
    // unrelated edit (for example, toggling Flexible) bakes a bonus into the
    // base value and the resolver applies it again.
    const current = inventoryItemOut.parse({
      ...displayed,
      armor: displayed.baseArmor,
      weaponData: displayed.baseWeaponData,
    });
    const patch = inventoryItemUpdate.parse(update(current));
    if (patch.isContainer === true && !current.isContainer) {
      const switches = await db.outbox.where('entityId').equals(current.characterId).toArray();
      if (
        switches.some(
          (entry) =>
            entry.fieldPath === 'lastEquipmentSwitch' &&
            ['pending', 'in_flight', 'transient_retry'].includes(entry.status) &&
            equipmentSwitch
              .safeParse(entry.attemptedValue)
              .data?.changes.some(
                (change) =>
                  change.before === null && change.itemId.toLowerCase() === id.toLowerCase(),
              ),
        )
      ) {
        throw new Error(
          'Wait for the equipment switch to sync before making this remainder a container',
        );
      }
    }
    if (patch.equipped === true) {
      const items = await db.characterInventory
        .where('characterId')
        .equals(current.characterId)
        .toArray();
      const availability = inventoryAvailability(
        items.map((item) => (item.id === id ? { ...item, ...patch } : item)),
      );
      if (!availability.get(id)?.carried)
        throw new Error(
          'Move the item on the player and set a positive quantity before equipping it',
        );
    }
    if (patch.quantity === 0) patch.equipped = false;
    if (patch.weaponData !== undefined) patch.weaponData = normalizeWeaponData(patch.weaponData);
    if (
      patch.isContainer === false &&
      (await db.characterInventory.where('parentId').equals(id).count())
    ) {
      throw new Error('Move the contents before removing the Container category');
    }
    await enqueueFieldPatches(
      Object.entries(patch)
        .filter(
          ([key, value]) =>
            JSON.stringify(current[key as keyof InventoryItemOut]) !== JSON.stringify(value),
        )
        .map(([fieldPath, attemptedValue]) => ({
          entityClass: 'character_inventory' as const,
          entityId: id,
          characterId: current.characterId,
          fieldPath,
          attemptedValue,
          humanName: `${current.name}: ${label}`,
          flashKey: makeFlashKey('character_inventory', id, fieldPath),
        })),
    );
  });
}

export function readPath(value: unknown, path: string): unknown {
  return path
    .split('.')
    .reduce<unknown>(
      (current, key) => (current == null ? undefined : (current as Record<string, unknown>)[key]),
      value,
    );
}

export async function readItemPath(id: string, path: string): Promise<unknown> {
  const row = await getLocalDb().characterInventory.get(id);
  if (!row) throw new Error('This inventory item no longer exists');
  return readPath(row, path);
}

export function writeItemPath(id: string, path: string, value: unknown, label: string) {
  return mutateItem(id, label, (current) => {
    const [field, ...keys] = path.split('.');
    if (!field || !(field in inventoryItemUpdate.shape)) throw new Error('Unknown item field');
    if (keys.length === 0) return { [field]: value };
    const root = structuredClone(current[field as keyof InventoryItemOut]);
    if (root == null) throw new Error('This category was removed; add it again before editing');
    let target = root as unknown as Record<string, unknown>;
    for (const key of keys.slice(0, -1)) {
      if (target[key] == null) target[key] = {};
      target = target[key] as Record<string, unknown>;
    }
    target[keys[keys.length - 1] as string] = value;
    if (field === 'weaponData') {
      const weapon = root as unknown as Record<string, unknown>;
      if (keys[0] === 'alternateModes' && Array.isArray(weapon.modes)) {
        weapon.modes = [
          weapon.modes[0],
          ...(Array.isArray(weapon.alternateModes) ? weapon.alternateModes : []),
        ];
      }
      if (
        Array.isArray(weapon.modes) &&
        weapon.modes[0] &&
        keys[0] !== 'modes' &&
        keys[0] !== 'alternateModes'
      ) {
        const primary = weapon.modes[0] as Record<string, unknown>;
        const primaryField = keys[0];
        if (
          primaryField &&
          [
            'damage',
            'reach',
            'parry',
            'skill',
            'stRequired',
            'weaponSt',
            'strengthKind',
            'ranged',
            'ammoWeight',
            'notes',
          ].includes(primaryField)
        )
          primary[primaryField] = structuredClone(weapon[primaryField]);
      }
      if (
        weapon.ranged &&
        Object.values(weapon.ranged).every((entry) => entry == null || entry === '')
      )
        weapon.ranged = null;
      if (Array.isArray(weapon.modes)) {
        for (const mode of weapon.modes) {
          if (
            mode.ranged &&
            Object.values(mode.ranged).every((entry) => entry == null || entry === '')
          )
            mode.ranged = null;
        }
      }
    }
    return { [field]: root };
  });
}

export function addCategory(id: string, category: ItemCategory, spellName = '') {
  return mutateItem(id, `Add ${CATEGORY_LABELS[category]}`, (current) => {
    if (categories(current).includes(category)) return {};
    switch (category) {
      case 'armor':
        return { isArmor: true, armor: armorData.parse({}) };
      case 'weapon':
        return { weaponData: weaponData.parse({}) };
      case 'container':
        return { isContainer: true };
      case 'powerstone':
        return { powerstoneData: { maxEnergy: 5, currentEnergy: 0 } };
      case 'magicItem':
        return {
          magicItemData: {
            spellName: spellName.trim(),
            spellSkillLevel: 15,
            mode: 'powered',
          },
        };
      case 'enchantments':
        return {};
    }
  });
}

export function removeCategory(id: string, category: ItemCategory) {
  return mutateItem(id, `Remove ${CATEGORY_LABELS[category]}`, () => {
    switch (category) {
      case 'armor':
        return { isArmor: false, armor: null };
      case 'weapon':
        return { weaponData: null };
      case 'powerstone':
        return { powerstoneData: null };
      case 'magicItem':
        return { magicItemData: null };
      case 'enchantments':
        return { enchantments: [] };
      case 'container':
        return { isContainer: false, hideawayCapacityLbs: 0, weightReductionPercent: 0 };
    }
  });
}
