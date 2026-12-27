import type {
  ActiveEffectDefinitionOut,
  ActiveEffectInstance,
} from '../../shared/schemas/activeEffects.ts';
import type {
  BuildReceiptV1,
  LibraryBuildTemplateOut,
} from '../../shared/schemas/buildTemplate.ts';
import type { PricingResolution } from '../../shared/schemas/calculation.ts';
import type { ItemTechLevel } from '../../shared/schemas/equipmentRatings.ts';
import type { LocalInventoryPromotionUndo } from '../../shared/schemas/inventory.ts';
import type { LibraryModifierOut, LibrarySourceOut } from '../../shared/schemas/libraryMetadata.ts';
import type { EquipmentSwitch, LoadoutEntry, LoadoutMode } from '../../shared/schemas/loadout.ts';
import type { MediaManifest, MediaTarget } from '../../shared/schemas/media.ts';
import type { CharacterRace, LibraryRaceOut } from '../../shared/schemas/race.ts';
import type {
  LocalGroupGearUndo,
  SharedGearOut,
  SharedGearTake,
} from '../../shared/schemas/sharedGear.ts';
import type { SpellOut } from '../../shared/schemas/spell.ts';
import type { SyncLogPayloadMetadata } from '../../shared/schemas/syncLog.ts';
import { migrateSourcebookReferences } from './migrateSourcebookReferences.ts';
import { normalizeLegacyLoadouts } from './normalizeLegacyLoadouts.ts';
/**
 * Local Dexie database — the source of truth for the UI.
 *
 * Per AGENTS.md: every UI mutation writes here first and appends an
 * outbox row; reads use `useLiveQuery`/`liveQuery` against these
 * stores; the sync orchestrator drains the outbox to the server and
 * pulls cursor changes back into the same stores.
 *
 * Stores at version 1:
 *
 *   characters         pk=id
 *   characterTraits    pk=id
 *   characterSkills    pk=id
 *   characterLanguages pk=id
 *   characterTechniques pk=id
 *   characterInventory pk=id
 *   characterCombat    pk=characterId  (1:1 with characters)
 *   characterLoadouts  pk=id  (v18)
 *   campaigns          pk=id
 *   campaignLibrary*   pk=id, index campaignId  (v11, one per library class)
 *   campaignSharedItems pk=id, index campaignId  (v20, group gear)
 *   campaignLibraryManeuvers  (v22)
 *   campaignLibraryBuildTemplates / characterBuildReceipts  (v23)
 *   outbox             pk=clientOpId
 *   syncCursors        pk=entityClass
 *   syncMeta           pk=key
 *   tombstones         pk=[entityClass+entityId]
 *   rejectionToasts    pk=id
 *
 * The `[entityId+fieldPath]` compound index on `outbox` is what
 * the coalescing path uses to find a pending op for the same field
 * and replace it (latest-wins) per AGENTS.md rule 1.
 */

import Dexie, { type Table } from 'dexie';
import { upgradeLegacyWeaponRanges } from '../../shared/domain/rangedRange.ts';
import type {
  LibraryEnchantmentOut,
  LibraryItemOut,
  LibraryLanguageOut,
  LibrarySkillOut,
  LibrarySpellOut,
  LibraryStyleOut,
  LibraryTechniqueOut,
  LibraryTraitOut,
} from '../../shared/schemas/campaignLibrary.ts';
import {
  MANUAL_TEMP_EFFECT_ID,
  type TempEffect,
  type TempStatAxis,
} from '../../shared/schemas/character.ts';
import type { TraitEffect } from '../../shared/schemas/effects.ts';
import type { LibraryMechanics } from '../../shared/schemas/libraryMechanics.ts';
import type { LibraryManeuverOut, ManeuverSelection } from '../../shared/schemas/maneuver.ts';
import {
  type EntityClass,
  type OperationCommand,
  entityClass as entityClassSchema,
} from '../../shared/schemas/sync.ts';
import type { LocalManeuverOperation } from '../sync/localManeuvers.ts';
import { inferLegacyCampaignOrder, legacyReferenceFields } from './legacyCampaignDependencies.ts';

/**
 * Local mirror of the server's character row.  Fields match the
 * server's Drizzle row shape so /sync/cursor responses can be written
 * verbatim.  Numbers are stored as numbers; ISO strings remain strings.
 */
export interface LocalCharacter {
  race?: CharacterRace | undefined;
  raceName?: string | undefined;
  portraitAssetId?: string | null | undefined;
  id: string;
  ownerId: string;
  campaignId: string | null;
  maneuverAssignment?: number;
  name: string;
  height: string | null;
  weight: string | null;
  age: number | null;
  birthdate: string | null;
  appearance: string | null;
  st: number;
  dx: number;
  iq: number;
  ht: number;
  earnedPoints?: number;
  hpMod: number;
  willMod: number;
  perMod: number;
  fpMod: number;
  speedQuarterMod: number;
  moveMod: number;
  /** Optional: rows written before migration 0017 (or not yet synced
   * since) may lack this column; readers default missing values to
   * `[]`. Not indexed -- no store version bump needed. */
  tempEffects?: TempEffect[];
  activeEffects?: ActiveEffectInstance[];
  dismissedWarnings: string[];
  /** Trait/skill effect condition groups currently toggled ON. */
  activeConditionGroups: string[];
  /** Latest loadout switch (Last Equipped); absent on rows synced before v18. */
  lastEquipmentSwitch?: EquipmentSwitch | null;
  createdAt: string;
  updatedAt: string;
  revision: number;
  /** Local-only marker used to rehydrate a row when minimal access returns to full. */
  minimalViewMasked?: boolean;
  /**
   * Local-only marker: the cursor's authoritative `accessible` set says
   * this character is gone, but `pruneInaccessibleLocally` kept the row
   * because an unsettled outbox op still references it. Without the
   * marker the row simply looks present-and-unmasked, and the share
   * gate would treat the character as fully accessible. Cleared when
   * access returns.
   */
  accessRevoked?: boolean;
}

