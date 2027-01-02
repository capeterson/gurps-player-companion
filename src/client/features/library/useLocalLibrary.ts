/**
 * Local-first campaign library (AGENTS.md S0): every read comes from the
 * Dexie stores the sync cursor fills, and every write goes through the
 * outbox. Nothing here talks to `/campaigns/{id}/library` directly.
 */
import { useLiveQuery } from 'dexie-react-hooks';
import { useCallback, useRef } from 'react';
import {
  type LibraryGraph,
  type LibraryGraphEntry,
  validateLibraryGraph,
} from '../../../shared/domain/libraryGraph.ts';
import { canonicalLibraryKey, libraryEntryKey } from '../../../shared/domain/libraryIdentity.ts';
import { followLibraryIdentity } from '../../../shared/domain/libraryReferences.ts';
import { validateLibrarySkillSpecializationDefault } from '../../../shared/domain/librarySkillSpecializations.ts';
import { validateRaceDefinition } from '../../../shared/domain/race.ts';
import {
  LIBRARY_SCHEMAS,
  LIBRARY_SECTIONS,
  type LibrarySectionKey,
} from '../../../shared/schemas/campaignLibrary.ts';
import { libraryRaceCreate } from '../../../shared/schemas/race.ts';
import {
  LIBRARY_CLASS_BY_SECTION,
  LIBRARY_SECTION_BY_CLASS,
  isLibraryEntityClass,
} from '../../../shared/schemas/sync.ts';
import { type LocalLibraryEntry, type OutboxEntry, getLocalDb } from '../../db/dexie.ts';
import { readLibraryRows, syncEntityTable } from '../../db/syncEntityStore.ts';
import { draftValuesEqual } from '../../drafts/draftValues.ts';
import {
  enqueueCreate,
  enqueueDeletes,
  enqueueEntityPatch,
  newBatchId,
  newClientId,
} from '../../sync/outbox.ts';
import { sectionInfo } from './librarySections.ts';

export type LocalLibrary = { [K in LibrarySectionKey]: LocalLibraryEntry<K>[] };

type Row = { id: string; name: string; updatedAt?: string; revision?: number };

const nameOrder = new Intl.Collator(undefined, { sensitivity: 'base', numeric: true });
const byName = (a: Row, b: Row) => nameOrder.compare(a.name, b.name);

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
    const keep = <T extends Row>(row: T) => {
      const old = previous.current.get(row.id);
      const kept =
        old &&
        old.revision === row.revision &&
        old.updatedAt === row.updatedAt &&
        draftValuesEqual(old, row)
          ? old
          : row;
      next.set(row.id, kept);
      // A structurally identical row has the same section-specific fields.
      return kept as T;
    };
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
    const { stored, queued } = await readLocalLibrary(campaignId);
    // Following references changes fields, never the section a row belongs to.
    const library = followQueuedMoves(stored, queued) as unknown as LocalLibrary;
    const speculative = new Set(queued.map((op) => op.entityId));
    const { keep, commit } = reuse();
    const sorted: Record<string, Row[]> = {};
    for (const section of LIBRARY_SECTIONS) {
      // Live queries on the same store share Dexie's cached array, and a later
      // run can get it again, so build a new one and never write to this one.
      // Resolve a locally edited pricing rule against its exact definition,
      // not the server revision it was based on.
      const priced =
        section === 'traits' ||
        section === 'items' ||
        section === 'modifiers' ||
        section === 'races';
      const stamp = <T extends Row>(row: T) =>
        keep(priced && speculative.has(row.id) ? { ...row, revision: -1 } : row);
      sorted[section] =
        section === 'traits'
          ? library.traits.map(stamp).sort((a, b) => a.kind.localeCompare(b.kind) || byName(a, b))
          : (library[section] as readonly Row[]).map(stamp).sort(byName);
    }
    commit();
    return sorted as unknown as LocalLibrary;
  }, [campaignId, reuse]);
}

export function emptyLibrary(): LocalLibrary {
  const library = {} as LocalLibrary;
  for (const section of LIBRARY_SECTIONS) library[section] = [];
  return library;
}

/**
 * Rules that name an entry follow it when its key or source changes. The server
 * rewrites those rules in the transaction that moves the entry, and the cursor
 * brings them here; until then the same rewrite is applied to what is read, so
 * prices keep resolving while the move waits in the outbox.
 */
function followQueuedMoves(graph: LibraryGraph, queued: readonly OutboxEntry[]): LibraryGraph {
  return queuedMoves(graph, queued).reduce(
    (result, { section, before, after }) => graphWith(result, section, before, after),
    graph,
  );
}

