import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { campaignHouseRules } from '../../../../shared/schemas/campaign.ts';
import type { CharacterDetail } from '../../../../shared/schemas/character.ts';
import { traitEffect } from '../../../../shared/schemas/effects.ts';
import { type LocalCampaign, getLocalDb } from '../../../db/dexie.ts';
import { ToastProvider } from '../../../lib/toast.tsx';
import { TraitsPanel } from './TraitsPanel.tsx';

const enqueueCreate = vi.hoisted(() => vi.fn().mockResolvedValue(undefined));
const enqueueFieldPatch = vi.hoisted(() => vi.fn().mockResolvedValue(undefined));
beforeEach(() => {
  enqueueCreate.mockClear();
  enqueueFieldPatch.mockReset().mockResolvedValue(undefined);
  localStorage.clear();
});
const pick = vi.hoisted(() => ({
  id: '0193b3c0-f1f0-7000-8000-00000000f001',
  campaignId: '0193b3c0-f1f0-7000-8000-00000000c002',
  name: 'Gifted',
  kind: 'advantage',
  basePoints: 10,
  pointsPerLevel: null,
  availableModifiers: [],
  variants: [],
  effects: [{ target: 'dx', value: 2 }],
}));
vi.mock('../../../sync/outbox.ts', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../sync/outbox.ts')>()),
  enqueueCreate,
  enqueueFieldPatch,
}));
vi.mock('./useLibraryFetcher.ts', () => ({
  useLibraryFetcher: () => ({ fetchOptions: async () => [] }),
}));
vi.mock('../../../components/ui/LibraryAutocomplete.tsx', () => ({
  LibraryAutocomplete: ({ value, onPick }: { value: string; onPick: (value: unknown) => void }) => (
    <div>
      <input aria-label="Trait name" value={value} readOnly />
      <button type="button" onClick={() => onPick(pick)}>
        Pick Gifted
      </button>
    </div>
  ),
}));

it('keeps a campaign trait pick in its own campaign draft when the campaign changes', async () => {
  const character = {
    id: 'char-1',
    campaignId: pick.campaignId,
    traits: [],
  } as unknown as CharacterDetail;
  const queryClient = new QueryClient();
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={queryClient}>
      <ToastProvider>{children}</ToastProvider>
    </QueryClientProvider>
  );
  const view = render(<TraitsPanel character={character} canWrite />, { wrapper });
  fireEvent.click(screen.getByRole('button', { name: '+ Add trait' }));
  fireEvent.click(screen.getByRole('button', { name: 'Pick Gifted' }));
  view.rerender(
    <TraitsPanel character={{ ...character, campaignId: 'other-campaign' }} canWrite />,
  );
  expect(screen.getByLabelText('Trait name')).toHaveValue('');
  fireEvent.click(screen.getByRole('button', { name: 'Add' }));
  expect(enqueueCreate).not.toHaveBeenCalled();
  view.rerender(<TraitsPanel character={character} canWrite />);
  expect(screen.getByLabelText('Trait name')).toHaveValue('Gifted');
  fireEvent.click(screen.getByRole('button', { name: 'Add' }));
  await waitFor(() => expect(enqueueCreate).toHaveBeenCalledOnce());
  expect(enqueueCreate.mock.calls[0]?.[0].localLibraryMechanics).toMatchObject({
    campaignId: pick.campaignId,
    sourceId: pick.id,
  });
  enqueueCreate.mockClear();
  fireEvent.click(screen.getByRole('button', { name: 'Pick Gifted' }));
  view.rerender(<TraitsPanel character={{ ...character, campaignId: null }} canWrite />);
  expect(screen.getByLabelText('Trait name')).toHaveValue('');
  fireEvent.change(screen.getByLabelText('Trait name'), { target: { value: 'Custom' } });
  fireEvent.click(screen.getByRole('button', { name: 'Add' }));
  await waitFor(() => expect(enqueueCreate).toHaveBeenCalledOnce());
  expect(enqueueCreate.mock.calls[0]?.[0].attemptedValue).toMatchObject({ name: 'Custom' });
  expect(enqueueCreate.mock.calls[0]?.[0].attemptedValue).not.toHaveProperty('libraryTraitId');
  expect(enqueueCreate.mock.calls[0]?.[0].localLibraryMechanics).toBeNull();
});

