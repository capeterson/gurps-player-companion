import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { ConfirmDialog } from '../../components/ui/ConfirmDialog.tsx';
import { useUnsyncedChangesGuard } from '../../hooks/useUnsyncedChangesGuard.tsx';
import { ApiError, api } from '../../lib/api.ts';
import { createPasskey, passkeysSupported } from '../../lib/passkeys.ts';
import {
  useStatusBarPreferences,
  writeStatusBarPreferences,
} from '../../lib/statusBarPreferences.ts';
import { clearPendingThemePreferences } from '../../lib/theme.ts';
import { useToasts } from '../../lib/toast.tsx';
import { tokenStore } from '../../lib/tokenStore.ts';
import { getSyncOrchestrator } from '../../sync/orchestrator.ts';
import { ApiKeysSection } from './ApiKeysSection.tsx';
import { AppearanceSection } from './AppearanceSection.tsx';
import { ConnectedAppsSection } from './ConnectedAppsSection.tsx';
import { ExperimentalFeaturesSection } from './ExperimentalFeaturesSection.tsx';
import { NotificationsSection } from './NotificationsSection.tsx';
import { SecurityListStatus } from './SecurityListStatus.tsx';
import { RecentAuthNotice, requiresRecentAuthentication } from './recentAuth.tsx';

