import { useCallback } from 'react';
import { type SituationSheet, storedAfter } from '../../../../../shared/domain/rollSituations.ts';
import type { CharacterSituation } from '../../../../../shared/schemas/character.ts';
import { getLocalDb } from '../../../../db/dexie.ts';
import { useFlashState } from '../../../../hooks/useFlashState.ts';
import { useToasts } from '../../../../lib/toast.tsx';
import { makeFlashKey } from '../../../../sync/flashBus.ts';
import { campaignTransferStores } from '../../../../sync/localCampaignTransfer.ts';
import { enqueueFieldPatch } from '../../../../sync/outbox.ts';

/** Leaves a situation on, or ends it, for the whole sheet. Every control flashes when it is refused. */
export function useSituationSwitch(character: SituationSheet) {
  const { trigger, flashProps } = useFlashState(
    makeFlashKey('character', character.id, 'activeConditionGroups'),
  );
  const { push } = useToasts();
  const set = useCallback(
    async (situation: CharacterSituation, on: boolean) => {
      try {
        const db = getLocalDb();
        // Read inside the write, so two quick switches both hold.
        await db.transaction(
          'rw',
          [db.campaigns, db.characters, db.outbox, ...campaignTransferStores()],
          async () => {
            const row = await db.characters.get(character.id);
            if (!row) throw new Error('Character no longer exists');
            await enqueueFieldPatch({
              entityClass: 'character',
              entityId: character.id,
              fieldPath: 'activeConditionGroups',
              attemptedValue: storedAfter(
                character,
                row.activeConditionGroups ?? [],
                situation.group,
                on,
              ),
              humanName: situation.label,
            });
          },
        );
      } catch (error) {
        push(`Couldn't save ${situation.label} — ${(error as Error).message}`, { kind: 'error' });
        trigger();
      }
    },
    [character, push, trigger],
  );
  return { set, flashProps };
}
