import { z } from '@hono/zod-openapi';
import { MANA_LEVELS } from '../constants/magic.ts';
import { combatOptionCitation, combatOptionKeys } from '../domain/combatOptions.ts';
import { email } from './auth.ts';
import { isoTimestamp, patchOf, revision, timestamps, uuid } from './common.ts';

export const houseRuleSet = z.enum(['none', 'j_talisar', 'custom']);
export type HouseRuleSet = z.infer<typeof houseRuleSet>;

export const campaignCombatOptions = z
  .partialRecord(z.enum(combatOptionKeys), z.enum(['revised', 'martial_arts']))
  .superRefine((options, ctx) => {
    for (const key of combatOptionKeys) {
      const source = options[key];
      if (source !== undefined && !combatOptionCitation(key, source))
        ctx.addIssue({
          code: 'custom',
          path: [key],
          message: 'This source does not offer that combat option.',
        });
    }
  })
  .openapi('CampaignCombatOptions');

/**
 * Campaign house rules. Omitted legacy settings use the campaign defaults.
 * `ruleSet` is stored independently from the values so a GM can choose
 * Custom without destroying the named preset they intend to edit.
 */
export const campaignHouseRules = z
  .object({
    ruleSet: houseRuleSet.default('custom'),
    /** Published options are independent of any house-rule preset. Omitted options are off. */
    combatOptions: campaignCombatOptions.optional(),
    /** B269: omission follows the selected ruleset; explicit false is retained. */
    convertDamageAddsToDice: z.boolean().optional(),
    /** Shared campaign inventory: omission follows the selected ruleset (on for J Talisar). */
    groupGear: z.boolean().optional(),
    protectNaturalDr: z.boolean().default(true),
    /** Standard B286 layer limits; on unless a GM waives them. */
    armorLayeringLimits: z.boolean().default(true),
    /** Standard B286 −1 DX for layering outside the head. */
    armorLayeringDxPenalty: z.boolean().default(true),
    /** Largest net cost reduction from trait limitations, in percent (B110: 80). */
    limitationCapPercent: z.number().int().min(0).max(100).default(80),
    enchantedItemPricing: z.boolean().default(false),
    eyeMissHitsFace: z.boolean().default(false),
    requireMagicAdvancementRites: z.boolean().default(false),
    mediumMaterialSpiritLimits: z.boolean().default(false),
    shieldDamageOnDbBlock: z.boolean().default(false),
    braverySpellRewrite: z.boolean().default(false),
    highestDeflectOnly: z.boolean().default(false),
    highestFortifyOnly: z.boolean().default(false),
    forbidDistantBlow: z.boolean().default(false),
    forbidAcidMagic: z.boolean().default(false),
    requireSpellIngredients: z.boolean().default(false),
    hideThoughtsInterpretation: z.boolean().default(false),
    sunboltBurningDamage: z.boolean().default(false),
    pathAdeptLocksSubject: z.boolean().default(false),
    curseRitualExpandedTargets: z.boolean().default(false),
    dispelRitualCrossTradition: z.boolean().default(false),
    mysticSymbolsAsAdvantages: z.boolean().default(false),
    pathCharmsSingleUse: z.boolean().default(false),
    shieldReadyTimeByDb: z.boolean().default(false),
    allowJtSupplementalPerks: z.boolean().default(false),
  })
  .strict();
export type CampaignHouseRules = z.infer<typeof campaignHouseRules>;

export const campaignName = z.string().min(1).max(120).trim();
export const campaignDescription = z.string().max(20_000).nullable();

export const campaignRole = z.enum(['owner', 'member', 'manager']);
export type CampaignRole = z.infer<typeof campaignRole>;

export const campaignInvitationStatus = z.enum(['pending', 'accepted', 'rejected', 'cancelled']);
export type CampaignInvitationStatus = z.infer<typeof campaignInvitationStatus>;

export const campaignMemberOut = z.object({
  userId: uuid,
  email,
  displayName: z.string(),
  role: campaignRole,
});

