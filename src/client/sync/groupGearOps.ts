/**
 * Classification of group gear (`campaign_shared_item`) outbox operations,
 * shared by the outbox, the orchestrator and the sync log. Kept apart from
 * `groupGear.ts` (the enqueue API) so `outbox.ts` can use it without an
 * import cycle.
 */
import { isLibraryEntityClass } from '../../shared/schemas/sync.ts';
import type { OutboxEntry } from '../db/dexie.ts';

/** The `fieldPath` of a take: a `patch` that moves an entry into a character's inventory. */
export const GROUP_GEAR_TAKE_FIELD = 'take';

/**
 * Campaign content every member reads: library entries and group gear. Their
 * envelope `parentId` is the owning campaign, and only losing that campaign
 * restricts their journal entries.
 */
export function isCampaignContentClass(entityClass: string | undefined): boolean {
  return isLibraryEntityClass(entityClass) || entityClass === 'campaign_shared_item';
}

type OpShape = Pick<OutboxEntry, 'entityClass' | 'command' | 'fieldPath' | 'attemptedValue'>;

function record(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

/** A give: a group gear `create` that moves an inventory item out of a character. */
export function isGroupGearGive(op: OpShape): boolean {
  return (
    op.entityClass === 'campaign_shared_item' &&
    op.command === 'create' &&
    record(record(op.attemptedValue)?.from) !== undefined
  );
}

/** A take: a group gear `patch` of `take` that moves an entry into a character. */
export function isGroupGearTake(op: OpShape): boolean {
  return (
    op.entityClass === 'campaign_shared_item' &&
    op.command === 'patch' &&
    op.fieldPath === GROUP_GEAR_TAKE_FIELD
  );
}

export function isGroupGearTransfer(op: OpShape): boolean {
  return isGroupGearGive(op) || isGroupGearTake(op);
}

/** The character whose inventory a give or take changes. */
export function groupGearTransferCharacter(op: OpShape): string | undefined {
  const body = record(op.attemptedValue);
  const characterId = isGroupGearGive(op)
    ? record(body?.from)?.characterId
    : isGroupGearTake(op)
      ? body?.characterId
      : undefined;
  return typeof characterId === 'string' ? characterId : undefined;
}
