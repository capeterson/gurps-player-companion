import type { z } from 'zod';
import {
  LIBRARY_SCHEMAS,
  type LibrarySectionKey,
} from '../../../shared/schemas/campaignLibrary.ts';

export const entrySchema = (section: LibrarySectionKey): z.ZodObject<Record<string, z.ZodType>> =>
  LIBRARY_SCHEMAS[section].createSchema;
/** Every field an entry of this category can be saved with. */
export const entryKeys = (section: LibrarySectionKey) => Object.keys(entrySchema(section).shape);

/** "Point Target" for `pointTarget`. */
export const fieldLabel = (key: string) =>
  key
    .replace(/([a-z])([A-Z])/g, '$1 $2')
    .replaceAll('_', ' ')
    .replace(/^./, (letter) => letter.toUpperCase());
