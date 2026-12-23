import type { ItemTechLevel } from '../schemas/equipmentRatings.ts';

/**
 * Stack identity for splitting and merging inventory rows. A loadout can carry
 * part of a stack: the rest lives in a remainder row copied from the source.
 * Units are interchangeable only when everything except their location,
 * equipped state and quantity is identical.
 */

export interface StackableInventoryItem {
  readonly name: string;
  readonly weightLbs: number;
  readonly cost: number;
  readonly techLevel?: ItemTechLevel | null | undefined;
  readonly superscience?: boolean | undefined;
  readonly legalityClass?: number | null | undefined;
  readonly notes: string | null;
  readonly libraryItemId: string | null;
  readonly isContainer: boolean;
  readonly isArmor: boolean;
  readonly armor: unknown;
  readonly weaponData: unknown;
  readonly magicItemData: unknown;
  readonly pricingResolution?: unknown;
  readonly enchantments: unknown;
  readonly hideawayCapacityLbs: number;
  readonly weightReductionPercent: number;
  readonly powerstoneData: unknown;
}

/** JSON with sorted object keys: jsonb does not keep key order. */
function canonical(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonical);
  if (value === null || typeof value !== 'object') return value ?? null;
  const entries = Object.entries(value)
    .filter(([, entry]) => entry !== undefined)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  return Object.fromEntries(entries.map(([name, entry]) => [name, canonical(entry)]));
}

/**
 * Identity of mergeable units, or null when the row cannot be split: a
 * powerstone's charge belongs to that one gem, and a container (even an empty
 * one) is never split or merged.
 */
export function inventoryStackKey(item: StackableInventoryItem): string | null {
  if (item.powerstoneData != null || item.isContainer) return null;
  return JSON.stringify(
    canonical([
      item.name,
      Number(item.weightLbs),
      Number(item.cost),
      item.notes ?? null,
      item.libraryItemId?.toLowerCase() ?? null,
      item.isArmor,
      item.armor ?? null,
      item.weaponData ?? null,
      item.magicItemData ?? null,
      item.pricingResolution ?? null,
      item.enchantments ?? [],
      Number(item.hideawayCapacityLbs),
      Number(item.weightReductionPercent),
      // Preserve previously queued stack keys when every rating is absent.
      ...(item.techLevel != null || item.superscience || item.legalityClass != null
        ? [item.techLevel ?? null, item.superscience ?? false, item.legalityClass ?? null]
        : []),
    ]),
  );
}
