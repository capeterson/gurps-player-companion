import { LIBRARY_SCHEMAS, type LibrarySectionKey } from '../../shared/schemas/campaignLibrary.ts';
import {
  campaignLibraryActiveEffects,
  campaignLibraryBuildTemplates,
  campaignLibraryEnchantments,
  campaignLibraryItems,
  campaignLibraryLanguages,
  campaignLibraryManeuvers,
  campaignLibraryModifiers,
  campaignLibraryRaces,
  campaignLibrarySkills,
  campaignLibrarySources,
  campaignLibrarySpells,
  campaignLibraryStyles,
  campaignLibraryTechniques,
  campaignLibraryTraits,
} from './schema.ts';

// Keep graph validation independent of HTTP routes and their reference-resolution services.
export const LIBRARY_TABLES = {
  traits: campaignLibraryTraits,
  items: campaignLibraryItems,
  modifiers: campaignLibraryModifiers,
  sources: campaignLibrarySources,
  skills: campaignLibrarySkills,
  spells: campaignLibrarySpells,
  languages: campaignLibraryLanguages,
  techniques: campaignLibraryTechniques,
  styles: campaignLibraryStyles,
  enchantments: campaignLibraryEnchantments,
  activeEffects: campaignLibraryActiveEffects,
  races: campaignLibraryRaces,
  maneuvers: campaignLibraryManeuvers,
  buildTemplates: campaignLibraryBuildTemplates,
} as const satisfies Record<LibrarySectionKey, unknown>;

/** A CRUD definition cannot attach one section's schemas to a different section's table. */
export function librarySection<K extends LibrarySectionKey>(yamlKey: K) {
  return { yamlKey, table: LIBRARY_TABLES[yamlKey], ...LIBRARY_SCHEMAS[yamlKey] };
}
