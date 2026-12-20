import type { Transaction } from 'dexie';
import type { OutboxEntry } from './dexie.ts';

type LoadoutFields = { mode?: unknown; includedLoadoutIds?: unknown };

function withDefaults(value: unknown): void {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return;
  const row = value as LoadoutFields;
  row.mode ??= 'complete';
  row.includedLoadoutIds ??= [];
}

/**
 * Dexie v21: loadouts cached before included loadouts lack
 * `includedLoadoutIds`, and older complete loadouts lack `mode`. Give the
 * stored rows and the loadouts carried by queued operations (create bodies,
 * delete snapshots and field baselines) their server defaults, so a first
 * edit records a real rollback baseline and a stale-base retry compares
 * equal values.
 */
export async function normalizeLegacyLoadouts(tx: Transaction): Promise<void> {
  await tx
    .table('characterLoadouts')
    .toCollection()
    .modify((row: LoadoutFields) => withDefaults(row));
  await tx
    .table<OutboxEntry, string>('outbox')
    .toCollection()
    .modify((op) => {
      if (op.entityClass !== 'character_loadout') return;
      if (op.command === 'create') withDefaults(op.attemptedValue);
      else if (op.command === 'delete') withDefaults(op.prevValue);
      else if (op.fieldPath === 'includedLoadoutIds') op.prevValue ??= [];
      else if (op.fieldPath === 'mode') op.prevValue ??= 'complete';
    });
}
