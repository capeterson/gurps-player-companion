import type { LoadoutRef, PlannedSwitch } from '../../../../../shared/domain/loadouts.ts';
import { loadoutEntry } from '../../../../../shared/schemas/loadout.ts';
import type { EffectAwareCharacterDetail } from '../../useCharacterDetail.ts';

export function LoadoutWarnings({
  character,
  loadout,
  plan,
}: {
  character: EffectAwareCharacterDetail;
  loadout?: LoadoutRef | undefined;
  plan: PlannedSwitch;
}) {
  const { retrievals, missingIds, skipped, unrestored } = plan;
  if (!(retrievals.length || missingIds.length || skipped.length || unrestored.length)) return null;
  const names = new Map(character.inventory.map((item) => [item.id, item.name]));
  for (const entry of loadout?.itemIds ?? []) {
    const { itemId, name } = loadoutEntry(entry);
    if (name && !names.has(itemId)) names.set(itemId, name);
  }
  const nameOf = (id: string) => names.get(id) ?? 'Deleted item';
  return (
    <div className="space-y-0.5 text-xs text-base-content/80 [overflow-wrap:anywhere]">
      {retrievals.map(({ itemId, location }) => (
        <p key={itemId}>
          Retrieve {nameOf(itemId)} from {location}
        </p>
      ))}
      {missingIds.length > 0 && <p>Missing: {missingIds.map(nameOf).join(', ')}</p>}
      {skipped.map(({ itemId, reason }) => (
        <p key={itemId}>
          {nameOf(itemId)}: {reason === 'quantity' ? 'quantity 0' : 'unavailable in its container'}
        </p>
      ))}
      {unrestored.length > 0 && (
        <p>Cannot return to the original container: {unrestored.map(nameOf).join(', ')}</p>
      )}
    </div>
  );
}
