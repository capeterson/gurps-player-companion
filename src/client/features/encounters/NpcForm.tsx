import { type FormEvent, useRef } from 'react';
import type {
  CombatantCreate,
  CombatantUpdate,
  EncounterOut,
} from '../../../shared/schemas/encounter.ts';
import { useDialogState } from '../../hooks/useDialogState.ts';

/** Creation is one inline draft. Editing uses the same fields in the dialog top layer. */
export function NpcForm({
  combatant,
  pending,
  onClose,
  onSave,
}: {
  combatant?: EncounterOut['combatants'][number];
  pending: boolean;
  onClose?(): void;
  onSave(body: CombatantCreate | CombatantUpdate, onSuccess: () => void): void;
}) {
  const dialogRef = useDialogState(!!combatant);
  const detailsRef = useRef<HTMLDetailsElement>(null);
  const conditions = combatant?.conditions.join(', ') ?? '';
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending) return;
    const form = event.currentTarget;
    const fields = new FormData(form);
    const text = (key: string) => String(fields.get(key) ?? '').trim();
    const optionalNumber = (key: string) => (text(key) ? Number(text(key)) : null);
    const maxHp = Number(text('maxHp'));
    const values = {
      name: text('name'),
      maxHp,
      currentHp: optionalNumber('currentHp') ?? maxHp,
      hiddenFromPlayers: fields.has('hiddenFromPlayers'),
      basicSpeed: Number(text('basicSpeed')),
      dx: Number(text('dx')),
      move: optionalNumber('move'),
      dodge: optionalNumber('dodge'),
      dr: optionalNumber('dr'),
      maneuver: text('maneuver') || null,
      conditions:
        combatant && fields.get('conditions') === conditions
          ? combatant.conditions
          : text('conditions')
              .split(',')
              .map((condition) => condition.trim())
              .filter(Boolean),
      active: fields.has('active'),
      notes: text('notes') || null,
    };
    if (combatant) {
      onSave(values, () => onClose?.());
      return;
    }
    onSave(
      {
        kind: 'npc',
        ...values,
        maneuver: values.maneuver ?? undefined,
        notes: values.notes ?? undefined,
        move: values.move ?? undefined,
        dodge: values.dodge ?? undefined,
        dr: values.dr ?? undefined,
      },
      () => {
        form.reset();
        if (detailsRef.current) detailsRef.current.open = false;
      },
    );
  }
  const numberField = (
    name: string,
    label: string,
    value: number | null | undefined,
    required = false,
  ) => (
    <label className="form-control min-w-0">
      <span className="label-text">{label}</span>
      <input
        className="input input-bordered input-sm w-full min-w-0"
        name={name}
        type="number"
        required={required}
        min={name === 'maxHp' ? 1 : undefined}
        step={name === 'basicSpeed' ? 'any' : 1}
        placeholder={name === 'currentHp' ? 'Max HP' : undefined}
        defaultValue={value ?? ''}
      />
    </label>
  );
  const details = (
    <div className="mt-3 grid grid-cols-2 gap-3 sm:grid-cols-3">
      {numberField('currentHp', 'Current HP', combatant?.currentHp, !!combatant)}
      {numberField('basicSpeed', 'Basic Speed', combatant?.basicSpeed ?? 5, true)}
      {numberField('dx', 'DX', combatant?.dx ?? 10, true)}
      {numberField('move', 'Move', combatant?.move)}
      {numberField('dodge', 'Dodge', combatant?.dodge)}
      {numberField('dr', 'DR', combatant?.dr)}
      <label className="form-control col-span-full min-w-0 sm:col-span-1">
        <span className="label-text">Maneuver</span>
        <input
          aria-label="NPC maneuver"
          name="maneuver"
          className="input input-bordered input-sm w-full min-w-0"
          maxLength={80}
          defaultValue={combatant?.maneuver ?? ''}
        />
      </label>
      <label className="form-control col-span-2 min-w-0">
        <span className="label-text">Conditions (comma-separated)</span>
        <input
          aria-label="NPC conditions"
          name="conditions"
          className="input input-bordered input-sm w-full min-w-0"
          defaultValue={conditions}
        />
      </label>
      <label className="label col-span-full cursor-pointer justify-start gap-2">
        <input
          className="checkbox checkbox-sm"
          type="checkbox"
          name="active"
          defaultChecked={combatant?.active ?? true}
        />
        <span className="label-text">Active in turn order</span>
      </label>
      <label className="form-control col-span-full min-w-0">
        <span className="label-text">Notes</span>
        <textarea
          aria-label="NPC notes"
          name="notes"
          className="textarea textarea-bordered w-full min-w-0"
          defaultValue={combatant?.notes ?? ''}
        />
      </label>
    </div>
  );
  const form = (
    <form aria-label={combatant ? 'Edit NPC' : 'Add NPC'} onSubmit={submit}>
      <fieldset disabled={pending} className="min-w-0">
        <div className="grid grid-cols-[minmax(0,1fr)_6rem] items-end gap-3 sm:grid-cols-[minmax(0,1fr)_7rem_auto]">
          <label className="form-control min-w-0">
            <span className="label-text">Name</span>
            <input
              aria-label="NPC name"
              name="name"
              className="input input-bordered input-sm w-full min-w-0"
              required
              pattern=".*\S.*"
              maxLength={120}
              defaultValue={combatant?.name ?? ''}
            />
          </label>
          {numberField('maxHp', 'Max HP', combatant?.maxHp ?? 10, true)}
          <label className="label col-span-full cursor-pointer justify-start gap-2 sm:col-span-1 sm:h-8">
            <input
              className="checkbox checkbox-sm"
              name="hiddenFromPlayers"
              type="checkbox"
              defaultChecked={combatant?.hiddenFromPlayers ?? false}
            />
            <span className="label-text">Hidden from players</span>
          </label>
        </div>
        {combatant ? (
          details
        ) : (
          <details className="mt-3" ref={detailsRef}>
            <summary className="cursor-pointer text-sm font-medium">Additional details</summary>
            {details}
          </details>
        )}
        <div className="mt-3 flex flex-wrap justify-end gap-2">
          {combatant && (
            <button type="button" className="btn btn-ghost btn-sm" onClick={onClose}>
              Cancel
            </button>
          )}
          <button type="submit" className="btn btn-primary btn-sm">
            {combatant ? 'Save NPC' : 'Add NPC'}
          </button>
        </div>
      </fieldset>
    </form>
  );
  if (!combatant) return form;
  return (
    <dialog ref={dialogRef} aria-label="Edit NPC" className="modal" onClose={onClose}>
      <div className="modal-box max-h-[calc(var(--dialog-viewport-height,100dvh)-3rem)] max-w-2xl space-y-3 overflow-y-auto">
        <h3 className="font-display text-2xl">Edit NPC</h3>
        {form}
      </div>
      <form method="dialog" className="modal-backdrop">
        <button type="button" onClick={onClose}>
          close
        </button>
      </form>
    </dialog>
  );
}
