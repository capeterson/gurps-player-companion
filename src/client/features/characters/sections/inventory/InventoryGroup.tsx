import { useState } from 'react';
import {
  type InventoryLocationGroup,
  NO_STASH_LOCATION_LABEL,
} from '../../../../../shared/domain/inventoryLocations.ts';
import { CATEGORY_LABELS, type ItemCategory } from '../../../../../shared/domain/itemCategories.ts';
import type { InventoryItemOut } from '../../../../../shared/schemas/inventory.ts';
import { AppIcon } from '../../../../components/ui/AppIcon.tsx';
import { useTableFiltersActive, useTableRowMatches } from '../../../../components/ui/Table.tsx';
import { CATEGORY_ICONS, InventoryRow, type InventoryRowProps } from '../InventoryRow.tsx';
import { readTypeGroupExpanded, writeTypeGroupExpanded } from '../inventoryContainerState.ts';
import type { InventoryList } from '../inventoryTablePreferences.ts';
import { type InventoryTypeGroup, flattenDFS, inventoryFilterValues } from '../inventoryTree.ts';

const ICON_BY_LABEL = new Map(
  (Object.keys(CATEGORY_LABELS) as ItemCategory[]).map((category) => [
    CATEGORY_LABELS[category] as string,
    CATEGORY_ICONS[category],
  ]),
);

/** Presentation only: a flat type section or a stash with its full container tree. */
export function InventoryGroup({
  characterId,
  list,
  group,
  byId,
  revealItemId,
  forceOpen,
  onCollapse,
  rowProps,
}: {
  characterId: string;
  list: InventoryList;
  group: InventoryTypeGroup | InventoryLocationGroup<InventoryItemOut>;
  byId: ReadonlyMap<string, InventoryItemOut>;
  revealItemId: string | null;
  forceOpen: boolean;
  onCollapse: (itemIds: ReadonlySet<string>) => void;
  rowProps: Omit<InventoryRowProps, 'item' | 'depth' | 'flat' | 'containerName'>;
}) {
  const flat = 'type' in group;
  const label = flat ? group.type : (group.location ?? NO_STASH_LOCATION_LABEL);
  const foldKey = flat ? group.type : `location:${group.key}`;
  const [open, setOpen] = useState(() => readTypeGroupExpanded(characterId, list, foldKey));
  const columnFiltersActive = useTableFiltersActive();
  const matchesRow = useTableRowMatches();
  const forced = forceOpen || columnFiltersActive;
  const items = flat ? group.items : flattenDFS(group.items, rowProps.byParent);
  let expanded = forced || open;
  let visibleCount = 0;
  for (const item of items) {
    if (item.id === revealItemId) expanded = true;
    if (matchesRow(inventoryFilterValues(item, list === 'stashed', rowProps.costTotals))) {
      visibleCount++;
    }
  }
  const icon = flat ? ICON_BY_LABEL.get(group.type) : undefined;
  const countLabel = `${visibleCount} ${visibleCount === 1 ? 'item' : 'items'}`;
  return (
    <tbody className="inventory-type-group" hidden={visibleCount === 0}>
      <tr className="inventory-type-group-row">
        <th scope="rowgroup" colSpan={5}>
          <span className="flex min-w-0 items-center gap-2">
            {forced ? (
              <span className="inventory-slot text-base-content/60" aria-hidden>
                <AppIcon name="chevronDown" size={15} />
              </span>
            ) : (
              <button
                type="button"
                className="inventory-slot inventory-expand btn btn-ghost btn-xs text-base-content/60"
                aria-expanded={expanded}
                aria-label={`${expanded ? 'Collapse' : 'Expand'} ${label}`}
                onClick={() => {
                  const next = !expanded;
                  setOpen(next);
                  writeTypeGroupExpanded(characterId, list, foldKey, next);
                  if (!next) {
                    const hiddenIds = new Set<string>();
                    for (const item of items) hiddenIds.add(item.id);
                    onCollapse(hiddenIds);
                  }
                }}
              >
                <AppIcon name={expanded ? 'chevronDown' : 'chevronRight'} size={15} />
              </button>
            )}
            {icon && <AppIcon name={icon} size={16} className="text-base-content/65" />}
            <span
              className={
                flat ? 'font-display text-base' : 'font-display text-base break-words min-w-0'
              }
            >
              {label}
            </span>
            {!expanded && (
              <span className="badge badge-sm badge-ghost" aria-label={countLabel}>
                {countLabel}
              </span>
            )}
          </span>
        </th>
      </tr>
      {group.items.map((item) => (
        <InventoryRow
          key={item.id}
          {...rowProps}
          item={item}
          depth={0}
          ancestorHidden={!expanded}
          flat={flat}
          hideStashLocation={!flat}
          containerName={flat && item.parentId ? (byId.get(item.parentId)?.name ?? null) : null}
        />
      ))}
    </tbody>
  );
}
