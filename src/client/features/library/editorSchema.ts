import type { z } from 'zod';
import { ENTRY_SCHEMAS } from '../../../shared/domain/entryText/sections.ts';
import type { LibrarySectionKey } from '../../../shared/schemas/campaignLibrary.ts';

export const entrySchema = (section: LibrarySectionKey) =>
  ENTRY_SCHEMAS[section] as unknown as z.ZodObject<Record<string, z.ZodTypeAny>>;
/** Every field an entry of this category can be saved with. */
export const entryKeys = (section: LibrarySectionKey) => Object.keys(entrySchema(section).shape);

/** "Point Target" for `pointTarget`. */
export const fieldLabel = (key: string) =>
  key
    .replace(/([a-z])([A-Z])/g, '$1 $2')
    .replaceAll('_', ' ')
    .replace(/^./, (letter) => letter.toUpperCase());