export interface LocalCharacterTrait {
  id: string;
  characterId: string;
  kind: 'advantage' | 'disadvantage' | 'perk' | 'quirk' | 'language' | 'cultural_familiarity';
  name: string;
  points: number;
  level: number | null;
  /** Selected library variant name, or null for the base form. */
  variantName: string | null;
  notes: string | null;
  modifiers: unknown[];
  pricingResolution?: PricingResolution | null | undefined;
  libraryTraitId: string | null;
  /** Validated read-only declaration projection from the sync cursor; absent on legacy rows. */
  libraryMechanics?: LibraryMechanics | null;
  /** Character-owned effect declarations; absent on pre-migration local rows. */
  customEffects?: TraitEffect[];
  /** Absent on pre-migration local rows. */
  disadvantageLimitExempt?: boolean | undefined;
  createdAt: string;
  updatedAt: string;
  revision: number;
}

export interface LocalCharacterSkill {
  id: string;
  characterId: string;
  name: string;
  attribute: 'ST' | 'DX' | 'IQ' | 'HT' | 'Will' | 'Per' | 'Other';
  difficulty: 'E' | 'A' | 'H' | 'VH';
  points: number;
  techLevel: number | null;
  specialization: string | null;
  notes: string | null;
  librarySkillId: string | null;
  libraryMechanics?: LibraryMechanics | null;
  defaults?: import('../../shared/schemas/skill.ts').SkillDefaults;
  createdAt: string;
  updatedAt: string;
  revision: number;
}

export interface LocalCharacterSpell {
  id: string;
  characterId: string;
  name: string;
  college: string | null;
  spellClasses?: SpellOut['spellClasses'];
  resistedBy?: SpellOut['resistedBy'];
  /** Optional because rows synced before the difficulty column existed
   * lack it; readers default missing values to 'H'. */
  difficulty?: 'H' | 'VH';
  points: number;
  baseEnergyCost: number;
  maintenanceCost: number | null;
  castingTime: string | null;
  duration: string | null;
  prerequisites: string | null;
  notes: string | null;
  librarySpellId: string | null;
  createdAt: string;
  updatedAt: string;
  revision: number;
}

export interface LocalCharacterLanguage {
  id: string;
  characterId: string;
  name: string;
  spokenFluency: 'none' | 'broken' | 'accented' | 'native' | 'n/a';
  writtenFluency: 'none' | 'broken' | 'accented' | 'native' | 'n/a';
  points: number;
  notes: string | null;
  libraryLanguageId: string | null;
  createdAt: string;
  updatedAt: string;
  revision: number;
}

export interface LocalCharacterTechnique {
  id: string;
  characterId: string;
  name: string;
  defaultSkillName: string;
  difficulty: 'A' | 'H';
  points: number;
  defaultModifier: number;
  maxLevel: number | null;
  notes: string | null;
  libraryTechniqueId: string | null;
  createdAt: string;
  updatedAt: string;
  revision: number;
}

export interface LocalCharacterInventory {
  id: string;
  characterId: string;
  name: string;
  quantity: number;
  weightLbs: number;
  cost: number;
  techLevel?: ItemTechLevel | null | undefined;
  superscience?: boolean | undefined;
  legalityClass?: number | null | undefined;
  notes: string | null;
  parentId: string | null;
  externalLocation: string | null;
  worn: boolean;
  equipped: boolean;
  isContainer: boolean;
  hideawayCapacityLbs: number;
  weightReductionPercent: number;
  isArmor: boolean;
  armor: unknown | null;
  weaponData: unknown | null;
  powerstoneData: unknown | null;
  magicItemData: unknown | null;
  enchantments: unknown | null;
  libraryItemId: string | null;
  pricingResolution?: PricingResolution | null | undefined;
  /** Stack source this remainder was split off by a loadout switch; absent on older rows. */
  splitFromId?: string | null | undefined;
  createdAt: string;
  updatedAt: string;
  revision: number;
}

/** Named equipment loadout (`character_loadout`). */
export interface LocalCharacterLoadout {
  id: string;
  characterId: string;
  name: string;
  /** Absent on complete loadouts cached before v21; the server may omit it too. */
  mode?: LoadoutMode | undefined;
  itemIds: LoadoutEntry[];
  /** Partial loadouts whose instructions this one includes (v21 backfills `[]`). */
  includedLoadoutIds: string[];
  sortOrder: number;
  createdAt: string;
  updatedAt: string;
  revision: number;
}

export interface LocalCharacterCombat {
  id: string;
  characterId: string;
  currentHp: number;
  currentFp: number;
  conditions: string[];
  maneuver: string | null;
  maneuverSelection?: ManeuverSelection | null;
  maneuverWithheld?: boolean | undefined;
  posture: 'standing' | 'prone' | 'kneeling' | 'crawling' | 'sitting' | 'crouching' | 'lying';
  createdAt: string;
  updatedAt: string;
  revision: number;
}

