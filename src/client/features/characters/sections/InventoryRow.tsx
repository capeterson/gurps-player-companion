import {
  TableRow,
  useTableFiltersActive,
  useTableRowMatches,
} from '../../../components/ui/Table.tsx';
import './inventory/inventory.css';
import {
  type CSSProperties,
  type DragEvent,
  Fragment,
  type MouseEvent,
  type ReactNode,
  useEffect,
  useRef,
  useState,
} from 'react';
import { formatEquipmentNumber, formatSigned } from '../../../../shared/format/number.ts';
import type { LibraryEnchantmentOut } from '../../../../shared/schemas/campaignLibrary.ts';
import type { InventoryItemOut } from '../../../../shared/schemas/inventory.ts';
import { AppIcon, type AppIconName } from '../../../components/ui/AppIcon.tsx';
import { InfoTooltip } from '../../../components/ui/InfoTooltip.tsx';
import { useDraftField } from '../../../hooks/useDraftField.ts';
import { useFlashState } from '../../../hooks/useFlashState.ts';
import { makeFlashKey } from '../../../sync/flashBus.ts';
import { sheetAnchor } from '../sheetAnchors.ts';
import type { InventoryDragApi } from './InventoryPanel.tsx';
import { InventoryItemDetails } from './inventory/InventoryItemDetails.tsx';
import { InventoryItemEditor } from './inventory/InventoryItemEditor.tsx';
import {
  onRevealContainers,
  openSectionFor,
  rememberOpenSection,
} from './inventory/inventoryEditorState.ts';
import {
  CATEGORY_LABELS,
  type ItemCategory,
  type ItemSection,
  readItemPath,
  writeItemPath,
} from './inventory/itemMutations.ts';
import { readContainerExpanded, writeContainerExpanded } from './inventoryContainerState.ts';
import { descendantsOf, inventoryFilterValues } from './inventoryTree.ts';

export interface InventoryRowProps {
  item: InventoryItemOut;
  /** Keep previously revealed descendant editors mounted when an ancestor closes. */
  ancestorHidden?: boolean;
  depth: number;
  byParent: Map<string | null, InventoryItemOut[]>;
  /** Price × quantity including container contents, keyed by item id. */
  costTotals: ReadonlyMap<string, number>;
  isSelected: (id: string) => boolean;
  onRowClick: (id: string, e: MouseEvent) => void;
  /** The row's own selection checkbox; Shift selects a range like Shift-click. */
  onToggleSelect?: (id: string, event: { shiftKey: boolean }) => void;
  canEdit: boolean;
  campaignId?: string | null | undefined;
  enforceLegalityClass?: boolean | undefined;
  skillNames?: readonly string[];
  fetchEnchantmentOptions?: (query: string) => Promise<LibraryEnchantmentOut[]>;
  /** Filtering forces matching descendants open inside their ancestor containers. */
  expandContainers?: boolean;
  revealContainers?: ReadonlySet<string>;
  highlightItemId?: string | null;
  drag?: InventoryDragApi;
  // Stashed items don't count against encumbrance, so the row renders the
  // raw weight directly instead of the encumbrance-effective number plus a
  // confusing -100% reduction breakdown.
  inStashed?: boolean;
  /** The enclosing section already names the stash location. */
  hideStashLocation?: boolean;
  equipmentAvailability?: ReadonlyMap<string | undefined, { carried: boolean; equipped: boolean }>;
  /** Collapsing a container deselects (and un-highlights) its contents. */
  onCollapse?: (containerId: string) => void;
  /** Type sections list every item as its own row, without container nesting. */
  flat?: boolean;
  /** The container holding this item, shown when `flat` hides the nesting. */
  containerName?: string | null;
}

export const CATEGORY_ICONS: Record<ItemCategory, AppIconName> = {
  armor: 'defense',
  weapon: 'combat',
  container: 'container',
  powerstone: 'powerstone',
  magicItem: 'magicItem',
  enchantments: 'modifier',
};

function locationSummary(locations: string[]): string {
  if (locations.length === 0) return '—';
  const fmt = (l: string) => l.replace(/_/g, ' ');
  const head = locations.slice(0, 3).map(fmt).join(', ');
  const extra = locations.length - 3;
  return extra > 0 ? `${head} +${extra}` : head;
}

