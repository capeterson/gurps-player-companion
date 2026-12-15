import { describe, expect, it } from 'vitest';
import {
  type DraftChangeState,
  EMPTY_DRAFT_STATE,
  applyDraftEdit,
  draftValuesEqual,
  persistableDraftState,
  rebaseDraftAfterSave,
  reconcileDraft,
  resolveDraftConflict,
} from './draftValues.ts';

const saved = { title: 'Harbor', body: 'Fog rolls in', tags: ['coast'] };

function edit(state: DraftChangeState, key: string, value: unknown, latest = saved) {
  return applyDraftEdit(state, latest, {}, key, value);
}

describe('draftValuesEqual', () => {
  it('compares nested plain data structurally and treats absent and undefined keys alike', () => {
    expect(draftValuesEqual({ a: [1, { b: 'x' }] }, { a: [1, { b: 'x' }] })).toBe(true);
    expect(draftValuesEqual({ a: 1, b: undefined }, { a: 1 })).toBe(true);
    expect(draftValuesEqual(['a'], ['a', 'b'])).toBe(false);
    expect(draftValuesEqual(1, '1')).toBe(false);
    expect(draftValuesEqual(Number.NaN, Number.NaN)).toBe(true);
    expect(draftValuesEqual(null, {})).toBe(false);
  });
});

describe('reconcileDraft', () => {
  it('editing back to the saved value leaves nothing dirty', () => {
    const changed = edit(EMPTY_DRAFT_STATE, 'title', 'Harbour');
    expect(reconcileDraft(saved, changed).dirtyFields).toEqual(new Set(['title']));
    const reverted = edit(changed, 'title', 'Harbor');
    expect(reverted).toEqual(EMPTY_DRAFT_STATE);
    expect(reconcileDraft(saved, reverted).dirtyFields.size).toBe(0);
  });

  it('auto-merges upstream changes to fields the draft did not touch', () => {
    const state = edit(EMPTY_DRAFT_STATE, 'title', 'Harbour');
    const upstream = { ...saved, body: 'The tide turns' };
    const result = reconcileDraft(upstream, state);
    expect(result.values).toEqual({ ...upstream, title: 'Harbour' });
    expect(result.conflicts).toEqual([]);
  });

  it('reports an overlapping upstream change as a conflict with base, mine and theirs', () => {
    const state = edit(EMPTY_DRAFT_STATE, 'body', 'Mine');
    const result = reconcileDraft({ ...saved, body: 'Theirs' }, state);
    expect(result.conflicts).toEqual([
      { key: 'body', base: 'Fog rolls in', mine: 'Mine', theirs: 'Theirs' },
    ]);
    // The form keeps showing the user's words while they review.
    expect(result.values.body).toBe('Mine');
  });

  it('is not a conflict when upstream arrives at the same value as the draft', () => {
    const state = edit(EMPTY_DRAFT_STATE, 'body', 'Same');
    const result = reconcileDraft({ ...saved, body: 'Same' }, state);
    expect(result.conflicts).toEqual([]);
    expect(result.dirtyFields.size).toBe(0);
  });

  it('treats a changed field with an unknown base as needing review', () => {
    const state: DraftChangeState = { changes: { body: 'Mine' }, base: {} };
    expect(reconcileDraft(saved, state).conflicts.map((c) => c.key)).toEqual(['body']);
  });

  it('does not report the in-flight save landing locally as an upstream change', () => {
    let state = edit(EMPTY_DRAFT_STATE, 'body', 'Saved text');
    const inFlight = reconcileDraft(saved, state).values;
    // A newer edit typed while the save is in flight.
    state = edit(state, 'body', 'Newer text');
    const landed = { ...saved, body: 'Saved text' };
    expect(reconcileDraft(landed, state, {}, inFlight).conflicts).toEqual([]);
  });
});

describe('after a save', () => {
  it('drops saved fields and rebases newer edits onto the saved value', () => {
    let state = edit(EMPTY_DRAFT_STATE, 'title', 'Harbour');
    state = edit(state, 'body', 'First');
    const snapshot = reconcileDraft(saved, state).values;
    state = edit(state, 'body', 'Second');
    const rebased = rebaseDraftAfterSave(state, snapshot);
    expect(rebased).toEqual({ changes: { body: 'Second' }, base: { body: 'First' } });
    // Once the saved values arrive the newer edit is a clean, non-conflicting change.
    const result = reconcileDraft({ ...snapshot }, rebased);
    expect(result.conflicts).toEqual([]);
    expect(result.dirtyFields).toEqual(new Set(['body']));
  });

  it('shows the saved value while a lagging refetch still has the old one', () => {
    const acks = { title: { saved: 'Harbour', before: 'Harbor' } };
    expect(reconcileDraft(saved, EMPTY_DRAFT_STATE, acks).values.title).toBe('Harbour');
    // Someone else changed it afterwards: their value wins over the stale acknowledgement.
    expect(reconcileDraft({ ...saved, title: 'Bay' }, EMPTY_DRAFT_STATE, acks).values.title).toBe(
      'Bay',
    );
  });
});

describe('conflict resolution', () => {
  const state = edit(EMPTY_DRAFT_STATE, 'body', 'Mine');
  const upstream = { ...saved, body: 'Theirs' };
  const [conflict] = reconcileDraft(upstream, state).conflicts;

  it('keeping mine acknowledges the current value so the field saves cleanly', () => {
    if (!conflict) throw new Error('expected conflict');
    const kept = resolveDraftConflict(state, conflict, 'mine');
    const result = reconcileDraft(upstream, kept);
    expect(result.conflicts).toEqual([]);
    expect(result.values.body).toBe('Mine');
    // A further upstream change is a new conflict.
    expect(reconcileDraft({ ...saved, body: 'Third' }, kept).conflicts).toHaveLength(1);
  });

  it('using current drops the draft value', () => {
    if (!conflict) throw new Error('expected conflict');
    const taken = resolveDraftConflict(state, conflict, 'theirs');
    expect(reconcileDraft(upstream, taken)).toMatchObject({ values: upstream, conflicts: [] });
  });
});

it('persistableDraftState omits transient fields', () => {
  let state = edit(EMPTY_DRAFT_STATE, 'title', 'Harbour');
  state = edit(state, 'body', 'secret');
  expect(persistableDraftState(state, new Set(['body']))).toEqual({
    changes: { title: 'Harbour' },
    base: { title: 'Harbor' },
  });
});
