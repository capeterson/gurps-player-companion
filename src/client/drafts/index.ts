/**
 * Durable explicit-save working drafts: device-local working copies for
 * forms with an explicit Save. They never enter the outbox, /sync, history
 * or the server. See `docs/specs/interaction-design.md`.
 */

export {
  type DiscardDraftConfirmation,
  DraftConflictReview,
  DraftResumeButton,
  DraftStatus,
  draftAccentClass,
  useDiscardDraftConfirmation,
} from './DraftUi.tsx';
export { type DraftSession, readDraftSession, useDraftSession } from './draftSession.ts';
export {
  countAllDrafts,
  type DraftFilter,
  type DraftKind,
  type DraftScope,
  type DraftSummary,
  type DraftTarget,
  discardStoredDraft,
  listDraftSummaries,
} from './draftStore.ts';
export { type DraftConflict, type DraftValues, draftValuesEqual } from './draftValues.ts';
export {
  useDraftCount,
  useDraftEntityIds,
  useDraftSummaries,
  useHasDraft,
} from './useDraftIndicators.ts';
export {
  type DraftCommitResult,
  settleOpenDrafts,
  useWorkingDraft,
  type WorkingDraft,
  type WorkingDraftOptions,
  type WorkingDraftStatus,
} from './useWorkingDraft.ts';
