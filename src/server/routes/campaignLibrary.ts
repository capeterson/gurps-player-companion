/**
 * Campaign library reads, per-section CRUD and audited YAML transfers.
 * Sourcebooks are visible to every member and have their own import lifecycle.
 */

import { createRoute, z } from '@hono/zod-openapi';
import { and, eq } from 'drizzle-orm';
import { HTTPException } from 'hono/http-exception';
import { normalizeHouseRuleSettings } from '../../shared/domain/campaignRules.ts';
import {
  type LibraryGraph,
  libraryEditionDecisions,
  mergeLibraryGraph,
  validateLibraryGraph,
} from '../../shared/domain/libraryGraph.ts';
import { canAdoptLibraryEntry, canonicalLibraryKey } from '../../shared/domain/libraryIdentity.ts';
import {
  describeLibraryImportConflicts,
  libraryImportConflicts,
} from '../../shared/domain/libraryImportConflicts.ts';
import { campaignUpdate } from '../../shared/schemas/campaign.ts';
import {
  LIBRARY_SCHEMAS,
  LIBRARY_SECTIONS,
  type LibraryImportConflict,
  type LibrarySectionKey,
  type LibraryYamlDoc,
  importResult,
  libraryImportConflictBody,
  libraryImportRequest,
  librarySectionKey,
} from '../../shared/schemas/campaignLibrary.ts';
import { uuid } from '../../shared/schemas/common.ts';
import { librarySkillDetail } from '../../shared/schemas/details.ts';
import {
  LibraryYamlError,
  emitLibraryYaml,
  parseLibraryYaml,
  sourceScopedLibrary,
} from '../../shared/yaml/library.ts';
import {
  exportSourceReferences,
  importSourceReferences,
  sourceExportKeys,
} from '../../shared/yaml/sourceReferences.ts';
import { requireActiveUser } from '../auth/middleware.ts';
import {
  lockCampaignOwner,
  requireCampaignMember,
  requireCampaignOwner,
} from '../auth/permissions.ts';
import { type AuditTx, withAudit } from '../db/auditContext.ts';
import { getDb } from '../db/client.ts';
import { campaignLibrarySources, campaigns } from '../db/schema.ts';
import { createOpenApiApp, errorResponse } from '../openapi/app.ts';
import {
  advanceLibraryCampaignRevision,
  publishLibraryInvalidation,
} from '../services/libraryInvalidation.ts';
import { loadLibraryGraph } from '../services/libraryPricing.ts';
import { importSourcebooks } from '../services/librarySourceImport.ts';
import { buildPatchSet } from '../services/patchSet.ts';
import {
  LIBRARY_CONTENT_SECTIONS,
  registerLibraryCrud,
  selectLibrarySection,
  selectVisibleLibrarySection,
  upsertLibraryContents,
} from './campaignLibraryCrud.ts';
import {
  LIBRARY_EXPORT_DESCRIPTION,
  LIBRARY_IMPORT_DESCRIPTION,
  LIBRARY_READ_DESCRIPTION,
  LIBRARY_SKILL_DESCRIPTION,
} from './campaignLibraryDescriptions.ts';
import { librarySectionConfig, skillEntity, sourceEntity } from './campaignLibraryEntities.ts';
import { campaignLibraryTextRouter } from './campaignLibraryText.ts';

const router = createOpenApiApp();
router.use('/campaigns/*', requireActiveUser);

const libraryReadQuery = z.object({
  section: librarySectionKey
    .optional()
    .describe('Return only this library section; every other section is an empty array.'),
  search: z.string().trim().min(1).max(120).optional().describe('Name substring filter.'),
  limit: z.coerce.number().int().min(1).max(500).optional().describe('Maximum rows per section.'),
  offset: z.coerce.number().int().min(0).max(100_000).optional().describe('Rows to skip.'),
});

// ===================== LIST =====================

const libraryList = z.object(
  Object.fromEntries(
    LIBRARY_SECTIONS.map((key) => [key, z.array(LIBRARY_SCHEMAS[key].outSchema)]),
  ) as { [K in LibrarySectionKey]: z.ZodArray<(typeof LIBRARY_SCHEMAS)[K]['outSchema']> },
);

// The JSON response historically puts active effects last, unlike the OpenAPI schema.
const listOrder = [
  ...LIBRARY_SECTIONS.filter((section) => section !== 'activeEffects'),
  'activeEffects',
] as const;

