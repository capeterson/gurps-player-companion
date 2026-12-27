/**
 * Preview and Apply for build templates. REST, the /sync dispatcher and MCP all
 * come through here, so authorization, evaluation and writes cannot differ.
 *
 * Lock order: campaign and library (lockBuildLibrary), then the character, then
 * the application ID. Apply never trusts the caller's review: it recomputes the
 * whole projection under those locks and writes only what it computed.
 */
import { eq } from 'drizzle-orm';
import { HTTPException } from 'hono/http-exception';
import { buildChildId } from '../../../shared/domain/buildTemplates/childId.ts';
import type {
  BuildEvaluation,
  BuildWrite,
} from '../../../shared/domain/buildTemplates/contract.ts';
import { evaluateBuildTemplate } from '../../../shared/domain/buildTemplates/index.ts';
import type { CalculatedCharacterDetail } from '../../../shared/domain/characterDetail.ts';
import {
  type BuildAnswersV1,
  type BuildApplyCommandV1,
  type BuildReviewV1,
  buildReview,
} from '../../../shared/schemas/buildTemplate.ts';
import { campaignHouseRules } from '../../../shared/schemas/campaign.ts';
import { characterSyncPatch } from '../../../shared/schemas/character.ts';
import { assertWrite, loadCharacterOr403 } from '../../auth/permissions.ts';
import { type AuditTx, withAudit } from '../../db/auditContext.ts';
import {
  type DbCampaign,
  type DbCharacter,
  characterBuildReceipts,
  characters,
} from '../../db/schema.ts';
import { assertAttributeCaps } from '../attributeCapValidation.ts';
import { type LockedBuildLibrary, lockBuildLibrary } from '../buildTemplateLibrary/locked.ts';
import {
  findBuildReceipt,
  insertBuildReceipt,
  isBuildRetry,
} from '../buildTemplateLibrary/receipts.ts';
import {
  type AnyLibraryLinkedChild,
  LIBRARY_LINKED_CHILDREN,
  deleteCharacterChild,
  insertCharacterChild,
  updateCharacterChild,
} from '../characterChildren.ts';
import { adaptSummaryInput, loadCharacterDetail, loadSummaryInput } from '../characterSummary.ts';
import { lockLibraryReferenceScope } from '../libraryReferences.ts';

/** The locked rows `lockLibraryReferenceScope` returns. */
interface ReferenceScope {
  readonly parent: DbCharacter;
  readonly campaign: DbCampaign | undefined;
}
type ChildWrite = Exclude<BuildWrite, { kind: 'stats' }>;

export interface BuildPreviewInput {
  readonly applicationId: string;
  readonly templateId: string;
  readonly answers: BuildAnswersV1;
}

export interface AppliedBuild {
  readonly applicationId: string;
  readonly appliedAt: string;
  /** True when an earlier attempt already committed this command. */
  readonly replayed: boolean;
  readonly revision: number;
  readonly character: CalculatedCharacterDetail;
}

const stale = (detail?: string) =>
  new HTTPException(409, {
    message: `Couldn't apply the build: ${detail ?? 'the template, sheet or library changed since your review. Review it again.'}`,
  });

/** Authorize outside the locks so binned and foreign characters are refused first. */
async function writableCampaignId(characterId: string, userId: string) {
  const access = await loadCharacterOr403(characterId, userId);
  assertWrite(access);
  return access.character.campaignId;
}

async function evaluate(
  tx: AuditTx,
  userId: string,
  scope: ReferenceScope,
  template: NonNullable<LockedBuildLibrary['template']>,
  catalog: LockedBuildLibrary['catalog'],
  input: BuildPreviewInput,
): Promise<BuildEvaluation> {
  const { adapted } = adaptSummaryInput(await loadSummaryInput(scope.parent.id, tx));
  const campaign = scope.campaign;
  if (!campaign) throw stale('the character left this campaign.');
  return evaluateBuildTemplate({
    template,
    answers: input.answers,
    sheet: {
      ...adapted,
      character: { ...scope.parent, campaignId: campaign.id },
      // The same projection of house rules the sync cursor gives the client.
      campaign: { ...campaign, houseRules: campaignHouseRules.parse(campaign.houseRules ?? {}) },
    },
    catalog,
    enforceAttributeCaps: campaign.enforceAttributeCaps,
    complete: true,
    createId: buildChildId(input.applicationId),
    isCampaignOwner: campaign.ownerId === userId,
  });
}

/** Saves nothing. Needs edit access, like Apply. */
export async function previewBuild(
  userId: string,
  characterId: string,
  input: BuildPreviewInput,
): Promise<BuildReviewV1> {
  return withAudit(userId, undefined, async (tx) => {
    const campaignId = await writableCampaignId(characterId, userId);
    if (!campaignId)
      throw new HTTPException(409, { message: 'Build templates need a campaign character' });
    const library = await lockBuildLibrary(tx, userId, campaignId, input.templateId);
    const scope = await lockLibraryReferenceScope(tx, characterId, userId);
    if (scope.parent.campaignId !== campaignId)
      throw new HTTPException(503, { message: 'Character campaign changed; retry' });
    if (!library.template) throw new HTTPException(404, { message: 'build template not found' });
    const { review } = await evaluate(tx, userId, scope, library.template, library.catalog, input);
    return buildReview.parse(review);
  });
}

