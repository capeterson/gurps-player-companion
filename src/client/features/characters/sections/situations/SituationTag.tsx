import { useEffect, useRef, useState } from 'react';
import {
  type SituationSheet,
  type Standing,
  signed,
} from '../../../../../shared/domain/rollSituations.ts';
import { useAppHeaderBottom } from '../../../../hooks/useAppHeaderBottom.ts';
import { useViewportBoundedOverlay } from '../../../../hooks/useViewportBoundedOverlay.ts';
import { useSituationSwitch } from './useSituationSwitch.ts';
import './situations.css';

/** Outlined while a situation could change a number, filled while one does. */
export function SituationSign({ on }: { on: boolean }) {
  return (
    <svg
      className="situation-sign"
      width="17"
      height="12"
      viewBox="0 0 17 12"
      aria-hidden="true"
      fill={on ? 'currentColor' : 'none'}
      stroke="currentColor"
      strokeWidth="1.6"
      strokeLinejoin="round"
    >
      <path d="M4.5 1h8L16 6l-3.500 5h-8L1 6z" />
    </svg>
  );
}

export const isOn = (standing: Standing) => standing.changes.some((item) => item.situation.active);

/** Beside a number a situation could change. Press for the switches; they stay on until turned off. */
export function SituationTag({ standing, ...props }: TagProps) {
  return standing.changes.length ? <Tag standing={standing} {...props} /> : null;
}
interface TagProps {
  character: SituationSheet;
  canWrite: boolean;
  /** The number it belongs to, for people who cannot see it. */
  name: string;
  standing: Standing;
  /** Prints a change; Basic Speed counts in quarters. */
  print?: (change: number) => string;
}
function Tag({ character, canWrite, name, standing, print = signed }: TagProps) {
  const [open, setOpen] = useState(false);
  const wrapper = useRef<HTMLSpanElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const headerBottom = useAppHeaderBottom();
  useViewportBoundedOverlay(open, panel, { shiftVertically: true, minimumTop: headerBottom });
  const { set, flashProps } = useSituationSwitch(character);
  useEffect(() => {
    if (!open) return;
    const outside = (event: PointerEvent) => {
      if (!wrapper.current?.contains(event.target as Node)) setOpen(false);
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      setOpen(false);
      trigger.current?.focus();
    };
    document.addEventListener('pointerdown', outside);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('pointerdown', outside);
      document.removeEventListener('keydown', onKey);
    };
  }, [open]);
  const on = isOn(standing);
  return (
    <span ref={wrapper} className="situation-tag">
      <button
        ref={trigger}
        type="button"
        {...flashProps}
        className={`field-rollback-flash situation-button${on ? ' on' : ''}${on && standing.added > 0 ? ' raised' : ''}`}
        aria-label={`Situations for ${name}${on ? ', on' : ''}`}
        aria-expanded={open}
        onClick={() => setOpen((value) => !value)}
      >
        <SituationSign on={on} />
      </button>
      {open && (
        <div
          ref={panel}
          // biome-ignore lint/a11y/useSemanticElements: a non-modal popover anchored to its trigger, like the modifier popover.
          role="dialog"
          aria-label={`Situations for ${name}`}
          className="situation-popover"
        >
          {standing.changes.map(({ situation, change, gives }) => (
            <label key={situation.group}>
              <span>{situation.label}</span>
              <b>{change === null ? gives : change ? print(change) : null}</b>
              <input
                type="checkbox"
                className="toggle toggle-sm toggle-primary"
                checked={situation.active}
                disabled={!canWrite}
                onChange={(event) => void set(situation, event.target.checked)}
              />
            </label>
          ))}
        </div>
      )}
    </span>
  );
}
