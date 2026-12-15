import { type RefObject, useEffect, useLayoutEffect, useRef } from 'react';
import { useLocation, useNavigationType } from 'react-router-dom';

const STORAGE_KEY = 'sunbolt.scrollPositions.v1';
const MAX_SAVED_POSITIONS = 50;
/** How long Back keeps waiting for a lazily rendered page to grow tall enough. */
const RESTORE_TIMEOUT_MS = 3_000;
const USER_SCROLL_EVENTS = ['wheel', 'touchstart', 'keydown', 'pointerdown'] as const;

function readPositions(): Map<string, number> {
  try {
    const parsed: unknown = JSON.parse(sessionStorage.getItem(STORAGE_KEY) ?? '[]');
    if (!Array.isArray(parsed)) return new Map();
    return new Map(
      parsed.filter(
        (entry): entry is [string, number] =>
          Array.isArray(entry) && typeof entry[0] === 'string' && Number.isFinite(entry[1]),
      ),
    );
  } catch {
    return new Map();
  }
}

function writePositions(positions: Map<string, number>) {
  try {
    sessionStorage.setItem(STORAGE_KEY, JSON.stringify([...positions].slice(-MAX_SAVED_POSITIONS)));
  } catch {
    // Scroll memory is a convenience; an unavailable store only loses it.
  }
}

/** Repeat until the page is tall enough to reach `y`, the user scrolls, or time runs out. */
function restoreScroll(y: number): () => void {
  const started = performance.now();
  let frame = 0;
  const stop = () => {
    cancelAnimationFrame(frame);
    for (const type of USER_SCROLL_EVENTS) window.removeEventListener(type, stop);
  };
  const attempt = () => {
    window.scrollTo(0, y);
    if (Math.abs(window.scrollY - y) <= 1 || performance.now() - started > RESTORE_TIMEOUT_MS) {
      stop();
      return;
    }
    frame = requestAnimationFrame(attempt);
  };
  for (const type of USER_SCROLL_EVENTS) window.addEventListener(type, stop, { passive: true });
  attempt();
  return stop;
}

/** Focus keeps its place on an autofocused field or a control that survived the navigation. */
function shouldMoveFocus(main: HTMLElement) {
  const active = document.activeElement;
  return !active || active === document.body || active === main || !main.contains(active);
}

/** Focus the page's heading once it renders, falling back to the main landmark. */
function focusPage(main: HTMLElement): () => void {
  let frame = 0;
  const started = performance.now();
  main.focus({ preventScroll: true });
  const findHeading = () => {
    if (document.activeElement !== main) return;
    const heading = main.querySelector<HTMLElement>('h1');
    if (heading) {
      if (!heading.hasAttribute('tabindex')) heading.tabIndex = -1;
      heading.focus({ preventScroll: true });
      return;
    }
    if (performance.now() - started < RESTORE_TIMEOUT_MS)
      frame = requestAnimationFrame(findHeading);
  };
  findHeading();
  return () => cancelAnimationFrame(frame);
}

/**
 * SPA page changes behave like page loads: a new page starts at the top with
 * focus on its heading, Back and Forward restore the earlier scroll position,
 * and deep links, open modals and same-page changes (filters, anchors) keep
 * their own scroll and focus.
 */
export function useRouteFocusAndScroll(mainRef: RefObject<HTMLElement | null>) {
  const location = useLocation();
  const navigationType = useNavigationType();
  const positions = useRef<Map<string, number> | null>(null);
  const current = useRef<{ key: string; pathname: string } | null>(null);
  const previous = useRef<{ key: string; pathname: string } | null>(null);
  const lastScrollY = useRef(0);

  useEffect(() => {
    const prior = window.history.scrollRestoration;
    window.history.scrollRestoration = 'manual';
    lastScrollY.current = window.scrollY;
    const onScroll = () => {
      lastScrollY.current = window.scrollY;
    };
    const persist = () => {
      if (!current.current || !positions.current) return;
      positions.current.set(current.current.key, lastScrollY.current);
      writePositions(positions.current);
    };
    window.addEventListener('scroll', onScroll, { passive: true });
    window.addEventListener('pagehide', persist);
    return () => {
      persist();
      window.removeEventListener('scroll', onScroll);
      window.removeEventListener('pagehide', persist);
      window.history.scrollRestoration = prior;
    };
  }, []);

  // A layout effect runs before the browser clamps the old position to the new page height.
  useLayoutEffect(() => {
    positions.current ??= readPositions();
    const saved = positions.current;
    // A repeated run for the same entry (React StrictMode) reapplies its navigation.
    if (current.current?.key !== location.key) {
      if (current.current) {
        saved.delete(current.current.key);
        saved.set(current.current.key, lastScrollY.current);
        writePositions(saved);
      }
      previous.current = current.current;
      current.current = { key: location.key, pathname: location.pathname };
    }
    const prior = previous.current;
    const initial = prior === null;
    if (prior && prior.pathname === location.pathname) return;
    if (document.querySelector('dialog[open]')) return;

    const cleanups: Array<() => void> = [];
    const savedY = saved.get(location.key);
    if (navigationType === 'POP' && savedY !== undefined && !(initial && location.hash)) {
      cleanups.push(restoreScroll(savedY));
    } else if (prior && !location.hash) {
      window.scrollTo(0, 0);
      lastScrollY.current = 0;
    }
    const main = mainRef.current;
    if (prior && !location.hash && main && shouldMoveFocus(main)) {
      cleanups.push(focusPage(main));
    }
    return () => {
      for (const cleanup of cleanups) cleanup();
    };
  }, [location.key, location.pathname, location.hash, navigationType, mainRef]);
}
