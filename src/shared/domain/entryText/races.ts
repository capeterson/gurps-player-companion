import { publicationLines, tagsLine } from './common.ts';
import type { EntryLine } from './contract.ts';
import { givesLines } from './effects.ts';
import { baseLines, lensLines } from './races/lines.ts';
import { optionLines } from './races/variants.ts';

export {
  type VariantChange,
  followBase,
  keepVariantValue,
  variantChanges,
} from './races/profile.ts';
export { changeBreakdown } from './races/marks.ts';
export { changeText } from './races/variants.ts';

export const raceLines: readonly EntryLine[] = [
  ...baseLines,
  ...givesLines,
  ...lensLines,
  ...optionLines,
  tagsLine,
  ...publicationLines,
];
