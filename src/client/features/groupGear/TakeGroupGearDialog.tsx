import { type FormEvent, useId, useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { computeEncumbrance, computeWeights } from '../../../shared/domain/encumbrance.ts';
import {
  type SharedGearTakeLocation,
  sharedGearTotals,
} from '../../../shared/domain/sharedGear.ts';
import { formatEquipmentNumber } from '../../../shared/format/number.ts';
import type { SharedGearOut } from '../../../shared/schemas/sharedGear.ts';
import { AppIcon } from '../../components/ui/AppIcon.tsx';
import type { RejectionRecord } from '../../db/dexie.ts';
import { useDialogState } from '../../hooks/useDialogState.ts';
import { useToasts } from '../../lib/toast.tsx';
import { enqueueTakeFromGroupGear } from '../../sync/groupGear.ts';
import { sheetAnchorHash } from '../characters/sheetAnchors.ts';
import { useCharacterDetail } from '../characters/useCharacterDetail.ts';
import { groupGearSplittable } from './groupGearTree.ts';
import type { TakeCharacter } from './useTakeCharacters.ts';

/** Prefer the originating sheet, else the sole eligible character; otherwise ask. */
export function initialTakeCharacter(
  characters: readonly TakeCharacter[],
  preferredId: string | null,
): string {
  if (preferredId && characters.some((character) => character.id === preferredId))
    return preferredId;
  return characters.length === 1 ? (characters[0]?.id ?? '') : '';
}

/** A take adds an unequipped root. Only its contents can change the gross load. */
function EncumbranceAfter({
  characterId,
  entry,
  quantity,
}: {
  characterId: string;
  entry: SharedGearOut;
  quantity: number;
}) {
  const character = useCharacterDetail(characterId);
  const noMana = character?.manaLevel === 'none';
  const addedLbs = useMemo(() => {
    const { contents } = entry.details;
    if (!contents.length) return quantity * entry.weightLbs;
    // Content keys are nonempty; the empty key safely identifies the root.
    return computeWeights([
      {
        id: '',
        parentId: null,
        worn: true,
        weightLbs: entry.weightLbs,
        quantity,
        isContainer: entry.details.isContainer,
        hideawayCapacityLbs: noMana ? 0 : entry.details.hideawayCapacityLbs,
        weightReductionPercent: entry.details.weightReductionPercent,
      },
      ...contents.map((item) => ({
        id: item.key,
        parentId: item.parentKey ?? '',
        worn: false,
        weightLbs: item.weightLbs,
        quantity: item.quantity,
        isContainer: item.isContainer,
        hideawayCapacityLbs: noMana ? 0 : item.hideawayCapacityLbs,
        weightReductionPercent: item.weightReductionPercent,
      })),
    ]).playerWeightLbs;
  }, [entry, quantity, noMana]);
  if (!character || character.libraryEffectsKnown === false) return null;
  const { playerWeightLbs, basicLift } = character.encumbrance;
  const after = computeEncumbrance(playerWeightLbs + addedLbs, basicLift);
  return (
    <p>
      Encumbrance afterwards: <span className="font-semibold">{after.label}</span>
    </p>
  );
}

export function TakeGroupGearDialog({
  campaignId,
  entry,
  current,
  review,
  characters,
  preferredCharacterId,
  onClose: notifyClosed,
}: {
  campaignId: string;
  entry: SharedGearOut;
  current: SharedGearOut | undefined;
  review: RejectionRecord['takeReview'];
  characters: readonly TakeCharacter[];
  preferredCharacterId: string | null;
  /** `emptied`: the whole entry left the pool, so its row disappears. */
  onClose: (emptied: boolean) => void;
}) {
  const dialogRef = useDialogState(true);
  function onClose(emptied: boolean) {
    // Release the modal's inert background before the panel restores focus.
    dialogRef.current?.close();
    notifyClosed(emptied);
  }
  const id = useId();
  const toasts = useToasts();
  const navigate = useNavigate();
  const [characterId, setCharacterId] = useState(
    () => review?.characterId ?? initialTakeCharacter(characters, preferredCharacterId),
  );
  const splittable = groupGearSplittable(entry);
  const [quantityText, setQuantityText] = useState(() =>
    String(review?.quantity ?? (splittable ? 1 : entry.quantity)),
  );
  const [location, setLocation] = useState<SharedGearTakeLocation>(review?.location ?? 'carried');
  const [submitted, setSubmitted] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const characterRef = useRef<HTMLSelectElement>(null);
  const quantityRef = useRef<HTMLInputElement>(null);
  const character = characters.find((candidate) => candidate.id === characterId);
  const characterError =
    !character && (submitted || characterId !== '')
      ? characters.length === 0
        ? 'You need a character you can edit in this campaign to take gear.'
        : 'Choose a character.'
      : null;
  const available = current?.quantity ?? 0;
  // A temporarily larger stack can expose the input on an initially single item.
  // Keep it reachable if stock drops back while the player is editing.
  const showQuantity =
    splittable ||
    Boolean(review) ||
    available !== entry.quantity ||
    quantityText !== String(available);
  const quantity = Number(quantityText.trim());
  const badQuantity = !current
    ? 'This item is no longer in group gear.'
    : !/^\d+$/.test(quantityText.trim()) || quantity < 1 || quantity > available
      ? available === 1
        ? 'Only 1 is available. Enter 1 to take it.'
        : `Enter a whole number from 1 to ${available}.`
      : quantity !== available && !groupGearSplittable(current)
        ? `${entry.name} can only be taken whole.`
        : null;
  const quantityError = submitted || review || available !== entry.quantity ? badQuantity : null;
  const contained = entry.details.contents.length;
  const weightLbs = useMemo(() => {
    if (badQuantity) return null;
    if (!contained) return quantity * entry.weightLbs;
    return sharedGearTotals(quantity === entry.quantity ? entry : { ...entry, quantity }).weightLbs;
  }, [entry, quantity, contained, badQuantity]);

  async function onSubmit(event: FormEvent) {
    event.preventDefault();
    if (submitting) return;
    setSubmitted(true);
    setSubmitError(null);
    if (!character) {
      characterRef.current?.focus();
      return;
    }
    if (badQuantity) {
      quantityRef.current?.focus();
      return;
    }
    setSubmitting(true);
    try {
      const result = await enqueueTakeFromGroupGear({
        campaignId,
        entryId: entry.id,
        characterId,
        reviewed: entry,
        quantity,
        location,
      });
      const newItemId = result.inventoryItemIds[0];
      toasts.push(`Took ${result.label} for ${character.name}.`, {
        kind: 'success',
        ...(newItemId
          ? {
              action: {
                label: 'View item',
                onClick: () =>
                  navigate(`/characters/${characterId}${sheetAnchorHash('inventory', newItemId)}`),
              },
            }
          : {}),
      });
      onClose(quantity === available);
    } catch (error) {
      // SharedGearTransferError names the stale quantity or the whole-only rule.
      setSubmitError(error instanceof Error ? error.message : 'Please try again.');
      setSubmitting(false);
    }
  }

  return (
    <dialog
      ref={dialogRef}
      className="modal"
      aria-labelledby={`${id}-title`}
      onCancel={(event) => {
        event.preventDefault();
        if (!submitting) onClose(false);
      }}
    >
      <form
        noValidate
        onSubmit={(event) => void onSubmit(event)}
        className="modal-box flex w-[calc(var(--dialog-viewport-width,100dvw)-2rem)] max-w-lg max-h-[calc(var(--dialog-viewport-height,100dvh)-2rem)] flex-col overflow-hidden border border-base-300 bg-base-100 p-0 [overflow-wrap:anywhere]"
      >
        <header className="flex items-start justify-between gap-2 px-4 pt-4 sm:px-6 sm:pt-5">
          <h3 id={`${id}-title`} className="font-display text-xl">
            Take from group gear
          </h3>
          <button
            type="button"
            className="btn btn-ghost btn-sm btn-square min-h-11 min-w-11"
            aria-label="Close take from group gear"
            disabled={submitting}
            onClick={() => onClose(false)}
          >
            <AppIcon name="close" size={18} />
          </button>
        </header>
        <div className="min-h-0 flex-1 space-y-4 overflow-y-auto px-4 py-3 text-sm sm:px-6">
          <p>
            <span className="font-semibold">{entry.name}</span>
            {contained > 0 && (
              <span className="text-base-content/70">
                {' '}
                and {contained} contained {contained === 1 ? 'item' : 'items'}
              </span>
            )}
            {!showQuantity && entry.quantity > 1 && (
              <span className="num text-base-content/70"> ×{entry.quantity}</span>
            )}
          </p>
          <div className="flex flex-col gap-1">
            <label htmlFor={`${id}-character`} className="label-eyebrow">
              Character
            </label>
            <select
              ref={characterRef}
              id={`${id}-character`}
              className="select select-sm select-bordered w-full min-w-0"
              value={character?.id ?? ''}
              aria-invalid={Boolean(characterError)}
              aria-describedby={characterError ? `${id}-character-error` : undefined}
              onChange={(event) => {
                setCharacterId(event.target.value);
                setSubmitError(null);
              }}
            >
              {!character && (
                <option value="" disabled>
                  Choose a character
                </option>
              )}
              {characters.map((character) => (
                <option key={character.id} value={character.id}>
                  {character.label}
                </option>
              ))}
            </select>
            {characterError && (
              <span id={`${id}-character-error`} className="text-xs text-error">
                {characterError}
              </span>
            )}
          </div>
          {showQuantity && (
            <div className="flex flex-col gap-1">
              <label htmlFor={`${id}-quantity`} className="label-eyebrow">
                Quantity
              </label>
              <div className="flex flex-wrap items-center gap-2">
                <input
                  ref={quantityRef}
                  id={`${id}-quantity`}
                  inputMode="numeric"
                  className="num input input-sm input-bordered w-24 text-right"
                  value={quantityText}
                  aria-invalid={Boolean(quantityError)}
                  aria-describedby={`${id}-quantity-of${quantityError ? ` ${id}-quantity-error` : ''}`}
                  onChange={(event) => {
                    setQuantityText(event.target.value);
                    setSubmitError(null);
                  }}
                />
                <span id={`${id}-quantity-of`} className="num text-base-content/70">
                  of {available}
                </span>
                <button
                  type="button"
                  className="btn btn-ghost btn-sm"
                  onClick={() => {
                    setQuantityText(String(available));
                    setSubmitError(null);
                  }}
                  disabled={!current}
                >
                  All
                </button>
              </div>
              {quantityError && (
                <span id={`${id}-quantity-error`} className="text-xs text-error">
                  {quantityError}
                </span>
              )}
            </div>
          )}
          <fieldset className="flex flex-col gap-1">
            <legend className="label-eyebrow mb-1">Location</legend>
            <div className="flex flex-wrap gap-x-4 gap-y-1">
              {(
                [
                  ['carried', 'On the player'],
                  ['stashed', 'Stashed'],
                ] as const
              ).map(([value, label]) => (
                <label
                  key={value}
                  className="flex min-h-9 items-center gap-2 pointer-coarse:min-h-11"
                >
                  <input
                    type="radio"
                    className="radio radio-sm"
                    name={`${id}-location`}
                    value={value}
                    checked={location === value}
                    onChange={() => setLocation(value)}
                  />
                  {label}
                </label>
              ))}
            </div>
          </fieldset>
          <div className="space-y-1 text-base-content/80">
            {weightLbs !== null && (
              <p>
                Weight:{' '}
                <span className="num font-semibold">{formatEquipmentNumber(weightLbs)} lb</span>
              </p>
            )}
            {location === 'carried' && character && weightLbs !== null && (
              <EncumbranceAfter
                key={character.id}
                characterId={character.id}
                entry={entry}
                quantity={quantity}
              />
            )}
          </div>
          {submitError && (
            <p role="alert" className="text-sm text-error">
              {submitError}
            </p>
          )}
        </div>
        <footer className="modal-action mt-0 flex-wrap border-t border-base-300/60 px-4 py-3 sm:px-6">
          <button
            type="button"
            className="btn btn-sm btn-ghost"
            disabled={submitting}
            onClick={() => onClose(false)}
          >
            Cancel
          </button>
          <button
            type="submit"
            className="btn btn-sm btn-primary"
            disabled={submitting || !current || characters.length === 0}
          >
            Take
          </button>
        </footer>
      </form>
    </dialog>
  );
}
