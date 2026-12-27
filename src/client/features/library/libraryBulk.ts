import { accessLine, citationLine } from '../../../shared/domain/entryText/common.ts';
/** Plans one change to several entries of a category, so it can be read before it is made. */
import type { EntryContext } from '../../../shared/domain/entryText/contract.ts';
import { type LibraryGraph, validateLibraryGraph } from '../../../shared/domain/libraryGraph.ts';
import type { LibraryGraphEntry } from '../../../shared/domain/libraryGraph.ts';
import { followLibraryIdentity } from '../../../shared/domain/libraryReferences.ts';
import type { LibrarySectionKey } from '../../../shared/schemas/campaignLibrary.ts';
import type { LocalLibrarySource } from '../../db/dexie.ts';
import { type EntryAccess, accessLabel } from './entrySummaries.ts';
import type { LibraryRow } from './librarySections.ts';
import { clashingEntry, graphWith, referringEntries } from './useLocalLibrary.ts';

export interface BulkChange {
  readonly id: string;
  readonly name: string;
  readonly before: string;
  readonly after: string;
  readonly body: Record<string, unknown>;
}
export interface BulkPlan {
  readonly changes: readonly BulkChange[];
  /** Selected entries that stay as they are, each with the reason. */
  readonly kept: readonly { readonly name: string; readonly reason: string }[];
  /** Other entries whose rules will follow the change. */
  readonly follows: readonly string[];
}

const asGraph = (rows: LibraryRow) => rows as unknown as LibraryGraphEntry;

/** Moves entries to another book. Rules that name them follow. */
export function planSource(
  graph: LibraryGraph,
  section: LibrarySectionKey,
  rows: readonly LibraryRow[],
  book: LocalLibrarySource,
  context: EntryContext,
): BulkPlan {
  const changes: BulkChange[] = [];
  const kept: { name: string; reason: string }[] = [];
  const follows = new Set<string>();
  let current = graph;
  for (const row of rows) {
    const citation = citationLine.rules(row, context)[0] as
      | { sourceId: string | null; locator: string | null; source: string | null }
      | undefined;
    if (citation?.sourceId === book.id) {
      kept.push({ name: row.name, reason: `already in ${book.abbreviation}` });
      continue;
    }
    // An older free-text citation of this same book already says the page.
    const typed = citation && !citation.sourceId ? citation.source : null;
    const read = typed ? citationLine.read(typed, context, undefined) : null;
    const quoted = read?.ok ? (read.value as { sourceId: string; locator: string | null }) : null;
    const moved = {
      sourceId: book.id,
      locator: citation?.locator ?? (quoted?.sourceId === book.id ? quoted.locator : null),
      source: null,
    };
    const after = citationLine.write(moved, context) ?? book.abbreviation;
    const body = {
      sourceId: book.id,
      sourceLocator: moved.locator,
      source: after.length > 40 ? book.abbreviation : after,
    };
    const next = asGraph({ ...row, ...body } as LibraryRow);
    if (clashingEntry(current, section, next)) {
      kept.push({ name: row.name, reason: `${book.abbreviation} already has one by that name` });
      continue;
    }
    for (const { entry } of followLibraryIdentity(current, section, asGraph(row), next))
      if (entry.id !== row.id) follows.add(entry.name);
    current = graphWith(current, section, asGraph(row), next);
    changes.push({
      id: row.id,
      name: row.name,
      before: (citation && citationLine.write(citation, context)) || 'No source',
      after,
      body,
    });
  }
  return { changes, kept, follows: [...follows].sort((a, b) => a.localeCompare(b)) };
}

/** Changes who sees entries, or whether they can be added; what is not asked stays. */
export function planAccess(
  graph: LibraryGraph,
  section: LibrarySectionKey,
  rows: readonly LibraryRow[],
  wanted: Partial<EntryAccess>,
  context: EntryContext,
): BulkPlan {
  const changes: BulkChange[] = [];
  const kept: { name: string; reason: string }[] = [];
  let current = graph;
  for (const row of rows) {
    const before = (accessLine.rules(row, context)[0] as EntryAccess | undefined) ?? {
      restricted: false,
      status: 'complete',
    };
    const after = { ...before, ...wanted };
    if (after.restricted === before.restricted && after.status === before.status) {
      kept.push({ name: row.name, reason: 'already set that way' });
      continue;
    }
    const body = accessLine.fields([after], row) as Record<string, unknown>;
    const next = graphWith(current, section, undefined, asGraph({ ...row, ...body } as LibraryRow));
    try {
      if (after.status !== before.status) validateLibraryGraph(next);
    } catch {
      const users = referringEntries(current, section, asGraph(row)).map(({ entry }) => entry.name);
      kept.push({
        name: row.name,
        reason: users.length
          ? `the price of ${users.join(', ')} uses it`
          : 'its rules are not finished',
      });
      continue;
    }
    current = next;
    changes.push({
      id: row.id,
      name: row.name,
      before: accessLabel(before, section === 'maneuvers'),
      after: accessLabel(after, section === 'maneuvers'),
      body,
    });
  }
  return { changes, kept, follows: [] };
}

/** Deletes entries, except those that a remaining entry's rules still name. */
export function planDelete(
  graph: LibraryGraph,
  section: LibrarySectionKey,
  rows: readonly LibraryRow[],
): BulkPlan {
  const going = new Set(rows.map((row) => row.id));
  const kept: { name: string; reason: string }[] = [];
  // An entry kept for another's sake keeps whatever it names in turn.
  for (let settled = false; !settled; ) {
    settled = true;
    for (const row of rows) {
      if (!going.has(row.id)) continue;
      // A lens may name a race that is gone; a price or a modifier may not.
      const users = (
        section === 'races' ? [] : referringEntries(graph, section, asGraph(row))
      ).filter(({ entry }) => entry.id !== row.id && !going.has(entry.id ?? ''));
      if (!users.length) continue;
      going.delete(row.id);
      settled = false;
      kept.push({
        name: row.name,
        reason: `${users.map(({ entry }) => entry.name).join(', ')} refers to it`,
      });
    }
  }
  return {
    changes: rows
      .filter((row) => going.has(row.id))
      .map(({ id, name }) => ({ id, name, before: '', after: '', body: {} })),
    kept,
    follows: [],
  };
}
