import type { ManaLevel } from '../../../../../shared/constants/magic.ts';
import { computeEncumbrance, computeWeights } from '../../../../../shared/domain/encumbrance.ts';
import {
  type StackableInventoryItem,
  inventoryStackKey,
} from '../../../../../shared/domain/inventoryStacks.ts';
import { resolveItemEnchantments } from '../../../../../shared/domain/itemEnchantments.ts';
import { type PlannedSwitch, applySwitchRows } from '../../../../../shared/domain/loadouts.ts';
import type { InventoryItemOut } from '../../../../../shared/schemas/inventory.ts';
import type { EquipmentSwitch } from '../../../../../shared/schemas/loadout.ts';
import type { EffectAwareCharacterDetail as CharacterDetail } from '../../useCharacterDetail.ts';

/**
 * Rows ready for loadout planning. Stack identity uses an item's base stats, as
 * the server does: an equipped enchanted stack and its stashed remainder match.
 */
export function withStackKeys<
  T extends StackableInventoryItem & { baseArmor?: unknown; baseWeaponData?: unknown },
>(items: readonly T[]) {
  return items.map((item) => ({
    ...item,
    stackKey: inventoryStackKey({
      ...item,
      armor: item.baseArmor ?? item.armor,
      weaponData: item.baseWeaponData ?? item.weaponData,
    }),
  }));
}
/** Project only inputs to weight and defense. Base item stats remain untouched. */
function projectedInventory(
  items: readonly InventoryItemOut[],
  record: EquipmentSwitch,
  mana: ManaLevel,
) {
  const switched = new Set(
    record.changes.filter((change) => change.after !== null).map((change) => change.itemId),
  );
  return applySwitchRows(items, record).map((item) => {
    const update = switched.has(item.id.toLowerCase());
    const next = update ? { ...item } : item;
    // Equipping can activate both Lighten and Deflect. Never apply an enchantment
    // to its already enchanted stat block.
    if (update && next.equipped && next.enchantments.length) {
      const resolved = resolveItemEnchantments(
        {
          ...next,
          armor: next.baseArmor ?? next.armor,
          weaponData: next.baseWeaponData ?? next.weaponData,
        },
        mana,
      );
      next.armor = resolved.armor;
      next.enchantmentBreakdown = resolved.breakdown;
      next.effectiveWeightReductionPercent = resolved.weightReductionPercent;
    }
    const hideawayCapacityLbs = mana === 'none' ? 0 : next.hideawayCapacityLbs;
    const weightReductionPercent =
      mana === 'none' ? 0 : (next.effectiveWeightReductionPercent ?? next.weightReductionPercent);
    if (
      hideawayCapacityLbs === next.hideawayCapacityLbs &&
      weightReductionPercent === next.weightReductionPercent
    )
      return next;
    return { ...next, hideawayCapacityLbs, weightReductionPercent };
  });
}

export function projectLoadout(character: CharacterDetail, plan: PlannedSwitch) {
  if (
    character.libraryEffectsKnown === false ||
    character.houseRulesKnown === false ||
    character.manaLevelKnown === false
  )
    return null;
  if (!plan.record.changes.length) return character;
  if (character.previewEquipment) return character.previewEquipment(plan.record);
  const inventory = projectedInventory(character.inventory, plan.record, character.manaLevel);
  const { playerWeightLbs } = computeWeights(inventory);
  return {
    inventory,
    derived: character.derived,
    combat: character.combat,
    houseRules: character.houseRules,
    encumbrance: computeEncumbrance(playerWeightLbs, character.encumbrance.basicLift),
  };
}

/**
 * The success toast for a switch: what changed, what could not be equipped
 * or returned, and the encumbrance level when it changed.
 */
export function describeSwitch(
  title: string,
  plan: PlannedSwitch,
  character: CharacterDetail,
): string {
  const { changes } = plan.record;
  const items = character.inventory;
  let equipped = 0;
  let unequipped = 0;
  let moved = 0;
  let stashed = 0;
  let split = 0;
  let combined = 0;
  let adjusted = 0;
  for (const { before, after } of changes) {
    if (!before) split++;
    else if (!after) combined++;
    else {
      if (after.equipped && !before.equipped) equipped++;
      if (!after.equipped && before.equipped) unequipped++;
      if (
        after.worn !== before.worn ||
        after.parentId !== before.parentId ||
        after.externalLocation !== before.externalLocation
      ) {
        if (after.parentId === null && !after.worn) stashed++;
        else moved++;
      } else if (after.quantity !== before.quantity && after.equipped === before.equipped)
        adjusted++;
    }
  }
  const parts = [
    equipped && `${equipped} equipped`,
    unequipped && `${unequipped} unequipped`,
    stashed && `${stashed} stashed`,
    moved && `${moved} moved`,
    split && `${split} ${split === 1 ? 'stack' : 'stacks'} split`,
    combined && `${combined} ${combined === 1 ? 'stack' : 'stacks'} combined`,
    // Units moved between existing rows of a stack, with no row created or removed.
    !split &&
      !combined &&
      adjusted &&
      `${adjusted} ${adjusted === 1 ? 'quantity' : 'quantities'} changed`,
  ].filter(Boolean);
  const sentences = [parts.length ? `${title}: ${parts.join(', ')}.` : `${title}: no changes.`];
  const quantity = plan.skipped.filter((s) => s.reason === 'quantity').map((s) => s.itemId);
  const notCarried = plan.skipped.filter((s) => s.reason === 'unavailable').map((s) => s.itemId);
  const byId = new Map(items.map((item) => [item.id, item.name]));
  const names = (ids: readonly string[]) => ids.map((id) => byId.get(id) ?? 'An item').join(', ');
  if (quantity.length) sentences.push(`Skipped ${names(quantity)} (quantity 0).`);
  if (notCarried.length) sentences.push(`Skipped ${names(notCarried)} (not carried).`);
  for (const { itemId, wanted, available } of plan.shortfalls)
    sentences.push(`Only ${available} of ${wanted} ${names([itemId])}.`);
  const missing = plan.missingIds.length;
  if (missing) sentences.push(`Skipped ${missing} missing ${missing === 1 ? 'item' : 'items'}.`);
  if (plan.unrestored.length)
    sentences.push(`Could not return ${names(plan.unrestored)} to the original container.`);
  const now = projectLoadout(character, plan)?.encumbrance.label;
  if (now && now !== character.encumbrance.label) sentences.push(`Encumbrance now ${now}.`);
  return sentences.join(' ');
}
