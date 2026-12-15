import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError, api } from '../../lib/api.ts';
import { OAuthConsentPage } from './OAuthConsentPage.tsx';

vi.mock('../../lib/api.ts', async (original) => ({
  ...(await original<typeof import('../../lib/api.ts')>()),
  api: vi.fn(),
}));
const search = '?client_id=helper&state=state-123&scope=gpc%3Aread';
const details = {
  clientName: 'Campaign Helper',
  scopes: ['gpc:read'],
  scopeDescriptions: { 'gpc:read': 'Read your characters and campaign content.' },
  csrfToken: 'csrf-from-server',
  state: 'state-123',
};
function LoginTarget() {
  const location = useLocation();
  return <div>Login return: {(location.state as { returnTo: string }).returnTo}</div>;
}
function mount() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={[`/oauth/consent${search}`]}>
        <Routes>
          <Route path="/oauth/consent" element={<OAuthConsentPage />} />
          <Route path="/login" element={<LoginTarget />} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}
function configure(decide: () => Promise<unknown>) {
  vi.mocked(api).mockImplementation(async (path, options) => {
    if (options?.method === 'POST') return (await decide()) as never;
    if (path === '/auth/me') return { displayName: 'Ada', email: 'ada@example.com' } as never;
    return details as never;
  });
}

beforeEach(() => {
  vi.clearAllMocks();
});
afterEach(() => {
  vi.restoreAllMocks();
});

describe('OAuth consent', () => {
  for (const decision of ['approve', 'deny'] as const) {
    it(`shows the player and permissions and submits an explicit ${decision} with the CSRF binding`, async () => {
      const redirect = vi.spyOn(window.location, 'assign').mockImplementation(() => undefined);
      configure(async () => ({ redirectTo: `https://client.example/callback?${decision}` }));
      mount();
      await screen.findByText('Read your characters and campaign content.');
      expect(screen.getByText(/Signed in as Ada/)).toHaveTextContent('ada@example.com');
      fireEvent.click(
        screen.getByRole('button', { name: decision === 'approve' ? 'Authorize' : 'Deny' }),
      );
      await waitFor(() =>
        expect(redirect).toHaveBeenCalledWith(`https://client.example/callback?${decision}`),
      );
      expect(api).toHaveBeenCalledWith('/oauth/authorization', {
        method: 'POST',
        body: {
          client_id: 'helper',
          state: 'state-123',
          scope: 'gpc:read',
          csrf_token: 'csrf-from-server',
          decision,
        },
      });
    });
  }

  it('disables both choices while a decision is pending and retains the request after a failure', async () => {
    let rejectDecision: (error: Error) => void = () => {
      throw new Error('decision did not start');
    };
    configure(
      () =>
        new Promise((_resolve, reject) => {
          rejectDecision = reject;
        }),
    );
    mount();
    fireEvent.click(await screen.findByRole('button', { name: 'Authorize' }));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Authorize' })).toBeDisabled());
    expect(screen.getByRole('button', { name: 'Deny' })).toBeDisabled();
    rejectDecision(new ApiError(503, 'Service temporarily unavailable'));
    expect(await screen.findByRole('alert')).toHaveTextContent('Service temporarily unavailable');
    expect(screen.getByText('Read your characters and campaign content.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Authorize' })).not.toBeDisabled();
  });

  it('returns to login without showing approval when consent preparation requires reauthentication', async () => {
    vi.mocked(api).mockImplementation(async (path) => {
      if (path === '/auth/me') {
        return { displayName: 'Ada', email: 'ada@example.com' } as never;
      }
      throw new ApiError(403, 'recent authentication required');
    });
    mount();
    expect(await screen.findByText(`Login return: /oauth/consent${search}`)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Authorize' })).not.toBeInTheDocument();
    expect(api).not.toHaveBeenCalledWith(
      '/oauth/authorization',
      expect.objectContaining({ method: 'POST' }),
    );
  });

  it('returns directly to login if authentication becomes stale before approval', async () => {
    configure(async () => {
      throw new ApiError(403, 'recent authentication required');
    });
    mount();
    fireEvent.click(await screen.findByRole('button', { name: 'Authorize' }));
    expect(await screen.findByText(`Login return: /oauth/consent${search}`)).toBeInTheDocument();
    expect(screen.queryByText('recent authentication required')).not.toBeInTheDocument();
  });

  it('never offers approval for invalid consent details and shows the server reason', async () => {
    vi.mocked(api).mockRejectedValue(
      new ApiError(400, 'CIMD document has invalid client metadata (grant_types)'),
    );
    mount();
    await screen.findByText(
      "This authorization request can't be approved: CIMD document has invalid client metadata (grant_types).",
    );
    expect(screen.getByRole('alert')).toHaveTextContent(
      'Return to the app and start connecting again.',
    );
    expect(screen.queryByRole('button', { name: 'Authorize' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Try again' })).not.toBeInTheDocument();
  });

  it('offers a retry when Sunbolt cannot be reached and then shows consent', async () => {
    let fail = true;
    vi.mocked(api).mockImplementation(async (path) => {
      if (path === '/auth/me') return { displayName: 'Ada', email: 'ada@example.com' } as never;
      if (fail) throw new TypeError('Failed to fetch');
      return details as never;
    });
    mount();
    await screen.findByText("Couldn't reach Sunbolt to check this authorization request.");
    fail = false;
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByRole('button', { name: 'Authorize' })).toBeInTheDocument();
  });

  it('renders consent metadata and account identity as inert text', async () => {
    const clientName = `Helper "><img src=x onerror="alert(1)">`;
    const scopeDescription = `Read & review <svg onload="alert(2)">東京</svg>`;
    const displayName = `O'Brien <script>alert(3)</script>`;
    const email = `player&<img src=x onerror="alert(4)">@example.invalid`;
    vi.mocked(api).mockImplementation(async (path) => {
      if (path === '/auth/me') return { displayName, email } as never;
      return {
        ...details,
        clientName,
        scopeDescriptions: { 'gpc:read': scopeDescription },
      } as never;
    });
    const { container } = mount();

    const heading = await screen.findByRole('heading', { name: `Authorize ${clientName}` });
    expect(heading).toBeVisible();
    expect(screen.getByText(scopeDescription)).toBeVisible();
    expect(screen.getByText(/Signed in as/)).toHaveTextContent(displayName);
    expect(screen.getByText(/Signed in as/)).toHaveTextContent(email);
    expect(container.querySelector('img, script, svg[onload]')).toBeNull();
  });
});