export interface LocalCampaign {
  coverAssetId?: string | null | undefined;
  activeEffectDefinitions?: ActiveEffectDefinitionOut[];
  id: string;
  name: string;
  description: string | null;
  ownerId: string;
  pointTarget: number | null;
  disadvantageCap: number | null;
  quirkCap: number | null;
  skillPrerequisitePolicy?: 'block' | 'warn' | undefined;
  /** Optional: rows synced before the mana column existed lack it;
   * readers default missing values to 'normal'. */
  houseRules?: import('../../shared/schemas/campaign.ts').CampaignHouseRules;
  manaLevel?: 'none' | 'low' | 'normal' | 'high' | 'very_high';
  /** Optional: rows synced before the tech-level column existed lack it;
   * readers default missing values to `null`. */
  techLevel?: number | null;
  /** Missing on older rows; campaigns default to enforcing the canonical caps. */
  enforceAttributeCaps?: boolean;
  /** Missing on older rows; campaigns use Legality Class by default. */
  enforceLegalityClass?: boolean | undefined;
  /**
   * When false, non-owner members see the minimal "readily apparent"
   * view of other players' character sheets instead of the full
   * sheet.  Optional in the schema for backwards compatibility with
   * Dexie rows written before this column landed; treat absent as
   * `true` (the safe default = full sharing on).
   */
  shareCharacterSheets?: boolean;
  /** Missing on older rows; defaults to disabled. */
  allowGmCharacterEditing?: boolean;
  experimentalTurnTracker?: boolean;
  experimentalActiveEffects?: boolean;
  /** Viewer-specific role mirrored from the authenticated campaigns response. */
  viewerRole?: 'owner' | 'manager' | 'member';
  createdAt: string;
  updatedAt: string;
  revision: number;
}

/**
 * Campaign-library rows (sync-backed, AGENTS.md S0): the REST projection
 * of each entry plus its sync `revision`, exactly as `/sync/cursor` emits it.
 */
type LocalLibraryRow<T> = T & { revision: number };
export type LocalLibrarySource = LocalLibraryRow<LibrarySourceOut>;
export type LocalLibraryModifier = LocalLibraryRow<LibraryModifierOut>;
export type LocalLibraryTrait = LocalLibraryRow<LibraryTraitOut>;
export type LocalLibrarySkill = LocalLibraryRow<LibrarySkillOut>;
export type LocalLibrarySpell = LocalLibraryRow<LibrarySpellOut>;
export type LocalLibraryItem = LocalLibraryRow<LibraryItemOut>;
export type LocalLibraryRace = LocalLibraryRow<LibraryRaceOut>;
export type LocalLibraryBuildTemplate = LocalLibraryRow<LibraryBuildTemplateOut>;

/**
 * Device copy of the immutable receipt of one applied build, keyed by its
 * applicationId. Written with the optimistic rows and removed if the server
 * refuses the application. Receipts have no cursor rows.
 */
export interface LocalBuildReceipt {
  id: string;
  characterId: string;
  campaignId: string;
  receipt: BuildReceiptV1;
  /** Working fields removed on submission, retained only until acknowledgement. */
  pendingDraft?: Pick<LocalWorkingDraft, 'changes' | 'base'> | undefined;
}

/** One sheet purchase a build application changed, as it was and became. */
export interface LocalBuildRowChange {
  kind: 'trait' | 'skill' | 'spell' | 'language';
  id: string;
  before: Record<string, unknown> | null;
  after: Record<string, unknown> | null;
}

/** Local-only before images of one build application; never sent. */
export interface LocalBuildUndo {
  stats: { before: Record<string, number>; after: Record<string, number> };
  rows: LocalBuildRowChange[];
  /** First cursor revision hidden by the optimistic build, per affected class. */
  skipped?: Partial<Record<EntityClass, number>>;
}
export type LocalLibraryLanguage = LocalLibraryRow<LibraryLanguageOut>;
export type LocalLibraryTechnique = LocalLibraryRow<LibraryTechniqueOut>;
export type LocalLibraryManeuver = LocalLibraryRow<LibraryManeuverOut>;
export type LocalLibraryStyle = LocalLibraryRow<LibraryStyleOut>;
export type LocalLibraryEnchantment = LocalLibraryRow<LibraryEnchantmentOut>;
export type LocalLibraryActiveEffect = ActiveEffectDefinitionOut;

/** A group gear entry (`campaign_shared_item`), exactly as `/sync/cursor` emits it. */
export type LocalCampaignSharedItem = SharedGearOut;

/** Device-only, unsynced initiative tracker for one character. */
export interface LocalSoloEncounter {
  characterId: string;
  round: number;
  activeCombatantId: string | null;
  combatants: Array<{ id: string; name: string; orderKey: number; active: boolean }>;
  effects: Array<{
    id: string;
    name: string;
    duration: import('../../shared/schemas/encounter.ts').EffectDuration;
    startedAtRound: number;
    maintenanceCost?: number;
    lastMaintainedRound?: number;
    expiryAcknowledgedAtRound?: number;
  }>;
  updatedAt: string;
}

/**
 * One row per pending mutation.  Lifecycle:
 *   pending → in_flight → applied (row deleted; revision stamped)
 *                         | rejected/unauthorized/conflict/stale_base/
 *                         |   suspended (row deleted; `rejectionToasts`
 *                         |   keeps the durable audit + toast record)
 *                         | transient_retry (drains again once backoff
 *                         |   elapses; retries forever, relaxing to a
 *                         |   5-minute cadence past MAX_ATTEMPTS)
 * Rows found `in_flight` while holding the cross-tab drain lock are
 * orphans from a crashed/closed tab and are re-promoted to a retry
 * (see `recoverStaleInFlight`).  `failed_permanent` remains in the
 * enum only for rows written by older client versions.
 */
export type OutboxStatus =
  | 'pending'
  | 'in_flight'
  | 'applied'
  | 'rejected'
  | 'failed_permanent'
  | 'transient_retry';

/** Local-only undo for the child changes caused by a campaign assignment. */
export interface LocalCampaignTransferUndo {
  store: string;
  entityId: string;
  campaignId: string | null;
  before: Record<string, unknown>;
  after: Record<string, unknown>;
}

