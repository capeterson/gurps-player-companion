/**
 * Pure merge rules for explicit-save working drafts.
 *
 * A draft stores only the top-level fields that differ from the saved
 * values (`changes`) plus the saved value each field had when it diverged
 * (`base`; a missing key means the base is unknown). The working form values
 * are always derived from the newest saved values, so upstream changes to
 * fields the draft did not touch merge automatically. A changed field whose
 * saved value moved since the draft diverged is a conflict the user reviews.
 */

export type DraftValues = Record<string, unknown>;

export interface DraftConflict {
  readonly key: string;
  /** Saved value when the draft diverged; undefined when unknown. */
  readonly base: unknown;
  readonly mine: unknown;
  readonly theirs: unknown;
}

export interface DraftChangeState {
  readonly changes: DraftValues;
  readonly base: DraftValues;
}

/**
 * A saved commit whose result the latest values may not show yet (a REST
 * refetch lags the save). While `latest[key]` still equals `before`, the
 * saved value is displayed instead.
 */
export type DraftAcknowledgements = Readonly<
  Record<string, { readonly saved: unknown; readonly before: unknown }>
>;

export interface ReconciledDraft<T extends DraftValues> {
  readonly values: T;
  readonly dirtyFields: ReadonlySet<string>;
  readonly conflicts: readonly DraftConflict[];
}

export const EMPTY_DRAFT_STATE: DraftChangeState = { changes: {}, base: {} };

/** Structural equality for plain, structured-cloneable form data. */
export function draftValuesEqual(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  if (a === null || b === null || typeof a !== 'object' || typeof b !== 'object') return false;
  if (a instanceof Date || b instanceof Date) {
    return a instanceof Date && b instanceof Date && a.getTime() === b.getTime();
  }
  if (Array.isArray(a) || Array.isArray(b)) {
    if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false;
    return a.every((item, index) => draftValuesEqual(item, b[index]));
  }
  const left = a as Record<string, unknown>;
  const right = b as Record<string, unknown>;
  const keys = new Set([...Object.keys(left), ...Object.keys(right)]);
  for (const key of keys) {
    if (!draftValuesEqual(left[key], right[key])) return false;
  }
  return true;
}

/**
 * The saved value the draft is compared against for one field: a pending
 * acknowledgement until the latest values move off their pre-save value.
 */
function effectiveSaved(latest: DraftValues, acks: DraftAcknowledgements, key: string): unknown {
  const ack = acks[key];
  const lagging =
    ack !== undefined &&
    !draftValuesEqual(latest[key], ack.saved) &&
    draftValuesEqual(latest[key], ack.before);
  return lagging ? ack.saved : latest[key];
}

/**
 * Derive the working values, dirty fields and conflicts.
 *
 * `inFlight` is the snapshot currently being saved: a latest value equal to
 * it is the save landing locally, not an upstream change.
 */
export function reconcileDraft<T extends DraftValues>(
  latest: T,
  state: DraftChangeState,
  acks: DraftAcknowledgements = {},
  inFlight: DraftValues | null = null,
): ReconciledDraft<T> {
  const values: DraftValues = { ...latest };
  for (const key of Object.keys(acks)) values[key] = effectiveSaved(latest, acks, key);
  const dirtyFields = new Set<string>();
  const conflicts: DraftConflict[] = [];
  for (const [key, mine] of Object.entries(state.changes)) {
    const theirs = effectiveSaved(latest, acks, key);
    if (draftValuesEqual(mine, theirs)) continue;
    dirtyFields.add(key);
    values[key] = mine;
    const baseKnown = Object.hasOwn(state.base, key);
    const unchangedUpstream = baseKnown && draftValuesEqual(state.base[key], theirs);
    const ownSaveLanding =
      inFlight !== null &&
      Object.hasOwn(inFlight, key) &&
      draftValuesEqual(inFlight[key], latest[key]);
    if (!unchangedUpstream && !ownSaveLanding) {
      conflicts.push({ key, base: baseKnown ? state.base[key] : undefined, mine, theirs });
    }
  }
  return { values: values as T, dirtyFields, conflicts };
}

/** Record one field edit; editing back to the saved value removes it. */
export function applyDraftEdit(
  state: DraftChangeState,
  latest: DraftValues | null | undefined,
  acks: DraftAcknowledgements,
  key: string,
  value: unknown,
): DraftChangeState {
  const changes = { ...state.changes };
  const base = { ...state.base };
  if (latest && draftValuesEqual(value, effectiveSaved(latest, acks, key))) {
    delete changes[key];
    delete base[key];
    return { changes, base };
  }
  changes[key] = value;
  // Keep the original divergence point so a later upstream change is seen.
  if (!Object.hasOwn(base, key) && latest) base[key] = effectiveSaved(latest, acks, key);
  return { changes, base };
}

/** Accept the saved value (`theirs`) or keep the draft value (`mine`). */
export function resolveDraftConflict(
  state: DraftChangeState,
  conflict: DraftConflict,
  choice: 'mine' | 'theirs',
): DraftChangeState {
  const changes = { ...state.changes };
  const base = { ...state.base };
  if (choice === 'theirs') {
    delete changes[conflict.key];
    delete base[conflict.key];
  } else {
    base[conflict.key] = conflict.theirs;
  }
  return { changes, base };
}

/**
 * After `saved` was durably saved, drop the fields it covered and rebase
 * fields edited again while the save was in flight onto the saved value.
 */
export function rebaseDraftAfterSave(
  state: DraftChangeState,
  saved: DraftValues,
): DraftChangeState {
  const changes: DraftValues = {};
  const base: DraftValues = {};
  for (const [key, value] of Object.entries(state.changes)) {
    if (Object.hasOwn(saved, key) && draftValuesEqual(value, saved[key])) continue;
    changes[key] = value;
    if (Object.hasOwn(saved, key)) base[key] = saved[key];
    else if (Object.hasOwn(state.base, key)) base[key] = state.base[key];
  }
  return { changes, base };
}

/** Copy only the persisted (non-transient) fields of a change state. */
export function persistableDraftState(
  state: DraftChangeState,
  transientFields: ReadonlySet<string>,
): DraftChangeState {
  if (transientFields.size === 0) return state;
  const changes: DraftValues = {};
  const base: DraftValues = {};
  for (const [key, value] of Object.entries(state.changes)) {
    if (transientFields.has(key)) continue;
    changes[key] = value;
    if (Object.hasOwn(state.base, key)) base[key] = state.base[key];
  }
  return { changes, base };
}
