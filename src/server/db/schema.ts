import type {
  CalculationDefinitionV1,
  PricingResolution,
} from '../../shared/schemas/calculation.ts';
import type {
  LibraryMetadata,
  LibraryModifierCreate,
} from '../../shared/schemas/libraryMetadata.ts';
/**
 * Drizzle schema for Postgres 18. Entity ids default to time-ordered uuidv7();
 * public share credentials use random UUIDv4 instead. Syncable rows carry a
 * `revision` column the server bumps on write for the sync cursor.
 */

import { sql } from 'drizzle-orm';
import {
  bigint,
  bigserial,
  boolean,
  check,
  date,
  doublePrecision,
  foreignKey,
  index,
  integer,
  jsonb,
  numeric,
  pgEnum,
  pgTable,
  primaryKey,
  smallint,
  text,
  timestamp,
  uniqueIndex,
  uuid,
  varchar,
} from 'drizzle-orm/pg-core';
import type {
  ActiveEffectDefinition,
  ActiveEffectInstance,
} from '../../shared/schemas/activeEffects.ts';
// Type-only imports: every jsonb column below is typed against the Zod
// schema that validates it at the API/sync boundary, so the DB layer
// and the wire contract can't drift apart.  The catalog of jsonb
// columns and their owning schemas lives in docs/specs/json-fields.md.
import type { XpAward } from '../../shared/schemas/adventureLog.ts';
import type { BuildPlanV1, BuildReceiptV1 } from '../../shared/schemas/buildTemplate.ts';
import type { CampaignHouseRules } from '../../shared/schemas/campaign.ts';
import type {
  LibrarySkillSpecializationPolicy,
  StyleTechniqueRef,
} from '../../shared/schemas/campaignLibrary.ts';
import type { TempEffect } from '../../shared/schemas/character.ts';
import type { TraitEffect } from '../../shared/schemas/effects.ts';
import type { CombatantConditionsField, EffectDuration } from '../../shared/schemas/encounter.ts';
import type { ItemTechLevel } from '../../shared/schemas/equipmentRatings.ts';
import type {
  ArmorData,
  EnchantmentApplicability,
  EnchantmentEffect,
  EnchantmentLevel,
  EnchantmentRef,
  EnchantmentStackingPolicy,
  MagicItemData,
  PowerstoneData,
  WeaponData,
} from '../../shared/schemas/inventory.ts';
import { FLUENCY_LEVELS } from '../../shared/schemas/language.ts';
import type { LibraryMechanics } from '../../shared/schemas/libraryMechanics.ts';
import type { EquipmentSwitch, LoadoutEntry, LoadoutMode } from '../../shared/schemas/loadout.ts';
import type {
  ManeuverMechanics,
  ManeuverProcedure,
  ManeuverSelection,
  ManeuverVariant,
} from '../../shared/schemas/maneuver.ts';
import {
  DEFAULT_NOTIFICATION_PREFERENCES,
  type NotificationPreferences,
} from '../../shared/schemas/notificationPreferences.ts';
import type { CharacterRace, LibraryRaceCreate } from '../../shared/schemas/race.ts';
import type { SharedGearDetails } from '../../shared/schemas/sharedGear.ts';
import type { SkillPrerequisite, SkillTechLevelPolicy } from '../../shared/schemas/skill.ts';
import type { SituationalModifier } from '../../shared/schemas/skill.ts';
import type { SkillProcedures } from '../../shared/schemas/skillProcedures.ts';
import type { SpellClasses } from '../../shared/schemas/spellClasses.ts';
import { TECHNIQUE_DIFFICULTIES } from '../../shared/schemas/technique.ts';
import {
  DEFAULT_DARK_THEME,
  DEFAULT_LIGHT_THEME,
  type DarkThemeName,
  type LightThemeName,
} from '../../shared/schemas/themePreferences.ts';
import type { TraitModifier, TraitVariant } from '../../shared/schemas/trait.ts';

// ---------- enums ----------
// We let Postgres enforce these at the column level via CHECK / ENUM.
// For client-side use, the canonical sources are
// src/shared/constants/* (combat, skills, traits, hitLocations).

export const traitKindEnum = pgEnum('trait_kind', [
  'advantage',
  'disadvantage',
  'perk',
  'quirk',
  'language',
  'cultural_familiarity',
]);

export const skillAttributeEnum = pgEnum('skill_attribute', [
  'ST',
  'DX',
  'IQ',
  'HT',
  'Will',
  'Per',
  'Other',
]);

export const skillDifficultyEnum = pgEnum('skill_difficulty', ['E', 'A', 'H', 'VH']);

export const postureEnum = pgEnum('posture', [
  'standing',
  'prone',
  'kneeling',
  'crawling',
  'sitting',
  'crouching',
  'lying',
]);

export const visibilityEnum = pgEnum('log_visibility', ['campaign', 'private']);

export const campaignRoleEnum = pgEnum('campaign_role', ['owner', 'member', 'manager']);

export const campaignInvitationStatusEnum = pgEnum('campaign_invitation_status', [
  'pending',
  'accepted',
  'rejected',
  'cancelled',
]);

export const encounterStatusEnum = pgEnum('encounter_status', ['active', 'ended']);
export const encounterCombatantKindEnum = pgEnum('encounter_combatant_kind', ['pc', 'npc']);

// ---------- columns helpers ----------

const id = () => uuid('id').primaryKey().default(sql`uuidv7()`);
const createdAt = () => timestamp('created_at', { withTimezone: true }).notNull().defaultNow();
const updatedAt = () => timestamp('updated_at', { withTimezone: true }).notNull().defaultNow();
const revision = () => bigserial('revision', { mode: 'number' }).notNull();

// ---------- users / auth ----------

export type SystemRole = 'preview_guest' | 'preview_fixture';

