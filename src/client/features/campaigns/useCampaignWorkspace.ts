import { useQuery } from '@tanstack/react-query';
import { useEffect, useMemo } from 'react';
import type { CampaignOut, CampaignRole } from '../../../shared/schemas/campaign.ts';
import type { LocalCampaign } from '../../db/dexie.ts';
import { ApiError, api } from '../../lib/api.ts';
import { isAccessLostError } from '../../lib/readState.ts';
import { readUserIdFromToken } from '../../lib/tokenStore.ts';
import { rememberRevokedCampaigns } from '../../sync/syncLog.ts';
import { useMirrorCampaigns, useMirroredCampaign } from '../characters/useMirrorCampaigns.ts';

export interface CampaignWorkspace {
  campaign: CampaignOut | LocalCampaign | undefined;
  remoteCampaign: CampaignOut | undefined;
  viewerId: string | null;
  viewerRole: CampaignRole;
  canManage: boolean;
  accessLost: boolean;
  isLoading: boolean;
  error: Error | null;
}

/**
 * One campaign identity source for every campaign page. The cursor can
 * advance roles and settings while React Query still has a fresh cache.
 */
export function useCampaignWorkspace(id: string): CampaignWorkspace {
  const me = useQuery({
    queryKey: ['auth', 'me'],
    queryFn: () => api<{ id: string }>('/auth/me'),
  });
  const remote = useQuery({
    queryKey: ['campaigns', id],
    queryFn: () => api<CampaignOut>(`/campaigns/${id}`),
    enabled: id.length > 0,
  });
  const viewerId = me.data?.id ?? readUserIdFromToken();
  const mirror = useMirroredCampaign(id, viewerId);
  const local = mirror?.campaign;
  const current =
    remote.data && (!local || remote.data.revision >= local.revision) ? remote.data : undefined;
  const membership = current?.members.find((member) => member.userId === viewerId);
  const missingMember = Boolean(
    mirror && current && viewerId && current.ownerId !== viewerId && !membership,
  );
  const denied = isAccessLostError(remote.error) ? remote.error : remote.failureReason;
  const accessLost =
    mirror?.accessLost === true ||
    isAccessLostError(denied) ||
    isAccessLostError(me.error) ||
    missingMember;
  // Keep Back to Inventory from restoring a revoked campaign before the
  // next cursor pull. Sync clears this marker when access returns.
  const revoked =
    missingMember ||
    (denied instanceof ApiError && (denied.status === 403 || denied.status === 404));
  useEffect(() => {
    if (revoked && viewerId && viewerId === readUserIdFromToken()) {
      void rememberRevokedCampaigns([id]);
    }
  }, [id, revoked, viewerId]);
  const remoteCampaign = mirror && !accessLost ? current : undefined;
  const campaign = accessLost ? undefined : (remoteCampaign ?? local);

  // Keep this identity stable. Rebuilding `[remote.data]` on every render can
  // restart the mirror write and starve sibling Dexie live queries.
  const campaignMirror = useMemo(
    () => (remoteCampaign ? [remoteCampaign] : undefined),
    [remoteCampaign],
  );
  useMirrorCampaigns(campaignMirror);

  const viewerRole: CampaignRole =
    !campaign || !viewerId
      ? 'member'
      : viewerId === campaign.ownerId
        ? 'owner'
        : (membership?.role ?? local?.viewerRole ?? 'member');

  return {
    campaign,
    remoteCampaign,
    viewerId,
    viewerRole,
    canManage: viewerRole === 'owner' || viewerRole === 'manager',
    accessLost,
    isLoading: !accessLost && (!mirror || (!campaign && remote.isLoading)),
    error: accessLost
      ? isAccessLostError(denied)
        ? denied
        : new Error('You no longer have access to this campaign.')
      : remote.error,
  };
}
