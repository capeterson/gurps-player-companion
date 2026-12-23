import { useEffect, useId, useState } from 'react';
import {
  type RollChip,
  signed,
  withNumber,
  withPick,
} from '../../../../../shared/domain/rollSituations.ts';
import type { SituationState } from '../../../../../shared/domain/situations.ts';
import './situations.css';

const LIMIT = 10000;
type Invalid = (id: string, invalid: boolean) => void;
const parsed = (raw: string) => {
  const typed = raw.trim().replace('−', '-');
  return /^-?\d{1,5}$/.test(typed) ? Number(typed) : null;
};
/** Kept as typed. A number that cannot count is named, never dropped or clamped. */
function NumberInput({
  label,
  value,
  minimum,
  maximum,
  onChange,
  onInvalid,
}: {
  label: string;
  value: number;
  minimum: number;
  maximum: number;
  onChange: (value: number) => void;
  onInvalid?: Invalid | undefined;
}) {
  const id = useId();
  const [raw, setRaw] = useState(String(value));
  useEffect(() => setRaw((typed) => (parsed(typed) === value ? typed : String(value))), [value]);
  const fits = (number: number | null) => number !== null && number >= minimum && number <= maximum;
  const invalid = !fits(parsed(raw));
  useEffect(() => {
    if (!invalid) return;
    onInvalid?.(id, true);
    return () => onInvalid?.(id, false);
  }, [id, invalid, onInvalid]);
  return (
    <>
      <input
        type="text"
        inputMode="numeric"
        aria-label={label}
        aria-invalid={invalid}
        aria-describedby={invalid ? id : undefined}
        size={Math.max(1, raw.length)}
        style={{ width: `${Math.max(1, raw.length) + 0.4}ch` }}
        value={raw}
        onChange={(event) => {
          const next = event.target.value;
          setRaw(next);
          const number = parsed(next);
          if (number !== null && fits(number)) onChange(number);
        }}
      />
      {invalid && (
        <span id={id} role="alert" className="text-error text-sm whitespace-nowrap">
          {minimum === -LIMIT ? 'Enter a whole number' : `${signed(minimum)} to ${signed(maximum)}`}
        </span>
      )}
    </>
  );
}
function Stepper({
  label,
  value,
  minimum,
  maximum,
  typed,
  onChange,
  onInvalid,
}: {
  label: string;
  value: number;
  minimum: number;
  maximum: number;
  typed: boolean;
  onChange: (value: number) => void;
  onInvalid?: Invalid | undefined;
}) {
  return (
    <span className="situation-step">
      <button
        type="button"
        aria-label={`Decrease ${label}`}
        disabled={value <= minimum}
        onClick={() => onChange(value - 1)}
      >
        −
      </button>
      {typed ? (
        <NumberInput
          label={label}
          value={value}
          minimum={minimum}
          maximum={maximum}
          onChange={onChange}
          onInvalid={onInvalid}
        />
      ) : (
        <b aria-label={label}>{signed(value)}</b>
      )}
      <button
        type="button"
        aria-label={`Increase ${label}`}
        disabled={value >= maximum}
        onClick={() => onChange(value + 1)}
      >
        +
      </button>
    </span>
  );
}

/** What the player can say about one roll. Pressed counts for this roll only. */
export function RollChips({
  chips,
  onChange,
  onInvalid,
}: {
  chips: readonly RollChip[];
  onChange: (change: (state: SituationState) => SituationState) => void;
  /** Must be stable; told while a typed amount cannot count. */
  onInvalid?: Invalid | undefined;
}) {
  if (!chips.length) return null;
  return (
    <fieldset aria-label="Situations" className="situation-chips">
      {chips.map((chip) => {
        const { id, label, on, amount, number, steps, locked, press } = chip;
        if (locked)
          return (
            <span key={id} className="chip on situation-chip locked">
              {label} <b>{amount}</b>
            </span>
          );
        if (number === undefined && !steps.length)
          return (
            <button
              key={id}
              type="button"
              className={`chip situation-chip${on ? ' on' : ''}`}
              aria-pressed={on}
              onClick={() => onChange(press)}
            >
              {label} {amount && <b>{amount}</b>}
            </button>
          );
        return (
          <span key={id} className="chip on situation-chip">
            <button type="button" aria-pressed onClick={() => onChange(press)}>
              {label}
            </button>
            {number !== undefined && (
              <Stepper
                label={label}
                value={number}
                minimum={-LIMIT}
                maximum={LIMIT}
                typed
                onInvalid={onInvalid}
                onChange={(value) => onChange((state) => withNumber(state, id.slice(1), value))}
              />
            )}
            {steps.map((step) => (
              <Stepper
                key={step.key}
                label={`${step.of ?? ''}${label} amount`}
                value={step.value}
                minimum={step.minimum}
                maximum={step.maximum}
                typed={step.maximum - step.minimum > 40}
                onInvalid={onInvalid}
                onChange={(value) => onChange((state) => withPick(state, step.key, value))}
              />
            ))}
            {steps.some(({ of }) => of) && <b>{steps.find(({ of }) => of)?.of?.trim()}</b>}
            {amount && <b>{amount}</b>}
          </span>
        );
      })}
    </fieldset>
  );
}
