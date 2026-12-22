/**
 * Durable working copy for an explicit-save form.
 *
 * The form edits a draft instead of the entity. Changes persist to this
 * device (Dexie `workingDrafts`) so they survive reload and navigation, and
 * become the entity only through `commit`. The saved values (`latest`) keep
 * flowing in: fields the draft did not touch update automatically, and a
 * field both sides changed becomes a conflict the user resolves explicitly.
 */

import { liveQuery } from 'dexie';
import { useCallback, useEffect, useMemo, useReducer, useRef, useState } from 'react';
import { type LocalWorkingDraft, getLocalDb } from '../db/dexie.ts';
import { newClientId } from '../sync/outbox.ts';
import { type DraftSession, isDraftSessionCurrent, useDraftSession } from './draftSession.ts';
import {
  type DraftScope,
  draftScopeKey,
  isDraftScopeRevoked,
  readRevokedDraftScopes,
  writeStoredDraft,
} from './draftStore.ts';
import {
  type DraftAcknowledgements,
  type DraftChangeState,
  type DraftConflict,
  type DraftValues,
  EMPTY_DRAFT_STATE,
  applyDraftEdit,
  persistableDraftState,
  rebaseDraftAfterSave,
  reconcileDraft,
  resolveDraftConflict,
} from './draftValues.ts';

export type WorkingDraftStatus = 'inactive' | 'loading' | 'clean' | 'dirty' | 'conflict';
export type DraftCommitResult =
  | 'saved'
  | 'saved_with_newer_edits'
  | 'blocked_conflicts'
  | 'not_ready';

export interface WorkingDraftOptions<T extends DraftValues> {
  /** Null while no editor is open: nothing, not even the session, is read or written. */
  readonly scope: DraftScope | null;
  /**
   * Current saved values (initial defaults for a creation draft).
   * `undefined` while loading; `null` when the entity no longer exists.
   */
  readonly latest: T | null | undefined;
  /** User-visible name for confirmations and draft indicators. */
  readonly label: string;
  /** Fields kept in memory only, never written to the device. */
  readonly transientFields?: readonly (keyof T & string)[];
  readonly persistDelayMs?: number;
}

export interface WorkingDraft<T extends DraftValues> {
  /**
   * `loading` until the stored copy and the saved values are known. Edits
   * typed before the stored copy is read end the wait: they are shown at
   * once and win over the stored values when it arrives.
   */
  readonly status: WorkingDraftStatus;
  readonly label: string;
  /** Saved values with the draft applied; undefined while loading or missing. */
  readonly values: T | undefined;
  /**
   * The stored copy, if any, has been read and merged into the draft.
   * `commit` returns `not_ready` until then, even if edits are showing.
   */
  readonly loaded: boolean;
  readonly dirty: boolean;
  readonly dirtyFields: ReadonlySet<string>;
  readonly conflicts: readonly DraftConflict[];
  /** A draft stored by an earlier visit was resumed and still differs. */
  readonly hasStoredDraft: boolean;
  /** False for guest previews and signed-out use: the draft lives in memory. */
  readonly persistent: boolean;
  /** The last write to this device failed; the changes are only in memory. */
  readonly storageFailed: boolean;
  /** The entity is gone (`latest === null`). */
  readonly latestMissing: boolean;
  readonly saving: boolean;
  setField<K extends keyof T & string>(key: K, value: T[K]): void;
  setValues(patch: Partial<T>): void;
  resolveConflict(key: string, choice: 'mine' | 'theirs'): void;
  resolveAllConflicts(choice: 'mine' | 'theirs'): void;
  /**
   * Drop the draft; the form shows the newest saved values. Rejects, with
   * the draft restored, when the stored copy could not be deleted.
   */
  discard(): Promise<void>;
  /** Don't unmount a persistent editor until its latest edit is durable. */
  closeWhenStored(close: () => void): Promise<void>;
  /**
   * Save through `save`. Edits made while it runs stay as a draft rebased
   * on the saved values. A throwing `save` keeps the draft and rethrows.
   */
  commit(save: (values: T, changes: Partial<T>) => Promise<void>): Promise<DraftCommitResult>;
}

