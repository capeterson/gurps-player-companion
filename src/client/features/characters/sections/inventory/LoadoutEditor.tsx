import { useEffect, useId, useMemo, useRef, useState } from 'react';
import {
  type ResolvedLoadout,
  planLoadoutSwitch,
  resolveLoadout,
} from '../../../../../shared/domain/loadouts.ts';
import {
  LOADOUT_INCLUDE_MAX,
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
  type InheritedInstruction,
  type Instruction,
  type InstructionChanges,
  applyCapture,
  describeInstruction,
  editorRows,
  indexedEntries,
  instructionReview,
  sameEntry,
} from './loadoutEditorRows.ts';
import {
  assignLoadoutItems,
  captureLoadout,
  deleteLoadout,
  duplicateLoadout,
  renameLoadout,
  replaceLoadoutItem,
  setIncludedLoadouts,
  setLoadoutMode,
} from './loadoutMutations.ts';
import { withStackKeys } from './loadoutPresentation.ts';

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

const idList = (raw: string) => raw.split(' ').filter(Boolean);

/** Partial loadouts whose instructions this loadout reuses. Includes resolve one
 * level, so a loadout that others include cannot include loadouts itself. */
function IncludedLoadouts({
  characterId,
  loadout,
  loadouts,
  resolved,
  itemName,
  includers,
  onInspect,
}: {
  characterId: string;
  loadout: LocalCharacterLoadout;
  loadouts: readonly LocalCharacterLoadout[];
  resolved: ResolvedLoadout;
  includers: readonly LocalCharacterLoadout[];
  onInspect: (itemId: string) => void;
  itemName: (itemId: string) => { label: string; inInventory: boolean };
}) {
  const id = useId();
  const self = loadout.id.toLowerCase();
  const draft = useDraftField<string>({
    name: `${loadout.name}: included loadouts`,
    serverValue: (loadout.includedLoadoutIds ?? []).join(' '),
    onSave: (raw) => setIncludedLoadouts(characterId, loadout.id, idList(raw)),
    enqueueOnCommit: {
      readCommitted: async () => {
        const row = await getLocalDb().characterLoadouts.get(loadout.id);
        if (!row) throw new Error('This loadout no longer exists');
        return (row.includedLoadoutIds ?? []).join(' ');
      },
    },
    flashKey: makeFlashKey('character_loadout', loadout.id, 'includedLoadoutIds'),
  });
  const included = idList(draft.value);
  const order = new Map(included.map((ref, index) => [ref.toLowerCase(), index + 1]));
  const byId = new Map(loadouts.map((other) => [other.id.toLowerCase(), other]));
  const options = loadouts.filter((other) => {
    const otherId = other.id.toLowerCase();
    if (otherId === self) return false;
    return order.has(otherId) || (other.mode === 'partial' && !other.includedLoadoutIds?.length);
  });
  const { missingIncludeIds: missing, conflicts, sources } = resolved;
  if (!options.length && !missing.length && !includers.length) return null;
  const blocked = includers.length > 0 || included.length >= LOADOUT_INCLUDE_MAX;
  const conflictingEntries = new Map<string, ReadonlyMap<string, Entry>>();
  for (const { loadoutIds } of conflicts) {
    for (const ref of loadoutIds) {
      if (conflictingEntries.has(ref)) continue;
      const other = byId.get(ref.toLowerCase());
      if (other) conflictingEntries.set(ref, indexedEntries(other.itemIds));
    }
  }

  function save(ids: readonly string[]) {
    draft.setValue(ids.join(' '));
    draft.commit();
  }
  return (
    <fieldset
      className="field-rollback-flash min-w-0 space-y-2 rounded-lg"
      data-flashing={draft.inputProps['data-flashing']}
      data-flash-parity={draft.inputProps['data-flash-parity']}
    >
      <legend className="label-eyebrow mb-1">Included loadouts</legend>
      {blocked && (
        <p id={`${id}-blocked`} className="text-sm text-muted [overflow-wrap:anywhere]">
          {includers.length
            ? `Used by ${includers.map((other) => other.name).join(', ')}. This loadout cannot include others.`
            : `Remove a loadout to include another (maximum ${LOADOUT_INCLUDE_MAX}).`}
        </p>
      )}
      {options.length > 0 && (
        <ul className="flex flex-wrap gap-x-4 gap-y-1">
          {options.map((other) => {
            const priority = order.get(other.id.toLowerCase());
            const checked = priority !== undefined;
            return (
              <li key={other.id} className="min-w-0">
                <label className="flex min-h-8 items-center gap-2 text-sm [overflow-wrap:anywhere] pointer-coarse:min-h-11">
                  <input
                    type="checkbox"
                    className="checkbox checkbox-sm"
                    aria-label={`Include ${other.name}`}
                    aria-describedby={blocked ? `${id}-blocked` : undefined}
                    checked={checked}
                    disabled={!checked && blocked}
                    onChange={(event) =>
                      save(
                        event.target.checked
                          ? [...included, other.id]
                          : included.filter((ref) => ref.toLowerCase() !== other.id.toLowerCase()),
                      )
                    }
                  />
                  <span>
                    {checked && included.length > 1 && `${priority}. `}
                    {other.name}
                  </span>
                </label>
              </li>
            );
          })}
        </ul>
      )}
      {missing.length > 0 && (
        <ul className="space-y-1">
          {missing.map((ref) => {
            const name = ref.toLowerCase() === self ? loadout.name : 'Deleted loadout';
            return (
              <li key={ref} className="flex flex-wrap items-center gap-2 text-sm">
                <span className="min-w-0 [overflow-wrap:anywhere]">
                  {ref.toLowerCase() === self ? `${name} cannot include itself` : name}
                </span>
                <button
                  type="button"
                  className="btn btn-sm btn-ghost text-error pointer-coarse:min-h-11"
                  aria-label={`Remove ${name}`}
                  onClick={() =>
                    save(included.filter((other) => other.toLowerCase() !== ref.toLowerCase()))
                  }
                >
                  Remove
                </button>
              </li>
            );
          })}
        </ul>
      )}
      {conflicts.length > 0 && (
        <div className="text-sm">
          <p className="font-medium">Different instructions</p>
          <ul className="list-inside list-disc">
            {conflicts.map(({ itemId, loadoutIds }) => {
              const winner = sources.get(itemId);
              const others = loadoutIds.filter((ref) => ref !== winner);
              const name = itemName(itemId);
              const describeSource = (ref: string) => {
                const other = byId.get(ref.toLowerCase());
                const entry = conflictingEntries.get(ref)?.get(itemId);
                return `${other?.name} (${describeInstruction(entry)})`;
              };
              return (
                <li key={itemId} className="[overflow-wrap:anywhere]">
                  {name.inInventory ? (
                    <button
                      type="button"
                      className="link min-h-6 max-w-full text-left pointer-coarse:min-h-11"
                      aria-label={`Review instruction for ${name.label}`}
                      onClick={() => onInspect(itemId)}
                    >
                      {name.label}
                    </button>
                  ) : (
                    name.label
                  )}
                  : {winner && describeSource(winner)} takes priority over{' '}
                  {others.map(describeSource).join(', ')}
                </li>
              );
            })}
          </ul>
        </div>
      )}
      {draft.error && (
        <span role="alert" className="text-xs text-error">
          {draft.error}
        </span>
      )}
    </fieldset>
  );
}

