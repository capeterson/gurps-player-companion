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
  indexedEntries,
  instructionLabels,
} from './loadoutEditorRows.ts';
import { assignLoadoutItems } from './loadoutMutations.ts';

export function InstructionSelect({
  id,
  label,
  value,
  onChange,
}: {
  id?: string;
  label: string;
  value: string;
  onChange: (value: Instruction) => void;
}) {
  return (
    <select
      id={id}
      aria-label={label}
      className="select select-sm w-36 max-w-full min-w-0"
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
  return text.trim().length > 160 ? 'Use 160 characters or fewer for the stash location.' : null;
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
    return (await batch).get(itemId);
  };
}

interface RowProps {
  loadoutId: string;
  readInstruction: (itemId: string) => Promise<Entry | undefined>;
  row: EditorRow;
  locations: readonly string[];
}

function StashLocation({ loadoutId, row: { item, entry }, locations, readInstruction }: RowProps) {
  const id = useId();
  const label = `Stash location for ${item.name}`;
  const draft = useDraftField<string>({
    name: label,
    serverValue: entry?.location ?? '',
    parse: (text) => text.trim(),
    validate: locationError,
    onSave: (text) => assignLoadoutItems(loadoutId, [item.id], 'stash', text || undefined),
    enqueueOnCommit: {
      readCommitted: async () => (await readInstruction(item.id))?.location ?? '',
    },
    flashKey: makeFlashKey('character_loadout', loadoutId, 'itemIds'),
    scopeKey: `${loadoutId}:${item.id}:location`,
  });
  return (
    <label className="flex min-w-0 flex-col gap-1 text-xs" htmlFor={id}>
      Stash location (optional)
      <SuggestionCombobox
        aria-label={label}
        value={draft.value}
        onChange={draft.setValue}
        options={locations}
        inputClassName="field-rollback-flash"
        inputProps={{
          id,
          onBlur: draft.inputProps.onBlur,
          onKeyDown: (event) => {
            draft.inputProps.onKeyDown(event);
            if (event.key === 'Enter' && !event.nativeEvent.isComposing) draft.commit();
          },
          'data-flashing': draft.inputProps['data-flashing'],
          'data-flash-parity': draft.inputProps['data-flash-parity'],
          'aria-invalid': !!draft.error,
          'aria-describedby': draft.error ? `${id}-error` : undefined,
        }}
      />
      {draft.error && (
        <span role="alert" className="text-error" id={`${id}-error`}>
          {draft.error}
        </span>
      )}
    </label>
  );
}

export function LoadoutInstruction({
  loadoutId,
  readInstruction,
  row,
  locations,
  selected,
  onSelect,
}: RowProps & {
  selected: boolean;
  onSelect: (checked: boolean) => void;
}) {
  const { item, depth, stashed, entry, effect, location } = row;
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
  return (
    <li
      className="field-rollback-flash flex flex-wrap items-center gap-x-3 gap-y-1 px-2 py-2 text-sm hover:bg-base-200"
      data-flashing={draft.inputProps['data-flashing']}
      data-flash-parity={draft.inputProps['data-flash-parity']}
    >
      <div className="flex min-w-0 flex-[1_1_14rem] items-start gap-2">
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
          <p className="text-xs text-muted">
            Qty {item.quantity} · {Number(inventoryRowWeight(item, stashed).toFixed(2))} lb ·{' '}
            {item.equipped ? 'Equipped · ' : ''}
            {location}
          </p>
          {effect && <p className="text-xs font-medium">{effect}</p>}
        </div>
      </div>
      <div className="flex w-52 max-w-full min-w-0 flex-col gap-1">
        <InstructionSelect
          label={`Instruction for ${item.name}`}
          value={draft.value}
          onChange={(action) => {
            draft.setValue(action);
            draft.commit();
          }}
        />
        {draft.error && (
          <span role="alert" className="text-xs text-error">
            {draft.error}
          </span>
        )}
        {draft.value === 'stash' && (
          <StashLocation
            loadoutId={loadoutId}
            readInstruction={readInstruction}
            row={row}
            locations={locations}
          />
        )}
      </div>
    </li>
  );
}