export interface OutboxEntry {
  localInventoryPromotionUndo?: LocalInventoryPromotionUndo[];
  localGroupGearUndo?: LocalGroupGearUndo;
  localBuildUndo?: LocalBuildUndo;

  /** Unresolved legacy source reference; preserved locally and never sent. */
  localSourceMigrationUnknown?: boolean;
  localSourceMigrationIntent?: { attemptedValue: unknown; prevValue: unknown };
  localMediaUploadId?: string | undefined;
  localMediaReady?: boolean | undefined;
  /** Create was queued under an optimistic campaign; wait for assignment settlement. Never sent. */
  localWaitForCampaignAssignment?: boolean;
  /** Legacy ordering lacked sufficient evidence. Retain until explicitly resolved. Never sent. */
  localCampaignDependencyUnknown?: boolean;
  /** Proven campaign for a migrated create; permits replay between successive assignments. */
  localRequiredCampaignId?: string | null;
  localCampaignTransferUndo?: LocalCampaignTransferUndo[] | undefined;
  localManeuver?: LocalManeuverOperation | undefined;
  localManeuverAssignment?: { before: number; after: number } | undefined;
  clientOpId: string;
  entityClass: EntityClass;
  entityId: string;
  command: OperationCommand;
  /**
   * Composite indexed string `${entityId}|${fieldPath ?? ''}` used by
   * the coalescing path.  Stored explicitly (not derived) so Dexie
   * can index it as a single column without compound-index gymnastics.
   */
  coalesceKey: string;
  fieldPath?: string | undefined;
  attemptedValue: unknown;
  prevValue?: unknown;
  /**
   * Fields of `prevValue` as the server will hold them once an earlier queued
   * edit has settled: moving a library entry rewrites the rules that name it.
   * Only the stale_base check reads it. Never sent, never restored.
   */
  localSettledPrev?: Readonly<Record<string, unknown>> | undefined;
  baseRevision?: number | undefined;
  /**
   * Parent character id for child entity classes
   * (`character_trait`, `character_skill`, `character_inventory`,
   * `character_combat`).  Stored separately from `attemptedValue` /
   * `prevValue` so per-field patches keep those fields as the raw
   * primitive value -- the orchestrator's rollback path writes
   * `prevValue` straight back into the local row, so wrapping it as
   * `{ characterId, value }` would corrupt the field on revert.
   */
  parentId?: string | undefined;
  validationVersion: number;
  status: OutboxStatus;
  enqueuedAt: string;
  lastAttemptAt?: string | undefined;
  attemptCount: number;
  /** ISO timestamp; orchestrator only drains rows whose nextEarliestAttemptAt is in the past. */
  nextEarliestAttemptAt?: string | undefined;
  /** An older same-field operation that must settle before this row can drain. */
  predecessorClientOpId?: string | undefined;
  /** True when POST delivery is ambiguous; false only after an explicit server transient. */
  deliveryUncertain?: boolean | undefined;
  serverReason?: string | undefined;
  /** Raw network error or per-operation server outcome for sync diagnostics. */
  lastError?: unknown;
  /**
   * Stable label used in toasts ("Couldn't save ${humanName}").  Filled
   * in by the enqueue site so the orchestrator doesn't have to know
   * field-display conventions.
   */
  humanName?: string | undefined;
  /** Optional flash key so the orchestrator can target a specific input on rollback. */
  flashKey?: string | undefined;
  /**
   * Groups mutations from one user gesture (e.g. multi-item inventory move,
   * "revert all temps") so the history UI can fold them into one expandable
   * entry.  Generated by runBatch() in outbox.ts.
   */
  batchId?: string | undefined;
}

export interface SyncLogEntry {
  id: string;
  /** Explicit originating user gesture/burst; never inferred from event timestamps. */
  batchId?: string | undefined;
  direction: 'push' | 'pull' | 'local';
  /**
   * `requeued` and `retrying` are diagnostics-only transitions logged by
   * the orchestrator's stale_base self-heal and transient-retry paths
   * respectively (`retrying` only on the transition INTO transient_retry,
   * so a forever-retrying op can't flush the journal). They're not
   * terminal outcomes like `synced`/`reverted`/`rolled_back`.
   *
   * `failed` is a whole-cycle failure -- the drain POST or the cursor
   * pull itself errored (network drop, 5xx, proxy/tunnel error), so no
   * individual operation has an outcome to report. These used to be
   * logged nowhere at all, which left the red sync badge with nothing
   * to point at.
   */
  result: 'synced' | 'reverted' | 'requeued' | 'rolled_back' | 'retrying' | 'failed';
  /**
   * Absent on `failed` cycle-level entries, which aren't about one
   * entity.  Present on everything else.
   */
  entityClass?: EntityClass | undefined;
  entityId?: string | undefined;
  /**
   * Parent character id for child classes, mirroring `OutboxEntry`.
   * Carried so the share-gate sweeps can find every journal row
   * belonging to a character whose access was downgraded — matching on
   * `entityId` alone would miss trait/skill/inventory rows.
   */
  parentId?: string | undefined;
  command?: OperationCommand | undefined;
  fieldPath?: string | undefined;
  humanName?: string | undefined;
  /** Subject name captured before bounded snapshots; protected like payload values. */
  entityName?: string | undefined;
  /** Which browser action sent an online-only mutation (outbox entries omit this). */
  source?: string | undefined;
  occurredAt: string;
  /** One-line human-readable summary of a failure/rollback. */
  reason?: string | undefined;
  /**
   * The value this event moved `fieldPath` away from / to, so the sync
   * log can show what actually changed instead of just "character
   * inventory patch". Push/local entries snapshot the outbox values.
   * Pull entries snapshot the fields that actually changed in Dexie,
   * after pending local fields have been protected; creates and deletes
   * snapshot the bounded whole row. Large values are truncated by
   * `snapshotValue` so the bounded journal stays bounded. Character
   * snapshots are scrubbed when the share gate or access changes.
   */
  previousValue?: unknown;
  newValue?: unknown;
  details?: unknown;
  /** Actual submitted operation/body, without credentials; explicitly bounded. */
  request?: unknown;
  /** A larger payload is stored as gzip bytes in syncLogBodies under this id. */
  payloadStored?: true | undefined;
  payloadMetadata?: SyncLogPayloadMetadata | undefined;
  /**
   * Set by `redactSyncLogForCharacters` when the viewer lost access to
   * this entity's character: payload fields are cleared, metadata
   * stays. The UI says so rather than rendering a blank.
   */
  redacted?: boolean | undefined;
}

