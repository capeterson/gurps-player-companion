import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { libraryRaceOut } from '../../../shared/schemas/race.ts';
import type { LocalCampaign } from '../../db/dexie.ts';
import { LibraryPackageEditor } from './LibraryPackageEditor.tsx';
import type { LocalLibrary } from './useLocalLibrary.ts';

const campaign = {
  id: '0193b3c0-f1f0-7000-8000-000000000002',
  name: 'Test campaign',
  description: null,
  ownerId: '0193b3c0-f1f0-7000-8000-000000000003',
  pointTarget: null,
  disadvantageCap: null,
  quirkCap: null,
  createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-01T00:00:00.000Z',
  revision: 1,
} as LocalCampaign;

const library = {
  sources: [],
  modifiers: [],
  races: [],
  traits: [
    {
      id: '0193b3c0-f1f0-7000-8000-000000000010',
      campaignId: campaign.id,
      revision: 1,
      name: 'Night Vision',
      kind: 'advantage',
      basePoints: 2,
      tags: [],
      availableModifiers: [],
      variants: [],
      effects: [],
    },
    {
      id: '0193b3c0-f1f0-7000-8000-000000000011',
      campaignId: campaign.id,
      revision: 1,
      name: 'High Jump',
      kind: 'advantage',
      basePoints: 2,
      tags: [],
      availableModifiers: [],
      variants: [],
      effects: [],
    },
  ],
  skills: [],
  spells: [],
  items: [
    {
      id: '0193b3c0-f1f0-7000-8000-000000000012',
      campaignId: campaign.id,
      revision: 1,
      name: 'Iron vest',
      category: 'armor',
      defaultQuantity: 1,
      weightLbs: 1,
      cost: 1,
      isArmor: true,
      armor: { locations: ['torso'], dr: 2, flexible: false, concealable: false },
    },
    {
      id: '0193b3c0-f1f0-7000-8000-000000000013',
      campaignId: campaign.id,
      revision: 1,
      name: 'Mail underlayer',
      category: 'armor',
      defaultQuantity: 1,
      weightLbs: 1,
      cost: 1,
      isArmor: true,
      armor: { locations: ['torso'], dr: 1, flexible: true, concealable: true },
    },
  ],
  languages: [],
  techniques: [],
  styles: [],
  enchantments: [],
  activeEffects: [],
} as unknown as LocalLibrary;

/** Select a category in the package navigator (its name is followed by the entry count). */
function openCategory(key: string) {
  const label = key[0]?.toUpperCase() + key.slice(1);
  fireEvent.click(screen.getByRole('button', { name: new RegExp(`^${label} \\d+$`) }));
}

