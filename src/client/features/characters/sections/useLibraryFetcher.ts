import { useCallback, useState } from 'react';
import {
  canAdoptLibraryEntry,
  canPlayerSelectLibraryEntry,
  canonicalLibraryKey,
  preferredLibraryEditions,
} from '../../../../shared/domain/libraryIdentity.ts';
import { labelLibraryOptionEdition } from '../../../components/ui/LibraryAutocomplete.tsx';
import { type LocalLibraryEntry, type LocalLibrarySource, getLocalDb } from '../../../db/dexie.ts';
import { readLibraryRows } from '../../../db/syncEntityStore.ts';
import { readActiveUser } from '../../../sync/activeUser.ts';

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

type LibraryEntry = LocalLibraryEntry<Kind>;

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

export function useLibraryFetcher<K extends Kind>(kind: K, campaignId: string | null) {
  const [allSources, setAllSources] = useState(false);
  const fetchOptions = useCallback(
    async (q: string): Promise<LocalLibraryEntry<K>[]> => {
      if (!campaignId) return [];
      const campaign = await getLocalDb().campaigns.get(campaignId);
      if (kind === 'activeEffects' && campaign?.experimentalActiveEffects !== true) return [];
      const [rows, sources] = await Promise.all([
        readLibraryRows(campaignId, kind),
        readLibraryRows(campaignId, 'sources'),
      ]);
      const owner = campaign?.ownerId === readActiveUser();
      const available = rows.filter(owner ? canAdoptLibraryEntry : canPlayerSelectLibraryEntry);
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

  return { fetchOptions, allSources, setAllSources };
}
