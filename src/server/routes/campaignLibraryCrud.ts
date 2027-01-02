import type { LibraryGraph, LibraryGraphEntry } from '../../shared/domain/libraryGraph.ts';
import { normalizePricingWrite } from '../../shared/domain/libraryPricing.ts';
import { LIBRARY_SECTIONS, type LibrarySectionKey } from '../../shared/schemas/campaignLibrary.ts';
import {
  type LibraryBatch,
  validateLibraryDeletion,
  validateLibraryPricingChange,
} from '../services/libraryPricing.ts';
/**
 * Config-driven factory for the campaign-library CRUD routes and the YAML
 * import upsert loop.  `campaignLibrary.ts` calls `registerLibraryCrud`
 * once per entity kind with a
 * `LibraryEntityConfig` from `campaignLibraryEntities.ts`; each call
 * registers the POST/PATCH/DELETE triple with the same literal paths,
 * operation summaries, and status codes the hand-written routes used to
 * have, so the emitted OpenAPI document is unchanged. `upsertByKey` is the
 * same generalization applied to the YAML import's per-section
 * load-existing/key-by-name/update-or-insert/prune loop.
 *
 * Drizzle's table/row typing is computed from a table's *concrete*
 * column set, which a function generic over `TTable extends LibraryTable`
 * can't expose (the bound only promises `id`/`campaignId`). Rather than
 * spray `any` through the public surface, the handful of raw
 * `tx.insert/update/delete/select(cfg.table)` calls below go through the
 * small `asTable` helper (and cast their results right back to
 * `TTable['$inferSelect']`), so the `any` stays confined to that one
 * boundary; every function in this file still has a fully-typed
 * signature, and callers never see the escape hatch.
 */

import { randomUUID } from 'node:crypto';
import { createRoute, z } from '@hono/zod-openapi';
import { and, eq } from 'drizzle-orm';
import { HTTPException } from 'hono/http-exception';
import { uuid } from '../../shared/schemas/common.ts';
import { lockCampaignOwner } from '../auth/permissions.ts';
import type { AuditTx } from '../db/auditContext.ts';
import { withAudit } from '../db/auditContext.ts';
import type { getDb } from '../db/client.ts';
import { isUniqueViolation } from '../db/errors.ts';
import { type createOpenApiApp, errorResponse } from '../openapi/app.ts';
import {
  advanceLibraryCampaignRevision,
  publishLibraryInvalidation,
} from '../services/libraryInvalidation.ts';
import { refreshOwnedLibraryMechanics } from '../services/ownedLibraryMechanics.ts';
import { buildPatchSet } from '../services/patchSet.ts';
import { libraryEntryDescriptions } from './campaignLibraryDescriptions.ts';
import {
  type LibraryEntityConfig,
  type LibraryTable,
  librarySectionConfig,
} from './campaignLibraryEntities.ts';

type LibraryRouter = ReturnType<typeof createOpenApiApp>;

/** Either a bare `getDb()` handle or a `withAudit` transaction — both support `.select()`. */
type DbOrTx = AuditTx | ReturnType<typeof getDb>;

/** The generic-table escape hatch described in the file doc comment, contained to this module. */
// biome-ignore lint/suspicious/noExplicitAny: generic Drizzle table typing can't be recovered from `TTable extends LibraryTable`.
function asTable(table: LibraryTable): any {
  return table;
}

/**
 * Rows for one campaign, in the entity's list order. Shared by
 * `GET /campaigns/{id}/library` and the YAML export route.
 */
export async function selectLibrarySection<TTable extends LibraryTable, TCreate, TUpdate, TOut>(
  db: DbOrTx,
  cfg: LibraryEntityConfig<TTable, TCreate, TUpdate, TOut>,
  campaignId: string,
): Promise<TTable['$inferSelect'][]> {
  const rows = await db
    .select()
    .from(asTable(cfg.table))
    .where(eq(cfg.table.campaignId, campaignId))
    .orderBy(...cfg.orderBy);
  return rows as TTable['$inferSelect'][];
}

/** Both structured and YAML reads expose books to members, but restricted content only to owners. */
export async function selectVisibleLibrarySection<
  TTable extends LibraryTable,
  TCreate,
  TUpdate,
  TOut,
>(
  db: DbOrTx,
  cfg: LibraryEntityConfig<TTable, TCreate, TUpdate, TOut>,
  campaignId: string,
  owner: boolean,
) {
  const rows = await selectLibrarySection(db, cfg, campaignId);
  return owner || cfg.yamlKey === 'sources' ? rows : rows.filter((row) => !row.restricted);
}

