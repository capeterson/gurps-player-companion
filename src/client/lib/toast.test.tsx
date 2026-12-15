/**
 * Persistent toasts (issue #12) must NOT auto-dismiss.  This guards
 * against a regression where the durationMs default kicks in even
 * when `persistent: true` is set.
 */

import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { type ToastApi, ToastProvider, useToasts } from './toast.tsx';

let captured: ToastApi | null = null;

function Capture() {
  captured = useToasts();
  return null;
}

beforeEach(() => {
  captured = null;
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
});

describe('ToastProvider persistent option', () => {
  it('keeps a notification actionable in the active dialog and after closing it', async () => {
    vi.useRealTimers();
    render(
      <ToastProvider>
        <Capture />
        <dialog aria-label="Image editor" />
      </ToastProvider>,
    );
    const dialog = screen.getByLabelText('Image editor') as HTMLDialogElement;
    act(() => dialog.showModal());
    act(() => captured?.push('Image rejected', { kind: 'error', persistent: true }));
    await waitFor(() =>
      expect(within(dialog).getByRole('alert')).toHaveTextContent('Image rejected'),
    );
    act(() => dialog.close());
    await waitFor(() => expect(within(dialog).queryByRole('alert')).toBeNull());
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('Image rejected'));
    fireEvent.click(screen.getByLabelText('Dismiss notification'));
    expect(screen.queryByText('Image rejected')).toBeNull();
  });

  it('auto-dismisses non-persistent error toasts', async () => {
    render(
      <ToastProvider>
        <Capture />
      </ToastProvider>,
    );
    expect(captured).not.toBeNull();
    act(() => {
      captured?.push('flake', { kind: 'error' });
    });
    expect(screen.getByText('flake')).toBeInTheDocument();
    await act(async () => {
      vi.advanceTimersByTime(7000);
    });
    expect(screen.queryByText('flake')).toBeNull();
  });

  it('keeps persistent toasts on screen indefinitely', async () => {
    render(
      <ToastProvider>
        <Capture />
      </ToastProvider>,
    );
    act(() => {
      captured?.push("Couldn't sync ST — value out of range", {
        kind: 'error',
        persistent: true,
      });
    });
    expect(screen.getByText("Couldn't sync ST — value out of range")).toBeInTheDocument();
    await act(async () => {
      vi.advanceTimersByTime(60_000);
    });
    expect(screen.getByText("Couldn't sync ST — value out of range")).toBeInTheDocument();
  });

  it('dismisses persistent toasts on explicit click', () => {
    render(
      <ToastProvider>
        <Capture />
      </ToastProvider>,
    );
    act(() => {
      captured?.push('persistent', { kind: 'error', persistent: true });
    });
    act(() => {
      fireEvent.click(screen.getByLabelText('Dismiss notification'));
    });
    expect(screen.queryByText('persistent')).toBeNull();
  });

  it('reports the dismissal so the caller can persist it', () => {
    // Sync rejections need this: without it "dismissed" only ever meant
    // "gone from React state", so every reload replayed rejections the
    // user had already read.
    const onDismiss = vi.fn();
    render(
      <ToastProvider>
        <Capture />
      </ToastProvider>,
    );
    act(() => {
      captured?.push('rejection', { kind: 'error', persistent: true, id: 'op-1', onDismiss });
    });
    act(() => {
      fireEvent.click(screen.getByLabelText('Dismiss notification'));
    });
    expect(onDismiss).toHaveBeenCalledWith('op-1');
  });

  it('runs an action button and clears the toast that offered it', () => {
    const onClick = vi.fn();
    const onDismiss = vi.fn();
    render(
      <ToastProvider>
        <Capture />
      </ToastProvider>,
    );
    act(() => {
      captured?.push('update ready', {
        kind: 'info',
        persistent: true,
        id: 'sw-1',
        onDismiss,
        action: { label: 'Reload', onClick },
      });
    });
    act(() => {
      fireEvent.click(screen.getByRole('button', { name: 'Reload' }));
    });
    expect(onClick).toHaveBeenCalledOnce();
    expect(onDismiss).toHaveBeenCalledWith('sw-1');
    expect(screen.queryByText('update ready')).toBeNull();
  });

  it('does not fire the dismissal callback while the toast is still open', () => {
    const onDismiss = vi.fn();
    render(
      <ToastProvider>
        <Capture />
      </ToastProvider>,
    );
    act(() => {
      captured?.push('rejection', { kind: 'error', persistent: true, id: 'op-1', onDismiss });
      // Re-emitting the same record (bootstrap replay) updates in place.
      captured?.push('rejection again', { kind: 'error', persistent: true, id: 'op-1', onDismiss });
    });
    expect(onDismiss).not.toHaveBeenCalled();
  });
});

