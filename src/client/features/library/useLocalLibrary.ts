/**
 * Local-first campaign library (AGENTS.md S0): every read comes from the
 * Dexie stores the sync cursor fills, and every write goes through the
 * outbox. Nothing here talks to `/campaigns/{id}/library` directly.
 */
import { useLiveQuery } from 'dexie-react-hooks';
import { useCallback, useRef } from 'react';
import { ENTRY_SCHEMAS } from '../../../shared/domain/entryText/sections.ts';
import {
  type LibraryGraph,
  type LibraryGraphEntry,
  validateLibraryGraph,
} from '../../../shared/domain/libraryGraph.ts';
import { canonicalLibraryKey, libraryEntryKey } from '../../../shared/domain/libraryIdentity.ts';
import { followLibraryIdentity } from '../../../shared/domain/libraryReferences.ts';
import { validateLibrarySkillSpecializationDefault } from '../../../shared/domain/librarySkillSpecializations.ts';
import { validateRaceDefinition } from '../../../shared/domain/race.ts';
import { activeEffectDefinitionUpdate } from '../../../shared/schemas/activeEffects.ts';
import {
  LIBRARY_SECTIONS,
  type LibrarySectionKey,
  libraryEnchantmentUpdate,
  libraryItemUpdate,
  libraryLanguageUpdate,
  librarySkillUpdate,
  librarySpellUpdate,
  libraryStyleUpdate,
  libraryTechniqueUpdate,
  libraryTraitUpdate,
} from '../../../shared/schemas/campaignLibrary.ts';
import {
  libraryModifierUpdate,
  librarySourceUpdate,
} from '../../../shared/schemas/libraryMetadata.ts';
import { libraryRaceCreate, libraryRaceUpdate } from '../../../shared/schemas/race.ts';
import type { LibraryEntityClass } from '../../../shared/schemas/sync.ts';
import type { LocalLibraryRace } from '../../db/dexie.ts';
import { LIBRARY_STORE_NAMES } from '../../db/dexie.ts';
import type { LocalLibraryModifier, LocalLibrarySource } from '../../db/dexie.ts';
import {
  type LocalLibraryActiveEffect,
  type LocalLibraryEnchantment,
  type LocalLibraryItem,
  type LocalLibraryLanguage,
  type LocalLibrarySkill,
  type LocalLibrarySpell,
  type LocalLibraryStyle,
  type LocalLibraryTechnique,
  type LocalLibraryTrait,
  type OutboxEntry,
  getLocalDb,
} from '../../db/dexie.ts';
import { syncEntityTable } from '../../db/syncEntityStore.ts';
import { draftValuesEqual } from '../../drafts/draftValues.ts';
import {
  enqueueCreate,
  enqueueDeletes,
  enqueueEntityPatch,
  newBatchId,
  newClientId,
} from '../../sync/outbox.ts';
import { sectionInfo } from './librarySections.ts';

export type LocalLibrary = {
  races: LocalLibraryRace[];
  sources: LocalLibrarySource[];
  modifiers: LocalLibraryModifier[];
  traits: LocalLibraryTrait[];
  skills: LocalLibrarySkill[];
  spells: LocalLibrarySpell[];
  items: LocalLibraryItem[];
  languages: LocalLibraryLanguage[];
  techniques: LocalLibraryTechnique[];
  styles: LocalLibraryStyle[];
  enchantments: LocalLibraryEnchantment[];
  activeEffects: LocalLibraryActiveEffect[];
};

/** Cursor rows preserve PostgreSQL numeric strings; UI forms and pickers use API numbers. */
export function normalizeLibraryItemRow(row: LocalLibraryItem): LocalLibraryItem {
  return {
    ...row,
    cost: Number(row.cost),
    weightLbs: Number(row.weightLbs),
    hideawayCapacityLbs: Number(row.hideawayCapacityLbs),
  };
}

type Row = { id: string; name: string; updatedAt?: string; revision?: number };

const byName = (a: { name: string }, b: { name: string }) =>
  a.name.localeCompare(b.name, undefined, { sensitivity: 'base', numeric: true });

/**
 * Reuse the previous object for rows whose content did not change. Dexie
 * hands back fresh objects on every observed change; stable identities let
 * memoized rows and the search haystack cache skip untouched entries when one
 * entry changes. A moved revision or updatedAt is a cheap proof of change,
 * but an unmoved one is not proof of sameness: a rollback restores fields
 * without stamping either, so open editors must still see the new content.
 * One `begin()` per read covers every store.
 */
