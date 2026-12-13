import { Navigate } from 'react-router-dom';
import { guestCampaignId, useIsGuestSession } from '../../lib/guestSession.ts';
import { CharactersPage } from '../characters/CharactersPage.tsx';

/** The signed-in home is the characters listing; a guest's is the preview campaign. */
export function HomePage() {
  const guest = useIsGuestSession();
  const previewCampaignId = guest ? guestCampaignId() : null;
  if (previewCampaignId) return <Navigate to={`/campaigns/${previewCampaignId}`} replace />;
  return <CharactersPage />;
}