export interface SyncLogBody {
  id: string;
  encoding: 'gzip';
  bytes: Uint8Array<ArrayBuffer>;
}

export interface SyncCursor {
  entityClass: EntityClass;
  /** Highest revision seen for this entity class.  Sent as `sinceRevision` in /sync/cursor. */
  revision: number;
}

export interface SyncMetaRow {
  key: string;
  value: unknown;
}

export interface TombstoneRow {
  entityClass: EntityClass;
  entityId: string;
  revision: number;
  deletedAt: string;
  redacted?: true;
}

/**
 * Persistent toast metadata.  The toast UI re-emits these on bootstrap
 * so async failures survive a page reload.  `dismissedAt` flips the
 * row out of the active set without losing the audit trail.
 */
export interface RejectionRecord {
  id: string;
  clientOpId: string;
  /**
   * Who this rejection belongs to.  Logout purges the table, but a
   * session can also end *without* a purge — a refresh-token rejection
   * just clears the tokens — so signing in as someone else would
   * otherwise replay the previous account's toasts, private labels and
   * all. Replay only emits records matching the current user; rows
   * without an id predate this field and are never replayed.
   */
  userId?: string | undefined;
  entityClass: EntityClass;
  entityId: string;
  /**
   * Parent character id for child classes, mirroring `OutboxEntry` and
   * `SyncLogEntry`.  `humanName` on a child rejection embeds private
   * content (`skill "Stealth"`, `item "..."`), so the share gate needs
   * a way to tie the record back to a character.
   */
  parentId?: string | undefined;
  fieldPath?: string | undefined;
  humanName?: string | undefined;
  /** Reopen a refused take without reusing its speculative inventory ids. */
  takeReview?: Pick<SharedGearTake, 'characterId' | 'location'> & { quantity: number };
  reason: string;
  status: 'rejected' | 'unauthorized' | 'failed_permanent' | 'conflict';
  createdAt: string;
  dismissedAt?: string | undefined;
  /** Set when the share gate scrubbed `humanName`; see `redactSyncLogForCharacters`. */
  redacted?: boolean | undefined;
}

/**
 * Legacy (pre-migration-0017) scalar temp-modifier columns -> the axis
 * they map to in the `tempEffects` array shape. Mirrors the server's
 * backfill in `src/server/db/migrations/0017_temp_effects.sql` exactly,
 * so a local row that was written before that migration (and hasn't
 * been re-synced since) reconstructs the same 'manual' effect the
 * server would have produced.
 */
const LEGACY_TEMP_SCALAR_TO_AXIS: Readonly<Record<string, TempStatAxis>> = {
  tempSt: 'st',
  tempDx: 'dx',
  tempIq: 'iq',
  tempHt: 'ht',
  tempHpMod: 'hp',
  tempWillMod: 'will',
  tempPerMod: 'per',
  tempFpMod: 'fp',
  tempSpeedQuarterMod: 'speedQuarter',
  tempMoveMod: 'move',
};

/**
 * v4 upgrade step: rewrite one local `characters` row in place so a row
 * persisted by the pre-redesign app -- which still carries nonzero
 * `tempSt`/`tempDx`/etc scalar fields and no `tempEffects` -- synthesizes
 * the equivalent 'manual' effect instead of silently losing its active
 * boosts (readers default a missing `tempEffects` to `[]`, so the
 * offline UI would show the character as unbuffed until a cursor pull
 * happened to replace the row).  Rows that already have `tempEffects`
 * (synced after 0017) are left untouched.  The legacy keys are deleted
 * either way so they don't linger as dead weight on the row.
 *
 * Exported (and kept side-effect-free beyond mutating `row`) so it can
 * be unit-tested directly without standing up a full cross-version
 * Dexie/fake-indexeddb upgrade harness -- see dexie.test.ts.
 */
export function migrateLegacyTempScalarsRow(row: Record<string, unknown>): void {
  if (row.tempEffects === undefined) {
    const mods: Partial<Record<TempStatAxis, number>> = {};
    for (const [legacyKey, axis] of Object.entries(LEGACY_TEMP_SCALAR_TO_AXIS)) {
      const v = row[legacyKey];
      if (typeof v === 'number' && v !== 0) mods[axis] = v;
    }
    row.tempEffects =
      Object.keys(mods).length > 0
        ? [{ id: MANUAL_TEMP_EFFECT_ID, name: 'Manual adjustment', mods } satisfies TempEffect]
        : [];
  }
  for (const legacyKey of Object.keys(LEGACY_TEMP_SCALAR_TO_AXIS)) {
    delete row[legacyKey];
  }
}

export interface LocalMediaUpload {
  id: string;
  userId: string;
  targetType: MediaTarget;
  targetId: string;
  blob: Blob;
  byteLength: number;
  sha256: string;
  assetId?: string;
  state: 'queued' | 'uploading' | 'ready' | 'failed';
  reason?: string;
  retryAt?: number;
  attempts: number;
  createdAt: string;
}