function EquipmentMark({ equipped, blocked }: { equipped: boolean; blocked: boolean }) {
  if (equipped) return <AppIcon name="equipped" size={18} />;
  return (
    <span aria-hidden className="grid size-4 place-items-center rounded-full border-2">
      {blocked && <span className="h-0.5 w-3 rotate-45 bg-current" />}
    </span>
  );
}

function EquipmentToggle({ item, warningId }: { item: InventoryItemOut; warningId?: string }) {
  const draft = useDraftField<boolean>({
    name: `${item.name}: Equipped`,
    serverValue: item.equipped,
    parse: (raw) => raw === 'true',
    onSave: (value) => writeItemPath(item.id, 'equipped', value, 'Equipped'),
    // A rejection can beat the live query. Read the stored flag on rollback,
    // not once per item whenever the inventory opens.
    readRollbackValue: async () => (await readItemPath(item.id, 'equipped')) === true,
    flashKey: makeFlashKey('character_inventory', item.id, 'equipped'),
  });
  const equipped = draft.value === 'true';
  return (
    <button
      type="button"
      aria-label={`Equipped: ${item.name}`}
      aria-pressed={equipped}
      aria-describedby={warningId}
      title={equipped ? 'Unequip' : 'Equip'}
      className={`inventory-equipped-icon field-rollback-flash cursor-pointer hover:bg-base-300/60 focus-visible:outline-2 focus-visible:outline-primary ${equipped ? 'text-secondary' : 'text-base-content/60'}`}
      data-flashing={draft.inputProps['data-flashing']}
      data-flash-parity={draft.inputProps['data-flash-parity']}
      onClick={(event) => {
        event.stopPropagation();
        if (warningId && !equipped) return;
        draft.setValue(String(!equipped));
        draft.commit();
      }}
    >
      <EquipmentMark equipped={equipped} blocked={false} />
    </button>
  );
}

