import type { AmmoWeight } from '../schemas/inventory.ts';

export const AMMO_WEIGHT_BASES: Record<AmmoWeight['per'], string> = {
  reload: 'Full reload',
  projectile: 'Projectile',
  power_cell: 'Power cell',
  pack: 'Pack',
};

export function formatAmmoWeight(value: AmmoWeight): string {
  return `${value.weightLbs} lb per ${AMMO_WEIGHT_BASES[value.per].toLowerCase()}`;
}