function useRowReuse() {
  const previous = useRef(new Map<string, Row>());
  return useCallback(() => {
    const next = new Map<string, Row>();
    const keep = <T extends Row>(rows: T[]): T[] =>
      rows.map((row) => {
        const old = previous.current.get(row.id);
        const kept = (
          old &&
          old.revision === row.revision &&
          old.updatedAt === row.updatedAt &&
          draftValuesEqual(old, row)
            ? old
            : row
        ) as T;
        next.set(row.id, kept);
        return kept;
      });
    return {
      keep,
      commit: () => {
        previous.current = next;
      },
    };
  }, []);
}

/** The whole library of one campaign, live from Dexie. `undefined` while the first read resolves. */
export function useLocalLibrary(campaignId: string | null): LocalLibrary | undefined {
  const reuse = useRowReuse();
  return useLiveQuery(async () => {
    if (!campaignId) return emptyLibrary();
    const db = getLocalDb();
    const [
      races,
      traits,
      skills,
      spells,
      items,
      languages,
      techniques,
      styles,
      enchantments,
      effects,
      sources,
      modifiers,
      pending,
    ] = await Promise.all([
      db.campaignLibraryRaces.where('campaignId').equals(campaignId).toArray(),
      db.campaignLibraryTraits.where('campaignId').equals(campaignId).toArray(),
      db.campaignLibrarySkills.where('campaignId').equals(campaignId).toArray(),
      db.campaignLibrarySpells.where('campaignId').equals(campaignId).toArray(),
      db.campaignLibraryItems.where('campaignId').equals(campaignId).toArray(),
      db.campaignLibraryLanguages.where('campaignId').equals(campaignId).toArray(),
      db.campaignLibraryTechniques.where('campaignId').equals(campaignId).toArray(),
      db.campaignLibraryStyles.where('campaignId').equals(campaignId).toArray(),
      db.campaignLibraryEnchantments.where('campaignId').equals(campaignId).toArray(),
      db.campaignLibraryActiveEffects.where('campaignId').equals(campaignId).toArray(),
      db.campaignLibrarySources.where('campaignId').equals(campaignId).toArray(),
      db.campaignLibraryModifiers.where('campaignId').equals(campaignId).toArray(),
      db.outbox.where('status').anyOf(['pending', 'in_flight', 'transient_retry']).toArray(),
    ]);
    const queued = pending.filter(
      (op) => op.parentId === campaignId && op.entityClass.startsWith('campaign_library_'),
    );
    const followed = followQueuedMoves(
      {
        races,
        sources,
        modifiers,
        traits,
        skills,
        spells,
        items: items.map(normalizeLibraryItemRow),
        languages,
        techniques,
        styles,
        enchantments,
        activeEffects: effects,
      } as unknown as LibraryGraph,
      queued,
    ) as unknown as LocalLibrary;
    // A locally edited rule is not the server revision it was based on. Resolve
    // against its exact definition until the queued write receives a revision.
    const speculative = new Set(queued.map((op) => op.entityId));
    const pricingRows = <T extends { id: string; revision: number }>(rows: T[]) =>
      rows.map((row) => (speculative.has(row.id) ? { ...row, revision: -1 } : row));
    const { keep, commit } = reuse();
    const library: LocalLibrary = {
      races: keep(pricingRows(followed.races)).sort(byName),
      traits: keep(pricingRows(followed.traits)).sort(
        (a, b) => a.kind.localeCompare(b.kind) || byName(a, b),
      ),
      skills: keep(followed.skills).sort(byName),
      spells: keep(followed.spells).sort(byName),
      items: keep(pricingRows(followed.items)).sort(byName),
      languages: keep(followed.languages).sort(byName),
      techniques: keep(followed.techniques).sort(byName),
      styles: keep(followed.styles).sort(byName),
      enchantments: keep(followed.enchantments).sort(byName),
      activeEffects: keep(followed.activeEffects).sort(byName),
      sources: keep(followed.sources).sort(byName),
      modifiers: keep(pricingRows(followed.modifiers)).sort(byName),
    };
    commit();
    return library;
  }, [campaignId, reuse]);
}

export function emptyLibrary(): LocalLibrary {
  return {
    races: [],
    sources: [],
    modifiers: [],
    traits: [],
    skills: [],
    spells: [],
    items: [],
    languages: [],
    techniques: [],
    styles: [],
    enchantments: [],
    activeEffects: [],
  };
}