async function listLibrary(
  campaignId: string,
  owner: boolean,
  { section, search, limit, offset = 0 }: z.infer<typeof libraryReadQuery>,
) {
  const db = getDb();
  const needle = search?.toLowerCase();
  const result = {} as z.infer<typeof libraryList>;
  // One request should not occupy the whole database pool.
  for (const key of listOrder) {
    if (section && section !== key) {
      result[key] = [];
      continue;
    }
    const cfg = librarySectionConfig(key);
    const rows = await selectVisibleLibrarySection(db, cfg, campaignId, owner);
    const output = rows.map(cfg.toOut);
    const matched = needle
      ? output.filter((entry) => entry.name.toLowerCase().includes(needle))
      : output;
    result[key] =
      limit === undefined && offset === 0
        ? matched
        : matched.slice(offset, limit === undefined ? undefined : offset + limit);
  }
  return result;
}

router.openapi(
  createRoute({
    method: 'get',
    path: '/campaigns/{id}/library',
    tags: ['campaigns'],
    security: [{ bearerAuth: [] }],
    summary: 'Get/filter the campaign library (member or owner)',
    description: LIBRARY_READ_DESCRIPTION,
    request: { params: z.object({ id: uuid }), query: libraryReadQuery },
    responses: {
      200: {
        description: 'Library payload',
        content: { 'application/json': { schema: libraryList } },
      },
      403: errorResponse('Forbidden'),
      404: errorResponse('Not found'),
    },
  }),
  async (c) => {
    const user = c.get('user');
    const { id } = c.req.valid('param');
    const { campaign } = await requireCampaignMember(id, user.id);
    return c.json(await listLibrary(id, campaign.ownerId === user.id, c.req.valid('query')), 200);
  },
);

// ===================== PER-ENTITY CRUD =====================

router.openapi(
  createRoute({
    method: 'get',
    path: '/campaigns/{id}/library/skills/{skillId}',
    tags: ['campaigns'],
    security: [{ bearerAuth: [] }],
    summary: 'Get one campaign-library skill definition, without the rest of the library',
    description: LIBRARY_SKILL_DESCRIPTION,
    request: { params: z.object({ id: uuid, skillId: uuid }) },
    responses: {
      200: {
        description: 'Skill definition',
        content: { 'application/json': { schema: librarySkillDetail } },
      },
      403: errorResponse('Forbidden'),
      404: errorResponse('Not found or restricted'),
    },
  }),
  async (c) => {
    const { id, skillId } = c.req.valid('param');
    const user = c.get('user');
    const { campaign } = await requireCampaignMember(id, user.id);
    const [row] = await getDb()
      .select()
      .from(skillEntity.table)
      .where(and(eq(skillEntity.table.campaignId, id), eq(skillEntity.table.id, skillId)));
    if (!row || (row.restricted && campaign.ownerId !== user.id))
      throw new HTTPException(404, { message: 'library skill not found' });
    return c.json(
      {
        kind: 'library_skill' as const,
        skill: skillEntity.toOut(row),
        experimentalActiveEffects: campaign.experimentalActiveEffects,
      },
      200,
    );
  },
);

for (const section of LIBRARY_SECTIONS) registerLibraryCrud(router, librarySectionConfig(section));

// ===================== YAML EXPORT =====================

async function exportContents(tx: AuditTx, campaignId: string, owner: boolean) {
  // Preserve the concrete create shapes through the portable source-key translation.
  const contents = {} as {
    [K in (typeof LIBRARY_CONTENT_SECTIONS)[number]]: z.output<
      (typeof LIBRARY_SCHEMAS)[K]['createSchema']
    >[];
  };
  // One transaction uses one connection; read each section in turn.
  for (const section of LIBRARY_CONTENT_SECTIONS) {
    const cfg = librarySectionConfig(section);
    const rows = await selectVisibleLibrarySection(tx, cfg, campaignId, owner);
    contents[section] = rows.map(cfg.rowToCreate);
  }
  return contents;
}

function slugify(name: string): string {
  return (
    name
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 60) || 'library'
  );
}