interface QueuedMove {
  readonly section: LibrarySectionKey;
  readonly before: LibraryGraphEntry;
  readonly after: LibraryGraphEntry;
}
/** Entries whose key or source changed here and not yet on the server. */
function queuedMoves(graph: LibraryGraph, queued: readonly OutboxEntry[]): readonly QueuedMove[] {
  return queued.flatMap((op) => {
    if (op.command !== 'patch' || op.fieldPath !== undefined || !op.prevValue) return [];
    if (!isLibraryEntityClass(op.entityClass)) return [];
    const section = LIBRARY_SECTION_BY_CLASS[op.entityClass];
    const after = graph[section]?.find((row) => row.id === op.entityId);
    if (!after || section === 'sources') return [];
    const before = { ...after, ...(op.prevValue as Partial<LibraryGraphEntry>) };
    return libraryEntryKey(before) === libraryEntryKey(after) ? [] : [{ section, before, after }];
  });
}

/** One entry's rules after the queued moves, with only the fields that this changes. */
function followed(
  section: LibrarySectionKey,
  entry: LibraryGraphEntry,
  moves: readonly QueuedMove[],
): Readonly<Record<string, unknown>> {
  const changes: Record<string, unknown> = {};
  for (const move of moves)
    for (const found of followLibraryIdentity(
      { [section]: [{ ...entry, ...changes }] },
      move.section,
      move.before,
      move.after,
    ))
      if (found.entry.id === entry.id) Object.assign(changes, found.changes);
  return changes;
}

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
function validateEntry(
  section: LibrarySectionKey,
  graph: LibraryGraph,
  entry: Record<string, unknown> & { id: string },
  before: LibraryGraphEntry | undefined,
): void {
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
  const body = LIBRARY_SCHEMAS[section].createSchema.parse(raw);
  const id = newClientId();
  const { stored, queued } = await readLocalLibrary(campaignId);
  validateEntry(section, followQueuedMoves(stored, queued), { ...body, id }, undefined);
  await enqueueCreate({
    entityClass: LIBRARY_CLASS_BY_SECTION[section],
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
  const entityClass = LIBRARY_CLASS_BY_SECTION[section];
  const { updateSchema: update } = LIBRARY_SCHEMAS[section];
  const body = update.parse(raw) as Record<string, unknown>;
  const current = (await syncEntityTable(entityClass)?.get(id)) as LibraryGraphEntry | undefined;
  if (!current) throw new Error(`This ${sectionInfo(section).noun} no longer exists.`);
  const { stored, queued } = await readLocalLibrary(campaignId);
  // The server rewrites this entry's rules when an earlier move arrives, so the
  // edit that follows it must say, and be compared with, the rewritten ones. A
  // rule may also name a new entry that took the old name: that one stays.
  const moves = queuedMoves(stored, queued).filter((move) => move.after.id !== id);
  const taken = (move: QueuedMove) =>
    stored[move.section]?.some((row) => libraryEntryKey(row) === libraryEntryKey(move.before));
  const rewritten = followed(
    section,
    { ...current, ...body, id } as LibraryGraphEntry,
    moves.filter((move) => !taken(move)),
  );
  for (const [key, value] of Object.entries(rewritten)) if (key in body) body[key] = value;
  const merged = { ...current, ...body, id };
  validateEntry(section, followQueuedMoves(stored, queued), merged, current);
  await enqueueEntityPatch({
    entityClass,
    entityId: id,
    campaignId,
    attemptedValue: body,
    humanName: inHistory(section, merged.name),
    ...(moves.length
      ? { settledPrev: (baseline) => followed(section, baseline as LibraryGraphEntry, moves) }
      : {}),
  });
}

/** One gesture over several entries of a category: all of them are queued, or none. */
export async function patchLibraryEntries(
  campaignId: string,
  section: LibrarySectionKey,
  patches: readonly { readonly id: string; readonly name: string; readonly body: object }[],
): Promise<void> {
  const entityClass = LIBRARY_CLASS_BY_SECTION[section];
  const { updateSchema: update } = LIBRARY_SCHEMAS[section];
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
  const { stored, queued } = await readLocalLibrary(campaignId);
  const graph = followQueuedMoves(stored, queued);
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
      entityClass: LIBRARY_CLASS_BY_SECTION[section],
      entityId: id,
      campaignId,
      humanName: inHistory(section, name),
    })),
  );
}

/** The library as stored here, and the edits to it that have not reached the server. */
async function readLocalLibrary(
  campaignId: string,
): Promise<{ readonly stored: LibraryGraph; readonly queued: readonly OutboxEntry[] }> {
  const db = getLocalDb();
  const [sections, queued] = await Promise.all([
    Promise.all(
      LIBRARY_SECTIONS.map(async (key) => [key, await readLibraryRows(campaignId, key)] as const),
    ),
    db.outbox
      .where('status')
      .anyOf(['pending', 'in_flight', 'transient_retry'])
      .filter((op) => op.parentId === campaignId && isLibraryEntityClass(op.entityClass))
      .toArray(),
  ]);
  return { stored: Object.fromEntries(sections) as LibraryGraph, queued };
}
