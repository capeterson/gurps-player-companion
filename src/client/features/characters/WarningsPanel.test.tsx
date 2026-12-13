import { fireEvent, render, screen, within } from '@testing-library/react';
import { expect, it } from 'vitest';
import { armorLayerMessage, armorLayerStacks } from '../../../shared/domain/armorDr.ts';
import { armorData } from '../../../shared/schemas/inventory.ts';
import { WarningsPanel } from './WarningsPanel.tsx';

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
  render(<WarningsPanel character={character} tab="Overview" canWrite />);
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
    render(<WarningsPanel character={character} tab={tab} canWrite />);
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
  render(<WarningsPanel character={detail} tab="Skills" canWrite={false} />);
  const warning = screen.getByRole('status');
  expect(warning).toHaveTextContent('−1 DX. “Jacket”, “Jacket” at Torso, Vitals.');
  const links = within(warning).getAllByRole('link', { name: 'Jacket' });
  expect(links[0]).toHaveAttribute('href', '#inventory-inner');
  expect(links[1]).toHaveAttribute('href', '#inventory-outer');
  expect(screen.queryByRole('button', { name: 'Dismiss' })).toBeNull();
});

it('omits empty warning chrome and never exposes dismissed entries to read-only viewers', () => {
  const { rerender } = render(
    <WarningsPanel character={character} tab="Overview" canWrite={false} />,
  );
  expect(screen.getByText('50 pts unspent.')).toBeVisible();
  expect(screen.queryByText('Quirk cap exceeded')).toBeNull();
  expect(screen.queryByRole('button', { name: 'Dismiss' })).toBeNull();
  rerender(
    <WarningsPanel character={{ ...character, warnings: [] }} tab="Overview" canWrite={false} />,
  );
  expect(screen.queryByRole('button', { name: 'Warnings' })).toBeNull();
  for (const tab of ['History', 'Magic', 'Traits'] as const) {
    rerender(<WarningsPanel character={character} tab={tab} canWrite />);
    expect(screen.queryByRole('region', { name: 'Character warnings' })).toBeNull();
  }
});
