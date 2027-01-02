import { z } from 'zod';
import type { LibrarySectionKey } from './campaignLibrary.ts';
import { isoTimestamp, revision, uuid } from './common.ts';

/**
 * One spelling for each library category across the cursor, outbox, editor
 * and links. Keep protocol order here; YAML has its own source-first order.
 */
export const LIBRARY_CLASS_BY_SECTION = {
  traits: 'campaign_library_trait',
  skills: 'campaign_library_skill',
  spells: 'campaign_library_spell',
  items: 'campaign_library_item',
  languages: 'campaign_library_language',
  techniques: 'campaign_library_technique',
  styles: 'campaign_library_style',
  enchantments: 'campaign_library_enchantment',
  activeEffects: 'campaign_library_active_effect',
  races: 'campaign_library_race',
  maneuvers: 'campaign_library_maneuver',
  buildTemplates: 'campaign_library_build_template',
  sources: 'campaign_library_source',
  modifiers: 'campaign_library_modifier',
} as const satisfies Record<LibrarySectionKey, `campaign_library_${string}`>;

export type LibraryEntityClass = (typeof LIBRARY_CLASS_BY_SECTION)[LibrarySectionKey];
export const LIBRARY_ENTITY_CLASSES: readonly LibraryEntityClass[] =
  Object.values(LIBRARY_CLASS_BY_SECTION);

export const LIBRARY_SECTION_BY_CLASS = Object.fromEntries(
  Object.entries(LIBRARY_CLASS_BY_SECTION).map(([section, name]) => [name, section]),
) as Readonly<Record<LibraryEntityClass, LibrarySectionKey>>;

export function isLibraryEntityClass(value: string | undefined): value is LibraryEntityClass {
  return value !== undefined && Object.hasOwn(LIBRARY_SECTION_BY_CLASS, value);
}

const CHARACTER_ROWS = [
  'character',
  'character_trait',
  'character_skill',
  'character_spell',
  'character_language',
  'character_technique',
  'character_inventory',
  'character_combat',
  'character_loadout',
] as const;

/** The client captures field baselines for exactly the classes the server validates by field. */
export const FIELD_PATCH_CLASSES = [...CHARACTER_ROWS, 'campaign', 'campaign_shared_item'] as const;
export type FieldPatchClass = (typeof FIELD_PATCH_CLASSES)[number];

/** Closed wire vocabulary, including reserved classes without a dispatcher. */
export const entityClass = z.enum([
  ...CHARACTER_ROWS,
  'character_build_application', // Create-only command, not a row.
  'campaign',
  'campaign_membership',
  ...LIBRARY_ENTITY_CLASSES, // Whole-entry patches parented by campaign (S13).
  'campaign_shared_item',
  'adventure_log',
]);
export type EntityClass = z.infer<typeof entityClass>;

export const operationCommand = z.enum(['create', 'patch', 'delete']);
export type OperationCommand = z.infer<typeof operationCommand>;

/** Status the server returns for each queued operation. */
export const operationStatus = z.enum([
  'applied',
  'rejected',
  'conflict',
  'unauthorized',
  'suspended',
  'stale_base',
  'transient',
]);
export type OperationStatus = z.infer<typeof operationStatus>;

