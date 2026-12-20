import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SharedGearTransferError } from '../../../shared/domain/sharedGear.ts';
import type { CampaignHouseRules } from '../../../shared/schemas/campaign.ts';
import { campaignHouseRules } from '../../../shared/schemas/campaign.ts';
import type { CharacterDetail } from '../../../shared/schemas/character.ts';
import type { InventoryItemOut } from '../../../shared/schemas/inventory.ts';
import { getLocalDb, resetLocalDb } from '../../db/dexie.ts';
import { ToastProvider } from '../../lib/toast.tsx';
import { InventoryPanel } from '../characters/sections/InventoryPanel.tsx';

const groupGearApi = vi.hoisted(() => ({
  enqueueAddGroupGear: vi.fn(),
  enqueueGiveToGroupGear: vi.fn(),
  enqueueTakeFromGroupGear: vi.fn(),
  enqueueRemoveGroupGear: vi.fn(),
}));
vi.mock('../../sync/groupGear.ts', () => groupGearApi);

const CAMPAIGN = '0193b3c0-f1f0-7000-8000-00000000e101';
const CHARACTER = '0193b3c0-f1f0-7000-8000-00000000e102';
const POTION = '0193b3c0-f1f0-7000-8000-00000000e103';
const PACK = '0193b3c0-f1f0-7000-8000-00000000e104';
const ROPE = '0193b3c0-f1f0-7000-8000-00000000e105';
const dates = { createdAt: '2026-01-01T00:00:00Z', updatedAt: '2026-01-01T00:00:00Z' };

function item(id: string, name: string, fields: Partial<InventoryItemOut> = {}): InventoryItemOut {
  return {
    id,
    characterId: CHARACTER,
    name,
    quantity: 1,
    weightLbs: 1,
    cost: 1,
    notes: null,
    parentId: null,
    externalLocation: null,
    worn: true,
    equipped: false,
    isContainer: false,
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
    ...dates,
    ...fields,
  };
}

const inventory = [
  item(POTION, 'Healing potion', { quantity: 12 }),
  item(PACK, 'Backpack', { isContainer: true, equipped: true }),
  item(ROPE, 'Rope', { parentId: PACK, worn: false, notes: 'Knotted' }),
];

async function seedCampaign(houseRules: Partial<CampaignHouseRules>) {
  await getLocalDb().campaigns.put({
    id: CAMPAIGN,
    name: 'Lantern Coast',
    description: null,
    ownerId: 'gm',
    pointTarget: null,
    disadvantageCap: null,
    quirkCap: null,
    houseRules: campaignHouseRules.parse(houseRules),
    viewerRole: 'member',
    ...dates,
    revision: 1,
  });
}

function renderInventory() {
  const character = {
    id: CHARACTER,
    name: 'Elara',
    campaignId: CAMPAIGN,
    inventory,
    skills: [],
    libraryEffectsKnown: true,
    encumbrance: { playerWeightLbs: 0, basicLift: 20, level: 0 },
  } as unknown as CharacterDetail;
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <ToastProvider>
        <MemoryRouter>
          <InventoryPanel character={character} canWrite />
        </MemoryRouter>
      </ToastProvider>
    </QueryClientProvider>,
  );
}

function openGive() {
  fireEvent.click(screen.getByRole('button', { name: 'Move to ▾' }));
  return screen.getByRole('button', { name: /^Group gear…/ });
}

beforeEach(async () => {
  await resetLocalDb();
  for (const mock of Object.values(groupGearApi)) mock.mockReset();
});

afterEach(() => window.localStorage.clear());