it('keeps a later selection of the same trait while the first add is pending', async () => {
  let settle: (() => void) | undefined;
  enqueueCreate.mockImplementationOnce(
    () =>
      new Promise<void>((resolve) => {
        settle = resolve;
      }),
  );
  const character = {
    id: 'char-1',
    campaignId: pick.campaignId,
    traits: [],
  } as unknown as CharacterDetail;
  render(
    <QueryClientProvider client={new QueryClient()}>
      <ToastProvider>
        <TraitsPanel character={character} canWrite />
      </ToastProvider>
    </QueryClientProvider>,
  );
  fireEvent.click(screen.getByRole('button', { name: '+ Add trait' }));
  fireEvent.click(screen.getByRole('button', { name: 'Pick Gifted' }));
  fireEvent.click(screen.getByRole('button', { name: 'Add' }));
  await waitFor(() => expect(enqueueCreate).toHaveBeenCalledOnce());
  fireEvent.click(screen.getByRole('button', { name: 'Pick Gifted' }));
  settle?.();
  await waitFor(() => expect(screen.getByRole('button', { name: 'Add' })).toBeEnabled());
  expect(screen.getByLabelText('Trait name')).toHaveValue('Gifted');
  expect(screen.getByRole('button', { name: 'Pick Gifted' })).toBeVisible();
});

it('prices selected limitations against the campaign limitation cap', async () => {
  const db = getLocalDb();
  await db.campaigns.put({
    id: pick.campaignId,
    houseRules: campaignHouseRules.parse({ limitationCapPercent: 50 }),
  } as LocalCampaign);
  const original = pick.availableModifiers;
  pick.availableModifiers = [
    { name: 'Severe limits', category: 'limitation', costType: 'percent', costValue: -90 },
  ] as never;
  try {
    const character = {
      id: 'char-1',
      campaignId: pick.campaignId,
      traits: [],
    } as unknown as CharacterDetail;
    render(
      <QueryClientProvider client={new QueryClient()}>
        <ToastProvider>
          <TraitsPanel character={character} canWrite />
        </ToastProvider>
      </QueryClientProvider>,
    );
    fireEvent.click(screen.getByRole('button', { name: '+ Add trait' }));
    fireEvent.click(screen.getByRole('button', { name: 'Pick Gifted' }));
    fireEvent.click(screen.getByRole('button', { name: /Severe limits/ }));
    await waitFor(() =>
      expect(screen.getByLabelText('Final point cost')).toHaveTextContent('10 → 5 pts'),
    );
    fireEvent.click(screen.getByRole('button', { name: 'Add' }));
    await waitFor(() => expect(enqueueCreate).toHaveBeenCalledOnce());
    expect(enqueueCreate.mock.calls[0]?.[0].attemptedValue).toMatchObject({ points: 5 });
  } finally {
    pick.availableModifiers = original;
    await db.campaigns.delete(pick.campaignId);
  }
});

const ownedTrait = {
  id: '01997c5c-8d80-7000-8000-000000000010',
  characterId: '01997c5c-8d80-7000-8000-000000000011',
  kind: 'advantage',
  name: 'Weapon Mastery',
  points: 10,
  level: null,
  variantName: null,
  notes: null,
  modifiers: [],
  libraryTraitId: null,
  customEffects: [],
  createdAt: new Date().toISOString(),
  updatedAt: new Date().toISOString(),
} as const;

afterEach(async () => {
  await getLocalDb().characterTraits.delete(ownedTrait.id);
  await getLocalDb().outbox.where('entityId').equals(ownedTrait.id).delete();
});

async function storeEffectsPatch(args: {
  entityId: string;
  fieldPath: string;
  attemptedValue: unknown;
}) {
  if (args.fieldPath !== 'customEffects') throw new Error(`Unexpected field ${args.fieldPath}`);
  await getLocalDb().characterTraits.update(args.entityId, {
    customEffects: traitEffect.array().max(50).parse(args.attemptedValue),
  });
}

async function seedOwnedTrait(
  customEffects: Array<{ target: 'dx'; value: number; scaling: 'flat' }> = [],
) {
  await getLocalDb().characterTraits.put({
    ...ownedTrait,
    modifiers: [],
    customEffects,
    revision: 1,
  });
}

function renderCharacterTraits(traits: readonly unknown[], canWrite = true) {
  const character = {
    id: ownedTrait.characterId,
    campaignId: null,
    traits,
    inventory: [],
  } as unknown as CharacterDetail;
  const queryClient = new QueryClient();
  return render(
    <QueryClientProvider client={queryClient}>
      <ToastProvider>
        <TraitsPanel character={character} canWrite={canWrite} />
      </ToastProvider>
    </QueryClientProvider>,
  );
}

