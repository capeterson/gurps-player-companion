import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes, useNavigate } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { CampaignOut } from '../../../shared/schemas/campaign.ts';
import type { EncounterOut } from '../../../shared/schemas/encounter.ts';
import { getLocalDb } from '../../db/dexie.ts';
import { ToastProvider } from '../../lib/toast.tsx';
import { EncounterPage } from './EncounterPage.tsx';
import { cleanupLinkedSheetEffect } from './effectSheetCleanup.ts';
import { encountersApi } from './encountersApi.ts';

const encounter = vi.hoisted(() => ({
  data: null as EncounterOut | null,
  trackerEnabled: true as boolean | undefined,
  error: null as Error | null,
  refetch: vi.fn(),
}));

vi.mock('../../drafts/index.ts', () => ({ useDraftSummaries: () => [] }));
vi.mock('../../components/MediaImage.tsx', () => ({ MediaImage: () => null }));
vi.mock('../characters/useCharacterDetail.ts', () => ({
  useCampaignCharactersList: () => [],
  useCharacterDetail: () => undefined,
}));
vi.mock('../characters/useCharacterAccess.ts', () => ({ useCharacterAccessLocal: () => ({}) }));
vi.mock('./useEncounters.ts', () => ({
  useEncounter: () => ({
    data: encounter.data ?? undefined,
    isLoading: false,
    error: encounter.error,
    isError: encounter.error !== null,
    refetch: encounter.refetch,
  }),
}));
vi.mock('./effectSheetCleanup.ts', () => ({ cleanupLinkedSheetEffect: vi.fn() }));
vi.mock('./encountersApi.ts', () => ({
  encounterKeys: {
    detail: (id: string, encounterId: string) => ['encounters', id, encounterId],
    list: (id: string) => ['encounters', id],
  },
  encountersApi: {
    advance: vi.fn(),
    createCombatant: vi.fn(),
    createEffect: vi.fn(),
    deleteCombatant: vi.fn(),
    deleteEffect: vi.fn(),
    update: vi.fn(),
    updateCombatant: vi.fn(),
    updateEffect: vi.fn(),
  },
}));
vi.mock('../../lib/api.ts', async (original) => ({
  ...(await original<typeof import('../../lib/api.ts')>()),
  api: vi.fn(async (path: string) =>
    path === '/auth/me'
      ? { id: 'owner' }
      : ({
          id: 'campaign',
          revision: 1,
          ownerId: 'owner',
          members: [],
          experimentalTurnTracker: encounter.trackerEnabled,
        } as unknown as CampaignOut),
  ),
}));

Object.defineProperty(window, 'confirm', { value: vi.fn(() => true), writable: true });

function makeEncounter(overrides: Partial<EncounterOut> = {}): EncounterOut {
  return {
    id: 'encounter',
    campaignId: 'campaign',
    name: 'Ambush',
    status: 'active',
    round: 3,
    activeCombatantId: 'target',
    version: 1,
    endedAt: null,
    combatants: [
      {
        id: 'target',
        encounterId: 'encounter',
        kind: 'npc',
        characterId: null,
        name: 'Target',
        basicSpeed: 5,
        dx: 10,
        orderKey: 10,
        active: true,
        maxHp: 10,
        currentHp: 10,
        move: null,
        dodge: null,
        dr: null,
        maneuver: null,
        conditions: [],
        hiddenFromPlayers: false,
        notes: null,
        createdAt: '2025-01-01T00:00:00.000Z',
        updatedAt: '2025-01-01T00:00:00.000Z',
      },
    ],
    effects: [],
    createdAt: '2025-01-01T00:00:00.000Z',
    updatedAt: '2025-01-01T00:00:00.000Z',
    ...overrides,
  };
}

/** A suggestion from the current query; earlier results stay listed but disabled. */
async function currentSuggestion(name: RegExp): Promise<HTMLElement> {
  const option = await screen.findByRole('option', { name });
  await waitFor(() => expect(option).not.toHaveAttribute('aria-disabled', 'true'));
  return option;
}

function renderPage() {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={queryClient}>
      <ToastProvider>
        <MemoryRouter initialEntries={['/campaigns/campaign/encounters/encounter']}>
          <Routes>
            <Route path="/campaigns/:id/encounters/:encounterId" element={<EncounterPage />} />
          </Routes>
        </MemoryRouter>
      </ToastProvider>
    </QueryClientProvider>,
  );
}

