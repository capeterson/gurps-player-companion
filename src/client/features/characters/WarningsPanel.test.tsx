import { act, fireEvent, render as rtlRender, screen, within } from '@testing-library/react';
import type { ReactElement } from 'react';
import { beforeEach, expect, it, vi } from 'vitest';
import { armorLayerMessage, armorLayerStacks } from '../../../shared/domain/armorDr.ts';
import { armorData } from '../../../shared/schemas/inventory.ts';
import { ToastProvider } from '../../lib/toast.tsx';
import { flashBus, makeFlashKey } from '../../sync/flashBus.ts';
import { WarningsPanel } from './WarningsPanel.tsx';

let userId = 'user-1';
vi.mock('../../lib/tokenStore.ts', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../lib/tokenStore.ts')>()),
  readUserIdFromToken: () => userId,
}));

const render = (ui: ReactElement) => rtlRender(ui, { wrapper: ToastProvider });

beforeEach(() => {
  userId = 'user-1';
  localStorage.clear();
});

const character = {
  id: 'warning-test',
  dismissedWarnings: ['quirks.over_cap'],
  warnings: [
    { code: 'points.under_target', severity: 'note' as const, message: '50 pts unspent.' },
    {
      code: 'disadvantages.over_cap',
      severity: 'warn' as const,
      message: 'Too many disadvantages.',
    },
    { code: 'attr.iq.very_high', severity: 'note' as const, message: 'IQ is unusually high.' },
    { code: 'hp.mod_out_of_range', severity: 'warn' as const, message: 'HP exceeds the cap.' },
    { code: 'legacy.unrecognized', severity: 'warn' as const, message: 'Check “Jacket”.' },
    {
      code: 'encumbrance.heavy',
      severity: 'warn' as const,
      message: 'Move and Dodge are reduced.',
    },
    { code: 'inventory.armor_layers', severity: 'warn' as const, message: 'Armor DR unavailable.' },
    {
      code: 'inventory.armor_layer_dx',
      severity: 'note' as const,
      message: 'Layered armor: −1 DX.',
    },
  ],
};

it('keeps build advice, legacy warnings and recovery on Overview and links attribute controls', () => {
  render(<WarningsPanel phone={false} character={character} tab="Overview" canWrite />);
  expect(screen.getByText('Unspent points')).toBeVisible();
  expect(screen.getByText('Disadvantage cap exceeded')).toBeVisible();
  expect(screen.getByText('Move and Dodge are reduced.')).toBeVisible();
  expect(screen.getByText('Check “Jacket”.')).toBeVisible();
  expect(screen.queryByRole('link', { name: 'Jacket' })).toBeNull();
  expect(screen.getByRole('link', { name: 'IQ unusually high' })).toHaveAttribute(
    'href',
    '#attribute-IQ',
  );
  expect(screen.getByRole('link', { name: 'HP modifier out of range' })).toHaveAttribute(
    'href',
    '#attribute-HP',
  );
  fireEvent.click(screen.getByText('1 dismissed'));
  expect(screen.getByText('Quirk cap exceeded')).toBeVisible();
  expect(screen.getByRole('button', { name: 'Restore' })).toBeVisible();
});

it.each(['Combat', 'Inventory'] as const)(
  'shows only movement, protection and DX effects on %s',
  (tab) => {
    render(<WarningsPanel phone={false} character={character} tab={tab} canWrite />);
    const warnings = within(screen.getByRole('region', { name: 'Character warnings' }));
    expect(warnings.getAllByRole('status')).toHaveLength(3);
    expect(warnings.getByText('Move and Dodge are reduced.')).toBeVisible();
    expect(warnings.getByText('Armor DR unavailable.')).toBeVisible();
    expect(warnings.getByText('Layered armor: −1 DX.')).toBeVisible();
    expect(warnings.queryByText(/dismissed/)).toBeNull();
  },
);

it('shows only the DX penalty on Skills and keeps equal names linked to distinct owned items', () => {
  const stacks = armorLayerStacks(
    ['inner', 'outer'].map((id) => ({
      id,
      name: 'Jacket',
      equipped: true,
      isArmor: true,
      armor: armorData.parse({ locations: ['torso'], dr: 1, flexible: true, concealable: true }),
    })),
  );
  const detail = {
    ...character,
    warnings: character.warnings.map((w) =>
      w.code === 'inventory.armor_layer_dx'
        ? { ...w, ...armorLayerMessage(stacks, '−1 DX. ', '', true) }
        : w,
    ),
  };
  render(<WarningsPanel phone={false} character={detail} tab="Skills" canWrite={false} />);
  const warning = screen.getByRole('status');
  expect(warning).toHaveTextContent('−1 DX. “Jacket”, “Jacket” at Torso, Vitals.');
  const links = within(warning).getAllByRole('link', { name: 'Jacket' });
  expect(links[0]).toHaveAttribute('href', '#inventory-inner');
  expect(links[1]).toHaveAttribute('href', '#inventory-outer');
  expect(screen.queryByRole('button', { name: 'Dismiss' })).toBeNull();
});

it('omits empty warning chrome and never exposes dismissed entries to read-only viewers', () => {
  const { rerender } = render(
    <WarningsPanel phone={false} character={character} tab="Overview" canWrite={false} />,
  );
  expect(screen.getByText('50 pts unspent.')).toBeVisible();
  expect(screen.queryByText('Quirk cap exceeded')).toBeNull();
  expect(screen.queryByRole('button', { name: 'Dismiss' })).toBeNull();
  rerender(
    <WarningsPanel
      phone={false}
      character={{ ...character, warnings: [] }}
      tab="Overview"
      canWrite={false}
    />,
  );
  expect(screen.queryByRole('button', { name: 'Warnings' })).toBeNull();
  for (const tab of ['History', 'Magic', 'Traits'] as const) {
    rerender(<WarningsPanel phone={false} character={character} tab={tab} canWrite />);
    expect(screen.queryByRole('region', { name: 'Character warnings' })).toBeNull();
  }
});

