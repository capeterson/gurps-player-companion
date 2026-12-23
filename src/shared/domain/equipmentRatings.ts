import { type ItemTechLevel, itemTechLevel } from '../schemas/equipmentRatings.ts';
import type { InventoryItemOut } from '../schemas/inventory.ts';

export function parseItemTechLevel(text: string): ItemTechLevel | null {
  const value = text.trim();
  if (!value) return null;
  const match = /^(\d{1,2})(?:\s*[-–—]\s*(\d{1,2}))?$/.exec(value);
  if (!match) throw new Error('Enter a tech level or range from 0 to 12, such as 9 or 8–10.');
  const min = Number(match[1]);
  const max = match[2] == null ? min : Number(match[2]);
  const checked = itemTechLevel.safeParse({ min, max });
  if (!checked.success) throw new Error('Enter tech levels from 0 to 12 in ascending order.');
  return checked.data;
}

export function formatItemTechLevel(value?: ItemTechLevel | null): string {
  if (!value) return '';
  return value.min === value.max ? String(value.min) : `${value.min}–${value.max}`;
}

export function formatEquipmentRatings(
  item: Pick<InventoryItemOut, 'techLevel' | 'superscience' | 'legalityClass'>,
  enforceLegalityClass: boolean,
): string {
  let text = item.techLevel ? `TL ${formatItemTechLevel(item.techLevel)}` : '';
  if (item.superscience) text += text ? ' · Superscience' : 'Superscience';
  if (enforceLegalityClass && item.legalityClass != null) {
    text += `${text ? ' · ' : ''}LC ${item.legalityClass}`;
  }
  return text;
}
