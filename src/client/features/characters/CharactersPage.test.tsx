import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, useLocation } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { api } from '../../lib/api.ts';
import { connectionStore } from '../../lib/connectionState.ts';
import { ToastProvider } from '../../lib/toast.tsx';
import { enqueueCreate, enqueueDelete, newClientId } from '../../sync/outbox.ts';
import { CharactersPage } from './CharactersPage.tsx';
import { useCharactersList } from './useCharacterDetail.ts';

vi.mock('./useCharacterDetail.ts', () => ({ useCharactersList: vi.fn() }));
vi.mock('../../lib/api.ts', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../lib/api.ts')>()),
  api: vi.fn(),
}));
vi.mock('../../sync/outbox.ts', () => ({
  enqueueCreate: vi.fn(),
  enqueueDelete: vi.fn(),
  newClientId: vi.fn(),
}));
vi.mock('../../sync/orchestrator.ts', () => ({
  getSyncOrchestrator: () => ({ syncNow: vi.fn() }),
}));
vi.mock('../../lib/tokenStore.ts', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../lib/tokenStore.ts')>()),
  readUserIdFromToken: () => 'user-1',
}));

function Location() {
  const location = useLocation();
  return <output aria-label="Current route">{location.pathname}</output>;
}

function renderPage() {
  vi.mocked(api).mockResolvedValue({ displayName: 'Ada' });
  return render(
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
    >
      <MemoryRouter initialEntries={['/characters']}>
        <ToastProvider>
          <Location />
          <CharactersPage />
        </ToastProvider>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

describe('CharactersPage creation', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(useCharactersList).mockReturnValue([]);
    vi.mocked(newClientId).mockReturnValue('new-character');
    vi.mocked(enqueueCreate).mockResolvedValue(undefined);
  });

  it('does not enqueue a blank or whitespace-only name', () => {
    renderPage();
    fireEvent.change(screen.getByRole('textbox', { name: 'New character name' }), {
      target: { value: '   ' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Create' }));

    expect(enqueueCreate).not.toHaveBeenCalled();
    expect(screen.getByLabelText('Current route')).toHaveTextContent('/characters');
  });

  it('ignores duplicate submits while a create is still saving', async () => {
    let finish!: () => void;
    vi.mocked(enqueueCreate).mockReturnValue(
      new Promise<void>((resolve) => {
        finish = resolve;
      }),
    );
    renderPage();
    fireEvent.change(screen.getByRole('textbox', { name: 'New character name' }), {
      target: { value: 'Marin' },
    });
    const form = screen.getByRole('button', { name: 'Create' }).closest('form');
    if (!form) throw new Error('Character form is missing');

    fireEvent.submit(form);
    fireEvent.submit(form);

    expect(enqueueCreate).toHaveBeenCalledTimes(1);
    await act(async () => {
      finish();
      await Promise.resolve();
    });
    expect(await screen.findByLabelText('Current route')).toHaveTextContent(
      '/characters/new-character',
    );
  });

  it('keeps a new name typed during a slow create and stays on the list', async () => {
    let finish!: () => void;
    vi.mocked(enqueueCreate).mockReturnValue(
      new Promise<void>((resolve) => {
        finish = resolve;
      }),
    );
    renderPage();
    const input = screen.getByRole('textbox', { name: 'New character name' });
    fireEvent.change(input, { target: { value: 'Marin' } });
    const form = input.closest('form');
    if (!form) throw new Error('Character form is missing');
    fireEvent.submit(form);

    fireEvent.change(input, { target: { value: 'The next hero' } });
    await act(async () => {
      finish();
      await Promise.resolve();
    });

    expect(await screen.findByDisplayValue('The next hero')).toBeInTheDocument();
    expect(screen.getByLabelText('Current route')).toHaveTextContent('/characters');
    expect(enqueueCreate).toHaveBeenCalledTimes(1);
  });
});

describe('CharactersPage deletion', () => {
  afterEach(() => vi.restoreAllMocks());
  const row = (id: string, name: string, ownerId: string) => ({
    id,
    ownerId,
    campaignId: null,
    campaignName: null,
    name,
    portraitAssetId: null,
    st: 10,
    dx: 10,
    iq: 10,
    ht: 10,
    updatedAt: '2026-11-01T00:00:00.000Z',
    revision: 1,
    saved: true,
  });

  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(enqueueDelete).mockResolvedValue(undefined);
    vi.mocked(useCharactersList).mockReturnValue([
      row('mine', 'Aldric Thorne', 'user-1'),
      row('theirs', 'Mira the Quick', 'user-2'),
    ]);
  });

  it('lists the viewer’s characters above those shared by others', () => {
    renderPage();
    const shared = screen.getByRole('region', { name: 'Shared with you' });
    expect(within(shared).getByRole('link', { name: 'Mira the Quick' })).toBeInTheDocument();
    expect(within(shared).queryByRole('link', { name: 'Aldric Thorne' })).not.toBeInTheDocument();
    const mine = screen.getByRole('link', { name: 'Aldric Thorne' });
    expect(mine.compareDocumentPosition(shared) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(
      screen.queryByRole('heading', { name: 'Create your first character' }),
    ).not.toBeInTheDocument();
  });

  it('offers the first-character prompt when only shared characters are listed', () => {
    vi.mocked(useCharactersList).mockReturnValue([row('theirs', 'Mira the Quick', 'user-2')]);
    renderPage();
    expect(
      screen.getByRole('heading', { name: 'Create your first character' }),
    ).toBeInTheDocument();
    expect(screen.getByRole('region', { name: 'Shared with you' })).toBeInTheDocument();
  });

  it('offers Delete only on characters the viewer owns', () => {
    renderPage();
    expect(screen.getByLabelText('Actions for Aldric Thorne')).toBeInTheDocument();
    expect(screen.queryByLabelText('Actions for Mira the Quick')).not.toBeInTheDocument();
  });

  it('opens share links from the actions menu and returns focus to it', async () => {
    const user = userEvent.setup();
    renderPage();
    vi.mocked(api).mockResolvedValue([]);
    const trigger = screen.getByLabelText('Actions for Aldric Thorne');
    await user.click(trigger);
    await user.click(screen.getByRole('button', { name: 'Share…' }));
    const dialog = await screen.findByRole('dialog', { name: 'Share character' });
    expect(await within(dialog).findByText('No share links yet.')).toBeInTheDocument();
    expect(api).toHaveBeenCalledWith('/characters/mine/shares', expect.anything());
    await user.click(within(dialog).getByRole('button', { name: 'Close' }));
    expect(screen.queryByRole('dialog', { name: 'Share character' })).not.toBeInTheDocument();
    await waitFor(() => expect(trigger).toHaveFocus());
  });

  it('withholds Share until a new character has synced', async () => {
    vi.mocked(useCharactersList).mockReturnValue([
      { ...row('mine', 'Aldric Thorne', 'user-1'), revision: 0, saved: false },
    ]);
    const user = userEvent.setup();
    renderPage();
    await user.click(screen.getByLabelText('Actions for Aldric Thorne'));
    expect(screen.queryByRole('button', { name: 'Share…' })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Delete…' })).toBeInTheDocument();
  });

  it('confirms, queues the delete and offers Undo', async () => {
    const user = userEvent.setup();
    renderPage();
    await user.click(screen.getByLabelText('Actions for Aldric Thorne'));
    await user.click(screen.getByRole('button', { name: 'Delete…' }));
    const dialog = await screen.findByRole('dialog', { name: 'Delete character?' });
    expect(within(dialog).getByText(/permanently deleted after 30 days/)).toBeInTheDocument();
    expect(enqueueDelete).not.toHaveBeenCalled();
    await user.click(within(dialog).getByRole('button', { name: 'Delete' }));
    await waitFor(() =>
      expect(enqueueDelete).toHaveBeenCalledWith(
        expect.objectContaining({ entityClass: 'character', entityId: 'mine' }),
      ),
    );
    expect(await screen.findByText('Deleted Aldric Thorne')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Undo' })).toBeInTheDocument();
  });

  it('explains reconnecting and the recycle bin instead of offering an unusable Undo offline', async () => {
    vi.spyOn(connectionStore, 'status', 'get').mockReturnValue({
      manualOffline: false,
      deviceOnline: false,
      online: false,
    });
    const user = userEvent.setup();
    renderPage();
    await user.click(screen.getByLabelText('Actions for Aldric Thorne'));
    await user.click(screen.getByRole('button', { name: 'Delete…' }));
    const dialog = await screen.findByRole('dialog', { name: 'Delete character?' });
    await user.click(within(dialog).getByRole('button', { name: 'Delete' }));
    expect(
      await screen.findByText(/Reconnect to finish.*recycle bin.*30 days/),
    ).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Undo' })).toBeNull();
    expect(enqueueDelete).toHaveBeenCalledOnce();
  });

  it('keeps the character when the confirmation is cancelled', async () => {
    const user = userEvent.setup();
    renderPage();
    await user.click(screen.getByLabelText('Actions for Aldric Thorne'));
    await user.click(screen.getByRole('button', { name: 'Delete…' }));
    const dialog = await screen.findByRole('dialog', { name: 'Delete character?' });
    await user.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    expect(enqueueDelete).not.toHaveBeenCalled();
  });
});
