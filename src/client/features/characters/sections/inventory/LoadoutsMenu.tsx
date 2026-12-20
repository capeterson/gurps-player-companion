import {
  type DragEvent,
  type KeyboardEvent,
  type ReactNode,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
} from 'react';
import {
  type PlannedSwitch,
  type ResolvedLoadout,
  isRedundantSwitch,
  loadoutDelta,
  planLoadoutSwitch,
  resolveLoadout,
} from '../../../../../shared/domain/loadouts.ts';
import type { InventoryItemOut } from '../../../../../shared/schemas/inventory.ts';
import type { EquipmentSwitch, LoadoutMode } from '../../../../../shared/schemas/loadout.ts';
import { AppIcon } from '../../../../components/ui/AppIcon.tsx';
import { ConfirmDialog } from '../../../../components/ui/ConfirmDialog.tsx';
import { InfoTooltip } from '../../../../components/ui/InfoTooltip.tsx';
import { useAppHeaderBottom } from '../../../../hooks/useAppHeaderBottom.ts';
import { useFlashState } from '../../../../hooks/useFlashState.ts';
import { useViewportBoundedOverlay } from '../../../../hooks/useViewportBoundedOverlay.ts';
import { useToasts } from '../../../../lib/toast.tsx';
import { makeFlashKey } from '../../../../sync/flashBus.ts';
import { InventoryAnchorLink } from '../../InventoryAnchorLink.tsx';
import type { EffectAwareCharacterDetail } from '../../useCharacterDetail.ts';
import { LoadoutPreview } from './LoadoutPreview.tsx';
import { LoadoutWarnings } from './LoadoutWarnings.tsx';
import { stackTree } from './loadoutEditorRows.ts';
import {
  SwitchReview,
  createLoadout,
  equipLoadout,
  moveLoadout,
  restoreLastEquipped,
} from './loadoutMutations.ts';
import { describeSwitch, withStackKeys } from './loadoutPresentation.ts';
import type { CharacterLoadouts } from './useCharacterLoadouts.ts';

type ActiveState = 'exact' | 'changed';

const ACTIVE_CLASS: Record<ActiveState, string> = {
  exact: 'font-semibold text-primary',
  changed: 'italic text-base-content/60',
};

type Request = { equip: ResolvedLoadout } | { restore: EquipmentSwitch };