export function SettingsPage() {
  const toasts = useToasts();
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const { hash } = useLocation();
  const discardGuard = useUnsyncedChangesGuard();
  const [passkeyNeedsRecentAuth, setPasskeyNeedsRecentAuth] = useState(false);
  const [removeTarget, setRemoveTarget] = useState<{ id: string; name: string } | null>(null);

  // Returning from re-authentication lands on the section the user left.
  useEffect(() => {
    if (!hash) return;
    document.getElementById(decodeURIComponent(hash.slice(1)))?.scrollIntoView?.();
  }, [hash]);
  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const me = useQuery({
    queryKey: ['auth', 'me'],
    queryFn: () => api<{ id: string }>('/auth/me'),
  });
  const statusBarPreferences = useStatusBarPreferences(me.data?.id);

  const setShowStatusHeader = (value: boolean) => {
    if (!me.data?.id) return;
    if (!writeStatusBarPreferences(me.data.id, { showStatusHeader: value })) {
      toasts.push("Couldn't save character sheet preferences on this device", { kind: 'error' });
    }
  };

  const passkeys = useQuery({
    queryKey: ['passkeys'],
    queryFn: () =>
      api<Array<{ id: string; name: string; createdAt: string; lastUsedAt: string | null }>>(
        '/auth/passkeys',
      ),
  });

  const addPasskey = useMutation({
    mutationFn: async () => {
      if (!passkeysSupported()) throw new Error('Passkeys are not supported by this browser');
      const options = await api<PublicKeyCredentialCreationOptions>(
        '/auth/passkeys/register/options',
        { method: 'POST' },
      );
      const credential = await createPasskey(options);
      return api('/auth/passkeys/register', { method: 'POST', body: credential });
    },
    onSuccess: async () => {
      setPasskeyNeedsRecentAuth(false);
      toasts.push('Passkey added', { kind: 'success' });
      queryClient.invalidateQueries({ queryKey: ['passkeys'] });
    },
    onError: (err) => {
      if (requiresRecentAuthentication(err)) {
        setPasskeyNeedsRecentAuth(true);
        return;
      }
      const message =
        err instanceof ApiError || err instanceof Error ? err.message : 'passkey setup failed';
      toasts.push(`Couldn't add passkey — ${message}`, { kind: 'error' });
    },
  });

  const deletePasskey = useMutation({
    mutationFn: (id: string) => api(`/auth/passkeys/${id}`, { method: 'DELETE' }),
    onSuccess: () => {
      setRemoveTarget(null);
      toasts.push('Passkey removed', { kind: 'success' });
      queryClient.invalidateQueries({ queryKey: ['passkeys'] });
    },
    onError: (err) => {
      const message =
        err instanceof ApiError || err instanceof Error ? err.message : 'passkey removal failed';
      setRemoveTarget(null);
      toasts.push(`Couldn't remove passkey — ${message}`, { kind: 'error' });
    },
  });

  const changePassword = useMutation({
    mutationFn: () => {
      if (newPassword !== confirmPassword) throw new Error('New passwords do not match');
      return api<void>('/auth/password', {
        method: 'POST',
        body: { currentPassword, newPassword },
      });
    },
    onSuccess: async () => {
      setCurrentPassword('');
      setNewPassword('');
      setConfirmPassword('');
      setError(null);
      clearPendingThemePreferences();
      tokenStore.clear();
      await getSyncOrchestrator().purge();
      toasts.push('Password changed. Please sign in again.', { kind: 'success' });
      navigate('/login');
    },
    onError: (err) => {
      const message =
        err instanceof ApiError || err instanceof Error ? err.message : 'password change failed';
      setError(message);
      toasts.push(`Couldn't change password — ${message}`, { kind: 'error' });
    },
  });

  return (
    <div className="settings-page mx-auto max-w-4xl space-y-6">
      <header className="space-y-2">
        <p className="label-eyebrow">Account</p>
        <h1 className="font-display text-3xl">Settings</h1>
      </header>

      <AppearanceSection />
      <NotificationsSection userId={me.data?.id} />
      <ExperimentalFeaturesSection userId={me.data?.id} />

      <section className="max-w-lg">
        <div className="card gap-4 p-card">
          <div>
            <p className="label-eyebrow">Preferences</p>
            <h2 className="font-display text-2xl">Character sheet header</h2>
          </div>
          <label className="flex items-center justify-between gap-4">
            <span className="block font-medium">Show status header</span>
            <input
              type="checkbox"
              className="toggle toggle-sm shrink-0"
              aria-label="Show status header"
              checked={statusBarPreferences.showStatusHeader}
              disabled={!me.data}
              onChange={(event) => setShowStatusHeader(event.target.checked)}
            />
          </label>
        </div>
      </section>

      <section className="max-w-lg">
        <form
          className="card gap-4 p-card"
          onSubmit={(e) => {
            e.preventDefault();
            setError(null);
            void discardGuard.guard('changePassword', async () => {
              // The mutation's onError owns the field error and toast.
              await changePassword.mutateAsync().catch(() => undefined);
            });
          }}
        >
          <div>
            <p className="label-eyebrow">Security</p>
            <h2 className="font-display text-2xl">Change password</h2>
          </div>
          <label className="form-control flex flex-col gap-1">
            <span className="label-text">Current password</span>
            <input
              type="password"
              className="input input-bordered w-full max-w-md"
              value={currentPassword}
              onChange={(e) => setCurrentPassword(e.target.value)}
              required
            />
          </label>
          <label className="form-control flex flex-col gap-1">
            <span className="label-text">New password</span>
            <input
              type="password"
              className="input input-bordered w-full max-w-md"
              value={newPassword}
              onChange={(e) => setNewPassword(e.target.value)}
              minLength={8}
              required
            />
          </label>
          <label className="form-control flex flex-col gap-1">
            <span className="label-text">Confirm new password</span>
            <input
              type="password"
              className="input input-bordered w-full max-w-md"
              value={confirmPassword}
              onChange={(e) => setConfirmPassword(e.target.value)}
              minLength={8}
              required
            />
          </label>
          {error && <p className="text-sm text-error">{error}</p>}
          <button
            type="submit"
            className="btn btn-primary w-fit"
            disabled={changePassword.isPending}
          >
            {changePassword.isPending ? 'Changing…' : 'Change password'}
          </button>
        </form>
      </section>

      <section id="passkeys" className="max-w-lg scroll-mt-20">
        <div className="card gap-4 p-card">
          <div>
            <p className="label-eyebrow">Security</p>
            <h2 className="font-display text-2xl">Passkeys</h2>
            <p className="text-sm text-muted">
              Add a passkey for optional passwordless sign-in on supported devices.
            </p>
          </div>
          {!passkeysSupported() && (
            <p className="alert alert-warning text-sm">This browser does not support passkeys.</p>
          )}
          <button
            type="button"
            className="btn btn-secondary w-fit"
            disabled={addPasskey.isPending || !passkeysSupported()}
            onClick={() => {
              setPasskeyNeedsRecentAuth(false);
              addPasskey.mutate();
            }}
          >
            {addPasskey.isPending ? 'Creating passkey…' : 'Add passkey'}
          </button>
          {passkeyNeedsRecentAuth && <RecentAuthNotice section="passkeys" action="add a passkey" />}
          <div className="space-y-2">
            <SecurityListStatus query={passkeys} noun="passkeys" />
            {passkeys.data?.length === 0 && <p className="text-sm text-muted">No passkeys yet.</p>}
            {passkeys.data?.map((passkey) => (
              <div
                key={passkey.id}
                className="flex flex-col items-stretch gap-3 rounded-box border border-base-300 p-3 sm:flex-row sm:items-center sm:justify-between"
              >
                <div className="min-w-0">
                  <p className="break-words font-medium">{passkey.name}</p>
                  <p className="text-xs text-muted">
                    Added {new Date(passkey.createdAt).toLocaleDateString()}
                  </p>
                </div>
                <button
                  type="button"
                  className="btn btn-ghost btn-sm self-end text-error sm:self-auto"
                  disabled={deletePasskey.isPending}
                  aria-label={`Remove passkey ${passkey.name}`}
                  onClick={() => setRemoveTarget({ id: passkey.id, name: passkey.name })}
                >
                  Remove
                </button>
              </div>
            ))}
          </div>
        </div>
      </section>

      <ApiKeysSection {...(me.data?.id ? { accountId: me.data.id } : {})} />
      <ConnectedAppsSection />
      <ConfirmDialog
        open={removeTarget !== null}
        title="Remove passkey"
        tone="error"
        confirmLabel="Remove"
        pending={deletePasskey.isPending}
        pendingLabel="Removing…"
        onConfirm={() => {
          if (removeTarget && !deletePasskey.isPending) deletePasskey.mutate(removeTarget.id);
        }}
        onCancel={() => setRemoveTarget(null)}
      >
        <p>
          Remove &ldquo;<strong>{removeTarget?.name}</strong>&rdquo;? You will no longer be able to
          sign in with it.
        </p>
      </ConfirmDialog>
      {discardGuard.dialog}
    </div>
  );
}
