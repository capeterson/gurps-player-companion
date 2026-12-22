import { publicationLines } from './common.ts';
import type { EntryLine } from './contract.ts';

export const activeEffectLines: readonly EntryLine[] = [...publicationLines];
