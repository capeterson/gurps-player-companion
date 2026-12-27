/** Shared local-first combat patch helper for the status panel and Combat tab. */
import { useCallback } from 'react';
import { ManeuverDeclarationError } from '../../../../shared/domain/maneuvers.ts';
import type { CharacterDetail } from '../../../../shared/schemas/character.ts';
import { type LocalCharacterCombat, getLocalDb } from '../../../db/dexie.ts';
import { useToasts } from '../../../lib/toast.tsx';
import { flashBus, makeFlashKey } from '../../../sync/flashBus.ts';
import {
  LocalManeuverError,
  MANEUVER_FIELD,
  type ManeuverProposal,
} from '../../../sync/localManeuvers.ts';
import {
  enqueueFieldPatches,
  enqueueManeuver,
  newClientId,
  newLocalCombat,
} from '../../../sync/outbox.ts';

export type { ManeuverProposal } from '../../../sync/localManeuvers.ts';

export type CombatFields = Readonly<Record<string, unknown>>;
/** Evaluated once against the latest local row inside the write transaction. */
export type CombatUpdate = (current: Readonly<LocalCharacterCombat>) => CombatFields;
export interface CombatPatchOptions {
  /** Keep the local write immediate, but hold its outbox row before network drain. */
  readonly drainDelayMs?: number;
}
export type CombatPatch = (
  field: string | CombatFields | CombatUpdate,
  value?: unknown,
  batchId?: string,
  options?: CombatPatchOptions,
) => Promise<void>;

/**
 * Materialize, read and enqueue inside one transaction covering both stores.
 * The outbox's nested transaction uses this same scope. Absolute draft saves
 * and relative bumper changes serialize across all hook instances, so a bumper
 * reads the preceding local edit even before React renders it. Failure aborts
 * the entire gesture, including a newly materialized row.
 */
export function useCombatPatch(character: CharacterDetail): CombatPatch {
  const characterId = character.id;
  const defaultHp = character.derived.hp;
  const defaultFp = character.derived.fp;

  return useCallback(
    async (
      field: string | CombatFields | CombatUpdate,
      value?: unknown,
      batchId?: string,
      options?: CombatPatchOptions,
    ) => {
      const db = getLocalDb();
      await db.transaction('rw', db.characterCombat, db.outbox, async () => {
        let current = await db.characterCombat.get(characterId);
        if (!current) {
          current = newLocalCombat(characterId, defaultHp, defaultFp);
          await db.characterCombat.add(current);
        }
        const fields =
          typeof field === 'function'
            ? field(current)
            : typeof field === 'string'
              ? { [field]: value }
              : field;
        const nextEarliestAttemptAt = options?.drainDelayMs
          ? new Date(Date.now() + options.drainDelayMs).toISOString()
          : undefined;
        await enqueueFieldPatches(
          Object.entries(fields).map(([key, attemptedValue]) => ({
            entityClass: 'character_combat',
            entityId: characterId,
            fieldPath: key,
            attemptedValue,
            humanName: key === 'currentHp' ? 'HP' : key === 'currentFp' ? 'FP' : key,
            flashKey: makeFlashKey('character_combat', characterId, key),
            characterId,
            batchId,
            nextEarliestAttemptAt,
          })),
        );
      });
    },
    [characterId, defaultHp, defaultFp],
  );
}

/** Declare explicitly; the transaction stamps the preceding declaration ID. */
export function useDeclareManeuver(
  character: CharacterDetail,
): (proposal: ManeuverProposal, declarationId?: string) => Promise<void> {
  const { push } = useToasts();
  const {
    id,
    campaignId,
    maneuverAssignment,
    derived: { hp, fp },
  } = character;
  return useCallback(
    async (proposal, declarationId = newClientId()) => {
      try {
        await enqueueManeuver(
          id,
          { campaignId: campaignId?.toLowerCase() ?? null, assignment: maneuverAssignment ?? 0 },
          { hp, fp },
          proposal,
          declarationId,
        );
      } catch (error) {
        const reason =
          error instanceof LocalManeuverError || error instanceof ManeuverDeclarationError
            ? error.message
            : 'The maneuver could not be saved on this device.';
        push(`Couldn't save maneuver — ${reason}`, { kind: 'error' });
        flashBus.emit({
          key: makeFlashKey('character_combat', id, MANEUVER_FIELD),
          reason,
          operationId: declarationId,
        });
        throw new LocalManeuverError(reason);
      }
    },
    [id, campaignId, maneuverAssignment, hp, fp, push],
  );
}
