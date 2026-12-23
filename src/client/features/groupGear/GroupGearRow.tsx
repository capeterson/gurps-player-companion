import '../characters/sections/inventory/inventory.css';
import './groupGear.css';
import {
  type CSSProperties,
  type KeyboardEvent,
  type ReactNode,
  useId,
  useRef,
  useState,
} from 'react';
import { formatEquipmentRatings } from '../../../shared/domain/equipmentRatings.ts';
import { sharedGearTotals } from '../../../shared/domain/sharedGear.ts';
import { formatEquipmentNumber } from '../../../shared/format/number.ts';
import type {
  SharedGearContent,
  SharedGearDetails,
  SharedGearOut,
} from '../../../shared/schemas/sharedGear.ts';
import { AppIcon } from '../../components/ui/AppIcon.tsx';
import { InfoTooltip } from '../../components/ui/InfoTooltip.tsx';
import { TableBody } from '../../components/ui/Table.tsx';
import { getLocalDb } from '../../db/dexie.ts';
import { useDraftField } from '../../hooks/useDraftField.ts';
import { useFlashState } from '../../hooks/useFlashState.ts';
import { makeFlashKey } from '../../sync/flashBus.ts';
import { enqueueFieldPatch } from '../../sync/outbox.ts';
import { CATEGORY_ICONS } from '../characters/sections/InventoryRow.tsx';
import { InventoryItemDetails } from '../characters/sections/inventory/InventoryItemDetails.tsx';
import { CATEGORY_LABELS, categories } from '../characters/sections/inventory/itemCategories.ts';
import {
  type GroupGearContentNode,
  flattenContentTree,
  groupGearContentTree,
  groupGearFilterValues,
} from './groupGearTree.ts';

type EditableField = 'name' | 'quantity' | 'weightLbs' | 'cost' | 'notes';

const FIELDS: readonly { field: EditableField; label: string }[] = [
  { field: 'name', label: 'Item name' },
  { field: 'quantity', label: 'Quantity' },
  { field: 'weightLbs', label: 'Unit weight (lb)' },
  { field: 'cost', label: 'Unit cost ($)' },
  { field: 'notes', label: 'Notes' },
];

function parseNumber(raw: string, label: string, max: number): number {
  const text = raw.trim();
  if (text === '') throw new Error(`Enter a ${label.toLowerCase()}`);
  const value = Number(text);
  if (!Number.isFinite(value)) throw new Error(`${label} must be a number`);
  if (value < 0) throw new Error(`${label} can't be negative`);
  if (value > max) throw new Error(`${label} can be at most ${max.toLocaleString()}`);
  return value;
}

/** Shared limits from `sharedGearUpdate`, with messages naming the correction. */
export function parseGroupGearField(field: EditableField, raw: string): string | number | null {
  switch (field) {
    case 'name': {
      const name = raw.trim();
      if (!name) throw new Error('Enter an item name');
      if (name.length > 160) throw new Error('Use at most 160 characters');
      return name;
    }
    case 'quantity': {
      const text = raw.trim();
      if (!/^\d+$/.test(text) || Number(text) < 1)
        throw new Error('Enter a whole number of at least 1');
      if (Number(text) > 1_000_000) throw new Error('Quantity can be at most 1,000,000');
      return Number(text);
    }
    case 'weightLbs':
      return parseNumber(raw, 'Weight', 1_000_000);
    case 'cost':
      return parseNumber(raw, 'Cost', 100_000_000_000);
    case 'notes': {
      if (raw.length > 20_000) throw new Error('Use at most 20,000 characters');
      return raw.trim() === '' ? null : raw;
    }
  }
}

