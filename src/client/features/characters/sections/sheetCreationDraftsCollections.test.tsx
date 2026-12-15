/**
 * Durable creation drafts for the Skills, Traits and Inventory add forms.
 * Raw partial input survives close/reload/navigation, a named discard removes
 * it, an accepted create clears only the submitted snapshot, a failed create
 * keeps everything, and a library pick (with its derived data) is resumed.
 */

import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { InputHTMLAttributes, ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { CharacterDetail } from '../../../../shared/schemas/character.ts';
import { getLocalDb } from '../../../db/dexie.ts';
import { ToastProvider } from '../../../lib/toast.tsx';
import { tokenStore } from '../../../lib/tokenStore.ts';
import { InventoryPanel } from './InventoryPanel.tsx';
import { SkillsPanel } from './SkillsPanel.tsx';
import { TraitsPanel } from './TraitsPanel.tsx';

const enqueueCreate = vi.hoisted(() => vi.fn());
vi.mock('../../../sync/outbox.ts', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../sync/outbox.ts')>()),
  enqueueCreate,
  enqueueDelete: vi.fn(),
  enqueueFieldPatch: vi.fn(),
  newClientId: () => 'new-entity-id',
}));
vi.mock('./useLibraryFetcher.ts', () => ({
  useLibraryFetcher: () => ({ fetchOptions: async () => [] }),
}));
vi.mock('../../library/PricingResolver.tsx', () => ({ PricingResolver: () => null }));

const CAMPAIGN_ID = '0193b3c0-f1f0-7000-8000-00000000c002';
const picks = vi.hoisted(() => ({
  skill: {
    id: '0193b3c0-f1f0-7000-8000-00000000f010',
    name: 'Guns',
    campaignId: '0193b3c0-f1f0-7000-8000-00000000c002',
    attribute: 'IQ',
    difficulty: 'H',
    defaultSpecialization: 'Rifle',
    specializationPolicy: { kind: 'required_catalog' as const, options: [{ name: 'Rifle' }] },
    techLevel: 9,
    source: 'B198',
  },
  trait: {
    id: '0193b3c0-f1f0-7000-8000-00000000f011',
    campaignId: '0193b3c0-f1f0-7000-8000-00000000c002',
    name: 'Gifted',
    kind: 'advantage',
    basePoints: 10,
    pointsPerLevel: null,
    availableModifiers: [],
    variants: [],
  },
  item: {
    id: '0193b3c0-f1f0-7000-8000-00000000f012',
    campaignId: '0193b3c0-f1f0-7000-8000-00000000c002',
    name: 'Lantern',
    category: 'Gear',
    weightLbs: 2,
    cost: 10,
    defaultQuantity: 3,
    calculation: null,
    isArmor: false,
    isContainer: false,
    weaponData: null,
    powerstoneData: null,
    magicItemData: null,
    enchantments: [],
  },
}));
vi.mock('../../../components/ui/LibraryAutocomplete.tsx', () => ({
  LibraryAutocomplete: ({
    value,
    onChange,
    onPick,
    inputProps,
  }: {
    value: string;
    onChange: (value: string) => void;
    onPick: (value: unknown) => void;
    inputProps?: InputHTMLAttributes<HTMLInputElement>;
  }) => (
    <div>
      <input value={value} onChange={(event) => onChange(event.target.value)} {...inputProps} />
      <button type="button" onClick={() => onPick(picks.skill)}>
        Pick Guns
      </button>
      <button type="button" onClick={() => onPick(picks.trait)}>
        Pick Gifted
      </button>
      <button type="button" onClick={() => onPick(picks.item)}>
        Pick Lantern
      </button>
    </div>
  ),
}));

const CHARACTER_ID = '0193b3c0-f1f0-7000-8000-00000000d101';
const OTHER_CHARACTER_ID = '0193b3c0-f1f0-7000-8000-00000000d102';

function character(id = CHARACTER_ID, campaignId: string | null = null): CharacterDetail {
  return {
    id,
    campaignId,
    derived: { hp: 10, fp: 10 },
    combat: null,
    manaLevel: 'normal',
    manaLevelKnown: true,
    traits: [],
    skills: [],
    effects: [],
    inventory: [],
    languages: [],
    techniques: [],
    spells: [],
    libraryEffectsKnown: true,
    encumbrance: { playerWeightLbs: 0, basicLift: 20, level: 0 },
  } as unknown as CharacterDetail;
}

