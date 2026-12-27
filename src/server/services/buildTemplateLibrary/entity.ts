import { asc } from 'drizzle-orm';
import { libraryEntryKey, libraryMetadataValues } from '../../../shared/domain/libraryIdentity.ts';
import {
  type LibraryBuildTemplateCreate,
  type LibraryBuildTemplateOut,
  type LibraryBuildTemplateUpdate,
  libraryBuildTemplateCreate,
  libraryBuildTemplateOut,
  libraryBuildTemplateUpdate,
} from '../../../shared/schemas/buildTemplate.ts';
import { campaignLibraryBuildTemplates } from '../../db/schema.ts';
import type { LibraryEntityConfig } from '../../routes/campaignLibraryEntities.ts';

type Row = typeof campaignLibraryBuildTemplates.$inferSelect;

function editableFields(body: LibraryBuildTemplateCreate) {
  return {
    ...libraryMetadataValues(body),
    plan: body.plan,
    printedPoints: body.printedPoints ?? null,
    description: body.description ?? null,
    source: body.source ?? null,
    tags: body.tags ?? [],
  } satisfies Record<Exclude<keyof LibraryBuildTemplateCreate, 'name'>, unknown>;
}

/** The schema is strict, so only its own fields are read off the row. */
function fields(row: Row) {
  return Object.fromEntries(
    Object.keys(libraryBuildTemplateCreate.shape).map((key) => [key, row[key as keyof Row]]),
  );
}

export function buildTemplateOut(row: Row): LibraryBuildTemplateOut {
  return libraryBuildTemplateOut.parse({
    ...fields(row),
    id: row.id,
    campaignId: row.campaignId,
    revision: Number(row.revision),
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  });
}

/** Library section config: REST CRUD, sync, cursor and YAML all go through this. */
export const buildTemplateEntity: LibraryEntityConfig<
  typeof campaignLibraryBuildTemplates,
  LibraryBuildTemplateCreate,
  LibraryBuildTemplateUpdate,
  LibraryBuildTemplateOut,
  'buildTemplateId'
> = {
  pathSegment: 'build-templates',
  paramName: 'buildTemplateId',
  entityLabel: 'build template',
  yamlKey: 'buildTemplates',
  table: campaignLibraryBuildTemplates,
  orderBy: [asc(campaignLibraryBuildTemplates.name)],
  createSchema: libraryBuildTemplateCreate,
  updateSchema: libraryBuildTemplateUpdate,
  outSchema: libraryBuildTemplateOut,
  summaries: {
    post: 'Add a library build template (owner only)',
    patch: 'Update a library build template (owner only)',
    delete: 'Delete a library build template (owner only)',
  },
  toOut: buildTemplateOut,
  keyOf: libraryEntryKey,
  toInsertValues: (campaignId, body) => ({ campaignId, name: body.name, ...editableFields(body) }),
  toUpdateValues: editableFields,
  rowToCreate: (row) => libraryBuildTemplateCreate.parse(fields(row)),
};
