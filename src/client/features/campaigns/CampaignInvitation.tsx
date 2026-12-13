/**
 * Shared presentation and actions for a pending campaign invitation. The
 * notification bell and the Campaigns-page inbox both use these so an
 * invitation reads and responds the same way wherever it is discovered.
 */

import { useMutation, useQueryClient } from '@tanstack/react-query';
import { ApiError } from '../../lib/api.ts';
import { invitationsApi } from '../../lib/invitations.ts';
import { useToasts } from '../../lib/toast.tsx';

export interface InvitationResponses {
  accept: (invitationId: string) => void;
  decline: (invitationId: string) => void;
  /** True while either response is in flight; both buttons wait for it. */
  pending: boolean;
}

export function useInvitationResponses(): InvitationResponses {
  const qc = useQueryClient();
  const toasts = useToasts();
  const invalidate = () => {
    qc.invalidateQueries({ queryKey: ['notifications'] });
    qc.invalidateQueries({ queryKey: ['invitations', 'mine'] });
  };
  const accept = useMutation({
    mutationFn: (invitationId: string) => invitationsApi.accept(invitationId),
    onSuccess: (inv) => {
      invalidate();
      qc.invalidateQueries({ queryKey: ['campaigns'] });
      toasts.push(`Joined ${inv.campaignName}`, { kind: 'success' });
    },
    onError: (err) =>
      toasts.push(err instanceof ApiError ? err.message : 'Accept failed', { kind: 'error' }),
  });
  const decline = useMutation({
    mutationFn: (invitationId: string) => invitationsApi.reject(invitationId),
    onSuccess: () => {
      invalidate();
      toasts.push('Invitation declined', { kind: 'info' });
    },
    onError: (err) =>
      toasts.push(err instanceof ApiError ? err.message : 'Decline failed', { kind: 'error' }),
  });
  return {
    accept: accept.mutate,
    decline: decline.mutate,
    pending: accept.isPending || decline.isPending,
  };
}

export function CampaignInvitationMessage({
  inviter,
  campaignName,
  role,
}: {
  inviter: string;
  campaignName: string;
  role: string;
}) {
  return (
    <p className="text-sm [overflow-wrap:anywhere]">
      <strong>{inviter}</strong> invited you to <strong>{campaignName}</strong>
      {role === 'manager' ? ' as a manager' : ''}.
    </p>
  );
}

export function CampaignInvitationActions({
  invitationId,
  responses,
}: {
  invitationId: string;
  responses: InvitationResponses;
}) {
  return (
    <>
      <button
        type="button"
        className="btn btn-primary btn-xs"
        disabled={responses.pending}
        onClick={() => responses.accept(invitationId)}
      >
        Accept
      </button>
      <button
        type="button"
        className="btn btn-ghost btn-xs"
        disabled={responses.pending}
        onClick={() => responses.decline(invitationId)}
      >
        Decline
      </button>
    </>
  );
}
