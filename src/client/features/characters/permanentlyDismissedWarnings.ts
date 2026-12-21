import { useCallback, useMemo, useSyncExternalStore } from 'react';

const PREFIX = 'gpc:permanently-dismissed-warnings:';
const CHANGE_EVENT = 'gpc:permanently-dismissed-warnings-change';

function readRaw(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

function parseCodes(raw: string | null): ReadonlySet<string> {
  try {
    const value: unknown = JSON.parse(raw ?? '[]');
    return new Set(
      Array.isArray(value) ? value.filter((code): code is string => typeof code === 'string') : [],
    );
  } catch {
    return new Set();
  }
}

/**
 * Warning codes this user never wants to see again on this device. Kept through
 * sign-out, so keys carry the user as well as the character.
 */
export function usePermanentlyDismissedWarnings(userId: string | null, characterId: string) {
  const key = `${PREFIX}${userId}:${characterId}`;
  const subscribe = useCallback(
    (notify: () => void) => {
      const onStorage = (event: StorageEvent) => {
        if (event.key === null || event.key === key) notify();
      };
      window.addEventListener(CHANGE_EVENT, notify);
      window.addEventListener('storage', onStorage);
      return () => {
        window.removeEventListener(CHANGE_EVENT, notify);
        window.removeEventListener('storage', onStorage);
      };
    },
    [key],
  );
  const raw = useSyncExternalStore(subscribe, () => readRaw(key));
  const codes = useMemo(() => parseCodes(raw), [raw]);

  /** Returns false when this browser cannot store the choice. */
  function setPermanentlyDismissed(code: string, dismissed: boolean): boolean {
    // Re-read: Undo may run long after render, or another tab may have written.
    const next = new Set(parseCodes(readRaw(key)));
    if (dismissed) next.add(code);
    else next.delete(code);
    try {
      if (next.size) localStorage.setItem(key, JSON.stringify([...next]));
      else localStorage.removeItem(key);
    } catch {
      return false;
    }
    window.dispatchEvent(new Event(CHANGE_EVENT));
    return true;
  }

  return { codes, setPermanentlyDismissed };
}