/**
 * Device-local working copy of an explicit-save form (`src/client/drafts/`).
 * Never synced, never in the outbox. Absent scope ids are stored as `''` so
 * the compound indexes include every row (IndexedDB cannot index null).
 */
export interface LocalWorkingDraft {
  /** Scope key: account, campaign, character, kind and target. */
  id: string;
  accountId: string;
  /** Token session of the last writer. */
  sessionId: string;
  campaignId: string;
  characterId: string;
  kind: string;
  /** Edited entity id, or `''` for a creation draft. */
  entityId: string;
  /** Creation slot, or `''` for an entity draft. */
  creationKey: string;
  label: string;
  /** Only the top-level fields that differ from the saved values. */
  changes: Record<string, unknown>;
  /** Saved value of each changed field when it diverged; a missing key is unknown. */
  base: Record<string, unknown>;
  /** Monotonic per-row write counter. */
  version: number;
  /** Editor instance that wrote this version, so it can ignore its own echo. */
  writerId: string;
  createdAt: string;
  updatedAt: string;
}

class LocalDb extends Dexie {
  workingDrafts!: Table<LocalWorkingDraft, string>;
  mediaUploads!: Table<LocalMediaUpload, string>;
  mediaManifests!: Table<MediaManifest, string>;
  characters!: Table<LocalCharacter, string>;
  characterTraits!: Table<LocalCharacterTrait, string>;
  characterSkills!: Table<LocalCharacterSkill, string>;
  characterSpells!: Table<LocalCharacterSpell, string>;
  characterLanguages!: Table<LocalCharacterLanguage, string>;
  characterTechniques!: Table<LocalCharacterTechnique, string>;
  characterInventory!: Table<LocalCharacterInventory, string>;
  characterCombat!: Table<LocalCharacterCombat, string>;
  characterLoadouts!: Table<LocalCharacterLoadout, string>;
  campaigns!: Table<LocalCampaign, string>;
  campaignLibrarySources!: Table<LocalLibrarySource, string>;
  campaignLibraryModifiers!: Table<LocalLibraryModifier, string>;
  campaignLibraryTraits!: Table<LocalLibraryTrait, string>;
  campaignLibrarySkills!: Table<LocalLibrarySkill, string>;
  campaignLibrarySpells!: Table<LocalLibrarySpell, string>;
  campaignLibraryItems!: Table<LocalLibraryItem, string>;
  campaignLibraryRaces!: Table<LocalLibraryRace, string>;
  campaignLibraryBuildTemplates!: Table<LocalLibraryBuildTemplate, string>;
  characterBuildReceipts!: Table<LocalBuildReceipt, string>;
  campaignLibraryLanguages!: Table<LocalLibraryLanguage, string>;
  campaignLibraryTechniques!: Table<LocalLibraryTechnique, string>;
  campaignLibraryManeuvers!: Table<LocalLibraryManeuver, string>;
  campaignLibraryStyles!: Table<LocalLibraryStyle, string>;
  campaignLibraryEnchantments!: Table<LocalLibraryEnchantment, string>;
  campaignLibraryActiveEffects!: Table<LocalLibraryActiveEffect, string>;
  campaignSharedItems!: Table<LocalCampaignSharedItem, string>;
  soloEncounters!: Table<LocalSoloEncounter, string>;
  outbox!: Table<OutboxEntry, string>;
  syncCursors!: Table<SyncCursor, string>;
  syncMeta!: Table<SyncMetaRow, string>;
  tombstones!: Table<TombstoneRow, [string, string]>;
  rejectionToasts!: Table<RejectionRecord, string>;
  syncLog!: Table<SyncLogEntry, string>;
  syncLogBodies!: Table<SyncLogBody, string>;

