import { act, renderHook } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { useRangeSelect } from './useRangeSelect.ts';

const ev = (mods: Partial<{ shiftKey: boolean; metaKey: boolean; ctrlKey: boolean }> = {}) => ({
  shiftKey: false,
  metaKey: false,
  ctrlKey: false,
  ...mods,
});

/** A list whose visible rows can change between gestures, like a folded tree. */
function visibleList(initial: string[]) {
  let ids = initial;
  return {
    read: () => ids,
    show: (next: string[]) => {
      ids = next;
    },
  };
}

function setup(initial: string[]) {
  const list = visibleList(initial);
  const hook = renderHook(() => useRangeSelect(list.read));
  return { list, result: hook.result };
}

const selection = (ids: ReadonlySet<string>) => new Set(ids);

describe('useRangeSelect', () => {
  it('plain click replaces selection and moves anchor', () => {
    const { result } = setup(['a', 'b', 'c', 'd']);
    act(() => result.current.handleClick('b', ev()));
    expect([...result.current.selectedIds]).toEqual(['b']);
    act(() => result.current.handleClick('c', ev()));
    expect([...result.current.selectedIds]).toEqual(['c']);
  });

  it('cmd-click toggles without moving anchor', () => {
    const { result } = setup(['a', 'b', 'c', 'd']);
    act(() => result.current.handleClick('a', ev()));
    act(() => result.current.handleClick('c', ev({ metaKey: true })));
    expect(selection(result.current.selectedIds)).toEqual(new Set(['a', 'c']));
    act(() => result.current.handleClick('c', ev({ ctrlKey: true })));
    expect(selection(result.current.selectedIds)).toEqual(new Set(['a']));
    // The anchor stayed on a, so Shift ranges from it.
    act(() => result.current.handleClick('c', ev({ shiftKey: true })));
    expect(selection(result.current.selectedIds)).toEqual(new Set(['a', 'b', 'c']));
  });

  it('shift-click extends selection from the anchor', () => {
    const { result } = setup(['a', 'b', 'c', 'd', 'e']);
    act(() => result.current.handleClick('b', ev()));
    act(() => result.current.handleClick('d', ev({ shiftKey: true })));
    expect(selection(result.current.selectedIds)).toEqual(new Set(['b', 'c', 'd']));
  });

  it('shift-click works backwards (anchor after target)', () => {
    const { result } = setup(['a', 'b', 'c', 'd', 'e']);
    act(() => result.current.handleClick('d', ev()));
    act(() => result.current.handleClick('a', ev({ shiftKey: true })));
    expect(selection(result.current.selectedIds)).toEqual(new Set(['a', 'b', 'c', 'd']));
  });

  it('ranges over only the rows visible when the gesture happens', () => {
    const { list, result } = setup(['a', 'b', 'c', 'd', 'e']);
    act(() => result.current.handleClick('a', ev()));
    // b and d are folded or filtered away; a range never reaches them.
    list.show(['a', 'c', 'e']);
    act(() => result.current.handleClick('e', ev({ shiftKey: true })));
    expect(selection(result.current.selectedIds)).toEqual(new Set(['a', 'c', 'e']));
  });

  it('follows a changed display order such as a new sort', () => {
    const { list, result } = setup(['a', 'b', 'c', 'd']);
    act(() => result.current.handleClick('a', ev()));
    list.show(['d', 'c', 'b', 'a']);
    act(() => result.current.handleClick('c', ev({ shiftKey: true })));
    expect(selection(result.current.selectedIds)).toEqual(new Set(['a', 'b', 'c']));
  });

  it('treats Shift as a plain click when the anchor is hidden', () => {
    const { list, result } = setup(['a', 'b', 'c', 'd']);
    act(() => result.current.handleClick('a', ev()));
    list.show(['b', 'c', 'd']);
    act(() => result.current.handleClick('d', ev({ shiftKey: true })));
    expect([...result.current.selectedIds]).toEqual(['d']);
  });

  it('toggle adds and removes one item and moves the anchor', () => {
    const { result } = setup(['a', 'b', 'c', 'd', 'e']);
    act(() => result.current.toggle('b', { shiftKey: false }));
    act(() => result.current.toggle('d', { shiftKey: false }));
    expect(selection(result.current.selectedIds)).toEqual(new Set(['b', 'd']));
    act(() => result.current.toggle('b', { shiftKey: false }));
    expect([...result.current.selectedIds]).toEqual(['d']);
    // The anchor moved to b (now unselected): a Shift toggle contracts.
    act(() => result.current.toggle('d', { shiftKey: true }));
    expect(result.current.count).toBe(0);
  });

  it('Shift toggle extends from a selected anchor and keeps the anchor', () => {
    const { result } = setup(['a', 'b', 'c', 'd', 'e']);
    act(() => result.current.toggle('b', { shiftKey: false }));
    act(() => result.current.toggle('d', { shiftKey: true }));
    expect(selection(result.current.selectedIds)).toEqual(new Set(['b', 'c', 'd']));
    act(() => result.current.toggle('a', { shiftKey: true }));
    expect(selection(result.current.selectedIds)).toEqual(new Set(['a', 'b', 'c', 'd']));
  });

  it('Shift toggle without an anchor toggles just that item', () => {
    const { result } = setup(['a', 'b', 'c']);
    act(() => result.current.toggle('c', { shiftKey: true }));
    expect([...result.current.selectedIds]).toEqual(['c']);
    // Shift on the anchor itself toggles it rather than ranging over nothing.
    act(() => result.current.toggle('c', { shiftKey: true }));
    expect(result.current.count).toBe(0);
  });

  it('retainVisible drops hidden selections and a hidden anchor', () => {
    const { list, result } = setup(['a', 'b', 'c', 'd']);
    act(() => result.current.handleClick('b', ev()));
    act(() => result.current.handleClick('d', ev({ shiftKey: true })));
    list.show(['a', 'c', 'd']);
    act(() => result.current.retainVisible());
    expect(selection(result.current.selectedIds)).toEqual(new Set(['c', 'd']));
    // The anchor b is gone; reappearing does not restore it.
    list.show(['a', 'b', 'c', 'd']);
    act(() => result.current.handleClick('a', ev({ shiftKey: true })));
    expect([...result.current.selectedIds]).toEqual(['a']);
  });

  it('retainVisible keeps the same selection object when nothing is hidden', () => {
    const { result } = setup(['a', 'b']);
    act(() => result.current.handleClick('a', ev()));
    const before = result.current.selectedIds;
    act(() => result.current.retainVisible());
    expect(result.current.selectedIds).toBe(before);
  });

  it('clear empties selection and resets anchor', () => {
    const { result } = setup(['a', 'b', 'c']);
    act(() => result.current.handleClick('b', ev()));
    act(() => result.current.clear());
    expect(result.current.count).toBe(0);
    act(() => result.current.handleClick('c', ev({ shiftKey: true })));
    expect([...result.current.selectedIds]).toEqual(['c']);
  });

  it('ignores ids that are not visible', () => {
    const { result } = setup(['a', 'b']);
    act(() => result.current.handleClick('z', ev()));
    act(() => result.current.toggle('z', { shiftKey: false }));
    expect(result.current.count).toBe(0);
  });
});