it('shows an icon on phones that expands into the section and collapses back', () => {
  render(<WarningsPanel phone character={character} tab="Overview" canWrite />);
  expect(screen.queryByText('50 pts unspent.')).toBeNull();
  const icon = screen.getByRole('button', { name: 'Warnings: 8 active, 1 dismissed' });
  expect(icon).toHaveAttribute('aria-expanded', 'false');

  fireEvent.click(icon);
  expect(screen.getByText('50 pts unspent.')).toBeVisible();
  const heading = screen.getByRole('button', { name: 'Warnings' });
  expect(heading).toHaveAttribute('aria-expanded', 'true');
  expect(heading).toHaveFocus();

  fireEvent.click(heading);
  expect(screen.queryByText('50 pts unspent.')).toBeNull();
  expect(screen.getByRole('button', { name: /^Warnings:/ })).toHaveFocus();
});

it('counts only the warnings for the current phone section and hides the icon without any', () => {
  const { rerender } = render(<WarningsPanel phone character={character} tab="Combat" canWrite />);
  expect(screen.getByRole('button', { name: 'Warnings: 3 active' })).toBeVisible();
  rerender(<WarningsPanel phone character={character} tab="Traits" canWrite />);
  expect(screen.queryByRole('button', { name: /^Warnings/ })).toBeNull();
});

it('flashes the collapsed phone icon when a dismissal is rolled back', () => {
  render(<WarningsPanel phone character={character} tab="Overview" canWrite />);
  act(() =>
    flashBus.emit({
      key: makeFlashKey('character', character.id, 'dismissedWarnings'),
      reason: 'rejected',
    }),
  );
  expect(screen.getByRole('button', { name: /^Warnings:/ })).toHaveAttribute(
    'data-flashing',
    'true',
  );
});

it('permanently dismisses for this user and character, across remounts, with Undo', () => {
  const props = { phone: false, tab: 'Overview', canWrite: true } as const;
  const onlyDismissed = { ...character, warnings: [] };
  const first = render(<WarningsPanel {...props} character={onlyDismissed} />);
  fireEvent.click(screen.getByText('1 dismissed'));
  fireEvent.click(screen.getByRole('button', { name: 'Permanently dismiss' }));
  expect(screen.queryByText('1 dismissed')).toBeNull();
  expect(screen.queryByRole('button', { name: 'Warnings' })).toBeNull();
  const undo = screen.getByRole('button', { name: 'Undo' });

  fireEvent.click(undo);
  expect(undo).not.toBeInTheDocument();
  expect(screen.getByText('1 dismissed')).toBeInTheDocument();

  fireEvent.click(screen.getByText('1 dismissed'));
  fireEvent.click(screen.getByRole('button', { name: 'Permanently dismiss' }));
  first.unmount();
  const second = render(<WarningsPanel {...props} character={onlyDismissed} />);
  expect(screen.queryByText('1 dismissed')).toBeNull();
  // Restored on another device, the code becomes active again but stays hidden here.
  second.rerender(
    <WarningsPanel
      {...props}
      character={{
        ...character,
        dismissedWarnings: [],
        warnings: [{ code: 'quirks.over_cap', severity: 'warn', message: 'Too many quirks.' }],
      }}
    />,
  );
  expect(screen.queryByText('Too many quirks.')).toBeNull();
  second.rerender(<WarningsPanel {...props} character={{ ...onlyDismissed, id: 'other' }} />);
  expect(screen.getByText('1 dismissed')).toBeInTheDocument();
  second.unmount();
  userId = 'user-2';
  render(<WarningsPanel {...props} character={onlyDismissed} />);
  expect(screen.getByText('1 dismissed')).toBeInTheDocument();
});

it('keeps the dismissed entry and explains when browser storage is unavailable', () => {
  render(<WarningsPanel phone={false} character={character} tab="Overview" canWrite />);
  const setItem = vi.spyOn(localStorage, 'setItem').mockImplementation(() => {
    throw new Error('quota');
  });
  try {
    fireEvent.click(screen.getByText('1 dismissed'));
    fireEvent.click(screen.getByRole('button', { name: 'Permanently dismiss' }));
    expect(
      screen.getByText(
        "Couldn't permanently dismiss “Quirk cap exceeded” — browser storage is unavailable",
      ),
    ).toBeVisible();
    expect(screen.getByText('1 dismissed')).toBeInTheDocument();
  } finally {
    setItem.mockRestore();
  }
});

it('reports an Undo that browser storage refuses', () => {
  render(<WarningsPanel phone={false} character={character} tab="Overview" canWrite />);
  fireEvent.click(screen.getByText('1 dismissed'));
  fireEvent.click(screen.getByRole('button', { name: 'Permanently dismiss' }));
  const removeItem = vi.spyOn(localStorage, 'removeItem').mockImplementation(() => {
    throw new Error('denied');
  });
  try {
    fireEvent.click(screen.getByRole('button', { name: 'Undo' }));
    expect(
      screen.getByText("Couldn't restore “Quirk cap exceeded” — browser storage is unavailable"),
    ).toBeVisible();
  } finally {
    removeItem.mockRestore();
  }
});
