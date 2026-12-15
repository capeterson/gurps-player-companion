import { fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { beforeEach, expect, it, vi } from 'vitest';
import { CampaignEncounterPanel } from './CampaignEncounterPanel.tsx';

const list = vi.hoisted(() => ({ value: {} as Record<string, unknown>, refetch: vi.fn() }));
vi.mock('./useEncounters.ts', () => ({ useEncounters: () => list.value }));
vi.mock('@tanstack/react-query', async (original) => ({
  ...(await original<typeof import('@tanstack/react-query')>()),
  useQueryClient: () => ({ invalidateQueries: vi.fn() }),
  useMutation: () => ({ mutate: vi.fn(), isPending: false }),
}));
vi.mock('../../lib/toast.tsx', () => ({ useToasts: () => ({ push: vi.fn() }) }));

beforeEach(() => {
  list.refetch.mockReset();
  list.value = {
    data: undefined,
    isLoading: false,
    isError: false,
    error: null,
    refetch: list.refetch,
  };
});

const renderPanel = () =>
  render(
    <MemoryRouter>
      <CampaignEncounterPanel campaignId="camp" canManage />
    </MemoryRouter>,
  );

it('says there are no encounters only after a successful empty read', () => {
  list.value = { ...list.value, data: [] };
  renderPanel();
  expect(screen.getByText('No encounters yet.')).toBeVisible();
});

it('offers retry instead of an empty state when the first read fails', () => {
  list.value = { ...list.value, isError: true, error: new Error('HTTP 500') };
  renderPanel();
  expect(screen.queryByText('No encounters yet.')).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
  expect(list.refetch).toHaveBeenCalled();
});

it('keeps encounter links and marks them stale after a failed refresh', () => {
  list.value = {
    ...list.value,
    data: [{ id: 'e1', name: 'Ambush', status: 'active', round: 2, endedAt: null }],
    isError: true,
    error: new TypeError('Failed to fetch'),
  };
  renderPanel();
  expect(screen.getByRole('link', { name: /Ambush/ })).toHaveAttribute(
    'href',
    '/campaigns/camp/encounters/e1',
  );
  expect(screen.getByText(/may be out of date/)).toBeVisible();
});
