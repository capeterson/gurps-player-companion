/**
 * "You have invitations" inbox shown above the campaigns list.
 * Renders nothing while the request is loading or the list is empty so
 * the page header doesn't shift around for users with zero pending
 * invitations.
 */

import { useQuery } from '@tanstack/react-query';
import { QueryReadError } from '../../components/ui/QueryReadError.tsx';
import { invitationsApi } from '../../lib/invitations.ts';
import {
  CampaignInvitationActions,
  CampaignInvitationMessage,
  useInvitationResponses,
} from './CampaignInvitation.tsx';

export function InvitationsInbox() {
  const responses = useInvitationResponses();
  const list = useQuery({
    queryKey: ['invitations', 'mine'],
    queryFn: () => invitationsApi.listMine(),
  });

  const items = list.data ?? [];
  if (list.isError) {
    return (
      <QueryReadError label="invitations" error={list.error} onRetry={() => void list.refetch()} />
    );
  }
  if (list.isLoading || items.length === 0) return null;

  return (
    <section className="card border-l-[3px] border-l-info p-card space-y-2">
      <header>
        <p className="label-eyebrow">Invitations</p>
        <h2 className="font-display text-lg">
          You have {items.length} pending invitation{items.length === 1 ? '' : 's'}
        </h2>
      </header>
      <ul className="space-y-2">
        {items.map((inv) => (
          <li
            key={inv.id}
            className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-base-300/60 bg-base-100 px-3 py-2"
          >
            <div className="min-w-0 max-w-full">
              <CampaignInvitationMessage
                inviter={inv.inviterDisplayName}
                campaignName={inv.campaignName}
                role={inv.role}
              />
            </div>
            <div className="flex gap-2">
              <CampaignInvitationActions invitationId={inv.id} responses={responses} />
            </div>
          </li>
        ))}
      </ul>
    </section>
  );
}