it('reveals an anchored trait through the active search filter, then honors a new search', async () => {
  const other = { ...ownedTrait, id: '01997c5c-8d80-7000-8000-000000000012', name: 'Other trait' };
  const character = {
    id: ownedTrait.characterId,
    campaignId: null,
    traits: [ownedTrait, other],
    inventory: [],
  } as unknown as CharacterDetail;
  const queryClient = new QueryClient();
  const view = render(
    <QueryClientProvider client={queryClient}>
      <ToastProvider>
        <TraitsPanel character={character} canWrite anchorTraitId={null} />
      </ToastProvider>
    </QueryClientProvider>,
  );

  const search = screen.getByRole('searchbox', { name: 'Search traits' });
  fireEvent.change(search, { target: { value: 'Other trait' } });
  const row = document.getElementById(`trait-${ownedTrait.id}`);
  expect(row).not.toBeVisible();

  view.rerender(
    <QueryClientProvider client={queryClient}>
      <ToastProvider>
        <TraitsPanel character={character} canWrite anchorTraitId={ownedTrait.id} />
      </ToastProvider>
    </QueryClientProvider>,
  );
  await waitFor(() => expect(row).toBeVisible());
  expect(row).toHaveAttribute('aria-current', 'true');
  expect(search).toHaveValue('');

  fireEvent.change(search, { target: { value: 'Other trait' } });
  await waitFor(() => expect(row).not.toBeVisible());
  expect(document.getElementById(`trait-${other.id}`)).toBeVisible();
});

function renderOwnedTrait() {
  return renderCharacterTraits([ownedTrait]);
}

function openTraitEditor(name = 'Weapon Mastery') {
  fireEvent.click(screen.getByRole('button', { name: `Edit ${name}` }));
}

function addDxEffect() {
  openTraitEditor();
  fireEvent.click(screen.getByRole('button', { name: '+ Add effects' }));
  fireEvent.click(screen.getByRole('button', { name: '+ Add effect' }));
  fireEvent.change(screen.getByLabelText('Effect 1 target'), { target: { value: 'dx' } });
}

it('saves character-owned effects through the trait outbox field', async () => {
  renderOwnedTrait();
  addDxEffect();
  fireEvent.click(screen.getByRole('button', { name: 'Save effects' }));
  await waitFor(() => expect(enqueueFieldPatch).toHaveBeenCalledOnce());
  expect(enqueueFieldPatch).toHaveBeenCalledWith(
    expect.objectContaining({
      entityClass: 'character_trait',
      entityId: ownedTrait.id,
      fieldPath: 'customEffects',
      attemptedValue: [{ target: 'dx', value: 1, scaling: 'flat' }],
    }),
  );
});

it('can remove an empty Effects section without writing a trait patch', async () => {
  await seedOwnedTrait();
  const actual =
    await vi.importActual<typeof import('../../../sync/outbox.ts')>('../../../sync/outbox.ts');
  enqueueFieldPatch.mockImplementation(actual.enqueueFieldPatch);
  renderOwnedTrait();
  openTraitEditor('Weapon Mastery');
  fireEvent.click(screen.getByRole('button', { name: '+ Add effects' }));
  fireEvent.click(screen.getByRole('button', { name: 'Remove effects' }));
  await waitFor(() => expect(screen.getByRole('button', { name: '+ Add effects' })).toBeVisible());
  expect(screen.queryByText('Effects')).not.toBeInTheDocument();
  expect(await getLocalDb().outbox.where('entityId').equals(ownedTrait.id).count()).toBe(0);
});

it('removes saved effects through the outbox and restores the compact add control', async () => {
  await seedOwnedTrait([{ target: 'dx', value: 1, scaling: 'flat' }]);
  enqueueFieldPatch.mockImplementation(
    async (args: { entityId: string; fieldPath: string; attemptedValue: unknown }) => {
      await storeEffectsPatch(args);
    },
  );
  renderCharacterTraits([
    { ...ownedTrait, customEffects: [{ target: 'dx', value: 1, scaling: 'flat' }] },
  ]);
  openTraitEditor('Weapon Mastery');
  fireEvent.click(screen.getByText('Effects (1)'));
  fireEvent.click(screen.getByRole('button', { name: 'Remove effects' }));
  await waitFor(() =>
    expect(enqueueFieldPatch).toHaveBeenCalledWith(
      expect.objectContaining({ fieldPath: 'customEffects', attemptedValue: [] }),
    ),
  );
  await waitFor(() => expect(screen.getByRole('button', { name: '+ Add effects' })).toBeVisible());
});