/** Unordered variant of `selectLibrarySection`, used for the import's existing-rows scan. */
async function selectExisting<TTable extends LibraryTable, TCreate, TUpdate, TOut>(
  tx: AuditTx,
  cfg: LibraryEntityConfig<TTable, TCreate, TUpdate, TOut>,
  campaignId: string,
): Promise<TTable['$inferSelect'][]> {
  const rows = await tx
    .select()
    .from(asTable(cfg.table))
    .where(eq(cfg.table.campaignId, campaignId));
  return rows as TTable['$inferSelect'][];
}

/** Minimal shape the factory's handlers need from a Hono context — see the file doc comment. */
interface LibraryReqCtx<TParams, TJson> {
  get(key: 'user'): { id: string };
  req: {
    valid(target: 'param'): TParams;
    valid(target: 'json'): TJson;
  };
  json(body: unknown, status: number): Response;
  body(body: null, status: number): Response;
}

type IdParams = { id: string };
type ItemParams<TParamName extends string> = IdParams & Record<TParamName, string>;

/** Bridge for registering a handler whose context type we've already pinned above. */
type LooseOpenApiRouter = {
  openapi(route: unknown, handler: (c: never) => unknown): unknown;
};

/** Register the POST/PATCH/DELETE route triple for one library entity kind. */
export function registerLibraryCrud<
  TTable extends LibraryTable,
  TCreate,
  TUpdate,
  TOut,
  TParamName extends string,
>(
  router: LibraryRouter,
  cfg: LibraryEntityConfig<TTable, TCreate, TUpdate, TOut, TParamName>,
): void {
  const listPath = `/campaigns/{id}/library/${cfg.pathSegment}`;
  const itemPath = `${listPath}/{${cfg.paramName}}`;
  const loose = router as unknown as LooseOpenApiRouter;
  const descriptions = libraryEntryDescriptions(cfg.yamlKey, cfg.entityLabel);

  // The item-route params object has a dynamic key (`traitId`, `skillId`, ...);
  // zod's computed-property syntax collapses that to an index signature at
  // the type level, so `z.ZodObject` (rather than trying to preserve
  // the precise `{ id, [paramName]: string }` shape through `createRoute`)
  // is the honest type here — the handlers below read `params[cfg.paramName]`
  // against the `ItemParams<TParamName>` type declared explicitly instead.
  const itemParams: z.ZodObject = z.object({
    id: uuid,
    [cfg.paramName]: uuid,
  });

  loose.openapi(
    createRoute({
      method: 'post',
      path: listPath,
      tags: ['campaigns'],
      security: [{ bearerAuth: [] }],
      summary: cfg.summaries.post,
      description: descriptions.post,
      request: {
        params: z.object({ id: uuid }),
        body: {
          required: true,
          content: { 'application/json': { schema: cfg.createSchema } },
        },
      },
      responses: {
        201: {
          description: 'Created',
          content: { 'application/json': { schema: cfg.outSchema } },
        },
        400: errorResponse('Validation failed'),
        403: errorResponse('Forbidden'),
        404: errorResponse('Campaign not found'),
        409: errorResponse('Duplicate name'),
      },
    }),
    async (c: LibraryReqCtx<IdParams, TCreate>) => {
      const user = c.get('user');
      const { id } = c.req.valid('param');
      const body = c.req.valid('json');
      const row = await asDuplicateConflict(cfg, () =>
        withAudit(user.id, undefined, async (tx) => {
          await lockCampaignOwner(tx, id, user.id);
          return createLibraryEntry(tx, cfg, id, body);
        }),
      );
      await publishLibraryInvalidation(id);
      return c.json(cfg.toOut(row), 201);
    },
  );

  loose.openapi(
    createRoute({
      method: 'patch',
      path: itemPath,
      tags: ['campaigns'],
      security: [{ bearerAuth: [] }],
      summary: cfg.summaries.patch,
      description: descriptions.patch,
      request: {
        params: itemParams,
        body: {
          required: true,
          content: { 'application/json': { schema: cfg.updateSchema } },
        },
      },
      responses: {
        200: {
          description: 'Updated',
          content: { 'application/json': { schema: cfg.outSchema } },
        },
        400: errorResponse('Validation failed'),
        403: errorResponse('Forbidden'),
        404: errorResponse('Not found'),
        409: errorResponse('Duplicate name'),
      },
    }),
    async (c: LibraryReqCtx<ItemParams<TParamName>, TUpdate>) => {
      const user = c.get('user');
      const params = c.req.valid('param');
      const { id } = params;
      const itemId = params[cfg.paramName];
      const body = c.req.valid('json');
      const row = await asDuplicateConflict(cfg, () =>
        // One batch: entries that refer to this one may be saved with it.
        withAudit(user.id, randomUUID(), async (tx) => {
          await lockCampaignOwner(tx, id, user.id);
          const result = await updateLibraryEntry(tx, cfg, id, itemId, body);
          // Throw inside the transaction so a miss rolls back the campaign touch.
          if (result.kind !== 'updated')
            throw new HTTPException(404, { message: `${cfg.entityLabel} not found` });
          return result.row;
        }),
      );
      await publishLibraryInvalidation(id, cfg.yamlKey === 'maneuvers');
      return c.json(cfg.toOut(row), 200);
    },
  );

  loose.openapi(
    createRoute({
      method: 'delete',
      path: itemPath,
      tags: ['campaigns'],
      security: [{ bearerAuth: [] }],
      summary: cfg.summaries.delete,
      description: descriptions.delete,
      request: { params: itemParams },
      responses: {
        204: { description: 'Deleted' },
        400: errorResponse('Referenced definition cannot be deleted'),
        403: errorResponse('Forbidden'),
        404: errorResponse('Not found'),
      },
    }),
    async (c: LibraryReqCtx<ItemParams<TParamName>, unknown>) => {
      const user = c.get('user');
      const params = c.req.valid('param');
      const { id } = params;
      const itemId = params[cfg.paramName];
      await withAudit(user.id, undefined, async (tx) => {
        await lockCampaignOwner(tx, id, user.id);
        if (!(await deleteLibraryEntry(tx, cfg, id, itemId)))
          throw new HTTPException(404, { message: `${cfg.entityLabel} not found` });
      });
      await publishLibraryInvalidation(id, cfg.yamlKey === 'maneuvers');
      return c.body(null, 204);
    },
  );
}