export function LoadoutEditor({
  character,
  loadout,
  loadouts,
  onEdit,
  focusName,
  onClose,
}: {
  character: CharacterDetail;
  loadout: LocalCharacterLoadout;
  /** All of the character's loadouts, in menu order. */
  loadouts: readonly LocalCharacterLoadout[];
  onEdit: (loadoutId: string, created?: boolean) => void;
  focusName?: boolean;
  onClose: () => void;
}) {
  const { id: characterId, inventory: items } = character;
  const id = useId();
  const toasts = useToasts();
  const nameRef = useRef<HTMLInputElement>(null);
  const editorRef = useRef<HTMLElement>(null);
  const [focusTarget, setFocusTarget] = useState<HTMLElement | null>(null);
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
    if (!focusName) {
      editorRef.current?.focus();
      return;
    }
    nameRef.current?.focus();
    nameRef.current?.select();
  }, [focusName]);

  useEffect(() => {
    focusTarget?.focus();
    if (focusTarget) setFocusTarget(null);
  }, [focusTarget]);

  const includers = useMemo(
    () =>
      loadouts.filter(
        (other) => other.id !== loadout.id && other.includedLoadoutIds?.includes(loadout.id),
      ),
    [loadout.id, loadouts],
  );
  const stacks = useMemo(() => withStackKeys(items), [items]);
  const locations = useMemo(() => stashLocationNames(items), [items]);
  const readInstruction = useMemo(() => instructionReader(loadout.id), [loadout.id]);
  const { resolved, plan, rows, captureRows, missing, choices, itemName } = useMemo(() => {
    const resolved = resolveLoadout(loadout, loadouts);
    let nextId = 0;
    const plan = planLoadoutSwitch(
      stacks,
      resolved.loadout,
      null,
      character.updatedAt,
      () => `preview-${++nextId}`,
    );
    // Resolving without own entries names the include behind every overridden item.
    const includes = resolveLoadout({ ...loadout, itemIds: [] }, loadouts);
    const includeEntries = indexedEntries(includes.loadout.itemIds);
    const names = new Map(loadouts.map((other) => [other.id.toLowerCase(), other.name]));
    const inherited = new Map<string, InheritedInstruction>();
    for (const [itemId, source] of includes.sources) {
      const entry = includeEntries.get(itemId.toLowerCase());
      if (entry)
        inherited.set(itemId.toLowerCase(), { entry, from: names.get(source.toLowerCase()) ?? '' });
    }
    const own = indexedEntries(loadout.itemIds);
    const rows = editorRows(stacks, plan, own, inherited);
    // Remainders are listed with their source, but Update from current must see
    // every row: an independently equipped remainder is part of the equipment.
    const captureRows = items.map((item) => ({
      item,
      entry: own.get(item.id.toLowerCase()),
      inherited: inherited.get(item.id.toLowerCase()),
    }));
    const missing = plan.missingIds.flatMap((key) => own.get(key.toLowerCase()) ?? []);
    const effective = indexedEntries(resolved.loadout.itemIds);
    const itemNames = new Map(items.map((item) => [item.id.toLowerCase(), item.name]));
    const itemName = (itemId: string) => ({
      label: itemNames.get(itemId) ?? effective.get(itemId)?.name ?? 'Deleted item',
      inInventory: itemNames.has(itemId),
    });
    return {
      resolved,
      plan,
      rows,
      captureRows,
      missing,
      choices: missing.length ? rows.filter((row) => !row.entry && !row.inherited) : [],
      itemName,
    };
  }, [items, stacks, loadout, loadouts, character.updatedAt]);

  const search = filter.trim().toLocaleLowerCase();
  const visible = rows.filter(
    ({ item, entry, inherited, different }) =>
      (!configured || entry || inherited) &&
      (!differences || different) &&
      (!search || item.name.toLocaleLowerCase().includes(search)),
  );
  const visibleIds = new Set(visible.map(({ item }) => item.id));
  const sections = [
    { label: 'On the player', rows: rows.filter((row) => !row.stashed) },
    { label: 'Stashed', rows: rows.filter((row) => row.stashed) },
  ];
  const targets = selection.size ? visible.filter(({ item }) => selection.has(item.id)) : visible;
  const location = action === 'stash' ? destination.trim() || undefined : undefined;
  const error = locationError(location ?? '');

  function resetSelection() {
    setSelection(new Set());
    setNotice('');
  }

  function reveal(target: HTMLElement | null) {
    if (!target) return;
    if (target.closest('[hidden]')) {
      setConfigured(false);
      setDifferences(false);
      setFilter('');
      resetSelection();
    }
    setFocusTarget(target);
  }

  function hasInvalidDraft() {
    const invalid = editorRef.current?.querySelector<HTMLInputElement>(
      'li input[aria-invalid="true"]',
    );
    if (!invalid) return false;
    reveal(invalid);
    return true;
  }

  function startReview(kind: 'capture' | 'assign') {
    if (hasInvalidDraft()) return;
    const changes =
      kind === 'capture'
        ? instructionReview(captureRows)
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
        ? instructionReview(captureRows)
        : instructionReview(targets, { action, location });
    if (
      current.size !== review.changes.size ||
      [...current].some(([key, change]) => {
        const previous = review.changes.get(key);
        return (
          !previous ||
          previous.name !== change.name ||
          previous.inherited?.from !== change.inherited?.from ||
          !sameEntry(previous.inherited?.entry, change.inherited?.entry) ||
          !sameEntry(previous.before, change.before) ||
          !sameEntry(previous.after, change.after)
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
      ref={editorRef}
      tabIndex={-1}
      aria-label={`Loadout ${loadout.name}`}
      className="min-w-0 space-y-4 rounded-xl border border-base-300 bg-base-200/60 p-3 sm:p-5"
    >
      <div className="flex items-start justify-between gap-3">
        <h3 className="font-display text-lg">Loadout</h3>
        <button
          type="button"
          className="btn btn-ghost btn-sm pointer-coarse:min-h-11"
          onClick={() => {
            if (!hasInvalidDraft()) onClose();
          }}
          disabled={busy}
        >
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
            onClick={() => {
              if (hasInvalidDraft()) return;
              void run(async () => {
                const copy = await duplicateLoadout(characterId, loadout.id);
                onEdit(copy, true);
              });
            }}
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
        {!!loadout.includedLoadoutIds?.length && 'Default uses included instructions first. '}
        {mode.value === 'complete'
          ? 'Unassigned items are unequipped in place.'
          : 'Unassigned items stay unchanged.'}
      </p>
      <LoadoutPreview character={character} plan={plan} />
      <LoadoutWarnings character={character} loadout={resolved.loadout} plan={plan} />
      {notice && <output className="text-sm">{notice}</output>}
      <IncludedLoadouts
        characterId={characterId}
        loadout={loadout}
        loadouts={loadouts}
        resolved={resolved}
        itemName={itemName}
        includers={includers}
        onInspect={(itemId) => reveal(document.getElementById(`${id}-instruction-${itemId}`))}
      />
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
              <label className="flex min-h-8 items-center gap-2 pointer-coarse:min-h-11">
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
              <label className="flex min-h-8 items-center gap-2 pointer-coarse:min-h-11">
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
                {visible.length} of {rows.length} items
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
              <label
                htmlFor={`${id}-bulk`}
                className="flex w-36 max-w-full min-w-0 flex-col gap-1 text-xs"
              >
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
            <div className="@container max-h-[min(24rem,65dvh)] overflow-y-auto rounded-lg border border-base-300 bg-base-100 py-1">
              {sections.map(
                (section) =>
                  section.rows.length > 0 && (
                    <div
                      key={section.label}
                      hidden={!section.rows.some(({ item }) => visibleIds.has(item.id))}
                    >
                      <h4 className="px-2 pt-1 text-xs font-medium text-muted">{section.label}</h4>
                      <ul className="divide-y divide-base-200">
                        {section.rows.map((row) => (
                          <LoadoutInstruction
                            key={row.item.id}
                            row={row}
                            hidden={!visibleIds.has(row.item.id)}
                            instructionId={`${id}-instruction-${row.item.id.toLowerCase()}`}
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
            <>
              <p>Its items stay in the inventory.</p>
              {includers.length > 0 && (
                <p>
                  These loadouts will lose its instructions:{' '}
                  {includers.map((other) => other.name).join(', ')}.
                </p>
              )}
            </>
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
                {[...review.changes].map(([key, change]) => {
                  const fallback = change.inherited
                    ? `From ${change.inherited.from}: ${describeInstruction(change.inherited.entry)}`
                    : 'Default';
                  return (
                    <li key={key}>
                      {change.name}: {change.before ? describeInstruction(change.before) : fallback}{' '}
                      → {change.after ? describeInstruction(change.after) : fallback}
                    </li>
                  );
                })}
              </ul>
            </>
          )}
        </ConfirmDialog>
      )}
    </section>
  );
}
