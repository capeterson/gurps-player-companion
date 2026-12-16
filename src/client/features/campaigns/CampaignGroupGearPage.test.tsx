import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { campaignHouseRules } from '../../../shared/schemas/campaign.ts';
import { type LocalCampaign, getLocalDb } from '../../db/dexie.ts';
import { getSyncOrchestrator } from '../../sync/orchestrator.ts';
import { syncStateStore } from '../../sync/state.ts';
import { CampaignGroupGearPage } from './CampaignGroupGearPage.tsx';
import type { CampaignWorkspace } from './useCampaignWorkspace.ts';

const state = vi.hoisted(() => ({
  workspace: null as unknown as CampaignWorkspace,
  online: true,
}));
vi.mock('./useCampaignWorkspace.ts', () => ({ useCampaignWorkspace: () => state.workspace }));
vi.mock('../../hooks/useConnectionStatus.ts', () => ({
  useConnectionStatus: () => ({ online: state.online }),
}));
vi.mock('./CampaignWorkspaceHeader.tsx', () => ({ CampaignWorkspaceHeader: () => null }));
vi.mock('../groupGear/GroupGearPanel.tsx', () => ({
  GroupGearPanel: ({ preferredCharacterId }: { preferredCharacterId: string | null }) => (
    <p>Pool for {preferredCharacterId ?? 'nobody'}</p>
  ),
}));

const campaign: LocalCampaign = {
  id: 'camp-1',
  name: 'Lantern Coast',
  description: null,
  ownerId: 'gm',
  pointTarget: null,
  disadvantageCap: null,
  quirkCap: null,
  createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-01T00:00:00.000Z',
  revision: 1,
};

function workspace(overrides: Partial<CampaignWorkspace>): CampaignWorkspace {
  return {
    campaign,
    remoteCampaign: undefined,
    viewerId: 'viewer',
    viewerRole: 'member',
    canManage: false,
    isLoading: false,
    accessLost: false,
    error: null,
    ...overrides,
  };
}

function renderPage(path = '/campaigns/camp-1/group-gear') {
  return render(
    <QueryClientProvider client={new QueryClient()}>
      <MemoryRouter initialEntries={[path]}>
        <Routes>
          <Route path="/campaigns/:id/group-gear" element={<CampaignGroupGearPage />} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  state.online = true;
});

afterEach(() => {
  vi.restoreAllMocks();
});

it('explains a deep link to a campaign with group gear turned off', () => {
  state.workspace = workspace({
    campaign: { ...campaign, houseRules: campaignHouseRules.parse({ ruleSet: 'none' }) },
  });
  renderPage();
  expect(screen.getByText('Group gear is turned off for this campaign.')).toBeVisible();
  expect(screen.getByRole('link', { name: 'Campaign overview' })).toHaveAttribute(
    'href',
    '/campaigns/camp-1',
  );
  expect(screen.queryByText(/^Pool for/)).not.toBeInTheDocument();
});

it('shows the pool for J Talisar campaigns with the linking character preferred', async () => {
  await getLocalDb().syncCursors.put({ entityClass: 'campaign_shared_item', revision: 0 });
  state.workspace = workspace({
    campaign: { ...campaign, houseRules: campaignHouseRules.parse({ ruleSet: 'j_talisar' }) },
  });
  renderPage('/campaigns/camp-1/group-gear?character=char-9');
  expect(await screen.findByText('Pool for char-9')).toBeVisible();
  expect(screen.queryByText('Group gear is turned off for this campaign.')).not.toBeInTheDocument();
});

it('asks to connect instead of showing an empty pool when nothing is cached offline', () => {
  state.online = false;
  state.workspace = workspace({ campaign: undefined });
  renderPage();
  expect(screen.getByText('Connect to load group gear.')).toBeVisible();
  expect(screen.queryByText(/^Pool for/)).not.toBeInTheDocument();
});

it('distinguishes an offline upgrade from a downloaded empty pool', async () => {
  state.online = false;
  state.workspace = workspace({
    campaign: { ...campaign, houseRules: campaignHouseRules.parse({ groupGear: true }) },
  });
  renderPage();
  expect(await screen.findByText('Connect to load group gear.')).toBeVisible();
  expect(screen.queryByText(/^Pool for/)).not.toBeInTheDocument();
  await getLocalDb().syncCursors.put({ entityClass: 'campaign_shared_item', revision: 0 });
  expect(await screen.findByText('Pool for nobody')).toBeVisible();
});

it('retries a failed first download and waits for the pool before showing it', async () => {
  state.workspace = workspace({
    campaign: { ...campaign, houseRules: campaignHouseRules.parse({ groupGear: true }) },
  });
  vi.spyOn(syncStateStore, 'status', 'get').mockReturnValue({
    state: 'error',
    error: { reason: 'Download interrupted', at: '2026-01-01T00:00:00Z' },
  });
  vi.spyOn(getSyncOrchestrator(), 'triggerCursorPull').mockImplementation(async () => {
    await getLocalDb().syncCursors.put({ entityClass: 'campaign_shared_item', revision: 0 });
  });
  renderPage();
  expect(await screen.findByRole('alert')).toHaveTextContent('Download interrupted');
  expect(screen.queryByText(/^Pool for/)).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
  expect(await screen.findByText('Pool for nobody')).toBeVisible();
});