/** How each category is stored and patched; creation uses the shared entry schemas. */
export const LIBRARY_CLASSES = {
  races: { entityClass: 'campaign_library_race', update: libraryRaceUpdate },
  sources: { entityClass: 'campaign_library_source', update: librarySourceUpdate },
  modifiers: { entityClass: 'campaign_library_modifier', update: libraryModifierUpdate },
  traits: { entityClass: 'campaign_library_trait', update: libraryTraitUpdate },
  skills: { entityClass: 'campaign_library_skill', update: librarySkillUpdate },
  spells: { entityClass: 'campaign_library_spell', update: librarySpellUpdate },
  items: { entityClass: 'campaign_library_item', update: libraryItemUpdate },
  languages: { entityClass: 'campaign_library_language', update: libraryLanguageUpdate },
  techniques: { entityClass: 'campaign_library_technique', update: libraryTechniqueUpdate },
  styles: { entityClass: 'campaign_library_style', update: libraryStyleUpdate },
  enchantments: { entityClass: 'campaign_library_enchantment', update: libraryEnchantmentUpdate },
  activeEffects: {
    entityClass: 'campaign_library_active_effect',
    update: activeEffectDefinitionUpdate,
  },
} as const satisfies Record<
  LibrarySectionKey,
  { entityClass: LibraryEntityClass; update: { parse(value: unknown): unknown } }
>;

/**
 * Rules that name an entry follow it when its key or source changes. The server
 * rewrites those rules in the transaction that moves the entry, and the cursor
 * brings them here; until then the same rewrite is applied to what is read, so
 * prices keep resolving while the move waits in the outbox.
 */
function followQueuedMoves(graph: LibraryGraph, queued: readonly OutboxEntry[]): LibraryGraph {
  let result = graph;
  for (const op of queued) {
    if (op.command !== 'patch' || op.fieldPath !== undefined || !op.prevValue) continue;
    const section = SECTION_BY_CLASS.get(op.entityClass);
    const now = section && (result[section] ?? []).find((row) => row.id === op.entityId);
    if (!now || section === 'sources') continue;
    const before = { ...now, ...(op.prevValue as Partial<LibraryGraphEntry>) };
    if (libraryEntryKey(before) === libraryEntryKey(now)) continue;
    result = graphWith(result, section, before, now);
  }
  return result;
}
const SECTION_BY_CLASS = new Map<string, LibrarySectionKey>(
  LIBRARY_SECTIONS.map((section) => [LIBRARY_CLASSES[section].entityClass, section]),
);

/** The entry has the same name, source and kind as another one, so it needs a different one. */
export class LibraryEntryClash extends Error {
  constructor(
    readonly section: LibrarySectionKey,
    readonly entry: { readonly name: string; readonly source?: string | null | undefined },
  ) {
    super(
      `Another ${sectionInfo(section).noun} here is already called ${entry.name}${entry.source ? ` in ${entry.source}` : ''}.`,
    );
  }
}

/**
 * The library as it will be once `after` replaces `before`. The server follows
 * a changed key or source through every rule that names the entry; so does this.
 */
export function graphWith(
  graph: LibraryGraph,
  section: LibrarySectionKey,
  before: LibraryGraphEntry | undefined,
  after: LibraryGraphEntry,
): LibraryGraph {
  const next: Record<string, readonly LibraryGraphEntry[]> = {
    ...graph,
    [section]: [...(graph[section] ?? []).filter((row) => row.id !== after.id), after],
  };
  for (const { section: referring, entry } of before
    ? followLibraryIdentity(graph, section, before, after)
    : [])
    next[referring] = (next[referring] ?? []).map((row) => (row.id === entry.id ? entry : row));
  return next;
}

/** An entry that shares the natural key the server keeps unique, or undefined. */
export const clashingEntry = (
  graph: LibraryGraph,
  section: LibrarySectionKey,
  entry: LibraryGraphEntry,
) =>
  section === 'sources'
    ? undefined
    : (graph[section] ?? []).find(
        (row) => row.id !== entry.id && libraryEntryKey(row) === libraryEntryKey(entry),
      );

/**
 * Every check the server makes that this device can make too, so an invalid
 * entry stays open in its editor instead of being queued and visibly rolled
 * back later (AGENTS.md S13).
 */
async function validateEntry(
  section: LibrarySectionKey,
  campaignId: string,
  entry: Record<string, unknown> & { id: string },
  before: LibraryGraphEntry | undefined,
): Promise<void> {
  if (section === 'races')
    validateRaceDefinition(
      Object.fromEntries(Object.keys(libraryRaceCreate.shape).map((key) => [key, entry[key]])),
    );
  if (section === 'skills')
    validateLibrarySkillSpecializationDefault(
      String(entry.name ?? ''),
      entry.specializationPolicy as never,
      entry.defaultSpecialization as string | null | undefined,
    );
  const graph = await readLocalLibraryGraph(campaignId);
  const after = entry as unknown as LibraryGraphEntry;
  const clash = clashingEntry(graph, section, after);
  if (clash) throw new LibraryEntryClash(section, clash as { name: string });
  validateLibraryGraph(graphWith(graph, section, before, after));
}

const inHistory = (section: LibrarySectionKey, name: unknown) =>
  `library ${sectionInfo(section).noun} "${String(name)}"`;