/** REST reports a duplicate natural key as 409; sync maps the raw violation to `conflict`. */
async function asDuplicateConflict<T>(
  cfg: { entityLabel: string },
  run: () => Promise<T>,
): Promise<T> {
  try {
    return await run();
  } catch (err) {
    if (isUniqueViolation(err)) {
      throw new HTTPException(409, {
        message: `a ${cfg.entityLabel} with that name already exists`,
      });
    }
    throw err;
  }
}

/**
 * Insert one library entry. Shared by the REST POST route and the
 * `/sync/operations` dispatcher so both doors apply identical validation,
 * reference preparation and campaign-revision fan-out (AGENTS.md S12).
 * Sync passes the client-generated id (S7); REST lets Postgres assign one.
 * Callers authorize the campaign owner first. A duplicate natural key
 * propagates as the raw unique violation for the caller to classify.
 */
export async function createLibraryEntry<TTable extends LibraryTable, TCreate, TUpdate, TOut>(
  tx: AuditTx,
  cfg: LibraryEntityConfig<TTable, TCreate, TUpdate, TOut, string>,
  campaignId: string,
  body: TCreate,
  id?: string,
  options: LibraryWriteOptions = {},
): Promise<TTable['$inferSelect']> {
  cfg.validateCreate?.(body);
  if (!options.batch) await advanceLibraryCampaignRevision(tx, campaignId);
  const priced = normalizePricingWrite(cfg.yamlKey, body as Record<string, unknown>) as TCreate;
  const prepared = cfg.prepareValues
    ? ((await cfg.prepareValues(tx, campaignId, priced)) as TCreate)
    : priced;
  await validateLibraryPricingChange(
    tx,
    campaignId,
    cfg.yamlKey,
    prepared as Record<string, unknown>,
    undefined,
    options.batch,
  );
  const values = cfg.toInsertValues(campaignId, prepared);
  const [inserted] = (await tx
    .insert(asTable(cfg.table))
    .values(id ? { ...values, id } : values)
    .returning()) as TTable['$inferSelect'][];
  if (!inserted) throw new HTTPException(500, { message: 'insert failed' });
  options.batch?.save(cfg.yamlKey, inserted as unknown as LibraryGraphEntry);
  return inserted;
}

interface LibraryWriteOptions {
  /** The caller has advanced the campaign revision and validates the finished library itself. */
  readonly batch?: LibraryBatch;
}