/** Inventory manages presets. Combat uses the same switcher without management. */
export function LoadoutsMenu({
  character,
  canWrite,
  data,
  onEdit,
}: {
  character: EffectAwareCharacterDetail;
  canWrite: boolean;
  data: CharacterLoadouts;
  /** `created` opens the editor with the default name selected. */
  onEdit?: (loadoutId: string, created?: boolean) => void;
}) {
  const { id: characterId, inventory } = character;
  const toastId = `equipment-switch:${characterId}`;
  const [review, setReview] = useState<{
    request: Request;
    plan: PlannedSwitch;
    preserved?: PlannedSwitch | undefined;
  } | null>(null);
  const [preserve, setPreserve] = useState(true);
  const [pending, setPending] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const toasts = useToasts();
  const headerBottom = useAppHeaderBottom();
  const [open, setOpen] = useState(false);
  const [dragFrom, setDragFrom] = useState<number | null>(null);
  const [movedHandle, setMovedHandle] = useState<{ id: string; index: number } | null>(null);
  const rootRef = useRef<HTMLDivElement>(null);
  const menuRef = useViewportBoundedOverlay<HTMLDivElement>(open, undefined, {
    shiftVertically: true,
    minimumTop: headerBottom,
  });
  const buttonFlash = useFlashState(makeFlashKey('character', characterId, 'lastEquipmentSwitch'));
  const { loadouts, lastSwitch } = data;
  const active = loadouts.find((loadout) => loadout.id === lastSwitch?.activeLoadoutId);
  const showPlans = canWrite && (open || !!review);
  const needsItems = showPlans || !!active;
  const items = useMemo(
    () => (needsItems ? withStackKeys(inventory) : []),
    [inventory, needsItems],
  );
  const stacks = useMemo(() => (showPlans ? stackTree(items) : undefined), [items, showPlans]);
  const resolutions = useMemo(() => {
    const entries = showPlans ? loadouts : active ? [active] : [];
    return new Map(entries.map((loadout) => [loadout.id, resolveLoadout(loadout, loadouts)]));
  }, [loadouts, active, showPlans]);
  const loadoutNames = useMemo(
    () => new Map(loadouts.map((loadout) => [loadout.id, loadout.name])),
    [loadouts],
  );
  const plans = useMemo(() => {
    const result = new Map<string, PlannedSwitch>();
    if (!open || !canWrite) return result;
    for (const [id, resolution] of resolutions) {
      let nextId = 0;
      result.set(
        id,
        planLoadoutSwitch(
          items,
          resolution.loadout,
          lastSwitch,
          character.updatedAt,
          () => `preview-${++nextId}`,
        ),
      );
    }
    return result;
  }, [open, canWrite, resolutions, items, lastSwitch, character.updatedAt]);
  const activeResolved = active ? resolutions.get(active.id)?.loadout : undefined;
  const delta = useMemo(
    () => (activeResolved ? loadoutDelta(items, activeResolved) : null),
    [items, activeResolved],
  );
  const reviewResolution = review && 'equip' in review.request ? review.request.equip : undefined;
  const restoreName = lastSwitch?.previousActiveLoadoutName ?? 'Last Equipped';
  const canPreserve =
    !!review?.preserved && (review.plan.conflicts.length > 0 || review.plan.missingIds.length > 0);
  const reviewPlan = review
    ? preserve && canPreserve
      ? review.preserved
      : review.plan
    : undefined;
  // A deleted included loadout means the active loadout no longer matches its plan.
  const missingIncludes = active ? (resolutions.get(active.id)?.missingIncludeIds.length ?? 0) : 0;
  const exact = !!delta?.exact && missingIncludes === 0;
  const activeState: ActiveState | null = delta ? (exact ? 'exact' : 'changed') : null;

  useEffect(() => {
    if (!open) return;
    const close = (event: PointerEvent) => {
      if (!rootRef.current?.contains(event.target as Node)) setOpen(false);
    };
    const dismiss = (event: globalThis.KeyboardEvent) => {
      if (event.key === 'Escape') {
        setOpen(false);
        trigger.current?.focus();
      }
    };
    document.addEventListener('pointerdown', close);
    document.addEventListener('keydown', dismiss);
    return () => {
      document.removeEventListener('pointerdown', close);
      document.removeEventListener('keydown', dismiss);
    };
  }, [open]);

  // Keyboard reordering keeps focus on the moved handle once the new order renders.
  useEffect(() => {
    if (!movedHandle || loadouts[movedHandle.index]?.id !== movedHandle.id) return;
    rootRef.current
      ?.querySelector<HTMLElement>(`[data-loadout-handle="${movedHandle.id}"]`)
      ?.focus();
    setMovedHandle(null);
  }, [movedHandle, loadouts]);

  async function run(action: () => Promise<unknown>, failure: string) {
    try {
      await action();
    } catch (err) {
      toasts.push(`${failure} — ${(err as Error).message}`, { kind: 'error' });
    }
  }

  async function apply(request: Request, reviewed?: PlannedSwitch, keep = false) {
    setOpen(false);
    setPending(true);
    trigger.current?.focus();
    const equipping = 'equip' in request;
    try {
      const plan = equipping
        ? await equipLoadout(characterId, request.equip, reviewed)
        : await restoreLastEquipped(characterId, request.restore, reviewed, keep);
      setReview(null);
      if (isRedundantSwitch(plan, lastSwitch)) {
        toasts.push('Equipment already matches.', { kind: 'info' });
        return;
      }
      const title = equipping
        ? `Equipped ${request.equip.loadout.name}`
        : `Restored ${request.restore.previousActiveLoadoutName ?? 'Last Equipped'}`;
      toasts.push(describeSwitch(title, plan, character), {
        id: toastId,
        kind: 'success',
        action: equipping
          ? { label: 'Restore', onClick: () => void latestApply.current({ restore: plan.record }) }
          : undefined,
      });
    } catch (error) {
      if (error instanceof SwitchReview) {
        setReview({ request, plan: error.plan, preserved: error.preserved });
        setPreserve(true);
      } else {
        setReview(null);
        toasts.push(
          `Couldn't ${equipping ? `equip ${request.equip.loadout.name}` : 'restore equipment'} — ${(error as Error).message}`,
          { kind: 'error' },
        );
      }
    } finally {
      setPending(false);
    }
  }

  // The toast can outlive a render (including a subsequent manual move).
  // Keep the journal identity from the click, but use current inventory for feedback.
  const latestApply = useRef(apply);
  useEffect(() => {
    latestApply.current = apply;
  });

  function create(mode: LoadoutMode) {
    setOpen(false);
    void run(async () => {
      const id = await createLoadout(characterId, mode);
      onEdit?.(id, true);
    }, "Couldn't create a loadout");
  }

  function move(from: number, to: number) {
    const moved = loadouts[from];
    if (!moved || to < 0 || to >= loadouts.length) return;
    setMovedHandle({ id: moved.id, index: to });
    void run(() => moveLoadout(characterId, loadouts, from, to), `Couldn't reorder ${moved.name}`);
  }

  function handleKey(event: KeyboardEvent, index: number) {
    if (event.key !== 'ArrowUp' && event.key !== 'ArrowDown') return;
    event.preventDefault();
    move(index, index + (event.key === 'ArrowUp' ? -1 : 1));
  }

  function drop(event: DragEvent, index: number) {
    event.preventDefault();
    if (dragFrom !== null) move(dragFrom, index);
    setDragFrom(null);
  }

  const label = active ? (
    <>
      <span className="sr-only">Loadouts: </span>
      <span className={`min-w-0 truncate ${activeState ? ACTIVE_CLASS[activeState] : ''}`}>
        {active.name}
      </span>
    </>
  ) : (
    'Loadouts'
  );
  const toggle = (describedBy?: string) => (
    <button
      type="button"
      ref={trigger}
      className="btn btn-sm max-w-full field-rollback-flash"
      aria-expanded={open}
      aria-haspopup="menu"
      aria-describedby={describedBy}
      onClick={() => setOpen((value) => !value)}
      {...buttonFlash.flashProps}
    >
      {label} ▾
    </button>
  );
  const tooltip = delta && !exact && (
    <div className="space-y-1">
      {delta.extraEquipped.length > 0 && (
        <p>
          Also equipped: <ItemLinks items={delta.extraEquipped} />
        </p>
      )}
      {delta.missing.length > 0 && (
        <p>
          Not equipped: <ItemLinks items={delta.missing} />
        </p>
      )}
      {delta.different.length > 0 && (
        <p>
          Different from plan: <ItemLinks items={delta.different} />
        </p>
      )}
      {delta.missingIds.length > 0 && <p>Missing items: {delta.missingIds.length}</p>}
      {missingIncludes > 0 && (
        <p>
          {missingIncludes === 1
            ? 'An included loadout was deleted'
            : `${missingIncludes} included loadouts were deleted`}
        </p>
      )}
    </div>
  );

  return (
    <div
      ref={rootRef}
      className={`dropdown dropdown-end min-w-0 max-w-full ${open ? 'dropdown-open' : ''}`}
    >
      {tooltip ? (
        <InfoTooltip content={tooltip} side="top" scrollable renderTrigger={toggle} />
      ) : (
        toggle()
      )}
      {open && (
        <div
          ref={menuRef}
          role="menu"
          aria-label="Loadouts"
          style={{
            marginRight: 'calc(0px - var(--viewport-overlay-shift-x, 0px))',
            marginTop: 'var(--viewport-overlay-shift-y, 0px)',
            maxHeight:
              'min(24rem, calc(100dvh - 1rem), var(--viewport-overlay-available-height, 100dvh))',
          }}
          className="dropdown-content z-30 mt-1 w-96 max-w-[min(calc(100dvw-1rem),var(--viewport-overlay-available-width,calc(100dvw-1rem)))] overflow-y-auto [overflow-wrap:anywhere] rounded-box border border-base-300/60 bg-base-100 p-1 text-sm shadow-lg"
        >
          {loadouts.length === 0 && <p className="px-3 py-2 text-base-content/60">No loadouts</p>}
          <ul className="flex min-w-0 flex-col divide-y divide-base-200">
            {loadouts.map((loadout, index) => {
              const resolution = resolutions.get(loadout.id);
              const plan = plans.get(loadout.id);
              return (
                <LoadoutRow
                  key={loadout.id}
                  id={loadout.id}
                  name={loadout.name}
                  nameClass={
                    loadout.id === active?.id && activeState ? ACTIVE_CLASS[activeState] : ''
                  }
                  canWrite={canWrite}
                  dragging={dragFrom === index}
                  preview={
                    plan && (
                      <>
                        <LoadoutPreview character={character} plan={plan} compact />
                        <LoadoutWarnings
                          character={character}
                          loadout={resolution?.loadout}
                          plan={plan}
                          includes={resolution && { ...resolution, loadoutNames }}
                          stacks={stacks}
                          compact
                        />
                      </>
                    )
                  }
                  active={loadout.id === active?.id ? (exact ? 'Active' : 'Changed') : null}
                  onEquip={() => {
                    if (resolution) void apply({ equip: resolution });
                  }}
                  onEdit={
                    onEdit &&
                    (() => {
                      setOpen(false);
                      onEdit(loadout.id);
                    })
                  }
                  onHandleKey={(event) => handleKey(event, index)}
                  onDragStart={(event) => {
                    event.dataTransfer.effectAllowed = 'move';
                    event.dataTransfer.setData('text/plain', loadout.id);
                    setDragFrom(index);
                  }}
                  onDragEnd={() => setDragFrom(null)}
                  onDrop={(event) => drop(event, index)}
                />
              );
            })}
          </ul>
          {canWrite && (
            <ul className="menu menu-sm mt-1 w-full border-t border-base-300/60 p-0 pt-1">
              {lastSwitch && (
                <li>
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => void apply({ restore: lastSwitch })}
                  >
                    Restore {restoreName}
                  </button>
                </li>
              )}
              {onEdit && (
                <>
                  <li>
                    <button type="button" role="menuitem" onClick={() => create('complete')}>
                      New loadout
                    </button>
                  </li>
                  <li>
                    <button type="button" role="menuitem" onClick={() => create('partial')}>
                      New partial loadout
                    </button>
                  </li>
                </>
              )}
            </ul>
          )}
        </div>
      )}
      {canWrite && review && reviewPlan && (
        <ConfirmDialog
          open
          compact
          pending={pending}
          title={
            'equip' in review.request
              ? `Equip ${review.request.equip.loadout.name}?`
              : `Restore ${review.request.restore.previousActiveLoadoutName ?? 'Last Equipped'}?`
          }
          confirmLabel={'equip' in review.request ? 'Equip' : 'Restore'}
          onCancel={() => setReview(null)}
          onConfirm={() => void apply(review.request, reviewPlan, preserve && canPreserve)}
        >
          <div className="space-y-3">
            {canPreserve && (
              <>
                {review.plan.conflicts.length > 0 && (
                  <p>
                    Changed since the switch:{' '}
                    {review.plan.conflicts
                      .map((id) => items.find((item) => item.id === id)?.name ?? 'Deleted item')
                      .join(', ')}
                  </p>
                )}
                <label className="flex items-center gap-2 pointer-coarse:min-h-11">
                  <input
                    className="checkbox checkbox-sm"
                    type="checkbox"
                    checked={preserve}
                    onChange={(event) => setPreserve(event.target.checked)}
                  />
                  Keep my later changes
                </label>
              </>
            )}
            <LoadoutWarnings
              character={character}
              loadout={reviewResolution?.loadout}
              includes={reviewResolution && { ...reviewResolution, loadoutNames }}
              plan={reviewPlan}
              stacks={stacks}
            />
            <LoadoutPreview character={character} plan={reviewPlan} />
          </div>
        </ConfirmDialog>
      )}
    </div>
  );
}

