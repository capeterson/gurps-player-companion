import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { SecurityListStatus } from './SecurityListStatus.tsx';

const base = {
  data: undefined as unknown,
  isPending: false,
  isError: false,
  isRefetchError: false,
  fetchStatus: 'idle' as const,
  refetch: vi.fn(),
};

describe('SecurityListStatus', () => {
  it('announces loading, and offline before the first load', () => {
    const { rerender } = render(
      <SecurityListStatus
        query={{ ...base, isPending: true, fetchStatus: 'fetching' }}
        noun="passkeys"
      />,
    );
    expect(screen.getByRole('status')).toHaveTextContent('Loading passkeys…');
    rerender(
      <SecurityListStatus
        query={{ ...base, isPending: true, fetchStatus: 'paused' }}
        noun="passkeys"
      />,
    );
    expect(screen.getByRole('status')).toHaveTextContent(
      "You're offline. Passkeys will load when you reconnect.",
    );
  });

  it('shows a retryable error with no list', async () => {
    const refetch = vi.fn();
    render(<SecurityListStatus query={{ ...base, isError: true, refetch }} noun="passkeys" />);
    expect(screen.getByRole('alert')).toHaveTextContent("Couldn't load passkeys.");
    await userEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(refetch).toHaveBeenCalledOnce();
  });

  it('marks a kept list stale after a failed refresh or while offline', () => {
    const { rerender } = render(
      <SecurityListStatus
        query={{ ...base, data: [], isError: true, isRefetchError: true }}
        noun="API keys"
      />,
    );
    expect(screen.getByRole('alert')).toHaveTextContent("Couldn't refresh API keys.");
    rerender(
      <SecurityListStatus query={{ ...base, data: [], fetchStatus: 'paused' }} noun="API keys" />,
    );
    expect(screen.getByRole('status')).toHaveTextContent('may be out of date');
  });

  it('renders nothing for a current list', () => {
    const { container } = render(
      <SecurityListStatus query={{ ...base, data: [] }} noun="API keys" />,
    );
    expect(container).toBeEmptyDOMElement();
  });
});
