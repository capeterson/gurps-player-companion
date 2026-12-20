import { useId } from 'react';
import { SuggestionCombobox } from '../../../../components/ui/SuggestionCombobox.tsx';
import { getLocalDb } from '../../../../db/dexie.ts';
import { useDraftField } from '../../../../hooks/useDraftField.ts';
import { makeFlashKey } from '../../../../sync/flashBus.ts';
import { InventoryAnchorLink } from '../../InventoryAnchorLink.tsx';
import { inventoryRowWeight } from '../inventoryTree.ts';
import {
  type EditorRow,
  type Entry,
  type Instruction,
  describeInstruction,
  indexedEntries,
  instructionLabels,
  quantityError,
} from './loadoutEditorRows.ts';
import {
  assignLoadoutItems,
  setInstructionLocation,
  setInstructionQuantity,
} from './loadoutMutations.ts';

export function InstructionSelect({
  id,
  label,
  describedBy,
  value,
  onChange,
}: {
  id?: string;
  label: string;
  describedBy?: string | undefined;
  value: string;
  onChange: (value: Instruction) => void;
}) {
  return (
    <select
      id={id}
      aria-label={label}
      aria-describedby={describedBy}
      className="select select-sm w-full max-w-full min-w-0 pointer-coarse:min-h-11"
      value={value}
      onChange={(event) => onChange(event.target.value as Instruction)}
    >
      {Object.entries(instructionLabels).map(([key, name]) => (
        <option value={key} key={key}>
          {name}
        </option>
      ))}
    </select>
  );
}

export function locationError(text: string) {
  return text.trim().length > 160 ? 'Use 160 characters or fewer for the location.' : null;
}

/** All mounted fields refresh their durable value together. Share one indexed
 * read per turn, never a cached snapshot across separate edits. */
export function instructionReader(loadoutId: string) {
  let batch: Promise<Map<string, Entry>> | undefined;
  async function read() {
    const row = await getLocalDb().characterLoadouts.get(loadoutId);
    if (!row) throw new Error('This loadout no longer exists');
    return indexedEntries(row.itemIds);
  }
  return async (itemId: string) => {
    if (!batch) {
      batch = read();
      queueMicrotask(() => {
        batch = undefined;
      });
    }
    return (await batch).get(itemId.toLowerCase());
  };
}

interface RowProps {
  loadoutId: string;
  readInstruction: (itemId: string) => Promise<Entry | undefined>;
  row: EditorRow;
  locations: readonly string[];
}

/** Stash destination, or where units beyond a quantity are kept. */
function LocationField({
  loadoutId,
  row: { item, entry },
  locations,
  readInstruction,
  remainder = false,
}: RowProps & { remainder?: boolean }) {
  const id = useId();
  const label = remainder ? `Rest of ${item.name} kept at` : `Stash location for ${item.name}`;
  const draft = useDraftField<string>({
    name: label,
    serverValue: entry?.location ?? '',
    parse: (text) => text.trim(),
    onSave: (text) => setInstructionLocation(loadoutId, item.id, text || undefined),
    enqueueOnCommit: {
      readCommitted: async () => (await readInstruction(item.id))?.location ?? '',
    },
    flashKey: makeFlashKey('character_loadout', loadoutId, 'itemIds'),
    scopeKey: `${loadoutId}:${item.id}:${remainder ? 'rest' : 'stash'}`,
  });
  const error = locationError(draft.value);
  return (
    <label
      className={`col-span-full flex min-w-0 flex-col gap-1 text-xs ${remainder ? '@3xl:col-span-1' : '@3xl:col-span-2'}`}
      htmlFor={id}
    >
      {remainder ? 'Rest kept at' : 'Stash location'} (optional)
      <SuggestionCombobox
        aria-label={label}
        value={draft.value}
        onChange={draft.setValue}
        options={locations}
        inputClassName="field-rollback-flash pointer-coarse:min-h-11"
        inputProps={{
          id,
          onBlur: () => {
            if (!error) draft.commit();
          },
          onKeyDown: (event) => {
            draft.inputProps.onKeyDown(event);
            if (event.key === 'Enter' && !event.nativeEvent.isComposing && !error)
              event.currentTarget.blur();
          },
          'data-flashing': draft.inputProps['data-flashing'],
          'data-flash-parity': draft.inputProps['data-flash-parity'],
          'aria-invalid': !!error,
          'aria-describedby': error ? `${id}-error` : undefined,
        }}
      />
      {error && (
        <span role="alert" className="text-error" id={`${id}-error`}>
          {error}
        </span>
      )}
    </label>
  );
}

