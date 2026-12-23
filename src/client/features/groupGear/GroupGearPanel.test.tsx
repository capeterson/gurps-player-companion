import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SharedGearTransferError } from '../../../shared/domain/sharedGear.ts';
import {
  type SharedGearContent,
  type SharedGearOut,
  sharedGearDetails,
} from '../../../shared/schemas/sharedGear.ts';
import { type LocalCharacter, getLocalDb, resetLocalDb } from '../../db/dexie.ts';
import { ToastProvider } from '../../lib/toast.tsx';
import { SyncProvider } from '../../sync/SyncProvider.tsx';
import { flashBus } from '../../sync/flashBus.ts';
import { getSyncOrchestrator, resetSyncOrchestratorForTests } from '../../sync/orchestrator.ts';
import { GroupGearPanel, type GroupGearPanelProps } from './GroupGearPanel.tsx';

const enqueueFieldPatch = vi.hoisted(() => vi.fn());
const groupGearApi = vi.hoisted(() => ({
  enqueueAddGroupGear: vi.fn(),
  enqueueGiveToGroupGear: vi.fn(),
  enqueueTakeFromGroupGear: vi.fn(),
  enqueueRemoveGroupGear: vi.fn(),
}));

vi.mock('../../sync/groupGear.ts', () => groupGearApi);
vi.mock('../../sync/outbox.ts', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../sync/outbox.ts')>()),
  // The mocked outbox applies the optimistic write the real one makes.
  enqueueFieldPatch: async (args: {
    entityId: string;
    fieldPath: string;
    attemptedValue: unknown;
  }) => {
    await enqueueFieldPatch(args);
    await getLocalDb().campaignSharedItems.update(args.entityId, {
      [args.fieldPath]: args.attemptedValue,
    } as Partial<SharedGearOut>);
  },
}));

const CAMPAIGN = '0193b3c0-f1f0-7000-8000-00000000d001';
const POTION = '0193b3c0-f1f0-7000-8000-00000000d002';
const CHEST = '0193b3c0-f1f0-7000-8000-00000000d003';
const ELARA = '0193b3c0-f1f0-7000-8000-00000000d004';
const ZED = '0193b3c0-f1f0-7000-8000-00000000d005';
const ROWAN = '0193b3c0-f1f0-7000-8000-00000000d006';
const ELSEWHERE = '0193b3c0-f1f0-7000-8000-00000000d007';
const VIEWER = 'viewer';
const dates = { createdAt: '2026-01-01T00:00:00Z', updatedAt: '2026-01-01T00:00:00Z' };

function content(
  key: string,
  name: string,
  parentKey: string | null,
  fields: Partial<SharedGearContent> = {},
) {
  return { key, parentKey, name, quantity: 1, weightLbs: 0, cost: 0, ...fields };
}

function entry(
  id: string,
  name: string,
  fields: Partial<Omit<SharedGearOut, 'details'>> = {},
  details: object = {},
): SharedGearOut {
  return {
    id,
    campaignId: CAMPAIGN,
    name,
    quantity: 1,
    weightLbs: 0,
    cost: 0,
    notes: null,
    details: sharedGearDetails.parse(details),
    ...dates,
    revision: 1,
    ...fields,
  };
}

const potion = entry(POTION, 'Healing potion', { quantity: 6, weightLbs: 0.5, cost: 100 });
const chest = entry(
  CHEST,
  'Travel chest',
  { weightLbs: 20, cost: 50, notes: 'Iron bands' },
  {
    isContainer: true,
    contents: [
      content('rope', 'Rope', null, { weightLbs: 4.5, cost: 10 }),
      content('pouch', 'Small pouch', null, { isContainer: true }),
      content('gem', 'Moon gem', 'pouch', { quantity: 2, cost: 125 }),
    ],
  },
);

function character(id: string, name: string, ownerId: string, campaignId: string): LocalCharacter {
  return {
    id,
    ownerId,
    campaignId,
    name,
    height: null,
    weight: null,
    age: null,
    birthdate: null,
    appearance: null,
    st: 10,
    dx: 10,
    iq: 10,
    ht: 10,
    hpMod: 0,
    willMod: 0,
    perMod: 0,
    fpMod: 0,
    speedQuarterMod: 0,
    moveMod: 0,
    tempEffects: [],
    dismissedWarnings: [],
    activeConditionGroups: [],
    ...dates,
    revision: 1,
  };
}

