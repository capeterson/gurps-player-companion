import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { describe, expect, it, vi } from 'vitest';
import { ToastProvider } from '../../lib/toast.tsx';
import { ActiveEffectForm } from './ActiveEffectForm.tsx';
import { choose, type } from './libraryTestKit.tsx';

describe('an effect written on a character sheet', () => {
  it('keeps invalid YAML and saves the effect once it is repaired', async () => {
    const onSave = vi.fn().mockResolvedValue(undefined);
    render(
      <ToastProvider>
        <MemoryRouter>
          <ActiveEffectForm campaignId={null} onSave={onSave} onCancel={vi.fn()} />
        </MemoryRouter>
      </ToastProvider>,
    );
    const editor = await screen.findByRole('article', { name: 'New active effect' });
    // A sheet's own effect has no book and no readers of its own.
    expect(within(editor).queryByText(/Players can/)).toBeNull();
    await choose('More for the new active effect', 'Edit as YAML');
    const yaml = await screen.findByLabelText('Entry as YAML');
    type(yaml, 'name: Fleetness\nstacking:\n  kind: additive\n  key: ""');
    fireEvent.click(screen.getByRole('button', { name: 'Add active effect' }));
    expect(await screen.findByRole('alert')).toBeVisible();
    expect(onSave).not.toHaveBeenCalled();
    type(yaml, 'name: Fleetness\nstacking:\n  kind: additive\n  key: quickness');
    fireEvent.click(screen.getByRole('button', { name: 'Add active effect' }));
    await waitFor(() =>
      expect(onSave).toHaveBeenCalledWith(
        expect.objectContaining({
          name: 'Fleetness',
          stacking: { kind: 'additive', key: 'quickness' },
        }),
      ),
    );
  });
});