describe('ToastProvider announcements', () => {
  it('announces routine status politely and failures assertively', () => {
    render(
      <ToastProvider>
        <Capture />
      </ToastProvider>,
    );
    act(() => {
      captured?.push('Saved', { kind: 'success' });
      captured?.push("Couldn't save ST", { kind: 'error' });
    });
    const status = screen.getByRole('status');
    expect(status).toHaveTextContent('Saved');
    expect(status.closest('[aria-live]')).toHaveAttribute('aria-live', 'polite');
    const alert = screen.getByRole('alert');
    expect(alert).toHaveTextContent("Couldn't save ST");
    expect(alert.closest('[aria-live]')).toHaveAttribute('aria-live', 'assertive');
    expect(screen.getAllByRole('status')).toHaveLength(1);
  });
});

describe('ToastProvider timer pause', () => {
  function renderWithToast() {
    render(
      <ToastProvider>
        <Capture />
      </ToastProvider>,
    );
    act(() => {
      captured?.push('Deleted Ada', {
        kind: 'success',
        durationMs: 1000,
        action: { label: 'Undo', onClick: () => {} },
      });
    });
  }

  it('holds the countdown while hovered and resumes with the time left', () => {
    renderWithToast();
    const toast = screen.getByRole('status');
    act(() => {
      vi.advanceTimersByTime(600);
    });
    fireEvent.mouseEnter(toast);
    act(() => {
      vi.advanceTimersByTime(10_000);
    });
    expect(screen.getByText('Deleted Ada')).toBeInTheDocument();
    fireEvent.mouseLeave(toast);
    act(() => {
      vi.advanceTimersByTime(300);
    });
    expect(screen.getByText('Deleted Ada')).toBeInTheDocument();
    act(() => {
      vi.advanceTimersByTime(150);
    });
    expect(screen.queryByText('Deleted Ada')).toBeNull();
  });

  it('holds while a toast control has focus and stays held until hover also ends', () => {
    renderWithToast();
    const toast = screen.getByRole('status');
    const undo = screen.getByRole('button', { name: 'Undo' });
    fireEvent.focus(undo);
    fireEvent.mouseEnter(toast);
    fireEvent.mouseLeave(toast);
    act(() => {
      vi.advanceTimersByTime(5000);
    });
    expect(screen.getByText('Deleted Ada')).toBeInTheDocument();
    // Focus moving between the toast's own buttons does not release it.
    fireEvent.blur(undo, { relatedTarget: screen.getByLabelText('Dismiss notification') });
    act(() => {
      vi.advanceTimersByTime(5000);
    });
    expect(screen.getByText('Deleted Ada')).toBeInTheDocument();
    fireEvent.blur(undo, { relatedTarget: null });
    act(() => {
      vi.advanceTimersByTime(1001);
    });
    expect(screen.queryByText('Deleted Ada')).toBeNull();
  });

  it('restarts the countdown when the same id is pushed again', () => {
    render(
      <ToastProvider>
        <Capture />
      </ToastProvider>,
    );
    act(() => {
      captured?.push('first', { id: 'x', durationMs: 1000 });
    });
    act(() => {
      vi.advanceTimersByTime(800);
      captured?.push('second', { id: 'x', durationMs: 1000 });
      vi.advanceTimersByTime(800);
    });
    expect(screen.getByText('second')).toBeInTheDocument();
  });
});
