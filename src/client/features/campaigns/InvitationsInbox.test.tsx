import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ToastProvider } from '../../lib/toast.tsx';
import { InvitationsInbox } from './InvitationsInbox.tsx';

const mocks = vi.hoisted(() => ({
  listMine: vi.fn(),
  accept: vi.fn(),
  reject: vi.fn(),
}));

vi.mock('../../lib/invitations.ts', () => ({
  invitationsApi: { listMine: mocks.listMine, accept: mocks.accept, reject: mocks.reject },
}));

const invitation = {
  id: '0193b3c0-f1f0-7000-8000-000000000001',
  campaignId: '0193b3c0-f1f0-7000-8000-000000000002',
  campaignName: 'The Lantern Coast',
  inviterId: '0193b3c0-f1f0-7000-8000-000000000003',
  inviterDisplayName: 'Alex',
  inviteeId: '0193b3c0-f1f0-7000-8000-000000000004',
  inviteeDisplayName: 'Rowan',
  inviteeEmail: 'rowan@example.invalid',
  role: 'manager',
  status: 'pending',
  createdAt: '2026-09-28T12:00:00.000Z',
  decidedAt: null,
};

function renderInbox() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <ToastProvider>
        <InvitationsInbox />
      </ToastProvider>
    </QueryClientProvider>,
  );
}

describe('InvitationsInbox', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.listMine.mockResolvedValue([invitation]);
  });

  it('presents the shared invitation sentence with Accept and Decline', async () => {
    renderInbox();

    expect(await screen.findByText(/invited you to/)).toHaveTextContent(
      'Alex invited you to The Lantern Coast as a manager.',
    );
    expect(screen.getByRole('button', { name: 'Accept' })).toBeEnabled();
    expect(screen.getByRole('button', { name: 'Decline' })).toBeEnabled();
    expect(screen.queryByRole('button', { name: 'Reject' })).not.toBeInTheDocument();
  });

  it('declines through the shared handler and confirms it', async () => {
    mocks.reject.mockResolvedValue({ ...invitation, status: 'rejected' });
    renderInbox();

    fireEvent.click(await screen.findByRole('button', { name: 'Decline' }));

    expect(await screen.findByText('Invitation declined')).toBeVisible();
    expect(mocks.reject).toHaveBeenCalledWith(invitation.id);
  });

  it('names a failed decline with the same terminology as the bell', async () => {
    mocks.reject.mockRejectedValue(new Error('server unavailable'));
    renderInbox();

    fireEvent.click(await screen.findByRole('button', { name: 'Decline' }));

    expect(await screen.findByText('Decline failed')).toBeVisible();
  });
});