interface CollectionCase {
  noun: string;
  nameLabel: string;
  openName: RegExp;
  closeName: string;
  /** Visible field holding raw text that must survive as typed, and a second one. */
  rawField: string;
  rawValue: string;
  extraField: string;
  extraValue: string;
  /** Button that submits the form (exact name). */
  submitName: string;
  pickName: string;
  /** Label of the picked entry's name once the pick has been applied. */
  pickedName: string;
  render(char: CharacterDetail, canWrite?: boolean): ReactNode;
}

const COLLECTIONS: CollectionCase[] = [
  {
    noun: 'skill',
    nameLabel: 'Skill',
    openName: /^(\+ Add skill|Resume skill draft)$/,
    closeName: 'Close add form',
    rawField: 'Pts',
    rawValue: '2.5',
    extraField: 'Attr',
    extraValue: 'IQ',
    submitName: 'Add',
    pickName: 'Pick Guns',
    pickedName: 'Guns',
    render: (char, canWrite = true) => <SkillsPanel character={char} canWrite={canWrite} />,
  },
  {
    noun: 'trait',
    nameLabel: 'Trait name',
    openName: /^(\+ Add trait|Resume trait draft)$/,
    closeName: 'Close add form',
    rawField: 'Pts',
    rawValue: '3-',
    extraField: 'Kind',
    extraValue: 'perk',
    submitName: 'Add',
    pickName: 'Pick Gifted',
    pickedName: 'Gifted',
    render: (char, canWrite = true) => <TraitsPanel character={char} canWrite={canWrite} />,
  },
  {
    noun: 'item',
    nameLabel: 'Item name',
    openName: /^(Add item|Resume item draft)$/,
    closeName: 'Close',
    rawField: 'Weight (lb)',
    rawValue: '2.5x',
    extraField: 'Quantity',
    extraValue: '3',
    submitName: 'Add',
    pickName: 'Pick Lantern',
    pickedName: 'Lantern',
    render: (char, canWrite = true) => <InventoryPanel character={char} canWrite={canWrite} />,
  },
];

function signIn(sub: string) {
  tokenStore.write({
    accessToken: `h.${btoa(JSON.stringify({ sub }))}.s`,
    refreshToken: 'refresh',
    accessTokenExpiresIn: 900,
  });
}

function mount(node: ReactNode) {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={queryClient}>
      <ToastProvider>{node}</ToastProvider>
    </QueryClientProvider>,
  );
}

const open = (p: CollectionCase) =>
  fireEvent.click(screen.getByRole('button', { name: p.openName }));
const close = (p: CollectionCase) =>
  fireEvent.click(screen.getByRole('button', { name: p.closeName }));
const field = (label: string) => screen.getByLabelText(label) as HTMLInputElement;
const BACKPACK_ID = '0193b3c0-f1f0-7000-8000-00000000e001';
const submit = async (p: CollectionCase) => {
  const button = screen.getByRole('button', { name: p.submitName });
  await waitFor(() => expect(button).toBeEnabled());
  fireEvent.click(button);
};
const storedRows = () => getLocalDb().workingDrafts.toArray();

beforeEach(() => {
  localStorage.clear();
  enqueueCreate.mockReset().mockResolvedValue(undefined);
  signIn('collection-draft-user');
});
afterEach(async () => {
  cleanup();
  await getLocalDb().workingDrafts.clear();
});