describe('Inventory and group gear', () => {
  it('hides the link and destination when the campaign has group gear off', async () => {
    await seedCampaign({ ruleSet: 'none' });
    renderInventory();
    fireEvent.click(await screen.findByRole('checkbox', { name: 'Select Healing potion' }));
    fireEvent.click(screen.getByRole('button', { name: 'Move to ▾' }));
    expect(screen.getByRole('button', { name: 'Stashed' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /^Group gear/ })).not.toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'Group gear' })).not.toBeInTheDocument();
  });

  it('links to the pool with this character as the preferred Take destination', async () => {
    await seedCampaign({ ruleSet: 'j_talisar' });
    renderInventory();
    expect(await screen.findByRole('link', { name: 'Group gear' })).toHaveAttribute(
      'href',
      `/campaigns/${CAMPAIGN}/group-gear?character=${CHARACTER}`,
    );
  });

  it('offers Group gear… right after Stashed for exactly one selected item', async () => {
    await seedCampaign({ ruleSet: 'j_talisar' });
    renderInventory();
    await screen.findByRole('link', { name: 'Group gear' });
    fireEvent.click(screen.getByRole('checkbox', { name: 'Select Healing potion' }));
    fireEvent.click(screen.getByRole('checkbox', { name: 'Select Backpack' }));
    const destination = openGive();
    expect(destination).toBeDisabled();
    expect(destination).toHaveTextContent('Select one item to give it');
    const entries = within(destination.closest('ul') as HTMLElement)
      .getAllByRole('button')
      .map((button) => button.textContent);
    expect(entries.slice(0, 3)).toEqual([
      'On the player',
      'Stashed',
      'Group gear…Select one item to give it',
    ]);

    fireEvent.click(screen.getByRole('checkbox', { name: 'Select Backpack' }));
    expect(openGive()).toBeEnabled();
  });

  it('gives part of a stack after inline quantity validation', async () => {
    await seedCampaign({ ruleSet: 'j_talisar' });
    groupGearApi.enqueueGiveToGroupGear.mockResolvedValue({
      entryId: 'entry',
      label: '4 × Healing potion',
    });
    renderInventory();
    await screen.findByRole('link', { name: 'Group gear' });
    fireEvent.click(screen.getByRole('checkbox', { name: 'Select Healing potion' }));
    fireEvent.click(openGive());
    const dialog = screen.getByRole('dialog', { name: 'Give to group gear' });
    expect(within(dialog).getByText('Healing potion')).toBeVisible();
    expect(within(dialog).getByText('from Elara', { exact: false })).toBeVisible();
    expect(within(dialog).getByText('of 12')).toBeVisible();
    expect(within(dialog).getByRole('button', { name: 'All' })).toBeVisible();
    // A partial give keeps the remainder's equipment and loadouts unchanged.
    expect(within(dialog).queryByText(/^Unequips/)).not.toBeInTheDocument();
    const quantity = within(dialog).getByRole('textbox', { name: 'Quantity' });
    fireEvent.change(quantity, { target: { value: '13' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Give' }));
    expect(within(dialog).getByText('Enter a whole number from 1 to 12.')).toBeVisible();
    expect(quantity).toHaveValue('13');
    expect(groupGearApi.enqueueGiveToGroupGear).not.toHaveBeenCalled();

    fireEvent.change(quantity, { target: { value: '4' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Give' }));
    await waitFor(() =>
      expect(groupGearApi.enqueueGiveToGroupGear).toHaveBeenCalledWith({
        campaignId: CAMPAIGN,
        characterId: CHARACTER,
        inventoryItemId: POTION,
        quantity: 4,
        reviewed: [expect.objectContaining({ id: POTION, quantity: 12 })],
      }),
    );
    expect(await screen.findByText('Gave 4 × Healing potion to group gear.')).toBeVisible();
    expect(screen.queryByRole('dialog', { name: 'Give to group gear' })).not.toBeInTheDocument();
    expect(screen.queryByText('1 selected')).not.toBeInTheDocument();
  });

  it('names a container’s contents and the equipment and loadouts it leaves', async () => {
    await seedCampaign({ ruleSet: 'j_talisar' });
    await getLocalDb().characterLoadouts.put({
      id: '0193b3c0-f1f0-7000-8000-00000000e106',
      characterId: CHARACTER,
      name: 'Travel kit',
      itemIds: [{ itemId: ROPE, action: 'carry', name: 'Rope' }],
      includedLoadoutIds: [],
      sortOrder: 0,
      ...dates,
      revision: 1,
    });
    groupGearApi.enqueueGiveToGroupGear.mockRejectedValue(
      new SharedGearTransferError('That item is no longer in this inventory.'),
    );
    renderInventory();
    await screen.findByRole('link', { name: 'Group gear' });
    fireEvent.click(screen.getByRole('checkbox', { name: 'Select Backpack' }));
    fireEvent.click(openGive());
    const dialog = screen.getByRole('dialog', { name: 'Give to group gear' });
    expect(within(dialog).queryByRole('textbox', { name: 'Quantity' })).not.toBeInTheDocument();
    expect(
      within(within(dialog).getByRole('list', { name: 'Contents of Backpack' })).getByText('Rope'),
    ).toBeVisible();
    expect(within(dialog).getByText('Unequips Backpack.')).toBeVisible();
    expect(
      await within(dialog).findByText('Loadout Travel kit will show missing items.'),
    ).toBeVisible();
    expect(
      within(dialog).getByText('Campaign members can see group gear, including its notes.'),
    ).toBeVisible();

    fireEvent.click(within(dialog).getByRole('button', { name: 'Give' }));
    expect(await within(dialog).findByRole('alert')).toHaveTextContent(
      'That item is no longer in this inventory.',
    );
    expect(groupGearApi.enqueueGiveToGroupGear).toHaveBeenCalledWith({
      campaignId: CAMPAIGN,
      characterId: CHARACTER,
      inventoryItemId: PACK,
      quantity: 1,
      reviewed: [expect.objectContaining({ id: PACK }), expect.objectContaining({ id: ROPE })],
    });
  });
});
