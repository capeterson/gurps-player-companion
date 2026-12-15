import { useCallback, useEffect, useRef, useState } from 'react';
import { useLocation } from 'react-router-dom';

/** Header-style `<details>` menus currently mounted; at most one is open. */
const menus = new Set<HTMLDetailsElement>();

function closeMenu(menu: HTMLDetailsElement, restoreFocus: boolean) {
  if (!menu.open) return;
  menu.open = false;
  if (restoreFocus) menu.querySelector<HTMLElement>(':scope > summary')?.focus();
}

/**
 * Shared behavior for a `<details>` dropdown menu: opening one closes the
 * others, a press or focus outside closes it, Escape closes it and returns
 * focus to its trigger, and any navigation closes it.
 *
 * `ref` is a callback ref: the menu may mount after the owning component
 * (for example inside a header slot rendered by a page) or remount when the
 * layout changes, and its listeners must follow the element that is mounted.
 */
export function useDropdownMenu() {
  const element = useRef<HTMLDetailsElement | null>(null);
  const [menu, setMenu] = useState<HTMLDetailsElement | null>(null);
  const { key } = useLocation();

  const ref = useCallback((node: HTMLDetailsElement | null) => {
    element.current = node;
    setMenu(node);
  }, []);

  useEffect(() => {
    void key;
    if (element.current) closeMenu(element.current, false);
  }, [key]);

  useEffect(() => {
    if (!menu) return;
    const current = menu;
    menus.add(current);
    function onToggle() {
      if (!current.open) return;
      for (const other of menus) if (other !== current) closeMenu(other, false);
    }
    function onOutside(event: Event) {
      if (current.open && !current.contains(event.target as Node | null)) {
        closeMenu(current, false);
      }
    }
    function onKeyDown(event: KeyboardEvent) {
      if (event.key !== 'Escape' || !current.open) return;
      closeMenu(current, current.contains(document.activeElement));
    }
    current.addEventListener('toggle', onToggle);
    document.addEventListener('pointerdown', onOutside);
    document.addEventListener('focusin', onOutside);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      menus.delete(current);
      current.removeEventListener('toggle', onToggle);
      document.removeEventListener('pointerdown', onOutside);
      document.removeEventListener('focusin', onOutside);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [menu]);

  /** Close the menu, optionally returning focus to its trigger. */
  const close = useCallback((restoreFocus = false) => {
    if (element.current) closeMenu(element.current, restoreFocus);
  }, []);

  return { ref, close };
}