describe.each(COLLECTIONS)('$noun creation draft', (p) => {
  it('keeps raw partial fields through close, reload and a character switch', async () => {
    const first = mount(p.render(character()));
    open(p);
    fireEvent.change(field(p.nameLabel), { target: { value: 'Partial' } });
    fireEvent.change(field(p.rawField), { target: { value: p.rawValue } });
    fireEvent.change(field(p.extraField), { target: { value: p.extraValue } });
    close(p);
    expect(screen.getByRole('button', { name: `Resume ${p.noun} draft` })).toBeVisible();
    expect(enqueueCreate).not.toHaveBeenCalled();
    await waitFor(async () => expect(await storedRows()).toHaveLength(1));
    first.unmount();

    mount(p.render(character()));
    await waitFor(() =>
      expect(screen.getByRole('button', { name: `Resume ${p.noun} draft` })).toBeVisible(),
    );
    open(p);
    expect(field(p.nameLabel)).toHaveValue('Partial');
    expect(field(p.rawField)).toHaveValue(p.rawValue);
    expect(field(p.extraField)).toHaveValue(p.extraValue);
    cleanup();

    mount(p.render(character(OTHER_CHARACTER_ID)));
    expect(screen.getByRole('button', { name: p.openName })).toHaveTextContent(`Add ${p.noun}`);
    open(p);
    expect(field(p.nameLabel)).toHaveValue('');
  });

  it('shows dirty status and discards only after a named confirmation', async () => {
    mount(p.render(character()));
    open(p);
    expect(screen.queryByRole('button', { name: 'Discard draft' })).not.toBeInTheDocument();
    fireEvent.change(field(p.nameLabel), { target: { value: 'Abandoned' } });
    expect(screen.getAllByText('Unsaved changes').length).toBeGreaterThan(0);
    fireEvent.click(screen.getByRole('button', { name: 'Discard draft' }));

    const title = `Discard changes to new ${p.noun} Abandoned?`;
    const dialog = await screen.findByRole('dialog', { name: title });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Keep editing' }));
    await waitFor(() =>
      expect(screen.queryByRole('dialog', { name: title })).not.toBeInTheDocument(),
    );
    expect(field(p.nameLabel)).toHaveValue('Abandoned');
    await waitFor(async () => expect(await storedRows()).toHaveLength(1));

    fireEvent.click(screen.getByRole('button', { name: 'Discard draft' }));
    fireEvent.click(
      within(await screen.findByRole('dialog', { name: title })).getByRole('button', {
        name: 'Discard changes',
      }),
    );
    await waitFor(async () => expect(await storedRows()).toHaveLength(0));
    expect(screen.getByRole('button', { name: p.openName })).toHaveTextContent(`Add ${p.noun}`);
    open(p);
    expect(field(p.nameLabel)).toHaveValue('');
  });

  it('clears the draft and its stored row after an accepted create', async () => {
    mount(p.render(character()));
    open(p);
    fireEvent.change(field(p.nameLabel), { target: { value: 'Finished' } });
    fireEvent.change(field(p.extraField), { target: { value: p.extraValue } });
    await waitFor(async () => expect(await storedRows()).toHaveLength(1));
    await submit(p);
    await waitFor(() => expect(enqueueCreate).toHaveBeenCalledOnce());
    await waitFor(() => expect(field(p.nameLabel)).toHaveValue(''));
    // Fields beyond the name return to their defaults too, so nothing stays dirty.
    expect(field(p.extraField)).not.toHaveValue(p.extraValue);
    await waitFor(async () => expect(await storedRows()).toHaveLength(0));
    expect(screen.queryByText('Unsaved changes')).not.toBeInTheDocument();
  });

  it('keeps the draft when the create fails', async () => {
    enqueueCreate.mockRejectedValue(new Error('outbox unavailable'));
    mount(p.render(character()));
    open(p);
    fireEvent.change(field(p.nameLabel), { target: { value: 'Retained' } });
    await submit(p);
    await waitFor(() => expect(enqueueCreate).toHaveBeenCalledOnce());
    expect(await screen.findByText(/outbox unavailable/)).toBeVisible();
    expect(field(p.nameLabel)).toHaveValue('Retained');
    await waitFor(async () => expect(await storedRows()).toHaveLength(1));
  });

  it('keeps a field edited while the create is in flight', async () => {
    const pending = Promise.withResolvers<void>();
    enqueueCreate.mockReturnValue(pending.promise);
    mount(p.render(character()));
    open(p);
    fireEvent.change(field(p.nameLabel), { target: { value: 'First' } });
    await submit(p);
    await waitFor(() => expect(enqueueCreate).toHaveBeenCalledOnce());
    fireEvent.change(field(p.nameLabel), { target: { value: 'Second' } });
    await act(async () => pending.resolve());
    await waitFor(() =>
      expect(screen.queryByRole('button', { name: 'Adding…' })).not.toBeInTheDocument(),
    );
    expect(field(p.nameLabel)).toHaveValue('Second');
    await waitFor(async () => expect(await storedRows()).toHaveLength(1));
  });

  it('resumes a library pick and submits it after a reload', async () => {
    const first = mount(p.render(character(CHARACTER_ID, CAMPAIGN_ID)));
    open(p);
    fireEvent.click(screen.getByRole('button', { name: p.pickName }));
    expect(field(p.nameLabel)).toHaveValue(p.pickedName);
    close(p);
    await waitFor(async () => expect(await storedRows()).toHaveLength(1));
    first.unmount();

    mount(p.render(character(CHARACTER_ID, CAMPAIGN_ID)));
    await waitFor(() =>
      expect(screen.getByRole('button', { name: `Resume ${p.noun} draft` })).toBeVisible(),
    );
    open(p);
    expect(field(p.nameLabel)).toHaveValue(p.pickedName);
    await submit(p);
    await waitFor(() => expect(enqueueCreate).toHaveBeenCalledOnce());
    const created = enqueueCreate.mock.calls[0]?.[0];
    expect(created.attemptedValue).toMatchObject({ name: p.pickedName });
    expect(
      created.attemptedValue.librarySkillId ??
        created.attemptedValue.libraryTraitId ??
        created.attemptedValue.libraryItemId,
    ).toBeTruthy();
  });

  it('does not create or store drafts for a read-only viewer', async () => {
    mount(p.render(character(), false));
    expect(screen.queryByRole('button', { name: p.openName })).not.toBeInTheDocument();
    expect(await storedRows()).toHaveLength(0);
  });
});