function renderPanel(props: Partial<GroupGearPanelProps> = {}) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <ToastProvider>
        <MemoryRouter initialEntries={[`/campaigns/${CAMPAIGN}/group-gear`]}>
          <GroupGearPanel
            campaignId={CAMPAIGN}
            canEdit
            viewerId={VIEWER}
            campaign={{ ownerId: 'gm', viewerRole: 'member', allowGmCharacterEditing: false }}
            members={[
              { userId: VIEWER, email: 'v@example.com', displayName: 'Vee', role: 'member' },
            ]}
            preferredCharacterId={null}
            {...props}
          />
        </MemoryRouter>
      </ToastProvider>
    </QueryClientProvider>,
  );
}

beforeEach(async () => {
  await resetLocalDb();
  const db = getLocalDb();
  await db.campaignSharedItems.bulkPut([potion, chest]);
  await db.characters.bulkPut([
    character(ELARA, 'Elara', VIEWER, CAMPAIGN),
    character(ZED, 'Zed', VIEWER, CAMPAIGN),
    character(ROWAN, 'Rowan', 'another-player', CAMPAIGN),
    character(ELSEWHERE, 'Brann', VIEWER, 'other-campaign'),
  ]);
  enqueueFieldPatch.mockReset().mockResolvedValue(undefined);
  for (const mock of Object.values(groupGearApi)) mock.mockReset();
});

afterEach(() => window.localStorage.clear());

