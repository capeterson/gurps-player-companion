/**
 * Settings → API keys panel.  Lets the user mint, list, and revoke
 * personal API tokens.  The plaintext key is shown exactly once via
 * `ApiKeyCreatedDialog` immediately after creation.
 */

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { type FormEvent, useEffect, useRef, useState } from 'react';
import { ConfirmDialog } from '../../components/ui/ConfirmDialog.tsx';
import { ApiError } from '../../lib/api.ts';
import { apiKeysApi } from '../../lib/apiKeys.ts';
import { useToasts } from '../../lib/toast.tsx';
import { ApiKeyCreatedDialog } from './ApiKeyCreatedDialog.tsx';
import { SecurityListStatus } from './SecurityListStatus.tsx';
import { RecentAuthNotice, requiresRecentAuthentication } from './recentAuth.tsx';

/** Only the non-sensitive label survives the sign-in round trip; never a key. */
const PENDING_NAME_KEY = 'gpc.settings.apiKeyName';
/** An abandoned sign-in must not leave a label behind for a later visit. */
const PENDING_NAME_TTL_MS = 10 * 60 * 1000;

function writePendingName(accountId: string, name: string): void {
  try {
    window.sessionStorage.setItem(
      PENDING_NAME_KEY,
      JSON.stringify({ accountId, name, expiresAt: Date.now() + PENDING_NAME_TTL_MS }),
    );
  } catch {
    // The label is a convenience; losing it is harmless.
  }
}

/** One-shot: always removes the stored label; returns it only for the same account. */
function consumePendingName(accountId: string): string {
  try {
    const raw = window.sessionStorage.getItem(PENDING_NAME_KEY);
    window.sessionStorage.removeItem(PENDING_NAME_KEY);
    if (!raw) return '';
    const saved = JSON.parse(raw) as { accountId?: unknown; name?: unknown; expiresAt?: unknown };
    if (
      saved.accountId !== accountId ||
      typeof saved.name !== 'string' ||
      typeof saved.expiresAt !== 'number' ||
      saved.expiresAt < Date.now()
    ) {
      return '';
    }
    return saved.name;
  } catch {
    return '';
  }
}

