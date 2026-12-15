/**
 * Surfaces "a new version of the app is available" as a persistent
 * toast with a Reload action.
 *
 * Why this exists: `registerSwLifecycle` has always dispatched
 * `gpc:sw-update-ready` with a `reload()` callback, and nothing
 * listened — the callback was dropped on the floor. Combined with a
 * SPA router that never triggers a navigation (and so never triggers
 * the browser's own SW update check), a tab left open for days ran
 * stale JS with no way to find out. The detection half lives in
 * `src/sw/registerSW.ts`; this is the telling-the-user half.
 *
 * Renders nothing. Must be mounted inside `<ToastProvider>`.
 */

import { useEffect } from 'react';
import {
  dismissPendingSwUpdate,
  getPendingSwUpdate,
  getRequiredClientUpdate,
  swEvents,
} from '../../sw/registerSW.ts';
import { useToasts } from '../lib/toast.tsx';

/** Stable id so a repeated announcement updates in place, never stacks. */
const TOAST_ID = 'sw-update-ready';
const OPTIONAL_MESSAGE = 'A new version of the app is available.';
/** The running build can no longer sync; queued edits wait for the reload. */
const REQUIRED_MESSAGE =
  'This version of the app needs to update before it can sync. Reload when you’re ready — your edits stay queued.';

export function SwUpdatePrompt() {
  const toasts = useToasts();

  useEffect(() => {
    const announce = (reload: () => void, required: boolean) => {
      // A required update is never downgraded by a later optional one.
      const mustUpdate = required || getRequiredClientUpdate() !== null;
      toasts.push(mustUpdate ? REQUIRED_MESSAGE : OPTIONAL_MESSAGE, {
        kind: 'info',
        // The update doesn't stop being true after 3.5 seconds, and a
        // reload is disruptive enough that it must stay the user's
        // call -- so: persistent, dismissible, never automatic.
        persistent: true,
        id: TOAST_ID,
        action: { label: 'Reload', onClick: reload },
        // Dismissing means "not now", not "stop looking". Without
        // this the module-level latch stays set and every later
        // poll/focus/online check short-circuits, so the tab would
        // never learn about any future release either.
        onDismiss: () => dismissPendingSwUpdate(),
      });
    };

    // An update discovered during startup (before React mounted) is
    // latched rather than lost.
    const already = getPendingSwUpdate();
    if (already) announce(already, getRequiredClientUpdate() === already);

    const onUpdateReady = (event: Event) => {
      const detail = (event as CustomEvent<{ reload?: () => void; required?: boolean }>).detail;
      if (typeof detail?.reload === 'function') announce(detail.reload, detail.required === true);
    };

    window.addEventListener(swEvents.UPDATE_READY, onUpdateReady);
    return () => {
      window.removeEventListener(swEvents.UPDATE_READY, onUpdateReady);
    };
  }, [toasts]);

  return null;
}
