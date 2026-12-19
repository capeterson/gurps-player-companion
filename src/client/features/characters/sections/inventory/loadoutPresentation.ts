import type { ManaLevel } from '../../../../../shared/constants/magic.ts';
import { computeEncumbrance, computeWeights } from '../../../../../shared/domain/encumbrance.ts';
import { resolveItemEnchantments } from '../../../../../shared/domain/itemEnchantments.ts';
import {
  type PlannedSwitch,
  equipmentSwitchUpdates,
} from '../../../../../shared/domain/loadouts.ts';
import type { InventoryItemOut } from '../../../../../shared/schemas/inventory.ts';
import type { InventorySwitchState } from '../../../../../shared/schemas/loadout.ts';
import type { EffectAwareCharacterDetail as CharacterDetail } from '../../useCharacterDetail.ts';

/** Project only inputs to weight and defense. Base item stats remain untouched. */
function projectedInventory(
  items: readonly InventoryItemOut[],
  updates: ReadonlyMap<string, InventorySwitchState>,
  mana: ManaLevel,
) {
  return items.map((item) => {
    const update = updates.get(item.id);
    const next = update ? { ...item, ...update } : item;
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
  const updates = equipmentSwitchUpdates(plan.record);
  if (character.previewEquipment) return character.previewEquipment(updates);
  const inventory = projectedInventory(character.inventory, updates, character.manaLevel);
  const { playerWeightLbs } = computeWeights(inventory);
  return {
    inventory,
    derived: character.derived,
    combat: character.combat,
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
  for (const { before, after } of changes) {
    if (after.equipped && !before.equipped) equipped++;
    if (!after.equipped && before.equipped) unequipped++;
    if (
      after.worn !== before.worn ||
      after.parentId !== before.parentId ||
      after.externalLocation !== before.externalLocation
    ) {
      if (after.parentId === null && !after.worn) stashed++;
      else moved++;
    }
  }
  const parts = [
    equipped && `${equipped} equipped`,
    unequipped && `${unequipped} unequipped`,
    stashed && `${stashed} stashed`,
    moved && `${moved} moved`,
  ].filter(Boolean);
  const sentences = [parts.length ? `${title}: ${parts.join(', ')}.` : `${title}: no changes.`];
  const quantity = plan.skipped.filter((s) => s.reason === 'quantity').map((s) => s.itemId);
  const notCarried = plan.skipped.filter((s) => s.reason === 'unavailable').map((s) => s.itemId);
  const byId =
    quantity.length || notCarried.length || plan.unrestored.length
      ? new Map(items.map((item) => [item.id, item.name]))
      : null;
  const names = (ids: readonly string[]) => ids.map((id) => byId?.get(id) ?? 'An item').join(', ');
  if (quantity.length) sentences.push(`Skipped ${names(quantity)} (quantity 0).`);
  if (notCarried.length) sentences.push(`Skipped ${names(notCarried)} (not carried).`);
  const missing = plan.missingIds.length;
  if (missing) sentences.push(`Skipped ${missing} missing ${missing === 1 ? 'item' : 'items'}.`);
  if (plan.unrestored.length)
    sentences.push(`Could not return ${names(plan.unrestored)} to the original container.`);
  const now = projectLoadout(character, plan)?.encumbrance.label;
  if (now && now !== character.encumbrance.label) sentences.push(`Encumbrance now ${now}.`);
  return sentences.join(' ');
}