describe('LibraryPackageEditor category navigator', () => {
  it('lists each category once and keeps inclusion separate from the open category', async () => {
    const onReview = vi.fn();
    render(
      <LibraryPackageEditor
        campaign={campaign}
        library={library}
        onReview={onReview}
        onCancel={vi.fn()}
      />,
    );
    expect(screen.queryByLabelText('Edit category')).toBeNull();
    expect(screen.queryByText('Categories to edit')).toBeNull();
    expect(screen.getAllByRole('button', { name: /^Traits \d+$/ })).toHaveLength(1);
    expect(screen.getByRole('button', { name: 'Traits 2' })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    expect(screen.getByText('Always included')).toBeVisible();
    expect(screen.getAllByText('Excluded categories keep their current entries.')).toHaveLength(1);

    // Excluding the open category leaves it selected but explains how to edit it.
    const includeTraits = screen.getByRole('checkbox', { name: 'Include Traits' });
    fireEvent.click(includeTraits);
    expect(includeTraits).not.toBeChecked();
    expect(screen.getByRole('button', { name: 'Traits 2' })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    expect(screen.getByText('Traits are not in this package. Include them to edit.')).toBeVisible();
    expect(screen.queryByRole('button', { name: 'Night Vision' })).toBeNull();
    fireEvent.click(includeTraits);
    expect(screen.getByRole('button', { name: 'Night Vision' })).toBeVisible();

    // Opening a category does not change whether it is included.
    openCategory('languages');
    expect(screen.getByRole('button', { name: 'Languages 0' })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    expect(screen.getByRole('checkbox', { name: 'Include Languages' })).toBeChecked();
    fireEvent.click(screen.getByRole('checkbox', { name: 'Include Languages' }));
    fireEvent.click(screen.getByRole('button', { name: 'Review package' }));
    await waitFor(() => expect(onReview).toHaveBeenCalledTimes(1));
    const yaml = onReview.mock.calls[0]?.[0].yaml as string;
    expect(yaml).toContain('traits:');
    expect(yaml).not.toContain('languages:');
  });
});

describe('LibraryPackageEditor draft retention', () => {
  it('uses staged race changes when identifying a lens repair collision', () => {
    const entry = (id: string, name: string, kind: 'race' | 'lens') =>
      libraryRaceOut.parse({
        id,
        campaignId: campaign.id,
        revision: 1,
        createdAt: '2026-01-01T00:00:00.000Z',
        updatedAt: '2026-01-01T00:00:00.000Z',
        name,
        kind,
        key: name.toLowerCase().replaceAll(' ', '-'),
        traits: [{ key: kind === 'race' ? 'original' : 'lens-trait', name: 'Trait', points: 1 }],
      });
    const races = [
      entry('0193b3c0-f1f0-7000-8000-000000000021', 'Staged race', 'race'),
      entry('0193b3c0-f1f0-7000-8000-000000000022', 'Staged lens', 'lens'),
    ];
    render(
      <LibraryPackageEditor
        campaign={campaign}
        library={{ ...library, races } as unknown as LocalLibrary}
        onReview={vi.fn()}
        onCancel={vi.fn()}
      />,
    );
    openCategory('races');
    fireEvent.click(screen.getByRole('button', { name: 'Staged race' }));
    fireEvent.click(screen.getByText('Racial profile and options', { selector: 'summary' }));
    fireEvent.click(screen.getByText('Repair reference key', { selector: 'summary' }));
    fireEvent.change(screen.getByLabelText('Reference key, Specific traits 1'), {
      target: { value: 'staged-key' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Staged lens' }));
    const summaries = screen.getAllByText('Racial profile and options', { selector: 'summary' });
    const visibleSummary = summaries.find((element) => !element.closest('[hidden]'));
    if (!visibleSummary) throw new Error('Visible racial profile not found');
    fireEvent.click(visibleSummary);
    const repair = screen
      .getAllByText('Repair reference key', { selector: 'summary' })
      .find((element) => !element.closest('[hidden]'));
    if (!repair) throw new Error('Visible reference repair not found');
    fireEvent.click(repair);
    const input = screen
      .getAllByLabelText('Reference key, Specific traits 1')
      .find((element) => !element.closest('[hidden]'));
    if (!input) throw new Error('Visible reference input not found');
    fireEvent.change(input, { target: { value: 'staged-key' } });
    expect(repair.closest('details')).toHaveTextContent('Proposed key also occurs in: Staged race');
    expect(repair.closest('details')).not.toHaveTextContent(
      'Proposed key is also added by: Staged lens',
    );
  });
  it('names each invalid row that blocks package review until corrected', async () => {
    const onReview = vi.fn();
    render(
      <LibraryPackageEditor
        campaign={campaign}
        library={library}
        onReview={onReview}
        onCancel={vi.fn()}
      />,
    );
    const openBasePoints = () => {
      const input = screen
        .getAllByLabelText('Base points')
        .find((candidate) => !candidate.closest('[hidden]'));
      if (!input) throw new Error('no open Base points field');
      return input;
    };

    fireEvent.click(screen.getByRole('button', { name: 'Night Vision' }));
    const points = openBasePoints();
    fireEvent.change(points, { target: { value: 'not a number' } });
    fireEvent.blur(points);
    fireEvent.click(screen.getByRole('button', { name: 'High Jump' }));
    const highJumpPoints = openBasePoints();
    fireEvent.change(highJumpPoints, { target: { value: '-2' } });
    fireEvent.blur(highJumpPoints);
    openCategory('skills');
    openCategory('traits');

    fireEvent.click(screen.getByRole('button', { name: 'Night Vision' }));
    expect(openBasePoints()).toHaveValue('not a number');
    fireEvent.click(screen.getByRole('button', { name: 'Review package' }));
    expect(screen.getByRole('alert')).toHaveTextContent(
      'Traits: Night Vision — Base points: Invalid input: expected number, received string',
    );
    expect(screen.getByRole('alert')).not.toHaveTextContent('library.traits.0.basePoints');
    expect(onReview).not.toHaveBeenCalled();

    fireEvent.change(openBasePoints(), { target: { value: '3' } });
    fireEvent.click(screen.getByRole('button', { name: 'High Jump' }));
    fireEvent.change(openBasePoints(), { target: { value: '4' } });
    fireEvent.click(screen.getByRole('button', { name: 'Review package' }));
    await waitFor(() => expect(onReview).toHaveBeenCalledTimes(1));
  });

  it('names multiple invalid item rows that block package review', async () => {
    const onReview = vi.fn();
    const libraryWithOrdinaryError = {
      ...library,
      traits: library.traits.map((trait, index) =>
        index === 0 ? { ...trait, basePoints: 'not a number' } : trait,
      ),
    } as unknown as LocalLibrary;
    render(
      <LibraryPackageEditor
        campaign={campaign}
        library={libraryWithOrdinaryError}
        onReview={onReview}
        onCancel={vi.fn()}
      />,
    );
    openCategory('items');
    const openDr = () => {
      const input = screen
        .getAllByLabelText('Damage resistance (DR)')
        .find((candidate) => !candidate.closest('[hidden]'));
      if (!input) throw new Error('no open Damage resistance (DR) field');
      return input;
    };

    fireEvent.click(screen.getByRole('button', { name: 'Iron vest' }));
    fireEvent.change(openDr(), { target: { value: '-1' } });
    fireEvent.click(screen.getByRole('button', { name: 'Mail underlayer' }));
    fireEvent.change(openDr(), { target: { value: '-1' } });

    const alert = screen
      .getAllByRole('alert')
      .find((candidate) => candidate.textContent?.includes('Correct invalid fields'));
    expect(alert).toBeDefined();
    expect(alert).toHaveTextContent(
      'Correct invalid fields before reviewing this package: Items: Iron vest; Items: Mail underlayer.',
    );
    expect(alert).toHaveTextContent(
      'Traits: Night Vision — Base points: Invalid input: expected number, received string',
    );
    expect(screen.getByRole('button', { name: 'Review package' })).toBeDisabled();
    expect(screen.queryByText(/library\.items\.0\.armor/)).not.toBeInTheDocument();
    expect(onReview).not.toHaveBeenCalled();
  });

  it('opens lens removals and reviews unchanged when a race has omitted profile arrays', async () => {
    const onReview = vi.fn();
    const libraryWithRaceAndLens = {
      ...library,
      races: [
        {
          id: '0193b3c0-f1f0-7000-8000-000000000020',
          campaignId: campaign.id,
          revision: 1,
          key: 'elf',
          name: 'Elf',
          kind: 'race',
          points: 0,
          attributeModifiers: {},
          tags: [],
        },
        {
          id: '0193b3c0-f1f0-7000-8000-000000000021',
          campaignId: campaign.id,
          revision: 1,
          key: 'keen-senses',
          name: 'Keen senses lens',
          kind: 'lens',
          compatibleRaceKeys: ['elf'],
          removesTraits: ['night-vision'],
          removesSkills: ['bow'],
          tags: [],
        },
      ],
    } as unknown as LocalLibrary;
    render(
      <LibraryPackageEditor
        campaign={campaign}
        library={libraryWithRaceAndLens}
        onReview={onReview}
        onCancel={vi.fn()}
      />,
    );

    openCategory('races');
    fireEvent.click(screen.getByRole('button', { name: 'Keen senses lens' }));
    const summary = screen.getByText('Racial profile and options', { selector: 'summary' });
    const details = summary.closest('details');
    expect(details).not.toBeNull();
    fireEvent.click(summary);
    await waitFor(() => expect(details).toHaveProperty('open', true));

    expect(screen.getByLabelText('Removes Traits 1 name')).toHaveValue('night-vision');
    expect(screen.getByLabelText('Removes Skills 1 name')).toHaveValue('bow');
    fireEvent.click(screen.getByRole('button', { name: 'Review package' }));
    await waitFor(() => expect(onReview).toHaveBeenCalledTimes(1));
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });
});