describe('inventory creation draft options', () => {
  it('resumes location, equipped state and facets chosen under More options', async () => {
    const char = character();
    (char as unknown as { inventory: unknown[] }).inventory = [
      {
        id: BACKPACK_ID,
        characterId: CHARACTER_ID,
        name: 'Backpack',
        quantity: 1,
        weightLbs: 1,
        cost: 1,
        notes: null,
        parentId: null,
        externalLocation: null,
        worn: true,
        equipped: false,
        isContainer: true,
        hideawayCapacityLbs: 0,
        weightReductionPercent: 0,
        isArmor: false,
        armor: null,
        weaponData: null,
        powerstoneData: null,
        magicItemData: null,
        enchantments: [],
        libraryItemId: null,
        effectiveWeightLbs: 1,
        createdAt: '2026-01-01T00:00:00Z',
        updatedAt: '2026-01-01T00:00:00Z',
      },
    ];
    const first = mount(<InventoryPanel character={char} canWrite />);
    fireEvent.click(screen.getByRole('button', { name: 'Add item' }));
    fireEvent.change(field('Item name'), { target: { value: 'Spare cloak' } });
    fireEvent.change(field('Location'), { target: { value: BACKPACK_ID } });
    fireEvent.click(screen.getByRole('button', { name: /More options/ }));
    fireEvent.click(screen.getByRole('checkbox', { name: 'Equipped' }));
    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    await waitFor(async () => expect(await storedRows()).toHaveLength(1));
    first.unmount();

    mount(<InventoryPanel character={char} canWrite />);
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Resume item draft' })).toBeVisible(),
    );
    fireEvent.click(screen.getByRole('button', { name: 'Resume item draft' }));
    expect(field('Item name')).toHaveValue('Spare cloak');
    expect(field('Location')).toHaveValue(BACKPACK_ID);
    // Options reopen on resume rather than hiding what was chosen.
    expect(screen.getByRole('button', { name: /Less options/ })).toBeVisible();
    expect(screen.getByRole('checkbox', { name: 'Equipped' })).toBeChecked();
  });

  it('blocks a resumed draft whose container was removed', async () => {
    const first = mount(<InventoryPanel character={character()} canWrite />);
    fireEvent.click(screen.getByRole('button', { name: 'Add item' }));
    fireEvent.change(field('Item name'), { target: { value: 'Orphan' } });
    await waitFor(async () => expect(await storedRows()).toHaveLength(1));
    const [row] = await storedRows();
    await getLocalDb().workingDrafts.put({
      ...row,
      changes: { ...(row?.changes as Record<string, unknown>), newLocation: 'gone-container' },
    } as never);
    first.unmount();

    mount(<InventoryPanel character={character()} canWrite />);
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Resume item draft' })).toBeVisible(),
    );
    fireEvent.click(screen.getByRole('button', { name: 'Resume item draft' }));
    const dialog = field('Item name').closest('dialog');
    if (!dialog) throw new Error('Add item form is not in a dialog');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Add' }));
    // The error toast is raised inside the open dialog's top layer.
    await waitFor(() =>
      expect(
        within(dialog).getByText(/container chosen for this item no longer exists/),
      ).toBeVisible(),
    );
    expect(enqueueCreate).not.toHaveBeenCalled();
  });
});