it('keeps saved effects visible and flashes the editor if removal fails', async () => {
  await seedOwnedTrait([{ target: 'dx', value: 1, scaling: 'flat' }]);
  enqueueFieldPatch.mockRejectedValueOnce(new Error('effect rejected'));
  renderCharacterTraits([
    { ...ownedTrait, customEffects: [{ target: 'dx', value: 1, scaling: 'flat' }] },
  ]);
  openTraitEditor('Weapon Mastery');
  fireEvent.click(screen.getByText('Effects (1)'));
  fireEvent.click(screen.getByRole('button', { name: 'Remove effects' }));
  await screen.findByText(/Couldn't save Weapon Mastery effects — effect rejected/);
  await waitFor(() => expect(screen.getByText('Effects (1)')).toBeVisible());
  expect(screen.getByText('Effects (1)').closest('details')).toHaveAttribute(
    'data-flashing',
    'true',
  );
});

it.each(['success', 'rejection'] as const)(
  'retains a newer invalid effect draft when older removal settles with %s',
  async (outcome) => {
    const saved = [{ target: 'dx' as const, value: 1, scaling: 'flat' as const }];
    await seedOwnedTrait(saved);
    let settle!: () => void;
    enqueueFieldPatch.mockImplementationOnce(
      async (args: { entityId: string; fieldPath: string; attemptedValue: unknown }) => {
        await new Promise<void>((resolve, reject) => {
          settle = () => (outcome === 'success' ? resolve() : reject(new Error('effect rejected')));
        });
        await storeEffectsPatch(args);
      },
    );
    renderCharacterTraits([{ ...ownedTrait, customEffects: saved }]);
    openTraitEditor();
    fireEvent.click(screen.getByText('Effects (1)'));
    fireEvent.click(screen.getByRole('button', { name: 'Remove effects' }));
    await waitFor(() => expect(enqueueFieldPatch).toHaveBeenCalledOnce());
    fireEvent.click(screen.getByRole('button', { name: '+ Add effect' }));
    const skill = screen.getByLabelText('Skill name');
    fireEvent.change(skill, { target: { value: ' ' } });
    await act(async () => settle());
    expect(screen.getByLabelText('Skill name')).toHaveValue(' ');
    expect(await screen.findByRole('button', { name: 'Save effects' })).toBeDisabled();
    if (outcome === 'rejection') {
      expect(
        await screen.findByText(/Couldn't save Weapon Mastery effects — effect rejected/),
      ).toBeVisible();
      expect(screen.getByText('Effects').closest('details')).toHaveAttribute(
        'data-flashing',
        'true',
      );
    }
    fireEvent.change(skill, { target: { value: 'Broadsword' } });
    expect(screen.getByRole('button', { name: 'Save effects' })).toBeEnabled();
  },
);

it('queues removal behind an in-flight effects save', async () => {
  await seedOwnedTrait();
  let settleFirst: (() => void) | undefined;
  enqueueFieldPatch.mockImplementationOnce(
    async (args: { entityId: string; fieldPath: string; attemptedValue: unknown }) => {
      await new Promise<void>((resolve) => {
        settleFirst = resolve;
      });
      await storeEffectsPatch(args);
    },
  );
  enqueueFieldPatch.mockImplementation(
    async (args: { entityId: string; fieldPath: string; attemptedValue: unknown }) => {
      await storeEffectsPatch(args);
    },
  );
  renderOwnedTrait();
  addDxEffect();
  fireEvent.click(screen.getByRole('button', { name: 'Save effects' }));
  fireEvent.click(screen.getByRole('button', { name: 'Remove effects' }));
  expect(
    enqueueFieldPatch.mock.calls.filter(([args]) => args.fieldPath === 'customEffects'),
  ).toHaveLength(1);
  settleFirst?.();
  await waitFor(() =>
    expect(
      enqueueFieldPatch.mock.calls.filter(([args]) => args.fieldPath === 'customEffects'),
    ).toHaveLength(2),
  );
  expect(enqueueFieldPatch.mock.calls.at(-1)?.[0]).toMatchObject({
    fieldPath: 'customEffects',
    attemptedValue: [],
  });
  await waitFor(() => expect(screen.getByRole('button', { name: '+ Add effects' })).toBeVisible());
});

it('retains a visible rollback event when an owned-effects save fails', async () => {
  await seedOwnedTrait();
  enqueueFieldPatch.mockRejectedValueOnce(new Error('effect rejected'));
  renderOwnedTrait();
  addDxEffect();
  fireEvent.click(screen.getByRole('button', { name: 'Save effects' }));
  await screen.findByText(/Couldn't save Weapon Mastery effects — effect rejected/);
  expect(await screen.findByText('No mechanical effects.')).toBeInTheDocument();
  expect(screen.getByText('Effects').closest('details')).toHaveAttribute('data-flashing', 'true');
});

it('queues a newer same-field effect save and lets a different field save in parallel', async () => {
  let settleFirst: (() => void) | undefined;
  enqueueFieldPatch.mockImplementationOnce(
    () =>
      new Promise<void>((resolve) => {
        settleFirst = resolve;
      }),
  );
  renderOwnedTrait();
  addDxEffect();
  fireEvent.click(screen.getByRole('button', { name: 'Save effects' }));

  fireEvent.change(screen.getByLabelText('Effect 1 bonus'), { target: { value: '2' } });
  fireEvent.click(screen.getByRole('button', { name: 'Save latest changes' }));
  const points = screen.getByLabelText('Weapon Mastery points');
  fireEvent.change(points, { target: { value: '12' } });
  fireEvent.blur(points);

  await waitFor(() =>
    expect(enqueueFieldPatch).toHaveBeenCalledWith(
      expect.objectContaining({ fieldPath: 'points', attemptedValue: 12 }),
    ),
  );
  expect(
    enqueueFieldPatch.mock.calls.filter(([args]) => args.fieldPath === 'customEffects'),
  ).toHaveLength(1);
  settleFirst?.();
  await waitFor(() =>
    expect(
      enqueueFieldPatch.mock.calls.filter(([args]) => args.fieldPath === 'customEffects'),
    ).toHaveLength(2),
  );
  expect(enqueueFieldPatch.mock.calls.at(-1)?.[0]).toMatchObject({
    fieldPath: 'customEffects',
    attemptedValue: [{ target: 'dx', value: 2, scaling: 'flat' }],
  });
});

it('uses the same compact searchable and sortable table pattern as skills', () => {
  const secondTrait = {
    ...ownedTrait,
    id: '01997c5c-8d80-7000-8000-000000000012',
    name: 'Acute Vision',
    kind: 'advantage',
    points: 2,
    level: 2,
    notes: 'Sharp-eyed scout',
  } as const;
  const character = {
    id: ownedTrait.characterId,
    campaignId: null,
    traits: [ownedTrait, secondTrait],
    inventory: [],
  } as unknown as CharacterDetail;
  const queryClient = new QueryClient();
  render(
    <QueryClientProvider client={queryClient}>
      <ToastProvider>
        <TraitsPanel character={character} canWrite />
      </ToastProvider>
    </QueryClientProvider>,
  );

  const table = screen.getByRole('table', { name: 'Traits' });
  expect(screen.getByRole('searchbox', { name: 'Search traits' })).toBeVisible();
  for (const label of ['Trait', 'Type', 'Points', 'Level']) {
    expect(screen.getByRole('button', { name: `Sort by ${label}` })).toBeVisible();
  }
  expect(within(table).queryByRole('button', { name: /^Reorder / })).not.toBeInTheDocument();
  // The closed add form stays mounted so a pending add can finish, but is hidden.
  expect(screen.getByLabelText('Trait name')).not.toBeVisible();
  expect(screen.getByRole('button', { name: '+ Add trait' })).toHaveAttribute(
    'aria-expanded',
    'false',
  );

  fireEvent.change(screen.getByRole('searchbox', { name: 'Search traits' }), {
    target: { value: 'scout' },
  });
  expect(within(table).getByText('Acute Vision')).toBeVisible();
  expect(within(table).getByText('Weapon Mastery')).not.toBeVisible();

  fireEvent.change(screen.getByRole('searchbox', { name: 'Search traits' }), {
    target: { value: '' },
  });
  fireEvent.click(screen.getByRole('button', { name: 'Sort by Points' }));
  expect(within(table).getAllByRole('rowgroup')[1]).toHaveAccessibleName('Acute Vision');
});

it('opens one full-width trait editor and keeps unset advanced details out of the way', () => {
  renderOwnedTrait();
  expect(screen.queryByRole('heading', { name: 'Edit Weapon Mastery' })).not.toBeInTheDocument();
  openTraitEditor('Weapon Mastery');
  expect(screen.queryByRole('heading', { name: 'Edit Weapon Mastery' })).not.toBeInTheDocument();
  expect(screen.getByLabelText('Weapon Mastery name')).toBeVisible();
  expect(screen.getByLabelText('Weapon Mastery points')).toBeVisible();
  expect(screen.getByLabelText('Weapon Mastery description')).toBeVisible();
  expect(screen.queryByText('Source & rules')).not.toBeInTheDocument();
  expect(screen.getByRole('button', { name: '+ Add effects' })).toBeVisible();
  expect(screen.getByRole('button', { name: 'Delete trait' })).toBeVisible();
});

it('shows rendered Markdown details without opening the editor', async () => {
  renderCharacterTraits([{ ...ownedTrait, notes: 'Use **either hand** freely' }]);
  fireEvent.click(screen.getByRole('button', { name: 'View Weapon Mastery' }));
  expect((await screen.findByText('either hand')).tagName).toBe('STRONG');
  expect(screen.queryByLabelText('Weapon Mastery name')).not.toBeVisible();
  fireEvent.click(screen.getByRole('button', { name: 'View Weapon Mastery' }));
  expect(screen.queryByText('either hand')).not.toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'View Weapon Mastery' })).toHaveAttribute(
    'aria-expanded',
    'false',
  );
});

