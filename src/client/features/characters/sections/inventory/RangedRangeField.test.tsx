import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import type { InventoryItemOut } from '../../../../../shared/schemas/inventory.ts';
import { ToastProvider } from '../../../../lib/toast.tsx';
import { RangedRangeField } from './RangedRangeField.tsx';

const writeItemPath = vi.fn(async () => undefined);
vi.mock('./itemMutations.ts', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./itemMutations.ts')>()),
  writeItemPath: (...args: unknown[]) => (writeItemPath as (...a: unknown[]) => unknown)(...args),
  readItemPath: async () => ({ kind: 'fixed', halfDamageYards: null, maxYards: 100 }),
}));

const item = {
  id: '0193b3c0-f1f0-7000-8000-00000000a001',
  name: 'Bow',
  weaponData: { range: { kind: 'fixed', halfDamageYards: null, maxYards: 100 } },
} as unknown as InventoryItemOut;

function renderField() {
  return render(
    <ToastProvider>
      <RangedRangeField item={item} path="weaponData.range" label="Range" />
    </ToastProvider>,
  );
}

describe('RangedRangeField Escape', () => {
  it('abandons an uncommitted edit without saving', () => {
    renderField();
    const max = screen.getByLabelText('Max (yd)');
    fireEvent.change(max, { target: { value: '250' } });
    expect(max).toHaveValue(250);
    fireEvent.keyDown(max, { key: 'Escape' });
    expect(screen.getByLabelText('Max (yd)')).toHaveValue(100);
    fireEvent.blur(screen.getByLabelText('Max (yd)'));
    expect(writeItemPath).not.toHaveBeenCalled();
  });

  it('lets Escape propagate when nothing is uncommitted', () => {
    const outer = vi.fn();
    render(
      <ToastProvider>
        <div onKeyDown={outer}>
          <RangedRangeField item={item} path="weaponData.range" label="Range" />
        </div>
      </ToastProvider>,
    );
    fireEvent.keyDown(screen.getByLabelText('Max (yd)'), { key: 'Escape' });
    expect(outer).toHaveBeenCalledTimes(1);
  });
});
