/**
 * /campaigns/:id/library — per-campaign library wrapper around the
 * existing optimized LibraryPage inside the shared campaign workspace.
 */

import { Link, useParams } from 'react-router-dom';
import { LibraryPage } from '../library/LibraryPage.tsx';
import { CampaignWorkspaceHeader } from './CampaignWorkspaceHeader.tsx';
import { useCampaignWorkspace } from './useCampaignWorkspace.ts';

export function CampaignLibraryPage() {
  const { id = '' } = useParams<{ id: string }>();
  const workspace = useCampaignWorkspace(id);
  if (!id) return <p className="alert alert-error">Missing campaign id.</p>;
  if (workspace.isLoading) return <p className="text-sm text-base-content/60">Loading campaign…</p>;
  if (!workspace.campaign)
    return <p className="alert alert-error">{workspace.error?.message ?? 'Campaign not found.'}</p>;

  return (
    <div className="mx-auto max-w-[96rem] space-y-6">
      <CampaignWorkspaceHeader campaignId={id} workspace={workspace} />
      <div className="mx-auto flex max-w-5xl justify-end">
        <Link className="btn btn-sm" to={`/campaigns/${id}/library-transfer`}>
          Import &amp; export
        </Link>
      </div>
      <LibraryPage campaignId={id} />
    </div>
  );
}
