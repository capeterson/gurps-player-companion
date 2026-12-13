import { type ReactNode, useEffect, useRef, useState } from 'react';
import { COMMON_CONDITIONS } from '../../../shared/constants/combat.ts';
import {
  conditionLabel,
  conditionsInclude,
  toggleCondition,
} from '../../../shared/domain/conditions.ts';
import type { CombatantUpdate, EncounterOut } from '../../../shared/schemas/encounter.ts';
import { useFlashState } from '../../hooks/useFlashState.ts';
import { useToasts } from '../../lib/toast.tsx';
import { encountersApi } from './encountersApi.ts';

type Combatant = EncounterOut['combatants'][number];

export function CombatQuickActions({
  bumpHp,
  bumpFp,
  conditions,
  toggle,
}: {
  bumpHp(delta: number): void;
  bumpFp?(delta: number): void;
  conditions: readonly string[];
  toggle(condition: string): void;
}) {
  return (
    <>
      <div className="flex flex-wrap gap-1">
        <button type="button" className="btn btn-xs" onClick={() => bumpHp(-1)}>
          HP -1
        </button>
        <button type="button" className="btn btn-xs" onClick={() => bumpHp(1)}>
          HP +1
        </button>
        {bumpFp && (
          <>
            <button type="button" className="btn btn-xs" onClick={() => bumpFp(-1)}>
              FP -1
            </button>
            <button type="button" className="btn btn-xs" onClick={() => bumpFp(1)}>
              FP +1
            </button>
          </>
        )}
      </div>
      <div className="flex flex-wrap gap-1">
        {COMMON_CONDITIONS.map((condition) => {
          const active = conditionsInclude(conditions, condition);
          return (
            <button
              key={condition}
              type="button"
              aria-pressed={active}
              className={`btn btn-xs ${active ? 'btn-primary' : ''}`}
              onClick={() => toggle(condition)}
            >
              {conditionLabel(condition)}
            </button>
          );
        })}
      </div>
    </>
  );
}

// Each REST field owns a separate queue. Keep taps composable through unrelated
// invalidations, and never retry a rejected write unless there is newer intent.
function useNpcField<T>(
  initial: T,
  label: string,
  save: (value: T) => Promise<unknown>,
  refresh: () => void,
) {
  const toasts = useToasts();
  const flash = useFlashState(undefined);
  const [value, setValue] = useState(initial);
  const queue = useRef<{ value: T; committed: T } | null>(null);
  const [pending, setPending] = useState(false);
  useEffect(() => {
    if (!queue.current) setValue(initial);
  }, [initial]);

  async function change(update: (previous: T) => T) {
    const next = update(queue.current?.value ?? value);
    setValue(next);
    if (queue.current) {
      queue.current.value = next;
      return;
    }
    const intent = { value: next, committed: value };
    queue.current = intent;
    setPending(true);
    for (;;) {
      const sent = intent.value;
      try {
        await save(sent);
        intent.committed = sent;
      } catch (error) {
        const reason = error instanceof Error ? error.message : 'Request failed';
        toasts.push(`Couldn't save ${label} — ${reason}`, { kind: 'error' });
        flash.trigger();
        if (intent.value === sent) setValue(intent.committed);
      }
      if (intent.value === sent) break;
    }
    queue.current = null;
    setPending(false);
    refresh();
  }
  return { value, change, pending, flashProps: flash.flashProps };
}

export function NpcQuickActions({
  campaignId,
  combatant,
  refresh,
  onEdit,
  onRemove,
  children,
}: {
  campaignId: string;
  combatant: Combatant;
  refresh(): void;
  onEdit(combatant: Combatant): void;
  onRemove(): void;
  children: ReactNode;
}) {
  const patch = (body: CombatantUpdate) =>
    encountersApi.updateCombatant(campaignId, combatant.encounterId, combatant.id, body);
  const hp = useNpcField(
    combatant.currentHp ?? 0,
    `${combatant.name} HP`,
    (currentHp) => patch({ currentHp }),
    refresh,
  );
  const conditions = useNpcField(
    combatant.conditions,
    `${combatant.name} conditions`,
    (conditions) => patch({ conditions }),
    refresh,
  );
  const pending = hp.pending || conditions.pending;
  const customConditions = conditions.value.filter(
    (entry) => !conditionsInclude(COMMON_CONDITIONS, entry),
  );
  return (
    <>
      <p className="text-sm text-base-content/70">
        <span className="field-rollback-flash" {...hp.flashProps}>
          HP {hp.value} / {combatant.maxHp ?? '—'}
        </span>
        {' · '}Move {combatant.move ?? '—'} · Dodge {combatant.dodge ?? '—'}
      </p>
      <div {...conditions.flashProps} className="field-rollback-flash mt-2 space-y-2">
        <CombatQuickActions
          bumpHp={(delta) => void hp.change((current) => current + delta)}
          conditions={conditions.value}
          toggle={(id) => void conditions.change((current) => toggleCondition(current, id))}
        />
        {customConditions.length > 0 && (
          <p className="text-sm [overflow-wrap:anywhere]">{customConditions.join(' · ')}</p>
        )}
      </div>
      <div className="mt-2 flex flex-wrap gap-2">
        {children}
        <button
          type="button"
          className="btn btn-xs"
          disabled={pending}
          onClick={() =>
            onEdit({ ...combatant, currentHp: hp.value, conditions: conditions.value })
          }
        >
          Edit
        </button>
        <button
          type="button"
          className="btn btn-ghost btn-xs"
          disabled={pending}
          onClick={onRemove}
        >
          Remove
        </button>
      </div>
    </>
  );
}