it('preserves unsaved custom-effect drafts when disclosures close or search hides the row', () => {
  renderCharacterTraits([
    ownedTrait,
    {
      ...ownedTrait,
      id: '01997c5c-8d80-7000-8000-000000000013',
      name: 'Fit',
      points: 5,
    },
  ]);
  openTraitEditor('Weapon Mastery');
  fireEvent.click(screen.getByRole('button', { name: '+ Add effects' }));
  fireEvent.click(screen.getByRole('button', { name: '+ Add effect' }));

  fireEvent.click(screen.getByText('Effects'));
  expect(screen.getByLabelText('Effect 1 target')).not.toBeVisible();
  fireEvent.click(screen.getByText('Effects'));
  expect(screen.getByLabelText('Effect 1 target')).toBeVisible();

  fireEvent.change(screen.getByLabelText('Effect 1 target'), { target: { value: 'dx' } });
  fireEvent.change(screen.getByLabelText('Effect 1 bonus'), { target: { value: '2' } });
  fireEvent.click(screen.getByRole('button', { name: 'Done' }));
  openTraitEditor('Fit');
  fireEvent.click(screen.getByRole('button', { name: 'Done' }));
  fireEvent.change(screen.getByRole('searchbox', { name: 'Search traits' }), {
    target: { value: 'no matching trait' },
  });
  fireEvent.change(screen.getByRole('searchbox', { name: 'Search traits' }), {
    target: { value: '' },
  });
  openTraitEditor('Weapon Mastery');
  expect(screen.getByLabelText('Effect 1 bonus')).toHaveValue('2');
  expect(enqueueFieldPatch).not.toHaveBeenCalled();
});

