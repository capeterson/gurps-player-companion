import { type FormEvent, useId, useRef, useState } from 'react';
import type { PricingResolution } from '../../../shared/schemas/calculation.ts';
import type { LibraryItemOut } from '../../../shared/schemas/campaignLibrary.ts';
import { type SharedGearDetails, sharedGearDetails } from '../../../shared/schemas/sharedGear.ts';
import { AppIcon } from '../../components/ui/AppIcon.tsx';
import { LibraryAutocomplete } from '../../components/ui/LibraryAutocomplete.tsx';
import { draftValuesEqual } from '../../drafts/draftValues.ts';
import { DraftStatus, draftAccentClass } from '../../drafts/index.ts';
import { useDialogState } from '../../hooks/useDialogState.ts';
import { enqueueAddGroupGear } from '../../sync/groupGear.ts';
import { newClientId } from '../../sync/outbox.ts';
import { useLibraryFetcher } from '../characters/sections/useLibraryFetcher.ts';
import type { SheetCreationDraft } from '../characters/sections/useSheetCreationDraft.ts';
import { PricingResolver } from '../library/PricingResolver.tsx';
import { pricingDisplayValue } from '../library/pricingDisplay.ts';

export type GroupGearCreationValues = {
  name: string;
  qty: string;
  weight: string;
  cost: string;
  notes: string;
  pricing: PricingResolution | null;
  pickedLibraryItem: LibraryItemOut | null;
};

export const GROUP_GEAR_CREATION_DEFAULTS: GroupGearCreationValues = {
  name: '',
  qty: '1',
  weight: '',
  cost: '',
  notes: '',
  pricing: null,
  pickedLibraryItem: null,
};

export function describeGroupGearDraft(values: GroupGearCreationValues): string {
  const name = values.name.trim();
  return name ? `new group gear item ${name}` : 'new group gear item';
}

type FieldKey = 'name' | 'qty' | 'weight' | 'cost' | 'notes';
type FieldErrors = Partial<Record<FieldKey, string>>;

/** Blank weight and cost mean none, as in Inventory's Add item; anything else must parse. */
function parseAmount(raw: string, label: string, max: number): number | string {
  if (raw.trim() === '') return 0;
  const value = Number(raw.trim());
  if (!Number.isFinite(value)) return `${label} must be a number.`;
  if (value < 0) return `${label} can't be negative.`;
  if (value > max) return `${label} can be at most ${max.toLocaleString()}.`;
  return value;
}

/** The preserved item data a library pick contributes; none for a typed item. */
function libraryDetails(
  pick: LibraryItemOut,
  pricing: PricingResolution | null,
): SharedGearDetails {
  return sharedGearDetails.parse({
    isContainer: pick.isContainer,
    hideawayCapacityLbs: pick.isContainer ? pick.hideawayCapacityLbs : 0,
    weightReductionPercent: pick.isContainer ? pick.weightReductionPercent : 0,
    isArmor: pick.isArmor,
    armor: pick.isArmor ? pick.armor : null,
    weaponData: pick.weaponData,
    powerstoneData: pick.powerstoneData,
    magicItemData: pick.magicItemData,
    enchantments: pick.enchantments,
    libraryItemId: pick.id,
    pricingResolution: pricing,
    contents: [],
  });
}

