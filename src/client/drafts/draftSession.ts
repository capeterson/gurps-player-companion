import { useSyncExternalStore } from 'react';
import { readUserIdFromToken, tokenStore } from '../lib/tokenStore.ts';

/** The account and login session that own drafts written now. */
export interface DraftSession {
  readonly accountId: string | null;
  readonly sessionId: string | null;
  /** Guest previews never persist drafts. */
  readonly guest: boolean;
}

const SIGNED_OUT: DraftSession = { accountId: null, sessionId: null, guest: false };

function snapshotKey(): string {
  const tokens = tokenStore.read();
  if (!tokens) return '';
  return JSON.stringify([readUserIdFromToken(), tokens.sessionId, Boolean(tokens.guest)]);
}

// One cached object per snapshot so React sees a stable value.
let cached: { key: string; session: DraftSession } = { key: '', session: SIGNED_OUT };
function sessionForKey(key: string): DraftSession {
  if (!key) return SIGNED_OUT;
  if (cached.key !== key) {
    const [accountId, sessionId, guest] = JSON.parse(key) as [string | null, string, boolean];
    cached = { key, session: { accountId, sessionId, guest } };
  }
  return cached.session;
}

export function readDraftSession(): DraftSession {
  return sessionForKey(snapshotKey());
}

/** Whether `session` still owns the stored tokens (no sign-out/in since). */
export function isDraftSessionCurrent(session: DraftSession): boolean {
  const current = readDraftSession();
  return (
    !current.guest &&
    current.accountId !== null &&
    current.accountId === session.accountId &&
    current.sessionId === session.sessionId
  );
}

const subscribeTokens = (listener: () => void) => tokenStore.subscribe(listener);
const subscribeNothing = () => () => {};
const noSession = () => '';

/**
 * Reactive draft owner; re-renders when another tab signs in or out.
 * While `active` is false the hook reads no storage and reports signed
 * out, so an inactive editor works where storage is inaccessible (the
 * sandboxed MCP views have no localStorage or IndexedDB).
 */
export function useDraftSession(active = true): DraftSession {
  return sessionForKey(
    useSyncExternalStore(
      active ? subscribeTokens : subscribeNothing,
      active ? snapshotKey : noSession,
      noSession,
    ),
  );
}
