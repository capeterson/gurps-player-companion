import type {
  LoadoutRef,
  PlannedSwitch,
  ResolvedLoadout,
} from '../../../../../shared/domain/loadouts.ts';
import { loadoutEntry } from '../../../../../shared/schemas/loadout.ts';
import type { EffectAwareCharacterDetail } from '../../useCharacterDetail.ts';
import type { StackSummaryIndex } from './loadoutEditorRows.ts';

export interface IncludeProblems
  extends Pick<ResolvedLoadout, 'conflicts' | 'missingIncludeIds' | 'sources'> {
  /** Loadout id → name, for naming conflicting includes. */
  readonly loadoutNames: ReadonlyMap<string, string>;
}

export function LoadoutWarnings({
  character,
  loadout,
  plan,
  includes,
  stacks,
  compact = false,
}: {
  character: EffectAwareCharacterDetail;
  /** The resolved loadout, so included entries' saved names identify missing gear. */
  loadout?: LoadoutRef | undefined;
  plan: PlannedSwitch;
  includes?: IncludeProblems | undefined;
  /** The editor already shows quantities beside the instruction itself. */
  stacks?: StackSummaryIndex | undefined;
  compact?: boolean;
}) {
  const { retrievals, missingIds, skipped, unrestored, shortfalls, unsplittable } = plan;
  const conflicts = includes?.conflicts ?? [];
  const missingIncludes = includes?.missingIncludeIds.length ?? 0;
  const takes: string[] = [];
  let extra = 0;
  if (stacks && loadout) {
    const exceptions = new Set([
      ...skipped.map(({ itemId }) => itemId),
      ...shortfalls.map(({ itemId }) => itemId),
      ...unsplittable,
    ]);
    for (const entry of loadout.itemIds) {
      if (typeof entry === 'string' || entry.quantity === undefined) continue;
      const id = entry.itemId.toLowerCase();
      const item = stacks.byId.get(id);
      if (!item || exceptions.has(id)) continue;
      if (compact && takes.length >= 2) extra++;
      else
        takes.push(
          `${item.name}: takes ${entry.quantity} of ${stacks.total(id, includes?.sources)}`,
        );
    }
  }
  if (
    !(
      takes.length ||
      retrievals.length ||
      missingIds.length ||
      skipped.length ||
      unrestored.length ||
      shortfalls.length ||
      unsplittable.length ||
      conflicts.length ||
      missingIncludes
    )
  )
    return null;
  const names = new Map<string, string>();
  if (!stacks) {
    for (const item of character.inventory) names.set(item.id.toLowerCase(), item.name);
  }
  if (missingIds.length) {
    for (const entry of loadout?.itemIds ?? []) {
      const { itemId, name } = loadoutEntry(entry);
      if (name && !names.has(itemId.toLowerCase())) names.set(itemId.toLowerCase(), name);
    }
  }
  const nameOf = (id: string) => stacks?.byId.get(id)?.name ?? names.get(id) ?? 'Deleted item';
  return (
    <div className="space-y-0.5 text-xs text-base-content/80 tabular-nums [overflow-wrap:anywhere]">
      {takes.length > 0 && (
        <p className="font-medium text-base-content">
          {takes.join(' · ')}
          {extra > 0 && ` · +${extra} more`}
        </p>
      )}
      {retrievals.map(({ itemId, location }) => (
        <p key={`${itemId}:${location}`}>
          Retrieve {nameOf(itemId)} from {location}
        </p>
      ))}
      {missingIds.length > 0 && <p>Missing: {missingIds.map(nameOf).join(', ')}</p>}
      {skipped.map(({ itemId, reason }) => (
        <p key={`skip:${itemId}`}>
          {nameOf(itemId)}: {reason === 'quantity' ? 'quantity 0' : 'unavailable in its container'}
        </p>
      ))}
      {unrestored.length > 0 && (
        <p>Cannot return to the original container: {unrestored.map(nameOf).join(', ')}</p>
      )}
      {shortfalls.map(({ itemId, wanted, available }) => (
        <p key={`short:${itemId}`} className="font-medium text-base-content">
          Only {available} of {wanted} {nameOf(itemId)}
        </p>
      ))}
      {unsplittable.length > 0 && (
        <p>Takes the whole stack, which can't be split: {unsplittable.map(nameOf).join(', ')}</p>
      )}
      {conflicts.map(({ itemId, loadoutIds: [first, ...others] }) => (
        <p key={`conflict:${itemId}`} className="font-medium text-base-content">
          {nameOf(itemId)}: {first && includes?.loadoutNames.get(first)} takes priority over{' '}
          {others.map((id) => includes?.loadoutNames.get(id)).join(', ')}
        </p>
      ))}
      {missingIncludes > 0 && (
        <p>
          {missingIncludes === 1
            ? 'An included loadout was deleted'
            : `${missingIncludes} included loadouts were deleted`}
        </p>
      )}
    </div>
  );
}