export type LibraryUpdateResult<Row> =
  | { readonly kind: 'updated'; readonly row: Row }
  | { readonly kind: 'not_found' }
  | { readonly kind: 'stale'; readonly current: Row };

/**
 * Apply a partial update to one library entry and refresh every owned
 * character snapshot linked to it. When its type, key or book changes, entries
 * that refer to it by those are saved with it. `baseRevision` (sync only) turns
 * a newer server row into a `stale` result instead of silently overwriting it.
 */
export async function updateLibraryEntry<TTable extends LibraryTable, TCreate, TUpdate, TOut>(
  tx: AuditTx,
  cfg: LibraryEntityConfig<TTable, TCreate, TUpdate, TOut, string>,
  campaignId: string,
  itemId: string,
  body: TUpdate,
  options: LibraryWriteOptions & { readonly baseRevision?: number | undefined } = {},
): Promise<LibraryUpdateResult<TTable['$inferSelect']>> {
  if (!options.batch) await advanceLibraryCampaignRevision(tx, campaignId);
  const [existing] = (await tx
    .select()
    .from(asTable(cfg.table))
    .where(and(eq(cfg.table.id, itemId), eq(cfg.table.campaignId, campaignId)))
    .for('update')) as TTable['$inferSelect'][];
  if (!existing) return { kind: 'not_found' };
  const currentRevision = Number((existing as { revision?: unknown }).revision);
  if (options.baseRevision !== undefined && currentRevision > options.baseRevision) {
    return { kind: 'stale', current: existing };
  }
  const priced = normalizePricingWrite(
    cfg.yamlKey,
    body as Record<string, unknown>,
    existing as Record<string, unknown>,
  ) as TUpdate;
  const prepared = cfg.prepareValues
    ? ((await cfg.prepareValues(tx, campaignId, priced, existing)) as TUpdate)
    : priced;
  const normalized = cfg.normalizePatch ? cfg.normalizePatch(prepared) : prepared;
  const followed = await validateLibraryPricingChange(
    tx,
    campaignId,
    cfg.yamlKey,
    normalized as Record<string, unknown>,
    existing as unknown as LibraryGraphEntry,
    options.batch,
  );
  const own = followed.find(({ entry }) => entry.id === existing.id);
  const updates = buildPatchSet(
    { ...(normalized as Record<string, unknown>), ...own?.changes },
    cfg.stringifyKeys ? { stringifyKeys: cfg.stringifyKeys } : undefined,
  );
  const [updated] = (await tx
    .update(asTable(cfg.table))
    .set(updates)
    .where(and(eq(cfg.table.id, itemId), eq(cfg.table.campaignId, campaignId)))
    .returning()) as TTable['$inferSelect'][];
  if (!updated) return { kind: 'not_found' };
  cfg.validateRow?.(updated);
  options.batch?.save(cfg.yamlKey, updated as unknown as LibraryGraphEntry);
  for (const { section, entry, changes } of followed) {
    if (entry === own?.entry) continue;
    const table = librarySectionConfig(section as LibrarySectionKey).table;
    const [saved] = (await tx
      .update(asTable(table))
      .set({ ...changes, updatedAt: new Date() })
      .where(and(eq(table.id, String(entry.id)), eq(table.campaignId, campaignId)))
      .returning()) as LibraryGraphEntry[];
    if (saved) options.batch?.save(section, saved);
  }
  await refreshOwnedLibraryMechanics(tx, cfg.pathSegment, campaignId, itemId);
  return { kind: 'updated', row: updated };
}

/** Delete one library entry, detaching owned character copies first. Returns false when absent. */
export async function deleteLibraryEntry<TTable extends LibraryTable, TCreate, TUpdate, TOut>(
  tx: AuditTx,
  cfg: LibraryEntityConfig<TTable, TCreate, TUpdate, TOut, string>,
  campaignId: string,
  itemId: string,
): Promise<boolean> {
  await advanceLibraryCampaignRevision(tx, campaignId);
  await validateLibraryDeletion(tx, campaignId, cfg.yamlKey, itemId);
  await refreshOwnedLibraryMechanics(tx, cfg.pathSegment, campaignId, itemId, true);
  const deleted = (await tx
    .delete(asTable(cfg.table))
    .where(and(eq(cfg.table.id, itemId), eq(cfg.table.campaignId, campaignId)))
    .returning({ id: cfg.table.id })) as { id: string }[];
  return deleted.length > 0;
}

