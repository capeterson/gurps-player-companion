import { z } from '@hono/zod-openapi';

const level = z.number().int().min(0).max(12);
export const itemTechLevel = z
  .strictObject({ min: level, max: level })
  .refine(({ min, max }) => min <= max, 'The first tech level must not exceed the last.')
  .openapi('ItemTechLevel');

export const legalityClass = z.number().int().min(0).max(4);

export type ItemTechLevel = z.infer<typeof itemTechLevel>;