  constructor() {
    super('gurps-pc-local');
    // The template cursor is absent, so the next pull backfills from 0.
    this.version(23).stores({
      campaignLibraryBuildTemplates: 'id, campaignId, revision',
      characterBuildReceipts: 'id, characterId',
    });
    this.version(22).stores({ campaignLibraryManeuvers: 'id, campaignId, revision' });
    // v21 backfills loadout fields added after rows were cached, in the store
    // and in queued intents, so rollback baselines are never undefined.
    this.version(21).stores({}).upgrade(normalizeLegacyLoadouts);
    // v20 adds group gear; its cursor is absent, so the next pull backfills from 0.
    this.version(20).stores({ campaignSharedItems: 'id, campaignId, revision' });
    this.version(19).stores({
      workingDrafts:
        'id, accountId, [accountId+campaignId], [accountId+characterId], [accountId+kind], updatedAt',
    });
    this.version(18).stores({ characterLoadouts: 'id, characterId, updatedAt, revision' });
    this.version(17).stores({}).upgrade(migrateSourcebookReferences);
    // Existing journal rows remain readable inline; new large bodies are lazy.
    this.version(16).stores({ campaignLibraryRaces: 'id, campaignId, revision' });
    this.version(15).stores({ syncLogBodies: 'id' });
    this.version(14).stores({ mediaUploads: 'id, userId, targetId, state', mediaManifests: 'id' });
    this.version(1).stores({
      characters: 'id, ownerId, campaignId, updatedAt, revision',
      characterTraits: 'id, characterId, [characterId+kind], updatedAt, revision',
      characterSkills: 'id, characterId, updatedAt, revision',
      characterInventory: 'id, characterId, parentId, updatedAt, revision',
      // characterCombat is 1:1 with character; pk=characterId.
      characterCombat: 'characterId, revision',
      campaigns: 'id, ownerId, revision',
      outbox: 'clientOpId, status, coalesceKey, enqueuedAt, [status+enqueuedAt]',
      syncCursors: 'entityClass',
      syncMeta: 'key',
      tombstones: '[entityClass+entityId], revision',
      rejectionToasts: 'id, entityId, dismissedAt',
    });
    // v2 adds character_spells.  Bumping the version triggers Dexie's
    // schema upgrade flow; existing stores are preserved.
    this.version(2).stores({
      characterSpells: 'id, characterId, updatedAt, revision',
    });
    // v3 adds an `entityId` index to the outbox.  The orchestrator's
    // applyServerRow queries outbox rows by entityId to skip fields
    // with pending local edits (AGENTS.md rule S4); without the index
    // Dexie throws SchemaError and the skip silently never happens,
    // letting cursor pulls clobber unsaved local intent.
    this.version(3).stores({
      outbox: 'clientOpId, status, coalesceKey, enqueuedAt, entityId, [status+enqueuedAt]',
    });
    // v4 migrates local `characters` rows still shaped by the
    // pre-redesign app (nonzero temp_* scalar columns, no
    // `tempEffects`) into the new array shape -- see
    // `migrateLegacyTempScalarsRow` above. Not an index change, so
    // `.stores()` just repeats `characters`' unchanged definition
    // (Dexie requires a `.stores()` call to anchor the version); the
    // actual work happens in `.upgrade()`.
    this.version(4)
      .stores({
        characters: 'id, ownerId, campaignId, updatedAt, revision',
      })
      .upgrade(async (tx) => {
        await tx
          .table('characters')
          .toCollection()
          .modify((row: Record<string, unknown>) => {
            migrateLegacyTempScalarsRow(row);
          });
      });
    this.version(5).stores({
      syncLog: 'id, occurredAt, direction, result, [direction+occurredAt]',
    });
    this.version(6).stores({
      // One private scratchpad per character, never synced to the server.
      soloEncounters: 'characterId, updatedAt',
    });
    // v7 adds character_languages (sync-backed, S6).
    this.version(7).stores({
      characterLanguages: 'id, characterId, updatedAt, revision',
    });
    // v8 adds character_techniques (sync-backed, S6).
    this.version(8).stores({
      characterTechniques: 'id, characterId, updatedAt, revision',
    });
    // Re-pull legacy rows once online to obtain their mechanical declarations.
    this.version(9)
      .stores({ syncCursors: 'entityClass' })
      .upgrade(async (tx) => {
        await tx.table('syncCursors').bulkDelete(['character_trait', 'character_skill']);
      });
    // Older outboxes predate the explicit campaign/create dependency flag.
    // Recover their ordering before any drain can send a destination child
    // against the original campaign. Preserve flags written by newer clients.
    this.version(10)
      .stores({
        outbox: 'clientOpId, status, coalesceKey, enqueuedAt, entityId, [status+enqueuedAt]',
      })
      .upgrade(async (tx) => {
        const outbox = tx.table<OutboxEntry, string>('outbox');
        const entries = await outbox.toArray();
        const assignments = entries.filter(
          (op) =>
            op.entityClass === 'character' &&
            op.command === 'patch' &&
            op.fieldPath === 'campaignId' &&
            ['pending', 'in_flight', 'transient_retry'].includes(op.status),
        );
        for (const op of entries) {
          if (
            op.command !== 'create' ||
            !op.parentId ||
            op.localWaitForCampaignAssignment !== undefined
          )
            continue;
          const mapping =
            legacyReferenceFields[op.entityClass as keyof typeof legacyReferenceFields];
          const row = mapping ? await tx.table(mapping[0]).get(op.entityId) : undefined;
          const order = inferLegacyCampaignOrder(
            op,
            assignments.filter((assignment) => assignment.entityId === op.parentId),
            row?.libraryMechanics,
          );
          await outbox.update(op.clientOpId, {
            ...(order === undefined ? {} : { localWaitForCampaignAssignment: order.wait }),
            ...(order?.campaignId === undefined
              ? {}
              : { localRequiredCampaignId: order.campaignId }),
            localCampaignDependencyUnknown: order === undefined,
          });
        }
      });
    // v11 makes the campaign library sync-backed (S0/S6). New stores start
    // empty; their cursors are absent, so the next pull backfills from 0.
    this.version(12).stores({
      campaignLibrarySources: 'id, campaignId, revision',
      campaignLibraryModifiers: 'id, campaignId, revision',
    });
    this.version(11).stores({
      campaignLibraryTraits: 'id, campaignId, revision',
      campaignLibrarySkills: 'id, campaignId, revision',
      campaignLibrarySpells: 'id, campaignId, revision',
      campaignLibraryItems: 'id, campaignId, revision',
      campaignLibraryLanguages: 'id, campaignId, revision',
      campaignLibraryTechniques: 'id, campaignId, revision',
      campaignLibraryStyles: 'id, campaignId, revision',
      campaignLibraryEnchantments: 'id, campaignId, revision',
      campaignLibraryActiveEffects: 'id, campaignId, revision',
    });
    // v13 converts cached weapon ranges and pending inventory/library intents
    // before the new structured schema is used offline or sent to sync.
    this.version(13)
      .stores({ characterInventory: 'id, characterId, parentId, updatedAt, revision' })
      .upgrade(async (tx) => {
        for (const tableName of ['characterInventory', 'campaignLibraryItems']) {
          await tx
            .table(tableName)
            .toCollection()
            .modify((row: Record<string, unknown>) => {
              if (row.weaponData != null)
                row.weaponData = upgradeLegacyWeaponRanges(row.weaponData);
            });
        }
        function upgradeBody(value: unknown, direct: boolean): unknown {
          if (direct) return upgradeLegacyWeaponRanges(value);
          if (!value || typeof value !== 'object' || Array.isArray(value)) return value;
          const body = structuredClone(value) as Record<string, unknown>;
          if (body.weaponData != null) body.weaponData = upgradeLegacyWeaponRanges(body.weaponData);
          return body;
        }
        await tx
          .table('outbox')
          .toCollection()
          .modify((op: OutboxEntry) => {
            if (['character_inventory', 'campaign_library_item'].includes(op.entityClass)) {
              const direct = op.fieldPath === 'weaponData';
              op.attemptedValue = upgradeBody(op.attemptedValue, direct);
              if (op.prevValue !== undefined) op.prevValue = upgradeBody(op.prevValue, direct);
            }
            if (op.localCampaignTransferUndo)
              op.localCampaignTransferUndo = op.localCampaignTransferUndo.map((undo) => ({
                ...undo,
                before: upgradeBody(undo.before, false) as Record<string, unknown>,
                after: upgradeBody(undo.after, false) as Record<string, unknown>,
              }));
          });
      });
  }
}