it('keeps browsing controls available while removing trait mutations for readers', async () => {
  const character = {
    id: ownedTrait.characterId,
    campaignId: null,
    traits: [
      {
        ...ownedTrait,
        notes: 'A visible note',
        customEffects: [
          { target: 'dr', value: 2, scaling: 'flat', hitLocation: 'Torso' },
          {
            target: 'weapon_accuracy',
            value: 1,
            scaling: 'flat',
            weaponSelector: {
              kind: 'inventory_item',
              inventoryItemId: '01997c5c-8d80-7000-8000-000000000099',
            },
          },
        ],
      },
    ],
    inventory: [
      {
        id: '01997c5c-8d80-7000-8000-000000000099',
        name: 'Fine sword',
      },
    ],
  } as unknown as CharacterDetail;
  const queryClient = new QueryClient();
  render(
    <QueryClientProvider client={queryClient}>
      <ToastProvider>
        <TraitsPanel character={character} canWrite={false} />
      </ToastProvider>
    </QueryClientProvider>,
  );

  expect(screen.getByRole('searchbox', { name: 'Search traits' })).toBeVisible();
  expect(screen.getByRole('button', { name: 'Sort by Trait' })).toBeVisible();
  expect(screen.getByRole('button', { name: 'View Weapon Mastery' })).toBeVisible();
  expect(screen.queryByRole('button', { name: 'Details' })).not.toBeInTheDocument();
  expect(screen.queryByRole('button', { name: '+ Add trait' })).not.toBeInTheDocument();
  expect(screen.queryByRole('button', { name: 'Edit Weapon Mastery' })).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'View Weapon Mastery' }));
  expect(await screen.findByText('A visible note')).toBeVisible();
  expect(screen.getByText('+2 to Damage Resistance at Torso')).toBeVisible();
  expect(screen.getByText(/\+1 to Weapon Accuracy for “Fine sword”/)).toBeVisible();
  expect(screen.queryByRole('button', { name: 'Delete trait' })).not.toBeInTheDocument();
});