describe('Group gear pool', () => {
  it('lists bundles with gross weight and value, whole-pool totals and collapsed containers', async () => {
    renderPanel();
    const table = await screen.findByRole('table', { name: 'Group gear' });
    const potionRow = within(table).getByRole('button', { name: 'Healing potion' }).closest('tr');
    expect(potionRow).not.toBeNull();
    expect(within(potionRow as HTMLElement).getByText('6')).toBeVisible();
    expect(within(potionRow as HTMLElement).getByText('3')).toBeVisible();
    expect(within(potionRow as HTMLElement).getByText('600')).toBeVisible();
    const chestRow = within(table).getByRole('button', { name: 'Travel chest' }).closest('tr');
    expect(within(chestRow as HTMLElement).getByText('24.5')).toBeVisible();
    expect(within(chestRow as HTMLElement).getByText('310')).toBeVisible();
    expect(within(chestRow as HTMLElement).getByText('3 items')).toBeVisible();
    expect(screen.getByText('Total weight:')).toHaveTextContent('Total weight: 27.5 lb');
    expect(screen.getByText('Total value:')).toHaveTextContent('Total value: $910');
    expect(screen.getByText('2 of 2')).toBeVisible();
    expect(screen.queryByText('Rope')).not.toBeInTheDocument();

    const expand = screen.getByRole('button', { name: 'Expand contents of Travel chest' });
    expect(expand).toHaveAttribute('aria-expanded', 'false');
    fireEvent.click(expand);
    expect(
      screen.getByRole('button', { name: 'Collapse contents of Travel chest' }),
    ).toHaveAttribute('aria-expanded', 'true');
    for (const name of ['Rope', 'Small pouch', 'Moon gem'])
      expect(screen.getByText(name)).toBeVisible();
    // Contained rows are read-only: no Take, edit or remove.
    expect(screen.queryByRole('button', { name: 'Take Rope' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Edit Moon gem' })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Take Travel chest' })).toBeVisible();
    expect(screen.getByRole('button', { name: 'Edit Healing potion' })).toBeVisible();
  });

  it.each([true, false])(
    'shows saved ratings only in bundle details and obeys the LC setting (%s)',
    async (enforceLegalityClass) => {
      await getLocalDb().campaignSharedItems.update(chest.id, {
        superscience: true,
        legalityClass: 0,
        details: {
          ...chest.details,
          contents: chest.details.contents.map((item) =>
            item.key === 'gem'
              ? { ...item, techLevel: { min: 8, max: 10 }, legalityClass: 2 }
              : item,
          ),
        },
      });
      renderPanel({ enforceLegalityClass });
      const name = await screen.findByRole('button', { name: 'Travel chest' });
      expect(screen.queryByText(/Superscience/)).toBeNull();
      fireEvent.click(name);
      expect(
        screen.getByText(enforceLegalityClass ? 'Superscience · LC 0' : 'Superscience'),
      ).toBeVisible();
      expect(screen.getByText(enforceLegalityClass ? 'TL 8–10 · LC 2' : 'TL 8–10')).toBeVisible();
      if (!enforceLegalityClass) expect(screen.queryByText(/LC [02]/)).toBeNull();
    },
  );

  it('searches nested names, reveals the match with its container and counts bundles', async () => {
    renderPanel();
    const search = await screen.findByRole('searchbox', { name: 'Filter group gear' });
    fireEvent.change(search, { target: { value: 'gem' } });
    expect(screen.getByText('1 of 2')).toBeVisible();
    expect(screen.getByRole('button', { name: 'Healing potion', hidden: true })).not.toBeVisible();
    expect(screen.getByRole('button', { name: 'Travel chest' })).toBeVisible();
    expect(screen.getByText('Moon gem')).toBeVisible();
    expect(screen.getByText('Small pouch')).toBeVisible();
    expect(screen.queryByText('Rope')).not.toBeInTheDocument();
    // Totals always describe the whole pool.
    expect(screen.getByText('Total value:')).toHaveTextContent('Total value: $910');

    fireEvent.change(search, { target: { value: 'lantern' } });
    expect(screen.getByText('No items match the search.')).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: 'Clear' }));
    expect(screen.getByText('2 of 2')).toBeVisible();
  });

  it('shows the empty pool with its single Add item action', async () => {
    await getLocalDb().campaignSharedItems.clear();
    renderPanel();
    expect(await screen.findByText('No group gear yet.')).toBeVisible();
    expect(screen.getAllByRole('button', { name: 'Add item' })).toHaveLength(1);
  });

  it('flashes the collection after a refusal even when no rows remain', async () => {
    await getLocalDb().campaignSharedItems.clear();
    renderPanel();
    await screen.findByText('No group gear yet.');
    const heading = screen.getByRole('heading', { name: 'Group gear' });
    for (const field of ['create', 'collection']) {
      const parity = heading.getAttribute('data-flash-parity');
      act(() =>
        flashBus.emit({ key: `campaign_shared_item:${CAMPAIGN}:${field}`, reason: 'lost' }),
      );
      expect(heading).toHaveAttribute('data-flashing', 'true');
      expect(heading.getAttribute('data-flash-parity')).not.toBe(parity);
    }
  });

  it('gives guest previews a read-only pool with details', async () => {
    renderPanel({ canEdit: false });
    const name = await screen.findByRole('button', { name: 'Travel chest' });
    expect(screen.queryByRole('button', { name: 'Add item' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /^Take / })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /^Edit / })).not.toBeInTheDocument();
    fireEvent.click(name);
    expect(name).toHaveAttribute('aria-expanded', 'true');
    expect(await screen.findByText('Iron bands')).toBeVisible();
    expect(screen.getByText('Quantity 1 · 20 lb each · $50 each')).toBeVisible();
    expect(screen.getByRole('heading', { name: 'Contents' })).toBeVisible();
    expect(screen.getByText('Moon gem')).toBeVisible();
  });
});