/** One inline field; saves on blur through the outbox like Inventory's fields. */
function GroupGearField({
  entry,
  campaignId,
  field,
  label,
}: {
  entry: SharedGearOut;
  campaignId: string;
  field: EditableField;
  label: string;
}) {
  const id = useId();
  const flashKey = makeFlashKey('campaign_shared_item', entry.id, field);
  const draft = useDraftField<string | number | null>({
    name: `${entry.name}: ${label}`,
    serverValue: entry[field],
    format: (value) => (value == null ? '' : String(value)),
    parse: (raw) => parseGroupGearField(field, raw),
    onSave: (value) =>
      enqueueFieldPatch({
        entityClass: 'campaign_shared_item',
        entityId: entry.id,
        campaignId,
        fieldPath: field,
        attemptedValue: value,
        humanName: `${entry.name}: ${label}`,
        flashKey,
        skipIfUnchanged: true,
      }),
    // A rejection can beat the live query; read the reconciled local row.
    readRollbackValue: async () => {
      const row = await getLocalDb().campaignSharedItems.get(entry.id);
      if (!row) throw new Error('This item is no longer in group gear');
      return row[field];
    },
    flashKey,
  });
  const errorId = `${id}-error`;
  const common = {
    id,
    'aria-invalid': draft.error != null,
    'aria-describedby': draft.error ? errorId : undefined,
    'data-flashing': draft.inputProps['data-flashing'],
    'data-flash-parity': draft.inputProps['data-flash-parity'],
    value: draft.inputProps.value,
    onBlur: draft.inputProps.onBlur,
    onKeyDown: draft.inputProps.onKeyDown,
  };
  const numeric = field === 'quantity' || field === 'weightLbs' || field === 'cost';
  return (
    <div className={`min-w-0 ${field === 'notes' ? 'sm:col-span-2' : ''}`}>
      <label htmlFor={id} className="flex flex-col gap-1 text-sm">
        <span className="label-eyebrow">{label}</span>
        {field === 'notes' ? (
          <textarea
            {...common}
            rows={3}
            className="field-rollback-flash textarea textarea-sm textarea-bordered w-full min-w-0"
            onChange={(event) => draft.setValue(event.target.value)}
          />
        ) : (
          <input
            {...common}
            inputMode={field === 'quantity' ? 'numeric' : numeric ? 'decimal' : undefined}
            className={`field-rollback-flash input input-sm input-bordered w-full min-w-0 ${numeric ? 'num text-right' : ''}`}
            onChange={draft.inputProps.onChange}
            onKeyDown={(event) => {
              draft.inputProps.onKeyDown(event);
              if (event.key === 'Enter') event.currentTarget.blur();
            }}
          />
        )}
      </label>
      {draft.error && (
        <p id={errorId} className="mt-1 text-xs text-error">
          {draft.error}
        </p>
      )}
    </div>
  );
}

function enchantmentNames(details: Pick<SharedGearDetails, 'enchantments'>): string {
  return details.enchantments.map((enchantment) => enchantment.spellName).join(', ');
}

/** Read-only details of an entry or one of its contents, including preserved mechanics. */
function GroupGearItemDetails({
  item,
  contents,
  enforceLegalityClass,
}: {
  item: Pick<
    SharedGearOut,
    | 'name'
    | 'quantity'
    | 'weightLbs'
    | 'cost'
    | 'notes'
    | 'techLevel'
    | 'superscience'
    | 'legalityClass'
  > &
    Omit<SharedGearDetails, 'contents'>;
  contents: readonly GroupGearContentNode[];
  enforceLegalityClass: boolean;
}) {
  return (
    <div className="space-y-3">
      <InventoryItemDetails item={item} enforceLegalityClass={enforceLegalityClass} />
      {item.enchantments.length > 0 && (
        <p className="text-sm [overflow-wrap:anywhere]">Enchantments: {enchantmentNames(item)}</p>
      )}
      {contents.length > 0 && (
        <div className="text-sm">
          <h3 className="font-semibold">Contents</h3>
          <ul className="mt-1 space-y-0.5 [overflow-wrap:anywhere]">
            {flattenContentTree(contents).map(({ content, depth }) => {
              const ratings = formatEquipmentRatings(content, enforceLegalityClass);
              return (
                <li
                  key={content.key}
                  style={{ paddingLeft: `${(depth - 1) * 1.25}rem` }}
                  className="flex justify-between gap-3"
                >
                  <span className="min-w-0">
                    {content.name}
                    {ratings && <span className="block text-base-content/70">{ratings}</span>}
                  </span>
                  <span className="num shrink-0 text-base-content/70">×{content.quantity}</span>
                </li>
              );
            })}
          </ul>
        </div>
      )}
    </div>
  );
}