// Rendered note text outside the (also Markdown-rendering) description editor.
function readOnlyNote() {
  return screen
    .queryAllByText('either hand')
    .filter((element) => !element.closest('[aria-label="Weapon Mastery description"]'));
}

it('opens the editor straight from the pencil and Done returns to the closed row', async () => {
  renderCharacterTraits([{ ...ownedTrait, notes: 'Use **either hand** freely' }]);
  const edit = screen.getByRole('button', { name: 'Edit Weapon Mastery' });
  fireEvent.click(edit);
  expect(screen.getByLabelText('Weapon Mastery name')).toBeVisible();
  expect(edit).toHaveAttribute('aria-expanded', 'true');
  expect(readOnlyNote()).toHaveLength(0);
  fireEvent.click(screen.getByRole('button', { name: 'Done' }));
  expect(screen.getByLabelText('Weapon Mastery name')).not.toBeVisible();
  expect(edit).toHaveAttribute('aria-expanded', 'false');
  expect(screen.getByRole('button', { name: 'View Weapon Mastery' })).toHaveAttribute(
    'aria-expanded',
    'false',
  );
  expect(readOnlyNote()).toHaveLength(0);
});

it('switches between details and editing, and the pencil closes its editor', async () => {
  renderCharacterTraits([{ ...ownedTrait, notes: 'Use **either hand** freely' }]);
  const name = screen.getByRole('button', { name: 'View Weapon Mastery' });
  fireEvent.click(name);
  expect(await screen.findByText('either hand')).toBeVisible();
  fireEvent.click(screen.getByRole('button', { name: 'Edit Weapon Mastery' }));
  expect(readOnlyNote()).toHaveLength(0);
  expect(screen.getByLabelText('Weapon Mastery name')).toBeVisible();
  expect(name).toHaveAttribute('aria-expanded', 'false');
  fireEvent.click(screen.getByRole('button', { name: 'Edit Weapon Mastery' }));
  expect(screen.getByLabelText('Weapon Mastery name')).not.toBeVisible();
});

it('keeps a name with nothing to show as plain text', () => {
  for (const canWrite of [true, false]) {
    const view = renderCharacterTraits(
      [
        {
          ...ownedTrait,
          description: null,
          notes: null,
          libraryMechanics: undefined,
          modifiers: [],
          customEffects: [],
        },
      ],
      canWrite,
    );
    expect(screen.queryByRole('button', { name: 'View Weapon Mastery' })).not.toBeInTheDocument();
    expect(screen.getByText('Weapon Mastery')).toBeVisible();
    expect(screen.queryAllByRole('button', { name: 'Edit Weapon Mastery' })).toHaveLength(
      canWrite ? 1 : 0,
    );
    view.unmount();
  }
});

it('keeps an invalid points draft and requires a name instead of defaulting to 0', async () => {
  enqueueCreate.mockClear();
  const character = { id: 'char-1', campaignId: null, traits: [] } as unknown as CharacterDetail;
  render(
    <QueryClientProvider client={new QueryClient()}>
      <ToastProvider>
        <TraitsPanel character={character} canWrite />
      </ToastProvider>
    </QueryClientProvider>,
  );
  fireEvent.click(screen.getByRole('button', { name: '+ Add trait' }));
  fireEvent.click(screen.getByRole('button', { name: 'Add' }));
  expect(screen.getByRole('alert')).toHaveTextContent('Enter a trait name.');
  expect(screen.getByLabelText('Trait name')).toHaveFocus();

  fireEvent.change(screen.getByLabelText('Trait name'), { target: { value: 'Luck' } });
  const pts = screen.getByLabelText('Pts');
  for (const [raw, message] of [
    ['', 'Enter points (0 for none).'],
    ['2.5', 'Enter a whole number.'],
    ['1001', 'Must be between -1000 and 1000.'],
  ] as const) {
    fireEvent.change(pts, { target: { value: raw } });
    fireEvent.click(screen.getByRole('button', { name: 'Add' }));
    expect(screen.getByRole('alert')).toHaveTextContent(message);
    expect(pts).toHaveValue(raw);
    expect(pts).toHaveFocus();
  }
  expect(enqueueCreate).not.toHaveBeenCalled();

  fireEvent.change(pts, { target: { value: '-5' } });
  fireEvent.click(screen.getByRole('button', { name: 'Add' }));
  await waitFor(() => expect(enqueueCreate).toHaveBeenCalledOnce());
  expect(enqueueCreate.mock.calls[0]?.[0].attemptedValue).toMatchObject({ points: -5 });
});