export const operationEnvelope = z.object({
  clientOpId: uuid,
  entityClass,
  entityId: uuid,
  command: operationCommand,
  fieldPath: z.string().max(160).optional(),
  // Deletes carry no value; Zod 4 requires a present key unless it is optional.
  attemptedValue: z.unknown().optional(),
  prevValue: z.unknown().optional(),
  baseRevision: revision.optional(),
  /**
   * Parent character id for child entity classes
   * (`character_trait`, `character_skill`, `character_inventory`,
   * `character_combat`).  The dispatcher's `requireParentId` reads
   * this first; legacy creates that put `characterId` inside
   * `attemptedValue` still work as a fallback.  Including it as a
   * top-level field on the envelope keeps `attemptedValue` /
   * `prevValue` as the raw field values for per-field patches, so
   * orchestrator rollback (which writes `prevValue` back into the
   * Dexie row) doesn't accidentally store a wrapped `{ characterId,
   * value }` object as the field.
   */
  parentId: uuid.optional(),
  /** Validation schema version the client used.  Bumped on breaking changes. */
  validationVersion: z.number().int().nonnegative().default(1),
  /**
   * Client-generated id grouping mutations from one user gesture (e.g. a
   * multi-item inventory move or "revert all temps").  The server threads
   * this through to app.batch_id so all history rows from one gesture share
   * a batch_id and the UI can fold them into one expandable entry.  Omit
   * for singleton edits.
   */
  batchId: uuid.optional(),
  createdAt: isoTimestamp,
});

export const operationOutcome = z.object({
  clientOpId: uuid,
  status: operationStatus,
  /** When applied/conflict, the server's new revision for the entity. */
  newRevision: revision.optional(),
  /** Human-readable reason for non-applied statuses. */
  reason: z.string().optional(),
  maneuverFailure: z.enum(['definition_unavailable', 'intent_scope_mismatch']).optional(),
  /** Authorized current data on conflicts, definition refusals, or dependency acknowledgements. */
  latestEntity: z.unknown().optional(),
});

export const syncCursorRequest = z.object({
  cursors: z.array(
    z.object({
      entityClass,
      sinceRevision: revision,
    }),
  ),
  /**
   * Per-class cap on rows returned in this response.  Server clamps to
   * its own internal max (default 500).  Clients keep calling with the
   * advanced cursor until `hasMore[class]` is false for every class.
   */
  pageSize: z.number().int().min(1).max(1000).optional(),
});

export const syncCursorChange = z.object({
  entityClass,
  entityId: uuid,
  command: operationCommand,
  revision,
  data: z.unknown().optional(),
  deletedAt: isoTimestamp.optional(),
  /** A formerly visible entry is now restricted, not deleted. */
  redacted: z.literal(true).optional(),
});

export const syncCursorResponse = z.object({
  changes: z.array(syncCursorChange),
  /** entityClass → has-more flag.  When true, call again with the new cursor. */
  hasMore: z.partialRecord(entityClass, z.boolean()),
  /** entityClass → highest revision returned in this batch.  Use as the next cursor. */
  nextCursor: z.partialRecord(entityClass, revision),
  /**
   * Authoritative "what can this viewer see right now" sets, included on
   * every response so the client can prune local rows that fell out of
   * access (removed from a campaign, campaign deleted, character moved
   * out of a shared campaign).  Tombstones don't reach ex-members —
   * they're scoped to campaigns the viewer *currently* belongs to — so
   * this is the only signal that tells the client "stop keeping this
   * around."  Optional so old clients/servers on either side of a
   * deploy still interoperate: an absent field means "don't prune."
   */
  accessible: z
    .object({
      characterIds: z.array(uuid),
      campaignIds: z.array(uuid),
    })
    .optional(),
});

/** /api/v1/sync/operations request: a batch of envelopes (max 50). */
export const syncOperationsRequest = z.object({
  operations: z.array(operationEnvelope).min(1).max(50),
});

/** /api/v1/sync/operations response: per-op outcomes in the same order. */
export const syncOperationsResponse = z.object({
  outcomes: z.array(operationOutcome),
});

export type OperationEnvelope = z.infer<typeof operationEnvelope>;
export type OperationOutcome = z.infer<typeof operationOutcome>;
export type SyncCursorRequest = z.infer<typeof syncCursorRequest>;
export type SyncCursorResponse = z.infer<typeof syncCursorResponse>;
export type SyncCursorChange = z.infer<typeof syncCursorChange>;
export type SyncOperationsRequest = z.infer<typeof syncOperationsRequest>;
export type SyncOperationsResponse = z.infer<typeof syncOperationsResponse>;