export function ApiKeysSection({ accountId }: { accountId?: string }) {
  const qc = useQueryClient();
  const toasts = useToasts();
  const [name, setName] = useState('');
  const nameRef = useRef(name);
  nameRef.current = name;

  // Restore a label saved before re-authentication once the account is known;
  // it is consumed here so another login or account can never inherit it.
  useEffect(() => {
    if (!accountId) return;
    const saved = consumePendingName(accountId);
    if (saved) setName((current) => current || saved);
  }, [accountId]);
  const [needsRecentAuth, setNeedsRecentAuth] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [plaintext, setPlaintext] = useState<string | null>(null);
  const [revokeTarget, setRevokeTarget] = useState<{ id: string; name: string } | null>(null);

  const list = useQuery({
    queryKey: ['api-keys'],
    queryFn: () => apiKeysApi.list(),
  });

  const create = useMutation({
    mutationFn: (label: string) => apiKeysApi.create(label),
    onSuccess: (res, label) => {
      qc.invalidateQueries({ queryKey: ['api-keys'] });
      // Clear only the label that was submitted, never a newer one typed meanwhile.
      if (nameRef.current.trim() === label) setName('');
      setError(null);
      setNeedsRecentAuth(false);
      setPlaintext(res.plaintextKey);
    },
    onError: (err) => {
      if (requiresRecentAuthentication(err)) {
        setError(null);
        setNeedsRecentAuth(true);
        return;
      }
      setError(err instanceof ApiError ? err.message : "Couldn't create API key");
    },
  });

  const revoke = useMutation({
    mutationFn: (id: string) => apiKeysApi.delete(id),
    onSuccess: () => {
      setRevokeTarget(null);
      qc.invalidateQueries({ queryKey: ['api-keys'] });
      toasts.push('API key revoked', { kind: 'success' });
    },
    onError: (err) =>
      toasts.push(err instanceof ApiError ? err.message : 'Revoke failed', { kind: 'error' }),
  });

  function onSubmit(e: FormEvent) {
    e.preventDefault();
    if (create.isPending) return;
    setError(null);
    setNeedsRecentAuth(false);
    const label = name.trim();
    if (!label) {
      setError('Name is required');
      return;
    }
    create.mutate(label);
  }

  const items = list.data ?? [];
  const nameInvalid = error === 'Name is required';

  return (
    <section id="api-keys" className="card scroll-mt-20 gap-4 p-card">
      <div>
        <p className="label-eyebrow">Integrations</p>
        <h2 className="font-display text-2xl">API keys</h2>
        <p className="text-xs text-base-content/60 max-w-prose">
          API keys give scripts and external tools access to your account. The key is shown only
          once, when created.
        </p>
      </div>

      <form
        onSubmit={onSubmit}
        className="flex flex-col items-stretch gap-2 sm:flex-row sm:flex-wrap sm:items-end"
      >
        <label className="form-control min-w-0 flex-1 sm:min-w-[12rem]">
          <span className="label-text text-xs">Name</span>
          <input
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="e.g. CLI on laptop"
            className="input input-sm input-bordered w-full min-w-0"
            maxLength={80}
            aria-invalid={nameInvalid || undefined}
            aria-describedby={nameInvalid ? 'api-key-error' : undefined}
          />
        </label>
        <button
          type="submit"
          className="btn btn-primary btn-sm w-full sm:w-auto"
          disabled={create.isPending}
        >
          {create.isPending ? 'Creating…' : 'Create API key'}
        </button>
      </form>
      {error && (
        <p id="api-key-error" role="alert" className="text-sm text-error">
          {error}
        </p>
      )}
      {needsRecentAuth && (
        <RecentAuthNotice
          section="api-keys"
          action="create an API key"
          onBeforeSignIn={() => {
            const label = name.trim();
            if (accountId && label) writePendingName(accountId, label);
          }}
        />
      )}

      <div className="space-y-1">
        <SecurityListStatus query={list} noun="API keys" />
        {list.data?.length === 0 && (
          <p className="text-xs text-base-content/60">No API keys yet.</p>
        )}
        {items.map((k) => (
          <div
            key={k.id}
            className="flex flex-col items-stretch gap-2 rounded border border-base-300 bg-base-100 px-3 py-2 text-sm sm:flex-row sm:items-center sm:justify-between"
          >
            <div className="min-w-0">
              <p className="break-words font-medium">{k.name}</p>
              <p className="break-words text-xs text-base-content/60">
                created {new Date(k.createdAt).toLocaleDateString()}
                {k.lastUsedAt
                  ? ` · last used ${new Date(k.lastUsedAt).toLocaleDateString()}`
                  : ' · never used'}
              </p>
            </div>
            <button
              type="button"
              className="btn btn-ghost btn-xs self-end text-error sm:self-auto"
              disabled={revoke.isPending}
              onClick={() => setRevokeTarget({ id: k.id, name: k.name })}
              aria-label={`Revoke ${k.name}`}
            >
              Revoke
            </button>
          </div>
        ))}
      </div>

      <ConfirmDialog
        open={revokeTarget !== null}
        title="Revoke API key"
        tone="error"
        confirmLabel="Revoke"
        pending={revoke.isPending}
        pendingLabel="Revoking…"
        onConfirm={() => {
          if (revokeTarget && !revoke.isPending) {
            revoke.mutate(revokeTarget.id);
          }
        }}
        onCancel={() => setRevokeTarget(null)}
      >
        <p>
          Revoke &ldquo;<strong>{revokeTarget?.name}</strong>&rdquo;? Any scripts using it will
          immediately lose access.
        </p>
      </ConfirmDialog>

      <ApiKeyCreatedDialog
        open={plaintext !== null}
        plaintextKey={plaintext ?? ''}
        onAcknowledge={() => setPlaintext(null)}
      />
    </section>
  );
}
