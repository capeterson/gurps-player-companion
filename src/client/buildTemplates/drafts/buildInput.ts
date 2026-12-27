/**
 * The evaluator's input read from this device, shaped like the server's locked
 * reads so both reach the same review.
 */
import { buildChildId } from '../../../shared/domain/buildTemplates/childId.ts';
import type { BuildEvaluationInput } from '../../../shared/domain/buildTemplates/contract.ts';
import { libraryMetadataValues } from '../../../shared/domain/libraryIdentity.ts';
import type { BuildAnswersV1 } from '../../../shared/schemas/buildTemplate.ts';
import { isLibraryEntityClass } from '../../../shared/schemas/sync.ts';
import { LIBRARY_STORE_NAMES, getLocalDb } from '../../db/dexie.ts';
import { joinCharacterMechanics } from '../../features/characters/joinCharacterMechanics.ts';
import { canEditCharacter } from '../../features/characters/useCharacterAccess.ts';
import { normalizeLibraryItemRow } from '../../features/library/useLocalLibrary.ts';
import { readUserIdFromToken } from '../../lib/tokenStore.ts';

export interface BuildInputArgs {
  readonly characterId: string;
  readonly templateId: string;
  readonly answers: BuildAnswersV1;
  /** Fixes the ids of purchases the build would create. */
  readonly applicationId: string;
}

/** A build cannot be evaluated here: the reason is shown to the player. */
export class BuildUnavailableError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'BuildUnavailableError';
  }
}

/** Every store `loadBuildInput` reads; a caller's transaction must include them. */
export function buildInputStores() {
  const db = getLocalDb();
  return [
    db.outbox,
    db.characters,
    db.characterTraits,
    db.characterSkills,
    db.characterSpells,
    db.characterLanguages,
    db.characterTechniques,
    db.campaigns,
    ...LIBRARY_STORE_NAMES.map((name) => db[name]),
    db.syncMeta,
  ];
}

export async function writableBuildSheet(characterId: string) {
  const db = getLocalDb();
  const userId = readUserIdFromToken();
  const character = await db.characters.get(characterId);
  if (!character)
    throw new BuildUnavailableError('This character is not available on this device.');
  if (character.minimalViewMasked || character.accessRevoked)
    throw new BuildUnavailableError('You can no longer edit this character.');
  const campaignId = character.campaignId;
  const campaign = campaignId ? await db.campaigns.get(campaignId) : undefined;
  if (!campaignId || !campaign)
    throw new BuildUnavailableError('This character is not in a campaign available here.');
  if (
    !canEditCharacter(character.ownerId, userId, {
      ownerId: campaign.ownerId,
      allowGmCharacterEditing: campaign.allowGmCharacterEditing ?? false,
      ...(campaign.viewerRole ? { viewerRole: campaign.viewerRole } : {}),
    })
  )
    throw new BuildUnavailableError('You can no longer edit this character.');
  return { userId, character, campaignId, campaign };
}

export async function loadBuildInput(args: BuildInputArgs): Promise<BuildEvaluationInput> {
  const db = getLocalDb();
  const { userId, character, campaignId, campaign } = await writableBuildSheet(args.characterId);
  const inCampaign = { campaignId };
  /** Restricted entries are the campaign owner's alone. */
  const visible = <T extends { restricted?: boolean | undefined }>(rows: T[]): T[] =>
    campaign.ownerId === userId ? rows : rows.filter((row) => !row.restricted);
  const childRows = { characterId: args.characterId };
  const [traits, skills, spells, languages, techniques, bootstrapped] = await Promise.all([
    db.characterTraits.where(childRows).toArray(),
    db.characterSkills.where(childRows).toArray(),
    db.characterSpells.where(childRows).toArray(),
    db.characterLanguages.where(childRows).toArray(),
    db.characterTechniques.where(childRows).toArray(),
    db.syncMeta.get(`bootstrap:${userId}`),
  ]);
  // A queued library entry lacks the values the server derives when saving it,
  // so a review against it would be refused as stale.
  const unsaved = await db.outbox
    .where('status')
    .anyOf(['pending', 'in_flight', 'transient_retry'])
    .filter(
      (op) =>
        op.parentId === campaignId &&
        isLibraryEntityClass(op.entityClass) &&
        op.entityClass !== 'campaign_library_build_template',
    )
    .first();
  if (unsaved)
    throw new BuildUnavailableError(
      'Library changes are still waiting to sync. Build from a template once they are saved.',
    );
  const stored = visible(await db.campaignLibraryBuildTemplates.where(inCampaign).toArray()).find(
    (row) => row.id === args.templateId,
  );
  if (!stored) throw new BuildUnavailableError('This build template is no longer available.');
  // A template created here offline gets the server's defaults, so its content
  // matches the saved row.
  const template = {
    ...stored,
    ...libraryMetadataValues(stored),
    printedPoints: stored.printedPoints ?? null,
    description: stored.description ?? null,
    source: stored.source ?? null,
    tags: stored.tags ?? [],
  };
  const catalog: BuildEvaluationInput['catalog'] = {
    sources: await db.campaignLibrarySources.where(inCampaign).toArray(),
    modifiers: visible(await db.campaignLibraryModifiers.where(inCampaign).toArray()),
    traits: visible(await db.campaignLibraryTraits.where(inCampaign).toArray()),
    skills: visible(await db.campaignLibrarySkills.where(inCampaign).toArray()),
    spells: visible(await db.campaignLibrarySpells.where(inCampaign).toArray()),
    languages: visible(await db.campaignLibraryLanguages.where(inCampaign).toArray()),
    items: visible(await db.campaignLibraryItems.where(inCampaign).toArray()).map(
      normalizeLibraryItemRow,
    ),
  };
  // A speculative character has no server rows to miss.
  const joined = joinCharacterMechanics(campaignId, traits, skills);
  return {
    template,
    answers: args.answers,
    catalog,
    enforceAttributeCaps: campaign.enforceAttributeCaps !== false,
    complete: (bootstrapped !== undefined || character.revision < 0) && joined.libraryEffectsKnown,
    isCampaignOwner: campaign.ownerId === userId,
    createId: buildChildId(args.applicationId),
    sheet: {
      character: { ...character, campaignId, earnedPoints: character.earnedPoints ?? 0 },
      traits: joined.traits,
      skills: joined.skills,
      spells,
      languages,
      techniques,
      inventory: [],
      combat: null,
      campaign: {
        pointTarget: campaign.pointTarget,
        disadvantageCap: campaign.disadvantageCap,
        quirkCap: campaign.quirkCap,
        manaLevel: campaign.manaLevel ?? 'normal',
        ...(campaign.houseRules === undefined ? {} : { houseRules: campaign.houseRules }),
        techLevel: campaign.techLevel ?? null,
        ...(campaign.skillPrerequisitePolicy === undefined
          ? {}
          : { skillPrerequisitePolicy: campaign.skillPrerequisitePolicy }),
        enforceLegalityClass: campaign.enforceLegalityClass !== false,
      },
    },
  };
}