export const users = pgTable(
  'users',
  {
    id: id(),
    email: varchar('email', { length: 255 }).notNull(),
    passwordHash: text('password_hash').notNull(),
    /** Incremented to revoke every access/refresh JWT issued under an older value. */
    authVersion: integer('auth_version').notNull().default(0),
    displayName: varchar('display_name', { length: 80 }).notNull(),
    suspendedAt: timestamp('suspended_at', { withTimezone: true }),
    mediaUploadsDisabled: boolean('media_uploads_disabled').notNull().default(false),
    /**
     * Instance-admin gate.  Set ONLY by direct DB edit; the admin router
     * is the only consumer.  Never exposed via the public auth/me payload.
     */
    isSuperuser: boolean('is_superuser').notNull().default(false),
    /**
     * 30-day soft-delete timer set by /admin/users/{id}/purge. The nightly
     * 03:00 UTC sweep hard-deletes suspended users whose timer has elapsed.
     */
    purgeScheduledAt: timestamp('purge_scheduled_at', { withTimezone: true }),
    /** Palette used in dark mode; CHECK-constrained to DARK_THEMES. */
    darkTheme: varchar('dark_theme', { length: 32 })
      .$type<DarkThemeName>()
      .notNull()
      .default(DEFAULT_DARK_THEME),
    /** Palette used in light mode; CHECK-constrained to LIGHT_THEMES. */
    lightTheme: varchar('light_theme', { length: 32 })
      .$type<LightThemeName>()
      .notNull()
      .default(DEFAULT_LIGHT_THEME),
    notificationPreferences: jsonb('notification_preferences')
      .$type<NotificationPreferences>()
      .notNull()
      .default(DEFAULT_NOTIFICATION_PREFERENCES),
    experimentalMcpUi: boolean('experimental_mcp_ui').notNull().default(false),
    /**
     * Non-null marks a credential-less system account for the guest preview:
     * `preview_guest` reads the preview campaign, `preview_fixture` owns its
     * content. Such accounts can never sign in, recover, or receive email.
     */
    systemRole: varchar('system_role', { length: 32 }).$type<SystemRole>(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => ({
    emailKey: uniqueIndex('users_email_key').on(t.email),
    purgeIdx: index('users_purge_scheduled_at_idx').on(t.purgeScheduledAt),
  }),
);

export const passkeyCredentials = pgTable(
  'passkey_credentials',
  {
    id: id(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    credentialId: text('credential_id').notNull(),
    publicKey: text('public_key').notNull(),
    signCount: integer('sign_count').notNull().default(0),
    name: varchar('name', { length: 80 }).notNull().default('Passkey'),
    lastUsedAt: timestamp('last_used_at', { withTimezone: true }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => ({
    credentialIdKey: uniqueIndex('passkey_credentials_credential_id_key').on(t.credentialId),
    userIdx: index('passkey_credentials_user_idx').on(t.userId),
  }),
);

export const passkeyChallenges = pgTable(
  'passkey_challenges',
  {
    id: id(),
    challengeHash: varchar('challenge_hash', { length: 64 }).notNull(),
    userId: uuid('user_id').references(() => users.id, { onDelete: 'cascade' }),
    purpose: varchar('purpose', { length: 32 }).notNull(),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    usedAt: timestamp('used_at', { withTimezone: true }),
    createdAt: createdAt(),
  },
  (t) => ({
    challengeHashKey: uniqueIndex('passkey_challenges_hash_key').on(t.challengeHash),
    expiresAtIdx: index('passkey_challenges_expires_at_idx').on(t.expiresAt),
  }),
);

export const refreshTokens = pgTable(
  'refresh_tokens',
  {
    id: id(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    jti: varchar('jti', { length: 64 }).notNull(),
    familyId: uuid('family_id').notNull().default(sql`uuidv7()`),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    revokedAt: timestamp('revoked_at', { withTimezone: true }),
    rotationRequestId: uuid('rotation_request_id'),
    replacementJti: varchar('replacement_jti', { length: 64 }),
    rotatedAt: timestamp('rotated_at', { withTimezone: true }),
    createdAt: createdAt(),
    /** PG18 virtual generated column — handy for query filters. */
    isActive: boolean('is_active').generatedAlwaysAs(sql`(revoked_at is null)`),
  },
  (t) => ({
    jtiKey: uniqueIndex('refresh_tokens_jti_key').on(t.jti),
    userIdx: index('refresh_tokens_user_idx').on(t.userId),
    familyIdx: index('refresh_tokens_family_idx').on(t.familyId),
    expiresAtIdx: index('refresh_tokens_expires_at_idx').on(t.expiresAt),
  }),
);

export const passwordResetTokens = pgTable(
  'password_reset_tokens',
  {
    id: id(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    tokenHash: text('token_hash').notNull(),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    usedAt: timestamp('used_at', { withTimezone: true }),
    createdAt: createdAt(),
  },
  (t) => ({
    tokenHashKey: uniqueIndex('password_reset_tokens_hash_key').on(t.tokenHash),
    userIdx: index('password_reset_tokens_user_idx').on(t.userId),
  }),
);

/** Durable, multi-instance fixed-window counters for public auth work. */
export const authRateLimits = pgTable(
  'auth_rate_limits',
  {
    scope: varchar('scope', { length: 32 }).notNull(),
    key: varchar('key', { length: 128 }).notNull(),
    windowStartedAt: timestamp('window_started_at', { withTimezone: true }).notNull(),
    attempts: integer('attempts').notNull(),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
  },
  (t) => ({
    primary: primaryKey({ columns: [t.scope, t.key] }),
    expiresAtIdx: index('auth_rate_limits_expires_at_idx').on(t.expiresAt),
  }),
);

export const apiKeys = pgTable(
  'api_keys',
  {
    id: id(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    name: varchar('name', { length: 80 }).notNull(),
    keyHash: varchar('key_hash', { length: 64 }).notNull(),
    lastUsedAt: timestamp('last_used_at', { withTimezone: true }),
    revokedAt: timestamp('revoked_at', { withTimezone: true }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
    isActive: boolean('is_active').generatedAlwaysAs(sql`(revoked_at is null)`),
  },
  (t) => ({
    keyHashKey: uniqueIndex('api_keys_key_hash_key').on(t.keyHash),
    userIdx: index('api_keys_user_idx').on(t.userId),
  }),
);

// ---------- delegated OAuth ----------

export const oauthClients = pgTable(
  'oauth_clients',
  {
    id: id(),
    clientId: text('client_id').notNull(),
    name: varchar('name', { length: 120 }).notNull(),
    redirectUris: text('redirect_uris').array().notNull(),
    allowedScopes: text('allowed_scopes').array().notNull(),
    registrationMethod: varchar('registration_method', { length: 20 })
      .$type<'configured' | 'cimd' | 'dynamic'>()
      .notNull()
      .default('configured'),
    metadataExpiresAt: timestamp('metadata_expires_at', { withTimezone: true }),
    disabledAt: timestamp('disabled_at', { withTimezone: true }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => ({ clientIdKey: uniqueIndex('oauth_clients_client_id_key').on(t.clientId) }),
);

export const oauthGrants = pgTable(
  'oauth_grants',
  {
    id: id(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    clientId: uuid('client_id')
      .notNull()
      .references(() => oauthClients.id, { onDelete: 'cascade' }),
    scopes: text('scopes').array().notNull(),
    resource: text('resource').notNull(),
    authVersion: integer('auth_version').notNull(),
    lastUsedAt: timestamp('last_used_at', { withTimezone: true }),
    revokedAt: timestamp('revoked_at', { withTimezone: true }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => ({
    userIdx: index('oauth_grants_user_idx').on(t.userId),
    clientIdx: index('oauth_grants_client_idx').on(t.clientId),
  }),
);

export const oauthAuthorizationRequests = pgTable(
  'oauth_authorization_requests',
  {
    id: id(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    clientId: uuid('client_id')
      .notNull()
      .references(() => oauthClients.id, { onDelete: 'cascade' }),
    csrfHash: varchar('csrf_hash', { length: 64 }).notNull(),
    requestHash: varchar('request_hash', { length: 64 }).notNull(),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    usedAt: timestamp('used_at', { withTimezone: true }),
    createdAt: createdAt(),
  },
  (t) => ({ csrfKey: uniqueIndex('oauth_authorization_requests_csrf_key').on(t.csrfHash) }),
);

export const oauthAuthorizationCodes = pgTable(
  'oauth_authorization_codes',
  {
    id: id(),
    grantId: uuid('grant_id')
      .notNull()
      .references(() => oauthGrants.id, { onDelete: 'cascade' }),
    codeHash: varchar('code_hash', { length: 64 }).notNull(),
    redirectUri: text('redirect_uri').notNull(),
    codeChallenge: varchar('code_challenge', { length: 128 }).notNull(),
    scopes: text('scopes').array().notNull(),
    resource: text('resource').notNull(),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    usedAt: timestamp('used_at', { withTimezone: true }),
    createdAt: createdAt(),
  },
  (t) => ({ codeKey: uniqueIndex('oauth_authorization_codes_code_key').on(t.codeHash) }),
);

export const oauthAccessTokens = pgTable(
  'oauth_access_tokens',
  {
    id: id(),
    grantId: uuid('grant_id')
      .notNull()
      .references(() => oauthGrants.id, { onDelete: 'cascade' }),
    tokenHash: varchar('token_hash', { length: 64 }).notNull(),
    scopes: text('scopes').array().notNull(),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    revokedAt: timestamp('revoked_at', { withTimezone: true }),
    createdAt: createdAt(),
  },
  (t) => ({ tokenKey: uniqueIndex('oauth_access_tokens_token_key').on(t.tokenHash) }),
);

export const oauthRefreshTokens = pgTable(
  'oauth_refresh_tokens',
  {
    id: id(),
    grantId: uuid('grant_id')
      .notNull()
      .references(() => oauthGrants.id, { onDelete: 'cascade' }),
    tokenHash: varchar('token_hash', { length: 64 }).notNull(),
    familyId: uuid('family_id').notNull().default(sql`uuidv7()`),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    consumedAt: timestamp('consumed_at', { withTimezone: true }),
    revokedAt: timestamp('revoked_at', { withTimezone: true }),
    rotationRequestId: varchar('rotation_request_id', { length: 200 }),
    replacementTokenHash: varchar('replacement_token_hash', { length: 64 }),
    createdAt: createdAt(),
  },
  (t) => ({
    tokenKey: uniqueIndex('oauth_refresh_tokens_token_key').on(t.tokenHash),
    familyIdx: index('oauth_refresh_tokens_family_idx').on(t.familyId),
  }),
);

export const mutationIdempotency = pgTable(
  'mutation_idempotency',
  {
    id: id(),
    actorUserId: uuid('actor_user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    clientKey: varchar('client_key', { length: 200 }).notNull(),
    operationKey: varchar('operation_key', { length: 300 }).notNull(),
    idempotencyKey: varchar('idempotency_key', { length: 200 }).notNull(),
    inputHash: varchar('input_hash', { length: 64 }).notNull(),
    permissionHash: varchar('permission_hash', { length: 64 }).notNull(),
    responseStatus: integer('response_status'),
    responseContentType: varchar('response_content_type', { length: 200 }),
    responseBody: text('response_body'),
    completedAt: timestamp('completed_at', { withTimezone: true }),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    createdAt: createdAt(),
  },
  (t) => ({
    key: uniqueIndex('mutation_idempotency_key').on(
      t.actorUserId,
      t.clientKey,
      t.operationKey,
      t.idempotencyKey,
    ),
    expiryIdx: index('mutation_idempotency_expiry_idx').on(t.expiresAt),
  }),
);

// ---------- campaigns ----------

export const campaigns = pgTable(
  'campaigns',
  {
    id: id(),
    name: varchar('name', { length: 120 }).notNull(),
    description: text('description'),
    coverAssetId: uuid('cover_asset_id'),
    ownerId: uuid('owner_id')
      .notNull()
      .references(() => users.id, { onDelete: 'restrict' }),
    pointTarget: integer('point_target'),
    disadvantageCap: integer('disadvantage_cap'),
    quirkCap: integer('quirk_cap').default(5),
    houseRules: jsonb('house_rules')
      .$type<CampaignHouseRules>()
      .notNull()
      .default(sql`'{"protectNaturalDr":true}'::jsonb`),
    /** Ambient mana level (Basic Set p. 235); folded into spell math. */
    manaLevel: varchar('mana_level', {
      length: 12,
      enum: ['none', 'low', 'normal', 'high', 'very_high'],
    })
      .notNull()
      .default('normal'),
    /** Campaign-wide tech level (Basic Set p. 513); characters no longer set their own. */
    techLevel: smallint('tech_level'),
    enforceLegalityClass: boolean('enforce_legality_class').notNull().default(true),
    /** Enforce purchased DX/IQ/HT and Will/Per caps from Basic Set pp. B14-B16. */
    enforceAttributeCaps: boolean('enforce_attribute_caps').notNull().default(true),
    /**
     * When false, non-owner members fetching `/characters/{id}` get the
     * minimal "readily apparent" view (race / height / weight / age /
     * appearance / TL) instead of the full sheet. Owner and the author
     * always see the full sheet.  Defaults to true so existing campaigns
     * keep their previous behaviour.
     */
    shareCharacterSheets: boolean('share_character_sheets').notNull().default(true),
    /** Owner/manager edits of member-owned character sheets; opt-in. */
    allowGmCharacterEditing: boolean('allow_gm_character_editing').notNull().default(false),
    /** Authoritative handling of unmet structured skill prerequisites. */
    skillPrerequisitePolicy: varchar('skill_prerequisite_policy', {
      length: 8,
      enum: ['block', 'warn'],
    })
      .notNull()
      .default('block'),
    experimentalTurnTracker: boolean('experimental_turn_tracker').notNull().default(false),
    experimentalActiveEffects: boolean('experimental_active_effects').notNull().default(false),
    /** Recycle bin: set while the campaign awaits restore or its 30-day purge. */
    deletedAt: timestamp('deleted_at', { withTimezone: true }),
    deletedBy: uuid('deleted_by').references(() => users.id, { onDelete: 'set null' }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
    revision: revision(),
  },
  (t) => ({
    ownerIdx: index('campaigns_owner_idx').on(t.ownerId),
    deletedAtIdx: index('campaigns_deleted_at_idx')
      .on(t.deletedAt)
      .where(sql`deleted_at is not null`),
  }),
);

/** Internal development-tool progress; never exposed through player APIs/sync. */
export const demoSeedUpdates = pgTable(
  'demo_seed_updates',
  {
    campaignId: uuid('campaign_id')
      .notNull()
      .references(() => campaigns.id, { onDelete: 'cascade' }),
    seed: text('seed').notNull(),
    version: integer('version').notNull(),
    appliedAt: timestamp('applied_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => ({ key: primaryKey({ columns: [t.campaignId, t.seed, t.version] }) }),
);

/** Singleton pointer to the provisioned read-only preview campaign. */
export const previewCampaign = pgTable('preview_campaign', {
  singleton: boolean('singleton').primaryKey().default(true),
  campaignId: uuid('campaign_id')
    .notNull()
    .references(() => campaigns.id, { onDelete: 'cascade' }),
  guestUserId: uuid('guest_user_id')
    .notNull()
    .references(() => users.id, { onDelete: 'cascade' }),
  contentVersion: text('content_version').notNull(),
  provisionedAt: timestamp('provisioned_at', { withTimezone: true }).notNull().defaultNow(),
});

export const campaignMemberships = pgTable(
  'campaign_memberships',
  {
    id: id(),
    campaignId: uuid('campaign_id')
      .notNull()
      .references(() => campaigns.id, { onDelete: 'cascade' }),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    role: campaignRoleEnum('role').notNull(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
    revision: revision(),
  },
  (t) => ({
    membershipKey: uniqueIndex('campaign_memberships_campaign_user_key').on(t.campaignId, t.userId),
    userCampaignIdx: index('campaign_memberships_user_campaign_idx').on(t.userId, t.campaignId),
  }),
);

// Generic per-user notifications. The discriminator is `type`; the payload
// shape is owned by whoever emits the row.  See NOTIFICATION_TYPES below
// for the values currently in use.
export const NOTIFICATION_TYPE_CAMPAIGN_INVITATION = 'campaign_invitation' as const;

export const notifications = pgTable(
  'notifications',
  {
    id: id(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    type: varchar('type', { length: 40 }).notNull(),
    /** Shape depends on `type`; per-type payload schemas live in
     * src/shared/schemas/notification.ts (e.g.
     * `campaignInvitationNotificationPayload` for 'campaign_invitation'). */
    payload: jsonb('payload').$type<Record<string, unknown>>().notNull().default({}),
    relatedId: uuid('related_id'),
    groupKey: text('group_key'),
    readAt: timestamp('read_at', { withTimezone: true }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => ({
    userIdx: index('notifications_user_idx').on(t.userId),
    relatedIdx: index('notifications_related_idx').on(t.relatedId),
    readIdx: index('notifications_read_idx').on(t.readAt),
    groupKey: uniqueIndex('notifications_group_key').on(t.userId, t.groupKey),
  }),
);

export const campaignInvitations = pgTable(
  'campaign_invitations',
  {
    id: id(),
    campaignId: uuid('campaign_id')
      .notNull()
      .references(() => campaigns.id, { onDelete: 'cascade' }),
    inviterId: uuid('inviter_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    inviteeId: uuid('invitee_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    role: campaignRoleEnum('role').notNull(),
    status: campaignInvitationStatusEnum('status').notNull().default('pending'),
    decidedAt: timestamp('decided_at', { withTimezone: true }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
    revision: revision(),
  },
  (t) => ({
    campaignIdx: index('campaign_invitations_campaign_idx').on(t.campaignId),
    inviteeIdx: index('campaign_invitations_invitee_idx').on(t.inviteeId),
    statusIdx: index('campaign_invitations_status_idx').on(t.status),
  }),
);

// ---------- characters ----------

export const characters = pgTable(
  'characters',
  {
    id: id(),
    ownerId: uuid('owner_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    campaignId: uuid('campaign_id').references(() => campaigns.id, { onDelete: 'set null' }),
    maneuverAssignment: integer('maneuver_assignment').notNull().default(0),

    name: varchar('name', { length: 120 }).notNull(),
    height: varchar('height', { length: 40 }),
    weight: varchar('weight', { length: 40 }),
    age: integer('age'),
    /** Free-form birthdate text (migration 0029). Non-mechanical metadata. */
    birthdate: varchar('birthdate', { length: 40 }),
    appearance: text('appearance'),
    portraitAssetId: uuid('portrait_asset_id'),

    st: smallint('st').notNull().default(10),
    dx: smallint('dx').notNull().default(10),
    iq: smallint('iq').notNull().default(10),
    ht: smallint('ht').notNull().default(10),

    earnedPoints: integer('earned_points').notNull().default(0),
    hpMod: smallint('hp_mod').notNull().default(0),
    willMod: smallint('will_mod').notNull().default(0),
    perMod: smallint('per_mod').notNull().default(0),
    fpMod: smallint('fp_mod').notNull().default(0),
    speedQuarterMod: smallint('speed_quarter_mod').notNull().default(0),
    moveMod: smallint('move_mod').notNull().default(0),

    /** Named/manual temporary-buff list; each entry is a bundle of
     * per-axis modifiers. Validated by `tempEffectsField`
     * (src/shared/schemas/character.ts) -- see docs/specs/json-fields.md.
     * Replaces the ten `temp_*` scalar columns (see migration 0017). */
    tempEffects: jsonb('temp_effects').$type<TempEffect[]>().notNull().default([]),
    /** Validated by activeEffectsField. */
    race: jsonb('race')
      .$type<CharacterRace>()
      .notNull()
      .default(
        sql`'{"selection":{"raceId":null,"variantKey":null,"lensIds":[],"formKey":null},"snapshot":null}'::jsonb`,
      ),
    activeEffects: jsonb('active_effects')
      .$type<ActiveEffectInstance[]>()
      .notNull()
      .default(sql`'[]'::jsonb`),

    /** Warning codes the owner dismissed; validated by
     * `dismissedWarningsField` (src/shared/schemas/character.ts). */
    dismissedWarnings: jsonb('dismissed_warnings').$type<string[]>().notNull().default([]),

    /**
     * Subset of trait/skill effect `conditionGroup` values that are currently
     * "on" for this character.  Effects with a conditionGroup are inactive
     * until the user toggles their group ON via /characters/{id}/conditions.
     * See src/shared/schemas/effects.ts.
     */
    activeConditionGroups: jsonb('active_condition_groups').$type<string[]>().notNull().default([]),

    /** Latest loadout switch: Last Equipped, the active loadout and the
     * switch's undo journal. Validated by `equipmentSwitch`
     * (src/shared/schemas/loadout.ts); null before the first switch. */
    lastEquipmentSwitch: jsonb('last_equipment_switch').$type<EquipmentSwitch | null>(),

    /** Recycle bin: set while the character awaits restore or its 30-day purge. */
    deletedAt: timestamp('deleted_at', { withTimezone: true }),
    deletedBy: uuid('deleted_by').references(() => users.id, { onDelete: 'set null' }),
    /** Campaign the character was detached from when that campaign was binned.
     * Soft reference (no FK): purging the campaign must not rewrite characters. */
    recycledFromCampaignId: uuid('recycled_from_campaign_id'),

    createdAt: createdAt(),
    updatedAt: updatedAt(),
    revision: revision(),
  },
  (t) => ({
    deletedAtIdx: index('characters_deleted_at_idx')
      .on(t.deletedAt)
      .where(sql`deleted_at is not null`),
    recycledFromCampaignIdx: index('characters_recycled_from_campaign_idx')
      .on(t.recycledFromCampaignId)
      .where(sql`recycled_from_campaign_id is not null`),
    ownerIdx: index('characters_owner_idx').on(t.ownerId),
    ownerRevisionIdx: index('characters_owner_revision_idx').on(t.ownerId, t.revision),
    campaignIdx: index('characters_campaign_idx').on(t.campaignId),
  }),
);

// Bearer credentials: deliberately not revisioned, synced, or in entity history.
export const characterShares = pgTable(
  'character_shares',
  {
    id: uuid('id').primaryKey().default(sql`gen_random_uuid()`),
    characterId: uuid('character_id')
      .notNull()
      .references(() => characters.id, { onDelete: 'cascade' }),
    createdAt: createdAt(),
    revokedAt: timestamp('revoked_at', { withTimezone: true }),
  },
  (t) => ({
    characterIdx: index('character_shares_character_idx').on(t.characterId),
  }),
);

// ---------- character traits / skills / inventory / combat ----------

export const characterTraits = pgTable(
  'character_traits',
  {
    pricingResolution: jsonb('pricing_resolution').$type<PricingResolution>(),
    id: id(),
    characterId: uuid('character_id')
      .notNull()
      .references(() => characters.id, { onDelete: 'cascade' }),
    kind: traitKindEnum('kind').notNull(),
    name: varchar('name', { length: 160 }).notNull(),
    points: integer('points').notNull().default(0),
    level: smallint('level'),
    /** Selected variant from libraryTrait.variants[].name; null = base form. */
    variantName: varchar('variant_name', { length: 80 }),
    notes: text('notes'),
    /** Validated by `traitModifier` (src/shared/schemas/trait.ts). */
    modifiers: jsonb('modifiers').$type<TraitModifier[]>().notNull().default([]),
    libraryTraitId: uuid('library_trait_id'),
    libraryMechanics: jsonb('library_mechanics').$type<LibraryMechanics>(),
    /** User-authored mechanics; validated by traitEffect in trait create/update. */
    customEffects: jsonb('custom_effects').$type<TraitEffect[]>().notNull().default([]),
    /** Campaign-required disadvantages are not counted toward the limit (B11). */
    disadvantageLimitExempt: boolean('disadvantage_limit_exempt').notNull().default(false),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
    revision: revision(),
  },
  (t) => ({
    characterIdx: index('character_traits_character_idx').on(t.characterId),
    characterRevisionIdx: index('character_traits_character_revision_idx').on(
      t.characterId,
      t.revision,
    ),
    libraryIdx: index('character_traits_library_idx').on(t.libraryTraitId),
  }),
);

export const characterSkills = pgTable(
  'character_skills',
  {
    id: id(),
    characterId: uuid('character_id')
      .notNull()
      .references(() => characters.id, { onDelete: 'cascade' }),
    name: varchar('name', { length: 160 }).notNull(),
    attribute: skillAttributeEnum('attribute').notNull(),
    difficulty: skillDifficultyEnum('difficulty').notNull(),
    points: integer('points').notNull().default(1),
    techLevel: smallint('tech_level'),
    specialization: varchar('specialization', { length: 160 }),
    notes: text('notes'),
    librarySkillId: uuid('library_skill_id'),
    libraryMechanics: jsonb('library_mechanics').$type<LibraryMechanics>(),
    /** skillDefaults in shared/schemas/skill.ts. */
    defaults: jsonb('defaults').$type<import('../../shared/schemas/skill.ts').SkillDefaults>(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
    revision: revision(),
  },
  (t) => ({
    characterIdx: index('character_skills_character_idx').on(t.characterId),
    characterRevisionIdx: index('character_skills_character_revision_idx').on(
      t.characterId,
      t.revision,
    ),
    libraryIdx: index('character_skills_library_idx').on(t.librarySkillId),
  }),
);

/**
 * Languages the character speaks / reads.  Kept out of `character_traits`
 * (where `kind='language'` used to live) so the fluency pair is a real
 * pair of columns and the point ledger can bill languages to their own
 * bucket instead of inflating advantages.  See migration 0026.
 */
export const characterLanguages = pgTable(
  'character_languages',
  {
    id: id(),
    characterId: uuid('character_id')
      .notNull()
      .references(() => characters.id, { onDelete: 'cascade' }),
    name: varchar('name', { length: 160 }).notNull(),
    /** FluencyLevel (src/shared/schemas/language.ts). */
    spokenFluency: varchar('spoken_fluency', { length: 20, enum: FLUENCY_LEVELS })
      .notNull()
      .default('none'),
    writtenFluency: varchar('written_fluency', { length: 20, enum: FLUENCY_LEVELS })
      .notNull()
      .default('none'),
    points: integer('points').notNull().default(0),
    notes: text('notes'),
    libraryLanguageId: uuid('library_language_id'),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
    revision: revision(),
  },
  (t) => ({
    characterIdx: index('character_languages_character_idx').on(t.characterId),
    characterRevisionIdx: index('character_languages_character_revision_idx').on(
      t.characterId,
      t.revision,
    ),
  }),
);

/**
 * Techniques the character has bought up from a default skill (Martial
 * Arts p. 87).  `default_skill_name` is a name rather than a skill id
 * because the same technique definition is shared through
 * campaign_library_techniques; see src/shared/domain/techniqueCalc.ts
 * for the resolution and level math.  See migration 0027.
 */
export const characterTechniques = pgTable(
  'character_techniques',
  {
    id: id(),
    characterId: uuid('character_id')
      .notNull()
      .references(() => characters.id, { onDelete: 'cascade' }),
    name: varchar('name', { length: 160 }).notNull(),
    defaultSkillName: varchar('default_skill_name', { length: 160 }).notNull(),
    /** TechniqueDifficulty (src/shared/schemas/technique.ts). */
    difficulty: varchar('difficulty', { length: 2, enum: TECHNIQUE_DIFFICULTIES })
      .notNull()
      .default('A'),
    points: integer('points').notNull().default(0),
    /** Penalty of the technique's default line below its governing skill; 0 = full skill. */
    defaultModifier: smallint('default_modifier').notNull().default(0),
    /** Cap on the bonus above the default skill; null = uncapped. */
    maxLevel: smallint('max_level'),
    notes: text('notes'),
    libraryTechniqueId: uuid('library_technique_id'),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
    revision: revision(),
  },
  (t) => ({
    characterIdx: index('character_techniques_character_idx').on(t.characterId),
    characterRevisionIdx: index('character_techniques_character_revision_idx').on(
      t.characterId,
      t.revision,
    ),
  }),
);

export const inventoryItems = pgTable(
  'inventory_items',
  {
    pricingResolution: jsonb('pricing_resolution').$type<PricingResolution>(),
    id: id(),
    characterId: uuid('character_id')
      .notNull()
      .references(() => characters.id, { onDelete: 'cascade' }),
    name: varchar('name', { length: 160 }).notNull(),
    quantity: integer('quantity').notNull().default(1),
    weightLbs: numeric('weight_lbs').notNull().default('0'),
    cost: numeric('cost').notNull().default('0'),
    techLevel: jsonb('tech_level').$type<ItemTechLevel>(),
    superscience: boolean('superscience').notNull().default(false),
    legalityClass: smallint('legality_class'),
    notes: text('notes'),
    /** Self-references inventory_items.id; FK added by migration (see 0001). */
    parentId: uuid('parent_id'),
    externalLocation: varchar('external_location', { length: 160 }),
    worn: boolean('worn').notNull().default(false),
    equipped: boolean('equipped').notNull().default(false),
    isContainer: boolean('is_container').notNull().default(false),
    hideawayCapacityLbs: numeric('hideaway_capacity_lbs', { precision: 10, scale: 2 })
      .notNull()
      .default('0'),
    weightReductionPercent: smallint('weight_reduction_percent').notNull().default(0),
    isArmor: boolean('is_armor').notNull().default(false),
    /** Validated by `armorData` (src/shared/schemas/inventory.ts).  Null = not armor. */
    armor: jsonb('armor').$type<ArmorData>(),
    /** Validated by `weaponData` (src/shared/schemas/inventory.ts).  Null = not a weapon. */
    weaponData: jsonb('weapon_data').$type<WeaponData>(),
    /** Powerstone metadata (max/current charge), validated by
     * `powerstoneData` (src/shared/schemas/inventory.ts).  Null = not a powerstone. */
    powerstoneData: jsonb('powerstone_data').$type<PowerstoneData>(),
    /** Magic-item metadata (linked spell, mode, energy cost), validated by
     * `magicItemData` (src/shared/schemas/inventory.ts).  Null = mundane item. */
    magicItemData: jsonb('magic_item_data').$type<MagicItemData>(),
    /** Enchantment list (multi-enchant items), validated by `enchantmentRef`
     * (src/shared/schemas/inventory.ts).  Empty = unenchanted. */
    enchantments: jsonb('enchantments').$type<EnchantmentRef[]>().notNull().default([]),
    libraryItemId: uuid('library_item_id'),
    /** Remainder split off this stack source row by a loadout switch (0080);
     * FK `ON DELETE SET NULL` added by migration. */
    splitFromId: uuid('split_from_id'),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
    revision: revision(),
  },
  (t) => ({
    characterIdx: index('inventory_items_character_idx').on(t.characterId),
    characterRevisionIdx: index('inventory_items_character_revision_idx').on(
      t.characterId,
      t.revision,
    ),
    parentIdx: index('inventory_items_parent_idx').on(t.parentId),
    legalityClassCheck: check(
      'inventory_items_legality_class_check',
      sql`${t.legalityClass} BETWEEN 0 AND 4`,
    ),
  }),
);

/** Named equipment loadouts (migrations 0073, 0079, 0080). */
export const characterLoadouts = pgTable(
  'character_loadouts',
  {
    id: id(),
    characterId: uuid('character_id')
      .notNull()
      .references(() => characters.id, { onDelete: 'cascade' }),
    name: varchar('name', { length: 80 }).notNull(),
    mode: text('mode').$type<LoadoutMode>().notNull().default('complete'),
    /** Validated by `loadoutItemIds` (src/shared/schemas/loadout.ts). */
    itemIds: jsonb('item_ids').$type<LoadoutEntry[]>().notNull().default([]),
    /** Validated by `loadoutIncludes` (src/shared/schemas/loadout.ts). */
    includedLoadoutIds: jsonb('included_loadout_ids').$type<string[]>().notNull().default([]),
    sortOrder: doublePrecision('sort_order').notNull().default(0),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
    revision: revision(),
  },
  (t) => ({
    characterIdx: index('character_loadouts_character_idx').on(t.characterId),
    characterRevisionIdx: index('character_loadouts_character_revision_idx').on(
      t.characterId,
      t.revision,
    ),
  }),
);

/**
 * Spells the character knows.  Mechanically a spell is an IQ/Hard skill,
 * but tracking it in its own table keeps spell-specific fields (college,
 * energy cost, casting time) out of the regular skill row and lets the
 * client surface a Magic panel without filtering.
 *
 * Effective skill level adds the caster's Magery level on top of the
 * usual IQ/H formula -- see `src/shared/domain/spellCalc.ts`.
 */
export const characterSpells = pgTable(
  'character_spells',
  {
    id: id(),
    characterId: uuid('character_id')
      .notNull()
      .references(() => characters.id, { onDelete: 'cascade' }),
    name: varchar('name', { length: 160 }).notNull(),
    college: varchar('college', { length: 80 }),
    spellClasses: text('spell_classes').array().$type<SpellClasses>(),
    resistedBy: text('resisted_by'),
    difficulty: varchar('difficulty', { length: 2, enum: ['H', 'VH'] })
      .notNull()
      .default('H'),
    points: integer('points').notNull().default(1),
    baseEnergyCost: smallint('base_energy_cost').notNull().default(1),
    maintenanceCost: smallint('maintenance_cost'),
    castingTime: varchar('casting_time', { length: 40 }),
    duration: varchar('duration', { length: 40 }),
    prerequisites: text('prerequisites'),
    notes: text('notes'),
    librarySpellId: uuid('library_spell_id'),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
    revision: revision(),
  },
  (t) => ({
    characterIdx: index('character_spells_character_idx').on(t.characterId),
    characterRevisionIdx: index('character_spells_character_revision_idx').on(
      t.characterId,
      t.revision,
    ),
  }),
);

export const combatStates = pgTable(
  'combat_states',
  {
    id: id(),
    characterId: uuid('character_id')
      .notNull()
      .references(() => characters.id, { onDelete: 'cascade' }),
    currentHp: integer('current_hp').notNull().default(10),
    currentFp: integer('current_fp').notNull().default(10),
    /** Condition labels; validated by `combatStateUpdate.conditions`
     * (src/shared/schemas/combat.ts). */
    conditions: jsonb('conditions').$type<string[]>().notNull().default([]),
    maneuver: varchar('maneuver', { length: 80 }),
    maneuverSelection: jsonb('maneuver_selection').$type<ManeuverSelection>(),
    posture: postureEnum('posture').notNull().default('standing'),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
    revision: revision(),
  },
  (t) => ({
    characterKey: uniqueIndex('combat_states_character_key').on(t.characterId),
    maneuverDefinitionIdx: index('combat_states_maneuver_definition_idx')
      .on(
        sql`(${t.maneuverSelection}->>'campaignId')`,
        sql`(${t.maneuverSelection}->>'definitionId')`,
      )
      .where(sql`${t.maneuverSelection}->>'kind' = 'campaign'`),
  }),
);

// ---------- campaign encounters ----------

/** Online-only live-session combat trackers.  Their JSONB fields are typed
 * against the encounter schemas; see docs/specs/json-fields.md. */
export const encounters = pgTable(
  'encounters',
  {
    id: id(),
    campaignId: uuid('campaign_id')
      .notNull()
      .references(() => campaigns.id, { onDelete: 'cascade' }),
    name: varchar('name', { length: 120 }).notNull().default('Encounter'),
    status: encounterStatusEnum('status').notNull().default('active'),
    round: integer('round').notNull().default(1),
    activeCombatantId: uuid('active_combatant_id'),
    /** Incremented on every state mutation; turn advancement uses it with OCC. */
    version: integer('version').notNull().default(1),
    endedAt: timestamp('ended_at', { withTimezone: true }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => ({ campaignIdx: index('encounters_campaign_idx').on(t.campaignId) }),
);

export const encounterCombatants = pgTable(
  'encounter_combatants',
  {
    id: id(),
    encounterId: uuid('encounter_id')
      .notNull()
      .references(() => encounters.id, { onDelete: 'cascade' }),
    kind: encounterCombatantKindEnum('kind').notNull(),
    characterId: uuid('character_id').references(() => characters.id, { onDelete: 'set null' }),
    name: varchar('name', { length: 120 }).notNull(),
    basicSpeed: numeric('basic_speed', { precision: 6, scale: 2 }),
    dx: integer('dx'),
    orderKey: numeric('order_key', { precision: 14, scale: 4 }).notNull().default('10'),
    active: boolean('active').notNull().default(true),
    maxHp: integer('max_hp'),
    currentHp: integer('current_hp'),
    move: integer('move'),
    dodge: integer('dodge'),
    dr: integer('dr'),
    maneuver: varchar('maneuver', { length: 80 }),
    /** Validated by `combatantConditionsField` (schemas/encounter.ts). */
    conditions: jsonb('conditions').$type<CombatantConditionsField>().notNull().default([]),
    hiddenFromPlayers: boolean('hidden_from_players').notNull().default(false),
    notes: text('notes'),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => ({
    encounterIdx: index('encounter_combatants_encounter_idx').on(t.encounterId),
    characterIdx: index('encounter_combatants_character_idx').on(t.characterId),
    pcCharacterKey: uniqueIndex('encounter_combatants_pc_character_key')
      .on(t.encounterId, t.characterId)
      .where(sql`${t.characterId} is not null`),
  }),
);

export const encounterEffects = pgTable(
  'encounter_effects',
  {
    id: id(),
    encounterId: uuid('encounter_id')
      .notNull()
      .references(() => encounters.id, { onDelete: 'cascade' }),
    targetCombatantId: uuid('target_combatant_id')
      .notNull()
      .references(() => encounterCombatants.id, { onDelete: 'cascade' }),
    casterCombatantId: uuid('caster_combatant_id').references(() => encounterCombatants.id, {
      onDelete: 'set null',
    }),
    createdById: uuid('created_by_id')
      .notNull()
      .references(() => users.id, { onDelete: 'restrict' }),
    name: varchar('name', { length: 120 }).notNull(),
    /** Validated by `effectDuration` (schemas/encounter.ts). */
    duration: jsonb('duration').$type<EffectDuration>().notNull(),
    startedAtRound: integer('started_at_round').notNull(),
    maintenanceCost: integer('maintenance_cost'),
    lastMaintainedRound: integer('last_maintained_round'),
    expiryAcknowledgedAtRound: integer('expiry_acknowledged_at_round'),
    linkedCondition: varchar('linked_condition', { length: 80 }),
    linkedTempEffectId: varchar('linked_temp_effect_id', { length: 120 }),
    notes: text('notes'),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => ({
    encounterIdx: index('encounter_effects_encounter_idx').on(t.encounterId),
    targetIdx: index('encounter_effects_target_idx').on(t.targetCombatantId),
  }),
);

// ---------- adventure log ----------

export const adventureLogEntries = pgTable(
  'adventure_log_entries',
  {
    id: id(),
    characterId: uuid('character_id').references(() => characters.id, { onDelete: 'set null' }),
    campaignId: uuid('campaign_id')
      .notNull()
      .references(() => campaigns.id, { onDelete: 'cascade' }),
    authorId: uuid('author_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    sessionDate: date('session_date').notNull(),
    /** Optional session ordinal for cross-referencing ("session 13"). */
    sessionNumber: integer('session_number'),
    title: varchar('title', { length: 200 }).notNull(),
    /** Free-form where-the-session-took-place text. */
    location: varchar('location', { length: 200 }),
    body: text('body').notNull().default(''),
    visibility: visibilityEnum('visibility').notNull().default('campaign'),
    pointsGained: integer('points_gained'),
    /** Validated by `xpAwardsField` (src/shared/schemas/adventureLog.ts). */
    xpAwards: jsonb('xp_awards').$type<XpAward[]>().notNull().default([]),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
    revision: revision(),
  },
  (t) => ({
    campaignIdx: index('adventure_log_campaign_idx').on(t.campaignId),
    characterIdx: index('adventure_log_character_idx').on(t.characterId),
    authorIdx: index('adventure_log_author_idx').on(t.authorId),
  }),
);

// ---------- campaign library ----------
function libraryMetadataColumns() {
  return {
    key: varchar('key', { length: 160 }).notNull().default(''),
    sourceId: uuid('source_id'),
    sourceLocator: varchar('source_locator', { length: 240 }),
    status: varchar('status', { length: 24 })
      .$type<NonNullable<LibraryMetadata['status']>>()
      .notNull()
      .default('complete'),
    role: varchar('role', { length: 24 })
      .$type<NonNullable<LibraryMetadata['role']>>()
      .notNull()
      .default('definition'),
    preferredEdition: boolean('preferred_edition').notNull().default(false),
    restricted: boolean('restricted').notNull().default(false),
    extraction: jsonb('extraction').$type<LibraryMetadata['extraction']>(),
  };
}

export const campaignLibraryTraits = pgTable(
  'campaign_library_traits',
  {
    calculation: jsonb('calculation').$type<CalculationDefinitionV1>(),
    ...libraryMetadataColumns(),
    id: id(),
    campaignId: uuid('campaign_id')
      .notNull()
      .references(() => campaigns.id, { onDelete: 'cascade' }),
    name: varchar('name', { length: 160 }).notNull(),
    kind: traitKindEnum('kind').notNull(),
    basePoints: integer('base_points').notNull().default(0),
    description: text('description'),
    source: varchar('source', { length: 40 }),
    /** Validated by `traitModifier` (src/shared/schemas/trait.ts). */
    availableModifiers: jsonb('available_modifiers').$type<TraitModifier[]>().notNull().default([]),
    /** Validated by `traitEffect` (src/shared/schemas/effects.ts). */
    effects: jsonb('effects').$type<TraitEffect[]>().notNull().default([]),
    /**
     * Per-level cost.  When non-null, the trait is leveled.
     * total points = base_points + level * points_per_level.
     */
    pointsPerLevel: integer('points_per_level'),
    /** Optional level cap. */
    maxLevel: smallint('max_level'),
    /** Named alternative forms (see traitVariant in shared/schemas/trait.ts). */
    variants: jsonb('variants').$type<TraitVariant[]>().notNull().default([]),
    /** Validated by the `tagList` element schema (src/shared/schemas/campaignLibrary.ts). */
    tags: jsonb('tags').$type<string[]>().notNull().default([]),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
    revision: revision(),
  },
  (t) => ({
    sourceBookFk: foreignKey({
      columns: [t.campaignId, t.sourceId],
      foreignColumns: [campaignLibrarySources.campaignId, campaignLibrarySources.id],
    }).onDelete('no action'),
    // Case-insensitive natural key -- matches the YAML import loop's
    // `keyOf` (kind::lower(name)); see migration 0021.
    naturalKey: uniqueIndex('campaign_library_traits_key').on(
      t.campaignId,
      t.kind,
      sql`lower(coalesce(nullif(${t.key}, ''), ${t.name}))`,
      sql`coalesce(${t.sourceId}::text, '')`,
    ),
    campaignRevisionIdx: index('campaign_library_traits_campaign_revision_idx').on(
      t.campaignId,
      t.revision,
    ),
  }),
);

export const campaignLibrarySkills = pgTable(
  'campaign_library_skills',
  {
    ...libraryMetadataColumns(),
    id: id(),
    campaignId: uuid('campaign_id')
      .notNull()
      .references(() => campaigns.id, { onDelete: 'cascade' }),
    name: varchar('name', { length: 160 }).notNull(),
    attribute: skillAttributeEnum('attribute').notNull(),
    difficulty: skillDifficultyEnum('difficulty').notNull(),
    techLevel: smallint('tech_level'),
    techLevelPolicy: jsonb('tech_level_policy')
      .$type<SkillTechLevelPolicy>()
      .notNull()
      .default({ kind: 'not_applicable' }),
    description: text('description'),
    source: varchar('source', { length: 40 }),
    defaultSpecialization: varchar('default_specialization', { length: 160 }),
    /** Validated by librarySkillSpecializationPolicy (campaignLibrary.ts). */
    specializationPolicy: jsonb('specialization_policy')
      .$type<LibrarySkillSpecializationPolicy>()
      .notNull()
      .default({ kind: 'none' }),
    /** skillDefaults in shared/schemas/skill.ts. */
    defaults: jsonb('defaults').$type<import('../../shared/schemas/skill.ts').SkillDefaults>(),
    prerequisites: text('prerequisites'),
    prerequisiteRules: jsonb('prerequisite_rules').$type<SkillPrerequisite>(),
    groups: jsonb('groups').$type<string[]>().notNull().default([]),
    tags: jsonb('tags').$type<string[]>().notNull().default([]),
    /** Validated by skillProcedures at library write boundaries. */
    procedures: jsonb('procedures')
      .$type<SkillProcedures>()
      .notNull()
      .default(sql`'{"modifiers":[],"actions":[],"benefits":[]}'::jsonb`),
    /** Validated by `situationalModifier` (src/shared/schemas/skill.ts). */
    situationalModifiers: jsonb('situational_modifiers')
      .$type<SituationalModifier[]>()
      .notNull()
      .default([]),
    /** Validated by `traitEffect` (src/shared/schemas/effects.ts). */
    effects: jsonb('effects').$type<TraitEffect[]>().notNull().default([]),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
    revision: revision(),
  },
  (t) => ({
    sourceBookFk: foreignKey({
      columns: [t.campaignId, t.sourceId],
      foreignColumns: [campaignLibrarySources.campaignId, campaignLibrarySources.id],
    }).onDelete('no action'),
    // Case-insensitive natural key -- see migration 0021.
    naturalKey: uniqueIndex('campaign_library_skills_key').on(
      t.campaignId,
      sql`lower(coalesce(nullif(${t.key}, ''), ${t.name}))`,
      sql`coalesce(${t.sourceId}::text, '')`,
    ),
    campaignRevisionIdx: index('campaign_library_skills_campaign_revision_idx').on(
      t.campaignId,
      t.revision,
    ),
  }),
);

/**
 * Campaign spell library.  Mirrors the per-character spell shape minus
 * per-character state (points); `character_spells.library_spell_id`
 * points here when a spell was learned from the library.
 */
export const campaignLibrarySpells = pgTable(
  'campaign_library_spells',
  {
    ...libraryMetadataColumns(),
    id: id(),
    campaignId: uuid('campaign_id')
      .notNull()
      .references(() => campaigns.id, { onDelete: 'cascade' }),
    name: varchar('name', { length: 160 }).notNull(),
    college: varchar('college', { length: 80 }),
    spellClasses: text('spell_classes').array().$type<SpellClasses>(),
    resistedBy: text('resisted_by'),
    difficulty: varchar('difficulty', { length: 2, enum: ['H', 'VH'] })
      .notNull()
      .default('H'),
    baseEnergyCost: smallint('base_energy_cost').notNull().default(1),
    maintenanceCost: smallint('maintenance_cost'),
    castingTime: varchar('casting_time', { length: 40 }),
    duration: varchar('duration', { length: 40 }),
    prerequisites: text('prerequisites'),
    description: text('description'),
    source: varchar('source', { length: 40 }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
    revision: revision(),
  },
  (t) => ({
    sourceBookFk: foreignKey({
      columns: [t.campaignId, t.sourceId],
      foreignColumns: [campaignLibrarySources.campaignId, campaignLibrarySources.id],
    }).onDelete('no action'),
    // Case-insensitive natural key -- see migration 0021.
    naturalKey: uniqueIndex('campaign_library_spells_key').on(
      t.campaignId,
      sql`lower(coalesce(nullif(${t.key}, ''), ${t.name}))`,
      sql`coalesce(${t.sourceId}::text, '')`,
    ),
    campaignRevisionIdx: index('campaign_library_spells_campaign_revision_idx').on(
      t.campaignId,
      t.revision,
    ),
  }),
);

/**
 * Campaign language library.  Mirrors the per-character language shape
 * minus the per-character state (fluency, points);
 * `character_languages.library_language_id` points here when a language
 * was copied from the library.
 */
export const campaignLibraryLanguages = pgTable(
  'campaign_library_languages',
  {
    ...libraryMetadataColumns(),
    id: id(),
    campaignId: uuid('campaign_id')
      .notNull()
      .references(() => campaigns.id, { onDelete: 'cascade' }),
    name: varchar('name', { length: 160 }).notNull(),
    description: text('description'),
    source: varchar('source', { length: 40 }),
    isSignLanguage: boolean('is_sign_language').notNull().default(false),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
    revision: revision(),
  },
  (t) => ({
    sourceBookFk: foreignKey({
      columns: [t.campaignId, t.sourceId],
      foreignColumns: [campaignLibrarySources.campaignId, campaignLibrarySources.id],
    }).onDelete('no action'),
    // Case-insensitive natural key -- see migration 0026.
    naturalKey: uniqueIndex('campaign_library_languages_key').on(
      t.campaignId,
      sql`lower(coalesce(nullif(${t.key}, ''), ${t.name}))`,
      sql`coalesce(${t.sourceId}::text, '')`,
    ),
    campaignRevisionIdx: index('campaign_library_languages_campaign_revision_idx').on(
      t.campaignId,
      t.revision,
    ),
  }),
);

/**
 * Campaign technique library.  Mirrors the per-character technique shape
 * minus the per-character state (points);
 * `character_techniques.library_technique_id` points here when a
 * technique was copied from the library.
 */
export const campaignLibraryTechniques = pgTable(
  'campaign_library_techniques',
  {
    ...libraryMetadataColumns(),
    id: id(),
    campaignId: uuid('campaign_id')
      .notNull()
      .references(() => campaigns.id, { onDelete: 'cascade' }),
    name: varchar('name', { length: 160 }).notNull(),
    defaultSkillName: varchar('default_skill_name', { length: 160 }).notNull(),
    difficulty: varchar('difficulty', { length: 2, enum: TECHNIQUE_DIFFICULTIES })
      .notNull()
      .default('A'),
    maxLevel: smallint('max_level'),
    /** Penalty of the technique's default line below its governing skill; 0 = full skill. */
    defaultModifier: smallint('default_modifier').notNull().default(0),
    description: text('description'),
    source: varchar('source', { length: 40 }),
    prereq: text('prereq'),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
    revision: revision(),
  },
  (t) => ({
    sourceBookFk: foreignKey({
      columns: [t.campaignId, t.sourceId],
      foreignColumns: [campaignLibrarySources.campaignId, campaignLibrarySources.id],
    }).onDelete('no action'),
    // Case-insensitive natural key -- see migration 0027.
    naturalKey: uniqueIndex('campaign_library_techniques_key').on(
      t.campaignId,
      sql`lower(coalesce(nullif(${t.key}, ''), ${t.name}))`,
      sql`coalesce(${t.sourceId}::text, '')`,
    ),
    campaignRevisionIdx: index('campaign_library_techniques_campaign_revision_idx').on(
      t.campaignId,
      t.revision,
    ),
  }),
);

/**
 * Martial-arts styles (Martial Arts p. 139): named packages of
 * techniques, perks, and skills.  Campaign-library-only -- a character
 * adopts a style by adding its constituent pieces individually.
 */
export const campaignLibraryStyles = pgTable(
  'campaign_library_styles',
  {
    ...libraryMetadataColumns(),
    id: id(),
    campaignId: uuid('campaign_id')
      .notNull()
      .references(() => campaigns.id, { onDelete: 'cascade' }),
    name: varchar('name', { length: 160 }).notNull(),
    description: text('description'),
    source: varchar('source', { length: 40 }),
    /** Validated by `styleTechniqueRef[]` (src/shared/schemas/campaignLibrary.ts). */
    techniques: jsonb('techniques').$type<StyleTechniqueRef[]>().notNull().default([]),
    /** Validated by `styleNameList` (src/shared/schemas/campaignLibrary.ts). */
    perks: jsonb('perks').$type<string[]>().notNull().default([]),
    /** Validated by `styleNameList` (src/shared/schemas/campaignLibrary.ts). */
    skills: jsonb('skills').$type<string[]>().notNull().default([]),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
    revision: revision(),
  },
  (t) => ({
    sourceBookFk: foreignKey({
      columns: [t.campaignId, t.sourceId],
      foreignColumns: [campaignLibrarySources.campaignId, campaignLibrarySources.id],
    }).onDelete('no action'),
    // Case-insensitive natural key -- see migration 0027.
    naturalKey: uniqueIndex('campaign_library_styles_key').on(
      t.campaignId,
      sql`lower(coalesce(nullif(${t.key}, ''), ${t.name}))`,
      sql`coalesce(${t.sourceId}::text, '')`,
    ),
    campaignRevisionIdx: index('campaign_library_styles_campaign_revision_idx').on(
      t.campaignId,
      t.revision,
    ),
  }),
);

export const campaignLibraryEnchantments = pgTable(
  'campaign_library_enchantments',
  {
    ...libraryMetadataColumns(),
    id: id(),
    campaignId: uuid('campaign_id')
      .notNull()
      .references(() => campaigns.id, { onDelete: 'cascade' }),
    name: varchar('name', { length: 160 }).notNull(),
    description: text('description'),
    source: varchar('source', { length: 40 }),
    tags: jsonb('tags').$type<string[]>().notNull().default([]),
    applicability: varchar('applicability', {
      length: 16,
      enum: ['weapon', 'armor', 'shield', 'any'],
    })
      .$type<EnchantmentApplicability>()
      .notNull()
      .default('any'),
    effects: jsonb('effects').$type<EnchantmentEffect[]>().notNull().default([]),
    levels: jsonb('levels').$type<EnchantmentLevel[]>().notNull().default([]),
    stackingPolicy: jsonb('stacking_policy')
      .$type<EnchantmentStackingPolicy>()
      .notNull()
      .default({ kind: 'stack' }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
    revision: revision(),
  },
  (t) => ({
    sourceBookFk: foreignKey({
      columns: [t.campaignId, t.sourceId],
      foreignColumns: [campaignLibrarySources.campaignId, campaignLibrarySources.id],
    }).onDelete('no action'),
    naturalKey: uniqueIndex('campaign_library_enchantments_key').on(
      t.campaignId,
      sql`lower(coalesce(nullif(${t.key}, ''), ${t.name}))`,
      sql`coalesce(${t.sourceId}::text, '')`,
    ),
    campaignRevisionIdx: index('campaign_library_enchantments_campaign_revision_idx').on(
      t.campaignId,
      t.revision,
    ),
  }),
);

export const campaignLibraryItems = pgTable(
  'campaign_library_items',
  {
    calculation: jsonb('calculation').$type<CalculationDefinitionV1>(),
    ...libraryMetadataColumns(),
    id: id(),
    campaignId: uuid('campaign_id')
      .notNull()
      .references(() => campaigns.id, { onDelete: 'cascade' }),
    name: varchar('name', { length: 160 }).notNull(),
    category: varchar('category', { length: 40 }).notNull().default('general'),
    defaultQuantity: integer('default_quantity').notNull().default(1),
    weightLbs: numeric('weight_lbs').notNull().default('0'),
    cost: numeric('cost').notNull().default('0'),
    techLevel: jsonb('tech_level').$type<ItemTechLevel>(),
    superscience: boolean('superscience').notNull().default(false),
    legalityClass: smallint('legality_class'),
    description: text('description'),
    source: varchar('source', { length: 40 }),
    isArmor: boolean('is_armor').notNull().default(false),
    /** Validated by `armorData` (src/shared/schemas/inventory.ts).  Null = not armor. */
    armor: jsonb('armor').$type<ArmorData>(),
    /** Validated by `weaponData` (src/shared/schemas/inventory.ts).  Null = not a weapon. */
    weaponData: jsonb('weapon_data').$type<WeaponData>(),
    isContainer: boolean('is_container').notNull().default(false),
    hideawayCapacityLbs: numeric('hideaway_capacity_lbs', { precision: 10, scale: 2 })
      .notNull()
      .default('0'),
    weightReductionPercent: smallint('weight_reduction_percent').notNull().default(0),
    /** Validated by `powerstoneData` (src/shared/schemas/inventory.ts).  Null = not a powerstone. */
    powerstoneData: jsonb('powerstone_data').$type<PowerstoneData>(),
    /** Validated by `magicItemData` (src/shared/schemas/inventory.ts).  Null = not a magic item. */
    magicItemData: jsonb('magic_item_data').$type<MagicItemData>(),
    /** Enchantment list carried onto inventory copies, validated by
     * `enchantmentRef` (src/shared/schemas/inventory.ts).  Empty = unenchanted. */
    enchantments: jsonb('enchantments').$type<EnchantmentRef[]>().notNull().default([]),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
    revision: revision(),
  },
  (t) => ({
    sourceBookFk: foreignKey({
      columns: [t.campaignId, t.sourceId],
      foreignColumns: [campaignLibrarySources.campaignId, campaignLibrarySources.id],
    }).onDelete('no action'),
    // Case-insensitive natural key -- see migration 0021.
    naturalKey: uniqueIndex('campaign_library_items_key').on(
      t.campaignId,
      sql`lower(coalesce(nullif(${t.key}, ''), ${t.name}))`,
      sql`coalesce(${t.sourceId}::text, '')`,
    ),
    campaignRevisionIdx: index('campaign_library_items_campaign_revision_idx').on(
      t.campaignId,
      t.revision,
    ),
    legalityClassCheck: check(
      'campaign_library_items_legality_class_check',
      sql`${t.legalityClass} BETWEEN 0 AND 4`,
    ),
  }),
);

// Convenience type aliases for use in services.
export type DbUser = typeof users.$inferSelect;
export type DbCharacter = typeof characters.$inferSelect;
export type DbCharacterTrait = typeof characterTraits.$inferSelect;
export type DbCharacterSkill = typeof characterSkills.$inferSelect;
export type DbCharacterSpell = typeof characterSpells.$inferSelect;
export type DbCharacterLanguage = typeof characterLanguages.$inferSelect;
export type DbCharacterTechnique = typeof characterTechniques.$inferSelect;
export type DbInventoryItem = typeof inventoryItems.$inferSelect;
export type DbCharacterLoadout = typeof characterLoadouts.$inferSelect;
export type DbCombatState = typeof combatStates.$inferSelect;
export type DbEncounter = typeof encounters.$inferSelect;
export type DbEncounterCombatant = typeof encounterCombatants.$inferSelect;
export type DbEncounterEffect = typeof encounterEffects.$inferSelect;
export type DbCampaign = typeof campaigns.$inferSelect;
export type DbCampaignMembership = typeof campaignMemberships.$inferSelect;
export type DbCampaignInvitation = typeof campaignInvitations.$inferSelect;
export type DbNotification = typeof notifications.$inferSelect;
export type DbAdventureLogEntry = typeof adventureLogEntries.$inferSelect;

// ---------- sync tombstones ----------
//
// Records every delete on a syncable table so /sync/cursor can return
// the deletions to clients.  Populated by AFTER DELETE triggers (see
// migration 0004_shared_revision_sequence.sql).  `revision` uses the
// shared `revisions_seq` so it interleaves with live-row revisions in
// the same monotonic per-class order clients consume.

export const entityTombstones = pgTable(
  'entity_tombstones',
  {
    entityClass: text('entity_class').notNull(),
    entityId: uuid('entity_id').notNull(),
    ownerUserId: uuid('owner_user_id').notNull(),
    campaignId: uuid('campaign_id'),
    revision: bigint('revision', { mode: 'number' }).notNull(),
    deletedAt: timestamp('deleted_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => ({
    pk: primaryKey({ columns: [t.entityClass, t.entityId] }),
    ownerRevisionIdx: index('entity_tombstones_owner_revision_idx').on(t.ownerUserId, t.revision),
    campaignRevisionIdx: index('entity_tombstones_campaign_revision_idx').on(
      t.campaignId,
      t.revision,
    ),
  }),
);

// ---------- entity history ----------
//
// Append-only audit log for every syncable entity.  Populated by AFTER
// INSERT/UPDATE/DELETE triggers (see migration 0013_entity_history.sql).
// actor_user_id and batch_id come from transaction-local session settings
// set by withAudit() in src/server/db/auditContext.ts.

export const entityHistory = pgTable(
  'entity_history',
  {
    id: uuid('id').primaryKey().default(sql`uuidv7()`),
    revision: bigint('revision', { mode: 'number' }).notNull(),
    scope: text('scope').notNull(),
    entityClass: text('entity_class').notNull(),
    entityId: uuid('entity_id').notNull(),
    op: text('op').notNull(),
    characterId: uuid('character_id'),
    campaignId: uuid('campaign_id'),
    ownerUserId: uuid('owner_user_id').notNull(),
    actorUserId: uuid('actor_user_id'),
    agentClientId: uuid('agent_client_id').references(() => oauthClients.id, {
      onDelete: 'set null',
    }),
    agentGrantId: uuid('agent_grant_id').references(() => oauthGrants.id, { onDelete: 'set null' }),
    batchId: uuid('batch_id'),
    oldRow: jsonb('old_row'),
    newRow: jsonb('new_row'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => ({
    characterRevisionIdx: index('entity_history_character_revision_idx').on(
      t.characterId,
      t.revision,
    ),
    campaignScopeRevisionIdx: index('entity_history_campaign_scope_revision_idx').on(
      t.campaignId,
      t.scope,
      t.revision,
    ),
    ownerRevisionIdx: index('entity_history_owner_revision_idx').on(t.ownerUserId, t.revision),
    batchIdx: index('entity_history_batch_idx').on(t.batchId),
    deletedManeuverIdx: index('entity_history_deleted_maneuver_idx')
      .on(t.campaignId, t.entityId, t.revision)
      .where(sql`${t.entityClass} = 'campaign_library_maneuver' AND ${t.op} = 'delete'`),
    maneuverDeclarationIdx: index('entity_history_maneuver_declaration_idx')
      .on(t.characterId, sql`(${t.newRow}->'maneuver_selection'->>'declarationId')`)
      .where(sql`${t.entityClass} = 'character_combat'`),
    maneuverTriggerIdx: index('entity_history_maneuver_trigger_idx')
      .on(t.characterId, sql`(${t.newRow}->'maneuver_selection'->'wait'->>'triggerId')`)
      .where(sql`${t.entityClass} = 'character_combat'`),
  }),
);

export type DbEntityHistory = typeof entityHistory.$inferSelect;

/** Campaign active effects; JSON fields validated by activeEffectDefinitionCreate. */
export const campaignLibraryActiveEffects = pgTable(
  'campaign_library_active_effects',
  {
    ...libraryMetadataColumns(),
    id: id(),
    campaignId: uuid('campaign_id')
      .notNull()
      .references(() => campaigns.id, { onDelete: 'cascade' }),
    name: varchar('name', { length: 160 }).notNull(),
    description: text('description'),
    source: varchar('source', { length: 160 }),
    tags: jsonb('tags').$type<ActiveEffectDefinition['tags']>().notNull().default(sql`'[]'::jsonb`),
    effects: jsonb('effects')
      .$type<ActiveEffectDefinition['effects']>()
      .notNull()
      .default(sql`'[]'::jsonb`),
    capabilities: jsonb('capabilities')
      .$type<ActiveEffectDefinition['capabilities']>()
      .notNull()
      .default(sql`'[]'::jsonb`),
    duration: jsonb('duration').$type<ActiveEffectDefinition['duration']>().notNull(),
    stacking: jsonb('stacking').$type<ActiveEffectDefinition['stacking']>().notNull(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
    revision: revision(),
  },
  (t) => ({
    sourceBookFk: foreignKey({
      columns: [t.campaignId, t.sourceId],
      foreignColumns: [campaignLibrarySources.campaignId, campaignLibrarySources.id],
    }).onDelete('no action'),
    naturalKey: uniqueIndex('campaign_library_active_effects_key').on(
      t.campaignId,
      sql`lower(coalesce(nullif(${t.key}, ''), ${t.name}))`,
      sql`coalesce(${t.sourceId}::text, '')`,
    ),
    campaignRevisionIdx: index('campaign_library_active_effects_campaign_revision_idx').on(
      t.campaignId,
      t.revision,
    ),
  }),
);

export const campaignLibrarySources = pgTable(
  'campaign_library_sources',
  {
    id: id(),
    campaignId: uuid('campaign_id')
      .notNull()
      .references(() => campaigns.id, { onDelete: 'cascade' }),
    name: varchar('name', { length: 160 }).notNull(),
    abbreviation: varchar('abbreviation', { length: 40 }).notNull(),
    edition: varchar('edition', { length: 160 }),
    priority: integer('priority').notNull().default(100),
    notes: text('notes'),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
    revision: revision(),
  },
  (t) => ({
    campaignIdKey: uniqueIndex('campaign_library_sources_campaign_id_key').on(t.campaignId, t.id),
    campaignRevisionIdx: index('campaign_library_sources_campaign_revision_idx').on(
      t.campaignId,
      t.revision,
    ),
  }),
);
export const campaignLibraryModifiers = pgTable(
  'campaign_library_modifiers',
  {
    ...libraryMetadataColumns(),
    id: id(),
    campaignId: uuid('campaign_id')
      .notNull()
      .references(() => campaigns.id, { onDelete: 'cascade' }),
    name: varchar('name', { length: 160 }).notNull(),
    category: varchar('category', { length: 20 })
      .$type<LibraryModifierCreate['category']>()
      .notNull(),
    description: text('description'),
    source: varchar('source', { length: 40 }),
    tags: jsonb('tags').$type<string[]>().notNull().default([]),
    group: varchar('group', { length: 80 }),
    costType: varchar('cost_type', { length: 16 })
      .$type<LibraryModifierCreate['costType']>()
      .notNull()
      .default('percent'),
    calculation: jsonb('calculation').$type<CalculationDefinitionV1>(),
    applicability: jsonb('applicability').$type<LibraryModifierCreate['applicability']>().notNull(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
    revision: revision(),
  },
  (t) => ({
    sourceBookFk: foreignKey({
      columns: [t.campaignId, t.sourceId],
      foreignColumns: [campaignLibrarySources.campaignId, campaignLibrarySources.id],
    }).onDelete('no action'),
    naturalKey: uniqueIndex('campaign_library_modifiers_key').on(
      t.campaignId,
      sql`lower(coalesce(nullif(${t.key}, ''), ${t.name}))`,
      sql`coalesce(${t.sourceId}::text, '')`,
    ),
    campaignRevisionIdx: index('campaign_library_modifiers_campaign_revision_idx').on(
      t.campaignId,
      t.revision,
    ),
  }),
);

// Upload bookkeeping is infrastructure, not a cursor entity. Attachments are
// audited on their parent character/campaign; bytes only live in object storage.
export const mediaAssets = pgTable(
  'media_assets',
  {
    id: id(),
    uploaderId: uuid('uploader_id').references(() => users.id, { onDelete: 'set null' }),
    clientUploadId: uuid('client_upload_id').notNull(),
    targetType: varchar('target_type', { length: 16 }).$type<'character' | 'campaign'>().notNull(),
    targetId: uuid('target_id').notNull(),
    inputBytes: integer('input_bytes').notNull(),
    sha256: varchar('sha256', { length: 64 }).notNull(),
    token: varchar('token', { length: 64 }).notNull(),
    state: varchar('state', { length: 16 })
      .$type<'pending' | 'processing' | 'ready' | 'cancelled' | 'deleting' | 'rejected'>()
      .notNull()
      .default('pending'),
    objectPrefix: text('object_prefix'),
    thumbBytes: integer('thumb_bytes').notNull().default(0),
    displayBytes: integer('display_bytes').notNull().default(0),
    width: integer('width'),
    height: integer('height'),
    reason: text('reason'),
    leaseUntil: timestamp('lease_until', { withTimezone: true }),
    publishedAt: timestamp('published_at', { withTimezone: true }),
    detachedAt: timestamp('detached_at', { withTimezone: true }),
    createdAt: createdAt(),
  },
  (t) => ({
    retry: uniqueIndex('media_assets_retry').on(t.uploaderId, t.clientUploadId),
    token: uniqueIndex('media_assets_token').on(t.token),
  }),
);

export const mediaCounters = pgTable('media_counters', {
  key: text('key').primaryKey(),
  amount: bigint('amount', { mode: 'number' }).notNull(),
  expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
});

/** Transactional audit-event work; recipient IDs are snapshotted before access disappears. */
export const notificationHistoryQueue = pgTable('notification_history_queue', {
  gestureBatchId: uuid('gesture_batch_id'),
  historyId: uuid('history_id')
    .primaryKey()
    .references(() => entityHistory.id, { onDelete: 'cascade' }),
  recipientIds: uuid('recipient_ids').array().notNull(),
  campaignName: text('campaign_name'),
});
export const notificationEmailQueue = pgTable(
  'notification_email_queue',
  {
    id: id(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    kind: varchar('kind', { length: 32 })
      .$type<'invitation' | 'invitation_accepted' | 'security'>()
      .notNull(),
    relatedId: uuid('related_id'),
    eventKey: text('event_key').notNull(),
    subject: varchar('subject', { length: 300 }).notNull(),
    message: varchar('message', { length: 1500 }).notNull(),
    attempts: integer('attempts').notNull().default(0),
    nextAttemptAt: timestamp('next_attempt_at', { withTimezone: true }).notNull().defaultNow(),
    sentAt: timestamp('sent_at', { withTimezone: true }),
    lastError: text('last_error'),
    createdAt: createdAt(),
  },
  (t) => ({ eventKey: uniqueIndex('notification_email_event_key').on(t.eventKey) }),
);

export const campaignLibraryRaces = pgTable(
  'campaign_library_races',
  {
    ...libraryMetadataColumns(),
    id: id(),
    campaignId: uuid('campaign_id')
      .notNull()
      .references(() => campaigns.id, { onDelete: 'cascade' }),
    name: varchar('name', { length: 160 }).notNull(),
    description: text('description'),
    source: varchar('source', { length: 160 }),
    kind: varchar('kind', { length: 16 }).$type<'race' | 'lens'>().notNull().default('race'),
    points: integer('points').notNull().default(0),
    attributeModifiers: jsonb('attribute_modifiers')
      .$type<LibraryRaceCreate['attributeModifiers']>()
      .notNull()
      .default(sql`'{}'::jsonb`),
    traits: jsonb('traits')
      .$type<LibraryRaceCreate['traits']>()
      .notNull()
      .default(sql`'[]'::jsonb`),
    skills: jsonb('skills')
      .$type<LibraryRaceCreate['skills']>()
      .notNull()
      .default(sql`'[]'::jsonb`),
    features: jsonb('features')
      .$type<LibraryRaceCreate['features']>()
      .notNull()
      .default(sql`'[]'::jsonb`),
    effects: jsonb('effects')
      .$type<LibraryRaceCreate['effects']>()
      .notNull()
      .default(sql`'[]'::jsonb`),
    variants: jsonb('variants')
      .$type<LibraryRaceCreate['variants']>()
      .notNull()
      .default(sql`'[]'::jsonb`),
    forms: jsonb('forms').$type<LibraryRaceCreate['forms']>().notNull().default(sql`'[]'::jsonb`),
    compatibleRaceKeys: jsonb('compatible_race_keys')
      .$type<LibraryRaceCreate['compatibleRaceKeys']>()
      .notNull()
      .default(sql`'[]'::jsonb`),
    removesTraits: jsonb('removes_traits')
      .$type<LibraryRaceCreate['removesTraits']>()
      .notNull()
      .default(sql`'[]'::jsonb`),
    removesSkills: jsonb('removes_skills')
      .$type<LibraryRaceCreate['removesSkills']>()
      .notNull()
      .default(sql`'[]'::jsonb`),
    tags: jsonb('tags').$type<LibraryRaceCreate['tags']>().notNull().default(sql`'[]'::jsonb`),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
    revision: revision(),
  },
  (t) => ({
    sourceBookFk: foreignKey({
      name: 'campaign_library_races_source_book_fk',
      columns: [t.campaignId, t.sourceId],
      foreignColumns: [campaignLibrarySources.campaignId, campaignLibrarySources.id],
    }),
    naturalKey: uniqueIndex('campaign_library_races_key').on(
      t.campaignId,
      t.kind,
      sql`lower(coalesce(nullif(${t.key}, ''), ${t.name}))`,
      sql`coalesce(${t.sourceId}::text, '')`,
    ),
    campaignRevisionIdx: index('campaign_library_races_campaign_revision_idx').on(
      t.campaignId,
      t.revision,
    ),
  }),
);

export const campaignLibraryManeuvers = pgTable(
  'campaign_library_maneuvers',
  {
    ...libraryMetadataColumns(),
    id: id(),
    campaignId: uuid('campaign_id')
      .notNull()
      .references(() => campaigns.id, { onDelete: 'cascade' }),
    name: varchar('name', { length: 80 }).notNull(),
    description: text('description'),
    source: varchar('source', { length: 160 }),
    eligibility: text('eligibility'),
    mechanics: jsonb('mechanics').$type<ManeuverMechanics>(),
    procedures: jsonb('procedures').$type<ManeuverProcedure[]>(),
    variants: jsonb('variants').$type<ManeuverVariant[]>(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
    revision: revision(),
  },
  (t) => ({
    sourceBookFk: foreignKey({
      name: 'campaign_library_maneuvers_source_book_fk',
      columns: [t.campaignId, t.sourceId],
      foreignColumns: [campaignLibrarySources.campaignId, campaignLibrarySources.id],
    }),
    naturalKey: uniqueIndex('campaign_library_maneuvers_key').on(
      t.campaignId,
      sql`lower(coalesce(nullif(${t.key}, ''), ${t.name}))`,
      sql`coalesce(${t.sourceId}::text, '')`,
    ),
    campaignRevisionIdx: index('campaign_library_maneuvers_campaign_revision_idx').on(
      t.campaignId,
      t.revision,
    ),
  }),
);

/**
 * Group gear: a campaign's optional shared inventory (migration 0078).
 * Sync class `campaign_shared_item`.
 */
export const campaignSharedItems = pgTable(
  'campaign_shared_items',
  {
    id: id(),
    campaignId: uuid('campaign_id')
      .notNull()
      .references(() => campaigns.id, { onDelete: 'cascade' }),
    name: varchar('name', { length: 160 }).notNull(),
    quantity: integer('quantity').notNull().default(1),
    weightLbs: numeric('weight_lbs').notNull().default('0'),
    cost: numeric('cost').notNull().default('0'),
    techLevel: jsonb('tech_level').$type<ItemTechLevel>(),
    superscience: boolean('superscience').notNull().default(false),
    legalityClass: smallint('legality_class'),
    notes: text('notes'),
    /** Preserved item data and nested contents, validated by `sharedGearDetails`
     * (src/shared/schemas/sharedGear.ts). */
    details: jsonb('details').$type<SharedGearDetails>().notNull(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
    revision: revision(),
  },
  (t) => ({
    campaignIdx: index('campaign_shared_items_campaign_idx').on(t.campaignId),
    campaignRevisionIdx: index('campaign_shared_items_campaign_revision_idx').on(
      t.campaignId,
      t.revision,
    ),
    legalityClassCheck: check(
      'campaign_shared_items_legality_class_check',
      sql`${t.legalityClass} BETWEEN 0 AND 4`,
    ),
  }),
);

export type DbCampaignSharedItem = typeof campaignSharedItems.$inferSelect;

export const campaignLibraryBuildTemplates = pgTable(
  'campaign_library_build_templates',
  {
    ...libraryMetadataColumns(),
    id: id(),
    campaignId: uuid('campaign_id')
      .notNull()
      .references(() => campaigns.id, { onDelete: 'cascade' }),
    name: varchar('name', { length: 160 }).notNull(),
    /** Validated by `buildPlan` (src/shared/schemas/buildTemplate.ts). */
    plan: jsonb('plan').$type<BuildPlanV1>().notNull(),
    printedPoints: integer('printed_points'),
    description: text('description'),
    source: varchar('source', { length: 160 }),
    tags: jsonb('tags').$type<string[]>().notNull().default([]),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
    revision: revision(),
  },
  (t) => ({
    sourceBookFk: foreignKey({
      name: 'campaign_library_build_templates_source_book_fk',
      columns: [t.campaignId, t.sourceId],
      foreignColumns: [campaignLibrarySources.campaignId, campaignLibrarySources.id],
    }),
    naturalKey: uniqueIndex('campaign_library_build_templates_key').on(
      t.campaignId,
      sql`lower(coalesce(nullif(${t.key}, ''), ${t.name}))`,
      sql`coalesce(${t.sourceId}::text, '')`,
    ),
    campaignRevisionIdx: index('campaign_library_build_templates_campaign_revision_idx').on(
      t.campaignId,
      t.revision,
    ),
  }),
);

/** Immutable build receipts, one per applied command. `id` is its applicationId. */
export const characterBuildReceipts = pgTable(
  'character_build_receipts',
  {
    id: uuid('id').primaryKey(),
    characterId: uuid('character_id')
      .notNull()
      .references(() => characters.id, { onDelete: 'cascade' }),
    /** Validated by `buildReceipt` (src/shared/schemas/buildTemplate.ts). */
    receipt: jsonb('receipt').$type<BuildReceiptV1>().notNull(),
    createdAt: createdAt(),
  },
  (t) => ({ characterIdx: index('character_build_receipts_character_idx').on(t.characterId) }),
);