export const campaignOut = z.object({
  coverAssetId: uuid.nullable().optional(),
  id: uuid,
  name: campaignName,
  description: campaignDescription,
  ownerId: uuid,
  pointTarget: z.number().int().nullable(),
  disadvantageCap: z.number().int().nullable(),
  quirkCap: z.number().int().nullable(),
  /** Ambient mana level for the whole campaign (Basic Set p. 235). */
  manaLevel: z.enum(MANA_LEVELS).default('normal'),
  /** Tech level for the whole campaign (Basic Set p. 513). */
  techLevel: z.number().int().min(0).max(12).nullable(),
  /** Enforce the purchased-attribute limits from Basic Set pp. B14-B16. */
  enforceAttributeCaps: z.boolean(),
  /** Whether the campaign uses equipment Legality Class. Omitted legacy values mean enabled. */
  enforceLegalityClass: z.boolean().optional(),
  /**
   * When false, non-owner members get the minimal "readily apparent"
   * view of other players' character sheets instead of the full
   * sheet. Owners and the character's author always see the full
   * sheet regardless.
   */
  shareCharacterSheets: z.boolean(),
  /** Allow campaign owners and managers to edit member-owned characters. */
  allowGmCharacterEditing: z.boolean(),
  skillPrerequisitePolicy: z.enum(['block', 'warn']).optional(),
  /** Experimental campaign encounters and character turn scratchpads; opt-in. */
  experimentalTurnTracker: z.boolean(),
  /** Experimental active instances and conditional modifiers; opt-in. */
  experimentalActiveEffects: z.boolean(),
  houseRules: campaignHouseRules.prefault({}),
  members: z.array(campaignMemberOut),
  ...timestamps,
  revision,
});

export const campaignCreate = z.object({
  name: campaignName,
  houseRules: campaignHouseRules.optional(),
  description: campaignDescription.optional(),
  pointTarget: z.number().int().min(0).max(10_000).nullable().optional(),
  disadvantageCap: z.number().int().min(0).max(10_000).nullable().optional(),
  quirkCap: z.number().int().min(0).max(50).nullable().optional(),
  manaLevel: z.enum(MANA_LEVELS).optional(),
  techLevel: z.number().int().min(0).max(12).nullable().optional(),
  enforceAttributeCaps: z.boolean().optional(),
  enforceLegalityClass: z.boolean().optional(),
  shareCharacterSheets: z.boolean().optional(),
  allowGmCharacterEditing: z.boolean().optional(),
  skillPrerequisitePolicy: z.enum(['block', 'warn']).optional(),
  experimentalTurnTracker: z.boolean().optional(),
  experimentalActiveEffects: z.boolean().optional(),
});

export const campaignUpdate = patchOf(campaignCreate).extend({
  coverAssetId: uuid.nullable().optional(),
  expectedRevision: revision.optional(),
});

export const addMemberRequest = z.object({
  email,
});

export const transferOwnershipRequest = z.object({
  newOwnerId: uuid,
});

// Promote/demote between member ↔ manager. Owner transitions go through
// transfer-ownership instead, so this enum deliberately omits 'owner'.
export const setMemberRoleRequest = z.object({
  role: z.enum(['member', 'manager']),
});

// Invite handle: an email address OR a display-name match. The server
// resolves it via the same case-insensitive lookup gurps-player-web
// uses (email exact-match first, then displayName exact-match).
export const inviteRequest = z.object({
  handle: z.string().min(1).max(255).trim(),
  /** Defaults to 'member'. Only owners may invite at the manager tier. */
  role: campaignRole.optional(),
});

export const invitationOut = z.object({
  id: uuid,
  campaignId: uuid,
  campaignName: z.string(),
  inviterId: uuid,
  inviterDisplayName: z.string(),
  inviteeId: uuid,
  inviteeDisplayName: z.string(),
  inviteeEmail: email,
  role: campaignRole,
  status: campaignInvitationStatus,
  createdAt: isoTimestamp,
  decidedAt: isoTimestamp.nullable(),
});

export type CampaignOut = z.infer<typeof campaignOut>;
export type CampaignCreate = z.infer<typeof campaignCreate>;
export type CampaignUpdate = z.infer<typeof campaignUpdate>;
export type AddMemberRequest = z.infer<typeof addMemberRequest>;
export type TransferOwnershipRequest = z.infer<typeof transferOwnershipRequest>;
export type SetMemberRoleRequest = z.infer<typeof setMemberRoleRequest>;
export type CampaignMemberOut = z.infer<typeof campaignMemberOut>;
export type InviteRequest = z.infer<typeof inviteRequest>;
export type InvitationOut = z.infer<typeof invitationOut>;
