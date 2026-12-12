import { z } from 'zod';

/** UUID-shaped string (any version — server enforces v7 via DB default). */
export const uuid = z.guid();
export type Uuid = z.infer<typeof uuid>;

/**
 * PATCH body for an object schema: every field optional, and an omitted field
 * stays omitted. Zod's `.partial()` applies a field's `.default()`/`.prefault()`
 * to omitted keys, which would turn a partial update into a reset of every
 * defaulted field.
 */
export function patchOf<Shape extends z.ZodRawShape, Config extends z.core.$ZodObjectConfig>(
  schema: z.ZodObject<Shape, Config>,
) {
  const partial = schema.partial();
  const shape: Record<string, z.ZodType> = {};
  for (const [key, field] of Object.entries(schema.shape)) {
    if (!(field instanceof z.ZodDefault || field instanceof z.ZodPrefault)) continue;
    const meta = field.meta();
    const inner = field.unwrap() as z.ZodType;
    shape[key] = (meta ? inner.meta(meta) : inner).optional();
  }
  return partial.extend(shape) as unknown as typeof partial;
}

/** ISO 8601 timestamp string with timezone. */
export const isoTimestamp = z.string().datetime({ offset: true });

/** ISO 8601 date string (no time). */
export const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);

/** Shared shape for the common `createdAt`/`updatedAt` pair on out-schemas. */
export const timestamps = { createdAt: isoTimestamp, updatedAt: isoTimestamp } as const;

export const revision = z.number().int().nonnegative();

export type ListQuery = z.infer<typeof listQuery>;
export const listQuery = z.object({
  search: z.string().min(1).max(120).optional().describe('Case-insensitive name/text filter.'),
  limit: z.coerce.number().int().min(1).max(500).default(200).describe('Maximum rows.'),
  offset: z.coerce.number().int().min(0).max(100_000).default(0).describe('Rows to skip.'),
});
