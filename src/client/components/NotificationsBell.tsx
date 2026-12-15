/**
 * Header notification bell.  Polls /notifications every 30 s (matches
 * gurps-player-web) and renders a dropdown with per-row actions:
 *   - Pending campaign-invitation rows use the shared invitation message and
 *     Accept / Decline actions (also used by the Campaigns-page inbox); the
 *     server marks the notification read when the invitation is answered.
 *   - Non-actionable rows show Dismiss; reading an invitation leaves it actionable.
 */

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from 'react-router-dom';
import {
  type NotificationOut,
  campaignInvitationNotificationPayload,
  eventNotificationPayload,
} from '../../shared/schemas/notification.ts';
import {
  CampaignInvitationActions,
  CampaignInvitationMessage,
  useInvitationResponses,
} from '../features/campaigns/CampaignInvitation.tsx';
import { useConnectionStatus } from '../hooks/useConnectionStatus.ts';
import { useDropdownMenu } from '../hooks/useDropdownMenu.ts';
import { useViewportBoundedOverlay } from '../hooks/useViewportBoundedOverlay.ts';
import { ApiError, api } from '../lib/api.ts';
import { useDesktopNotificationDelivery } from '../lib/desktopNotifications.ts';
import { notificationsApi } from '../lib/notifications.ts';
import { useToasts } from '../lib/toast.tsx';
import { AppIcon } from './ui/AppIcon.tsx';
import { QueryReadError } from './ui/QueryReadError.tsx';

const REFRESH_INTERVAL_MS = 30_000;

function isCampaignInvite(n: NotificationOut): boolean {
  return n.type === 'campaign_invitation';
}

