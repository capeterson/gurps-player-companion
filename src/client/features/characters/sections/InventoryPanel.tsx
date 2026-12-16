import { Link } from 'react-router-dom';
import { groupGearEnabled } from '../../../../shared/domain/campaignRules.ts';
import {
  inventoryAvailability,
  inventoryOnPlayer,
} from '../../../../shared/domain/inventoryAvailability.ts';
import { formatEquipmentNumber } from '../../../../shared/format/number.ts';
import type { PricingResolution } from '../../../../shared/schemas/calculation.ts';
import { Table } from '../../../components/ui/Table.tsx';
import { PricingResolver } from '../../library/PricingResolver.tsx';
import { pricingDisplayValue } from '../../library/pricingDisplay.ts';
/**
 * Inventory location and equipment workspace:
 *  - "On the player" / "Stashed" location uses the legacy `worn` root flag
 *  - Encumbrance + Basic Lift header with InfoTooltip explainers
 *  - Selection-driven bulk toolbar (equipped majority toggle +
 *    location dropdown + bulk delete)
 *  - Add form with location, library autocomplete and a "More options" expander
 *    (container / armor / equipped flags at create time)
 *  - Per-row inline category editors, with autosaved fields and optional details
 *  - DnD onto containers / character / stashed targets, with valid/invalid
 *    visual feedback
 *
 * Mutations route through this repo's outbox (`useAddEntityForm`'s
 * `enqueueCreate`, plus direct `enqueueDelete` / `enqueueFieldPatch`
 * calls) instead of the original TanStack `useMutation` calls;
 * everything else mirrors the source.
 */

import {
  type FormEvent,
  type ReactNode,
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
} from 'react';
import { skillDisplayName } from '../../../../shared/domain/defenseCalc.ts';
import type {
  LibraryEnchantmentOut,
  LibraryItemOut,
} from '../../../../shared/schemas/campaignLibrary.ts';
import type {
  InventoryItemOut,
  InventoryItemUpdate,
} from '../../../../shared/schemas/inventory.ts';
import { AppIcon } from '../../../components/ui/AppIcon.tsx';
import { ConfirmDialog } from '../../../components/ui/ConfirmDialog.tsx';
import { InfoTooltip } from '../../../components/ui/InfoTooltip.tsx';
import { LibraryAutocomplete } from '../../../components/ui/LibraryAutocomplete.tsx';
import { draftValuesEqual } from '../../../drafts/draftValues.ts';
import { DraftStatus, draftAccentClass } from '../../../drafts/index.ts';
import { useAppHeaderBottom } from '../../../hooks/useAppHeaderBottom.ts';
import { useDialogState } from '../../../hooks/useDialogState.ts';
import { useFlashState } from '../../../hooks/useFlashState.ts';
import { useRangeSelect } from '../../../hooks/useRangeSelect.ts';
import { useViewportBoundedOverlay } from '../../../hooks/useViewportBoundedOverlay.ts';
import { useIsGuestSession } from '../../../lib/guestSession.ts';
import { useToasts } from '../../../lib/toast.tsx';
import { makeFlashKey } from '../../../sync/flashBus.ts';
import { enqueueDeletes, enqueueFieldPatches } from '../../../sync/outbox.ts';
import { GiveToGroupGearDialog } from '../../groupGear/GiveToGroupGearDialog.tsx';
import { groupGearPath } from '../../groupGear/groupGearRoute.ts';
import type { EffectAwareCharacterDetail as CharacterDetail } from '../useCharacterDetail.ts';
import { useMirroredCampaign } from '../useMirrorCampaigns.ts';
import { FacetChipRow } from './FacetChips.tsx';
import { InventoryRow } from './InventoryRow.tsx';
import { InventoryLocationGroup } from './inventory/InventoryLocationGroup.tsx';
import { InventoryTypeGroup } from './inventory/InventoryTypeGroup.tsx';
import { LoadoutEditor } from './inventory/LoadoutEditor.tsx';
import { LoadoutsMenu } from './inventory/LoadoutsMenu.tsx';
import { clearOpenSections } from './inventory/inventoryEditorState.ts';
import {
  type InventoryMoveTarget,
  moveBlockReason,
  moveInventoryItems,
  moveTargetContainers,
} from './inventory/inventoryMoves.ts';
import { useCharacterLoadouts } from './inventory/useCharacterLoadouts.ts';
import {
  type InventoryList,
  readInventoryGroupByType,
  readInventoryTablePreferences,
  saveInventoryGroupByType,
  saveInventoryTablePreferences,
} from './inventoryTablePreferences.ts';
import {
  type InventorySort,
  buildTree,
  descendantsOf,
  filterInventoryTree,
  flattenDFS,
  groupInventoryByLocation,
  groupInventoryByType,
  inventoryComparator,
  inventoryCostTotals,
  inventoryFilterValues,
  sortInventoryTree,
} from './inventoryTree.ts';
import type { TablePreferences } from './tablePreferences.ts';
import { useAddEntityForm } from './useAddEntityForm.ts';
import { useLibraryFetcher } from './useLibraryFetcher.ts';
import { creationToggleLabel, useSheetCreationDraft } from './useSheetCreationDraft.ts';
import { SortableHeader } from './useSortableCharacterRows.tsx';

type ItemCreationValues = {
  name: string;
  qty: string;
  weight: string;
  cost: string;
  /** '' = on the player, 'stashed', or a container id. */
  newLocation: string;
  newIsContainer: boolean;
  newIsArmor: boolean;
  newIsWeapon: boolean;
  newEquipped: boolean;
  newEnchantmentQuery: string;
  newEnchantments: InventoryItemOut['enchantments'];
  pricing: PricingResolution | null;
  pickedLibraryItem: LibraryItemOut | null;
};

const ITEM_CREATION_DEFAULTS: ItemCreationValues = {
  name: '',
  qty: '1',
  weight: '',
  cost: '',
  newLocation: '',
  newIsContainer: false,
  newIsArmor: false,
  newIsWeapon: false,
  newEquipped: false,
  newEnchantmentQuery: '',
  newEnchantments: [],
  pricing: null,
  pickedLibraryItem: null,
};

function describeItemDraft(values: ItemCreationValues): string {
  const name = values.name.trim();
  return name ? `new item ${name}` : 'new item';
}

const LEVEL_LABELS = ['None', 'Light', 'Medium', 'Heavy', 'X-Heavy'] as const;

export type DragTarget =
  | { kind: 'container'; id: string }
  | { kind: 'character' }
  | { kind: 'stashed' };

export interface InventoryDragApi {
  draggingId: string | null;
  hoverKey: string | null;
  hoverValid: boolean;
  onDragStart: (id: string) => void;
  onDragEnd: () => void;
  onDragOverTarget: (target: DragTarget, dt: DataTransfer | null) => void;
  onDragLeaveTarget: (target: DragTarget) => void;
  onDrop: (target: DragTarget) => void;
}

function dropMoveTarget(t: DragTarget): InventoryMoveTarget {
  if (t.kind === 'character') return { kind: 'player' };
  return t;
}

function dragTargetKey(t: DragTarget): string {
  return t.kind === 'container' ? `container:${t.id}` : t.kind;
}

/** Item rows the user can see, in displayed order: sorted, filtered, folded and grouped. */
function visibleInventoryRowIds(root: HTMLElement | null): string[] {
  if (!root) return [];
  return Array.from(root.querySelectorAll<HTMLElement>('tr[data-inventory-item-id]')).flatMap(
    (row) => (row.closest('[hidden]') ? [] : [row.dataset.inventoryItemId ?? '']),
  );
}

/** Deleted items named in the confirmation before the rest fold away. */
const DELETE_PREVIEW_COUNT = 5;

