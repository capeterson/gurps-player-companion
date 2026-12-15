import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError, api } from '../../lib/api.ts';
import { ToastProvider } from '../../lib/toast.tsx';
import { SettingsPage } from './SettingsPage.tsx';

const mockNavigate = vi.hoisted(() => vi.fn());
vi.mock('react-router-dom', async (importOriginal) => ({
  ...(await importOriginal<typeof import('react-router-dom')>()),
  useNavigate: () => mockNavigate,
}));
vi.mock('../../lib/api.ts', async (original) => ({
  ...(await original<typeof import('../../lib/api.ts')>()),
  api: vi.fn(),
}));
vi.mock('../../lib/passkeys.ts', () => ({
  passkeysSupported: () => true,
  createPasskey: vi.fn(),
}));
vi.mock('./AppearanceSection.tsx', () => ({ AppearanceSection: () => null }));
vi.mock('./NotificationsSection.tsx', () => ({ NotificationsSection: () => null }));
vi.mock('./ExperimentalFeaturesSection.tsx', () => ({ ExperimentalFeaturesSection: () => null }));
vi.mock('./ApiKeysSection.tsx', () => ({ ApiKeysSection: () => null }));
vi.mock('./ConnectedAppsSection.tsx', () => ({ ConnectedAppsSection: () => null }));

beforeAll(() => {
  HTMLDialogElement.prototype.showModal = function () {
    this.setAttribute('open', '');
  };
  HTMLDialogElement.prototype.close = function () {
    this.removeAttribute('open');
  };
});

const passkey = {
  id: 'pk-1',
  name: 'Work laptop',
  createdAt: '2026-01-01T00:00:00.000Z',
  lastUsedAt: null,
};

function mount() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  render(
    <QueryClientProvider client={client}>
      <MemoryRouter>
        <ToastProvider>
          <SettingsPage />
        </ToastProvider>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

function route(handler: (path: string, method: string) => unknown) {
  vi.mocked(api).mockImplementation(
    async (path, options) => handler(path, options?.method ?? 'GET') as never,
  );
}

beforeEach(() => vi.clearAllMocks());

describe('Settings passkeys', () => {
  it('names the passkey in its button and confirms before removing it', async () => {
    let removed = false;
    route((path, method) => {
      if (path === '/auth/passkeys/pk-1' && method === 'DELETE') {
        removed = true;
        return undefined;
      }
      if (path === '/auth/passkeys') return removed ? [] : [passkey];
      return { id: 'user-1' };
    });
    const user = userEvent.setup();
    mount();

    await user.click(await screen.findByRole('button', { name: 'Remove passkey Work laptop' }));
    const dialog = screen.getByRole('dialog', { name: 'Remove passkey' });
    expect(dialog).toHaveTextContent('Work laptop');
    expect(api).not.toHaveBeenCalledWith('/auth/passkeys/pk-1', { method: 'DELETE' });

    await user.click(within(dialog).getByRole('button', { name: 'Remove' }));
    expect(await screen.findByText('No passkeys yet.')).toBeInTheDocument();
    expect(api).toHaveBeenCalledWith('/auth/passkeys/pk-1', { method: 'DELETE' });
  });

  it('keeps the passkey when removal is cancelled', async () => {
    route((path) => (path === '/auth/passkeys' ? [passkey] : { id: 'user-1' }));
    const user = userEvent.setup();
    mount();

    await user.click(await screen.findByRole('button', { name: 'Remove passkey Work laptop' }));
    await user.click(
      within(screen.getByRole('dialog', { name: 'Remove passkey' })).getByRole('button', {
        name: 'Cancel',
      }),
    );
    expect(api).not.toHaveBeenCalledWith('/auth/passkeys/pk-1', { method: 'DELETE' });
    expect(screen.getByText('Work laptop')).toBeInTheDocument();
  });

  it('offers explicit sign-in back to Passkeys when recent authentication is required', async () => {
    route((path, method) => {
      if (path === '/auth/passkeys/register/options' && method === 'POST') {
        throw new ApiError(403, 'recent authentication required');
      }
      if (path === '/auth/passkeys') return [];
      return { id: 'user-1' };
    });
    const user = userEvent.setup();
    mount();

    await user.click(await screen.findByRole('button', { name: 'Add passkey' }));
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('Sign in again to add a passkey.');
    expect(mockNavigate).not.toHaveBeenCalled();
    await user.click(within(alert).getByRole('button', { name: 'Sign in again' }));
    expect(mockNavigate).toHaveBeenCalledWith('/login', {
      state: { returnTo: '/settings#passkeys', reason: 'settings-reauthentication' },
    });
  });

  it('retries a failed passkey list on request', async () => {
    let attempts = 0;
    route((path) => {
      if (path === '/auth/passkeys') {
        if (++attempts === 1) throw new TypeError('Failed to fetch');
        return [passkey];
      }
      return { id: 'user-1' };
    });
    const user = userEvent.setup();
    mount();

    expect(await screen.findByText("Couldn't load passkeys.")).toBeInTheDocument();
    expect(screen.queryByText('No passkeys yet.')).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Retry' }));
    await waitFor(() => expect(screen.getByText('Work laptop')).toBeInTheDocument());
  });
});
