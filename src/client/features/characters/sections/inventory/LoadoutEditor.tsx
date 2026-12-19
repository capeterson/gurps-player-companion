import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { planLoadoutSwitch } from '../../../../../shared/domain/loadouts.ts';
import {
  LOADOUT_ITEM_MAX,
  LOADOUT_NAME_MAX,
  type LoadoutMode,
} from '../../../../../shared/schemas/loadout.ts';
import { ConfirmDialog } from '../../../../components/ui/ConfirmDialog.tsx';
import { SuggestionCombobox } from '../../../../components/ui/SuggestionCombobox.tsx';
import type { LocalCharacterLoadout } from '../../../../db/dexie.ts';
import { getLocalDb } from '../../../../db/dexie.ts';
import { useDraftField } from '../../../../hooks/useDraftField.ts';
import { useFlashState } from '../../../../hooks/useFlashState.ts';
import { useToasts } from '../../../../lib/toast.tsx';
import { makeFlashKey } from '../../../../sync/flashBus.ts';
import type { EffectAwareCharacterDetail as CharacterDetail } from '../../useCharacterDetail.ts';
import { stashLocationNames } from '../inventoryTree.ts';
import {
  InstructionSelect,
  LoadoutInstruction,
  instructionReader,
  locationError,
} from './LoadoutInstruction.tsx';
import { LoadoutPreview } from './LoadoutPreview.tsx';
import { LoadoutWarnings } from './LoadoutWarnings.tsx';
import {
  type EditorRow,
  type Entry,
  type Instruction,
  type InstructionChanges,
  applyCapture,
  describeInstruction,
  editorRows,
  indexedEntries,
  instructionReview,
} from './loadoutEditorRows.ts';
import {
  assignLoadoutItems,
  captureLoadout,
  deleteLoadout,
  duplicateLoadout,
  renameLoadout,
  replaceLoadoutItem,
  setLoadoutMode,
} from './loadoutMutations.ts';

type Review =
  | { kind: 'delete' }
  | { kind: 'remove'; entry: Entry }
  | { kind: 'capture' | 'assign'; changes: InstructionChanges };

function MissingInstruction({
  entry,
  choices,
  onReplace,
  onRemove,
  busy,
}: {
  entry: Entry;
  choices: readonly EditorRow[];
  onReplace: (id: string) => void;
  onRemove: () => void;
  busy: boolean;
}) {
  const [replacement, setReplacement] = useState('');
  const name = entry.name || 'Deleted item';
  const valid = choices.some(({ item }) => item.id === replacement);
  return (
    <li className="flex flex-wrap items-center gap-2 text-sm">
      <span className="min-w-0 [overflow-wrap:anywhere]">
        {name} · {describeInstruction(entry)}
      </span>
      {choices.length > 0 && (
        <>
          <select
            className="select select-sm min-w-0 max-w-full sm:max-w-xs"
            aria-label={`Replace ${name} with`}
            value={valid ? replacement : ''}
            onChange={(event) => setReplacement(event.target.value)}
          >
            <option value="">Choose a replacement</option>
            {choices.map(({ item, location }) => (
              <option key={item.id} value={item.id}>
                {item.name} · {location}
              </option>
            ))}
          </select>
          <button
            type="button"
            className="btn btn-sm"
            disabled={busy || !valid}
            onClick={() => onReplace(replacement)}
          >
            Replace
          </button>
        </>
      )}
      <button
        type="button"
        className="btn btn-sm btn-ghost text-error"
        disabled={busy}
        aria-label={`Remove ${name}`}
        onClick={onRemove}
      >
        Remove
      </button>
    </li>
  );
}

