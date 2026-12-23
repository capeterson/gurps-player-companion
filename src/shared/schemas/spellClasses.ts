import { z } from 'zod';

export const SPELL_CLASSES = [
  'Regular',
  'Area',
  'Melee',
  'Missile',
  'Blocking',
  'Information',
  'Resisted',
  'Enchantment',
  'Special',
] as const;

/** Printed order is significant; a missing list means the class was not recorded. */
export const spellClassesSchema = z
  .array(z.enum(SPELL_CLASSES))
  .min(1)
  .max(SPELL_CLASSES.length)
  .refine((classes) => new Set(classes).size === classes.length, 'List each class only once.');

export type SpellClass = (typeof SPELL_CLASSES)[number];
export type SpellClasses = z.infer<typeof spellClassesSchema>;
