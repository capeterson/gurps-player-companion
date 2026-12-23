import { useMemo } from 'react';
import type { EntryContext } from '../../../shared/domain/entryText/contract.ts';
import { ENTRY_LINES } from '../../../shared/domain/entryText/sections.ts';
import type { LibrarySectionKey } from '../../../shared/schemas/campaignLibrary.ts';
import type { RuleSuggestion } from './RuleLine.tsx';
import { type LibraryRow, SECTION_ORDER, sectionInfo } from './librarySections.ts';
import type { LocalLibrary } from './useLocalLibrary.ts';

/** What entries of this library may refer to, as the shared line reader wants it. */
export function useEntryContext(library: LocalLibrary, enforceLegalityClass = true): EntryContext {
  return useMemo(
    () => ({
      names: Object.fromEntries(
        SECTION_ORDER.map((section) => [section, library[section].map((row) => row.name)]),
      ) as unknown as EntryContext['names'],
      sources: library.sources,
      entries: (section) => library[section],
      enforceLegalityClass,
    }),
    [library, enforceLegalityClass],
  );
}

/** The names each kind of line offers while it is typed, with the fact that tells them apart. */
export function useLineSuggestions(section: LibrarySectionKey, library: LocalLibrary) {
  return useMemo(() => {
    const offered = new Map<string, readonly RuleSuggestion[]>();
    for (const { id, suggests = [] } of ENTRY_LINES[section]) {
      const seen = new Map<string, RuleSuggestion>();
      for (const from of suggests) {
        const { noun, summary } = sectionInfo(from);
        for (const row of library[from] as readonly LibraryRow[])
          if (!seen.has(row.name.toLowerCase()))
            seen.set(row.name.toLowerCase(), {
              name: row.name,
              detail: summary?.(row) || noun.charAt(0).toUpperCase() + noun.slice(1),
            });
      }
      offered.set(id, [...seen.values()]);
    }
    return offered;
  }, [section, library]);
}
