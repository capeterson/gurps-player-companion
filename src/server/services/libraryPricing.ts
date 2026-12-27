import { eq } from 'drizzle-orm';
import { HTTPException } from 'hono/http-exception';
import {
  type LibraryGraph,
  type LibraryGraphEntry,
  validateLibraryGraph,
} from '../../shared/domain/libraryGraph.ts';
import { libraryEntryKey } from '../../shared/domain/libraryIdentity.ts';
import type { PricingCatalog } from '../../shared/domain/libraryPricing.ts';
import {
  type FollowedLibraryEntry,
  followLibraryIdentity,
} from '../../shared/domain/libraryReferences.ts';
import type { AuditTx } from '../db/auditContext.ts';
import {
  campaignLibraryActiveEffects,
  campaignLibraryBuildTemplates,
  campaignLibraryEnchantments,
  campaignLibraryLanguages,
  campaignLibraryManeuvers,
  campaignLibraryRaces,
  campaignLibrarySkills,
  campaignLibrarySpells,
  campaignLibraryStyles,
  campaignLibraryTechniques,
} from '../db/schema.ts';
import {
  campaignLibraryItems,
  campaignLibraryModifiers,
  campaignLibrarySources,
  campaignLibraryTraits,
} from '../db/schema.ts';

export async function loadPricingCatalog(tx: AuditTx, campaignId: string): Promise<PricingCatalog> {
  return {
    traits: await tx
      .select()
      .from(campaignLibraryTraits)
      .where(eq(campaignLibraryTraits.campaignId, campaignId)),
    items: await tx
      .select()
      .from(campaignLibraryItems)
      .where(eq(campaignLibraryItems.campaignId, campaignId)),
    modifiers: await tx
      .select()
      .from(campaignLibraryModifiers)
      .where(eq(campaignLibraryModifiers.campaignId, campaignId)),
  };
}
/** A campaign's library while a batch of writes is saved, kept in step with each write. */
export class LibraryBatch {
  constructor(public graph: LibraryGraph) {}
  save(section: string, row: LibraryGraphEntry): void {
    const rows = this.graph[section] ?? [];
    const index = rows.findIndex(({ id }) => id === row.id);
    this.graph = {
      ...this.graph,
      [section]: index < 0 ? [...rows, row] : rows.with(index, row),
    };
  }
}

/**
 * Validates the library as this write leaves it. When an update changes the
 * entry's identity, returns the entries whose references must be saved with it.
 * With `batch`, the library held there is used and only the move is settled: the
 * caller validates the finished library once.
 */
export async function validateLibraryPricingChange(
  tx: AuditTx,
  campaignId: string,
  section: string,
  body: Record<string, unknown>,
  existing?: LibraryGraphEntry,
  batch?: LibraryBatch,
): Promise<readonly FollowedLibraryEntry[]> {
  const merged = { ...existing, ...body } as LibraryGraphEntry;
  const moved =
    existing !== undefined &&
    section !== 'sources' &&
    libraryEntryKey(existing) !== libraryEntryKey(merged);
  if (batch && !moved) return [];
  /* compatibility guard; full graph validation follows */
  if (typeof body.sourceId === 'string') {
    const sources =
      batch?.graph.sources ??
      (await tx
        .select()
        .from(campaignLibrarySources)
        .where(eq(campaignLibrarySources.campaignId, campaignId)));
    if (!sources.some((source) => source.id === body.sourceId))
      throw new HTTPException(400, { message: 'Sourcebook does not belong to this campaign' });
  }
  // A REST source create receives its UUID from PostgreSQL on insert. Adding
  // an unreferenced book cannot invalidate existing links; its metadata has
  // already passed the create schema. Updates and sync creates have a UUID.
  if (section === 'sources' && !existing) return [];
  const catalog = batch?.graph ?? (await loadLibraryGraph(tx, campaignId));
  const rows = [...(catalog[section] ?? [])];
  const index = rows.findIndex((row) =>
    existing ? row.id === existing.id : libraryEntryKey(row) === libraryEntryKey(merged),
  );
  if (moved) {
    const other = rows.find(
      (row) => row.id !== existing.id && libraryEntryKey(row) === libraryEntryKey(merged),
    );
    if (other) {
      const book = (catalog.sources ?? []).find((source) => source.id === other.sourceId);
      throw new HTTPException(409, {
        message: `${other.name}${book ? ` from ${book.name}` : ''} is already in this library`,
      });
    }
  }
  const followed = moved ? followLibraryIdentity(catalog, section, existing, merged) : [];
  if (batch) return followed;
  if (index >= 0) rows[index] = { ...rows[index], ...merged };
  else rows.push(merged);
  const result: Record<string, readonly LibraryGraphEntry[]> = { ...catalog, [section]: rows };
  for (const { section: name, entry } of followed)
    result[name] = (result[name] ?? []).map((row) => (row.id === entry.id ? entry : row));
  try {
    validateLibraryGraph(result);
  } catch (error) {
    throw new HTTPException(400, { message: (error as Error).message });
  }
  return followed;
}

export async function loadLibraryGraph(tx: AuditTx, campaignId: string): Promise<LibraryGraph> {
  const tables = {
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
  };
  // One transaction is one connection: issue the reads in turn. Overlapping
  // queries on a pg client are deprecated and become an error in pg 9.
  const graph: Record<string, unknown[]> = {};
  for (const [key, table] of Object.entries(tables))
    graph[key] = await tx.select().from(table).where(eq(table.campaignId, campaignId));
  return graph as LibraryGraph;
}
export async function validateLibraryDeletion(
  tx: AuditTx,
  campaignId: string,
  section: string,
  id: string,
): Promise<void> {
  const graph = await loadLibraryGraph(tx, campaignId);
  try {
    validateLibraryGraph({
      ...graph,
      [section]: (graph[section] ?? []).filter((row) => row.id !== id),
    });
  } catch (error) {
    throw new HTTPException(400, { message: (error as Error).message });
  }
}