export function InventoryPanel({
  character,
  canWrite,
  anchorItemId,
  onDismissAnchor,
}: {
  character: CharacterDetail;
  canWrite: boolean;
  anchorItemId?: string | null;
  /** Clears a deep-linked item's highlight, as deselecting does for a selection. */
  onDismissAnchor?: () => void;
}) {
  const characterId = character.id;
  const campaignId = character.campaignId ?? null;
  const encumbrance = character.encumbrance;
  const items = character.inventory;
  const toasts = useToasts();
  const headerBottom = useAppHeaderBottom();
  useEffect(() => clearOpenSections, []);
  const bulkMoveMenuRef = useViewportBoundedOverlay<HTMLUListElement>(true, undefined, {
    shiftVertically: true,
    minimumTop: headerBottom,
  });
  // Group gear belongs to the campaign; Inventory only links to it and gives to it.
  const mirror = useMirroredCampaign(campaignId);
  const groupGearOn = groupGearEnabled(mirror?.campaign?.houseRules);
  const guest = useIsGuestSession();
  const [giving, setGiving] = useState<{
    campaignId: string;
    characterId: string;
    itemId: string;
  } | null>(null);
  const giveBlocked =
    !canWrite || guest
      ? 'You can no longer edit this character.'
      : giving && (giving.campaignId !== campaignId || giving.characterId !== characterId)
        ? 'The character or campaign changed.'
        : !mirror?.campaign
          ? 'You no longer have access to this campaign.'
          : !groupGearOn
            ? 'Group gear is turned off for this campaign.'
            : null;
  useEffect(() => {
    if (!giving || !giveBlocked) return;
    setGiving(null);
    toasts.push(`Give to group gear closed. ${giveBlocked}`, { kind: 'error' });
  }, [giving, giveBlocked, toasts]);

  const [filterText, setFilterText] = useState('');
  // Rows each table leaves after the name search and its column filters.
  const [shownCounts, setShownCounts] = useState({ worn: 0, stashed: 0 });
  const reportShown = (list: InventoryList) => (count: number) =>
    setShownCounts((current) =>
      current[list] === count ? current : { ...current, [list]: count },
    );
  const loadoutData = useCharacterLoadouts(characterId);
  const [editingLoadout, setEditingLoadout] = useState<{ id: string; focusName: boolean } | null>(
    null,
  );
  const editedLoadout = canWrite
    ? loadoutData.loadouts.find((loadout) => loadout.id === editingLoadout?.id)
    : undefined;
  const [sorts, setSorts] = useState(() => ({
    worn: readInventoryTablePreferences(characterId, 'worn'),
    stashed: readInventoryTablePreferences(characterId, 'stashed'),
  }));
  const [sortSaveFailed, setSortSaveFailed] = useState(false);
  const [groupedByType, setGroupedByType] = useState(() => ({
    worn: readInventoryGroupByType(characterId, 'worn'),
    stashed: readInventoryGroupByType(characterId, 'stashed'),
  }));
  function groupByType(list: InventoryList, grouped: boolean) {
    setGroupedByType((before) => ({ ...before, [list]: grouped }));
    if (!saveInventoryGroupByType(characterId, list, grouped)) setSortSaveFailed(true);
  }
  function sortBy(list: InventoryList, sort: InventorySort) {
    const current = sorts[list];
    const next: TablePreferences<InventorySort> = {
      order: [],
      sort,
      descending: current.sort === sort ? !current.descending : false,
    };
    setSorts((before) => ({ ...before, [list]: next }));
    setSortSaveFailed(!saveInventoryTablePreferences(characterId, list, next));
  }
  const [resetForAnchor, setResetForAnchor] = useState<string | null>(null);
  const revealingNewAnchor = Boolean(anchorItemId && resetForAnchor !== anchorItemId);
  useEffect(() => {
    if (anchorItemId && resetForAnchor !== anchorItemId) {
      setFilterText('');
      setResetForAnchor(anchorItemId);
    }
  }, [anchorItemId, resetForAnchor]);
  const filterActive = !revealingNewAnchor && filterText.trim().length > 0;

  const tree = useMemo(() => buildTree(items), [items]);
  const filteredTree = useMemo(
    () => filterInventoryTree(items, revealingNewAnchor ? '' : filterText),
    [items, filterText, revealingNewAnchor],
  );
  const costTotals = useMemo(() => inventoryCostTotals(items), [items]);
  const wornByParent = useMemo(
    () =>
      sortInventoryTree(
        filteredTree.byParent,
        sorts.worn.sort,
        sorts.worn.descending,
        false,
        costTotals,
      ),
    [filteredTree.byParent, sorts.worn, costTotals],
  );
  const stashedByParent = useMemo(
    () =>
      sortInventoryTree(
        filteredTree.byParent,
        sorts.stashed.sort,
        sorts.stashed.descending,
        true,
        costTotals,
      ),
    [filteredTree.byParent, sorts.stashed, costTotals],
  );
  const revealContainers = useMemo(() => {
    const ancestors = new Set<string>();
    const byId = new Map(items.map((item) => [item.id, item]));
    let parentId = byId.get(anchorItemId ?? '')?.parentId;
    while (parentId && !ancestors.has(parentId)) {
      ancestors.add(parentId);
      parentId = byId.get(parentId)?.parentId;
    }
    return ancestors;
  }, [items, anchorItemId]);
  const wornSource = flattenDFS(
    (tree.byParent.get(null) ?? []).filter((item) => item.worn),
    tree.byParent,
  );
  const stashedSource = flattenDFS(
    (tree.byParent.get(null) ?? []).filter((item) => !item.worn),
    tree.byParent,
  );
  const carriedRoots = (wornByParent.get(null) ?? []).filter((r) => r.worn);
  const stashedRoots = (stashedByParent.get(null) ?? []).filter((r) => !r.worn);
  // Type sections list direct matches only; nesting context is the container name.
  function typeGroups(list: InventoryList) {
    if (!groupedByType[list]) return null;
    const stashed = list === 'stashed';
    const listed = flattenDFS(
      stashed ? stashedRoots : carriedRoots,
      stashed ? stashedByParent : wornByParent,
    ).filter((item) => !filterActive || filteredTree.matchedIds.has(item.id));
    const { sort, descending } = sorts[list];
    return groupInventoryByType(listed, inventoryComparator(sort, descending, stashed, costTotals));
  }
  const wornGroups = typeGroups('worn');
  const stashedGroups = typeGroups('stashed');
  // Stashed groups by stash location unless grouped by type.
  const stashedLocationGroups = stashedGroups ? [] : groupInventoryByLocation(stashedRoots);

  // Selection covers only rows the user can see. Container, type and location
  // folds and both filters hide rows in the DOM, so the rendered rows are the
  // one source for range order and for reconciling after visibility changes.
  const panelRef = useRef<HTMLElement>(null);
  const visibleItemIds = useCallback(() => visibleInventoryRowIds(panelRef.current), []);
  const { selectedIds, isSelected, handleClick, toggle, retainVisible, clear, replace, count } =
    useRangeSelect(visibleItemIds);
  const hasSelection = count > 0;
  useEffect(() => {
    const root = panelRef.current;
    if (!hasSelection || !root) return;
    // Column filters live in each table, so watch the rows rather than panel state.
    const observer = new MutationObserver(retainVisible);
    observer.observe(root, {
      subtree: true,
      childList: true,
      attributes: true,
      attributeFilter: ['hidden'],
    });
    retainVisible();
    return () => observer.disconnect();
  }, [hasSelection, retainVisible]);

  // Collapsing a container or type section deselects what it hides, including
  // a deep-linked item's highlight.
  function deselectWithin(ids: ReadonlySet<string>) {
    const kept = [...selectedIds].filter((id) => !ids.has(id));
    if (kept.length !== selectedIds.size) replace(kept);
    if (anchorItemId && ids.has(anchorItemId)) onDismissAnchor?.();
  }

  // A press anywhere outside the panel (portaled overlays included, via the
  // React tree) clears the selection and any deep-link highlight.
  const pressedInside = useRef(false);
  const dismissOutside = useRef(() => {});
  dismissOutside.current = () => {
    if (selectedIds.size > 0) clear();
    if (anchorItemId) onDismissAnchor?.();
  };
  useEffect(() => {
    const onPointerDown = () => {
      const inside = pressedInside.current;
      pressedInside.current = false;
      if (!inside) dismissOutside.current();
    };
    document.addEventListener('pointerdown', onPointerDown);
    return () => document.removeEventListener('pointerdown', onPointerDown);
  }, []);

  // Add-item dialog state
  const [addOpen, setAddOpen] = useState(false);
  const addDialogRef = useDialogState(addOpen);
  // A rejected create flashes the closed dialog's form, so the visible
  // Add item button flashes with it.
  const addButtonFlash = useFlashState(`character_inventory:${characterId}:create`);
  // Closing the dialog only hides it; the partly typed item stays a durable
  // working draft until it is added or explicitly discarded.
  const creation = useSheetCreationDraft({
    collection: 'item',
    characterId,
    campaignId,
    enabled: canWrite,
    defaults: ITEM_CREATION_DEFAULTS,
    describe: describeItemDraft,
    onDiscarded: () => {
      setMoreOpen(false);
      setResolverOpen(false);
      setAddOpen(false);
    },
  });
  const { draft: addDraft, values: addValues, setField, setValues } = creation;
  const {
    name,
    qty,
    weight,
    cost,
    newLocation,
    newIsContainer,
    newIsArmor,
    newIsWeapon,
    newEquipped,
    newEnchantmentQuery,
    newEnchantments,
    pricing,
    pickedLibraryItem,
  } = addValues;
  const liveAddValues = useRef(addValues);
  liveAddValues.current = addValues;
  const [moreOpen, setMoreOpen] = useState(false);
  // A resumed draft with option values reopens them rather than hiding them.
  const hasMoreValues =
    newIsContainer ||
    newIsArmor ||
    newIsWeapon ||
    newEquipped ||
    newEnchantments.length > 0 ||
    newEnchantmentQuery !== '';
  const moreRevealed = useRef(false);
  useEffect(() => {
    if (!creation.loaded || moreRevealed.current) return;
    moreRevealed.current = true;
    if (hasMoreValues) setMoreOpen(true);
  }, [creation.loaded, hasMoreValues]);
  const {
    creating,
    flashProps,
    submit: submitNewItem,
  } = useAddEntityForm({
    entityClass: 'character_inventory',
    characterId,
    label: 'item',
  });

  // The visible selection when Delete was chosen: exactly what the dialog names.
  const [pendingDelete, setPendingDelete] = useState<readonly string[] | null>(null);
  const [deleteListExpanded, setDeleteListExpanded] = useState(false);
  const deleteListId = useId();
  const addFieldId = useId();
  const [resolverOpen, setResolverOpen] = useState(false);

  const containers = useMemo(() => items.filter((i) => i.isContainer), [items]);
  const onPlayer = useMemo(() => inventoryOnPlayer(items), [items]);
  const equipmentAvailability = useMemo(() => inventoryAvailability(items), [items]);
  // Equipped is valid only on the player.
  const newLocationOnPlayer =
    newLocation === '' || (newLocation !== 'stashed' && onPlayer.get(newLocation) === true);
  // A resumed draft can name a container deleted since it was typed.
  const newLocationExists =
    newLocation === '' || newLocation === 'stashed' || containers.some((c) => c.id === newLocation);

  const { fetchOptions, allSources, setAllSources } = useLibraryFetcher<LibraryItemOut>(
    'items',
    campaignId,
  );
  const { fetchOptions: fetchEnchantments } = useLibraryFetcher<LibraryEnchantmentOut>(
    'enchantments',
    campaignId,
  );

  function onPickLibraryItem(opt: LibraryItemOut) {
    setResolverOpen(true);
    setValues({
      pickedLibraryItem: opt,
      pricing: null,
      name: opt.name,
      ...(opt.weightLbs != null ? { weight: String(opt.weightLbs) } : {}),
      ...(opt.cost != null ? { cost: String(opt.cost) } : {}),
      ...(opt.defaultQuantity != null ? { qty: String(opt.defaultQuantity) } : {}),
      // Set (not merely enable) each facet from the pick: a second pick of
      // a plain item must clear facets left over from an earlier pick, or
      // the add would create e.g. an empty container/armor row.
      newIsArmor: opt.isArmor,
      newIsWeapon: opt.weaponData != null,
      newIsContainer: opt.isContainer,
    });
  }

  async function bulkPatch(patch: InventoryItemUpdate, label: string): Promise<void> {
    const ids = Array.from(selectedIds);
    try {
      if (patch.equipped === true && ids.some((id) => !equipmentAvailability.get(id)?.carried))
        throw new Error(
          'Move selected items on the player and set positive quantities before equipping them',
        );
      await enqueueFieldPatches(
        ids.flatMap((id) =>
          Object.entries(patch).map(([field, value]) => ({
            entityClass: 'character_inventory' as const,
            entityId: id,
            fieldPath: field,
            attemptedValue: value,
            humanName: `${label} ${field}`,
            flashKey: makeFlashKey('character_inventory', id, field),
            characterId,
          })),
        ),
      );
      toasts.push(`${label} ${ids.length} item${ids.length === 1 ? '' : 's'}`, { kind: 'success' });
    } catch (err) {
      toasts.push(`Couldn't ${label.toLowerCase()} — ${(err as Error).message}`, { kind: 'error' });
    }
  }

  async function bulkMove(target: InventoryMoveTarget, label: string): Promise<void> {
    const ids = Array.from(selectedIds);
    try {
      await moveInventoryItems({ characterId, ids, target, label });
      toasts.push(`${label} ${ids.length} item${ids.length === 1 ? '' : 's'}`, { kind: 'success' });
    } catch (err) {
      toasts.push(`Couldn't ${label.toLowerCase()} — ${(err as Error).message}`, { kind: 'error' });
    }
  }

  // Items the pending delete removes, and the contents a deleted container
  // leaves behind with the destination they move to.
  const doomed = useMemo(
    () => (pendingDelete ?? []).flatMap((id) => tree.byId.get(id) ?? []),
    [pendingDelete, tree.byId],
  );
  const keptContents = useMemo(() => {
    const doomedIds = new Set(doomed.map((entry) => entry.id));
    return items.flatMap((entry) => {
      if (!entry.parentId || !doomedIds.has(entry.parentId) || doomedIds.has(entry.id)) return [];
      // Deleting a container promotes its contents to the container's own
      // location (see promotedInventoryLocation), past any deleted ancestors.
      let holder = tree.byId.get(entry.parentId);
      let root = holder;
      while (holder && doomedIds.has(holder.id)) {
        root = holder;
        holder = holder.parentId ? tree.byId.get(holder.parentId) : undefined;
      }
      const destination = holder ? `in ${holder.name}` : root?.worn ? 'On the player' : 'Stashed';
      return [{ item: entry, destination }];
    });
  }, [doomed, items, tree.byId]);

  async function bulkDelete(): Promise<void> {
    setPendingDelete(null);
    try {
      const deletes = doomed.map(
        (target) =>
          ({
            entityClass: 'character_inventory',
            entityId: target.id,
            humanName: `item "${target.name}"`,
            characterId,
          }) as const,
      );
      await enqueueDeletes(deletes);
      clear();
      toasts.push(`Deleted ${deletes.length} item${deletes.length === 1 ? '' : 's'}`, {
        kind: 'success',
      });
    } catch (err) {
      toasts.push(`Couldn't delete selected items — ${(err as Error).message}`, { kind: 'error' });
    }
  }

  async function onCreate(e: FormEvent): Promise<void> {
    e.preventDefault();
    if (!creation.ready) return;
    if (!name.trim()) {
      toasts.push('Item name cannot be blank', { kind: 'error' });
      return;
    }
    if (!newLocationExists) {
      toasts.push('The container chosen for this item no longer exists — choose a location', {
        kind: 'error',
      });
      return;
    }
    if (pickedLibraryItem?.calculation && !pricing) {
      setResolverOpen(true);
      return;
    }
    const parsedQty = Math.floor(Number(qty));
    if (!Number.isFinite(parsedQty) || parsedQty < 1) {
      toasts.push('Quantity must be at least 1', { kind: 'error' });
      return;
    }
    const parsedWeight = weight === '' ? 0 : Number(weight);
    if (!Number.isFinite(parsedWeight)) {
      toasts.push('Weight must be a number', { kind: 'error' });
      return;
    }
    const parsedCost = cost === '' ? 0 : Number(cost);
    if (!Number.isFinite(parsedCost)) {
      toasts.push('Cost must be a number', { kind: 'error' });
      return;
    }
    const parent = newLocation === '' || newLocation === 'stashed' ? null : newLocation;
    // If a library item was picked AND the user hasn't deviated from the
    // pick's name, link the new row back to the library entry.
    const linkedLibraryId =
      pickedLibraryItem && pickedLibraryItem.name === name.trim() ? pickedLibraryItem.id : null;
    const armorFromLibrary =
      linkedLibraryId && pickedLibraryItem?.isArmor && pickedLibraryItem.armor
        ? pickedLibraryItem.armor
        : null;
    const weaponFromLibrary =
      linkedLibraryId && pickedLibraryItem?.weaponData ? pickedLibraryItem.weaponData : null;
    // Powerstone energy and magic-item data are part of the library template
    // (authors set currentEnergy to full); copied verbatim,
    // same as armor/weapon.
    const powerstoneFromLibrary =
      linkedLibraryId && pickedLibraryItem?.powerstoneData
        ? pickedLibraryItem.powerstoneData
        : null;
    const magicItemFromLibrary =
      linkedLibraryId && pickedLibraryItem?.magicItemData ? pickedLibraryItem.magicItemData : null;
    // Enchantments ride along with the library template like the other
    // magic metadata; an unlinked (hand-typed) item starts unenchanted.
    const enchantmentsFromLibrary = [
      ...(linkedLibraryId && pickedLibraryItem ? pickedLibraryItem.enchantments : []),
      ...newEnchantments,
    ];
    const requiresShieldMarker = enchantmentsFromLibrary.some(
      (entry) => entry.mechanics?.applicability === 'shield',
    );
    const containerFromLibrary =
      linkedLibraryId && pickedLibraryItem?.isContainer ? pickedLibraryItem : null;
    //  Mirrors the armor-from-library / default-armor fallback: checking
    //  "Weapon" without a library pick still creates a real (empty) weapon
    //  so AttacksCard recognises the row immediately — otherwise the user
    //  would check "Weapon", save, and see no weapon until they open Edit.
    const weaponDefault = {
      damage: undefined,
      reach: null,
      parry: null,
      stRequired: null,
      skill: null,
      db: requiresShieldMarker ? 0 : null,
      ranged: null,
      notes: null,
    };

    const submitted = addValues;
    // Include every column on the LocalCharacterInventory row so the
    // encumbrance computation (which reads e.g. hideawayCapacityLbs from
    // the Dexie row) doesn't see `undefined` values and emit NaN.
    await submitNewItem(
      {
        characterId,
        name: name.trim(),
        quantity: Math.max(1, parsedQty),
        weightLbs: parsedWeight,
        cost: parsedCost,
        notes: null,
        parentId: parent,
        externalLocation: null,
        worn: newLocation === '',
        equipped: newEquipped && newLocationOnPlayer,
        isContainer: newIsContainer,
        // Gated on the facet, not just the pick: encumbrance applies
        // these to carried root items regardless of isContainer, so a pick
        // whose Container chip was toggled off must not smuggle in an
        // invisible weight reduction.
        hideawayCapacityLbs: newIsContainer ? (containerFromLibrary?.hideawayCapacityLbs ?? 0) : 0,
        weightReductionPercent: newIsContainer
          ? (containerFromLibrary?.weightReductionPercent ?? 0)
          : 0,
        isArmor: newIsArmor,
        armor: newIsArmor
          ? (armorFromLibrary ?? {
              locations: [],
              dr: 0,
              drCrushing: null,
              typedDr: {},
              flexible: false,
              frontOnly: false,
              backOnly: false,
              db: null,
              notes: null,
            })
          : null,
        weaponData: newIsWeapon
          ? {
              ...(weaponFromLibrary ?? weaponDefault),
              ...(requiresShieldMarker && weaponFromLibrary?.db == null ? { db: 0 } : {}),
            }
          : null,
        powerstoneData: powerstoneFromLibrary,
        magicItemData: magicItemFromLibrary,
        enchantments: enchantmentsFromLibrary,
        libraryItemId: linkedLibraryId,
        pricingResolution: linkedLibraryId ? pricing : null,
      },
      () => {
        // AGENTS.md rule 1: only fields still holding the submitted value
        // reset. If anything was edited during the await, the dialog and the
        // remaining draft stay as the user left them.
        const untouched = (Object.keys(submitted) as (keyof ItemCreationValues)[]).every((key) =>
          draftValuesEqual(liveAddValues.current[key], submitted[key]),
        );
        creation.clearSubmitted(submitted);
        if (untouched) {
          setMoreOpen(false);
          setResolverOpen(false);
          setAddOpen(false);
        }
      },
    );
  }

  // Containers eligible as a bulk-move target — the shared move checks exclude
  // every selected item and its descendants to avoid cycles.
  const bulkMoveTargets = useMemo(
    () => (count === 0 ? [] : moveTargetContainers(items, selectedIds)),
    [items, selectedIds, count],
  );

  // ── Drag & drop ────────────────────────────────────────────────────────
  const draggedIdRef = useRef<string | null>(null);
  const [draggingId, setDraggingId] = useState<string | null>(null);
  const [hoverKey, setHoverKey] = useState<string | null>(null);
  const [hoverValid, setHoverValid] = useState(true);

  function validateDrop(target: DragTarget): { ok: boolean; reason: string } {
    const draggedId = draggedIdRef.current;
    if (!draggedId) return { ok: false, reason: 'Nothing being dragged.' };
    const dragged = items.find((i) => i.id === draggedId);
    if (!dragged) return { ok: false, reason: 'Dragged item not found.' };
    const blocked = moveBlockReason(items, draggedId, dropMoveTarget(target));
    if (blocked) return { ok: false, reason: blocked };
    return { ok: true, reason: '' };
  }

  const dragApi: InventoryDragApi = {
    draggingId,
    hoverKey,
    hoverValid,
    onDragStart: (id) => {
      draggedIdRef.current = id;
      setDraggingId(id);
      setHoverKey(null);
    },
    onDragEnd: () => {
      draggedIdRef.current = null;
      setDraggingId(null);
      setHoverKey(null);
    },
    onDragOverTarget: (target, dt) => {
      if (!draggedIdRef.current) return;
      const v = validateDrop(target);
      const key = dragTargetKey(target);
      if (dt) dt.dropEffect = v.ok ? 'move' : 'none';
      if (hoverKey !== key) setHoverKey(key);
      if (hoverValid !== v.ok) setHoverValid(v.ok);
    },
    onDragLeaveTarget: (target) => {
      const key = dragTargetKey(target);
      setHoverKey((prev) => (prev === key ? null : prev));
    },
    onDrop: (target) => {
      const draggedId = draggedIdRef.current;
      if (!draggedId) {
        setHoverKey(null);
        return;
      }
      const v = validateDrop(target);
      draggedIdRef.current = null;
      setDraggingId(null);
      setHoverKey(null);
      if (!v.ok) {
        toasts.push(v.reason, { kind: 'error' });
        return;
      }
      // A root item dropped back on its own section has nowhere to move.
      const dragged = items.find((i) => i.id === draggedId);
      if (
        target.kind !== 'container' &&
        dragged?.parentId == null &&
        dragged?.worn === (target.kind === 'character')
      )
        return;
      void moveInventoryItems({
        characterId,
        ids: [draggedId],
        target: dropMoveTarget(target),
        label: 'Moved',
      }).catch((err) => {
        toasts.push(`Couldn't move item — ${(err as Error).message}`, { kind: 'error' });
      });
    },
  };

  // Selected items, used to drive the "majority" pressed state of the
  // Equipped toggle in the bulk header; location changes use the move menu.
  const selectedItems = useMemo(
    () => items.filter((i) => selectedIds.has(i.id)),
    [items, selectedIds],
  );
  const majorityEquipped =
    selectedItems.length > 0 &&
    selectedItems.filter((i) => i.equipped).length * 2 >= selectedItems.length;

  const sumRaw = items.reduce((acc, i) => acc + i.weightLbs * i.quantity, 0);
  const totalCost = items.reduce((acc, i) => acc + i.cost * i.quantity, 0);

  // Aggregate counts/weight/cost for items in the Stashed section.
  const stashedSubtree = useMemo(
    () => flattenDFS(stashedRoots, tree.byParent),
    [stashedRoots, tree.byParent],
  );
  const stashedCount = stashedSubtree.reduce((acc, i) => acc + i.quantity, 0);
  const stashedWeight = stashedSubtree.reduce((acc, i) => acc + i.weightLbs * i.quantity, 0);
  const stashedCost = stashedSubtree.reduce((acc, i) => acc + i.cost * i.quantity, 0);

  const skillNames = character.skills.map((s) => skillDisplayName(s.name, s.specialization));
  function rowProps(inStashed: boolean) {
    return {
      byParent: inStashed ? stashedByParent : wornByParent,
      costTotals,
      equipmentAvailability,
      isSelected,
      onRowClick: handleClick,
      onToggleSelect: toggle,
      canEdit: canWrite,
      campaignId,
      skillNames,
      fetchEnchantmentOptions: fetchEnchantments,
      expandContainers: filterActive,
      revealContainers,
      highlightItemId: anchorItemId ?? null,
      onCollapse: (containerId: string) =>
        deselectWithin(descendantsOf(containerId, tree.byParent)),
      ...(canWrite ? { drag: dragApi } : {}),
      ...(inStashed ? { inStashed: true } : {}),
    };
  }

  function renderRows(rootList: InventoryItemOut[], opts: { inStashed?: boolean } = {}): ReactNode {
    const shared = rowProps(Boolean(opts.inStashed));
    return (
      <tbody>
        {rootList.map((r) => (
          <InventoryRow key={r.id} {...shared} item={r} depth={0} />
        ))}
      </tbody>
    );
  }

  function renderGroups(list: InventoryList, groups: ReturnType<typeof typeGroups>): ReactNode {
    const shared = rowProps(list === 'stashed');
    return groups?.map((group) => (
      <InventoryTypeGroup
        key={group.type}
        characterId={characterId}
        list={list}
        group={group}
        byId={tree.byId}
        revealItemId={anchorItemId ?? null}
        forceOpen={filterActive}
        onCollapse={deselectWithin}
        rowProps={shared}
      />
    ));
  }

  const tableHead = (list: InventoryList) => (
    <thead>
      <tr className="text-base-content/50 text-[10px] uppercase tracking-wider">
        <SortableHeader<InventorySort>
          label="Item"
          filterLabel="Item type"
          sort="item"
          preferences={sorts[list]}
          onSort={(sort) => sortBy(list, sort)}
          grouping={{
            label: 'Group by type',
            active: groupedByType[list],
            onChange: (grouped) => groupByType(list, grouped),
          }}
        />
        <SortableHeader<InventorySort>
          label="Qty"
          sort="qty"
          rangeStep={1}
          preferences={sorts[list]}
          onSort={(sort) => sortBy(list, sort)}
          headerClassName="text-right"
        />
        <SortableHeader<InventorySort>
          label="Wt"
          sort="wt"
          rangeStep={0.1}
          preferences={sorts[list]}
          onSort={(sort) => sortBy(list, sort)}
          headerClassName="text-right"
        />
        <SortableHeader<InventorySort>
          label="Cost"
          sort="cost"
          rangeStep={1}
          preferences={sorts[list]}
          onSort={(sort) => sortBy(list, sort)}
          headerClassName="text-right"
        />
        <th scope="col">
          <span className="sr-only">Item details</span>
        </th>
      </tr>
    </thead>
  );

  return (
    <section
      ref={panelRef}
      className="card border border-base-300/60 bg-base-100 rounded-2xl overflow-visible"
      onPointerDownCapture={() => {
        pressedInside.current = true;
      }}
    >
      {character.libraryEffectsKnown !== false && (
        <header className="flex flex-wrap items-baseline gap-2 border-b border-base-300/60 px-2 py-2 sm:px-5 sm:py-3 text-sm">
          <span className="num text-base-content/60">
            {formatEquipmentNumber(encumbrance.playerWeightLbs)} lbs
          </span>
          <span className="text-base-content/40">·</span>
          <InfoTooltip
            content={
              <div className="grid gap-1.5">
                <div className="font-semibold text-base-content">Basic Lift</div>
                <div>
                  How much you can lift overhead with one hand for a second. Drives encumbrance,
                  hand-to-hand damage, and shove distance.
                </div>
                <div className="num text-base-content/60">
                  BL = ST² ÷ 5 ={' '}
                  <span className="text-base-content">
                    {formatEquipmentNumber(encumbrance.basicLift)} lbs
                  </span>
                </div>
              </div>
            }
          >
            <span className="num text-base-content/60">
              BL {formatEquipmentNumber(encumbrance.basicLift)} lbs
            </span>
          </InfoTooltip>
          <span className="text-base-content/40">·</span>
          <InfoTooltip
            content={
              <div className="grid gap-1.5">
                <div className="font-semibold text-base-content">Encumbrance</div>
                <div className="text-base-content/60">
                  Carried weight relative to your Basic Lift.
                </div>
                <ul className="num grid gap-0.5">
                  {[
                    { label: 'None', from: 0, to: encumbrance.basicLift, level: 0 },
                    {
                      label: 'Light',
                      from: encumbrance.basicLift,
                      to: encumbrance.basicLift * 2,
                      level: 1,
                    },
                    {
                      label: 'Medium',
                      from: encumbrance.basicLift * 2,
                      to: encumbrance.basicLift * 3,
                      level: 2,
                    },
                    {
                      label: 'Heavy',
                      from: encumbrance.basicLift * 3,
                      to: encumbrance.basicLift * 6,
                      level: 3,
                    },
                    {
                      label: 'X-Heavy',
                      from: encumbrance.basicLift * 6,
                      to: encumbrance.basicLift * 10,
                      level: 4,
                    },
                  ].map((row) => (
                    <li
                      key={row.label}
                      className={`flex justify-between gap-3 ${
                        row.level === encumbrance.level
                          ? 'text-base-content font-semibold'
                          : 'text-base-content/60'
                      }`}
                    >
                      <span>{row.label}</span>
                      <span>
                        {row.from.toFixed(1)} – {row.to.toFixed(1)} lbs
                      </span>
                    </li>
                  ))}
                </ul>
              </div>
            }
          >
            <span className="inline-flex items-center gap-1">
              Encumbrance{' '}
              <span className="font-semibold text-base-content">
                {LEVEL_LABELS[encumbrance.level]}
              </span>
            </span>
          </InfoTooltip>
        </header>
      )}

      {(items.length > 0 || canWrite) && (
        // While items are selected the toolbar sticks below the header, so
        // Move to stays in reach of rows far down a long inventory.
        <div
          className={`flex flex-wrap items-center gap-2 border-b border-base-300/60 px-2 sm:px-5 py-2 ${
            canWrite && count > 0 ? 'sticky z-20 bg-base-100 shadow-sm' : ''
          }`}
          style={
            canWrite && count > 0
              ? { top: 'calc(var(--sheet-sticky-offset, 1rem) - 1rem)' }
              : undefined
          }
        >
          {items.length > 0 && (
            <>
              <input
                type="search"
                className="input input-bordered input-sm min-w-32 flex-1 sm:max-w-xs"
                value={filterText}
                onChange={(event) => setFilterText(event.target.value)}
                placeholder="Filter item names…"
                aria-label="Filter inventory"
              />
              {filterActive && (
                <button
                  type="button"
                  className="btn btn-ghost btn-xs"
                  onClick={() => setFilterText('')}
                >
                  Clear
                </button>
              )}
              <output className="text-xs text-muted" aria-live="polite">
                {shownCounts.worn + shownCounts.stashed} of {items.length}
              </output>
            </>
          )}
          {canWrite && count > 0 && (
            <div className="flex flex-wrap items-center gap-2 rounded-field bg-primary/5 px-2 py-1 text-sm">
              <span className="num font-medium">{count} selected</span>
              <button
                type="button"
                onClick={clear}
                className="btn btn-ghost btn-xs text-base-content/60"
              >
                Clear
              </button>
              <button
                type="button"
                aria-pressed={majorityEquipped}
                onClick={() =>
                  void bulkPatch(
                    { equipped: !majorityEquipped },
                    majorityEquipped ? 'Unequipped' : 'Equipped',
                  )
                }
                className={`btn btn-sm ${majorityEquipped ? 'btn-primary' : ''}`}
              >
                Equipped
              </button>
              <div className="dropdown dropdown-end">
                <button type="button" className="btn btn-sm">
                  Move to ▾
                </button>
                <ul
                  ref={bulkMoveMenuRef}
                  style={{
                    marginRight: 'calc(0px - var(--viewport-overlay-shift-x, 0px))',
                    marginTop: 'var(--viewport-overlay-shift-y, 0px)',
                    maxHeight:
                      'min(18rem, calc(100dvh - 1rem), var(--viewport-overlay-available-height, 100dvh))',
                  }}
                  className="dropdown-content menu menu-sm z-30 flex-nowrap [&>li]:shrink-0 w-56 max-w-[min(calc(100dvw-1rem),var(--viewport-overlay-available-width,calc(100dvw-1rem)))] [overflow-wrap:anywhere] overflow-y-auto rounded-box border border-base-300/60 bg-base-100 shadow-lg"
                >
                  <li>
                    <button
                      type="button"
                      className="text-primary font-medium"
                      onClick={() => void bulkMove({ kind: 'player' }, 'Moved on the player:')}
                    >
                      On the player
                    </button>
                  </li>
                  <li>
                    <button
                      type="button"
                      className="text-primary font-medium"
                      onClick={() => void bulkMove({ kind: 'stashed' }, 'Moved to Stashed:')}
                    >
                      Stashed
                    </button>
                  </li>
                  {!giveBlocked && campaignId && (
                    <li>
                      <button
                        type="button"
                        className="text-primary font-medium"
                        disabled={count !== 1}
                        onClick={() => {
                          const itemId = selectedIds.values().next().value;
                          if (itemId) setGiving({ campaignId, characterId, itemId });
                        }}
                      >
                        <span>
                          Group gear…
                          {count !== 1 && (
                            <span className="block text-xs font-normal text-base-content/60">
                              Select one item to give it
                            </span>
                          )}
                        </span>
                      </button>
                    </li>
                  )}
                  <li className="border-b border-base-300/60 my-1" aria-hidden />
                  {bulkMoveTargets.length === 0 && (
                    <li className="text-base-content/40 text-xs px-2 py-1">No other containers</li>
                  )}
                  {bulkMoveTargets.map((c) => (
                    <li key={c.id}>
                      <button
                        type="button"
                        onClick={() =>
                          void bulkMove({ kind: 'container', id: c.id }, `Moved to ${c.name}:`)
                        }
                      >
                        {c.name}
                      </button>
                    </li>
                  ))}
                </ul>
              </div>
              <button
                type="button"
                onClick={() => {
                  setDeleteListExpanded(false);
                  setPendingDelete(visibleItemIds().filter((id) => selectedIds.has(id)));
                }}
                className="btn btn-sm btn-error btn-outline"
              >
                Delete {count}
              </button>
            </div>
          )}
          <div className="ml-auto flex flex-wrap items-center justify-end gap-2">
            {groupGearOn && campaignId && (
              <Link className="btn btn-sm" to={groupGearPath(campaignId, characterId)}>
                Group gear
              </Link>
            )}
            {(canWrite || loadoutData.loadouts.length > 0) && (
              <LoadoutsMenu
                characterId={characterId}
                canWrite={canWrite}
                items={items}
                basicLift={
                  character.libraryEffectsKnown === false ? undefined : encumbrance?.basicLift
                }
                data={loadoutData}
                onEdit={(loadoutId, created) =>
                  setEditingLoadout({ id: loadoutId, focusName: created === true })
                }
              />
            )}
            {canWrite && (
              <button
                type="button"
                {...addButtonFlash.flashProps}
                className="field-rollback-flash btn btn-sm btn-primary"
                onClick={() => setAddOpen(true)}
              >
                {addDraft.dirty ? creationToggleLabel(false, true, 'item') : 'Add item'}
              </button>
            )}
          </div>
        </div>
      )}

      {editedLoadout && (
        <div className="px-2 pt-2 sm:px-5">
          <LoadoutEditor
            key={editedLoadout.id}
            characterId={characterId}
            loadout={editedLoadout}
            items={items}
            focusName={editingLoadout?.focusName ?? false}
            onClose={() => setEditingLoadout(null)}
          />
        </div>
      )}

      {sortSaveFailed && (
        <output className="block px-2 pt-2 text-xs text-warning sm:px-5">
          This browser could not save the inventory sort. It will reset when you leave this page.
        </output>
      )}

      {items.length === 0 && (
        <div className="p-8 text-center text-base-content/60 text-sm">No items yet.</div>
      )}

      {items.length > 0 && (
        <div className="px-0 py-2 space-y-3 sm:px-5 sm:py-4 sm:space-y-6">
          <section
            onDragEnter={
              canWrite
                ? (e) => {
                    if (!draggedIdRef.current) return;
                    e.preventDefault();
                  }
                : undefined
            }
            onDragOver={
              canWrite
                ? (e) => {
                    if (!draggedIdRef.current) return;
                    e.preventDefault();
                    dragApi.onDragOverTarget({ kind: 'character' }, e.dataTransfer);
                  }
                : undefined
            }
            onDragLeave={
              canWrite
                ? (e) => {
                    if (e.currentTarget !== e.target) return;
                    dragApi.onDragLeaveTarget({ kind: 'character' });
                  }
                : undefined
            }
            onDrop={
              canWrite
                ? (e) => {
                    e.preventDefault();
                    dragApi.onDrop({ kind: 'character' });
                  }
                : undefined
            }
            className={`rounded-xl py-2 transition-colors ${
              hoverKey === 'character'
                ? hoverValid
                  ? 'ring-2 ring-success/40 bg-success/5'
                  : 'ring-2 ring-error/40 bg-error/5'
                : ''
            }`}
          >
            <div className="flex items-baseline justify-between mb-2">
              <h3 className="font-display text-lg">On the player</h3>
              <span className="label-eyebrow">
                {shownCounts.worn} item{shownCounts.worn === 1 ? '' : 's'}
              </span>
            </div>
            {carriedRoots.length === 0 ? (
              <p className="text-base-content/60 text-sm">
                {filterActive
                  ? 'No matching items on the player.'
                  : 'Nothing on the player. Drop items here to carry them.'}
              </p>
            ) : (
              <div className="overflow-x-auto rounded-xl border border-base-300/60">
                <Table
                  preferenceKey={`${character.id}:inventory:worn`}
                  filterRows={wornSource.map((item) =>
                    inventoryFilterValues(item, false, costTotals),
                  )}
                  searchRows={wornSource
                    .filter((item) => !filterActive || filteredTree.matchedIds.has(item.id))
                    .map((item) => inventoryFilterValues(item, false, costTotals))}
                  onMatchCountChange={reportShown('worn')}
                  aria-label="Carried inventory"
                  className="table table-zebra inventory-table"
                >
                  {tableHead('worn')}
                  {wornGroups ? renderGroups('worn', wornGroups) : renderRows(carriedRoots)}
                </Table>
              </div>
            )}
          </section>

          <section
            onDragEnter={
              canWrite
                ? (e) => {
                    if (!draggedIdRef.current) return;
                    e.preventDefault();
                  }
                : undefined
            }
            onDragOver={
              canWrite
                ? (e) => {
                    if (!draggedIdRef.current) return;
                    e.preventDefault();
                    dragApi.onDragOverTarget({ kind: 'stashed' }, e.dataTransfer);
                  }
                : undefined
            }
            onDragLeave={
              canWrite
                ? (e) => {
                    if (e.currentTarget !== e.target) return;
                    dragApi.onDragLeaveTarget({ kind: 'stashed' });
                  }
                : undefined
            }
            onDrop={
              canWrite
                ? (e) => {
                    e.preventDefault();
                    dragApi.onDrop({ kind: 'stashed' });
                  }
                : undefined
            }
            className={`rounded-xl py-2 transition-colors ${
              hoverKey === 'stashed'
                ? hoverValid
                  ? 'ring-2 ring-success/40 bg-success/5'
                  : 'ring-2 ring-error/40 bg-error/5'
                : ''
            }`}
          >
            <div className="flex items-baseline justify-between gap-3 mb-2 flex-wrap">
              <h3 className="font-display text-lg">Stashed</h3>
              <span className="num text-xs text-base-content/60 flex items-baseline gap-3">
                <span>
                  <span className="text-base-content/40">qty </span>
                  <span className="font-semibold text-base-content">{stashedCount}</span>
                </span>
                <span>
                  <span className="text-base-content/40">wt </span>
                  <span className="font-semibold text-base-content">
                    {formatEquipmentNumber(stashedWeight)} lb
                  </span>
                </span>
                <span>
                  <span className="text-base-content/40">cost </span>
                  <span className="font-semibold text-base-content">
                    {formatEquipmentNumber(stashedCost)}
                  </span>
                </span>
              </span>
            </div>
            {stashedRoots.length === 0 ? (
              <p className="text-base-content/60 text-sm">
                {filterActive
                  ? 'No matching stashed items.'
                  : 'Nothing stashed. Drop items here to set them aside.'}
              </p>
            ) : (
              <div className="overflow-x-auto rounded-xl border border-base-300/60">
                <Table
                  preferenceKey={`${character.id}:inventory:stashed`}
                  filterRows={stashedSource.map((item) =>
                    inventoryFilterValues(item, true, costTotals),
                  )}
                  searchRows={stashedSource
                    .filter((item) => !filterActive || filteredTree.matchedIds.has(item.id))
                    .map((item) => inventoryFilterValues(item, true, costTotals))}
                  onMatchCountChange={reportShown('stashed')}
                  aria-label="Stashed inventory"
                  className="table table-zebra inventory-table"
                >
                  {tableHead('stashed')}
                  {stashedGroups
                    ? renderGroups('stashed', stashedGroups)
                    : stashedLocationGroups.map((group) => (
                        <InventoryLocationGroup
                          key={group.key}
                          characterId={characterId}
                          group={group}
                          byParent={stashedByParent}
                          revealItemId={anchorItemId ?? null}
                          forceOpen={filterActive}
                          onCollapse={deselectWithin}
                          rowProps={rowProps(true)}
                        />
                      ))}
                </Table>
              </div>
            )}
          </section>

          <div className="flex flex-wrap items-baseline gap-4 border-t border-base-300/60 pt-3 text-xs">
            <span className="label-eyebrow">Totals</span>
            {character.libraryEffectsKnown === false && (
              <span className="num">
                <span className="text-base-content/40">encumbrance </span>
                <span className="font-semibold text-base-content">unavailable</span>
              </span>
            )}
            <span className="num">
              <span className="text-base-content/40">raw </span>
              {formatEquipmentNumber(sumRaw)} lb
            </span>
            <span className="num">
              <span className="text-base-content/40">cost </span>
              {formatEquipmentNumber(totalCost)}
            </span>
          </div>
        </div>
      )}

      {canWrite && (
        <dialog
          ref={addDialogRef}
          className="modal"
          aria-label="Add item"
          onClose={() => setAddOpen(false)}
          onCancel={() => setAddOpen(false)}
        >
          <form
            {...flashProps}
            onSubmit={(e) => void onCreate(e)}
            className={`modal-box field-rollback-flash flex w-[calc(var(--dialog-viewport-width,100dvw)-2rem)] max-w-2xl max-h-[calc(var(--dialog-viewport-height,100dvh)-2rem)] flex-col gap-3 overflow-y-auto border border-base-300 bg-base-100 ${draftAccentClass(addDraft.dirty)}`}
          >
            <header className="flex items-center justify-between gap-2">
              <h3 className="font-display text-xl">Add item</h3>
              <button
                type="button"
                className="btn btn-ghost btn-sm btn-square min-h-11 min-w-11"
                aria-label="Close add item"
                onClick={() => setAddOpen(false)}
              >
                <AppIcon name="close" size={18} />
              </button>
            </header>
            {resolverOpen && pickedLibraryItem && campaignId && (
              <PricingResolver
                campaignId={campaignId}
                section="items"
                entry={pickedLibraryItem}
                initial={pricing}
                onCancel={() => setResolverOpen(false)}
                onResolve={(resolution) => {
                  setValues({
                    pricing: resolution,
                    cost: String(resolution.outputs.cost),
                    weight: String(resolution.outputs.weightLbs),
                  });
                  setResolverOpen(false);
                }}
              />
            )}
            {pricing && (
              <button type="button" className="btn btn-sm" onClick={() => setResolverOpen(true)}>
                Change pricing choices
              </button>
            )}
            <div className="flex flex-wrap items-end gap-2">
              <div className="flex min-w-[200px] flex-1 flex-col gap-1 text-sm">
                <label htmlFor={`${addFieldId}-name`} className="label-eyebrow">
                  Item name
                </label>
                {campaignId ? (
                  <LibraryAutocomplete<LibraryItemOut>
                    value={name}
                    onChange={(v) => {
                      if (pickedLibraryItem && v !== pickedLibraryItem.name) {
                        setValues({ name: v, pickedLibraryItem: null, pricing: null });
                        setResolverOpen(false);
                      } else {
                        setField('name', v);
                      }
                    }}
                    onPick={onPickLibraryItem}
                    fetchOptions={fetchOptions}
                    sourceSelection={
                      campaignId && setAllSources
                        ? { allSources, onChange: setAllSources }
                        : undefined
                    }
                    getOptionKey={(o) => o.id}
                    renderOption={(o) => (
                      <div className="flex items-baseline justify-between gap-2">
                        <span className="font-medium">{o.name}</span>
                        <span className="text-xs text-base-content/60">
                          {o.category} ·{' '}
                          {pricingDisplayValue(o.calculation, 'weightLbs', o.weightLbs) ??
                            'Calculated'}{' '}
                          lb ·{' '}
                          {pricingDisplayValue(o.calculation, 'cost', o.cost) == null
                            ? 'Calculated cost'
                            : `${pricingDisplayValue(o.calculation, 'cost', o.cost)}`}
                        </span>
                      </div>
                    )}
                    placeholder="Type to search the library"
                    inputProps={{ id: `${addFieldId}-name` }}
                  />
                ) : (
                  <input
                    id={`${addFieldId}-name`}
                    value={name}
                    onChange={(e) => setField('name', e.target.value)}
                    className="input input-sm input-bordered w-full min-w-0"
                  />
                )}
              </div>
              <label className="flex w-20 min-w-0 flex-col gap-1 text-sm">
                <span className="label-eyebrow">Quantity</span>
                <input
                  value={qty}
                  inputMode="numeric"
                  onChange={(e) => setField('qty', e.target.value)}
                  className="num input input-sm input-bordered w-full min-w-0 text-right"
                />
              </label>
              <label className="flex w-24 min-w-0 flex-col gap-1 text-sm">
                <span className="label-eyebrow">Weight (lb)</span>
                <input
                  value={weight}
                  inputMode="decimal"
                  onChange={(e) => setField('weight', e.target.value)}
                  className="num input input-sm input-bordered w-full min-w-0 text-right"
                />
              </label>
              <label className="flex w-24 min-w-0 flex-col gap-1 text-sm">
                <span className="label-eyebrow">Cost ($)</span>
                <input
                  value={cost}
                  inputMode="decimal"
                  onChange={(e) => setField('cost', e.target.value)}
                  className="num input input-sm input-bordered w-full min-w-0 text-right"
                />
              </label>
              <label className="flex min-w-0 max-w-full flex-col gap-1 text-sm">
                <span className="label-eyebrow">Location</span>
                <select
                  value={newLocation}
                  onChange={(e) => setField('newLocation', e.target.value)}
                  className="select select-sm select-bordered max-w-full min-w-0"
                >
                  {!newLocationExists && (
                    <option value={newLocation} disabled>
                      Container no longer exists
                    </option>
                  )}
                  <option value="">On the player</option>
                  <option value="stashed">Stashed</option>
                  {containers.map((c) => (
                    <option key={c.id} value={c.id}>
                      in {c.name}
                    </option>
                  ))}
                </select>
              </label>
              <button
                type="button"
                onClick={() => setMoreOpen((o) => !o)}
                className="btn btn-ghost btn-sm text-base-content/60"
                aria-expanded={moreOpen}
              >
                {moreOpen ? 'Less' : 'More'} options
              </button>
            </div>
            {moreOpen && (
              <div className="flex flex-wrap items-center gap-4 border-t border-base-300/60 pt-2 text-xs">
                <FacetChipRow
                  facets={['container', 'armor', 'weapon']}
                  active={{
                    container: newIsContainer,
                    armor: newIsArmor,
                    weapon: newIsWeapon,
                    // Not independently toggleable here (no manual "add a
                    // powerstone" control in the quick-add form); reflects
                    // whether the linked library pick carries that data,
                    // the same data onCreate copies onto the new row.
                    powerstone: pickedLibraryItem?.powerstoneData != null,
                    magicItem: pickedLibraryItem?.magicItemData != null,
                  }}
                  onToggle={(facet, next) => {
                    if (facet === 'container') setField('newIsContainer', next);
                    else if (facet === 'armor') setField('newIsArmor', next);
                    else if (facet === 'weapon') setField('newIsWeapon', next);
                  }}
                />
                <div className="flex items-center gap-2">
                  <label className="flex items-center gap-2">
                    <input
                      type="checkbox"
                      className="checkbox checkbox-sm"
                      checked={newEquipped && newLocationOnPlayer}
                      disabled={!newLocationOnPlayer}
                      aria-describedby={
                        newLocationOnPlayer ? undefined : 'inventory-add-equipped-note'
                      }
                      onChange={(e) => setField('newEquipped', e.target.checked)}
                    />
                    <span>Equipped</span>
                  </label>
                  {!newLocationOnPlayer && (
                    <span id="inventory-add-equipped-note" className="text-base-content/60">
                      Only items on the player can be equipped.
                    </span>
                  )}
                </div>
                {campaignId && (
                  <div className="min-w-[16rem] flex-1">
                    <LibraryAutocomplete<LibraryEnchantmentOut>
                      value={newEnchantmentQuery}
                      onChange={(query) => setField('newEnchantmentQuery', query)}
                      onPick={(definition) => {
                        setValues({
                          newEnchantments: [
                            ...newEnchantments,
                            {
                              spellName: definition.name,
                              definitionId: definition.id,
                              definitionRevision: definition.revision,
                              definitionSource: definition.source,
                              mechanics: {
                                applicability: definition.applicability,
                                effects: definition.effects,
                                levels: definition.levels,
                                stackingPolicy: definition.stackingPolicy,
                              },
                            },
                          ],
                          newEnchantmentQuery: '',
                          ...(definition.applicability === 'armor' ? { newIsArmor: true } : {}),
                          ...(definition.applicability === 'weapon' ||
                          definition.applicability === 'shield'
                            ? { newIsWeapon: true }
                            : {}),
                        });
                      }}
                      fetchOptions={fetchEnchantments}
                      getOptionKey={(option) => option.id}
                      renderOption={(option) => (
                        <div className="flex items-baseline justify-between gap-2">
                          <span className="font-medium">{option.name}</span>
                          <span className="text-base-content/60 text-xs">
                            {option.applicability}
                          </span>
                        </div>
                      )}
                      placeholder="Attach campaign enchantment"
                      aria-label="Attach campaign enchantment"
                    />
                  </div>
                )}
                {newEnchantments.map((enchantment, index) => (
                  <span
                    key={`${enchantment.definitionId ?? enchantment.spellName}:${index}`}
                    className="badge badge-secondary gap-1"
                  >
                    {enchantment.spellName}
                    <button
                      type="button"
                      aria-label={`Remove ${enchantment.spellName}`}
                      onClick={() =>
                        setField(
                          'newEnchantments',
                          newEnchantments.filter((_, entryIndex) => entryIndex !== index),
                        )
                      }
                    >
                      ×
                    </button>
                  </span>
                ))}
              </div>
            )}
            <footer className="modal-action mt-1 items-center">
              <DraftStatus draft={addDraft} className="mr-auto" />
              {addDraft.dirty && (
                <button
                  type="button"
                  className="btn btn-sm btn-ghost"
                  onClick={creation.requestDiscard}
                >
                  Discard draft
                </button>
              )}
              <button
                type="button"
                className="btn btn-sm btn-ghost"
                onClick={() => setAddOpen(false)}
              >
                Close
              </button>
              <button
                type="submit"
                disabled={creating || !creation.ready}
                className="btn btn-sm btn-primary"
              >
                Add
              </button>
            </footer>
          </form>
        </dialog>
      )}

      {creation.discardDialog}
      {giving && !giveBlocked && (
        <GiveToGroupGearDialog
          campaignId={giving.campaignId}
          characterId={giving.characterId}
          characterName={character.name}
          items={items}
          itemId={giving.itemId}
          loadouts={loadoutData.loadouts}
          onClose={(given) => {
            setGiving(null);
            if (given) clear();
          }}
        />
      )}

      <ConfirmDialog
        open={pendingDelete !== null}
        title={
          doomed.length === 1 && doomed[0]
            ? `Delete ${doomed[0].name}?`
            : `Delete ${doomed.length} items?`
        }
        confirmLabel="Delete"
        tone="error"
        onConfirm={() => void bulkDelete()}
        onCancel={() => setPendingDelete(null)}
      >
        <div className="grid gap-2">
          <p>
            {doomed.length === 1 ? 'This item' : 'These items'} will be permanently removed from
            this character's inventory.
          </p>
          {doomed.length > 1 && (
            <div>
              <ul id={deleteListId} className="list-disc pl-5">
                {(deleteListExpanded ? doomed : doomed.slice(0, DELETE_PREVIEW_COUNT)).map(
                  (entry) => (
                    <li key={entry.id}>
                      {entry.name}
                      {entry.quantity !== 1 && <span className="num"> ×{entry.quantity}</span>}
                    </li>
                  ),
                )}
              </ul>
              {doomed.length > DELETE_PREVIEW_COUNT && (
                <button
                  type="button"
                  className="btn btn-ghost btn-xs mt-1"
                  aria-expanded={deleteListExpanded}
                  aria-controls={deleteListId}
                  onClick={() => setDeleteListExpanded((expanded) => !expanded)}
                >
                  {deleteListExpanded
                    ? 'Show fewer'
                    : `Show ${doomed.length - DELETE_PREVIEW_COUNT} more`}
                </button>
              )}
            </div>
          )}
          {keptContents.length > 0 && (
            <>
              <p>Unselected contents are kept and move out of the deleted containers:</p>
              <ul className="list-disc pl-5" aria-label="Contents kept">
                {keptContents.map(({ item: entry, destination }) => (
                  <li key={entry.id}>
                    {entry.name} <span className="text-base-content/70">→ {destination}</span>
                  </li>
                ))}
              </ul>
            </>
          )}
        </div>
      </ConfirmDialog>
    </section>
  );
}