router.openapi(
  createRoute({
    method: 'get',
    path: '/campaigns/{id}/library/export',
    tags: ['campaigns'],
    security: [{ bearerAuth: [] }],
    summary: 'Export the library as YAML (member or owner)',
    description: LIBRARY_EXPORT_DESCRIPTION,
    request: {
      params: z.object({ id: uuid }),
      query: z.object({
        sourceIds: z
          .string()
          .max(5000)
          .optional()
          .describe('JSON array of sourcebook UUIDs, URL encoded in the query string'),
      }),
    },
    responses: {
      200: {
        description: 'YAML document',
        content: {
          'application/yaml': { schema: { type: 'string' } as never },
          'text/plain': { schema: { type: 'string' } as never },
        },
      },
      403: errorResponse('Forbidden'),
      404: errorResponse('Not found'),
    },
  }),
  async (c) => {
    const user = c.get('user');
    const { id } = c.req.valid('param');
    const rawRequested = c.req.valid('query').sourceIds;
    let requested: string[] | undefined;
    if (rawRequested !== undefined) {
      try {
        requested = z.array(uuid).min(1).max(30).parse(JSON.parse(rawRequested));
      } catch {
        throw new HTTPException(400, {
          message: 'sourceIds must be a JSON array of sourcebook UUIDs',
        });
      }
    }
    const db = getDb();
    const { campaign, sources, exportKeys, requestedKeys, contents } = await db.transaction(
      async (tx) => {
        const { campaign } = await requireCampaignMember(id, user.id, tx);
        const sources = await selectLibrarySection(tx, sourceEntity, id);
        const exportKeys = sourceExportKeys(sources);
        const requestedKeys = requested?.map((sourceId) => {
          const key = exportKeys.get(sourceId);
          if (!key)
            throw new HTTPException(400, {
              message: 'Selected sourcebook does not belong to this campaign',
            });
          return key;
        });
        const contents = await exportContents(tx, id, campaign.ownerId === user.id);
        return { campaign, sources, exportKeys, requestedKeys, contents };
      },
      { isolationLevel: 'repeatable read', accessMode: 'read only' },
    );
    const allLibrary = {
      ...exportSourceReferences(contents, sources),
      sources: sources.map((row) => ({
        ...sourceEntity.rowToCreate(row),
        key: exportKeys.get(row.id) as string,
      })),
    };
    let exported: Parameters<typeof emitLibraryYaml>[0] = allLibrary;
    if (requestedKeys) {
      try {
        const scoped = sourceScopedLibrary(allLibrary, requestedKeys);
        exported = {
          ...scoped,
          sources: scoped.sources ?? [],
          modifiers: scoped.modifiers ?? [],
          spells: scoped.spells ?? [],
          languages: scoped.languages ?? [],
          techniques: scoped.techniques ?? [],
          styles: scoped.styles ?? [],
          enchantments: scoped.enchantments ?? [],
          activeEffects: scoped.activeEffects ?? [],
          races: scoped.races ?? [],
          maneuvers: scoped.maneuvers ?? [],
          buildTemplates: scoped.buildTemplates ?? [],
        };
      } catch (error) {
        throw new HTTPException(400, { message: (error as Error).message });
      }
    }
    const yamlText = emitLibraryYaml({
      ...(requestedKeys ? { scope: { kind: 'sources' as const, sourceKeys: requestedKeys } } : {}),
      ...(!requested
        ? {
            campaign: {
              name: campaign.name,
              description: campaign.description,
              pointTarget: campaign.pointTarget,
              disadvantageCap: campaign.disadvantageCap,
              quirkCap: campaign.quirkCap,
              manaLevel: campaign.manaLevel,
              houseRules: campaign.houseRules,
              techLevel: campaign.techLevel,
              skillPrerequisitePolicy: campaign.skillPrerequisitePolicy,
              enforceAttributeCaps: campaign.enforceAttributeCaps,
              enforceLegalityClass: campaign.enforceLegalityClass,
            },
          }
        : {}),
      ...exported,
    });
    return c.body(yamlText, 200, {
      'content-type': 'application/yaml; charset=utf-8',
      'content-disposition': `attachment; filename="${slugify(campaign.name)}-${requested ? 'sourcebooks' : 'library'}.yaml"`,
    });
  },
);

// ===================== YAML IMPORT =====================

/** Raised inside the import transaction so every write rolls back before the 409. */
class LibraryImportConflictError extends Error {
  constructor(readonly conflicts: LibraryImportConflict[]) {
    super(describeLibraryImportConflicts(conflicts));
  }
}