export function AddGroupGearDialog({
  campaignId,
  open,
  onClose,
  creation,
}: {
  campaignId: string;
  open: boolean;
  onClose: () => void;
  creation: SheetCreationDraft<GroupGearCreationValues>;
}) {
  const dialogRef = useDialogState(open);
  const fieldId = useId();
  const [errors, setErrors] = useState<FieldErrors>({});
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [resolverOpen, setResolverOpen] = useState(false);
  const { draft, values, setField, setValues } = creation;
  const { name, qty, weight, cost, notes, pricing, pickedLibraryItem } = values;
  const liveValues = useRef(values);
  liveValues.current = values;
  const { fetchOptions, allSources, setAllSources } = useLibraryFetcher<LibraryItemOut>(
    'items',
    campaignId,
  );

  function edit<K extends FieldKey>(key: K, value: GroupGearCreationValues[K]) {
    setField(key, value);
    if (errors[key]) setErrors(({ [key]: _cleared, ...rest }) => rest);
  }

  function onPick(option: LibraryItemOut) {
    setErrors({});
    setValues({
      pickedLibraryItem: option,
      pricing: null,
      name: option.name,
      ...(option.weightLbs != null ? { weight: String(option.weightLbs) } : {}),
      ...(option.cost != null ? { cost: String(option.cost) } : {}),
      ...(option.defaultQuantity != null ? { qty: String(option.defaultQuantity) } : {}),
    });
    if (option.calculation) setResolverOpen(true);
  }

  async function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!creation.ready || submitting) return;
    const form = event.currentTarget;
    const next: FieldErrors = {};
    const trimmed = name.trim();
    if (!trimmed) next.name = 'Enter an item name.';
    else if (trimmed.length > 160) next.name = 'Use at most 160 characters.';
    const qtyText = qty.trim();
    if (!/^\d+$/.test(qtyText) || Number(qtyText) < 1)
      next.qty = 'Enter a whole number of at least 1.';
    else if (Number(qtyText) > 1_000_000) next.qty = 'Quantity can be at most 1,000,000.';
    const weightLbs = parseAmount(weight, 'Unit weight', 1_000_000);
    if (typeof weightLbs === 'string') next.weight = weightLbs;
    const unitCost = parseAmount(cost, 'Unit cost', 100_000_000_000);
    if (typeof unitCost === 'string') next.cost = unitCost;
    if (notes.length > 20_000) next.notes = 'Use at most 20,000 characters.';
    setErrors(next);
    setSubmitError(null);
    const firstInvalid = (['name', 'qty', 'weight', 'cost', 'notes'] as const).find(
      (key) => next[key],
    );
    if (firstInvalid) {
      form.querySelector<HTMLElement>(`#${CSS.escape(`${fieldId}-${firstInvalid}`)}`)?.focus();
      return;
    }
    // The pick still names the item: keep its mechanics and library link.
    const linked =
      pickedLibraryItem && pickedLibraryItem.name === trimmed ? pickedLibraryItem : null;
    if (linked?.calculation && !pricing) {
      setResolverOpen(true);
      return;
    }
    const submitted = values;
    setSubmitting(true);
    try {
      await enqueueAddGroupGear({
        campaignId,
        entityId: newClientId(),
        body: {
          name: trimmed,
          quantity: Number(qtyText),
          weightLbs: weightLbs as number,
          cost: unitCost as number,
          notes: notes.trim() === '' ? null : notes,
          ...(linked ? { details: libraryDetails(linked, pricing) } : {}),
        },
      });
      // Only fields still holding the submitted value reset; anything typed
      // meanwhile keeps the dialog open as the user left it.
      const untouched = (Object.keys(submitted) as (keyof GroupGearCreationValues)[]).every((key) =>
        draftValuesEqual(liveValues.current[key], submitted[key]),
      );
      creation.clearSubmitted(submitted);
      if (untouched) {
        setResolverOpen(false);
        onClose();
      }
    } catch (error) {
      setSubmitError(error instanceof Error ? error.message : 'Please try again.');
    } finally {
      setSubmitting(false);
    }
  }

  const describedBy = (key: FieldKey) => (errors[key] ? `${fieldId}-${key}-error` : undefined);
  const fieldError = (key: FieldKey) =>
    errors[key] && (
      <span id={`${fieldId}-${key}-error`} className="text-xs text-error">
        {errors[key]}
      </span>
    );

  return (
    <dialog
      ref={dialogRef}
      className="modal"
      aria-labelledby={`${fieldId}-title`}
      onClose={onClose}
      onCancel={onClose}
    >
      <form
        noValidate
        onSubmit={(event) => void onSubmit(event)}
        className={`modal-box flex w-[calc(var(--dialog-viewport-width,100dvw)-2rem)] max-w-2xl max-h-[calc(var(--dialog-viewport-height,100dvh)-2rem)] flex-col gap-3 overflow-hidden border border-base-300 bg-base-100 p-0 ${draftAccentClass(draft.dirty)}`}
      >
        <header className="flex items-center justify-between gap-2 px-4 pt-4 sm:px-6 sm:pt-6">
          <h3 id={`${fieldId}-title`} className="font-display text-xl">
            Add item
          </h3>
          <button
            type="button"
            className="btn btn-ghost btn-sm btn-square min-h-11 min-w-11"
            aria-label="Close add item"
            onClick={onClose}
          >
            <AppIcon name="close" size={18} />
          </button>
        </header>
        <div className="min-h-0 flex-1 space-y-3 overflow-y-auto px-4 sm:px-6">
          {resolverOpen && pickedLibraryItem && (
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
          {pricing && !resolverOpen && (
            <button type="button" className="btn btn-sm" onClick={() => setResolverOpen(true)}>
              Change pricing choices
            </button>
          )}
          <div className="flex min-w-0 flex-col gap-1 text-sm">
            <label htmlFor={`${fieldId}-name`} className="label-eyebrow">
              Item name
            </label>
            <LibraryAutocomplete<LibraryItemOut>
              aria-label="Item name"
              value={name}
              onChange={(next) => {
                if (pickedLibraryItem && next !== pickedLibraryItem.name) {
                  setValues({ name: next, pickedLibraryItem: null, pricing: null });
                  setResolverOpen(false);
                } else edit('name', next);
                if (errors.name) setErrors(({ name: _cleared, ...rest }) => rest);
              }}
              onPick={onPick}
              fetchOptions={fetchOptions}
              sourceSelection={{ allSources, onChange: setAllSources }}
              getOptionKey={(option) => option.id}
              renderOption={(option) => (
                <div className="flex items-baseline justify-between gap-2">
                  <span className="font-medium">{option.name}</span>
                  <span className="text-xs text-base-content/60">
                    {option.category} ·{' '}
                    {pricingDisplayValue(option.calculation, 'weightLbs', option.weightLbs) ??
                      'Calculated'}{' '}
                    lb ·{' '}
                    {pricingDisplayValue(option.calculation, 'cost', option.cost) ??
                      'Calculated cost'}
                  </span>
                </div>
              )}
              placeholder="Type to search the library"
              inputProps={{
                id: `${fieldId}-name`,
                'aria-invalid': Boolean(errors.name),
                'aria-describedby': describedBy('name'),
              }}
            />
            {fieldError('name')}
          </div>
          <div className="grid grid-cols-1 gap-3 min-[400px]:grid-cols-3">
            {(
              [
                ['qty', 'Quantity', 'numeric', qty],
                ['weight', 'Unit weight (lb)', 'decimal', weight],
                ['cost', 'Unit cost ($)', 'decimal', cost],
              ] as const
            ).map(([key, label, inputMode, value]) => (
              <div key={key} className="flex min-w-0 flex-col gap-1 text-sm">
                <label htmlFor={`${fieldId}-${key}`} className="label-eyebrow">
                  {label}
                </label>
                <input
                  id={`${fieldId}-${key}`}
                  value={value}
                  inputMode={inputMode}
                  aria-invalid={Boolean(errors[key])}
                  aria-describedby={describedBy(key)}
                  onChange={(event) => edit(key, event.target.value)}
                  className="num input input-sm input-bordered w-full min-w-0 text-right"
                />
                {fieldError(key)}
              </div>
            ))}
          </div>
          <div className="flex min-w-0 flex-col gap-1 text-sm">
            <label htmlFor={`${fieldId}-notes`} className="label-eyebrow">
              Notes
            </label>
            <textarea
              id={`${fieldId}-notes`}
              rows={3}
              value={notes}
              aria-invalid={Boolean(errors.notes)}
              aria-describedby={describedBy('notes')}
              onChange={(event) => edit('notes', event.target.value)}
              className="textarea textarea-sm textarea-bordered w-full min-w-0"
            />
            {fieldError('notes')}
          </div>
          {submitError && (
            <p role="alert" className="text-sm text-error">
              Couldn't add the item — {submitError}
            </p>
          )}
        </div>
        <footer className="modal-action mt-0 flex-wrap items-center border-t border-base-300/60 px-4 py-3 sm:px-6">
          <DraftStatus draft={draft} className="mr-auto" />
          {draft.dirty && (
            <button
              type="button"
              className="btn btn-sm btn-ghost"
              onClick={creation.requestDiscard}
            >
              Discard draft
            </button>
          )}
          <button type="button" className="btn btn-sm btn-ghost" onClick={onClose}>
            Close
          </button>
          <button
            type="submit"
            disabled={submitting || !creation.ready}
            className="btn btn-sm btn-primary"
          >
            Add
          </button>
        </footer>
      </form>
    </dialog>
  );
}
