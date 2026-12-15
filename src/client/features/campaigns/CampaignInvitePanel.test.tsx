import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError } from '../../lib/api.ts';
import { ToastProvider } from '../../lib/toast.tsx';
import { CampaignInvitePanel } from './CampaignInvitePanel.tsx';

const mocks = vi.hoisted(() => ({ create: vi.fn(), listForCampaign: vi.fn(), cancel: vi.fn() }));

vi.mock('../../lib/invitations.ts', () => ({
  invitationsApi: {
    create: mocks.create,
    listForCampaign: mocks.listForCampaign,
    cancel: mocks.cancel,
  },
}));

const invitation = (over: Record<string, unknown> = {}) => ({
  id: '0193b3c0-f1f0-7000-8000-000000000001',
  campaignId: '0193b3c0-f1f0-7000-8000-000000000002',
  campaignName: 'The Lantern Coast',
  inviterId: '0193b3c0-f1f0-7000-8000-000000000003',
  inviterDisplayName: 'Alex',
  inviteeId: '0193b3c0-f1f0-7000-8000-000000000004',
  inviteeDisplayName: 'Rowan',
  inviteeEmail: 'rowan@example.invalid',
  role: 'member',
  status: 'pending',
  createdAt: '2026-09-28T12:00:00.000Z',
  decidedAt: null,
  ...over,
});

function renderPanel(viewerRole: 'owner' | 'manager' = 'owner') {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <ToastProvider>
        <CampaignInvitePanel campaignId="c1" viewerRole={viewerRole} />
      </ToastProvider>
    </QueryClientProvider>,
  );
}

const field = () => screen.getByLabelText('Invite by email or display name') as HTMLInputElement;

describe('CampaignInvitePanel', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.listForCampaign.mockResolvedValue([]);
  });

  it('names the recipient and role on success and clears the form', async () => {
    const user = userEvent.setup();
    mocks.create.mockResolvedValue(invitation({ role: 'manager' }));
    renderPanel();
    await user.type(field(), 'rowan');
    await user.selectOptions(screen.getByLabelText('Role'), 'manager');
    await user.click(screen.getByRole('button', { name: 'Invite' }));

    expect(mocks.create).toHaveBeenCalledWith('c1', { handle: 'rowan', role: 'manager' });
    expect(
      await screen.findByText('Invited Rowan (rowan@example.invalid) as manager'),
    ).toBeInTheDocument();
    await waitFor(() => expect(field()).toHaveValue(''));
    expect(screen.getByLabelText('Role')).toHaveValue('member');
  });

  it('keeps a newer draft typed while a send is in flight and ignores repeat Enter', async () => {
    const user = userEvent.setup();
    const { promise, resolve } = Promise.withResolvers<unknown>();
    mocks.create.mockReturnValue(promise);
    renderPanel();
    await user.type(field(), 'rowan{Enter}{Enter}');
    expect(mocks.create).toHaveBeenCalledTimes(1);

    await user.clear(field());
    await user.type(field(), 'sam{Enter}');
    expect(mocks.create).toHaveBeenCalledTimes(1);

    resolve(invitation());
    expect(await screen.findByText(/Invited Rowan/)).toBeInTheDocument();
    expect(field()).toHaveValue('sam');
  });

  it('shows the ambiguous-name guidance, keeps the draft and allows a retry by email', async () => {
    const user = userEvent.setup();
    mocks.create.mockRejectedValueOnce(
      new ApiError(
        409,
        'that display name is not unique; enter the invitee’s email address instead',
      ),
    );
    renderPanel();
    await user.type(field(), 'Sam');
    await user.click(screen.getByRole('button', { name: 'Invite' }));
    expect(await screen.findByText(/enter the invitee’s email address/)).toBeInTheDocument();
    expect(field()).toHaveValue('Sam');

    mocks.create.mockResolvedValueOnce(invitation());
    await user.clear(field());
    await user.type(field(), 'rowan@example.invalid');
    await user.click(screen.getByRole('button', { name: 'Invite' }));
    expect(await screen.findByText(/Invited Rowan/)).toBeInTheDocument();
    expect(mocks.create).toHaveBeenCalledTimes(2);
  });

  it('rejects an empty handle without sending', async () => {
    const user = userEvent.setup();
    renderPanel();
    await user.type(field(), '   {Enter}');
    expect(await screen.findByText('Enter an email or display name')).toBeInTheDocument();
    expect(mocks.create).not.toHaveBeenCalled();
  });
});
