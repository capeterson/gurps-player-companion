import { type FormEvent, useId, useMemo, useRef, useState } from 'react';
import {
  canSplitStack,
  inventorySubtree,
  sharedGearFromInventory,
} from '../../../shared/domain/sharedGear.ts';
import type { InventoryItemOut } from '../../../shared/schemas/inventory.ts';
import { type LoadoutEntry, loadoutEntry } from '../../../shared/schemas/loadout.ts';
import { AppIcon } from '../../components/ui/AppIcon.tsx';
import { useDialogState } from '../../hooks/useDialogState.ts';
import { useToasts } from '../../lib/toast.tsx';
import { enqueueGiveToGroupGear } from '../../sync/groupGear.ts';

/**
 * Inventory's Move to → Group gear… for one selected item. The dialog is the
 * confirmation: it names everything that moves and what the move changes.
 */
export function GiveToGroupGearDialog({
  campaignId,
  characterId,
  characterName,
  items,
  itemId,
  loadouts,
  onClose: notifyClosed,
}: {
  campaignId: string;
  characterId: string;
  characterName: string;
  items: readonly InventoryItemOut[];
  itemId: string;
  loadouts: readonly { name: string; itemIds: readonly LoadoutEntry[] }[];
  /** `given`: the item (or part of its stack) left the inventory. */
  onClose: (given: boolean) => void;
}) {
  const dialogRef = useDialogState(true);
  function onClose(given: boolean) {
    dialogRef.current?.close();
    notifyClosed(given);
  }
  const id = useId();
  const toasts = useToasts();
  const quantityRef = useRef<HTMLInputElement>(null);
  const [quantityText, setQuantityText] = useState('1');
  const [quantityError, setQuantityError] = useState<string | null>(null);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  // Keep the confirmation stable even if a cursor pull adds another item
  // to the container while it is open. Enqueue compares this snapshot.
  const [subtree] = useState(() => inventorySubtree(items, itemId));
  const root = subtree[0];
  const contents = subtree.slice(1);
  const depths = useMemo(() => {
    const depth = new Map<string, number>();
    for (const item of subtree)
      depth.set(item.id, item.parentId ? (depth.get(item.parentId) ?? -1) + 1 : 0);
    return depth;
  }, [subtree]);
  const splittable =
    root !== undefined &&
    canSplitStack({
      quantity: root.quantity,
      powerstoneData: root.powerstoneData,
      hasContents: contents.length > 0,
    });
  const quantity = Number(quantityText.trim());
  const quantityValid =
    /^\d+$/.test(quantityText.trim()) && quantity >= 1 && quantity <= (root?.quantity ?? 0);
  const whole = !splittable || (quantityValid && quantity === root?.quantity);
  // Problems the local inventory already shows, e.g. a zero quantity.
  const blocked = useMemo(() => {
    try {
      sharedGearFromInventory(subtree, itemId);
      return null;
    } catch (error) {
      return error instanceof Error ? error.message : 'This item cannot be given.';
    }
  }, [subtree, itemId]);
  const equipped = whole ? subtree.filter((item) => item.equipped) : [];
  const movedIds = new Set(subtree.map((item) => item.id));
  const affectedLoadouts = whole
    ? loadouts.filter((loadout) =>
        loadout.itemIds.some((entry) => movedIds.has(loadoutEntry(entry).itemId)),
      )
    : [];

  async function onSubmit(event: FormEvent) {
    event.preventDefault();
    if (submitting || blocked || !root) return;
    if (splittable && !quantityValid) {
      setQuantityError(`Enter a whole number from 1 to ${root.quantity}.`);
      quantityRef.current?.focus();
      return;
    }
    setSubmitError(null);
    setSubmitting(true);
    try {
      const result = await enqueueGiveToGroupGear({
        campaignId,
        characterId,
        inventoryItemId: root.id,
        quantity: splittable ? quantity : root.quantity,
        reviewed: subtree,
      });
      toasts.push(`Gave ${result.label} to group gear.`, { kind: 'success' });
      onClose(true);
    } catch (error) {
      // SharedGearTransferError explains what the inventory no longer allows.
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
            Give to group gear
          </h3>
          <button
            type="button"
            className="btn btn-ghost btn-sm btn-square min-h-11 min-w-11"
            aria-label="Close give to group gear"
            disabled={submitting}
            onClick={() => onClose(false)}
          >
            <AppIcon name="close" size={18} />
          </button>
        </header>
        <div className="min-h-0 flex-1 space-y-4 overflow-y-auto px-4 py-3 text-sm sm:px-6">
          {root ? (
            <>
              <p>
                <span className="font-semibold">{root.name}</span>
                {!splittable && root.quantity !== 1 && (
                  <span className="num text-base-content/70"> ×{root.quantity}</span>
                )}
                <span className="text-base-content/70"> from {characterName}</span>
              </p>
              {splittable && (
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
                        setQuantityError(null);
                      }}
                    />
                    <span id={`${id}-quantity-of`} className="num text-base-content/70">
                      of {root.quantity}
                    </span>
                    <button
                      type="button"
                      className="btn btn-ghost btn-sm"
                      onClick={() => {
                        setQuantityText(String(root.quantity));
                        setQuantityError(null);
                      }}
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
              {contents.length > 0 && (
                <div>
                  <h4 className="label-eyebrow">Contents</h4>
                  <ul className="mt-1 space-y-0.5" aria-label={`Contents of ${root.name}`}>
                    {contents.map((item) => (
                      <li
                        key={item.id}
                        className="flex justify-between gap-3"
                        style={{
                          paddingLeft: `${Math.min((depths.get(item.id) ?? 1) - 1, 4) * 1.25}rem`,
                        }}
                      >
                        <span className="min-w-0">{item.name}</span>
                        <span className="num shrink-0 text-base-content/70">×{item.quantity}</span>
                      </li>
                    ))}
                  </ul>
                </div>
              )}
              <ul className="list-disc space-y-1 pl-5 text-base-content/80">
                {equipped.length > 0 && (
                  <li>Unequips {equipped.map((item) => item.name).join(', ')}.</li>
                )}
                {affectedLoadouts.length > 0 && (
                  <li>
                    {affectedLoadouts.length === 1 ? 'Loadout' : 'Loadouts'}{' '}
                    {affectedLoadouts.map((loadout) => loadout.name).join(', ')} will show missing
                    {contents.length > 0 ? ' items' : ' gear'}.
                  </li>
                )}
                <li>Campaign members can see group gear, including its notes.</li>
              </ul>
            </>
          ) : null}
          {(blocked ?? submitError) && (
            <p role="alert" className="text-sm text-error">
              {blocked ?? submitError}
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
            disabled={submitting || blocked !== null || !root}
          >
            Give
          </button>
        </footer>
      </form>
    </dialog>
  );
}