async function writeStats(
  tx: AuditTx,
  scope: ReferenceScope,
  values: Extract<BuildWrite, { kind: 'stats' }>['values'],
) {
  const parsed = characterSyncPatch.parse(values);
  assertAttributeCaps(scope.campaign?.enforceAttributeCaps ?? false, scope.parent, parsed);
  // Only the projected keys: a partial schema must not fill in the others.
  const changed = Object.fromEntries(
    Object.keys(values).map((key) => [key, parsed[key as keyof typeof values]]),
  );
  await tx
    .update(characters)
    .set({ ...changed, updatedAt: new Date() })
    .where(eq(characters.id, scope.parent.id));
}

/** The same services as the sub-resource routes and /sync field writes. */
async function writeChild(tx: AuditTx, userId: string, characterId: string, write: ChildWrite) {
  const cfg: AnyLibraryLinkedChild = LIBRARY_LINKED_CHILDREN[`character_${write.kind}`];
  if (write.operation === 'delete') {
    if (!(await deleteCharacterChild(tx, cfg, characterId, write.id))) throw stale();
    return;
  }
  const body = cfg.createSchema.parse(write.value);
  if (write.operation === 'create') {
    await insertCharacterChild(tx, userId, cfg, characterId, body, write.id);
    return;
  }
  const { characterId: _parent, ...values } = cfg.insertValues(body, { characterId });
  const updates = { ...values, updatedAt: new Date() };
  if (!(await updateCharacterChild(tx, userId, cfg, characterId, write.id, updates))) throw stale();
}

async function applyWrites(
  tx: AuditTx,
  userId: string,
  applicationId: string,
  scope: ReferenceScope,
  writes: readonly BuildWrite[],
) {
  const characterId = scope.parent.id;
  let pending: ChildWrite[] = [];
  for (const write of writes) {
    if (write.kind === 'stats') await writeStats(tx, scope, write.values);
    else pending.push(write);
  }
  // Removals first; then anything refused for want of a row this same build
  // adds (a skill prerequisite) is retried once the others are in.
  pending.sort((a, b) => Number(b.operation === 'delete') - Number(a.operation === 'delete'));
  while (pending.length > 0) {
    const refused: ChildWrite[] = [];
    let reason: unknown;
    for (const write of pending) {
      try {
        // A savepoint: a refused write leaves the transaction usable.
        await withAudit(userId, applicationId, (savepoint) =>
          writeChild(savepoint, userId, characterId, write),
        );
      } catch (error) {
        if (!(error instanceof HTTPException) || error.status !== 400) throw error;
        refused.push(write);
        reason = error;
      }
    }
    if (refused.length === pending.length) throw reason;
    pending = refused;
  }
}

/**
 * Apply one reviewed command in a single audited transaction. The application ID
 * is the history batch and the retry key: an identical authorized retry is
 * acknowledged even after the template is gone.
 */
export async function applyBuild(
  userId: string,
  characterId: string,
  command: BuildApplyCommandV1,
): Promise<AppliedBuild> {
  const { applicationId, review, answers } = command;
  if (review.characterId !== characterId)
    throw new HTTPException(400, { message: 'This review belongs to a different character' });
  return withAudit(userId, applicationId, async (tx) => {
    await writableCampaignId(characterId, userId);
    // A committed command needs no library access, only the character. This
    // unlocked peek decides which locks to take; the locked read below decides.
    const [committed] = await tx
      .select({ id: characterBuildReceipts.id })
      .from(characterBuildReceipts)
      .where(eq(characterBuildReceipts.id, applicationId));
    const library = committed
      ? null
      : await lockBuildLibrary(tx, userId, review.campaignId, review.templateId);
    const scope = await lockLibraryReferenceScope(tx, characterId, userId);
    const stored = await findBuildReceipt(tx, applicationId);
    if (stored) {
      if (!isBuildRetry(stored, userId, characterId, command))
        throw new HTTPException(409, {
          message: 'This application ID was already used for a different build',
        });
      // Read the response while the locks that established edit access still hold.
      const character = await loadCharacterDetail(characterId, tx);
      return {
        applicationId,
        appliedAt: stored.receipt.appliedAt,
        replayed: true,
        revision: character.revision,
        character,
      };
    }
    const template = library?.template;
    if (!library || !template) throw stale('this build template is no longer available.');
    if (scope.parent.campaignId !== review.campaignId) throw stale();

    const { review: computed, writes } = await evaluate(
      tx,
      userId,
      scope,
      template,
      library.catalog,
      {
        applicationId,
        templateId: review.templateId,
        answers,
      },
    );
    // A template created or edited offline is reviewed before its revision is
    // assigned. The basis binds its content, which is what has to match.
    const current = buildReview.parse({
      ...computed,
      templateRevision: review.templateRevision,
    });
    // Compare the JSON the player actually reviewed. Parsing both sides fixes
    // field order, and JSON represents a rounded negative zero as zero.
    if (JSON.stringify(current) !== JSON.stringify(buildReview.parse(review))) {
      const blocker = computed.issues.find((i) => i.kind !== 'warning' && i.kind !== 'gm_review');
      throw stale(blocker?.message);
    }

    await applyWrites(tx, userId, applicationId, scope, writes);
    // The write services validate and reprice; never commit a different sheet.
    const detail = await loadCharacterDetail(characterId, tx);
    if (detail.points.total !== review.after.total)
      throw stale('the saved purchases would not cost what you reviewed.');

    const appliedAt = new Date().toISOString();
    await insertBuildReceipt(tx, {
      version: 1,
      actorId: userId,
      appliedAt,
      templateName: template.name,
      source: template.source || null,
      command,
    });
    return {
      applicationId,
      appliedAt,
      replayed: false,
      revision: detail.revision,
      character: detail,
    };
  });
}