function CategoryIcons({
  name,
  details,
}: {
  name: string;
  details: Omit<SharedGearDetails, 'contents'>;
}) {
  return categories(details)
    .filter((category) => category !== 'container')
    .map((category) => (
      <InfoTooltip
        key={category}
        ariaLabel={`${CATEGORY_LABELS[category]} for ${name}`}
        triggerClassName="inventory-category-icon btn btn-ghost btn-sm text-base-content/65"
        contentClassName="w-64"
        scrollable
        portal
        content={
          <strong className="block">
            {category === 'enchantments'
              ? `Enchantments · ${enchantmentNames(details)}`
              : category === 'armor' && details.armor
                ? `Armor DR ${details.armor.dr}`
                : category === 'powerstone' && details.powerstoneData
                  ? `Powerstone ${details.powerstoneData.currentEnergy}/${details.powerstoneData.maxEnergy}`
                  : category === 'magicItem' && details.magicItemData
                    ? `Magic · ${details.magicItemData.spellName}`
                    : CATEGORY_LABELS[category]}
          </strong>
        }
      >
        <AppIcon name={CATEGORY_ICONS[category]} size={16} />
      </InfoTooltip>
    ));
}

function NumericCells({
  quantity,
  weightLbs,
  value,
  unitCost,
}: {
  quantity: number;
  weightLbs: number;
  value: number;
  unitCost: number;
}) {
  return (
    <>
      <td
        data-label="Qty"
        className={`inventory-qty num text-right align-top sm:align-middle ${quantity === 1 ? 'inventory-qty-one' : ''}`}
      >
        {quantity}
      </td>
      <td
        data-label="Wt (lb)"
        className={`inventory-weight num text-right align-top sm:align-middle ${weightLbs === 0 ? 'text-base-content/50' : ''}`}
      >
        {formatEquipmentNumber(weightLbs)}
      </td>
      <td
        data-label="Value ($)"
        className="inventory-cost num text-right text-base-content/75 align-top sm:align-middle"
      >
        <span className="inline-flex items-baseline justify-end gap-1.5">
          {quantity > 1 && (
            <span className="inventory-cost-breakdown text-xs text-muted">
              {formatEquipmentNumber(unitCost)} ea
            </span>
          )}
          <span>{formatEquipmentNumber(value)}</span>
        </span>
      </td>
    </>
  );
}

/** A read-only row for an item inside a group gear container. */
function ContentRow({ node }: { node: GroupGearContentNode }) {
  const { content } = node;
  const container = content.isContainer;
  return (
    <tr
      className={`inventory-item-row ${container ? 'inventory-container-row' : ''}`}
      style={{ '--inventory-depth': node.depth } as CSSProperties}
    >
      <td className="align-top sm:align-middle">
        <div className="inventory-item-heading flex flex-col flex-wrap items-start gap-1 sm:flex-row sm:items-center sm:gap-2">
          <span className="inventory-item-name flex min-w-0 items-start gap-2">
            <span className="inventory-slot text-base-content/70" aria-hidden>
              {container && (
                <AppIcon
                  name={node.children.length > 0 ? 'containerOpen' : 'container'}
                  size={14}
                />
              )}
            </span>
            <span className="inventory-item-title">{content.name}</span>
          </span>
          <span className="inventory-item-badges flex min-w-0 flex-wrap items-center gap-1">
            <CategoryIcons name={content.name} details={content} />
          </span>
        </div>
      </td>
      <NumericCells
        quantity={content.quantity}
        weightLbs={node.weightLbs}
        value={node.value}
        unitCost={content.cost}
      />
      <td data-label="Actions" className="group-gear-actions" />
    </tr>
  );
}

