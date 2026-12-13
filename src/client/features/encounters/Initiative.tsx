import { type PointerEvent, useRef, useState } from 'react';
import type { EncounterOut } from '../../../shared/schemas/encounter.ts';
import { DragHandle } from '../../components/ui/DragHandle.tsx';
import { NpcQuickActions } from './CombatQuickActions.tsx';
import { PlayerCharacterQuickActions } from './PlayerCharacterQuickActions.tsx';

type Combatant = EncounterOut['combatants'][number];

export function Initiative({
  encounter,
  canManage,
  viewerId,
  pending,
  refresh,
  onEdit,
  onRemove,
  onMove,
}: {
  encounter: EncounterOut;
  canManage: boolean;
  viewerId: string | undefined;
  pending: boolean;
  refresh(): void;
  onEdit(combatant: Combatant): void;
  onRemove(id: string): void;
  onMove(id: string, orderKey: number, onSuccess: () => void): void;
}) {
  const { combatants } = encounter;
  const [announcement, setAnnouncement] = useState('');
  const [dropTarget, setDropTarget] = useState<string | null>(null);
  const grid = useRef<HTMLDivElement>(null);

  function move(combatant: Combatant, from: number, to: number) {
    const target = combatants[to];
    if (!canManage || pending || !target || from === to) return;
    const direction = to > from ? 1 : -1;
    const outer = combatants[to + direction];
    const orderKey = outer
      ? (target.orderKey + outer.orderKey) / 2
      : target.orderKey + direction * 10;
    onMove(combatant.id, orderKey, () => {
      setAnnouncement(`${combatant.name} moved to position ${to + 1}.`);
    });
  }

  function targetAt(x: number, y: number) {
    const card = document.elementFromPoint(x, y)?.closest<HTMLElement>('[data-combatant]');
    return card && grid.current?.contains(card) ? card.dataset.combatant : undefined;
  }

  return (
    <section className="space-y-2">
      <h2 className="text-lg font-semibold">Initiative</h2>
      <div className="sr-only" aria-live="polite">
        {announcement}
      </div>
      <div ref={grid} className="grid grid-cols-1 gap-2 sm:grid-cols-2">
        {combatants.map((combatant, index) => {
          const wait = canManage && (
            <button
              type="button"
              className="btn btn-xs"
              disabled={index === combatants.length - 1 || pending}
              onClick={() => move(combatant, index, combatants.length - 1)}
            >
              Wait
            </button>
          );
          const acting = combatant.id === encounter.activeCombatantId;
          return (
            <article
              key={combatant.id}
              data-combatant={combatant.id}
              className={`card min-w-0 border p-3 ${acting ? 'border-primary bg-primary/10' : 'border-base-300'} ${dropTarget === combatant.id ? 'ring-2 ring-primary' : ''}`}
            >
              <div className="flex min-w-0 items-start gap-2">
                {canManage && (
                  <InitiativeHandle
                    name={combatant.name}
                    disabled={pending || combatants.length < 2}
                    onStep={(step) => move(combatant, index, index + step)}
                    onHover={(x, y) => {
                      const target = targetAt(x, y);
                      setDropTarget(target && target !== combatant.id ? target : null);
                    }}
                    onCancel={() => setDropTarget(null)}
                    onDrop={(x, y) => {
                      const target = targetAt(x, y);
                      move(
                        combatant,
                        index,
                        combatants.findIndex((row) => row.id === target),
                      );
                    }}
                  />
                )}
                <strong className="min-w-0 flex-1 [overflow-wrap:anywhere]">
                  {combatant.name}
                </strong>
                {acting && <span className="badge badge-primary shrink-0">Acting</span>}
              </div>
              {canManage && combatant.kind === 'npc' ? (
                <NpcQuickActions
                  campaignId={encounter.campaignId}
                  combatant={combatant}
                  refresh={refresh}
                  onEdit={onEdit}
                  onRemove={() => onRemove(combatant.id)}
                >
                  {wait}
                </NpcQuickActions>
              ) : (
                <>
                  <p className="text-sm text-base-content/70">
                    HP {combatant.currentHp ?? '—'} / {combatant.maxHp ?? '—'} · Move{' '}
                    {combatant.move ?? '—'} · Dodge {combatant.dodge ?? '—'}
                  </p>
                  {combatant.kind === 'npc' && combatant.conditions.length > 0 && (
                    <p className="text-sm [overflow-wrap:anywhere]">
                      {combatant.conditions.join(' · ')}
                    </p>
                  )}
                  {wait && <div className="mt-2">{wait}</div>}
                  {combatant.kind === 'pc' && (
                    <PlayerCharacterQuickActions
                      characterId={combatant.characterId}
                      meId={viewerId}
                    />
                  )}
                </>
              )}
            </article>
          );
        })}
      </div>
    </section>
  );
}

// Pointer capture works across columns and on touch without relying on a
// browser's long-press drag support. Only the handle suppresses touch scrolling.
function InitiativeHandle({
  name,
  disabled,
  onStep,
  onHover,
  onDrop,
  onCancel,
}: {
  name: string;
  disabled: boolean;
  onStep(step: -1 | 1): void;
  onHover(x: number, y: number): void;
  onDrop(x: number, y: number): void;
  onCancel(): void;
}) {
  const frame = useRef<number | null>(null);
  const pointer = useRef<number | null>(null);
  function cancel() {
    if (frame.current !== null) cancelAnimationFrame(frame.current);
    frame.current = null;
    pointer.current = null;
    onCancel();
  }
  function drag(event: PointerEvent<HTMLButtonElement>) {
    if (pointer.current !== event.pointerId) return;
    const { clientX, clientY, currentTarget } = event;
    if (frame.current !== null) cancelAnimationFrame(frame.current);
    function hover() {
      if (!currentTarget.isConnected) return;
      onHover(clientX, clientY);
      const dy = clientY < 64 ? -10 : clientY > window.innerHeight - 48 ? 10 : 0;
      if (dy) {
        window.scrollBy(0, dy);
        frame.current = requestAnimationFrame(hover);
      }
    }
    hover();
  }
  return (
    <DragHandle
      aria-label={`Reorder ${name}`}
      aria-keyshortcuts="ArrowUp ArrowDown"
      aria-disabled={disabled}
      draggable={false}
      className="shrink-0 touch-none select-none min-h-8 min-w-8 aria-disabled:cursor-default"
      onPointerDown={(event) => {
        if (disabled || event.button !== 0 || !event.isPrimary) return;
        event.currentTarget.setPointerCapture(event.pointerId);
        pointer.current = event.pointerId;
      }}
      onPointerMove={drag}
      onPointerUp={(event) => {
        if (pointer.current !== event.pointerId) return;
        cancel();
        onDrop(event.clientX, event.clientY);
      }}
      onLostPointerCapture={cancel}
      onKeyDown={(event) => {
        if (event.key === 'Escape') cancel();
        if (event.key !== 'ArrowUp' && event.key !== 'ArrowDown') return;
        event.preventDefault();
        if (!disabled) onStep(event.key === 'ArrowUp' ? -1 : 1);
      }}
    />
  );
}