router.openapi(
  createRoute({
    method: 'post',
    path: '/campaigns/{id}/library/import',
    tags: ['campaigns'],
    security: [{ bearerAuth: [] }],
    summary: 'Import a library YAML document (owner only)',
    description: LIBRARY_IMPORT_DESCRIPTION,
    request: {
      params: z.object({ id: uuid }),
      body: { required: true, content: { 'application/json': { schema: libraryImportRequest } } },
    },
    responses: {
      200: {
        description: 'Per-section counts of created / updated / deleted rows',
        content: { 'application/json': { schema: importResult } },
      },
      400: errorResponse('Invalid YAML'),
      403: errorResponse('Forbidden'),
      409: {
        description: 'The library changed in the import scope after the import was reviewed',
        content: { 'application/json': { schema: libraryImportConflictBody } },
      },
    },
  }),
  async (c) => {
    const user = c.get('user');
    const { id } = c.req.valid('param');
    const { yaml, mode, applyCampaignSettings, sourceKeys, excludeSections, expected } =
      c.req.valid('json');
    await requireCampaignOwner(id, user.id);

    let doc: ReturnType<typeof parseLibraryYaml>;
    try {
      doc = parseLibraryYaml(yaml);
    } catch (err) {
      if (err instanceof LibraryYamlError) {
        throw new HTTPException(400, { message: err.message });
      }
      throw err;
    }
    const scopedKeys = doc.scope?.sourceKeys ?? sourceKeys;
    if (
      doc.scope &&
      sourceKeys &&
      (sourceKeys.length !== doc.scope.sourceKeys.length ||
        sourceKeys.some(
          (key) =>
            !doc.scope?.sourceKeys.some(
              (candidate) => canonicalLibraryKey(candidate) === canonicalLibraryKey(key),
            ),
        ))
    )
      throw new HTTPException(400, { message: 'Selected sourcebooks do not match the file scope' });
    if (scopedKeys && applyCampaignSettings)
      throw new HTTPException(400, {
        message: 'Sourcebook imports cannot apply campaign settings',
      });
    let incoming: Partial<LibraryYamlDoc['library']> = doc.library;
    if (scopedKeys) {
      try {
        incoming = sourceScopedLibrary(doc.library, scopedKeys);
      } catch (error) {
        throw new HTTPException(400, { message: (error as Error).message });
      }
    }
    // An excluded category is absent from this import, whatever the document
    // carries (including YAML's default empty traits/skills/items): neither
    // upserted nor pruned, so apply-time entries stay authoritative.
    if (excludeSections?.length) {
      const excluded = new Set<string>(excludeSections);
      incoming = Object.fromEntries(
        Object.entries(incoming).filter(([section]) => !excluded.has(section)),
      );
    }
    if (expected && excludeSections?.some((section) => expected.entries[section] !== undefined))
      throw new HTTPException(400, { message: 'An excluded category cannot carry expectations' });
    if (expected?.campaign && !applyCampaignSettings)
      throw new HTTPException(400, {
        message: 'Campaign setting expectations require applyCampaignSettings',
      });

    // Re-validate the campaign block against the campaign settings
    // schema before touching anything: the YAML doc schema only checks
    // types (any int), while `campaignUpdate` carries the real bounds
    // (pointTarget/disadvantageCap 0..10000, quirkCap 0..50) that the
    // campaign PATCH route enforces -- an import must not be a side
    // door around them.  Failing here (before the transaction) rejects
    // the whole import, matching the "invalid document" contract.
    let campaignSettings: Record<string, unknown> | null = null;
    if (applyCampaignSettings && doc.campaign) {
      const {
        description,
        pointTarget,
        disadvantageCap,
        quirkCap,
        manaLevel,
        techLevel,
        skillPrerequisitePolicy,
        houseRules,
        enforceAttributeCaps,
        enforceLegalityClass,
      } = doc.campaign;
      const checked = campaignUpdate.safeParse({
        description,
        pointTarget,
        disadvantageCap,
        quirkCap,
        manaLevel,
        techLevel,
        skillPrerequisitePolicy,
        houseRules,
        enforceAttributeCaps,
        enforceLegalityClass,
      });
      if (!checked.success) {
        throw new HTTPException(400, {
          message: `campaign settings failed validation: ${checked.error.issues
            .slice(0, 5)
            .map((i) => `${i.path.join('.') || '<root>'}: ${i.message}`)
            .join('; ')}`,
        });
      }
      campaignSettings = {
        ...checked.data,
        ...(checked.data.houseRules === undefined
          ? {}
          : {
              houseRules: normalizeHouseRuleSettings(checked.data.houseRules),
            }),
      };
    }

    const outcome = await withAudit(user.id, undefined, async (tx) => {
      const lockedCampaign = await lockCampaignOwner(tx, id, user.id);
      const currentGraph = await loadLibraryGraph(tx, id);
      await advanceLibraryCampaignRevision(tx, id);
      // Books receive database UUIDs first. Any later translation/graph failure
      // rolls these writes back together with the entire audited import.
      let bookImport: Awaited<ReturnType<typeof importSourcebooks>>;
      try {
        bookImport = await importSourcebooks(tx, id, incoming.sources);
      } catch (error) {
        throw new HTTPException(400, { message: (error as Error).message });
      }
      const sources = bookImport.counts;
      const books = await selectLibrarySection(tx, sourceEntity, id);
      let liveIncoming: LibraryGraph;
      try {
        liveIncoming = importSourceReferences(incoming, books, bookImport.aliases) as LibraryGraph;
      } catch (error) {
        throw new HTTPException(400, { message: (error as Error).message });
      }
      const scopedIds = scopedKeys
        ? (liveIncoming.sources ?? []).map((book) => book.id as string)
        : undefined;
      const scopedSet = scopedIds && new Set(scopedIds);
      // Compare with the pre-import snapshot: the reviewed rows must still be
      // exactly the rows in scope, or this import would overwrite newer work.
      if (expected) {
        const conflicts = libraryImportConflicts(currentGraph, expected, {
          scopeSourceIds: scopedSet,
          campaign: lockedCampaign,
        });
        if (conflicts.length) throw new LibraryImportConflictError(conflicts);
      }
      try {
        validateLibraryGraph(mergeLibraryGraph(currentGraph, liveIncoming, mode, scopedIds));
      } catch (error) {
        throw new HTTPException(400, { message: (error as Error).message });
      }
      const { modifiers, ...counts } = await upsertLibraryContents(
        tx,
        id,
        liveIncoming,
        mode,
        scopedSet,
      );

      // Prune books only after their old contents have been pruned. The FK
      // must never force deletion of surviving links in a replace import.
      if (mode === 'replace' && !scopedKeys && incoming.sources !== undefined) {
        for (const book of books) {
          if (!bookImport.assigned.has(book.id)) {
            await tx.delete(campaignLibrarySources).where(eq(campaignLibrarySources.id, book.id));
            sources.deleted++;
          }
        }
      }

      // Opt-in campaign-settings apply (validated above): only fields
      // actually present in the doc get copied (undefined = leave
      // alone); `name` is never touched.  `campaignSettingsApplied`
      // reports whether anything actually changed (flag on, `campaign`
      // block present, and at least one recognized field in it).
      let campaignSettingsApplied = false;
      if (campaignSettings) {
        const patch = buildPatchSet(campaignSettings);
        if (Object.keys(patch).length > 1) {
          // more than just the always-present `updatedAt`
          await tx.update(campaigns).set(patch).where(eq(campaigns.id, id));
          campaignSettingsApplied = true;
        }
      }

      return {
        mode,
        sources,
        modifiers,
        editionDecisions: libraryEditionDecisions(currentGraph, liveIncoming),
        incomplete: Object.values(incoming)
          .flat()
          .filter((entry) => entry != null && !canAdoptLibraryEntry(entry)).length,
        ...counts,
        campaignSettingsApplied,
      };
    }).catch((error: unknown) => {
      if (error instanceof LibraryImportConflictError) return error;
      throw error;
    });
    if (outcome instanceof LibraryImportConflictError)
      return c.json({ error: outcome.message, conflicts: outcome.conflicts }, 409);
    await publishLibraryInvalidation(id, outcome.maneuvers.updated + outcome.maneuvers.deleted > 0);
    return c.json(outcome, 200);
  },
);

router.route('/', campaignLibraryTextRouter);

export const campaignLibraryRouter = router;