/** Units of a stack to have on the player; blank takes the whole stack. */
function QuantityField(props: RowProps) {
  const { loadoutId, row, readInstruction } = props;
  const { item, entry } = row;
  const id = useId();
  const label = `Quantity of ${item.name}`;
  const draft = useDraftField<number | undefined>({
    name: label,
    serverValue: entry?.quantity,
    format: (value) => (value === undefined ? '' : String(value)),
    parse: (raw) => (raw.trim() ? Number(raw) : undefined),
    onSave: (value) => setInstructionQuantity(loadoutId, item.id, value),
    enqueueOnCommit: {
      readCommitted: async () => (await readInstruction(item.id))?.quantity,
    },
    flashKey: makeFlashKey('character_loadout', loadoutId, 'itemIds'),
    scopeKey: `${loadoutId}:${item.id}:quantity`,
  });
  const error = quantityError(draft.value);
  return (
    <>
      <label className="flex min-w-0 flex-col gap-1 text-xs" htmlFor={id}>
        Quantity
        <input
          {...draft.inputProps}
          id={id}
          inputMode="numeric"
          placeholder="All"
          aria-label={label}
          aria-invalid={!!error}
          aria-describedby={error ? `${id}-error` : `${id}-all`}
          className="field-rollback-flash num input input-sm w-full min-w-0 px-2 text-right pointer-coarse:min-h-11"
          onBlur={() => {
            if (!error) draft.commit();
          }}
          onKeyDown={(event) => {
            draft.inputProps.onKeyDown(event);
            if (event.key === 'Enter' && !event.nativeEvent.isComposing && !error)
              event.currentTarget.blur();
          }}
        />
        <span id={`${id}-all`} className="sr-only">
          Leave blank for the whole stack.
        </span>
      </label>
      {draft.value.trim() !== '' && !error && <LocationField {...props} remainder />}
      {error && (
        <span role="alert" className="col-span-full text-xs text-error" id={`${id}-error`}>
          {error}
        </span>
      )}
    </>
  );
}

export function LoadoutInstruction({
  loadoutId,
  readInstruction,
  row,
  locations,
  hidden,
  instructionId,
  selected,
  onSelect,
}: RowProps & {
  hidden: boolean;
  instructionId: string;
  selected: boolean;
  onSelect: (checked: boolean) => void;
}) {
  const { item, depth, stashed, entry, inherited, effect, location, split, splittable, total } =
    row;
  const draft = useDraftField<Instruction>({
    name: `Instruction for ${item.name}`,
    serverValue: entry?.action ?? 'default',
    parse: (raw) => raw as Instruction,
    onSave: (action) => assignLoadoutItems(loadoutId, [item.id], action),
    enqueueOnCommit: {
      readCommitted: async () => (await readInstruction(item.id))?.action ?? 'default',
    },
    flashKey: makeFlashKey('character_loadout', loadoutId, 'itemIds'),
    scopeKey: `${loadoutId}:${item.id}:instruction`,
  });
  const fieldProps = { loadoutId, readInstruction, row, locations };
  const counted = draft.value === 'equip' || draft.value === 'carry';
  return (
    <li
      hidden={hidden}
      className="field-rollback-flash grid min-w-0 grid-cols-1 items-center gap-x-3 gap-y-1 px-2 py-2 text-sm hover:bg-base-200 @md:grid-cols-[minmax(0,1fr)_15rem] @3xl:grid-cols-[minmax(0,1fr)_27rem]"
      data-flashing={draft.inputProps['data-flashing']}
      data-flash-parity={draft.inputProps['data-flash-parity']}
    >
      <div className="flex min-w-0 items-start gap-2">
        <label className="grid size-6 shrink-0 place-items-center pointer-coarse:size-11">
          <input
            type="checkbox"
            className="checkbox checkbox-sm"
            checked={selected}
            aria-label={`Select ${item.name}`}
            onChange={(event) => onSelect(event.target.checked)}
          />
        </label>
        <div
          className="min-w-0 [overflow-wrap:anywhere]"
          style={{ paddingInlineStart: `${Math.min(depth, 4) * 0.75}rem` }}
        >
          <InventoryAnchorLink itemId={item.id}>{item.name}</InventoryAnchorLink>
          <p className="text-xs text-muted tabular-nums">
            {split ? (
              <>
                {total} total · {split}
                {item.equipped ? ' · Equipped' : ''}
              </>
            ) : (
              <>
                Qty {item.quantity} · {Number(inventoryRowWeight(item, stashed).toFixed(2))} lb ·{' '}
                {item.equipped ? 'Equipped · ' : ''}
                {location}
              </>
            )}
          </p>
          {inherited && (
            <p id={`${instructionId}-source`} className="text-xs text-muted">
              {draft.value === 'default' ? 'From' : 'Overrides'} {inherited.from}:{' '}
              {describeInstruction(inherited.entry)}
            </p>
          )}
          {effect && <p className="text-xs font-medium tabular-nums">{effect}</p>}
        </div>
      </div>
      <div className="grid min-w-0 grid-cols-[minmax(0,1fr)_5.5rem] items-start gap-x-2 gap-y-1 @3xl:grid-cols-[8.5rem_5.5rem_minmax(0,1fr)]">
        <label htmlFor={instructionId} className="flex min-w-0 flex-col gap-1 text-xs">
          Instruction
          <InstructionSelect
            id={instructionId}
            label={`Instruction for ${item.name}`}
            describedBy={inherited ? `${instructionId}-source` : undefined}
            value={draft.value}
            onChange={(action) => {
              draft.setValue(action);
              draft.commit();
            }}
          />
        </label>
        {draft.value === 'stash' && <LocationField {...fieldProps} />}
        {counted && splittable && <QuantityField {...fieldProps} />}
        {draft.error && (
          <span role="alert" className="col-span-full text-xs text-error">
            {draft.error}
          </span>
        )}
      </div>
    </li>
  );
}
