import type { LibrarySectionKey } from '../../schemas/campaignLibrary.ts';
import { activeEffectLines } from './activeEffects.ts';
import { buildTemplateLines } from './buildTemplates/index.ts';
import type { EntryLine } from './contract.ts';
import { enchantmentLines } from './enchantments.ts';
import { itemLines } from './items.ts';
import { languageLines } from './languages.ts';
import { maneuverLines } from './maneuvers.ts';
import { modifierLines } from './modifiers.ts';
import { raceLines } from './races.ts';
import { skillLines } from './skills.ts';
import { sourceLines } from './sources.ts';
import { spellLines } from './spells.ts';
import { styleLines } from './styles.ts';
import { techniqueLines } from './techniques.ts';
import { traitLines } from './traits.ts';

/** Every line of each category, in the order an entry prints them. */
export const ENTRY_LINES: Readonly<Record<LibrarySectionKey, readonly EntryLine[]>> = {
  sources: sourceLines,
  modifiers: modifierLines,
  races: raceLines,
  traits: traitLines,
  skills: skillLines,
  spells: spellLines,
  items: itemLines,
  languages: languageLines,
  techniques: techniqueLines,
  maneuvers: maneuverLines,
  styles: styleLines,
  enchantments: enchantmentLines,
  activeEffects: activeEffectLines,
  buildTemplates: buildTemplateLines,
};
/** Schema fields no line owns: identity and import evidence, edited only as YAML. */
export const UNPRINTED_FIELDS = ['key', 'extraction'] as const;
