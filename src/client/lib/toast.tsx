/**
 * Tiny toast system shared across the app.
 *
 * Per AGENTS.md rule 2: "A rollback is a UX event, not a silent state
 * change."  Whenever the client undoes a typed value, we MUST surface a
 * toast that names the field and the underlying reason.  This is the
 * messenger half of that rule (the field-flash is in `theme.css`).
 */

import {
  type ReactNode,
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { createPortal } from 'react-dom';

export type ToastKind = 'error' | 'info' | 'success';

/**
 * An inline button on the toast.  A toast that tells the user something
 * is available ("a new version is ready") needs to let them act on it
 * without hunting for the equivalent control elsewhere.
 */
export interface ToastAction {
  label: string;
  onClick(): void;
  /** Default true -- most actions replace the toast that offered them. */
  dismissOnClick?: boolean;
}

export interface Toast {
  id: string;
  kind: ToastKind;
  message: string;
  action?: ToastAction | undefined;
}

export interface ToastPushOpts {
  kind?: ToastKind;
  durationMs?: number;
  /**
   * When true, the toast does not auto-dismiss -- it remains until the
   * user clicks ✕ or `dismiss(id)` is called explicitly.  Used for
   * sync rejections per issue #12: failed-to-sync toasts must persist
   * so the user can't miss them.  Caller may pass an explicit `id` so
   * dedup against a saved Dexie record (rejectionToasts) is possible.
   */
  persistent?: boolean;
  /** Caller-provided id; if omitted a fresh one is generated. */
  id?: string;
  /**
   * Called when the toast leaves the screen (✕ or an explicit
   * `dismiss(id)`).  Persistent sync-rejection toasts use it to record
   * the acknowledgement in Dexie -- without it, "dismissed" only ever
   * meant "removed from React state", so every reload replayed every
   * rejection the user had already read.
   */
  onDismiss?(id: string): void;
  /** Inline button rendered before the ✕. */
  action?: ToastAction | undefined;
}

export interface ToastApi {
  push(message: string, opts?: ToastPushOpts): string;
  dismiss(id: string): void;
}

const HOVER = 1;
const FOCUS = 2;
type HoldSource = typeof HOVER | typeof FOCUS;

interface ToastTimer {
  handle: ReturnType<typeof setTimeout> | null;
  deadline: number;
  remaining: number;
  /** Bitmask of HOVER/FOCUS holding the countdown. */
  hold: number;
}

const ToastContext = createContext<ToastApi | null>(null);

export function useToasts(): ToastApi {
  const api = useContext(ToastContext);
  if (!api) throw new Error('useToasts must be used inside <ToastProvider>');
  return api;
}

export function ToastProvider({ children }: { children: ReactNode }) {
  const [toasts, setToasts] = useState<Toast[]>([]);
  const [toastTarget, setToastTarget] = useState<HTMLElement | null>(null);
  const timers = useRef(new Map<string, ToastTimer>());
  const dismissHandlers = useRef(new Map<string, (id: string) => void>());

  useEffect(() => {
    // A body portal sits below the native dialog top layer. Keep notifications
    // inside the most recently opened dialog so errors remain visible/actionable.
    let dialogs: HTMLDialogElement[] = [];
    const updateTarget = (records: MutationRecord[] = []) => {
      dialogs = dialogs.filter((dialog) => dialog.isConnected && dialog.open);
      for (const record of records) {
        if (record.type !== 'attributes' || !(record.target instanceof HTMLDialogElement)) continue;
        const dialog = record.target;
        if (dialog.open) {
          dialogs = dialogs.filter((current) => current !== dialog);
          dialogs.push(dialog);
        }
      }
      for (const dialog of document.querySelectorAll<HTMLDialogElement>('dialog[open]')) {
        if (!dialogs.includes(dialog)) dialogs.push(dialog);
      }
      setToastTarget(dialogs.at(-1) ?? document.body);
    };
    updateTarget();
    const observer = new MutationObserver(updateTarget);
    observer.observe(document.body, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ['open'],
    });
    return () => observer.disconnect();
  }, []);

  const dismiss = useCallback((id: string) => {
    setToasts((prev) => prev.filter((t) => t.id !== id));
    const t = timers.current.get(id);
    if (t) {
      if (t.handle) clearTimeout(t.handle);
      timers.current.delete(id);
    }
    const onDismiss = dismissHandlers.current.get(id);
    if (onDismiss) {
      dismissHandlers.current.delete(id);
      onDismiss(id);
    }
  }, []);

  const push = useCallback<ToastApi['push']>(
    (message, opts) => {
      const kind = opts?.kind ?? 'info';
      const id = opts?.id ?? `t_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
      if (opts?.onDismiss) dismissHandlers.current.set(id, opts.onDismiss);
      // A re-push under the same id restarts its countdown; the old timer
      // must not dismiss the replacement early.
      const previous = timers.current.get(id);
      if (previous?.handle) clearTimeout(previous.handle);
      timers.current.delete(id);
      setToasts((prev) => {
        // Dedup: if a toast with this id is already on screen (re-emit
        // from bootstrap, repeated rejection of the same op) replace
        // the existing entry rather than stacking.
        const next: Toast = { id, kind, message, action: opts?.action };
        if (prev.some((t) => t.id === id)) {
          return prev.map((t) => (t.id === id ? next : t));
        }
        return [...prev, next];
      });
      if (opts?.persistent) {
        // Caller will call dismiss() (e.g. when the user clicks ✕ or
        // when the underlying rejection record is cleared).  No timer.
        return id;
      }
      const durationMs = opts?.durationMs ?? (kind === 'error' ? 6000 : 3500);
      const timer: ToastTimer = { handle: null, deadline: 0, remaining: durationMs, hold: 0 };
      timer.deadline = Date.now() + durationMs;
      timer.handle = setTimeout(() => dismiss(id), durationMs);
      timers.current.set(id, timer);
      return id;
    },
    [dismiss],
  );

  /**
   * Hover and keyboard focus each hold the countdown (so an action is never
   * pulled out from under a pointer or focused button); it resumes with the
   * time that was left once neither remains.
   */
  const holdToast = useCallback((id: string, source: HoldSource) => {
    const timer = timers.current.get(id);
    if (!timer) return;
    timer.hold |= source;
    if (timer.handle) {
      clearTimeout(timer.handle);
      timer.handle = null;
      timer.remaining = Math.max(0, timer.deadline - Date.now());
    }
  }, []);

  const releaseToast = useCallback(
    (id: string, source: HoldSource) => {
      const timer = timers.current.get(id);
      if (!timer) return;
      timer.hold &= ~source;
      if (timer.hold === 0 && !timer.handle) {
        timer.deadline = Date.now() + timer.remaining;
        timer.handle = setTimeout(() => dismiss(id), timer.remaining);
      }
    },
    [dismiss],
  );

  useEffect(() => {
    const t = timers.current;
    return () => {
      for (const timer of t.values()) if (timer.handle) clearTimeout(timer.handle);
      t.clear();
    };
  }, []);

  const api = useMemo<ToastApi>(() => ({ push, dismiss }), [push, dismiss]);

  // Portal outside the app shell, or into the active native dialog top layer.
  // Routine status is announced politely; a rollback or failure interrupts.
  // Each region exists before its first toast so assistive tech observes the
  // insertion.
  const renderToast = (t: Toast) => (
    <div
      key={t.id}
      role={t.kind === 'error' ? 'alert' : 'status'}
      className={`pointer-events-auto alert min-w-0 justify-items-start text-left shadow ${
        t.action ? 'grid-cols-[minmax(0,1fr)_auto_auto]' : 'grid-cols-[minmax(0,1fr)_auto]'
      } ${
        t.kind === 'error' ? 'alert-error' : t.kind === 'success' ? 'alert-success' : 'alert-info'
      }`}
      onMouseEnter={() => holdToast(t.id, HOVER)}
      onMouseLeave={() => releaseToast(t.id, HOVER)}
      onFocus={() => holdToast(t.id, FOCUS)}
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget as Node | null)) {
          releaseToast(t.id, FOCUS);
        }
      }}
    >
      <span className="min-w-0 [overflow-wrap:anywhere]">{t.message}</span>
      {t.action && (
        <button
          type="button"
          className="btn btn-sm shrink-0 whitespace-nowrap"
          onClick={() => {
            const { onClick, dismissOnClick } = t.action as ToastAction;
            if (dismissOnClick !== false) dismiss(t.id);
            onClick();
          }}
        >
          {t.action.label}
        </button>
      )}
      <button
        type="button"
        className="btn btn-ghost btn-xs shrink-0 whitespace-nowrap"
        onClick={() => dismiss(t.id)}
        aria-label="Dismiss notification"
      >
        ✕
      </button>
    </div>
  );

  const toastLayer = (
    <div className="toast toast-end pointer-events-none fixed inset-x-2 bottom-2 z-50 flex max-h-[calc(100dvh-1rem)] max-w-[calc(100dvw-1rem)] flex-col gap-2 overflow-y-auto sm:left-auto sm:right-4 sm:bottom-4 sm:w-auto sm:max-w-lg">
      <div className="contents" aria-live="polite" aria-atomic="false">
        {toasts.filter((t) => t.kind !== 'error').map(renderToast)}
      </div>
      <div className="contents" aria-live="assertive" aria-atomic="false">
        {toasts.filter((t) => t.kind === 'error').map(renderToast)}
      </div>
    </div>
  );

  return (
    <ToastContext.Provider value={api}>
      {children}
      {typeof document !== 'undefined' && createPortal(toastLayer, toastTarget ?? document.body)}
    </ToastContext.Provider>
  );
}