describe('Take from group gear', () => {
  it('offers only editable characters in this campaign and validates the quantity inline', async () => {
    groupGearApi.enqueueTakeFromGroupGear.mockResolvedValue({
      inventoryItemIds: ['new-item'],
      label: '4 × Healing potion',
    });
    renderPanel();
    fireEvent.click(await screen.findByRole('button', { name: 'Take Healing potion' }));
    const dialog = screen.getByRole('dialog', { name: 'Take from group gear' });
    const select = within(dialog).getByRole('combobox', { name: 'Character' });
    expect(
      within(select)
        .getAllByRole('option')
        .map((option) => option.textContent),
    ).toEqual(['Choose a character', 'Elara', 'Zed']);
    expect(within(dialog).getByText('of 6')).toBeVisible();

    fireEvent.click(within(dialog).getByRole('button', { name: 'Take' }));
    expect(within(dialog).getByText('Choose a character.')).toBeVisible();
    expect(select).toHaveFocus();
    fireEvent.change(select, { target: { value: ELARA } });
    const quantity = within(dialog).getByRole('textbox', { name: 'Quantity' });
    fireEvent.change(quantity, { target: { value: '7' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Take' }));
    expect(within(dialog).getByText('Enter a whole number from 1 to 6.')).toBeVisible();
    expect(quantity).toHaveValue('7');
    expect(quantity).toHaveAttribute('aria-invalid', 'true');
    expect(groupGearApi.enqueueTakeFromGroupGear).not.toHaveBeenCalled();

    fireEvent.change(quantity, { target: { value: '4' } });
    expect(within(dialog).getByText('2 lb')).toBeVisible();
    fireEvent.click(within(dialog).getByRole('radio', { name: 'Stashed' }));
    fireEvent.click(within(dialog).getByRole('button', { name: 'Take' }));
    await waitFor(() =>
      expect(groupGearApi.enqueueTakeFromGroupGear).toHaveBeenCalledWith({
        campaignId: CAMPAIGN,
        entryId: POTION,
        reviewed: potion,
        characterId: ELARA,
        quantity: 4,
        location: 'stashed',
      }),
    );
    expect(await screen.findByText('Took 4 × Healing potion for Elara.')).toBeVisible();
    expect(screen.getByRole('button', { name: 'View item' })).toBeVisible();
    expect(screen.queryByRole('dialog', { name: 'Take from group gear' })).not.toBeInTheDocument();
  });

  it('prefers the linking sheet and takes a container whole', async () => {
    groupGearApi.enqueueTakeFromGroupGear.mockResolvedValue({
      inventoryItemIds: ['a', 'b', 'c', 'd'],
      label: 'Travel chest',
    });
    renderPanel({ preferredCharacterId: ZED });
    fireEvent.click(await screen.findByRole('button', { name: 'Take Travel chest' }));
    const dialog = screen.getByRole('dialog', { name: 'Take from group gear' });
    expect(within(dialog).getByRole('combobox', { name: 'Character' })).toHaveValue(ZED);
    expect(within(dialog).getByText(/and 3 contained items/)).toBeVisible();
    expect(within(dialog).queryByRole('textbox', { name: 'Quantity' })).not.toBeInTheDocument();
    expect(within(dialog).getByRole('radio', { name: 'On the player' })).toBeChecked();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Take' }));
    await waitFor(() =>
      expect(groupGearApi.enqueueTakeFromGroupGear).toHaveBeenCalledWith({
        campaignId: CAMPAIGN,
        entryId: CHEST,
        reviewed: chest,
        quantity: 1,
        characterId: ZED,
        location: 'carried',
      }),
    );
  });

  it('does not take a larger stack after reviewing a single item', async () => {
    const single = { ...potion, quantity: 1 };
    await getLocalDb().campaignSharedItems.put(single);
    groupGearApi.enqueueTakeFromGroupGear.mockResolvedValue({
      inventoryItemIds: ['potion'],
      label: single.name,
    });
    renderPanel({ preferredCharacterId: ELARA });
    fireEvent.click(await screen.findByRole('button', { name: 'Take Healing potion' }));
    const dialog = screen.getByRole('dialog', { name: 'Take from group gear' });
    expect(within(dialog).queryByRole('textbox', { name: 'Quantity' })).not.toBeInTheDocument();
    await getLocalDb().campaignSharedItems.put(potion);
    expect(await within(dialog).findByText('of 6')).toBeVisible();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Take' }));
    expect(groupGearApi.enqueueTakeFromGroupGear).toHaveBeenCalledWith(
      expect.objectContaining({ reviewed: single, quantity: 1 }),
    );
    expect(await screen.findByText('Took Healing potion for Elara.')).toBeVisible();
  });

  it('requires a new destination when the selected character is no longer editable', async () => {
    renderPanel({ preferredCharacterId: ELARA });
    fireEvent.click(await screen.findByRole('button', { name: 'Take Healing potion' }));
    const dialog = screen.getByRole('dialog', { name: 'Take from group gear' });
    const select = within(dialog).getByRole('combobox', { name: 'Character' });
    expect(select).toHaveValue(ELARA);
    await getLocalDb().characters.update(ELARA, { accessRevoked: true });
    await waitFor(() => expect(select).toHaveValue(''));
    fireEvent.click(within(dialog).getByRole('button', { name: 'Take' }));
    expect(select).toHaveFocus();
    expect(select).toHaveAccessibleDescription('Choose a character.');
    expect(groupGearApi.enqueueTakeFromGroupGear).not.toHaveBeenCalled();
  });

  it('applies nested Hideaway to encumbrance, except in a no-mana campaign', async () => {
    const db = getLocalDb();
    await db.campaigns.put({
      id: CAMPAIGN,
      name: 'Lantern Coast',
      ownerId: 'gm',
      description: null,
      pointTarget: null,
      disadvantageCap: null,
      quirkCap: null,
      manaLevel: 'normal',
      ...dates,
      revision: 1,
    });
    await db.campaignSharedItems.put(
      entry(
        CHEST,
        'Bag',
        { weightLbs: 18 },
        {
          isContainer: true,
          hideawayCapacityLbs: 2,
          contents: [
            content('pouch', 'Pouch', null, { isContainer: true, hideawayCapacityLbs: 6 }),
            content('coins', 'Coins', 'pouch', { weightLbs: 1, quantity: 10 }),
          ],
        },
      ),
    );
    renderPanel({ preferredCharacterId: ELARA });
    fireEvent.click(await screen.findByRole('button', { name: 'Take Bag' }));
    const dialog = screen.getByRole('dialog', { name: 'Take from group gear' });
    expect(within(dialog).getByText('28 lb')).toBeVisible();
    expect(await within(dialog).findByText('None')).toBeVisible();
    await db.campaigns.update(CAMPAIGN, { manaLevel: 'none' });
    expect(await within(dialog).findByText('Light')).toBeVisible();
  });

  it('replays a refused take with Review and lets the player correct it to the last unit', async () => {
    const db = getLocalDb();
    const remaining = { ...potion, quantity: 1 };
    await db.campaignSharedItems.put(remaining);
    await db.rejectionToasts.put({
      id: 'refused',
      clientOpId: 'refused',
      userId: VIEWER,
      entityClass: 'campaign_shared_item',
      entityId: POTION,
      parentId: CAMPAIGN,
      fieldPath: 'take',
      reason: "Couldn't take 4 × Healing potion — only 1 remains.",
      status: 'rejected',
      createdAt: new Date().toISOString(),
      takeReview: { characterId: ELARA, quantity: 4, location: 'stashed' },
    });
    groupGearApi.enqueueTakeFromGroupGear.mockResolvedValue({
      inventoryItemIds: ['potion'],
      label: potion.name,
    });
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const view = render(
      <QueryClientProvider client={client}>
        <ToastProvider>
          <MemoryRouter>
            <SyncProvider>
              <Routes>
                <Route path="/" element={<p>Home</p>} />
                <Route
                  path={`/campaigns/${CAMPAIGN}/group-gear`}
                  element={
                    <GroupGearPanel
                      campaignId={CAMPAIGN}
                      canEdit
                      viewerId={VIEWER}
                      campaign={{
                        ownerId: 'gm',
                        viewerRole: 'member',
                        allowGmCharacterEditing: false,
                      }}
                      members={undefined}
                      preferredCharacterId={ZED}
                    />
                  }
                />
              </Routes>
            </SyncProvider>
          </MemoryRouter>
        </ToastProvider>
      </QueryClientProvider>,
    );
    try {
      getSyncOrchestrator().setCurrentUser(VIEWER);
      const toast = await screen.findByRole('alert');
      expect(toast).toHaveTextContent('only 1 remains');
      fireEvent.click(within(toast).getByRole('button', { name: 'Review' }));
      const dialog = await screen.findByRole('dialog', { name: 'Take from group gear' });
      expect(within(dialog).getByRole('combobox', { name: 'Character' })).toHaveValue(ELARA);
      expect(within(dialog).getByRole('radio', { name: 'Stashed' })).toBeChecked();
      const quantity = within(dialog).getByRole('textbox', { name: 'Quantity' });
      expect(quantity).toHaveValue('4');
      expect(quantity).toHaveAttribute('aria-invalid', 'true');
      expect(within(dialog).getByText('of 1')).toBeVisible();
      fireEvent.click(within(dialog).getByRole('button', { name: 'Take' }));
      expect(groupGearApi.enqueueTakeFromGroupGear).not.toHaveBeenCalled();
      fireEvent.click(within(dialog).getByRole('button', { name: 'All' }));
      expect(quantity).toHaveValue('1');
      fireEvent.click(within(dialog).getByRole('button', { name: 'Take' }));
      expect(groupGearApi.enqueueTakeFromGroupGear).toHaveBeenCalledWith({
        campaignId: CAMPAIGN,
        entryId: POTION,
        characterId: ELARA,
        quantity: 1,
        location: 'stashed',
        reviewed: remaining,
      });
      expect(await screen.findByText('Took Healing potion for Elara.')).toBeVisible();
      expect((await db.rejectionToasts.get('refused'))?.dismissedAt).toBeDefined();
    } finally {
      view.unmount();
      resetSyncOrchestratorForTests();
      client.clear();
    }
  });

  it('keeps the dialog open with the reason when the pool no longer holds enough', async () => {
    groupGearApi.enqueueTakeFromGroupGear.mockRejectedValue(
      new SharedGearTransferError("Couldn't take 4 × Healing potion — only 2 remain."),
    );
    renderPanel({ preferredCharacterId: ELARA });
    fireEvent.click(await screen.findByRole('button', { name: 'Take Healing potion' }));
    const dialog = screen.getByRole('dialog', { name: 'Take from group gear' });
    fireEvent.change(within(dialog).getByRole('textbox', { name: 'Quantity' }), {
      target: { value: '4' },
    });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Take' }));
    expect(await within(dialog).findByRole('alert')).toHaveTextContent(
      "Couldn't take 4 × Healing potion — only 2 remain.",
    );
  });

  it('explains once that taking needs an editable character, keeping other actions', async () => {
    renderPanel({ viewerId: 'someone-else' });
    expect(
      await screen.findByText('You need a character you can edit in this campaign to take gear.'),
    ).toBeVisible();
    expect(screen.queryByRole('button', { name: /^Take / })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Edit Healing potion' })).toBeVisible();
    expect(screen.getByRole('button', { name: 'Add item' })).toBeVisible();
  });
});

describe('Group gear inline editor', () => {
  async function openEditor(name = 'Healing potion') {
    renderPanel();
    fireEvent.click(await screen.findByRole('button', { name: `Edit ${name}` }));
    return screen.getByRole('button', { name: 'Done' });
  }

  it('saves a field on blur through the outbox and keeps the value', async () => {
    await openEditor();
    const quantity = screen.getByRole('textbox', { name: 'Quantity' });
    expect(quantity).toHaveValue('6');
    fireEvent.change(quantity, { target: { value: '5' } });
    fireEvent.blur(quantity);
    await waitFor(() =>
      expect(enqueueFieldPatch).toHaveBeenCalledWith(
        expect.objectContaining({
          entityClass: 'campaign_shared_item',
          entityId: POTION,
          campaignId: CAMPAIGN,
          fieldPath: 'quantity',
          attemptedValue: 5,
          flashKey: `campaign_shared_item:${POTION}:quantity`,
        }),
      ),
    );
    expect(quantity).toHaveValue('5');
    await waitFor(async () =>
      expect((await getLocalDb().campaignSharedItems.get(POTION))?.quantity).toBe(5),
    );
  });

  it('rolls back a failed save with a toast naming the field and a flash', async () => {
    enqueueFieldPatch.mockRejectedValueOnce(
      new Error('Group gear is turned off for this campaign.'),
    );
    await openEditor();
    const cost = screen.getByRole('textbox', { name: 'Unit cost ($)' });
    fireEvent.change(cost, { target: { value: '120' } });
    fireEvent.blur(cost);
    expect(
      await screen.findByText(
        "Couldn't save Healing potion: Unit cost ($) — Group gear is turned off for this campaign.",
      ),
    ).toBeVisible();
    expect(cost).toHaveAttribute('data-flashing', 'true');
    await waitFor(() => expect(cost).toHaveValue('100'));
  });

  it('rejects an invalid quantity inline without clamping or saving it', async () => {
    await openEditor();
    const quantity = screen.getByRole('textbox', { name: 'Quantity' });
    fireEvent.change(quantity, { target: { value: '0' } });
    fireEvent.blur(quantity);
    expect(await screen.findByText('Enter a whole number of at least 1')).toBeVisible();
    expect(enqueueFieldPatch).not.toHaveBeenCalled();
  });

  it('lets a different field save while an earlier save is still in flight', async () => {
    const slow = Promise.withResolvers<void>();
    enqueueFieldPatch.mockImplementationOnce(() => slow.promise);
    await openEditor();
    const quantity = screen.getByRole('textbox', { name: 'Quantity' });
    const weight = screen.getByRole('textbox', { name: 'Unit weight (lb)' });
    fireEvent.change(quantity, { target: { value: '5' } });
    fireEvent.blur(quantity);
    await waitFor(() => expect(enqueueFieldPatch).toHaveBeenCalledTimes(1));
    fireEvent.change(weight, { target: { value: '0.75' } });
    fireEvent.blur(weight);
    await waitFor(() =>
      expect(enqueueFieldPatch).toHaveBeenLastCalledWith(
        expect.objectContaining({ fieldPath: 'weightLbs', attemptedValue: 0.75 }),
      ),
    );
    await act(async () => slow.resolve());
    await waitFor(async () =>
      expect(await getLocalDb().campaignSharedItems.get(POTION)).toMatchObject({
        quantity: 5,
        weightLbs: 0.75,
      }),
    );
    expect(quantity).toHaveValue('5');
    expect(weight).toHaveValue('0.75');
  });

  it('queues a second edit of the same field until the first save settles', async () => {
    const slow = Promise.withResolvers<void>();
    enqueueFieldPatch.mockImplementationOnce(() => slow.promise);
    await openEditor();
    const name = screen.getByRole('textbox', { name: 'Item name' });
    fireEvent.change(name, { target: { value: 'Minor healing potion' } });
    fireEvent.blur(name);
    await waitFor(() => expect(enqueueFieldPatch).toHaveBeenCalledTimes(1));
    fireEvent.change(name, { target: { value: 'Greater healing potion' } });
    fireEvent.blur(name);
    await new Promise((done) => setTimeout(done, 20));
    expect(enqueueFieldPatch).toHaveBeenCalledTimes(1);
    await act(async () => slow.resolve());
    await waitFor(() =>
      expect(enqueueFieldPatch).toHaveBeenLastCalledWith(
        expect.objectContaining({ fieldPath: 'name', attemptedValue: 'Greater healing potion' }),
      ),
    );
    expect(enqueueFieldPatch).toHaveBeenCalledTimes(2);
    await waitFor(async () =>
      expect((await getLocalDb().campaignSharedItems.get(POTION))?.name).toBe(
        'Greater healing potion',
      ),
    );
    expect(name).toHaveValue('Greater healing potion');
  });

  it('requires fresh confirmation when the number being removed increases', async () => {
    await openEditor();
    fireEvent.click(screen.getByRole('button', { name: 'Remove item' }));
    const title = 'Remove Healing potion from group gear?';
    const original = screen.getByRole('dialog', { name: title });
    expect(original).toHaveTextContent('6 × Healing potion');
    const increased = { ...potion, quantity: 10 };
    await getLocalDb().campaignSharedItems.put(increased);
    await waitFor(() =>
      expect(screen.getByRole('textbox', { name: 'Quantity' })).toHaveValue('10'),
    );
    fireEvent.click(within(original).getByRole('button', { name: 'Remove' }));
    const updated = screen.getByRole('dialog', { name: title });
    expect(updated).toHaveTextContent('10 × Healing potion');
    expect(within(updated).getByRole('alert')).toHaveTextContent(/changed/);
    expect(groupGearApi.enqueueRemoveGroupGear).not.toHaveBeenCalled();
    fireEvent.click(within(updated).getByRole('button', { name: 'Remove' }));
    expect(groupGearApi.enqueueRemoveGroupGear).toHaveBeenCalledWith({
      campaignId: CAMPAIGN,
      entryId: POTION,
      reviewed: increased,
    });
    await waitFor(() => expect(screen.queryByRole('dialog', { name: title })).toBeNull());
    await waitFor(() =>
      expect(screen.getByText('Removed 10 × Healing potion from group gear.')).toBeVisible(),
    );
  });

  it('confirms removal by name, listing the contents that go with it', async () => {
    groupGearApi.enqueueRemoveGroupGear.mockResolvedValue(undefined);
    await openEditor('Travel chest');
    fireEvent.click(screen.getByRole('button', { name: 'Remove item' }));
    const confirm = screen.getByRole('dialog', { name: 'Remove Travel chest from group gear?' });
    expect(
      within(confirm).getByText(
        'This removes Travel chest and its 3 contained items. This can’t be undone.',
      ),
    ).toBeVisible();
    expect(
      within(within(confirm).getByRole('list', { name: 'Contents removed' }))
        .getAllByRole('listitem')
        .map((item) => item.textContent),
    ).toEqual(['Rope', 'Small pouch', 'Moon gem ×2']);
    fireEvent.click(within(confirm).getByRole('button', { name: 'Remove' }));
    await waitFor(() =>
      expect(groupGearApi.enqueueRemoveGroupGear).toHaveBeenCalledWith({
        campaignId: CAMPAIGN,
        entryId: CHEST,
        reviewed: chest,
      }),
    );
    await waitFor(() =>
      expect(
        screen.queryByRole('dialog', { name: 'Remove Travel chest from group gear?' }),
      ).toBeNull(),
    );
    await waitFor(() =>
      expect(screen.getByText('Removed Travel chest from group gear.')).toBeVisible(),
    );
  });
});

describe('Add item', () => {
  it('validates inline without substituting values, then adds the item', async () => {
    groupGearApi.enqueueAddGroupGear.mockResolvedValue(undefined);
    renderPanel();
    fireEvent.click(await screen.findByRole('button', { name: 'Add item' }));
    const dialog = screen.getByRole('dialog', { name: 'Add item' });
    const quantity = within(dialog).getByRole('textbox', { name: 'Quantity' });
    fireEvent.change(quantity, { target: { value: '0' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Add' }));
    expect(within(dialog).getByText('Enter an item name.')).toBeVisible();
    expect(within(dialog).getByText('Enter a whole number of at least 1.')).toBeVisible();
    expect(quantity).toHaveValue('0');
    expect(groupGearApi.enqueueAddGroupGear).not.toHaveBeenCalled();

    fireEvent.change(within(dialog).getByLabelText('Item name'), {
      target: { value: 'Lantern oil' },
    });
    fireEvent.change(quantity, { target: { value: '3' } });
    fireEvent.change(within(dialog).getByRole('textbox', { name: 'Unit weight (lb)' }), {
      target: { value: '1' },
    });
    fireEvent.change(within(dialog).getByRole('textbox', { name: 'Unit cost ($)' }), {
      target: { value: '2' },
    });
    fireEvent.change(within(dialog).getByRole('textbox', { name: 'Notes' }), {
      target: { value: 'Smells of fish' },
    });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Add' }));
    await waitFor(() =>
      expect(groupGearApi.enqueueAddGroupGear).toHaveBeenCalledWith({
        campaignId: CAMPAIGN,
        entityId: expect.any(String),
        body: {
          name: 'Lantern oil',
          quantity: 3,
          weightLbs: 1,
          cost: 2,
          notes: 'Smells of fish',
        },
      }),
    );
  });
});