export interface GroupGearEntryRowsProps {
  entry: SharedGearOut;
  campaignId: string;
  /** Members other than guests may add, edit, take and remove. */
  canEdit: boolean;
  /** The viewer has a character in this campaign they may edit. */
  canTake: boolean;
  enforceLegalityClass: boolean;
  /** The name search excludes this bundle; it stays mounted to keep its editor. */
  hidden: boolean;
  /** While searching, the matching contents and their containers to reveal. */
  revealKeys: ReadonlySet<string>;
  onTake: (entry: SharedGearOut, trigger: HTMLButtonElement) => void;
  onRemove: (entry: SharedGearOut) => void;
}

type Expansion = 'details' | 'edit' | null;

/** A top-level bundle: its summary row, details or inline editor, and contents. */
export function GroupGearEntryRows({
  entry,
  campaignId,
  canEdit,
  canTake,
  enforceLegalityClass,
  hidden,
  revealKeys,
  onTake,
  onRemove,
}: GroupGearEntryRowsProps) {
  const [expansion, setExpansion] = useState<Expansion>(null);
  const [editorVisited, setEditorVisited] = useState(false);
  const [open, setOpen] = useState(false);
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const tree = groupGearContentTree(entry.details);
  const containedCount = entry.details.contents.length;
  const totals = sharedGearTotals(entry);
  const searching = revealKeys.size > 0;
  const contentsOpen = searching || open;
  const shownContents = flattenContentTree(tree).filter(
    (node) => !searching || revealKeys.has(node.content.key),
  );
  const editorId = `group-gear-editor-${entry.id}`;
  // The row remains the rollback target while its editor is closed; whole-entry
  // and transfer rollbacks flash `:entry`.
  const rowFlash = useFlashState(undefined, undefined, `campaign_shared_item:${entry.id}:`);
  const rowStyle = { '--inventory-depth': 0 } as CSSProperties;
  const { contents: _contents, ...itemDetails } = entry.details;

  function toggle(next: Exclude<Expansion, null>, trigger: HTMLButtonElement) {
    triggerRef.current = trigger;
    if (next === 'edit') setEditorVisited(true);
    setExpansion((current) => (current === next ? null : next));
  }
  function close() {
    setExpansion(null);
    triggerRef.current?.focus();
  }
  function closeOnEscape(event: KeyboardEvent<HTMLElement>) {
    if (event.key !== 'Escape' || event.defaultPrevented) return;
    event.preventDefault();
    close();
  }

  let editorRow: ReactNode = null;
  if (expansion === 'details' || editorVisited) {
    editorRow = (
      <tr
        id={editorId}
        className="inventory-editor-row"
        style={rowStyle}
        hidden={expansion === null}
        onKeyDown={closeOnEscape}
      >
        <td colSpan={5} className="!p-2 sm:!p-3">
          {expansion === 'details' && (
            <GroupGearItemDetails
              item={{ ...itemDetails, ...entry }}
              contents={tree}
              enforceLegalityClass={enforceLegalityClass}
            />
          )}
          {canEdit && editorVisited && (
            <div hidden={expansion !== 'edit'} className="space-y-3">
              <div className="grid gap-3 sm:grid-cols-2">
                {FIELDS.map(({ field, label }) => (
                  <GroupGearField
                    key={field}
                    entry={entry}
                    campaignId={campaignId}
                    field={field}
                    label={label}
                  />
                ))}
              </div>
              <div className="flex flex-wrap items-center justify-between gap-2 border-t border-base-300/60 pt-3">
                <button
                  type="button"
                  className="btn btn-sm btn-error btn-outline"
                  onClick={() => onRemove(entry)}
                >
                  Remove item
                </button>
                <button type="button" className="btn btn-sm btn-primary" onClick={close}>
                  Done
                </button>
              </div>
            </div>
          )}
        </td>
      </tr>
    );
  }

  return (
    <TableBody hidden={hidden} filterValues={groupGearFilterValues(entry)}>
      <tr
        id={`group-gear-${entry.id}`}
        className={[
          'inventory-item-row scroll-mt-24 hover:bg-base-200/50',
          entry.details.isContainer ? 'inventory-container-row' : '',
          rowFlash.flashing ? 'field-rollback-flash' : '',
        ].join(' ')}
        style={rowStyle}
        data-group-gear-entry-id={entry.id}
        {...rowFlash.flashProps}
      >
        <td className="align-top sm:align-middle">
          <div className="inventory-item-heading flex flex-col flex-wrap items-start gap-1 sm:flex-row sm:items-center sm:gap-2">
            <span className="inventory-item-name flex min-w-0 items-start gap-2">
              {containedCount > 0 && !searching ? (
                <button
                  type="button"
                  className="inventory-slot inventory-expand gap-0 overflow-visible rounded text-base-content/70 hover:bg-base-300/60"
                  aria-expanded={contentsOpen}
                  aria-label={`${contentsOpen ? 'Collapse' : 'Expand'} contents of ${entry.name}`}
                  onClick={() => setOpen((current) => !current)}
                >
                  <AppIcon name={contentsOpen ? 'containerOpen' : 'container'} size={14} />
                  <span className="text-base-content/60" aria-hidden>
                    <AppIcon name={contentsOpen ? 'chevronDown' : 'chevronRight'} size={10} />
                  </span>
                </button>
              ) : (
                <span className="inventory-slot text-base-content/70" aria-hidden>
                  {entry.details.isContainer && (
                    <AppIcon name={contentsOpen ? 'containerOpen' : 'container'} size={14} />
                  )}
                </span>
              )}
              <button
                type="button"
                className="group-gear-name btn btn-link inventory-item-title text-base-content no-underline hover:underline"
                aria-expanded={expansion === 'details'}
                aria-controls={editorId}
                onClick={(event) => toggle('details', event.currentTarget)}
              >
                {entry.name}
              </button>
            </span>
            <span className="inventory-item-badges flex min-w-0 flex-wrap items-center gap-1">
              {containedCount > 0 && !contentsOpen && (
                <span className="badge badge-sm badge-ghost">
                  {containedCount} {containedCount === 1 ? 'item' : 'items'}
                </span>
              )}
              <CategoryIcons name={entry.name} details={itemDetails} />
            </span>
          </div>
        </td>
        <NumericCells
          quantity={entry.quantity}
          weightLbs={totals.weightLbs}
          value={totals.value}
          unitCost={entry.cost}
        />
        <td
          data-label="Actions"
          className="group-gear-actions text-right align-top sm:align-middle"
        >
          {canEdit && canTake && (
            <button
              type="button"
              className="btn btn-ghost btn-xs min-h-6 pointer-coarse:min-h-11"
              aria-label={`Take ${entry.name}`}
              aria-haspopup="dialog"
              onClick={(event) => onTake(entry, event.currentTarget)}
            >
              Take
            </button>
          )}
          {canEdit && (
            <button
              type="button"
              className="btn btn-ghost btn-xs min-h-6 min-w-6 text-dim hover:text-base-content pointer-coarse:h-11 pointer-coarse:min-h-11 pointer-coarse:min-w-11"
              aria-label={`Edit ${entry.name}`}
              title="Edit item"
              aria-expanded={expansion === 'edit'}
              aria-controls={editorId}
              onClick={(event) => toggle('edit', event.currentTarget)}
            >
              <AppIcon name="edit" size={16} />
            </button>
          )}
        </td>
      </tr>
      {editorRow}
      {contentsOpen &&
        shownContents.map((node) => <ContentRow key={node.content.key} node={node} />)}
    </TableBody>
  );
}
