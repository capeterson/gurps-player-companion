import { describe, expect, it } from 'bun:test';
import { z } from 'zod';
import { libraryTraitUpdate } from './campaignLibrary.ts';
import { characterUpdate } from './character.ts';
import { patchOf } from './common.ts';

describe('patchOf', () => {
  it('leaves omitted defaulted fields out of a partial update', () => {
    expect(libraryTraitUpdate.parse({ name: 'Acute Hearing' })).toEqual({ name: 'Acute Hearing' });
    expect(characterUpdate.parse({ name: 'Ayla' })).toEqual({ name: 'Ayla' });
  });

  it('still validates supplied values, including parse-through defaults', () => {
    const schema = z
      .object({
        level: z.number().int().min(1).default(1),
        rules: z.object({ strict: z.boolean().default(false) }).prefault({}),
      })
      .strict();
    const patch = patchOf(schema);
    expect(patch.parse({})).toEqual({});
    expect(patch.parse({ rules: {} })).toEqual({ rules: { strict: false } });
    expect(patch.safeParse({ level: 0 }).success).toBe(false);
    expect(patch.safeParse({ other: true }).success).toBe(false);
  });
});