/** Mutable per-scope editor state; React re-renders through `bump`. */
interface Held {
  readonly key: string | null;
  readonly storageId: string | null;
  readonly scope: DraftScope | null;
  readonly owner: DraftSession;
  /** Names this scope's draft in storage; never another scope's label. */
  label: string;
  loaded: boolean;
  /** Discarded before the stored copy loaded: the stored copy is dropped, not merged. */
  replaceStored: boolean;
  draft: DraftChangeState;
  acks: DraftAcknowledgements;
  resumed: boolean;
  /** Access to the scope was revoked: the draft is gone and edits are ignored. */
  revoked: boolean;
  storageFailed: boolean;
  /** Snapshot being saved by `commit`. */
  saving: DraftValues | null;
  editSeq: number;
  persistedSeq: number;
  timer: ReturnType<typeof setTimeout> | undefined;
}

type FlushOutcome = 'skipped' | 'stored' | 'refused' | 'failed';

/**
 * Mounted editors, so a sign-out can flush pending keystrokes and see
 * changes that only exist in memory. Each reports whether it still holds
 * changes this device has not stored.
 */
const openDrafts = new Set<() => Promise<boolean>>();

/**
 * Write every open editor's pending changes to the device, then report
 * whether any changes exist only in memory: guest or transient fields, a
 * failed write, or a session that can no longer write.
 */
export async function settleOpenDrafts(): Promise<boolean> {
  const results = await Promise.all([...openDrafts].map((settle) => settle()));
  return results.some(Boolean);
}

/**
 * Storage work per draft row, in order: an editor's load, then its writes,
 * and a later editor's load only after an earlier editor's last write. A
 * remount or scope switch therefore reads what was typed before it.
 */
const rowQueues = new Map<string, Promise<void>>();

function enqueueRowTask<R>(id: string, task: () => Promise<R>): Promise<R> {
  const run = (rowQueues.get(id) ?? Promise.resolve()).then(task);
  const tail = run.then(
    () => undefined,
    () => undefined,
  );
  rowQueues.set(id, tail);
  void tail.then(() => {
    if (rowQueues.get(id) === tail) rowQueues.delete(id);
  });
  return run;
}

/** Memory-only drafts one editor keeps for scopes it switched away from. */
const MAX_KEPT_MEMORY_DRAFTS = 16;

function sameOwner(a: DraftSession, b: DraftSession): boolean {
  return a.accountId === b.accountId && a.sessionId === b.sessionId && a.guest === b.guest;
}

/** Access ended: nothing held in memory may write the draft back or keep showing it. */
function dropRevoked(h: Held): void {
  clearTimeout(h.timer);
  h.timer = undefined;
  h.loaded = true;
  h.revoked = true;
  h.draft = EMPTY_DRAFT_STATE;
  h.acks = {};
  h.resumed = false;
  h.storageFailed = false;
  h.persistedSeq = h.editSeq;
}

/**
 * Read the stored copy into `h` once. Edits typed before it arrives win
 * over the stored fields and are written afterwards.
 */
async function loadStoredDraft(h: Held, id: string, scope: DraftScope): Promise<void> {
  if (h.loaded) return;
  const db = getLocalDb();
  let read: [LocalWorkingDraft | undefined, boolean];
  try {
    read = await db.transaction('r', db.workingDrafts, db.syncMeta, async () => {
      const [row, revoked] = await Promise.all([
        db.workingDrafts.get(id),
        readRevokedDraftScopes(),
      ]);
      return [row, isDraftScopeRevoked(revoked, scope)] as [LocalWorkingDraft | undefined, boolean];
    });
  } catch {
    h.loaded = true;
    return;
  }
  if (h.loaded) return;
  const [row, revoked] = read;
  if (revoked) {
    dropRevoked(h);
    return;
  }
  h.loaded = true;
  const usable = row && row.accountId === h.owner.accountId && !h.replaceStored ? row : undefined;
  if (usable && Object.keys(usable.changes).length > 0) {
    h.draft = {
      changes: { ...usable.changes, ...h.draft.changes },
      base: { ...usable.base, ...h.draft.base },
    };
    h.resumed = true;
  }
}

const NO_FIELDS: ReadonlySet<string> = new Set();
const NO_CONFLICTS: readonly DraftConflict[] = [];

