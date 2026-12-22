import { render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { describe, expect, it, vi } from 'vitest';
import { campaignHouseRules } from '../../../shared/schemas/campaign.ts';
import type { LocalCampaign } from '../../db/dexie.ts';
import { getLocalDb } from '../../db/dexie.ts';
import { writeStoredDraft } from '../../drafts/draftStore.ts';
import { ToastProvider } from '../../lib/toast.tsx';
import { tokenStore } from '../../lib/tokenStore.ts';
import { CampaignWorkspaceHeader } from './CampaignWorkspaceHeader.tsx';
import type { CampaignWorkspace } from './useCampaignWorkspace.ts';

vi.mock('../../lib/api.ts', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../lib/api.ts')>()),
  api: vi.fn().mockResolvedValue({ enabled: false }),
}));

const campaign: LocalCampaign = {
  id: 'camp-1',
  name: 'The Lantern Coast',
  description: 'A coast of storms and old magic.',
  ownerId: 'owner',
  pointTarget: 250,
  disadvantageCap: 50,
  quirkCap: 5,
  manaLevel: 'normal',
  techLevel: 3,
  enforceAttributeCaps: true,
  shareCharacterSheets: true,
  allowGmCharacterEditing: false,
  experimentalTurnTracker: true,
  viewerRole: 'member',
  createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-01T00:00:00.000Z',
  revision: 1,
};

function workspace(overrides: Partial<CampaignWorkspace> = {}): CampaignWorkspace {
  return {
    campaign,
    remoteCampaign: undefined,
    viewerId: 'member',
    viewerRole: 'member',
    canManage: false,
    accessLost: false,
    isLoading: false,
    error: null,
    ...overrides,
  };
}

