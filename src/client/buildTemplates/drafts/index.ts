/**
 * The builder's data API. Keep answers with `useWorkingDraft({ scope:
 * buildDraftScope(...), latest: EMPTY_BUILD_DRAFT, ... })`, preview them with a
 * new `applicationId`, and apply exactly the previewed review. Clear the
 * creation confirmation whenever the preview's review changes.
 */
import type {
  BuildEvaluation,
  BuildEvaluationInput,
} from '../../../shared/domain/buildTemplates/contract.ts';
import { evaluateBuildTemplate } from '../../../shared/domain/buildTemplates/index.ts';
import { getLocalDb } from '../../db/dexie.ts';
import { type BuildInputArgs, buildInputStores, loadBuildInput } from './buildInput.ts';

export { BuildReviewStaleError, enqueueBuildApply as applyBuild } from '../../sync/buildApply.ts';
export { newClientId as newApplicationId } from '../../sync/outbox.ts';
export { type BuildInputArgs, BuildUnavailableError } from './buildInput.ts';
export {
  BUILD_DRAFT_KIND,
  type BuildDraftValues,
  EMPTY_BUILD_DRAFT,
  buildDraftScope,
} from './draftScope.ts';

/**
 * Evaluate against one consistent snapshot of this device. Call it inside
 * `useLiveQuery` to follow every input. Writes nothing.
 */
export async function previewBuild(args: BuildInputArgs): Promise<BuildEvaluation> {
  const input: BuildEvaluationInput = await getLocalDb().transaction('r', buildInputStores(), () =>
    loadBuildInput(args),
  );
  return evaluateBuildTemplate(input);
}