function newHeld(
  key: string | null,
  storageId: string | null,
  scope: DraftScope | null,
  owner: DraftSession,
  label: string,
): Held {
  return {
    key,
    storageId,
    scope,
    owner,
    label,
    // Memory-only drafts have nothing to load.
    loaded: storageId === null,
    replaceStored: false,
    draft: EMPTY_DRAFT_STATE,
    acks: {},
    resumed: false,
    revoked: false,
    storageFailed: false,
    saving: null,
    editSeq: 0,
    persistedSeq: 0,
    timer: undefined,
  };
}

export function useWorkingDraft<T extends DraftValues>(
  options: WorkingDraftOptions<T>,
): WorkingDraft<T> {
  const { scope, latest, label, persistDelayMs = 250 } = options;
  // No editor open: no session, storage or draft is read.
  const session = useDraftSession(scope !== null);
  // Created on this editor's first device write, so an editor that never writes
  // touches no crypto API.
  const writerIdRef = useRef<string | null>(null);
  const [, bump] = useReducer((n: number) => n + 1, 0);

  const storageId =
    scope && session.accountId && !session.guest ? draftScopeKey(session.accountId, scope) : null;
  const key = scope ? (storageId ?? `memory:${JSON.stringify([session.sessionId, scope])}`) : null;

  // A stored draft is reloaded on every return, after the departing
  // editor's queued write, so it never shows content another tab replaced
  // or access revoked meanwhile. A memory-only draft has no other copy:
  // this editor keeps a bounded number of changed ones, for its current
  // login session only, so switching scope and back resumes them.
  const keptMemoryDrafts = useRef(new Map<string, Held>());
  const heldRef = useRef<Held>(newHeld(null, null, null, session, label));
  if (heldRef.current.key !== key) {
    const kept = keptMemoryDrafts.current;
    const leaving = heldRef.current;
    if (
      leaving.key !== null &&
      leaving.storageId === null &&
      Object.keys(leaving.draft.changes).length > 0
    ) {
      kept.delete(leaving.key);
      kept.set(leaving.key, leaving);
      if (kept.size > MAX_KEPT_MEMORY_DRAFTS) kept.delete(kept.keys().next().value as string);
    }
    for (const [keptKey, h] of kept) if (!sameOwner(h.owner, session)) kept.delete(keptKey);
    const resumed = key !== null && storageId === null ? kept.get(key) : undefined;
    if (resumed) kept.delete(resumed.key as string);
    heldRef.current = resumed ?? newHeld(key, storageId, scope, session, label);
  }
  const held = heldRef.current;

  const latestRef = useRef(latest);
  latestRef.current = latest;
  const labelRef = useRef(label);
  labelRef.current = label;
  const transientKey = (options.transientFields ?? []).join('\u0000');
  const transient = useMemo(
    () => new Set(transientKey ? transientKey.split('\u0000') : []),
    [transientKey],
  );
  const transientRef = useRef(transient);
  transientRef.current = transient;
  const delayRef = useRef(persistDelayMs);
  delayRef.current = persistDelayMs;

  // The label follows this scope's values; a departing scope keeps its own.
  useEffect(() => {
    held.label = label;
  }, [held, label]);

  const flush = useCallback((h: Held): Promise<FlushOutcome> => {
    clearTimeout(h.timer);
    h.timer = undefined;
    const { storageId: id, scope: target } = h;
    if (!id || !target) return Promise.resolve('skipped' as const);
    // Queued behind this row's load, so the state is taken when it runs.
    return enqueueRowTask(id, async (): Promise<FlushOutcome> => {
      if (!h.loaded || h.revoked || h.persistedSeq === h.editSeq) return 'skipped';
      const seq = h.editSeq;
      const state = persistableDraftState(h.draft, transientRef.current);
      // A tab that signed out (or into another account) must not write.
      if (!isDraftSessionCurrent(h.owner) || !h.owner.accountId || !h.owner.sessionId) {
        return 'refused';
      }
      // `newClientId` also works without `randomUUID` (plain-HTTP origins).
      writerIdRef.current ??= newClientId();
      const writerId = writerIdRef.current;
      let version: number | null;
      try {
        version = await writeStoredDraft({
          accountId: h.owner.accountId,
          sessionId: h.owner.sessionId,
          writerId,
          scope: target,
          label: h.label,
          state,
        });
      } catch {
        // Keep the in-memory draft; the next edit or sign-out check retries.
        if (!h.storageFailed) {
          h.storageFailed = true;
          bump();
        }
        return 'failed';
      }
      // Refused: access was revoked (the stored row is gone) or the session ended.
      if (version === null) return 'refused';
      h.persistedSeq = Math.max(h.persistedSeq, seq);
      if (h.storageFailed) {
        h.storageFailed = false;
        bump();
      }
      return 'stored';
    });
  }, []);

  const schedule = useCallback(
    (h: Held) => {
      if (!h.storageId) return;
      clearTimeout(h.timer);
      h.timer = setTimeout(() => void flush(h), delayRef.current);
    },
    [flush],
  );

  // Load once, in order with this row's writes, then follow the stored row
  // so other tabs' edits and revocations are adopted.
  useEffect(() => {
    const h = held;
    const { storageId: id, scope: target } = h;
    if (!id || !target) return;
    let active = true;
    let subscription: { unsubscribe(): void } | undefined;
    const follow = () => {
      subscription = liveQuery(async () => {
        const [row, revoked] = await Promise.all([
          getLocalDb().workingDrafts.get(id),
          readRevokedDraftScopes(),
        ]);
        return { row, revoked: isDraftScopeRevoked(revoked, target) };
      }).subscribe({
        next: ({ row, revoked }) => {
          if (!active) return;
          if (revoked) {
            if (!h.revoked) {
              dropRevoked(h);
              bump();
            }
            return;
          }
          if (h.revoked) {
            // Access returned; the deleted draft does not come back.
            h.revoked = false;
            bump();
          }
          if (row?.writerId === writerIdRef.current) return;
          // Local edits not yet written, or a save in flight, are newer intent.
          if (h.editSeq !== h.persistedSeq || h.timer || h.saving) return;
          const usable = row && row.accountId === h.owner.accountId ? row : undefined;
          h.draft = usable ? { changes: usable.changes, base: usable.base } : EMPTY_DRAFT_STATE;
          bump();
        },
      });
    };
    void enqueueRowTask(id, () => loadStoredDraft(h, id, target)).then(() => {
      if (!active) return;
      bump();
      follow();
    });
    return () => {
      active = false;
      subscription?.unsubscribe();
      // Queued after the load, so edits typed before it are merged, not lost.
      if (h.editSeq !== h.persistedSeq) void flush(h);
    };
  }, [held, flush]);

  // Leaving the page must not lose the last keystrokes of the debounce.
  useEffect(() => {
    const onHide = () => {
      if (heldRef.current.timer) void flush(heldRef.current);
    };
    const onVisibility = () => {
      if (document.visibilityState === 'hidden') onHide();
    };
    window.addEventListener('pagehide', onHide);
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      window.removeEventListener('pagehide', onHide);
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, [flush]);

  // Sign-out flushes pending keystrokes and asks about memory-only changes.
  useEffect(() => {
    const h = held;
    if (!h.key) return;
    const settle = async () => {
      await flush(h);
      if (h.revoked) return false;
      const current = latestRef.current;
      const dirty = current
        ? reconcileDraft(current, h.draft, h.acks, h.saving).dirtyFields
        : new Set(Object.keys(h.draft.changes));
      if (dirty.size === 0) return false;
      if (!h.storageId || h.persistedSeq !== h.editSeq) return true;
      return [...dirty].some((field) => transientRef.current.has(field));
    };
    openDrafts.add(settle);
    return () => {
      openDrafts.delete(settle);
    };
  }, [held, flush]);

  const reconciled = useMemo(
    () => (latest ? reconcileDraft(latest, held.draft, held.acks, held.saving) : null),
    [latest, held.draft, held.acks, held.saving],
  );

  const edit = useCallback(
    (patch: DraftValues) => {
      const h = heldRef.current;
      if (!h.key || h.revoked) return;
      let next = h.draft;
      for (const [field, value] of Object.entries(patch)) {
        next = applyDraftEdit(next, latestRef.current, h.acks, field, value);
      }
      h.draft = next;
      h.editSeq += 1;
      bump();
      schedule(h);
    },
    [schedule],
  );

  const resolve = useCallback(
    (keys: readonly string[] | null, choice: 'mine' | 'theirs') => {
      const h = heldRef.current;
      const current = latestRef.current;
      if (!h.key || h.revoked || !current) return;
      const conflicts = reconcileDraft(current, h.draft, h.acks, h.saving).conflicts.filter(
        (conflict) => keys === null || keys.includes(conflict.key),
      );
      if (conflicts.length === 0) return;
      h.draft = conflicts.reduce((state, c) => resolveDraftConflict(state, c, choice), h.draft);
      h.editSeq += 1;
      bump();
      schedule(h);
    },
    [schedule],
  );

  const discard = useCallback(async () => {
    const h = heldRef.current;
    if (!h.key) return;
    const previous = { draft: h.draft, resumed: h.resumed };
    if (!h.loaded) h.replaceStored = true;
    h.draft = EMPTY_DRAFT_STATE;
    h.resumed = false;
    h.editSeq += 1;
    const seq = h.editSeq;
    bump();
    if ((await flush(h)) !== 'failed') return;
    // The stored copy survived, so reopening would bring it back: say so
    // and keep showing it rather than pretend it is gone.
    if (heldRef.current === h && h.editSeq === seq) {
      h.draft = previous.draft;
      h.resumed = previous.resumed;
      h.editSeq += 1;
      bump();
    }
    throw new Error(`Couldn't discard changes to ${labelRef.current} on this device`);
  }, [flush]);

  const commit = useCallback(
    async (save: (values: T, changes: Partial<T>) => Promise<void>) => {
      const h = heldRef.current;
      const before = latestRef.current;
      if (!h.key || !h.loaded || h.revoked || !before || h.saving) return 'not_ready' as const;
      const { values, dirtyFields, conflicts } = reconcileDraft(before, h.draft, h.acks, null);
      if (conflicts.length > 0) return 'blocked_conflicts' as const;
      const changes: DraftValues = {};
      for (const field of dirtyFields) changes[field] = values[field];
      const seq = h.editSeq;
      h.saving = values;
      bump();
      try {
        await save(values, changes as Partial<T>);
      } finally {
        h.saving = null;
        bump();
      }
      const acks: Record<string, { saved: unknown; before: unknown }> = { ...h.acks };
      for (const field of dirtyFields)
        acks[field] = { saved: values[field], before: before[field] };
      h.acks = acks;
      h.draft = rebaseDraftAfterSave(h.draft, values);
      const newer = h.editSeq !== seq && Object.keys(h.draft.changes).length > 0;
      h.resumed = h.resumed && newer;
      h.editSeq += 1;
      bump();
      await flush(h);
      return newer ? ('saved_with_newer_edits' as const) : ('saved' as const);
    },
    [flush],
  );

  // Edits typed before the stored copy arrives are shown immediately; a form
  // must never revert visible keystrokes while it waits on the device.
  const loading =
    held.key !== null && (latest === undefined || (!held.loaded && held.editSeq === 0));
  const dirtyFields =
    reconciled?.dirtyFields ??
    (latest === null ? new Set(Object.keys(held.draft.changes)) : NO_FIELDS);
  const conflicts = reconciled?.conflicts ?? NO_CONFLICTS;
  const dirty = !loading && dirtyFields.size > 0;
  const status: WorkingDraftStatus =
    held.key === null
      ? 'inactive'
      : loading
        ? 'loading'
        : conflicts.length > 0
          ? 'conflict'
          : dirty
            ? 'dirty'
            : 'clean';

  return {
    status,
    label,
    values: loading ? undefined : reconciled?.values,
    loaded: held.key !== null && held.loaded,
    dirty,
    dirtyFields,
    conflicts,
    hasStoredDraft: held.resumed && dirty,
    persistent: held.storageId !== null,
    storageFailed: held.storageFailed && dirty,
    latestMissing: latest === null && held.key !== null,
    saving: held.saving !== null,
    setField: (field, value) => edit({ [field]: value }),
    setValues: (patch) => edit(patch as DraftValues),
    resolveConflict: (field, choice) => resolve([field], choice),
    resolveAllConflicts: (choice) => resolve(null, choice),
    async closeWhenStored(close) {
      if (held.storageId && held.editSeq !== held.persistedSeq) {
        await flush(held);
        if (heldRef.current !== held || held.editSeq !== held.persistedSeq) return;
      }
      close();
    },
    discard,
    commit,
  };
}