describe('CampaignWorkspaceHeader', () => {
  it('shows consistent campaign navigation from the local mirror and marks the current page', () => {
    render(
      <ToastProvider>
        <MemoryRouter initialEntries={['/campaigns/camp-1/library']}>
          <CampaignWorkspaceHeader campaignId="camp-1" workspace={workspace()} />
        </MemoryRouter>
      </ToastProvider>,
    );

    expect(screen.getByRole('link', { name: 'The Lantern Coast' })).toHaveAttribute(
      'href',
      '/campaigns/camp-1',
    );
    expect(screen.getByRole('navigation', { name: 'Campaign sections' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Overview' })).toHaveAttribute(
      'href',
      '/campaigns/camp-1',
    );
    expect(screen.getByRole('link', { name: 'Adventure log' })).toHaveAttribute(
      'href',
      '/campaigns/camp-1/log',
    );
    expect(screen.getByRole('link', { name: 'Library' })).toHaveAttribute('aria-current', 'page');
    expect(screen.queryByRole('link', { name: 'Import & export' })).not.toBeInTheDocument();
    expect(screen.queryByLabelText('Campaign details')).not.toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'History' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Encounters' })).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'GM dashboard' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Settings' })).not.toBeInTheDocument();
  });

  it('keeps Library current on the library transfer route', () => {
    render(
      <ToastProvider>
        <MemoryRouter initialEntries={['/campaigns/camp-1/library-transfer']}>
          <CampaignWorkspaceHeader campaignId="camp-1" workspace={workspace()} />
        </MemoryRouter>
      </ToastProvider>,
    );

    expect(screen.getByRole('link', { name: 'Library' })).toHaveAttribute('aria-current', 'page');
    expect(screen.getByRole('link', { name: 'Library' })).toHaveAttribute(
      'href',
      '/campaigns/camp-1/library',
    );
    expect(screen.getByRole('link', { name: 'Overview' })).not.toHaveAttribute('aria-current');
  });

  it('reveals staff navigation and keeps settings available for offline cover edits', () => {
    render(
      <ToastProvider>
        <MemoryRouter initialEntries={['/campaigns/camp-1/gm']}>
          <CampaignWorkspaceHeader
            campaignId="camp-1"
            workspace={workspace({ viewerRole: 'owner', canManage: true })}
          />
        </MemoryRouter>
      </ToastProvider>,
    );

    expect(screen.getByRole('link', { name: 'GM dashboard' })).toHaveAttribute(
      'aria-current',
      'page',
    );
    expect(screen.getByRole('button', { name: 'Settings' })).toBeEnabled();
    expect(screen.queryByLabelText('Upload campaign cover')).not.toBeInTheDocument();
    expect(screen.queryByText(/Image uploads are unavailable/)).not.toBeInTheDocument();
  });

  it('reveals a late-shown current tab in the strip without retaking the user scroll', () => {
    const tree = (overrides: Partial<CampaignWorkspace>) => (
      <ToastProvider>
        <MemoryRouter initialEntries={['/campaigns/camp-1/gm']}>
          <CampaignWorkspaceHeader campaignId="camp-1" workspace={workspace(overrides)} />
        </MemoryRouter>
      </ToastProvider>
    );
    // jsdom has no layout: a 300px strip whose GM dashboard tab sits at 400–480px.
    const rect = vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (
      this: Element,
    ) {
      const [left, right] =
        this.getAttribute('aria-label') === 'Campaign sections'
          ? [0, 300]
          : this.textContent === 'GM dashboard'
            ? [400, 480]
            : [0, 0];
      return { left, right, x: left, width: right - left } as DOMRect;
    });
    try {
      const { rerender } = render(tree({ canManage: false }));
      const strip = screen.getByRole('navigation', { name: 'Campaign sections' });
      let scrollLeft = 0;
      Object.defineProperty(strip, 'scrollLeft', {
        get: () => scrollLeft,
        set: (value: number) => {
          scrollLeft = value;
        },
      });
      expect(screen.queryByRole('link', { name: 'GM dashboard' })).not.toBeInTheDocument();

      // Manage permission arrives after the first render: the current tab appears.
      rerender(tree({ viewerRole: 'manager', canManage: true }));
      expect(screen.getByRole('link', { name: 'GM dashboard' })).toHaveAttribute(
        'aria-current',
        'page',
      );
      expect(scrollLeft).toBe(180);

      // The user scrolls the strip back; an update with the same tabs leaves it there.
      scrollLeft = 0;
      rerender(tree({ viewerRole: 'owner', canManage: true }));
      expect(scrollLeft).toBe(0);
    } finally {
      rect.mockRestore();
    }
  });

  it('marks Library and Adventure log only when this campaign holds their drafts', async () => {
    tokenStore.write({
      accessToken: `h.${btoa(JSON.stringify({ sub: 'a1' }))}.s`,
      refreshToken: 'refresh',
      accessTokenExpiresIn: 900,
    });
    await getLocalDb().workingDrafts.clear();
    const sessionId = tokenStore.read()?.sessionId as string;
    const put = (kind: string, campaignId: string, entityId: string) =>
      writeStoredDraft({
        accountId: 'a1',
        sessionId,
        writerId: 'w',
        scope: { campaignId, characterId: null, kind, target: { entityId } },
        label: 'Draft',
        state: { changes: { title: 'x' }, base: { title: '' } },
      });
    await put('library.campaign_library_skill', 'camp-1', 'skill-1');
    await put('adventure_log.entry', 'other-campaign', 'e1');

    render(
      <ToastProvider>
        <MemoryRouter initialEntries={['/campaigns/camp-1']}>
          <CampaignWorkspaceHeader campaignId="camp-1" workspace={workspace()} />
        </MemoryRouter>
      </ToastProvider>,
    );

    await waitFor(() =>
      expect(screen.getByRole('link', { name: /Library/ })).toHaveTextContent(
        'Library (unsaved draft)',
      ),
    );
    expect(screen.getByRole('link', { name: 'Adventure log' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'History' })).toBeInTheDocument();

    await put('adventure_log.entry', 'camp-1', 'e2');
    expect(
      await screen.findByRole('link', { name: 'Adventure log (unsaved draft)' }),
    ).toBeVisible();
    expect(screen.getByRole('link', { name: 'Overview' })).toBeInTheDocument();
  });

  it('marks no section when the campaign id is unset, even with drafts elsewhere', async () => {
    tokenStore.write({
      accessToken: `h.${btoa(JSON.stringify({ sub: 'a1' }))}.s`,
      refreshToken: 'refresh',
      accessTokenExpiresIn: 900,
    });
    await getLocalDb().workingDrafts.clear();
    const sessionId = tokenStore.read()?.sessionId as string;
    await writeStoredDraft({
      accountId: 'a1',
      sessionId,
      writerId: 'w',
      scope: {
        campaignId: 'camp-1',
        characterId: null,
        kind: 'adventure_log.entry',
        target: { entityId: 'e1' },
      },
      label: 'Draft',
      state: { changes: { title: 'x' }, base: { title: '' } },
    });

    await writeStoredDraft({
      accountId: 'a1',
      sessionId,
      writerId: 'w',
      scope: {
        campaignId: null,
        characterId: null,
        kind: 'library.campaign_library_skill',
        target: { entityId: 'loose' },
      },
      label: 'Draft',
      state: { changes: { title: 'x' }, base: { title: '' } },
    });

    render(
      <ToastProvider>
        <MemoryRouter initialEntries={['/campaigns/camp-1']}>
          <CampaignWorkspaceHeader campaignId="" workspace={workspace()} />
        </MemoryRouter>
      </ToastProvider>,
    );

    await waitFor(() => expect(screen.getByRole('link', { name: 'Library' })).toBeInTheDocument());
    expect(screen.getByRole('link', { name: 'Adventure log' })).toBeInTheDocument();
    expect(screen.queryByText(/unsaved draft/)).not.toBeInTheDocument();
  });
  it('shows Group gear between Adventure log and Library only when the campaign enables it', () => {
    const { unmount } = render(
      <ToastProvider>
        <MemoryRouter initialEntries={['/campaigns/camp-1']}>
          <CampaignWorkspaceHeader campaignId="camp-1" workspace={workspace()} />
        </MemoryRouter>
      </ToastProvider>,
    );
    expect(screen.queryByRole('link', { name: 'Group gear' })).not.toBeInTheDocument();
    unmount();

    const enabled = { ...campaign, houseRules: campaignHouseRules.parse({ ruleSet: 'j_talisar' }) };
    render(
      <ToastProvider>
        <MemoryRouter initialEntries={['/campaigns/camp-1/group-gear']}>
          <CampaignWorkspaceHeader
            campaignId="camp-1"
            workspace={workspace({ campaign: enabled })}
          />
        </MemoryRouter>
      </ToastProvider>,
    );
    const tabs = screen
      .getAllByRole('link')
      .filter((link) => link.closest('nav[aria-label="Campaign sections"]'))
      .map((link) => link.textContent);
    expect(tabs.slice(0, 4)).toEqual(['Overview', 'Adventure log', 'Group gear', 'Library']);
    expect(screen.getByRole('link', { name: 'Group gear' })).toHaveAttribute(
      'aria-current',
      'page',
    );
    expect(screen.getByRole('link', { name: 'Group gear' })).toHaveAttribute(
      'href',
      '/campaigns/camp-1/group-gear',
    );
  });
});
