import { describe, expect, it } from 'bun:test';
import { workingDraftState, workingDraftValues } from './workingDraft.ts';

describe('workingDraftValues', () => {
  it('accepts incomplete form input, undefined values and nested raw data', () => {
    const when = new Date(Number.NaN);
    const values = {
      title: '',
      count: Number.NaN,
      limit: Number.POSITIVE_INFINITY,
      enabled: false,
      characterId: null,
      note: undefined,
      when,
      ids: ['a', undefined, null],
      effects: [{ kind: 'dr', locations: ['torso'], amount: { base: 2, extra: [] } }],
      nullPrototype: Object.assign(Object.create(null), { a: 1 }),
    };
    const parsed = workingDraftValues.parse(values);
    expect(parsed.title).toBe('');
    expect(parsed.count).toBeNaN();
    expect(parsed.limit).toBe(Number.POSITIVE_INFINITY);
    expect(Object.hasOwn(parsed, 'note')).toBe(true);
    expect(parsed.when).toBe(when);
    expect(parsed.ids).toEqual(['a', undefined, null]);
    expect(parsed.effects).toEqual(values.effects);
  });

  it('accepts sparse arrays', () => {
    // biome-ignore lint/suspicious/noSparseArray: the hole is the case under test.
    expect(workingDraftValues.safeParse({ ids: ['a', , 'c'] }).success).toBe(true);
  });

  it.each([
    ['a function', () => 1],
    ['a symbol', Symbol('x')],
    ['a bigint', 1n],
    ['a Map', new Map()],
    ['a Set', new Set([1])],
    ['a class instance', new (class Field {})()],
    ['a nested function', { effects: [{ run: () => 1 }] }],
  ])('rejects %s', (_label, value) => {
    expect(workingDraftValues.safeParse({ field: value }).success).toBe(false);
  });

  it('rejects a non-object map', () => {
    expect(workingDraftValues.safeParse(['body']).success).toBe(false);
    expect(workingDraftValues.safeParse(null).success).toBe(false);
  });
});

describe('workingDraftState', () => {
  it('requires both changes and base maps', () => {
    expect(workingDraftState.safeParse({ changes: { body: 'x' }, base: {} }).success).toBe(true);
    expect(workingDraftState.safeParse({ changes: { body: 'x' } }).success).toBe(false);
    expect(workingDraftState.safeParse({ changes: 'x', base: {} }).success).toBe(false);
  });
});