function ItemLinks({ items }: { items: readonly InventoryItemOut[] }) {
  return items.map((item, index) => (
    <span key={item.id}>
      {index > 0 && ', '}
      <InventoryAnchorLink itemId={item.id}>{item.name}</InventoryAnchorLink>
    </span>
  ));
}

function LoadoutRow({
  id,
  name,
  nameClass,
  canWrite,
  preview,
  active,
  dragging,
  onEquip,
  onEdit,
  onHandleKey,
  onDragStart,
  onDragEnd,
  onDrop,
}: {
  id: string;
  name: string;
  nameClass: string;
  canWrite: boolean;
  preview: ReactNode;
  active: string | null;
  dragging: boolean;
  onEquip: () => void;
  onEdit: (() => void) | undefined;
  onHandleKey: (event: KeyboardEvent) => void;
  onDragStart: (event: DragEvent) => void;
  onDragEnd: () => void;
  onDrop: (event: DragEvent) => void;
}) {
  const flash = useFlashState(undefined, undefined, `character_loadout:${id}:`);
  const description = useId();
  return (
    <li
      className={`field-rollback-flash flex min-w-0 flex-wrap items-center gap-x-1 rounded-field px-1 py-1.5 ${dragging ? 'opacity-50' : ''}`}
      onDragOver={(event) => {
        if (!canWrite) return;
        event.preventDefault();
        event.dataTransfer.dropEffect = 'move';
      }}
      onDrop={onDrop}
      {...flash.flashProps}
    >
      {canWrite && onEdit && (
        <button
          type="button"
          draggable
          data-loadout-handle={id}
          aria-label={`Reorder ${name}`}
          aria-keyshortcuts="ArrowUp ArrowDown"
          className="btn btn-ghost btn-xs min-h-6 min-w-6 cursor-grab px-1 text-dim pointer-coarse:min-h-11 pointer-coarse:min-w-11"
          onKeyDown={onHandleKey}
          onDragStart={onDragStart}
          onDragEnd={onDragEnd}
        >
          <AppIcon name="gripVertical" size={14} />
        </button>
      )}
      <div id={`${description}-name`} className="min-w-0 flex-1 px-1 [overflow-wrap:anywhere]">
        <span className={nameClass}>{name}</span>
        {canWrite && active && <span className="ml-2 text-xs text-base-content/70">{active}</span>}
      </div>
      {canWrite && (
        <>
          <button
            type="button"
            role="menuitem"
            aria-describedby={`${description}-name ${description}`}
            className="btn btn-xs pointer-coarse:min-h-11"
            onClick={onEquip}
          >
            Equip
          </button>
          {onEdit && (
            <button
              type="button"
              role="menuitem"
              aria-label={`Edit ${name}`}
              className="btn btn-ghost btn-xs pointer-coarse:min-h-11 pointer-coarse:min-w-11"
              onClick={onEdit}
            >
              <AppIcon name="edit" size={14} />
            </button>
          )}
        </>
      )}
      {preview && (
        <div id={description} className="min-w-0 basis-full px-1 pt-1">
          {preview}
        </div>
      )}
    </li>
  );
}
