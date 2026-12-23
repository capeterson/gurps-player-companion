import type { SituationSheet } from '../../../../../shared/domain/rollSituations.ts';
import { conditionKey } from '../../../../../shared/domain/situations.ts';
import { SituationSign } from './SituationTag.tsx';
import { useSituationSwitch } from './useSituationSwitch.ts';
import './situations.css';

/** The situations left on. Pressing one ends it. */
export function SituationsOn({
  character,
  canWrite,
  className = '',
}: { character: SituationSheet; canWrite: boolean; className?: string }) {
  const { set, flashProps } = useSituationSwitch(character);
  const on = (character.situations ?? []).filter(({ active }) => active);
  if (!on.length) return null;
  const raising = new Set(
    (character.effects ?? []).flatMap(({ active, value, conditionGroup, conditionLabel }) =>
      active && value > 0 && conditionGroup
        ? [conditionKey({ group: conditionGroup, label: conditionLabel })]
        : [],
    ),
  );
  return (
    <ul
      aria-label="Situations"
      {...flashProps}
      className={`situations-on field-rollback-flash flex min-w-0 flex-wrap items-center gap-1.5 ${className}`}
    >
      {on.map((situation) => (
        <li key={situation.group} className="min-w-0 max-w-full">
          <button
            type="button"
            className={`chip on${canWrite ? ' ends' : ''}`}
            title={situation.label}
            aria-label={`End ${situation.label}`}
            disabled={!canWrite}
            onClick={() => void set(situation, false)}
          >
            <span
              className={raising.has(situation.group) ? 'situation-raised contents' : 'contents'}
            >
              <SituationSign on />
            </span>
            <span>{situation.label}</span>
          </button>
        </li>
      ))}
    </ul>
  );
}
