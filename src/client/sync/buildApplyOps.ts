/**
 * Classification and replay order of build applications
 * (`character_build_application`) in the outbox. Kept apart from
 * `buildApply.ts` (the enqueue API) so `outbox.ts` can use it without an
 * import cycle.
 *
 * One application is planned on everything queued before it for its character
 * and its campaign's library, and everything queued afterwards for either is
 * built on its result. Neither side may pass it or be coalesced across it.
 */
import type { BuildApplyCommandV1 } from '../../shared/schemas/buildTemplate.ts';
import { isLibraryEntityClass } from '../../shared/schemas/sync.ts';
import type { OutboxEntry } from '../db/dexie.ts';
import { isCampaignContentClass } from './groupGearOps.ts';

export const BUILD_APPLY_CLASS = 'character_build_application';

export function isBuildApply(op: Pick<OutboxEntry, 'entityClass'>): boolean {
  return op.entityClass === BUILD_APPLY_CLASS;
}

/** The character an operation writes (null for library and group gear). */
function writtenCharacter(op: OutboxEntry): string | undefined {
  if (op.entityClass === 'character') return op.entityId;
  return isCampaignContentClass(op.entityClass) ? undefined : op.parentId;
}

/** `other` touches the inputs or outputs of application `build`. */
function sharesBuildScope(build: OutboxEntry, other: OutboxEntry): boolean {
  // Only `enqueueBuildApply` queues this class, always with a parsed command.
  const command = build.attemptedValue as BuildApplyCommandV1;
  return (
    writtenCharacter(other) === build.parentId ||
    (isLibraryEntityClass(other.entityClass) && other.parentId === command.review.campaignId)
  );
}

/** Application `build` was planned on the result of the earlier operation `edit`. */
export function buildPlannedOn(build: OutboxEntry, edit: OutboxEntry): boolean {
  return isBuildApply(build) && build.enqueuedAt > edit.enqueuedAt && sharesBuildScope(build, edit);
}

/** An earlier unsettled operation must be acknowledged before `op` may be sent. */
export function buildOrderHeld(op: OutboxEntry, unsettled: readonly OutboxEntry[]): boolean {
  return unsettled.some(
    (previous) =>
      previous.clientOpId !== op.clientOpId &&
      previous.enqueuedAt < op.enqueuedAt &&
      ((isBuildApply(previous) && sharesBuildScope(previous, op)) ||
        (isBuildApply(op) && sharesBuildScope(op, previous))),
  );
}
