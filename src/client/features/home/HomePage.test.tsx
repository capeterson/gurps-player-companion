import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { api } from '../../lib/api.ts';
import { ToastProvider } from '../../lib/toast.tsx';
import type * as TokenStore from '../../lib/tokenStore.ts';
import { tokenStore } from '../../lib/tokenStore.ts';
import { useCharactersList } from '../characters/useCharacterDetail.ts';
import { HomePage } from './HomePage.tsx';

vi.mock('../../lib/api.ts', () => ({ api: vi.fn() }));
vi.mock('../characters/useCharacterDetail.ts', () => ({ useCharactersList: vi.fn() }));
vi.mock('../../lib/tokenStore.ts', async (importOriginal) => ({
  ...(await importOriginal<typeof TokenStore>()),
  readUserIdFromToken: () => 'user-1',
}));
vi.mock('../../sync/outbox.ts', () => ({
  enqueueCreate: vi.fn(),
  enqueueDelete: vi.fn(),
  newClientId: vi.fn(),
}));
vi.mock('../../sync/orchestrator.ts', () => ({
  getSyncOrchestrator: () => ({ syncNow: vi.fn() }),
}));

function renderPage() {
  return render(
    <QueryClientProvider
      client={
        new QueryClient({
          defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
        })
      }
    >
      <ToastProvider>
        <MemoryRouter>
          <Routes>
            <Route path="/" element={<HomePage />} />
            <Route path="/campaigns/:id" element={<h1>Preview campaign</h1>} />
          </Routes>
        </MemoryRouter>
      </ToastProvider>
    </QueryClientProvider>,
  );
}

describe('HomePage', () => {
  afterEach(() => tokenStore.clear());

  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(api).mockResolvedValue({
      id: 'user-1',
      email: 'ada@example.com',
      displayName: 'Ada',
    });
    vi.mocked(useCharactersList).mockReturnValue([
      {
        id: 'character-1',
        ownerId: 'user-1',
        campaignId: null,
        campaignName: null,
        name: 'Marin',
        st: 11,
        dx: 12,
        iq: 13,
        ht: 10,
        updatedAt: '2026-09-15T12:00:00.000Z',
        revision: 1,
        saved: true,
      },
    ]);
  });

  it('is the characters listing: welcome, creation form and recent-first cards', async () => {
    const character = vi.mocked(useCharactersList)()?.[0];
    if (!character) throw new Error('Missing character fixture');
    // useCharactersList returns rows most recently updated first.
    vi.mocked(useCharactersList).mockReturnValue([
      { ...character, id: 'character-2', name: 'Tamsin', updatedAt: '2026-09-16T12:00:00.000Z' },
      character,
    ]);
    renderPage();

    expect(await screen.findByText('Welcome, Ada')).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Your characters', level: 1 })).toBeInTheDocument();
    expect(screen.getByRole('textbox', { name: 'New character name' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Create' })).toBeInTheDocument();
    expect(
      screen.getAllByRole('link', { name: /Marin|Tamsin/ }).map((link) => link.textContent),
    ).toEqual([expect.stringContaining('Tamsin'), expect.stringContaining('Marin')]);
    expect(screen.getByRole('link', { name: /Marin/ })).toHaveAttribute(
      'href',
      '/characters/character-1',
    );
    expect(screen.queryByRole('heading', { name: 'Create your first character' })).toBeNull();
    expect(screen.queryByRole('link', { name: 'Open Sheet' })).not.toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'Adventure Log' })).not.toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'Campaigns' })).not.toBeInTheDocument();
  });

  it('links the campaign name separately from the character card', async () => {
    const character = vi.mocked(useCharactersList)()?.[0];
    if (!character) throw new Error('Missing character fixture');
    vi.mocked(useCharactersList).mockReturnValue([
      { ...character, campaignId: 'campaign-1', campaignName: 'The Long March' },
    ]);

    renderPage();

    expect(await screen.findByRole('link', { name: 'The Long March' })).toHaveAttribute(
      'href',
      '/campaigns/campaign-1',
    );
  });

  it('labels the creation form for a first character when the local list is empty', async () => {
    vi.mocked(useCharactersList).mockReturnValue([]);

    renderPage();

    expect(
      await screen.findByRole('form', { name: 'Create your first character' }),
    ).toContainElement(screen.getByRole('textbox', { name: 'New character name' }));
    expect(screen.queryByText('No characters yet.')).toBeNull();
    expect(screen.queryByRole('link', { name: 'Create your first character' })).toBeNull();
  });

  it('sends a guest to the preview campaign instead of an empty personal dashboard', async () => {
    vi.mocked(useCharactersList).mockReturnValue([]);
    tokenStore.write({
      accessToken: 'guest',
      refreshToken: '',
      accessTokenExpiresIn: 7200,
      guest: { campaignId: 'preview-campaign' },
    });

    renderPage();

    expect(await screen.findByRole('heading', { name: 'Preview campaign' })).toBeInTheDocument();
    expect(screen.queryByRole('textbox', { name: 'New character name' })).toBeNull();
  });
});
