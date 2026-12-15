import { fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, expect, it, vi } from 'vitest';
import { GmChangeFeed } from './GmChangeFeed.tsx';

const history = vi.hoisted(() => ({
  value: {} as Record<string, unknown>,
  refetch: vi.fn(),
}));
vi.mock('../history/useHistoryQuery.ts', () => ({
  useCampaignHistory: () => history.value,
}));

const event = {
  id: 'e1',
  summary: 'HP changed',
  createdAt: '2026-08-29T17:00:00.000Z',
  characterId: 'c1',
  actorDisplayName: 'Ana',
};

beforeEach(() => {
  history.refetch.mockReset();
  history.value = {
    data: undefined,
    isLoading: false,
    isError: false,
    isFetching: false,
    error: null,
    refetch: history.refetch,
  };
});

const names = new Map([['c1', 'Marin']]);

it('shows an empty state only after a successful empty read', () => {
  render(<GmChangeFeed campaignId="camp" characterNames={names} />);
  expect(screen.getByText('No character changes yet.')).toBeVisible();
});

it('shows a retryable error rather than an empty state when the read fails', () => {
  history.value = { ...history.value, isError: true, error: new Error('HTTP 500') };
  render(<GmChangeFeed campaignId="camp" characterNames={names} />);
  expect(screen.queryByText('No character changes yet.')).not.toBeInTheDocument();
  expect(screen.getByRole('alert')).toHaveTextContent("Couldn't load character changes");
  fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
  expect(history.refetch).toHaveBeenCalled();
});

it('retains loaded changes and marks them stale when a refresh fails offline', () => {
  history.value = {
    ...history.value,
    data: { pages: [{ items: [event], nextCursor: null }] },
    isError: true,
    error: new TypeError('Failed to fetch'),
  };
  render(<GmChangeFeed campaignId="camp" characterNames={names} />);
  expect(screen.getByText('HP changed')).toBeVisible();
  expect(screen.getByText('Marin')).toBeVisible();
  expect(screen.getByText('character changes unavailable offline')).toBeVisible();
  expect(screen.getByText(/newer ones may be missing/)).toBeVisible();
});
