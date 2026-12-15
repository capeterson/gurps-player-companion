/**
 * Generic range selection over the rows a user can currently see.
 *
 *   Plain click       → replace the selection with just this item, and
 *                       set the anchor to it.
 *   Cmd/Ctrl-click    → toggle this item without moving the anchor.
 *   Shift-click       → select every visible item between the anchor and
 *                       the clicked item (inclusive). If the anchor is not
 *                       visible, treat as a plain click.
 *
 * `toggle` is the per-item checkbox: it toggles one item and moves the
 * anchor to it, and with Shift applies the same range as Shift-click.
 *
 * `visibleIds` is read when the user acts, so ranges follow the displayed
 * order after sorting, filtering, folding or grouping, and never reach rows
 * the user cannot see. `retainVisible` drops selected items (and the anchor)
 * that are no longer visible.
 */

import { useCallback, useRef, useState } from 'react';

export type RangeSelectClickEvent = Pick<
  React.MouseEvent | KeyboardEvent,
  'shiftKey' | 'metaKey' | 'ctrlKey'
>;

export interface UseRangeSelectReturn {
  readonly selectedIds: ReadonlySet<string>;
  readonly count: number;
  isSelected(id: string): boolean;
  handleClick(id: string, event: RangeSelectClickEvent): void;
  toggle(id: string, event: Pick<RangeSelectClickEvent, 'shiftKey'>): void;
  retainVisible(): void;
  clear(): void;
  replace(ids: Iterable<string>): void;
}

/** The anchor-to-target range applied to `prev`; null when either end is hidden. */
function applyRange(
  prev: ReadonlySet<string>,
  ids: readonly string[],
  anchor: string | null,
  target: string,
): Set<string> | null {
  if (!anchor) return null;
  const anchorIdx = ids.indexOf(anchor);
  const targetIdx = ids.indexOf(target);
  if (anchorIdx < 0 || targetIdx < 0) return null;
  const [from, to] = anchorIdx < targetIdx ? [anchorIdx, targetIdx] : [targetIdx, anchorIdx];
  // If the anchor is currently selected, the range EXTENDS the selection;
  // otherwise it CONTRACTS it. Matches Finder/Files-app intuition.
  const extending = prev.has(anchor);
  const next = new Set(prev);
  for (const id of ids.slice(from, to + 1)) {
    if (extending) next.add(id);
    else next.delete(id);
  }
  return next;
}

function toggled(prev: ReadonlySet<string>, id: string): Set<string> {
  const next = new Set(prev);
  if (next.has(id)) next.delete(id);
  else next.add(id);
  return next;
}

export function useRangeSelect(visibleIds: () => readonly string[]): UseRangeSelectReturn {
  const [selected, setSelected] = useState<ReadonlySet<string>>(() => new Set());
  const anchorRef = useRef<string | null>(null);

  const handleClick = useCallback(
    (id: string, event: RangeSelectClickEvent) => {
      const ids = visibleIds();
      if (!ids.includes(id)) return;
      const anchor = anchorRef.current;
      if (event.shiftKey && anchor && ids.includes(anchor)) {
        setSelected((prev) => applyRange(prev, ids, anchor, id) ?? prev);
        return;
      }
      if (event.metaKey || event.ctrlKey) {
        setSelected((prev) => toggled(prev, id));
        return;
      }
      anchorRef.current = id;
      setSelected(new Set([id]));
    },
    [visibleIds],
  );

  const toggle = useCallback(
    (id: string, event: Pick<RangeSelectClickEvent, 'shiftKey'>) => {
      const ids = visibleIds();
      if (!ids.includes(id)) return;
      const anchor = anchorRef.current;
      if (event.shiftKey && anchor && anchor !== id && ids.includes(anchor)) {
        setSelected((prev) => applyRange(prev, ids, anchor, id) ?? prev);
        return;
      }
      anchorRef.current = id;
      setSelected((prev) => toggled(prev, id));
    },
    [visibleIds],
  );

  const retainVisible = useCallback(() => {
    const visible = new Set(visibleIds());
    if (anchorRef.current && !visible.has(anchorRef.current)) anchorRef.current = null;
    setSelected((prev) => {
      const kept = [...prev].filter((id) => visible.has(id));
      return kept.length === prev.size ? prev : new Set(kept);
    });
  }, [visibleIds]);

  const clear = useCallback(() => {
    setSelected(new Set());
    anchorRef.current = null;
  }, []);

  const replace = useCallback((ids: Iterable<string>) => {
    setSelected(new Set(ids));
  }, []);

  const isSelected = useCallback((id: string) => selected.has(id), [selected]);

  return {
    selectedIds: selected,
    isSelected,
    handleClick,
    toggle,
    retainVisible,
    clear,
    replace,
    count: selected.size,
  };
}