describe('EncounterPage', () => {
  it('renders encounter and combatant names as inert text', async () => {
    const encounterName = `Wizard's plan <img src=x onerror="alert(1)"> & café 東京`;
    const combatantName = `O'Brien <svg onload="alert(2)"> & scout`;
    const combatant = makeEncounter().combatants[0];
    if (!combatant) throw new Error('missing encounter test combatant');
    encounter.data = makeEncounter({
      name: encounterName,
      combatants: [{ ...combatant, name: combatantName }],
    });
    const { container } = renderPage();

    expect(await screen.findByRole('heading', { name: encounterName })).toBeVisible();
    expect(screen.getByText(combatantName, { exact: true })).toBeVisible();
    expect(container.querySelector('img, svg[onload], script')).toBeNull();
  });

  it('drops an open destructive confirmation when navigating to another encounter', async () => {
    function SwitchEncounter() {
      const navigate = useNavigate();
      return (
        <button
          type="button"
          onClick={() => {
            encounter.data = makeEncounter({ id: 'second', name: 'Second encounter' });
            navigate('/campaigns/campaign/encounters/second');
          }}
        >
          Open encounter B
        </button>
      );
    }
    render(
      <QueryClientProvider
        client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
      >
        <ToastProvider>
          <MemoryRouter initialEntries={['/campaigns/campaign/encounters/encounter']}>
            <SwitchEncounter />
            <Routes>
              <Route path="/campaigns/:id/encounters/:encounterId" element={<EncounterPage />} />
            </Routes>
          </MemoryRouter>
        </ToastProvider>
      </QueryClientProvider>,
    );
    fireEvent.click(await screen.findByRole('button', { name: 'End combat' }));
    expect(screen.getByRole('dialog', { name: 'End this combat?' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Open encounter B' }));
    expect(await screen.findByRole('heading', { name: 'Second encounter' })).toBeVisible();
    expect(screen.queryByRole('dialog', { name: 'End this combat?' })).toBeNull();
    expect(encountersApi.update).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'End combat' }));
    fireEvent.click(
      within(screen.getByRole('dialog', { name: 'End this combat?' })).getByRole('button', {
        name: 'End combat',
      }),
    );
    await waitFor(() =>
      expect(encountersApi.update).toHaveBeenCalledWith('campaign', 'second', { status: 'ended' }),
    );
  });

  it.each([false, undefined])(
    'hides bookmarked encounters when tracking is %s',
    async (enabled) => {
      encounter.trackerEnabled = enabled;
      renderPage();
      await screen.findByRole('heading', { name: 'Turn tracker is disabled' });
      expect(screen.queryByRole('button', { name: 'Next turn' })).not.toBeInTheDocument();
      expect(encountersApi.update).not.toHaveBeenCalled();
    },
  );

  beforeEach(() => {
    vi.clearAllMocks();
    encounter.data = makeEncounter();
    encounter.trackerEnabled = true;
    encounter.error = null;
    vi.mocked(encountersApi.createEffect).mockResolvedValue({});
    vi.mocked(encountersApi.deleteEffect).mockResolvedValue(undefined);
    vi.mocked(encountersApi.updateEffect).mockResolvedValue({});
    vi.mocked(encountersApi.updateCombatant).mockResolvedValue({});
  });

  it('keeps one hidden NPC draft through disclosure changes and a rejected create', async () => {
    vi.mocked(encountersApi.createCombatant)
      .mockRejectedValueOnce(new Error('Name taken'))
      .mockResolvedValueOnce({});
    renderPage();
    const form = within(await screen.findByRole('form', { name: 'Add NPC' }));
    const name = form.getByLabelText('NPC name');
    const hidden = form.getByLabelText('Hidden from players');
    const submit = form.getByRole('button', { name: 'Add NPC' });
    fireEvent.change(name, { target: { value: 'Rook' } });
    fireEvent.change(form.getByLabelText('Max HP'), { target: { value: '23' } });
    fireEvent.click(hidden);
    fireEvent.click(form.getByText('Additional details'));
    fireEvent.change(form.getByLabelText('Basic Speed'), { target: { value: '6.25' } });
    fireEvent.change(form.getByLabelText('NPC conditions'), {
      target: { value: 'On Fire, Lost voice' },
    });
    fireEvent.click(form.getByText('Additional details'));
    expect(encountersApi.createCombatant).not.toHaveBeenCalled();
    fireEvent.click(submit);
    await screen.findByText('Name taken');
    expect(name).toHaveValue('Rook');
    expect(hidden).toBeChecked();
    await waitFor(() => expect(submit).toBeEnabled());
    fireEvent.change(name, { target: { value: 'Rook II' } });
    fireEvent.click(submit);
    await waitFor(() => expect(name).toHaveValue(''));
    expect(hidden).not.toBeChecked();
    expect(encountersApi.createCombatant).toHaveBeenLastCalledWith(
      'campaign',
      'encounter',
      expect.objectContaining({
        kind: 'npc',
        name: 'Rook II',
        basicSpeed: 6.25,
        hiddenFromPlayers: true,
        maxHp: 23,
        currentHp: 23,
        conditions: ['On Fire', 'Lost voice'],
      }),
    );
  });

  it('composes rapid condition taps without blocking HP or rewriting arbitrary conditions', async () => {
    const [npc] = makeEncounter().combatants;
    if (!npc) throw new Error('missing combatant');
    encounter.data = makeEncounter({
      combatants: [{ ...npc, conditions: ['On Fire', 'Lost voice', 'Animal, frightened'] }],
    });
    const first = Promise.withResolvers<unknown>();
    vi.mocked(encountersApi.updateCombatant).mockReturnValueOnce(first.promise);
    renderPage();
    const onFire = await screen.findByRole('button', { name: 'On Fire', pressed: true });
    const stunned = screen.getByRole('button', { name: 'Stunned' });
    fireEvent.click(onFire);
    fireEvent.click(stunned);
    fireEvent.click(screen.getByRole('button', { name: 'Bleeding' }));
    expect(onFire).toHaveAttribute('aria-pressed', 'false');
    expect(stunned).toHaveAttribute('aria-pressed', 'true');
    expect(screen.queryByRole('button', { name: 'FP +1' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'HP +1' }));
    expect(encountersApi.updateCombatant).toHaveBeenCalledTimes(2);
    expect(encountersApi.updateCombatant).toHaveBeenLastCalledWith(
      'campaign',
      'encounter',
      'target',
      { currentHp: 11 },
    );
    expect(screen.getByRole('button', { name: 'Edit' })).toBeDisabled();
    expect(screen.getByText('Lost voice · Animal, frightened')).toBeVisible();
    first.resolve({});
    await waitFor(() => expect(screen.getByRole('button', { name: 'Edit' })).toBeEnabled());
    expect(encountersApi.updateCombatant).toHaveBeenCalledTimes(3);
    expect(encountersApi.updateCombatant).toHaveBeenLastCalledWith(
      'campaign',
      'encounter',
      'target',
      {
        conditions: ['Lost voice', 'Animal, frightened', 'stunned', 'bleeding'],
      },
    );
    fireEvent.click(screen.getByRole('button', { name: 'Edit' }));
    const edit = within(screen.getByRole('dialog'));
    expect(edit.getByLabelText('Current HP')).toHaveValue(11);
    fireEvent.change(edit.getByLabelText('NPC notes'), { target: { value: 'Track this' } });
    fireEvent.click(edit.getByRole('button', { name: 'Save NPC' }));
    await waitFor(() =>
      expect(encountersApi.updateCombatant).toHaveBeenLastCalledWith(
        'campaign',
        'encounter',
        'target',
        expect.objectContaining({
          currentHp: 11,
          conditions: ['Lost voice', 'Animal, frightened', 'stunned', 'bleeding'],
          notes: 'Track this',
        }),
      ),
    );
  });

  it('rolls a rejected condition back to its last accepted state with a visible reason', async () => {
    vi.mocked(encountersApi.updateCombatant).mockRejectedValueOnce(new Error('Offline'));
    renderPage();
    const stunned = await screen.findByRole('button', { name: 'Stunned' });
    fireEvent.click(stunned);
    expect(stunned).toHaveAttribute('aria-pressed', 'true');
    expect(await screen.findByText("Couldn't save Target conditions — Offline")).toBeVisible();
    expect(stunned).toHaveAttribute('aria-pressed', 'false');
    expect(stunned.closest('[data-flashing="true"]')).not.toBeNull();
  });

  it('serializes rapid NPC HP decrements against the latest intended value', async () => {
    let resolveFirst: (() => void) | undefined;
    vi.mocked(encountersApi.updateCombatant)
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            resolveFirst = () => resolve({});
          }),
      )
      .mockResolvedValueOnce({});
    renderPage();

    const decrement = await screen.findByRole('button', { name: 'HP -1' });
    fireEvent.click(decrement);
    fireEvent.click(decrement);

    expect(encountersApi.updateCombatant).toHaveBeenCalledTimes(1);
    expect(encountersApi.updateCombatant).toHaveBeenLastCalledWith(
      'campaign',
      'encounter',
      'target',
      {
        currentHp: 9,
      },
    );

    resolveFirst?.();
    await waitFor(() => expect(encountersApi.updateCombatant).toHaveBeenCalledTimes(2));
    expect(encountersApi.updateCombatant).toHaveBeenLastCalledWith(
      'campaign',
      'encounter',
      'target',
      {
        currentHp: 8,
      },
    );
  });

  it('lets NPC HP damage drop below zero', async () => {
    const [firstCombatant] = makeEncounter().combatants;
    if (!firstCombatant) throw new Error('missing combatant');
    encounter.data = makeEncounter({ combatants: [{ ...firstCombatant, currentHp: 0 }] });
    renderPage();

    const decrement = await screen.findByRole('button', { name: 'HP -1' });
    fireEvent.click(decrement);

    await waitFor(() => expect(encountersApi.updateCombatant).toHaveBeenCalled());
    expect(encountersApi.updateCombatant).toHaveBeenLastCalledWith(
      'campaign',
      'encounter',
      'target',
      { currentHp: -1 },
    );
  });

  it('rolls back a failed NPC HP save instead of retrying the stale value', async () => {
    vi.mocked(encountersApi.updateCombatant).mockRejectedValueOnce(new Error('save failed'));
    renderPage();

    const decrement = await screen.findByRole('button', { name: 'HP -1' });
    fireEvent.click(decrement);
    await waitFor(() => expect(encountersApi.updateCombatant).toHaveBeenCalledTimes(1));
    expect(encountersApi.updateCombatant).toHaveBeenLastCalledWith(
      'campaign',
      'encounter',
      'target',
      { currentHp: 9 },
    );

    expect(await screen.findByText("Couldn't save Target HP — save failed")).toBeVisible();
    expect(screen.getByText('HP 10 / 10')).toHaveAttribute('data-flashing', 'true');
    // A later tap resumes from the last committed value (10 → 9), proving the
    // failed save rolled back and was never silently retried with a stale number.
    fireEvent.click(decrement);
    await waitFor(() => expect(encountersApi.updateCombatant).toHaveBeenCalledTimes(2));
    expect(encountersApi.updateCombatant).toHaveBeenLastCalledWith(
      'campaign',
      'encounter',
      'target',
      { currentHp: 9 },
    );
  });

  it('disables turn-order reslots while a mutation is pending', async () => {
    let resolveMove: (() => void) | undefined;
    vi.mocked(encountersApi.updateCombatant).mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveMove = () => resolve({});
        }),
    );
    const [firstCombatant] = makeEncounter().combatants;
    if (!firstCombatant) throw new Error('missing combatant');
    encounter.data = makeEncounter({
      combatants: [
        firstCombatant,
        { ...firstCombatant, id: 'second', name: 'Second', orderKey: 20 },
      ],
    });
    renderPage();

    const handle = await screen.findByRole('button', { name: 'Reorder Target' });
    fireEvent.keyDown(handle, { key: 'ArrowUp' });
    expect(encountersApi.updateCombatant).not.toHaveBeenCalled();
    fireEvent.keyDown(handle, { key: 'ArrowDown' });
    await waitFor(() =>
      expect(encountersApi.updateCombatant).toHaveBeenCalledWith(
        'campaign',
        'encounter',
        'target',
        { orderKey: 30 },
      ),
    );
    await waitFor(() => expect(handle).toHaveAttribute('aria-disabled', 'true'));
    fireEvent.keyDown(handle, { key: 'ArrowDown' });
    expect(encountersApi.updateCombatant).toHaveBeenCalledTimes(1);

    resolveMove?.();
    await waitFor(() => expect(handle).toHaveAttribute('aria-disabled', 'false'));
    expect(await screen.findByText('Target moved to position 2.')).toBeInTheDocument();
  });

  it('omits blank optional fields when creating an effect', async () => {
    renderPage();
    await screen.findByRole('button', { name: 'Add effect' });
    fireEvent.click(screen.getByRole('button', { name: 'Add effect' }));
    const dialog = screen.getByRole('dialog');
    const nameInput = within(dialog).getByRole('combobox', { name: 'Effect name' });
    expect(within(dialog).getByRole('combobox', { name: 'Target' })).toHaveValue('target');
    fireEvent.change(nameInput, { target: { value: 'Haste' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Add effect' }));

    await waitFor(() => expect(encountersApi.createEffect).toHaveBeenCalled());
    expect(vi.mocked(encountersApi.createEffect).mock.calls[0]?.[2]).toEqual({
      targetCombatantId: 'target',
      name: 'Haste',
      duration: { unit: 'rounds', amount: 1 },
    });
  });

  it('distinguishes spell and template names, replacing only prefill fields before explicit save', async () => {
    const spell = {
      characterId: 'mage',
      college: null,
      points: 1,
      baseEnergyCost: 1,
      castingTime: null,
      prerequisites: null,
      notes: null,
      librarySpellId: null,
      createdAt: '2025-01-01T00:00:00.000Z',
      updatedAt: '2025-01-01T00:00:00.000Z',
      revision: 1,
    };
    await getLocalDb().characterSpells.bulkPut([
      { ...spell, id: 'spell', name: 'Stunned', duration: '3 minutes', maintenanceCost: 2 },
      { ...spell, id: 'other', name: 'Haze', duration: 'variable', maintenanceCost: null },
    ]);
    const [npc] = makeEncounter().combatants;
    if (!npc) throw new Error('missing combatant');
    encounter.data = makeEncounter({
      combatants: [npc, { ...npc, id: 'caster', name: 'Mage', kind: 'pc', characterId: 'mage' }],
    });
    const user = userEvent.setup();
    renderPage();
    await user.click(await screen.findByRole('button', { name: 'Add effect' }));
    const dialog = within(screen.getByRole('dialog'));
    const target = dialog.getByRole('combobox', { name: 'Target' });
    const caster = dialog.getByRole('combobox', { name: 'Caster (optional)' });
    const name = dialog.getByRole('combobox', { name: 'Effect name' });
    const duration = dialog.getByLabelText('Duration');
    const maintenance = dialog.getByLabelText('Maintenance FP/min');
    const condition = dialog.getByLabelText('Link condition on PC sheet');
    fireEvent.change(target, { target: { value: 'target' } });
    fireEvent.change(dialog.getByLabelText('Notes'), { target: { value: 'South gate' } });
    await user.type(name, 'Stun');
    const template = await currentSuggestion(/Stunned\s*Template/);
    // Without a caster, only templates are offered.
    expect(screen.queryByRole('option', { name: /Caster spell/ })).not.toBeInTheDocument();
    await user.click(template);
    expect(name).toHaveValue('Stunned');
    expect(duration).toHaveValue('indefinite');
    expect(condition).toHaveValue('stunned');
    // The dialog's native selects also contain options; only the suggestion list must close.
    expect(screen.queryByRole('listbox')).not.toBeInTheDocument();
    fireEvent.change(caster, { target: { value: 'caster' } });
    // Choosing a caster adds their spells under the same name, labelled apart.
    const spellName = dialog.getByRole('combobox', { name: 'Effect name' });
    await user.click(spellName);
    expect(await currentSuggestion(/Stunned\s*Template/)).toBeVisible();
    await user.click(await currentSuggestion(/Stunned\s*Caster spell/));
    expect(spellName).toHaveValue('Stunned');
    expect(duration).toHaveValue('minutes');
    expect(dialog.getByLabelText('Amount')).toHaveValue(3);
    expect(maintenance).toHaveValue(2);
    expect(condition).toHaveValue('');
    // Leaving and returning to the name offers the suggestions again.
    await user.click(dialog.getByLabelText('Notes'));
    await user.click(spellName);
    await user.click(await currentSuggestion(/Stunned\s*Template/));
    expect(maintenance).toHaveValue(null);
    expect(condition).toHaveValue('stunned');
    await user.clear(spellName);
    await user.type(spellName, 'Haz');
    await user.click(await currentSuggestion(/Haze\s*Caster spell/));
    expect(duration).toHaveValue('rounds');
    expect(dialog.getByLabelText('Amount')).toHaveValue(1);
    expect(dialog.getByLabelText('Notes')).toHaveValue('South gate');
    expect(encountersApi.createEffect).not.toHaveBeenCalled();
    await user.clear(spellName);
    await user.type(spellName, 'Haze at dawn');
    await user.click(dialog.getByRole('button', { name: 'Add effect' }));
    await waitFor(() =>
      expect(encountersApi.createEffect).toHaveBeenCalledWith('campaign', 'encounter', {
        name: 'Haze at dawn',
        duration: { unit: 'rounds', amount: 1 },
        targetCombatantId: 'target',
        casterCombatantId: 'caster',
        notes: 'South gate',
      }),
    );
  });

  it('does not clean up a linked sheet effect when deletion or acknowledgement fails', async () => {
    encounter.data = makeEncounter({
      effects: [
        {
          id: 'effect',
          encounterId: 'encounter',
          targetCombatantId: 'target',
          casterCombatantId: null,
          createdById: 'owner',
          name: 'Haste',
          duration: { unit: 'rounds', amount: 1 },
          startedAtRound: 1,
          maintenanceCost: null,
          lastMaintainedRound: null,
          expiryAcknowledgedAtRound: null,
          linkedCondition: 'stunned',
          linkedTempEffectId: null,
          notes: null,
          createdAt: '2025-01-01T00:00:00.000Z',
          updatedAt: '2025-01-01T00:00:00.000Z',
        },
      ],
    });
    vi.mocked(encountersApi.deleteEffect).mockRejectedValue(new Error('Delete failed'));
    vi.mocked(encountersApi.updateEffect).mockRejectedValue(new Error('Acknowledge failed'));
    renderPage();
    const effectCard = (await screen.findByText('Haste')).closest('article');
    if (!effectCard) throw new Error('effect card is missing');
    fireEvent.click(within(effectCard).getByRole('button', { name: 'Remove' }));
    expect(screen.getByRole('dialog', { name: 'Remove Haste?' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Remove effect' }));

    await waitFor(() => expect(encountersApi.deleteEffect).toHaveBeenCalled());
    expect(cleanupLinkedSheetEffect).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    fireEvent.click(within(effectCard).getByRole('button', { name: 'Acknowledge expiry' }));
    fireEvent.click(
      within(screen.getByRole('dialog', { name: 'Acknowledge expiry for Haste?' })).getByRole(
        'button',
        { name: 'Acknowledge expiry' },
      ),
    );
    await waitFor(() => expect(encountersApi.updateEffect).toHaveBeenCalled());
    expect(cleanupLinkedSheetEffect).not.toHaveBeenCalled();
  });

  it('keeps campaign navigation and offers retry when the encounter read fails', async () => {
    encounter.data = null;
    encounter.error = new TypeError('Failed to fetch');
    renderPage();
    expect(await screen.findByText('encounter unavailable offline')).toBeVisible();
    expect(screen.queryByText('Encounter not found.')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(encounter.refetch).toHaveBeenCalledTimes(1);
  });

  it('keeps the last loaded encounter visible with a stale notice after a failed refresh', async () => {
    encounter.error = new Error('HTTP 500');
    renderPage();
    expect(await screen.findByRole('heading', { name: 'Ambush' })).toBeVisible();
    expect(screen.getByRole('alert')).toHaveTextContent("Couldn't load encounter");
    expect(screen.getByText(/may be out of date/)).toBeVisible();
  });

  it('names an offline write failure instead of a generic error', async () => {
    vi.mocked(encountersApi.advance).mockRejectedValue(new TypeError('Failed to fetch'));
    renderPage();
    fireEvent.click(await screen.findByRole('button', { name: 'Next turn' }));
    expect(await screen.findByText(/Offline — encounter changes need a connection/)).toBeVisible();
  });

  it('hides turn controls for ended encounters', async () => {
    encounter.data = makeEncounter({ status: 'ended', endedAt: '2025-01-01T00:00:00.000Z' });
    renderPage();
    await screen.findByText('Combat ended');
    expect(screen.queryByRole('button', { name: 'Previous' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Next turn' })).not.toBeInTheDocument();
  });

  it('wraps encounter turn controls instead of making a phone viewport scroll horizontally', async () => {
    renderPage();

    const controls = (await screen.findByRole('button', { name: 'Next turn' })).parentElement;
    expect(controls).toHaveClass('flex-wrap');
  });
});
