import { z } from 'zod';
import { isoTimestamp } from './common.ts';

export const characterShareId = z.uuidv4();

export const characterShareOut = z.object({
  id: characterShareId,
  createdAt: isoTimestamp,
  revokedAt: isoTimestamp.nullable(),
});

export type CharacterShareOut = z.infer<typeof characterShareOut>;