it('omits its own heading only when hosted under a fold heading', () => {
  const character = { id: 'char-1', campaignId: null, traits: [] } as unknown as CharacterDetail;
  const wrap = (hideHeading: boolean) => (
    <QueryClientProvider client={new QueryClient()}>
      <ToastProvider>
        <TraitsPanel character={character} canWrite={false} hideHeading={hideHeading} />
      </ToastProvider>
    </QueryClientProvider>
  );
  const view = render(wrap(false));
  expect(
    screen.getByRole('heading', { name: 'Advantages, disadvantages & quirks' }),
  ).toBeInTheDocument();
  view.rerender(wrap(true));
  expect(
    screen.queryByRole('heading', { name: 'Advantages, disadvantages & quirks' }),
  ).not.toBeInTheDocument();
  expect(screen.getByText('0 traits')).toBeInTheDocument();
});

it('prices a familiarity by culture: home free, others by species (B23)', async () => {
  const character = {
    id: 'char-culture',
    campaignId: null,
    traits: [],
  } as unknown as CharacterDetail;
  render(
    <QueryClientProvider client={new QueryClient()}>
      <ToastProvider>
        <TraitsPanel character={character} canWrite />
      </ToastProvider>
    </QueryClientProvider>,
  );
  fireEvent.click(screen.getByRole('button', { name: '+ Add trait' }));
  fireEvent.change(screen.getByLabelText('Trait name'), { target: { value: 'Marsh folk' } });
  fireEvent.change(screen.getByLabelText('Kind'), { target: { value: 'cultural_familiarity' } });
  expect(screen.getByLabelText('Culture')).toHaveValue('home');
  fireEvent.change(screen.getByLabelText('Culture'), { target: { value: 'other_species' } });
  expect(screen.getByLabelText('Pts')).toHaveValue('2');
  await waitFor(() => expect(screen.getByRole('button', { name: 'Add' })).toBeEnabled());
  fireEvent.click(screen.getByRole('button', { name: 'Add' }));
  await waitFor(() => expect(enqueueCreate).toHaveBeenCalledOnce());
  expect(enqueueCreate.mock.calls[0]?.[0].attemptedValue).toMatchObject({
    kind: 'cultural_familiarity',
    points: 2,
  });
});

async function openExemption() {
  await seedOwnedTrait();
  renderCharacterTraits([{ ...ownedTrait, kind: 'disadvantage', points: -10 }]);
  fireEvent.click(screen.getByRole('button', { name: 'Edit Weapon Mastery' }));
  return screen.getByRole('checkbox', {
    name: "Weapon Mastery doesn't count toward disadvantage limit",
  });
}

it('saves a disadvantage limit exemption', async () => {
  enqueueFieldPatch.mockReset();
  enqueueFieldPatch.mockResolvedValue(undefined);
  const box = await openExemption();
  fireEvent.click(box);
  expect(box).toBeChecked();
  await waitFor(() =>
    expect(enqueueFieldPatch).toHaveBeenCalledWith(
      expect.objectContaining({
        entityId: ownedTrait.id,
        fieldPath: 'disadvantageLimitExempt',
        attemptedValue: true,
      }),
    ),
  );
});

it('rolls back a refused exemption with a toast and flash', async () => {
  enqueueFieldPatch.mockReset();
  enqueueFieldPatch.mockRejectedValue(new Error('refused'));
  const box = await openExemption();
  fireEvent.click(box);
  await waitFor(() => expect(box).not.toBeChecked());
  expect(screen.getByText(/disadvantage limit exemption — refused/)).toBeVisible();
  expect(box.closest('label')).toHaveAttribute('data-flashing', 'true');
});
