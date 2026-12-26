/**
 * The builder's working draft: raw answers kept per account, campaign,
 * character and template edition (`src/client/drafts/`). Confirmation and the
 * review are never stored. Losing the campaign, character or template purges
 * it with every other draft.
 */
import type { BuildAnswersV1 } from '../../../shared/schemas/buildTemplate.ts';
import type { DraftScope } from '../../drafts/draftStore.ts';
import type { DraftChangeState } from '../../drafts/draftValues.ts';

export const BUILD_DRAFT_KIND = 'build.template';

/** The one draft field. */
export type BuildDraftValues = { answers: BuildAnswersV1 };

/** `latest` for `useWorkingDraft`: an untouched builder. */
export const EMPTY_BUILD_DRAFT: BuildDraftValues = {
  answers: { version: 1, mode: 'build', decisions: [] },
};

export function buildDraftScope(
  campaignId: string,
  characterId: string,
  templateId: string,
): DraftScope {
  return { campaignId, characterId, kind: BUILD_DRAFT_KIND, target: { entityId: templateId } };
}

/** Stored form of answers restored after a refused application. */
export function buildDraftState(answers: BuildAnswersV1): DraftChangeState {
  return { changes: { answers }, base: { answers: EMPTY_BUILD_DRAFT.answers } };
}