export function LoadoutEditor({
  character,
  loadout,
  onEdit,
  focusName,
  onClose,
}: {
  character: CharacterDetail;
  loadout: LocalCharacterLoadout;
  onEdit: (loadoutId: string, created?: boolean) => void;
  focusName?: boolean;
  onClose: () => void;
}) {
  const { id: characterId, inventory: items } = character;
  const id = useId();
  const toasts = useToasts();
  const nameRef = useRef<HTMLInputElement>(null);
  const [filter, setFilter] = useState('');
  const [configured, setConfigured] = useState(false);
  const [differences, setDifferences] = useState(false);
  const [selection, setSelection] = useState<ReadonlySet<string>>(new Set());
  const [action, setAction] = useState<Instruction>('equip');
  const [destination, setDestination] = useState('');
  const [review, setReview] = useState<Review | null>(null);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState('');
  const mode = useDraftField<LoadoutMode>({
    name: 'Loadout mode',
    serverValue: loadout.mode ?? 'complete',
    onSave: (value) => setLoadoutMode(characterId, loadout.id, value),
    enqueueOnCommit: {
      readCommitted: async () => {
        const row = await getLocalDb().characterLoadouts.get(loadout.id);
        if (!row) throw new Error('This loadout no longer exists');
        return row.mode ?? 'complete';
      },
    },
    flashKey: makeFlashKey('character_loadout', loadout.id, 'mode'),
  });
  const itemsFlash = useFlashState(makeFlashKey('character_loadout', loadout.id, 'itemIds'));
  const name = useDraftField<string>({
    name: 'Loadout name',
    serverValue: loadout.name,
    parse: (raw) => raw.trim(),
    validate: (value) =>
      value === ''
        ? 'Enter a name'
        : value.length > LOADOUT_NAME_MAX
          ? `Use ${LOADOUT_NAME_MAX} characters or fewer`
          : null,
    onSave: (value) => renameLoadout(characterId, loadout.id, value),
    enqueueOnCommit: {
      readCommitted: async () => {
        const row = await getLocalDb().characterLoadouts.get(loadout.id);
        if (!row) throw new Error('This loadout no longer exists');
        return row.name;
      },
    },
    flashKey: makeFlashKey('character_loadout', loadout.id, 'name'),
  });

  useEffect(() => {
    if (!focusName) return;
    nameRef.current?.focus();
    nameRef.current?.select();
  }, [focusName]);

  const locations = useMemo(() => stashLocationNames(items), [items]);
  const readInstruction = useMemo(() => instructionReader(loadout.id), [loadout.id]);
  const { plan, rows, missing, choices } = useMemo(() => {
    const plan = planLoadoutSwitch(items, loadout, null, new Date().toISOString());
    const entries = indexedEntries(loadout.itemIds);
    const rows = editorRows(items, entries, plan);
    const missing = plan.missingIds.flatMap((key) => entries.get(key.toLowerCase()) ?? []);
    return { plan, rows, missing, choices: missing.length ? rows.filter((row) => !row.entry) : [] };
  }, [items, loadout]);

  const search = filter.trim().toLocaleLowerCase();
  const visible = rows.filter(
    ({ item, entry, different }) =>
      (!configured || entry) &&
      (!differences || different) &&
      (!search || item.name.toLocaleLowerCase().includes(search)),
  );
  const sections = [
    { label: 'On the player', rows: visible.filter((row) => !row.stashed) },
    { label: 'Stashed', rows: visible.filter((row) => row.stashed) },
  ];
  const targets = selection.size ? visible.filter(({ item }) => selection.has(item.id)) : visible;
  const location = action === 'stash' ? destination.trim() || undefined : undefined;
  const error = locationError(location ?? '');

  function resetSelection() {
    setSelection(new Set());
    setNotice('');
  }

  function startReview(kind: 'capture' | 'assign') {
    const changes =
      kind === 'capture'
        ? instructionReview(rows)
        : instructionReview(targets, { action, location });
    if (!changes.size) {
      setNotice(
        kind === 'capture'
          ? 'The equipped set already matches.'
          : 'These instructions already match.',
      );
      return;
    }
    let count = loadout.itemIds.length;
    for (const change of changes.values()) {
      if (!change.after) count--;
      else if (!change.before) count++;
    }
    if (count > LOADOUT_ITEM_MAX) {
      setNotice(
        `Remove ${count - LOADOUT_ITEM_MAX} instructions to stay within ${LOADOUT_ITEM_MAX} items.`,
      );
      return;
    }
    setNotice('');
    setReview({ kind, changes });
  }

  async function run(task: () => Promise<void>) {
    if (busy) return;
    setBusy(true);
    try {
      await task();
      setReview(null);
      resetSelection();
    } catch (err) {
      toasts.push(
        `Couldn't change ${loadout.name} — ${err instanceof Error ? err.message : String(err)}`,
        { kind: 'error' },
      );
    } finally {
      setBusy(false);
    }
  }

  async function confirm(review: Review) {
    if (review.kind === 'delete') {
      await deleteLoadout(characterId, loadout.id, loadout.name);
      onClose();
      return;
    }
    if (review.kind === 'remove') {
      await assignLoadoutItems(loadout.id, [review.entry.itemId], 'default');
      return;
    }
    const current =
      review.kind === 'capture'
        ? instructionReview(rows)
        : instructionReview(targets, { action, location });
    if (
      current.size !== review.changes.size ||
      [...current].some(([key, change]) => {
        const previous = review.changes.get(key);
        return (
          !previous ||
          previous.name !== change.name ||
          previous.before?.action !== change.before?.action ||
          previous.before?.location !== change.before?.location ||
          previous.after?.action !== change.after?.action ||
          previous.after?.location !== change.after?.location
        );
      })
    ) {
      setReview(null);
      throw new Error('Equipment changed. Review the instructions again.');
    }
    if (review.kind === 'capture') {
      await captureLoadout(
        characterId,
        loadout.id,
        loadout.itemIds,
        applyCapture(loadout.itemIds, current),
      );
    } else {
      await assignLoadoutItems(loadout.id, [...current.keys()], action, location);
    }
    toasts.push(`Updated ${loadout.name}.`);
  }

  return (
    <section
      aria-label={`Loadout ${loadout.name}`}
      className="min-w-0 space-y-4 rounded-xl border border-base-300 bg-base-200/60 p-3 sm:p-5"
    >
      <div className="flex items-start justify-between gap-3">
        <h3 className="font-display text-lg">Loadout</h3>
        <button type="button" className="btn btn-ghost btn-sm" onClick={onClose} disabled={busy}>
          Done
        </button>
      </div>
      <div className="flex flex-wrap items-start gap-3">
        <label
          htmlFor={`${id}-name`}
          className="flex min-w-0 max-w-sm flex-[1_1_14rem] flex-col gap-1 text-sm"
        >
          <span className="label-eyebrow">Name</span>
          <input
            {...name.inputProps}
            ref={nameRef}
            id={`${id}-name`}
            maxLength={LOADOUT_NAME_MAX}
            className="field-rollback-flash input input-sm input-bordered w-full min-w-0"
            aria-invalid={name.error != null}
            aria-describedby={name.error ? `${id}-name-error` : undefined}
          />
          {name.error && (
            <span role="alert" id={`${id}-name-error`} className="text-xs text-error">
              {name.error}
            </span>
          )}
        </label>
        <label className="flex min-w-0 flex-col gap-1 text-sm">
          <span className="label-eyebrow">Loadout mode</span>
          <select
            className="field-rollback-flash select select-sm w-36 max-w-full min-w-0"
            value={mode.value}
            data-flashing={mode.inputProps['data-flashing']}
            data-flash-parity={mode.inputProps['data-flash-parity']}
            onChange={(event) => {
              mode.setValue(event.target.value);
              mode.commit();
            }}
          >
            <option value="complete">Complete</option>
            <option value="partial">Partial</option>
          </select>
        </label>
        <div className="flex flex-wrap gap-2 self-end">
          <button
            type="button"
            className="btn btn-sm"
            disabled={busy}
            onClick={() =>
              run(async () => {
                const copy = await duplicateLoadout(characterId, loadout.id);
                onEdit(copy, true);
              })
            }
          >
            Duplicate loadout
          </button>
          <button
            type="button"
            className="btn btn-sm"
            disabled={busy}
            onClick={() => startReview('capture')}
          >
            Update from current
          </button>
        </div>
      </div>
      <p className="text-sm text-muted">
        {mode.value === 'complete'
          ? 'Default unequips items in place.'
          : 'Default leaves items unchanged.'}{' '}
        Carry keeps an item on the player without equipping it. Unchanged keeps its current state.
        Contents follow a moving container unless assigned elsewhere.
      </p>
      <LoadoutPreview character={character} plan={plan} />
      <LoadoutWarnings character={character} loadout={loadout} plan={plan} />
      {notice && <output className="text-sm">{notice}</output>}
      <fieldset
        className="field-rollback-flash min-w-0 space-y-2 rounded-lg"
        {...itemsFlash.flashProps}
      >
        <legend className="label-eyebrow mb-1">Items</legend>
        {missing.length > 0 && (
          <ul className="space-y-2">
            {missing.map((entry) => (
              <MissingInstruction
                key={entry.itemId}
                entry={entry}
                choices={choices}
                busy={busy}
                onRemove={() => setReview({ kind: 'remove', entry })}
                onReplace={(replacement) =>
                  run(() => replaceLoadoutItem(loadout.id, entry.itemId, replacement))
                }
              />
            ))}
          </ul>
        )}
        {items.length ? (
          <>
            <div className="flex flex-wrap items-center gap-x-4 gap-y-2 text-sm">
              <input
                type="search"
                className="input input-sm min-w-0 flex-[1_1_12rem] sm:max-w-xs"
                value={filter}
                onChange={(event) => {
                  setFilter(event.target.value);
                  resetSelection();
                }}
                placeholder="Filter item names…"
                aria-label="Filter loadout items"
              />
              <label className="flex min-h-8 items-center gap-2">
                <input
                  type="checkbox"
                  className="checkbox checkbox-sm"
                  checked={configured}
                  onChange={(event) => {
                    setConfigured(event.target.checked);
                    resetSelection();
                  }}
                />{' '}
                Configured only
              </label>
              <label className="flex min-h-8 items-center gap-2">
                <input
                  type="checkbox"
                  className="checkbox checkbox-sm"
                  checked={differences}
                  onChange={(event) => {
                    setDifferences(event.target.checked);
                    resetSelection();
                  }}
                />{' '}
                Differences only
              </label>
              <output className="text-xs text-muted">
                {visible.length} of {items.length} items
              </output>
              {(configured || differences || filter) && (
                <button
                  type="button"
                  className="btn btn-sm btn-ghost"
                  onClick={() => {
                    setConfigured(false);
                    setDifferences(false);
                    setFilter('');
                    resetSelection();
                  }}
                >
                  Clear filters
                </button>
              )}
            </div>
            <div className="flex flex-wrap items-end gap-2">
              <label htmlFor={`${id}-bulk`} className="flex min-w-0 flex-col gap-1 text-xs">
                {selection.size ? `${targets.length} selected` : `${visible.length} visible`}
                <InstructionSelect
                  id={`${id}-bulk`}
                  label="Visible items instruction"
                  value={action}
                  onChange={setAction}
                />
              </label>
              {action === 'stash' && (
                <label htmlFor={`${id}-stash`} className="flex min-w-0 flex-col gap-1 text-xs">
                  Stash location (optional)
                  <SuggestionCombobox
                    aria-label="Stash location for visible items"
                    value={destination}
                    onChange={setDestination}
                    options={locations}
                    inputProps={{
                      id: `${id}-stash`,
                      'aria-invalid': !!error,
                      'aria-describedby': error ? `${id}-location-error` : undefined,
                    }}
                  />
                </label>
              )}
              <button
                type="button"
                className="btn btn-sm"
                disabled={busy || !targets.length || !!error}
                onClick={() => startReview('assign')}
              >
                {selection.size ? 'Assign to selected items' : 'Assign to visible items'}
              </button>
              {selection.size > 0 && (
                <button type="button" className="btn btn-ghost btn-sm" onClick={resetSelection}>
                  Clear selection
                </button>
              )}
            </div>
            {error && (
              <p className="text-xs text-error" id={`${id}-location-error`}>
                {error}
              </p>
            )}
            <div className="max-h-[min(24rem,65dvh)] overflow-y-auto rounded-lg border border-base-300 bg-base-100 py-1">
              {sections.map(
                (section) =>
                  section.rows.length > 0 && (
                    <div key={section.label}>
                      <h4 className="px-2 pt-1 text-xs font-medium text-muted">{section.label}</h4>
                      <ul className="divide-y divide-base-200">
                        {section.rows.map((row) => (
                          <LoadoutInstruction
                            key={row.item.id}
                            row={row}
                            locations={locations}
                            loadoutId={loadout.id}
                            readInstruction={readInstruction}
                            selected={selection.has(row.item.id)}
                            onSelect={(checked) => {
                              setSelection((prev) => {
                                const next = new Set(prev);
                                if (checked) next.add(row.item.id);
                                else next.delete(row.item.id);
                                return next;
                              });
                            }}
                          />
                        ))}
                      </ul>
                    </div>
                  ),
              )}
              {!visible.length && <p className="px-2 py-1 text-sm text-muted">No matching items</p>}
            </div>
          </>
        ) : (
          <p className="text-sm text-muted">No inventory items</p>
        )}
      </fieldset>
      <button
        type="button"
        className="btn btn-ghost btn-sm text-error"
        disabled={busy}
        onClick={() => setReview({ kind: 'delete' })}
      >
        Delete loadout
      </button>
      {review && (
        <ConfirmDialog
          open
          compact
          pending={busy}
          onCancel={() => setReview(null)}
          onConfirm={() => run(() => confirm(review))}
          title={
            review.kind === 'delete'
              ? `Delete ${loadout.name}?`
              : review.kind === 'remove'
                ? `Remove ${review.entry.name || 'deleted item'}?`
                : `Update ${loadout.name}?`
          }
          tone={review.kind === 'delete' || review.kind === 'remove' ? 'error' : 'primary'}
          cancelLabel={review.kind === 'delete' ? 'Keep' : 'Cancel'}
          confirmLabel={
            review.kind === 'delete'
              ? 'Delete'
              : review.kind === 'remove'
                ? 'Remove'
                : review.kind === 'capture'
                  ? 'Update loadout'
                  : 'Apply instructions'
          }
        >
          {review.kind === 'delete' ? (
            'Its items stay in the inventory.'
          ) : review.kind === 'remove' ? (
            `Remove the ${describeInstruction(review.entry)} instruction from ${loadout.name}.`
          ) : (
            <>
              <p>
                {review.kind === 'capture'
                  ? 'Match the currently equipped items.'
                  : 'Change these item instructions.'}{' '}
                Inventory stays as it is.
              </p>
              <ul className="my-2 list-inside list-disc">
                {[...review.changes].map(([key, change]) => (
                  <li key={key}>
                    {change.name}: {describeInstruction(change.before)} →{' '}
                    {describeInstruction(change.after)}
                  </li>
                ))}
              </ul>
            </>
          )}
        </ConfirmDialog>
      )}
    </section>
  );
}
