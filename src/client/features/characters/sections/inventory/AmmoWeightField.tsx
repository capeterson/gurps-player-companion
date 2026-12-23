import { useId, useState } from 'react';
import { AMMO_WEIGHT_BASES } from '../../../../../shared/domain/ammoWeight.ts';
import {
  type AmmoWeight,
  type InventoryItemOut,
  ammoWeight,
} from '../../../../../shared/schemas/inventory.ts';
import { DRAFT_FIELD_CLASS, useDraftField } from '../../../../hooks/useDraftField.ts';
import { makeFlashKey } from '../../../../sync/flashBus.ts';
import { readItemPath, readPath, writeItemPath } from './itemMutations.ts';

type DraftValues = { weight: string; per: string };

function readValues({ weight, per }: DraftValues): AmmoWeight | null | string {
  const amount = weight.trim();
  if (!amount && !per) return null;
  if (!amount || !per) return 'Enter both a weight and what it is per.';
  const result = ammoWeight.safeParse({ weightLbs: Number(amount), per });
  if (!/^(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i.test(amount) || !result.success)
    return 'Enter a weight greater than zero and at most 1,000,000 lb.';
  return result.data;
}

/** Both inputs edit one draft and one outbox value. Tab between them without saving half a pair. */
export function AmmoWeightField({
  item,
  path,
  hidden,
}: { item: InventoryItemOut; path: string; hidden: boolean }) {
  const errorId = useId();
  const [validation, setValidation] = useState<string | null>(null);
  const label = 'Ammo weight';
  const name = `${item.name}: ${label}`;
  const draft = useDraftField<AmmoWeight | null>({
    name,
    serverValue: (readPath(item, path) as AmmoWeight | null | undefined) ?? null,
    format: (value) =>
      JSON.stringify({ weight: value?.weightLbs.toString() ?? '', per: value?.per ?? '' }),
    parse(raw) {
      const value = readValues(JSON.parse(raw) as DraftValues);
      if (typeof value === 'string') throw new Error(value);
      return value;
    },
    onSave: (value) => writeItemPath(item.id, path, value, label),
    enqueueOnCommit: {
      readCommitted: async () =>
        ((await readItemPath(item.id, path)) as AmmoWeight | null | undefined) ?? null,
    },
    scopeKey: `character_inventory:${item.id}:${path}`,
    flashKey: makeFlashKey('character_inventory', item.id, 'weaponData'),
  });
  const values = JSON.parse(draft.value) as DraftValues;
  const error = validation ?? draft.error;
  const edit = (patch: Partial<DraftValues>) => {
    setValidation(null);
    draft.setValue(JSON.stringify({ ...values, ...patch }));
  };
  const fieldState = {
    'aria-invalid': error != null,
    'aria-describedby': error ? errorId : undefined,
    'data-flashing': draft.inputProps['data-flashing'],
    'data-flash-parity': draft.inputProps['data-flash-parity'],
  };
  return (
    <fieldset
      aria-label={name}
      hidden={hidden}
      className="min-w-0 sm:col-span-2"
      onBlur={(event) => {
        if (event.currentTarget.contains(event.relatedTarget)) return;
        const value = readValues(values);
        setValidation(typeof value === 'string' ? value : null);
        if (typeof value !== 'string') draft.commit();
      }}
      onKeyDown={(event) => {
        if (event.key === 'Escape') setValidation(null);
        draft.inputProps.onKeyDown(event);
      }}
    >
      <div className="grid min-w-0 gap-2 sm:grid-cols-2">
        <label className="flex min-w-0 flex-col gap-1 text-sm">
          <span className="label-eyebrow">Ammo weight (lb)</span>
          <input
            {...fieldState}
            className={`${DRAFT_FIELD_CLASS} input input-sm min-w-0 w-full`}
            inputMode="decimal"
            value={values.weight}
            onChange={(event) => edit({ weight: event.target.value })}
          />
        </label>
        <label className="flex min-w-0 flex-col gap-1 text-sm">
          <span className="label-eyebrow">Per</span>
          <select
            {...fieldState}
            className={`${DRAFT_FIELD_CLASS} select select-sm min-w-0 w-full`}
            value={values.per}
            onChange={(event) => edit({ per: event.target.value })}
          >
            <option value="">Not specified</option>
            {Object.entries(AMMO_WEIGHT_BASES).map(([basis, title]) => (
              <option key={basis} value={basis}>
                {title}
              </option>
            ))}
          </select>
        </label>
      </div>
      {error && (
        <p id={errorId} role="alert" className="mt-1 text-xs text-error">
          {error}
        </p>
      )}
    </fieldset>
  );
}