export function InventoryRow(props: InventoryRowProps) {
  const {
    item,
    ancestorHidden = false,
    depth,
    byParent,
    costTotals,
    isSelected,
    onRowClick,
    onToggleSelect,
    canEdit,
    campaignId,
    enforceLegalityClass = true,
    skillNames = [],
    fetchEnchantmentOptions,
    expandContainers = false,
    revealContainers,
    highlightItemId,
    drag,
    inStashed,
    hideStashLocation = false,
    equipmentAvailability,
    onCollapse,
    flat = false,
    containerName,
  } = props;
  const children = byParent.get(item.id) ?? [];
  const isRoot = item.parentId === null;
  const unavailable =
    inStashed || (isRoot && (!item.worn || item.externalLocation))
      ? 'Unavailable while stashed.'
      : item.quantity === 0
        ? 'Unavailable at quantity zero.'
        : equipmentAvailability?.get(item.id)?.carried === false
          ? 'Unavailable because a container has quantity zero.'
          : null;
  // A legacy Equipped flag on unavailable gear can still be cleared.
  const canToggle = canEdit && (item.equipped || !unavailable);
  const warningId = `inventory-equipment-warning-${item.id}`;
  const hasChildren = !flat && item.isContainer && children.length > 0;
  const [open, setOpen] = useState(() => readContainerExpanded(item.characterId, item.id));
  const columnFiltersActive = useTableFiltersActive();
  const matchesRow = useTableRowMatches();
  const filterValues = (entry: InventoryItemOut) =>
    inventoryFilterValues(entry, Boolean(inStashed), costTotals);
  // Retain a matching descendant's ancestry. Hidden rows remain mounted to
  // preserve open editor drafts.
  function subtreeMatches(entry: InventoryItemOut): boolean {
    return (
      matchesRow(filterValues(entry)) ||
      (!flat && entry.isContainer && (byParent.get(entry.id) ?? []).some(subtreeMatches))
    );
  }
  const filteredOut = !subtreeMatches(item);
  // Indent guides are drawn in CSS from the depth, so they need no per-row
  // sibling bookkeeping and stay correct while filtering or collapsing.
  const rowStyle = { '--inventory-depth': depth } as CSSProperties;
  // Filters hold matching contents open. A deep link only reveals its target:
  // the container can still be collapsed, which dismisses the link.
  const contentsForcedOpen = columnFiltersActive || expandContainers;
  const contentsOpen = contentsForcedOpen || Boolean(revealContainers?.has(item.id)) || open;
  const contentsVisited = useRef(false);
  if (contentsOpen) contentsVisited.current = true;
  const descendantCount = hasChildren ? descendantsOf(item.id, byParent).size : 0;
  const sel = isSelected(item.id);
  const highlighted = highlightItemId === item.id;
  // An open editor reopens when a move re-parents (and so remounts) this row.
  const [section, setOpenSection] = useState<ItemSection | null>(() => openSectionFor(item.id));
  function setSection(next: ItemSection | null) {
    rememberOpenSection(item.id, next);
    setOpenSection(next);
  }
  const [detailsOpen, setDetailsOpen] = useState(false);
  const [visited, setVisited] = useState<ItemSection[]>(() => (section ? [section] : []));
  useEffect(
    () =>
      onRevealContainers((ids) => {
        if (ids.has(item.id)) setOpen(true);
      }),
    [item.id],
  );
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const editorId = `inventory-editor-${item.id}`;
  function showSection(next: ItemSection) {
    setVisited((before) => (before.includes(next) ? before : [...before, next]));
    setSection(next);
  }
  function toggleSection(next: ItemSection, trigger: HTMLButtonElement) {
    triggerRef.current = trigger;
    if (section === next) setSection(null);
    else showSection(next);
  }
  function closeEditor() {
    setSection(null);
    triggerRef.current?.focus();
  }
  function categoryIcon(category: ItemCategory, children: ReactNode, iconName?: AppIconName) {
    const icons = CATEGORY_ICONS;
    return (
      <InfoTooltip
        ariaLabel={`${CATEGORY_LABELS[category]}${canEdit ? ' settings' : ''} for ${item.name}`}
        ariaExpanded={canEdit ? section === category : undefined}
        ariaControls={canEdit ? editorId : undefined}
        triggerClassName={`inventory-category-icon btn btn-ghost btn-sm ${section === category ? 'text-primary bg-primary/10' : 'text-base-content/65'}`}
        contentClassName="w-64"
        scrollable
        portal
        {...(canEdit
          ? {
              onTriggerClick: (event: MouseEvent<HTMLButtonElement>) =>
                toggleSection(category, event.currentTarget),
            }
          : {})}
        content={
          <>
            <strong className="block">{children}</strong>
            {canEdit && (
              <span className="block mt-1 text-base-content/65">
                Open {CATEGORY_LABELS[category].toLowerCase()} settings
              </span>
            )}
          </>
        }
      >
        <AppIcon name={iconName ?? icons[category]} size={16} />
      </InfoTooltip>
    );
  }

  // The row remains the rollback target when its inline editor is collapsed.
  const rowFlash = useFlashState(undefined, undefined, `character_inventory:${item.id}:`);

  function stop(e: MouseEvent) {
    e.stopPropagation();
  }

  const dropKey = `container:${item.id}`;
  const isHovered = drag?.hoverKey === dropKey;
  const hoverValid = isHovered && (drag?.hoverValid ?? false);
  const hoverInvalid = isHovered && !(drag?.hoverValid ?? false);
  const isDragging = drag?.draggingId === item.id;

  // Native dragstart targets the draggable row, not necessarily the button
  // where the pointer went down. Remember the origin for the touch polyfill too.
  const pressedButton = useRef(false);
  // Shift held for a keyboard Space on the selection checkbox; the click the
  // browser synthesizes from it need not carry the modifier.
  const spaceShift = useRef(false);
  function handleDragStart(e: DragEvent<HTMLTableRowElement>) {
    if (!drag) return;
    if (pressedButton.current || (e.target as Element).closest('button, label, input')) {
      e.preventDefault();
      return;
    }
    e.dataTransfer.setData('text/plain', item.id);
    e.dataTransfer.effectAllowed = 'move';
    drag.onDragStart(item.id);
  }

  // Only containers are drop targets. Other rows let the drag bubble to their
  // section, so dropping anywhere in On the player or Stashed moves the item
  // there instead of landing on a row that rejects it.
  const isDropTarget = item.isContainer;

  function handleDragOver(e: DragEvent<HTMLTableRowElement>) {
    if (!drag || !drag.draggingId || !isDropTarget) return;
    e.preventDefault();
    e.stopPropagation();
    drag.onDragOverTarget({ kind: 'container', id: item.id }, e.dataTransfer);
  }

  // mobile-drag-drop polyfill only marks the element as a valid drop
  // target when dragenter calls preventDefault — without this, drops
  // on touch devices snap back to document.body and never fire onDrop.
  function handleDragEnter(e: DragEvent<HTMLTableRowElement>) {
    if (!drag || !drag.draggingId || !isDropTarget) return;
    e.preventDefault();
    e.stopPropagation();
  }

  function handleDragLeave() {
    if (!drag || !isDropTarget) return;
    drag.onDragLeaveTarget({ kind: 'container', id: item.id });
  }

  function handleDrop(e: DragEvent<HTMLTableRowElement>) {
    if (!drag || !isDropTarget) return;
    e.preventDefault();
    e.stopPropagation();
    drag.onDrop({ kind: 'container', id: item.id });
  }

  const reductionLabel = (() => {
    const parts: string[] = [];
    const hide = item.hideawayCapacityLbs;
    if (hide > 0) parts.push(`Hideaway capacity ${formatEquipmentNumber(hide)} lb`);
    return parts.join(' · ');
  })();

  const grossWeight = item.weightLbs * item.quantity;
  const netWeight = inStashed ? grossWeight : item.effectiveWeightLbs;
  const weightDelta = netWeight - grossWeight;
  // Ignore floating-point noise while retaining small, meaningful weight changes.
  const weightModified = !inStashed && Math.abs(weightDelta) >= 0.00001;
  const ownCost = item.cost * item.quantity;
  const totalCost = costTotals.get(item.id) ?? ownCost;
  const contentsCost = totalCost - ownCost;

  return (
    <Fragment>
      <TableRow
        hidden={ancestorHidden || filteredOut}
        id={sheetAnchor('inventory', item.id)}
        onClick={
          canEdit
            ? (e) => {
                // The selection checkbox handles its own click (and its label's).
                if ((e.target as Element).closest('label, input')) return;
                onRowClick(item.id, e);
              }
            : undefined
        }
        draggable={canEdit && !!drag}
        onPointerDownCapture={(event) => {
          pressedButton.current = Boolean(
            (event.target as Element).closest('button, label, input'),
          );
        }}
        onDragStart={canEdit && drag ? handleDragStart : undefined}
        onDragEnd={canEdit && drag ? drag.onDragEnd : undefined}
        onDragEnter={canEdit && drag ? handleDragEnter : undefined}
        onDragOver={canEdit && drag ? handleDragOver : undefined}
        onDragLeave={canEdit && drag ? handleDragLeave : undefined}
        onDrop={canEdit && drag ? handleDrop : undefined}
        className={[
          'inventory-item-row transition-colors scroll-mt-24',
          item.isContainer ? 'inventory-container-row' : '',
          highlighted ? '!bg-primary/20 outline outline-2 outline-primary' : '',
          rowFlash.flashing ? 'field-rollback-flash' : '',
          canEdit ? 'cursor-pointer' : '',
          isDragging ? 'opacity-40' : '',
          hoverValid ? '!bg-success/20 outline outline-2 outline-success/50' : '',
          hoverInvalid ? '!bg-error/15 outline outline-2 outline-error/40 cursor-not-allowed' : '',
          sel && !isHovered && !highlighted ? '!bg-primary/15 hover:!bg-primary/20' : '',
          !sel && !isHovered && !highlighted ? 'hover:bg-base-200/50' : '',
        ].join(' ')}
        style={rowStyle}
        aria-selected={sel}
        data-inventory-item-id={item.id}
        {...rowFlash.flashProps}
      >
        <td className="align-top sm:align-middle">
          <div className="inventory-item-heading flex flex-col flex-wrap items-start gap-1 sm:flex-row sm:items-center sm:gap-2">
            <span className="inventory-item-name flex min-w-0 items-start gap-2">
              {item.isContainer || hasChildren ? (
                hasChildren && !contentsForcedOpen ? (
                  <button
                    type="button"
                    onClick={(e) => {
                      stop(e);
                      const next = !contentsOpen;
                      setOpen(next);
                      writeContainerExpanded(item.characterId, item.id, next);
                      if (!next) onCollapse?.(item.id);
                    }}
                    className="inventory-slot inventory-expand gap-0 overflow-visible rounded text-base-content/70 hover:bg-base-300/60"
                    aria-expanded={contentsOpen}
                    aria-label={contentsOpen ? 'Collapse contents' : 'Expand contents'}
                    title={`Container${reductionLabel ? ` ${reductionLabel}` : ''}`}
                  >
                    <AppIcon name={contentsOpen ? 'containerOpen' : 'container'} size={14} />
                    <span className="text-base-content/60" aria-hidden>
                      <AppIcon name={contentsOpen ? 'chevronDown' : 'chevronRight'} size={10} />
                    </span>
                  </button>
                ) : (
                  <span
                    className="inventory-slot gap-0 overflow-visible text-base-content/70"
                    title={`Container${reductionLabel ? ` ${reductionLabel}` : ''}`}
                  >
                    <AppIcon name={hasChildren ? 'containerOpen' : 'container'} size={14} />
                    {hasChildren && (
                      <span className="text-dim" aria-hidden>
                        <AppIcon name="chevronDown" size={10} />
                      </span>
                    )}
                  </span>
                )
              ) : (
                <span className="inventory-slot text-base-content/60" aria-hidden />
              )}
              <span className="inventory-slot">
                {canToggle ? (
                  <EquipmentToggle item={item} {...(unavailable ? { warningId } : {})} />
                ) : (
                  <InfoTooltip
                    ariaLabel={
                      canEdit
                        ? `Cannot equip ${item.name}`
                        : `${item.equipped ? 'Equipped' : 'Not equipped'}: ${item.name} (read only)`
                    }
                    triggerClassName={`inventory-equipped-icon cursor-help ${item.equipped ? 'text-secondary' : 'text-dim'}`}
                    contentClassName="w-52"
                    scrollable
                    portal
                    content={
                      <>
                        <strong className="block">
                          {item.equipped ? 'Equipped' : 'Not equipped'}
                          {!canEdit && ' · Read only'}
                        </strong>
                        {unavailable && <span className="block mt-1">{unavailable}</span>}
                      </>
                    }
                  >
                    <EquipmentMark equipped={item.equipped} blocked={!!unavailable} />
                  </InfoTooltip>
                )}
              </span>
              <span className="inventory-item-title font-medium">{item.name}</span>
            </span>
            <span className="inventory-item-badges flex min-w-0 flex-wrap items-center gap-1">
              {/* The leading package is the container's identity and its
                  expand control; this action only opens its settings. */}
              {item.isContainer &&
                canEdit &&
                categoryIcon(
                  'container',
                  <>
                    Container
                    {reductionLabel && (
                      <span className="text-muted text-xs ml-1">{reductionLabel}</span>
                    )}
                  </>,
                  'settings',
                )}
              {hasChildren && !contentsOpen && (
                <span
                  className="badge badge-sm badge-ghost"
                  aria-label={`${descendantCount} contained ${descendantCount === 1 ? 'item' : 'items'}`}
                >
                  {descendantCount} {descendantCount === 1 ? 'item' : 'items'}
                </span>
              )}
              {item.isArmor &&
                categoryIcon(
                  'armor',
                  <>
                    Armor{item.armor ? ` DR ${item.armor.dr}` : ''}
                    {item.armor && (
                      <span className="text-muted text-xs ml-1">
                        {locationSummary(item.armor.locations)}
                      </span>
                    )}
                  </>,
                )}
              {item.weaponData != null &&
                (item.weaponData.db != null
                  ? categoryIcon(
                      'weapon',
                      <>
                        Shield DB {item.weaponData.db}
                        {item.weaponData.skill && (
                          <span className="text-muted text-xs ml-1">{item.weaponData.skill}</span>
                        )}
                      </>,
                    )
                  : categoryIcon(
                      'weapon',
                      <>
                        Weapon
                        {(item.weaponData.damage ||
                          item.weaponData.skill ||
                          item.weaponData.ranged != null) && (
                          <span className="text-muted text-xs ml-1">
                            {[
                              item.weaponData.damage || null,
                              item.weaponData.ranged != null ? 'ranged' : null,
                              item.weaponData.skill ? `· ${item.weaponData.skill}` : null,
                            ]
                              .filter(Boolean)
                              .join(' ')}
                          </span>
                        )}
                      </>,
                    ))}
              {item.powerstoneData != null &&
                categoryIcon(
                  'powerstone',
                  <>
                    Powerstone
                    <span className="text-muted text-xs ml-1">
                      {item.powerstoneData.currentEnergy}/{item.powerstoneData.maxEnergy}
                    </span>
                  </>,
                )}
              {item.magicItemData != null &&
                categoryIcon(
                  'magicItem',
                  <>
                    Magic
                    <span className="text-muted text-xs ml-1">{item.magicItemData.spellName}</span>
                  </>,
                )}
              {(item.enchantments?.length ?? 0) > 0 &&
                categoryIcon('enchantments', <>Enchantments · {item.enchantments.length}</>)}
            </span>
          </div>
          {canToggle && unavailable && (
            <div id={warningId} className="inventory-item-detail mt-0.5 text-xs text-warning">
              {unavailable}
            </div>
          )}
          {isRoot && !item.worn && !hideStashLocation && item.externalLocation && (
            <div className="inventory-item-detail text-base-content/60 text-xs mt-0.5">
              {item.externalLocation}
            </div>
          )}
          {flat && containerName && (
            <div className="inventory-item-detail text-base-content/60 text-xs mt-0.5">
              in {containerName}
            </div>
          )}
          {(item.enchantmentBreakdown?.length ?? 0) > 0 && (
            <div className="inventory-item-detail mt-1 flex flex-wrap gap-x-3 gap-y-0.5 text-xs text-muted">
              {item.enchantmentBreakdown?.map((effect, index) => (
                <span
                  key={`${effect.sourceName}:${effect.target}:${index}`}
                  className={
                    !effect.active || effect.suppressedByStacking ? 'line-through opacity-60' : ''
                  }
                >
                  {effect.sourceName}: {effect.target.replaceAll('_', ' ')}{' '}
                  {formatSigned(effect.value)}
                  {!effect.active
                    ? ` (${effect.inactiveReason ?? 'inactive'})`
                    : effect.suppressedByStacking
                      ? ' (suppressed)'
                      : ''}
                </span>
              ))}
            </div>
          )}
        </td>
        <td
          data-label="Qty"
          className={`inventory-qty num text-right align-top sm:align-middle ${item.quantity === 1 ? 'inventory-qty-one' : ''}`}
        >
          {item.quantity}
        </td>
        <td
          data-label="Weight (lb)"
          className={`inventory-weight num text-right align-top sm:align-middle ${netWeight === 0 ? 'text-base-content/50' : ''}`}
          title={
            weightModified
              ? item.isContainer && weightDelta > 0
                ? `empty ${grossWeight.toFixed(2)} lb + ${weightDelta.toFixed(2)} lb contents = ${netWeight.toFixed(2)} lb total`
                : `gross ${grossWeight.toFixed(2)} lb ${weightDelta >= 0 ? '+' : '-'}${Math.abs(weightDelta).toFixed(2)} lb container = net ${netWeight.toFixed(2)} lb`
              : `${netWeight.toFixed(2)} lb`
          }
        >
          <span className="inline-flex items-baseline justify-end gap-1.5">
            {weightModified &&
              (item.isContainer && weightDelta > 0 ? (
                <span className="inventory-weight-breakdown text-xs text-muted">
                  {formatEquipmentNumber(grossWeight)}{' '}
                  <span className="italic text-info">+ contents</span>
                </span>
              ) : (
                <span className="inventory-weight-breakdown text-xs text-muted">
                  {formatEquipmentNumber(grossWeight)}{' '}
                  <span className="text-success">
                    {weightDelta >= 0 ? '+' : '-'}
                    {formatEquipmentNumber(Math.abs(weightDelta))}
                  </span>
                </span>
              ))}
            <span className={weightModified ? 'font-semibold' : ''}>
              {formatEquipmentNumber(netWeight)}
            </span>
          </span>
        </td>
        <td
          data-label="Cost"
          className="inventory-cost num text-right text-base-content/75 align-top sm:align-middle"
          title={[
            item.quantity === 1
              ? `${formatEquipmentNumber(item.cost)}`
              : `${item.quantity} × ${formatEquipmentNumber(item.cost)} = ${formatEquipmentNumber(ownCost)}`,
            contentsCost > 0 ? ` + ${formatEquipmentNumber(contentsCost)} contents` : '',
            contentsCost > 0 || item.quantity !== 1
              ? ` = ${formatEquipmentNumber(totalCost)} total`
              : '',
          ].join('')}
        >
          <span className="inline-flex items-baseline justify-end gap-1.5">
            {contentsCost > 0 ? (
              <span className="inventory-cost-breakdown text-xs text-muted">
                {formatEquipmentNumber(ownCost)}{' '}
                <span className="italic text-info">+ contents</span>
              </span>
            ) : (
              item.quantity > 1 && (
                <span className="inventory-cost-breakdown text-xs text-muted">
                  {formatEquipmentNumber(item.cost)} ea
                </span>
              )
            )}
            <span>{formatEquipmentNumber(totalCost)}</span>
          </span>
        </td>
        {!canEdit && (
          <td className="text-right align-top sm:align-middle">
            <button
              type="button"
              className="btn btn-ghost btn-xs"
              aria-label={`View ${item.name}`}
              aria-expanded={detailsOpen}
              aria-controls={editorId}
              onClick={() => setDetailsOpen((open) => !open)}
            >
              {detailsOpen ? 'Done' : 'Details'}
            </button>
          </td>
        )}
        {canEdit && (
          // The row ignores clicks on the checkbox and the Edit button stops its
          // own, so the cell doesn't need an onClick handler.
          <td className="whitespace-nowrap text-right align-top sm:align-middle">
            {onToggleSelect && (
              <label className="inline-flex min-h-9 min-w-9 cursor-pointer items-center justify-center align-middle pointer-coarse:min-h-11 pointer-coarse:min-w-11">
                <input
                  type="checkbox"
                  className="checkbox checkbox-sm"
                  aria-label={`Select ${item.name}`}
                  checked={sel}
                  onKeyDown={(event) => {
                    if (event.key === ' ') spaceShift.current = event.shiftKey;
                  }}
                  onBlur={() => {
                    spaceShift.current = false;
                  }}
                  onChange={(event) => {
                    const shiftKey =
                      (event.nativeEvent as globalThis.MouseEvent).shiftKey || spaceShift.current;
                    spaceShift.current = false;
                    onToggleSelect(item.id, { shiftKey });
                  }}
                />
              </label>
            )}
            <button
              type="button"
              className="btn btn-ghost btn-xs min-h-6 min-w-6 text-dim hover:text-base-content pointer-coarse:h-11 pointer-coarse:min-h-11 pointer-coarse:min-w-11"
              aria-label={`Edit ${item.name}`}
              title="Edit item"
              aria-expanded={section === 'basics'}
              aria-controls={editorId}
              onClick={(e) => {
                e.stopPropagation();
                toggleSection('basics', e.currentTarget);
              }}
            >
              <AppIcon name="edit" size={16} />
            </button>
          </td>
        )}
      </TableRow>
      {!canEdit && detailsOpen && (
        <TableRow
          hidden={ancestorHidden || filteredOut}
          id={editorId}
          className="inventory-editor-row"
          style={rowStyle}
        >
          <td colSpan={5} className="!p-3">
            <InventoryItemDetails item={item} enforceLegalityClass={enforceLegalityClass} />
          </td>
        </TableRow>
      )}
      {canEdit && visited.length > 0 && (
        <TableRow
          className="inventory-editor-row"
          style={rowStyle}
          hidden={ancestorHidden || filteredOut || section === null}
          id={editorId}
        >
          <td colSpan={5} className="!p-2 sm:!p-3">
            {visited.map((entry) => (
              <div key={entry} hidden={section !== entry}>
                <InventoryItemEditor
                  item={{
                    ...item,
                    armor: item.baseArmor ?? item.armor,
                    weaponData: item.baseWeaponData ?? item.weaponData,
                  }}
                  section={entry}
                  skillNames={skillNames}
                  campaignId={campaignId}
                  enforceLegalityClass={enforceLegalityClass}
                  {...(fetchEnchantmentOptions ? { fetchEnchantmentOptions } : {})}
                  hasChildren={children.length > 0}
                  onSection={showSection}
                  onClose={closeEditor}
                />
              </div>
            ))}
          </td>
        </TableRow>
      )}
      {hasChildren &&
        contentsVisited.current &&
        children.map((child) => (
          <InventoryRow
            key={child.id}
            {...props}
            item={child}
            depth={depth + 1}
            ancestorHidden={ancestorHidden || !contentsOpen}
          />
        ))}
    </Fragment>
  );
}
