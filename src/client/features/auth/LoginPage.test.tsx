import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError, api } from '../../lib/api.ts';
import { tokenStore } from '../../lib/tokenStore.ts';
import { LoginPage } from './LoginPage.tsx';

const mockNavigate = vi.hoisted(() => vi.fn());

vi.mock('react-router-dom', async (importOriginal) => {
  const orig = await importOriginal<typeof import('react-router-dom')>();
  return { ...orig, useNavigate: () => mockNavigate };
});

vi.mock('../../lib/api.ts', async (importOriginal) => {
  const orig = await importOriginal<typeof import('../../lib/api.ts')>();
  return { ...orig, api: vi.fn() };
});

vi.mock('../../lib/passkeys.ts', () => ({
  passkeysSupported: () => true,
  getPasskey: vi.fn().mockResolvedValue({ id: 'synthetic' }),
}));

vi.mock('../../lib/tokenStore.ts', () => ({
  tokenStore: {
    read: vi.fn().mockReturnValue(null),
    write: vi.fn(),
    clear: vi.fn(),
    hasToken: vi.fn().mockReturnValue(false),
  },
}));

function renderLogin(returnTo?: string, reason?: string, defaultReturnTo?: '/' | '/admin/users') {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  return render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter
        initialEntries={[{ pathname: '/login', state: returnTo ? { returnTo, reason } : null }]}
      >
        <LoginPage {...(defaultReturnTo ? { defaultReturnTo } : {})} />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

const fakeTokens = {
  accessToken: 'access-abc',
  refreshToken: 'refresh-xyz',
  accessTokenExpiresIn: 3600,
};

describe('LoginPage', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('renders the sign-in form', () => {
    renderLogin();
    expect(screen.getByRole('heading', { name: /sign in/i })).toBeInTheDocument();
    expect(screen.getByLabelText(/email/i)).toBeInTheDocument();
    expect(screen.getByLabelText(/password/i)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /sign in/i })).toBeInTheDocument();
  });

  it('shows the API error message on failed login', async () => {
    vi.mocked(api).mockRejectedValue(new ApiError(401, 'invalid credentials'));
    const user = userEvent.setup();
    renderLogin();

    await user.type(screen.getByLabelText(/email/i), 'test@example.com');
    await user.type(screen.getByLabelText(/password/i), 'wrongpassword');
    await user.click(screen.getByRole('button', { name: /sign in/i }));

    await waitFor(() => {
      expect(screen.getByText('invalid credentials')).toBeInTheDocument();
    });
    expect(mockNavigate).not.toHaveBeenCalled();
  });

  it('shows generic fallback error for non-ApiError failures', async () => {
    vi.mocked(api).mockRejectedValue(new TypeError('Failed to fetch'));
    const user = userEvent.setup();
    renderLogin();

    await user.type(screen.getByLabelText(/email/i), 'test@example.com');
    await user.type(screen.getByLabelText(/password/i), 'password123');
    await user.click(screen.getByRole('button', { name: /sign in/i }));

    await waitFor(() => {
      expect(screen.getByText('login failed')).toBeInTheDocument();
    });
  });

  it('clears previous error before a new submission attempt', async () => {
    vi.mocked(api)
      .mockRejectedValueOnce(new ApiError(401, 'invalid credentials'))
      .mockResolvedValue(fakeTokens);
    const user = userEvent.setup();
    renderLogin();

    await user.type(screen.getByLabelText(/email/i), 'test@example.com');
    await user.type(screen.getByLabelText(/password/i), 'wrongpassword');
    await user.click(screen.getByRole('button', { name: /sign in/i }));
    await waitFor(() => expect(screen.getByText('invalid credentials')).toBeInTheDocument());

    await user.click(screen.getByRole('button', { name: /sign in/i }));
    await waitFor(() => expect(screen.queryByText('invalid credentials')).not.toBeInTheDocument());
  });

  it('stores tokens and navigates to / on successful login', async () => {
    vi.mocked(api).mockResolvedValue(fakeTokens);
    const user = userEvent.setup();
    renderLogin();

    await user.type(screen.getByLabelText(/email/i), 'test@example.com');
    await user.type(screen.getByLabelText(/password/i), 'password123');
    await user.click(screen.getByRole('button', { name: /sign in/i }));

    await waitFor(() => {
      expect(vi.mocked(tokenStore.write)).toHaveBeenCalledWith(fakeTokens);
      expect(mockNavigate).toHaveBeenCalledWith('/', { replace: true });
    });
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('returns to a validated OAuth consent request after login', async () => {
    vi.mocked(api).mockResolvedValue(fakeTokens);
    const user = userEvent.setup();
    renderLogin('/oauth/consent?client_id=safe&state=abc');
    await user.type(screen.getByLabelText(/email/i), 'test@example.com');
    await user.type(screen.getByLabelText(/password/i), 'password123');
    await user.click(screen.getByRole('button', { name: /^sign in$/i }));
    await waitFor(() =>
      expect(mockNavigate).toHaveBeenCalledWith('/oauth/consent?client_id=safe&state=abc', {
        replace: true,
      }),
    );
  });

  it.each([
    [undefined, '/admin/users'],
    ['/admin/users/account-id', '/admin/users/account-id'],
    ['https://evil.example/steal', '/admin/users'],
  ])('returns to a safe admin page after login (%s)', async (returnTo, expected) => {
    vi.mocked(api).mockResolvedValue(fakeTokens);
    const user = userEvent.setup();
    renderLogin(returnTo, undefined, '/admin/users');
    await user.type(screen.getByLabelText(/email/i), 'admin@example.com');
    await user.type(screen.getByLabelText(/password/i), 'password123');
    await user.click(screen.getByRole('button', { name: /^sign in$/i }));
    await waitFor(() => expect(mockNavigate).toHaveBeenCalledWith(expected, { replace: true }));
  });

  it.each(['password', 'passkey'] as const)(
    'returns to a sheet anchor after %s sign-in',
    async (method) => {
      vi.mocked(api).mockResolvedValue(fakeTokens);
      const user = userEvent.setup();
      const target = '/characters/abc?section=inventory#inventory-item-1';
      renderLogin(target);
      await user.type(screen.getByLabelText(/email/i), 'test@example.com');
      if (method === 'password') {
        await user.type(screen.getByLabelText(/password/i), 'password123');
        await user.click(screen.getByRole('button', { name: /^sign in$/i }));
      } else {
        await user.click(screen.getByRole('button', { name: /use a passkey/i }));
      }
      await waitFor(() => expect(mockNavigate).toHaveBeenCalledWith(target, { replace: true }));
    },
  );

  it('explains OAuth reauthentication before the consent screen is shown', () => {
    renderLogin('/oauth/consent?client_id=safe&state=abc', 'oauth-consent-reauthentication');
    expect(
      screen.getByText('Sign in again before reviewing and authorizing this connected app.'),
    ).toBeVisible();
  });

  it('rejects an external return target after login', async () => {
    vi.mocked(api).mockResolvedValue(fakeTokens);
    const user = userEvent.setup();
    renderLogin('https://evil.example/steal');
    await user.type(screen.getByLabelText(/email/i), 'test@example.com');
    await user.type(screen.getByLabelText(/password/i), 'password123');
    await user.click(screen.getByRole('button', { name: /^sign in$/i }));
    await waitFor(() => expect(mockNavigate).toHaveBeenCalledWith('/', { replace: true }));
  });

  it('explains settings re-authentication and returns to the security section', async () => {
    vi.mocked(api).mockResolvedValue(fakeTokens);
    const user = userEvent.setup();
    renderLogin('/settings#api-keys', 'settings-reauthentication');
    expect(screen.getByText(/Sign in again to continue with your security settings/)).toBeVisible();
    await user.type(screen.getByLabelText(/email/i), 'test@example.com');
    await user.type(screen.getByLabelText(/password/i), 'password123');
    await user.click(screen.getByRole('button', { name: /^sign in$/i }));
    await waitFor(() =>
      expect(mockNavigate).toHaveBeenCalledWith('/settings#api-keys', { replace: true }),
    );
  });

  it('announces sign-in failures as alerts, including passkey failures', async () => {
    vi.mocked(api).mockRejectedValue(new ApiError(401, 'invalid credentials'));
    const user = userEvent.setup();
    renderLogin();
    await user.type(screen.getByLabelText(/email/i), 'test@example.com');
    await user.type(screen.getByLabelText(/password/i), 'wrong');
    await user.click(screen.getByRole('button', { name: /^sign in$/i }));
    expect(await screen.findByRole('alert')).toHaveTextContent('invalid credentials');

    await user.click(screen.getByRole('button', { name: /use a passkey/i }));
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('invalid credentials'));
  });
});