/**
 * Local-first writes for library entries. Each call validates, then writes
 * Dexie and the outbox in one transaction. Later server rejections roll back
 * with a persisted toast and a row flash (S5).
 */
export async function createLibraryEntry(
  campaignId: string,
  section: LibrarySectionKey,
  raw: Record<string, unknown>,
): Promise<string> {
  const body = ENTRY_SCHEMAS[section].parse(raw) as Record<string, unknown>;
  const id = newClientId();
  await validateEntry(section, campaignId, { ...body, id }, undefined);
  await enqueueCreate({
    entityClass: LIBRARY_CLASSES[section].entityClass,
    entityId: id,
    campaignId,
    attemptedValue: body,
    humanName: inHistory(section, body.name),
  });
  return id;
}

export async function updateLibraryEntry(
  campaignId: string,
  section: LibrarySectionKey,
  id: string,
  raw: Record<string, unknown>,
): Promise<void> {
  const { entityClass, update } = LIBRARY_CLASSES[section];
  const body = update.parse(raw) as Record<string, unknown>;
  const current = (await syncEntityTable(entityClass)?.get(id)) as LibraryGraphEntry | undefined;
  if (!current) throw new Error(`This ${sectionInfo(section).noun} no longer exists.`);
  const merged = { ...current, ...body, id };
  await validateEntry(section, campaignId, merged, current);
  await enqueueEntityPatch({
    entityClass,
    entityId: id,
    campaignId,
    attemptedValue: body,
    humanName: inHistory(section, merged.name),
  });
}

/** One gesture over several entries of a category: all of them are queued, or none. */
export async function patchLibraryEntries(
  campaignId: string,
  section: LibrarySectionKey,
  patches: readonly { readonly id: string; readonly name: string; readonly body: object }[],
): Promise<void> {
  const { entityClass, update } = LIBRARY_CLASSES[section];
  const batchId = patches.length > 1 ? newBatchId() : undefined;
  const db = getLocalDb();
  const table = syncEntityTable(entityClass);
  if (!table) return;
  await db.transaction('rw', [db.outbox, table], async () => {
    for (const { id, name, body } of patches)
      await enqueueEntityPatch({
        entityClass,
        entityId: id,
        campaignId,
        attemptedValue: update.parse(body) as Record<string, unknown>,
        humanName: inHistory(section, name),
        batchId,
      });
  });
}

/** The entries whose rules name `entry`. */
export const referringEntries = (
  graph: LibraryGraph,
  section: LibrarySectionKey,
  entry: LibraryGraphEntry,
) =>
  followLibraryIdentity(graph, section, entry, {
    ...entry,
    key: `${canonicalLibraryKey(entry.key || entry.name)} (removed)`,
  });

/** Deletes the entries together. A rule goes before what it refers to, as the server requires. */
export async function deleteLibraryEntries(
  campaignId: string,
  section: LibrarySectionKey,
  entries: readonly { readonly id: string; readonly name: string }[],
): Promise<void> {
  const graph = await readLocalLibraryGraph(campaignId);
  const doomed = new Set(entries.map((entry) => entry.id));
  validateLibraryGraph({
    ...graph,
    [section]: (graph[section] ?? []).filter((row) => !doomed.has(row.id ?? '')),
  });
  const ordered: (typeof entries)[number][] = [];
  const place = (id: string | undefined) => {
    const entry = entries.find((item) => item.id === id);
    if (!entry || !doomed.delete(entry.id)) return;
    const row = graph[section]?.find((item) => item.id === id);
    for (const { entry: referring } of row ? referringEntries(graph, section, row) : [])
      place(referring.id);
    ordered.push(entry);
  };
  for (const entry of entries) place(entry.id);
  await enqueueDeletes(
    ordered.map(({ id, name }) => ({
      entityClass: LIBRARY_CLASSES[section].entityClass,
      entityId: id,
      campaignId,
      humanName: inHistory(section, name),
    })),
  );
}

async function readLocalLibraryGraph(campaignId: string): Promise<LibraryGraph> {
  const db = getLocalDb();
  const [stores, queued] = await Promise.all([
    Promise.all(
      LIBRARY_STORE_NAMES.map(async (name) => {
        const suffix = name.replace('campaignLibrary', '');
        const key = suffix[0]?.toLowerCase() + suffix.slice(1);
        return [key, await db.table(name).where('campaignId').equals(campaignId).toArray()];
      }),
    ),
    db.outbox.where('status').anyOf(['pending', 'in_flight', 'transient_retry']).toArray(),
  ]);
  return followQueuedMoves(
    Object.fromEntries(stores) as LibraryGraph,
    queued.filter((op) => op.parentId === campaignId),
  );
}