export interface UpsertCounts {
  readonly created: number;
  readonly updated: number;
  readonly deleted: number;
}

/** Books have a separate UUID/alias lifecycle. The other sections all carry book references. */
export const LIBRARY_CONTENT_SECTIONS = LIBRARY_SECTIONS.filter((section) => section !== 'sources');

/** Books already have UUIDs; validate each translated section before writing it. */
export async function upsertLibraryContents(
  tx: AuditTx,
  campaignId: string,
  incoming: LibraryGraph,
  mode: 'merge' | 'replace',
  scopedIds: ReadonlySet<string> | undefined,
) {
  const counts = {} as Record<(typeof LIBRARY_CONTENT_SECTIONS)[number], UpsertCounts>;
  const inScope = scopedIds
    ? (row: LibraryTable['$inferSelect']) =>
        typeof row.sourceId === 'string' && scopedIds.has(row.sourceId)
    : undefined;
  for (const section of LIBRARY_CONTENT_SECTIONS) {
    const cfg = librarySectionConfig(section);
    // Preserve undefined for omitted/excluded sections; [] is a replace instruction.
    const entries = incoming[section]?.map((entry) => cfg.createSchema.parse(entry));
    counts[section] = await upsertByKey(tx, cfg, campaignId, entries, mode, inScope);
  }
  return counts;
}

/**
 * Load-existing / key-by-natural-key / update-or-insert / prune-on-replace
 * for one library section of a YAML import.
 *
 * An omitted optional YAML section leaves the existing rows untouched, even
 * in replace mode; an explicit `[]` prunes the section in replace mode.
 */
async function upsertByKey<TTable extends LibraryTable, TCreate, TUpdate, TOut>(
  tx: AuditTx,
  cfg: LibraryEntityConfig<TTable, TCreate, TUpdate, TOut>,
  campaignId: string,
  incoming: readonly TCreate[] | undefined,
  mode: 'merge' | 'replace',
  replaceScope?: (row: TTable['$inferSelect']) => boolean,
): Promise<UpsertCounts> {
  if (incoming === undefined) return { created: 0, updated: 0, deleted: 0 };
  let created = 0;
  let updated = 0;
  let deleted = 0;

  const existing = await selectExisting(tx, cfg, campaignId);
  const existingByKey = new Map(
    existing.map((row) => [cfg.keyOf(row as { name: string; kind?: string }), row]),
  );
  const incomingKeys = new Set<string>();

  for (const imported of incoming) {
    const matched = existingByKey.get(cfg.keyOf(imported as { name: string; kind?: string }));
    // A legacy YAML file has no restriction flag. Preserve a GM's local
    // restriction when it updates an existing definition.
    const entry = (
      (imported as { restricted?: boolean }).restricted === undefined &&
      (matched as { restricted?: boolean } | undefined)?.restricted
        ? { ...imported, restricted: true }
        : imported
    ) as TCreate;
    cfg.validateCreate?.(entry);
    const key = cfg.keyOf(entry as { name: string; kind?: string });
    incomingKeys.add(key);
    const existingRow = existingByKey.get(key);
    const prepared = cfg.prepareValues
      ? ((await cfg.prepareValues(tx, campaignId, entry, existingRow)) as TCreate)
      : entry;
    if (existingRow) {
      await tx
        .update(asTable(cfg.table))
        // Natural keys match case-insensitively, but the incoming spelling is
        // the canonical display spelling. Preserve the row id and live links
        // while allowing "broadsword" -> "Broadsword" for every kind.
        .set({
          ...cfg.toUpdateValues(prepared),
          name: (entry as { name: string }).name,
          updatedAt: new Date(),
        })
        .where(eq(cfg.table.id, existingRow.id));
      await refreshOwnedLibraryMechanics(tx, cfg.pathSegment, campaignId, String(existingRow.id));
      updated++;
    } else {
      await tx.insert(asTable(cfg.table)).values(cfg.toInsertValues(campaignId, prepared));
      created++;
    }
  }

  if (mode === 'replace') {
    for (const row of existing) {
      if (
        (!replaceScope || replaceScope(row)) &&
        !incomingKeys.has(cfg.keyOf(row as { name: string; kind?: string }))
      ) {
        await refreshOwnedLibraryMechanics(tx, cfg.pathSegment, campaignId, String(row.id), true);
        await tx.delete(asTable(cfg.table)).where(eq(cfg.table.id, row.id));
        deleted++;
      }
    }
  }

  return { created, updated, deleted };
}