export function NotificationsBell({ triggerClassName = '' }: { triggerClassName?: string } = {}) {
  const qc = useQueryClient();
  const toasts = useToasts();
  const { online } = useConnectionStatus();
  const menu = useDropdownMenu();
  const panelRef = useViewportBoundedOverlay<HTMLDivElement>(true, undefined, {
    constrainHeight: true,
  });

  const notifications = useQuery({
    queryKey: ['notifications'],
    queryFn: () => notificationsApi.list(),
    refetchInterval: REFRESH_INTERVAL_MS,
    refetchOnWindowFocus: true,
  });

  const me = useQuery({ queryKey: ['auth', 'me'], queryFn: () => api<{ id: string }>('/auth/me') });
  useDesktopNotificationDelivery(me.data?.id, notifications.data);
  const items = notifications.data ?? [];
  const unavailableOffline = !online && notifications.data === undefined;
  const loading = notifications.isPending && !unavailableOffline;
  const showingStale = notifications.data !== undefined && (notifications.isError || !online);
  const unread = items.filter((n) => n.readAt === null);

  const invitationResponses = useInvitationResponses();

  const dismiss = useMutation({
    mutationFn: (id: string) => notificationsApi.dismiss(id),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['notifications'] }),
    onError: (err) =>
      toasts.push(err instanceof ApiError ? err.message : 'Dismiss failed', { kind: 'error' }),
  });

  const markRead = useMutation({
    mutationFn: (id: string) => notificationsApi.markRead(id),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['notifications'] }),
    onError: (err) =>
      toasts.push(err instanceof Error ? err.message : 'Could not mark notification read', {
        kind: 'error',
      }),
  });
  const markAllRead = useMutation({
    mutationFn: () => notificationsApi.markAllRead(),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['notifications'] }),
    onError: (err) =>
      toasts.push(err instanceof Error ? err.message : 'Could not mark notifications read', {
        kind: 'error',
      }),
  });

  return (
    <details ref={menu.ref} className="dropdown dropdown-end relative z-50">
      <summary
        className={`btn btn-ghost btn-sm btn-square relative ${triggerClassName}`}
        aria-label={unread.length > 0 ? `Notifications (${unread.length} unread)` : 'Notifications'}
      >
        <AppIcon name="bell" />
        {unread.length > 0 && (
          <span
            data-testid="notifications-unread-badge"
            className="badge badge-xs badge-error absolute -top-0.5 -right-0.5 num"
          >
            {unread.length}
          </span>
        )}
      </summary>
      <div
        ref={panelRef}
        style={{
          marginRight: 'calc(0px - var(--viewport-overlay-shift-x, 0px))',
          maxHeight:
            'min(calc(100dvh - 1rem), var(--viewport-overlay-available-height, calc(100dvh - 5rem)))',
        }}
        className="dropdown-content z-50 mt-2 w-[min(20rem,calc(100dvw-1rem))] max-w-[var(--viewport-overlay-available-width,calc(100dvw-1rem))] [overflow-wrap:anywhere] overflow-y-auto rounded-xl border border-base-300/60 bg-base-100 p-3 shadow-arcane-lg"
      >
        <div className="flex items-baseline justify-between mb-2">
          <span className="label-eyebrow">Notifications</span>
          {unread.length > 0 && (
            <button
              type="button"
              onClick={() => markAllRead.mutate()}
              className="text-xs text-base-content/60 hover:text-base-content"
            >
              Mark all read
            </button>
          )}
        </div>
        {loading && (
          <output className="block py-4 text-center text-sm text-base-content/60">
            Loading notifications…
          </output>
        )}
        {showingStale && (
          <p className="mb-2 text-xs text-muted">
            {online
              ? 'These may be out of date.'
              : 'Showing notifications from before you went offline.'}
          </p>
        )}
        {unavailableOffline ? (
          <p className="text-sm text-base-content/60 py-4 text-center">
            Notifications unavailable offline.
          </p>
        ) : (
          notifications.isError && (
            <QueryReadError
              label="notifications"
              error={notifications.error}
              onRetry={() => void notifications.refetch()}
            />
          )
        )}
        {items.length === 0 && !notifications.isError && !unavailableOffline && !loading ? (
          <p className="text-sm text-base-content/60 py-4 text-center">You're all caught up.</p>
        ) : items.length > 0 ? (
          <ul className="grid gap-2">
            {items.map((n) => {
              const inviteId = n.relatedId;
              // Parse via the shared payload schema; fall back to
              // placeholder copy for malformed/legacy rows rather than
              // hiding the notification entirely.
              const parsed = campaignInvitationNotificationPayload.safeParse(n.payload);
              const inviter = parsed.success ? parsed.data.inviter_display_name : 'Someone';
              const campaignName = parsed.success ? parsed.data.campaign_name : 'a campaign';
              const role = parsed.success ? parsed.data.role : 'member';
              const isUnread = n.readAt === null;
              // Accept / Decline only while the underlying invite is still
              // actionable. Past that, show Dismiss so the row can be
              // cleared without firing a stale request.
              const showInviteActions =
                isCampaignInvite(n) && inviteId !== null && (n.actionable ?? isUnread);
              const event = eventNotificationPayload.safeParse(n.payload);
              return (
                <li
                  key={n.id}
                  className={`rounded-lg border border-base-300/60 px-3 py-2 ${
                    isUnread ? 'bg-base-200/40' : 'bg-base-100'
                  }`}
                >
                  {isCampaignInvite(n) ? (
                    <CampaignInvitationMessage
                      inviter={inviter}
                      campaignName={campaignName}
                      role={role}
                    />
                  ) : event.success ? (
                    <div className="text-sm">
                      <p className="font-medium">{event.data.title}</p>
                      <p>{event.data.message}</p>
                    </div>
                  ) : (
                    <p className="text-sm">
                      A notification is available. Its details could not be displayed.
                    </p>
                  )}
                  <time className="mt-1 block text-xs text-muted" dateTime={n.createdAt}>
                    {new Date(n.createdAt).toLocaleString()}
                  </time>
                  <div className="mt-2 flex flex-wrap gap-2">
                    {!isCampaignInvite(n) && event.success && event.data.href && (
                      <Link
                        className="btn btn-ghost btn-xs"
                        to={event.data.href}
                        onClick={() => {
                          if (isUnread) markRead.mutate(n.id);
                          menu.close();
                        }}
                      >
                        View
                      </Link>
                    )}
                    {isUnread && !showInviteActions && (
                      <button
                        type="button"
                        className="btn btn-ghost btn-xs"
                        disabled={markRead.isPending}
                        onClick={() => markRead.mutate(n.id)}
                      >
                        Mark read
                      </button>
                    )}
                    {showInviteActions && inviteId ? (
                      <CampaignInvitationActions
                        invitationId={inviteId}
                        responses={invitationResponses}
                      />
                    ) : (
                      <button
                        type="button"
                        onClick={() => dismiss.mutate(n.id)}
                        className="btn btn-ghost btn-xs"
                      >
                        Dismiss
                      </button>
                    )}
                  </div>
                </li>
              );
            })}
          </ul>
        ) : null}
      </div>
    </details>
  );
}
