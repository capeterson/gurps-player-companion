import { useCallback, useState } from 'react';
import {
  canAdoptLibraryEntry,
  canPlayerSelectLibraryEntry,
  canonicalLibraryKey,
  preferredLibraryEditions,
} from '../../../../shared/domain/libraryIdentity.ts';
import type { ActiveEffectDefinitionOut } from '../../../../shared/schemas/activeEffects.ts';
import type {
  LibraryEnchantmentOut,
  LibraryItemOut,
  LibraryLanguageOut,
  LibrarySkillOut,
  LibrarySpellOut,
  LibraryTechniqueOut,
  LibraryTraitOut,
} from '../../../../shared/schemas/campaignLibrary.ts';
import type { LibraryManeuverOut } from '../../../../shared/schemas/maneuver.ts';
import type { LibraryRaceOut } from '../../../../shared/schemas/race.ts';
import type { LibraryEntityClass } from '../../../../shared/schemas/sync.ts';
import { labelLibraryOptionEdition } from '../../../components/ui/LibraryAutocomplete.tsx';
import type { LocalLibraryItem, LocalLibrarySource } from '../../../db/dexie.ts';
import { getLocalDb } from '../../../db/dexie.ts';
import { syncEntityTable } from '../../../db/syncEntityStore.ts';
import { readActiveUser } from '../../../sync/activeUser.ts';
import { normalizeLibraryItemRow } from '../../library/useLocalLibrary.ts';

/**
 * `fetchOptions(query)` for `<LibraryAutocomplete>`, reading the campaign's
 * sync-backed library straight from Dexie (AGENTS.md S0), so picking a
 * library entry works offline and never waits on the network.
 *
 * Filtering is client-side because campaign libraries are typically
 * dozens to hundreds of entries — fast enough to substring-match in
 * the browser without server-side search infrastructure.
 *
 * Returns always-empty options when the character is not attached to a
 * campaign, so the autocomplete just acts as a plain input.
 *
 * When results share a name (other editions shown through "Other sources"),
 * each is labelled with its publication so the choices can be told apart.
 */

type Kind =
  | 'races'
  | 'traits'
  | 'skills'
  | 'spells'
  | 'items'
  | 'languages'
  | 'techniques'
  | 'maneuvers'
  | 'enchantments'
  | 'activeEffects';

type LibraryEntry =
  | LibraryRaceOut
  | LibraryTraitOut
  | LibrarySkillOut
  | LibrarySpellOut
  | LibraryItemOut
  | LibraryLanguageOut
  | LibraryTechniqueOut
  | LibraryManeuverOut
  | LibraryEnchantmentOut
  | ActiveEffectDefinitionOut;

/** Publication title, plus its edition when the title does not already name it. */
function publicationLabel(source: LocalLibrarySource | undefined): string {
  if (!source) return '';
  const title = source.name.trim();
  const edition = source.edition?.trim();
  return edition && !title.toLowerCase().includes(edition.toLowerCase())
    ? `${title}, ${edition}`
    : title;
}

/** Labels same-named results by publication when that tells them apart. */
function labelEditions(
  entries: readonly LibraryEntry[],
  sources: readonly LocalLibrarySource[],
): void {
  const groups = new Map<string, LibraryEntry[]>();
  for (const entry of entries) {
    const key = canonicalLibraryKey(entry.name);
    const group = groups.get(key);
    if (group) group.push(entry);
    else groups.set(key, [entry]);
  }
  for (const group of groups.values()) {
    if (group.length < 2) continue;
    const labels = group.map((entry) =>
      publicationLabel(sources.find((source) => source.id === entry.sourceId)),
    );
    if (new Set(labels).size < 2) continue;
    group.forEach((entry, index) => {
      const label = labels[index];
      if (label) labelLibraryOptionEdition(entry, label);
    });
  }
}

const ENTITY_CLASS: Record<Kind, LibraryEntityClass> = {
  traits: 'campaign_library_trait',
  skills: 'campaign_library_skill',
  spells: 'campaign_library_spell',
  items: 'campaign_library_item',
  languages: 'campaign_library_language',
  techniques: 'campaign_library_technique',
  maneuvers: 'campaign_library_maneuver',
  enchantments: 'campaign_library_enchantment',
  activeEffects: 'campaign_library_active_effect',
  races: 'campaign_library_race',
};

export function useLibraryFetcher<T extends LibraryEntry>(
  kind: Kind,
  campaignId: string | null,
): {
  fetchOptions: (query: string) => Promise<T[]>;
  isLoading: boolean;
  allSources: boolean;
  setAllSources: (value: boolean) => void;
} {
  const [allSources, setAllSources] = useState(false);
  const fetchOptions = useCallback(
    async (q: string): Promise<T[]> => {
      if (!campaignId) return [];
      if (
        kind === 'activeEffects' &&
        (await getLocalDb().campaigns.get(campaignId))?.experimentalActiveEffects !== true
      )
        return [];
      const table = syncEntityTable(ENTITY_CLASS[kind]);
      // The caller's `T` is one of the union members; the kind arg
      // discriminates which store we read. TS can't narrow through that
      // mapping, so this cast is necessary at the boundary.
      const all = ((await table?.where('campaignId').equals(campaignId).toArray()) ??
        []) as unknown as T[];
      const sources = await getLocalDb()
        .campaignLibrarySources.where('campaignId')
        .equals(campaignId)
        .toArray();
      const normalized =
        kind === 'items'
          ? all.map(
              (row) => normalizeLibraryItemRow(row as unknown as LocalLibraryItem) as unknown as T,
            )
          : all;
      const campaign = await getLocalDb().campaigns.get(campaignId);
      const owner = campaign?.ownerId === readActiveUser();
      const available = normalized.filter(
        owner ? canAdoptLibraryEntry : canPlayerSelectLibraryEntry,
      );
      const list = allSources ? available : preferredLibraryEditions(available, sources);
      if (q.length === 0) {
        const first = [...list].sort((a, b) => a.name.localeCompare(b.name)).slice(0, 20);
        labelEditions(first, sources);
        return first;
      }
      const needle = q.toLowerCase();
      const ranked = list
        .map((opt) => {
          const name = opt.name.toLowerCase();
          let score = 0;
          if (name.startsWith(needle)) score = 3;
          else if (name.includes(needle)) score = 2;
          // tags / source partial match (cheap, non-allocating substring)
          else if ('tags' in opt && opt.tags.some((t) => t.toLowerCase().includes(needle))) {
            score = 1;
          }
          return { opt, score };
        })
        .filter((r) => r.score > 0)
        .sort((a, b) => b.score - a.score || a.opt.name.localeCompare(b.opt.name))
        .slice(0, 12)
        .map((r) => r.opt);
      labelEditions(ranked, sources);
      return ranked;
    },
    [kind, campaignId, allSources],
  );

  return { fetchOptions, isLoading: false, allSources, setAllSources };
}
