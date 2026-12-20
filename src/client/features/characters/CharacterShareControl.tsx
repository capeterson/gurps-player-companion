import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useId, useRef, useState } from 'react';
import type { CharacterShareOut } from '../../../shared/schemas/characterShare.ts';
import { ConfirmDialog } from '../../components/ui/ConfirmDialog.tsx';
import { QueryReadError } from '../../components/ui/QueryReadError.tsx';
import { useConnectionStatus } from '../../hooks/useConnectionStatus.ts';
import { useDialogState } from '../../hooks/useDialogState.ts';
import { ApiError, api } from '../../lib/api.ts';
import { isNetworkError } from '../../lib/networkErrors.ts';

const dateFormat = new Intl.DateTimeFormat(undefined, {
  dateStyle: 'medium',
  timeStyle: 'medium',
});

function formatDate(iso: string) {
  return dateFormat.format(new Date(iso));
}

export function CharacterShareControl(props: { characterId: string; ownerId: string }) {
  const [open, setOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  return (
    <>
      <button ref={trigger} type="button" className="btn btn-sm" onClick={() => setOpen(true)}>
        Share
      </button>
      {open && (
        <CharacterShareDialog
          {...props}
          onClose={() => {
            setOpen(false);
            requestAnimationFrame(() => trigger.current?.focus());
          }}
        />
      )}
    </>
  );
}

function CharacterShareDialog({
  characterId,
  ownerId,
  onClose,
}: {
  characterId: string;
  ownerId: string;
  onClose: () => void;
}) {
  const dialog = useDialogState(true);
  const title = useId();
  const createButton = useRef<HTMLButtonElement>(null);
  const queryClient = useQueryClient();
  const { online } = useConnectionStatus();
  const path = `/characters/${characterId}/shares`;
  const queryKey = ['character-shares', ownerId, characterId];
  const [revokeTarget, setRevokeTarget] = useState<CharacterShareOut | null>(null);
  const [feedback, setFeedback] = useState<{ text: string; error?: boolean } | null>(null);
  const shares = useQuery({
    queryKey,
    queryFn: ({ signal }) => api<CharacterShareOut[]>(path, { signal }),
    enabled: online,
    gcTime: 0,
    retry: false,
  });
  const write = useMutation({
    networkMode: 'always',
    mutationFn: (id: string | null) =>
      id
        ? api<CharacterShareOut>(`${path}/${id}`, { method: 'DELETE' })
        : api<CharacterShareOut>(path, { method: 'POST' }),
    onMutate: async () => {
      setFeedback(null);
      await queryClient.cancelQueries({ queryKey });
    },
    onSuccess: (share, id) => {
      queryClient.setQueryData<CharacterShareOut[]>(queryKey, (previous) => {
        if (!previous) return [share];
        return id
          ? previous.map((entry) => (entry.id === id ? share : entry))
          : [share, ...previous];
      });
      setRevokeTarget(null);
      setFeedback({ text: id ? 'Share link revoked.' : 'Share link created.' });
      if (id) requestAnimationFrame(() => createButton.current?.focus());
      void queryClient.invalidateQueries({ queryKey });
    },
    onError: (error, id) => {
      setRevokeTarget(null);
      const action = id ? 'revoke' : 'create';
      const reason = isNetworkError(error)
        ? 'Check your connection and review the links before trying again.'
        : error.message;
      setFeedback({ text: `Couldn't ${action} the share link — ${reason}`, error: true });
      void queryClient.invalidateQueries({ queryKey });
    },
  });
  const denied = [shares.error, write.error].some(
    (error) => error instanceof ApiError && [401, 403, 404].includes(error.status),
  );
  const busy = write.isPending;

  async function copy(url: string) {
    try {
      await navigator.clipboard.writeText(url);
      setFeedback({ text: 'Share link copied.' });
    } catch {
      setFeedback({
        text: 'Couldn’t copy the link. Copy its address from the link below.',
        error: true,
      });
    }
  }

  return (
    <>
      <dialog
        ref={dialog}
        className="modal"
        aria-labelledby={title}
        onCancel={(event) => {
          event.preventDefault();
          if (!busy) onClose();
        }}
      >
        <div className="modal-box w-[calc(100%_-_2rem)] max-w-xl overflow-y-auto space-y-4">
          <div className="flex items-center justify-between gap-2">
            <h2 id={title} className="min-w-0 font-display text-xl font-semibold">
              Share character
            </h2>
            <button
              type="button"
              className="btn btn-sm btn-ghost shrink-0"
              onClick={onClose}
              disabled={busy}
            >
              Close
            </button>
          </div>
          {denied ? (
            <p role="alert">You no longer have access to manage these share links.</p>
          ) : (
            <>
              <p className="text-sm">
                Anyone with a link can view the saved sheet, including its notes and equipment. They
                don&apos;t need an account. Refreshing shows the latest saved sheet.
              </p>
              <button
                ref={createButton}
                type="button"
                className="btn btn-primary btn-sm"
                onClick={() => write.mutate(null)}
                disabled={!online || busy || !shares.data}
              >
                {busy && !revokeTarget ? 'Creating…' : 'Create share link'}
              </button>
              {feedback && (
                <p
                  className={`text-sm ${feedback.error ? 'text-error' : ''}`}
                  role={feedback.error ? 'alert' : 'status'}
                >
                  {feedback.text}
                </p>
              )}
              {!online ? (
                <output className="block text-sm text-base-content/70">
                  Go online to manage share links.
                </output>
              ) : shares.isError ? (
                <QueryReadError
                  label="share links"
                  error={shares.error}
                  onRetry={() => void shares.refetch()}
                />
              ) : shares.isPending ? (
                <output className="block text-sm">Loading share links…</output>
              ) : shares.data.length === 0 ? (
                <p className="text-sm text-base-content/70">No share links yet.</p>
              ) : null}
              {shares.data && shares.data.length > 0 && (
                <ul aria-label="Share links" className="divide-y divide-base-300">
                  {shares.data.map((share) => {
                    const url = new URL(`/share/${share.id}`, window.location.origin).href;
                    return (
                      <li key={share.id} className="space-y-2 py-3 text-sm">
                        <div>
                          Created{' '}
                          <time dateTime={share.createdAt}>{formatDate(share.createdAt)}</time>
                          {share.revokedAt && (
                            <span className="block text-base-content/70">
                              Revoked{' '}
                              <time dateTime={share.revokedAt}>{formatDate(share.revokedAt)}</time>
                            </span>
                          )}
                        </div>
                        {!share.revokedAt && (
                          <>
                            <a
                              className="link [overflow-wrap:anywhere]"
                              href={url}
                              target="_blank"
                              rel="noreferrer"
                            >
                              {url}
                            </a>
                            <div className="flex flex-wrap gap-2">
                              <button
                                type="button"
                                className="btn btn-sm"
                                onClick={() => void copy(url)}
                              >
                                Copy link
                              </button>
                              <button
                                type="button"
                                className="btn btn-sm btn-ghost"
                                disabled={!online || busy}
                                onClick={() => setRevokeTarget(share)}
                              >
                                Revoke…
                              </button>
                            </div>
                          </>
                        )}
                      </li>
                    );
                  })}
                </ul>
              )}
            </>
          )}
        </div>
        <form method="dialog" className="modal-backdrop">
          <button type="button" onClick={onClose} disabled={busy}>
            Close share links
          </button>
        </form>
      </dialog>
      {revokeTarget && (
        <ConfirmDialog
          open
          compact
          title="Revoke share link?"
          confirmLabel="Revoke link"
          tone="error"
          pending={busy}
          pendingLabel="Revoking…"
          onCancel={() => setRevokeTarget(null)}
          onConfirm={() => write.mutate(revokeTarget.id)}
        >
          The link created on {formatDate(revokeTarget.createdAt)} will stop working. This cannot
          remove copies of the sheet that someone already opened or saved.
        </ConfirmDialog>
      )}
    </>
  );
}
