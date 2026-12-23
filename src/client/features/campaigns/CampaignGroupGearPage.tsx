/**
 * /campaigns/:id/group-gear — the campaign's shared inventory when the
 * campaign enables it. Reads the local mirror, so cached pools stay usable
 * offline; `?character=<id>` names the sheet that linked here, preferred as
 * the Take destination.
 */

import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useLiveQuery } from 'dexie-react-hooks';
import { Link, useParams, useSearchParams } from 'react-router-dom';
import { groupGearEnabled } from '../../../shared/domain/campaignRules.ts';
import { QueryReadError } from '../../components/ui/QueryReadError.tsx';
import { getLocalDb } from '../../db/dexie.ts';
import { useConnectionStatus } from '../../hooks/useConnectionStatus.ts';
import { useIsGuestSession } from '../../lib/guestSession.ts';
import { isNetworkError } from '../../lib/networkErrors.ts';
import { getSyncOrchestrator } from '../../sync/orchestrator.ts';
import { useSyncStatus } from '../../sync/useSyncIndicatorState.ts';
import { GroupGearPanel } from '../groupGear/GroupGearPanel.tsx';
import { GROUP_GEAR_CHARACTER_PARAM } from '../groupGear/groupGearRoute.ts';
import { CampaignWorkspaceHeader } from './CampaignWorkspaceHeader.tsx';
import { useCampaignWorkspace } from './useCampaignWorkspace.ts';

function PendingGroupGear({ online }: { online: boolean }) {
  const { error } = useSyncStatus();
  const retry = useMutation({
    mutationFn: () => getSyncOrchestrator().triggerCursorPull(false, true),
  });
  if (!online) return <output className="text-sm text-muted">Connect to load group gear.</output>;
  if (!retry.isPending && (retry.error || error)) {
    return (
      <QueryReadError
        label="group gear"
        error={retry.error ?? new Error(error?.reason)}
        onRetry={() => retry.mutate()}
      />
    );
  }
  return <output className="text-sm text-muted">Loading group gear…</output>;
}

export function CampaignGroupGearPage() {
  const { id = '' } = useParams<{ id: string }>();
  const [searchParams] = useSearchParams();
  const workspace = useCampaignWorkspace(id);
  const { online } = useConnectionStatus();
  const guest = useIsGuestSession();
  const queryClient = useQueryClient();
  const { campaign, remoteCampaign, error } = workspace;
  const enabled = groupGearEnabled(campaign?.houseRules);
  // A pre-upgrade device may know the campaign but not its pool. A cursor
  // (including revision zero) confirms an empty read. A cursor reset must
  // not hide existing rows while sync backfills.
  const pool = useLiveQuery(async () => {
    if (!enabled) return undefined;
    const db = getLocalDb();
    const cursor = await db.syncCursors.get('campaign_shared_item');
    const cached =
      cursor !== undefined ||
      (await db.campaignSharedItems.where('campaignId').equals(id).limit(1).count()) > 0;
    return { id, cached };
  }, [enabled, id]);
  if (!id) return <p className="alert alert-error">Missing campaign id.</p>;
  if (workspace.accessLost)
    return (
      <p className="alert alert-error" role="alert">
        You no longer have access to this campaign.
      </p>
    );
  if (workspace.isLoading) return <output className="text-sm text-muted">Loading campaign…</output>;
  const readError = error && !isNetworkError(error) && (
    <QueryReadError
      label="group gear"
      error={error}
      onRetry={() =>
        void queryClient.invalidateQueries({ queryKey: ['campaigns', id], exact: true })
      }
    />
  );
  if (!campaign) {
    if (readError) return readError;
    if (!online || isNetworkError(error))
      return <output className="text-sm text-muted">Connect to load group gear.</output>;
    return <p className="alert alert-error">Campaign not found.</p>;
  }

  return (
    <div className="mx-auto max-w-[96rem] space-y-6">
      <CampaignWorkspaceHeader campaignId={id} workspace={workspace} />
      {readError}
      {!enabled ? (
        <section className="card rounded-2xl border border-base-300/60 bg-base-100 p-6">
          <p>Group gear is turned off for this campaign.</p>
          <Link className="link mt-2 inline-block" to={`/campaigns/${id}`}>
            Campaign overview
          </Link>
        </section>
      ) : pool?.id !== id ? (
        <output className="text-sm text-muted">Loading group gear…</output>
      ) : !pool.cached ? (
        !readError && <PendingGroupGear key={id} online={online} />
      ) : (
        <GroupGearPanel
          key={id}
          campaignId={id}
          canEdit={!guest && workspace.viewerId !== null}
          viewerId={workspace.viewerId}
          enforceLegalityClass={campaign.enforceLegalityClass !== false}
          campaign={{
            ownerId: campaign.ownerId,
            viewerRole: workspace.viewerRole,
            allowGmCharacterEditing: campaign.allowGmCharacterEditing ?? false,
          }}
          members={remoteCampaign?.members}
          preferredCharacterId={searchParams.get(GROUP_GEAR_CHARACTER_PARAM)}
        />
      )}
    </div>
  );
}