let dbInstance: LocalDb | null = null;

/**
 * Lazy singleton — Dexie opens the connection on first table access.
 * Tests reset it via `resetLocalDb()`.
 */
export function getLocalDb(): LocalDb {
  if (!dbInstance) dbInstance = new LocalDb();
  return dbInstance;
}

/**
 * Wipe and re-open the local DB.  Used by:
 *   - test cleanup (afterEach in setup.ts)
 *   - logout (orchestrator.purge) so account switching never leaks
 *     the previous user's rows into a `useLiveQuery`.
 */
export async function resetLocalDb(): Promise<void> {
  if (!dbInstance) return;
  await dbInstance.delete();
  dbInstance = null;
}

/** Stores included in shared campaign-library transactions. */
export const LIBRARY_STORE_NAMES = [
  'campaignLibrarySources',
  'campaignLibraryModifiers',
  'campaignLibraryTraits',
  'campaignLibrarySkills',
  'campaignLibrarySpells',
  'campaignLibraryItems',
  'campaignLibraryRaces',
  'campaignLibraryBuildTemplates',
  'campaignLibraryLanguages',
  'campaignLibraryTechniques',
  'campaignLibraryManeuvers',
  'campaignLibraryStyles',
  'campaignLibraryEnchantments',
  'campaignLibraryActiveEffects',
] as const;

/** All store names — handy for transactions that touch every table. */
export const ALL_STORE_NAMES = [
  'mediaUploads',
  'mediaManifests',
  'characters',
  'characterTraits',
  'characterSkills',
  'characterSpells',
  'characterLanguages',
  'characterTechniques',
  'characterInventory',
  'characterCombat',
  'characterLoadouts',
  'campaigns',
  ...LIBRARY_STORE_NAMES,
  'campaignSharedItems',
  'characterBuildReceipts',
  'soloEncounters',
  'outbox',
  'syncCursors',
  'syncMeta',
  'tombstones',
  'rejectionToasts',
  'syncLog',
  'syncLogBodies',
  'workingDrafts',
] as const;

/**
 * The Dexie store for each entity class, or null for a class with no local
 * store (the `entityClass` enum carries headroom values). A `Record` over
 * every class, so adding a class to the enum without deciding its store is a
 * compile error rather than a silently unsynced class.
 */
const STORE_BY_ENTITY_CLASS: Readonly<Record<EntityClass, keyof LocalDb | null>> = {
  character: 'characters',
  character_trait: 'characterTraits',
  character_skill: 'characterSkills',
  character_spell: 'characterSpells',
  character_language: 'characterLanguages',
  character_technique: 'characterTechniques',
  character_inventory: 'characterInventory',
  character_combat: 'characterCombat',
  character_loadout: 'characterLoadouts',
  campaign: 'campaigns',
  campaign_membership: null,
  campaign_library_source: 'campaignLibrarySources',
  campaign_library_modifier: 'campaignLibraryModifiers',
  campaign_library_trait: 'campaignLibraryTraits',
  campaign_library_skill: 'campaignLibrarySkills',
  campaign_library_spell: 'campaignLibrarySpells',
  campaign_library_item: 'campaignLibraryItems',
  campaign_library_race: 'campaignLibraryRaces',
  campaign_library_build_template: 'campaignLibraryBuildTemplates',
  // Receipts are local evidence with no cursor rows; `buildApply.ts` owns them.
  character_build_application: null,
  campaign_library_language: 'campaignLibraryLanguages',
  campaign_library_technique: 'campaignLibraryTechniques',
  campaign_library_maneuver: 'campaignLibraryManeuvers',
  campaign_library_style: 'campaignLibraryStyles',
  campaign_library_enchantment: 'campaignLibraryEnchantments',
  campaign_library_active_effect: 'campaignLibraryActiveEffects',
  campaign_shared_item: 'campaignSharedItems',
  adventure_log: null,
};

/**
 * Map an EntityClass to the corresponding Dexie store name.  Used by
 * the orchestrator when applying /sync/cursor responses.
 */
export function storeForEntityClass(entityClass: EntityClass): keyof LocalDb | null {
  return STORE_BY_ENTITY_CLASS[entityClass] ?? null;
}

/**
 * Every class with a local store, in `entityClass` enum order: the classes
 * the orchestrator pulls through /sync/cursor. Campaigns are pulled
 * READ-ONLY (for the minimal-view sweep and offline campaign names); their
 * mutations stay on REST (AGENTS.md S0).
 */
export const SYNCED_ENTITY_CLASSES: readonly EntityClass[] = entityClassSchema.options.filter(
  (entityClass) => STORE_BY_ENTITY_CLASS[entityClass] !== null,
);

/** Build the outbox coalesce key.  Empty fieldPath collapses to bare entityId. */
export function coalesceKey(entityId: string, fieldPath?: string): string {
  return `${entityId}|${fieldPath ?? ''}`;
}
