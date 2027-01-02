import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { libraryItemOut } from '../../../../shared/schemas/campaignLibrary.ts';
import type { CharacterDetail } from '../../../../shared/schemas/character.ts';
import type { InventoryItemOut } from '../../../../shared/schemas/inventory.ts';
import { getLocalDb, resetLocalDb } from '../../../db/dexie.ts';
import { ToastProvider } from '../../../lib/toast.tsx';
import { InventoryPanel } from './InventoryPanel.tsx';

const CHARACTER_ID = '0193b3c0-f1f0-7000-8000-00000000c101';
const PACK_ID = '0193b3c0-f1f0-7000-8000-00000000c102';
const CAMPAIGN_ID = '0193b3c0-f1f0-7000-8000-00000000c103';
const LIBRARY_ID = '0193b3c0-f1f0-7000-8000-00000000c104';

function item(
  id: string,
  name: string,
  parentId: string | null,
  options: {
    container?: boolean;
    weapon?: boolean;
    worn?: boolean;
    equipped?: boolean;
    location?: string;
  } = {},
): InventoryItemOut {
  return {
    id,
    characterId: CHARACTER_ID,
    name,
    quantity: 1,
    weightLbs: 1,
    cost: 1,
    notes: null,
    parentId,
    externalLocation: options.location ?? null,
    worn: options.worn ?? parentId === null,
    equipped: options.equipped ?? false,
    isContainer: options.container ?? false,
    hideawayCapacityLbs: 0,
    weightReductionPercent: 0,
    isArmor: false,
    armor: null,
    weaponData: options.weapon
      ? {
          damage: 'sw+1 cut',
          reach: '1',
          parry: '0',
          stRequired: 10,
          skill: 'Broadsword',
          db: null,
          ranged: null,
          notes: null,
          alternateModes: [],
        }
      : null,
    powerstoneData: null,
    magicItemData: null,
    enchantments: [],
    libraryItemId: null,
    effectiveWeightLbs: 1,
    createdAt: '2026-01-01T00:00:00Z',
    updatedAt: '2026-01-01T00:00:00Z',
  };
}

function renderPanel(
  anchorItemId?: string,
  options: {
    canWrite?: boolean;
    campaignId?: string;
    enforceLegalityClass?: boolean;
    inventory?: InventoryItemOut[];
    onDismissAnchor?: () => void;
  } = {},
) {
  const inventory = options.inventory ?? [
    item(PACK_ID, 'Backpack', null, { container: true }),
    item('apple', 'Apple', PACK_ID),
    item('pouch', 'Small pouch', PACK_ID, { container: true }),
    item('gem', 'Moon Gem', 'pouch'),
    item('sword', 'Broadsword', PACK_ID, { weapon: true }),
    item('tent', 'Tent', null, { worn: false }),
  ];
  const character = {
    id: CHARACTER_ID,
    campaignId: options.campaignId ?? null,
    enforceLegalityClass: options.enforceLegalityClass,
    inventory,
    skills: [],
    libraryEffectsKnown: true,
    encumbrance: { playerWeightLbs: 0, basicLift: 20, level: 0 },
  } as unknown as CharacterDetail;
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  // The sheet clears its URL hash when the panel dismisses a deep link.
  function Sheet() {
    const [anchor, setAnchor] = useState(anchorItemId ?? null);
    return (
      <>
        <button type="button">Outside the inventory</button>
        <InventoryPanel
          character={character}
          canWrite={options.canWrite ?? false}
          anchorItemId={anchor}
          onDismissAnchor={() => {
            options.onDismissAnchor?.();
            setAnchor(null);
          }}
        />
      </>
    );
  }
  return render(
    <QueryClientProvider client={client}>
      <ToastProvider>
        <Sheet />
      </ToastProvider>
    </QueryClientProvider>,
  );
}

function row(name: string): HTMLElement {
  // Item titles only: the Move to menu also lists container names.
  const element = screen
    .getAllByText(name, { exact: true })
    .find((node) => node.classList.contains('inventory-item-title'))
    ?.closest('tr');
  if (!element) throw new Error(`Expected a row for ${name}`);
  return element;
}

beforeEach(async () => {
  await resetLocalDb();
});

afterEach(() => {
  window.localStorage.clear();
});

describe('Inventory equipment ratings', () => {
  it.each([true, false])(
    'keeps the acquired library ratings in the queue and local row (LC enabled: %s)',
    async (enforceLegalityClass) => {
      const libraryItem = libraryItemOut.parse({
        id: LIBRARY_ID,
        campaignId: CAMPAIGN_ID,
        name: 'Gyro lantern',
        category: 'general',
        defaultQuantity: 1,
        weightLbs: 2,
        cost: 50,
        techLevel: { min: 8, max: 10 },
        superscience: true,
        legalityClass: 0,
        description: null,
        source: null,
        isArmor: false,
        armor: null,
        weaponData: null,
        isContainer: false,
        hideawayCapacityLbs: 0,
        weightReductionPercent: 0,
        powerstoneData: null,
        magicItemData: null,
        createdAt: '2026-01-01T00:00:00Z',
        updatedAt: '2026-01-01T00:00:00Z',
      });
      const db = getLocalDb();
      await db.campaignLibraryItems.put({ ...libraryItem, revision: 1 });
      renderPanel(undefined, { canWrite: true, campaignId: CAMPAIGN_ID, enforceLegalityClass });
      const user = userEvent.setup();
      await user.click(screen.getByRole('button', { name: 'Add item' }));
      const dialog = within(screen.getByRole('dialog', { name: 'Add item' }));
      await user.type(dialog.getByRole('combobox', { name: 'Item name' }), 'Gyro');
      await user.click(await screen.findByRole('option', { name: /Gyro lantern/ }));
      await user.click(dialog.getByRole('button', { name: 'Add' }));

      const acquired = {
        libraryItemId: LIBRARY_ID,
        techLevel: { min: 8, max: 10 },
        superscience: true,
        legalityClass: enforceLegalityClass ? 0 : null,
      };
      await waitFor(async () => {
        expect(await db.characterInventory.toArray()).toMatchObject([acquired]);
      });
      expect(await db.outbox.toArray()).toMatchObject([{ attemptedValue: acquired }]);
    },
  );

  it('omits LC from read-only details when the campaign turns it off', () => {
    const lamp = {
      ...item('gyro', 'Gyro lantern', null),
      techLevel: { min: 0, max: 0 },
      superscience: true,
      legalityClass: 0,
    };
    renderPanel(undefined, { inventory: [lamp], enforceLegalityClass: false });
    expect(screen.queryByText(/Superscience/)).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'View Gyro lantern' }));
    expect(screen.getByText('TL 0 · Superscience')).toBeVisible();
    expect(screen.queryByText(/LC 0/)).toBeNull();
  });
});

describe('Inventory location and equipment controls', () => {
  it('shows the Armor category icon when armor details are incomplete', () => {
    const incompleteArmor = {
      ...item('incomplete-armor', 'Incomplete coat', null),
      isArmor: true,
    };
    renderPanel(undefined, { inventory: [incompleteArmor] });

    const armorIcon = screen.getByRole('button', { name: 'Armor for Incomplete coat' });
    expect(armorIcon).toBeVisible();
    fireEvent.mouseEnter(armorIcon);
    expect(screen.getByRole('tooltip')).toHaveTextContent('Armor');
    expect(screen.getByRole('tooltip')).not.toHaveTextContent('DR');
  });

  it('uses location instead of a Worn state and stores carried status from the selected location', async () => {
    const db = getLocalDb();
    await db.characterInventory.put({
      ...item(PACK_ID, 'Backpack', null, { container: true }),
      revision: 1,
    });
    renderPanel(undefined, { canWrite: true });

    expect(screen.queryByText('Worn', { exact: true })).not.toBeInTheDocument();
    expect(screen.queryByRole('option', { name: 'Worn' })).not.toBeInTheDocument();
    expect(screen.queryByRole('dialog', { name: 'Add item' })).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Add item' }));
    const dialog = screen.getByRole('dialog', { name: 'Add item' });
    expect(dialog).toHaveAttribute('open');
    const location = screen.getByRole('combobox', { name: 'Location' });
    expect(location).toHaveValue('');
    expect(within(location).getByRole('option', { name: 'On the player' })).toHaveValue('');
    expect(within(location).getByRole('option', { name: 'Stashed' })).toHaveValue('stashed');
    expect(within(location).getByRole('option', { name: 'in Backpack' })).toHaveValue(PACK_ID);

    fireEvent.change(screen.getByLabelText('Item name'), { target: { value: 'Carried knife' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Add' }));
    await waitFor(async () => expect(await db.outbox.count()).toBe(1));
    await waitFor(() => expect(dialog).not.toHaveAttribute('open'));
    const carriedOp = (await db.outbox.toArray()).find(
      (op) => (op.attemptedValue as { name?: string }).name === 'Carried knife',
    );
    expect(carriedOp?.attemptedValue).toMatchObject({
      name: 'Carried knife',
      parentId: null,
      worn: true,
      equipped: false,
    });
    expect(await db.characterInventory.get(carriedOp?.entityId ?? '')).toMatchObject({
      name: 'Carried knife',
      worn: true,
      equipped: false,
    });

    fireEvent.click(screen.getByRole('button', { name: 'Add item' }));
    fireEvent.change(screen.getByLabelText('Item name'), { target: { value: 'Stored knife' } });
    fireEvent.change(location, { target: { value: 'stashed' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Add' }));
    await waitFor(async () => expect(await db.outbox.count()).toBe(2));
    const stashedOp = (await db.outbox.toArray()).find(
      (op) => (op.attemptedValue as { name?: string }).name === 'Stored knife',
    );
    expect(stashedOp?.attemptedValue).toMatchObject({
      name: 'Stored knife',
      parentId: null,
      worn: false,
      equipped: false,
    });
    expect(await db.characterInventory.get(stashedOp?.entityId ?? '')).toMatchObject({
      name: 'Stored knife',
      worn: false,
      equipped: false,
    });

    fireEvent.click(screen.getByRole('button', { name: 'Add item' }));
    fireEvent.change(screen.getByLabelText('Item name'), { target: { value: 'Packed knife' } });
    fireEvent.change(location, { target: { value: PACK_ID } });
    fireEvent.click(screen.getByRole('button', { name: 'More options' }));
    expect(within(dialog).getByLabelText('Equipped')).not.toBeChecked();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Add' }));
    await waitFor(async () => expect(await db.outbox.count()).toBe(3));
    const packedOp = (await db.outbox.toArray()).find(
      (op) => (op.attemptedValue as { name?: string }).name === 'Packed knife',
    );
    expect(packedOp?.attemptedValue).toMatchObject({
      name: 'Packed knife',
      parentId: PACK_ID,
      worn: false,
      equipped: false,
    });
    expect(await db.characterInventory.get(packedOp?.entityId ?? '')).toMatchObject({
      name: 'Packed knife',
      parentId: PACK_ID,
      worn: false,
      equipped: false,
    });
  });

  it('explains unavailable gear, including contents of a zero-quantity container', async () => {
    renderPanel(undefined, {
      canWrite: true,
      inventory: [
        { ...item(PACK_ID, 'Backpack', null, { container: true }), quantity: 0 },
        item('apple', 'Apple', PACK_ID),
        item('tent', 'Tent', null, { worn: false }),
      ],
    });
    fireEvent.click(screen.getByRole('button', { name: 'Expand contents' }));
    for (const [name, reason] of [
      ['Backpack', 'Unavailable at quantity zero.'],
      ['Apple', 'Unavailable because a container has quantity zero.'],
      ['Tent', 'Unavailable while stashed.'],
    ] as const) {
      const status = screen.getByRole('button', { name: `Cannot equip ${name}` });
      fireEvent.click(status);
      expect(screen.getByRole('tooltip')).toHaveTextContent(reason);
      expect(row(name)).toHaveAttribute('aria-selected', 'false');
      fireEvent.keyDown(status, { key: 'Escape' });
    }
    expect(await getLocalDb().outbox.count()).toBe(0);
  });

  it('clears Equipped when a selected item moves to Stashed', async () => {
    const sword = item('equipped-sword', 'Equipped sword', null, { weapon: true, equipped: true });
    await getLocalDb().characterInventory.put({ ...sword, revision: 1 });
    renderPanel(undefined, { canWrite: true, inventory: [sword] });
    fireEvent.click(screen.getByText('Equipped sword'));
    fireEvent.click(screen.getByRole('button', { name: 'Move to ▾' }));
    fireEvent.click(screen.getByRole('button', { name: /Stashed/ }));
    await waitFor(async () => {
      expect(await getLocalDb().characterInventory.get(sword.id)).toMatchObject({
        worn: false,
        equipped: false,
      });
    });
    const ops = (await getLocalDb().outbox.orderBy('enqueuedAt').toArray()).map((op) => [
      op.fieldPath,
      op.attemptedValue,
    ]);
    expect(ops).toEqual(
      expect.arrayContaining([
        ['worn', false],
        ['equipped', false],
      ]),
    );
    // The unequip is sent before the move, which the server would otherwise
    // answer by unequipping first and making this patch stale.
    expect(ops.findIndex(([field]) => field === 'equipped')).toBeLessThan(
      ops.findIndex(([field]) => field === 'worn'),
    );
  });

  it('only offers Equipped in the add form for a location on the player', async () => {
    const db = getLocalDb();
    const stashedChest = item('chest', 'Chest', null, { container: true, worn: false });
    await db.characterInventory.bulkPut([
      { ...item(PACK_ID, 'Backpack', null, { container: true }), revision: 1 },
      { ...stashedChest, revision: 1 },
    ]);
    renderPanel(undefined, {
      canWrite: true,
      inventory: [item(PACK_ID, 'Backpack', null, { container: true }), stashedChest],
    });
    fireEvent.click(screen.getByRole('button', { name: 'Add item' }));
    const dialog = screen.getByRole('dialog', { name: 'Add item' });
    fireEvent.click(within(dialog).getByRole('button', { name: 'More options' }));
    const equipped = within(dialog).getByRole('checkbox', { name: 'Equipped' });
    fireEvent.click(equipped);
    expect(equipped).toBeChecked();
    expect(within(dialog).queryByText('Only items on the player can be equipped.')).toBeNull();

    const location = within(dialog).getByRole('combobox', { name: 'Location' });
    fireEvent.change(location, { target: { value: 'chest' } });
    expect(equipped).toBeDisabled();
    expect(equipped).not.toBeChecked();
    expect(within(dialog).getByText('Only items on the player can be equipped.')).toBeVisible();
    fireEvent.change(location, { target: { value: PACK_ID } });
    expect(equipped).toBeEnabled();
    expect(equipped).toBeChecked();

    fireEvent.change(location, { target: { value: 'stashed' } });
    fireEvent.change(within(dialog).getByLabelText('Item name'), {
      target: { value: 'Spare shield' },
    });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Add' }));
    await waitFor(async () => expect(await db.outbox.count()).toBe(1));
    expect((await db.outbox.toArray())[0]?.attemptedValue).toMatchObject({
      name: 'Spare shield',
      worn: false,
      equipped: false,
    });
  });
});

describe('Inventory selection dismissal', () => {
  it('collapsing a container deselects its contents and clears a deep link inside it', () => {
    const onDismissAnchor = vi.fn();
    renderPanel('gem', { canWrite: true, onDismissAnchor });
    expect(row('Moon Gem')).toHaveClass('outline-primary');
    fireEvent.click(screen.getByText('Apple', { exact: true }));
    expect(row('Apple')).toHaveAttribute('aria-selected', 'true');

    const backpack = row('Backpack');
    fireEvent.click(within(backpack).getByRole('button', { name: 'Collapse contents' }));

    expect(onDismissAnchor).toHaveBeenCalledTimes(1);
    expect(screen.getByText('Apple', { exact: true })).not.toBeVisible();
    expect(screen.getByText('Moon Gem', { exact: true })).not.toBeVisible();
    expect(within(backpack).getByLabelText('4 contained items')).toBeVisible();
    fireEvent.click(within(backpack).getByRole('button', { name: 'Expand contents' }));
    expect(row('Apple')).toHaveAttribute('aria-selected', 'false');
    expect(row('Moon Gem')).not.toHaveClass('outline-primary');
  });

  it('keeps a selection outside the collapsed container', () => {
    renderPanel(undefined, { canWrite: true });
    const backpack = row('Backpack');
    fireEvent.click(within(backpack).getByRole('button', { name: 'Expand contents' }));
    fireEvent.click(screen.getByText('Tent', { exact: true }));
    fireEvent.click(screen.getByText('Apple', { exact: true }), { ctrlKey: true });
    expect(screen.getByText('2 selected')).toBeVisible();
    fireEvent.click(within(backpack).getByRole('button', { name: 'Collapse contents' }));
    expect(screen.getByText('1 selected')).toBeVisible();
    expect(row('Tent')).toHaveAttribute('aria-selected', 'true');
  });

  it('a press outside the panel clears the selection and a deep-link highlight', () => {
    const onDismissAnchor = vi.fn();
    renderPanel('tent', { canWrite: true, onDismissAnchor });
    fireEvent.click(screen.getByText('Backpack', { exact: true }));
    expect(screen.getByText('1 selected')).toBeVisible();

    // Presses inside the panel, including its toolbar, keep the selection.
    fireEvent.pointerDown(screen.getByRole('searchbox', { name: 'Filter inventory' }));
    expect(screen.getByText('1 selected')).toBeVisible();
    expect(onDismissAnchor).not.toHaveBeenCalled();

    fireEvent.pointerDown(screen.getByRole('button', { name: 'Outside the inventory' }));
    expect(screen.queryByText('1 selected')).not.toBeInTheDocument();
    expect(row('Backpack')).toHaveAttribute('aria-selected', 'false');
    expect(onDismissAnchor).toHaveBeenCalledTimes(1);
    expect(row('Tent')).not.toHaveClass('outline-primary');
  });
});

const LAMP_ID = '0193b3c0-f1f0-7000-8000-00000000c204';

describe('Stashed inventory by location', () => {
  const stashedInventory = [
    item('0193b3c0-f1f0-7000-8000-00000000c201', 'Tent', null, {
      worn: false,
      location: 'Party handcart',
    }),
    item('0193b3c0-f1f0-7000-8000-00000000c202', 'Rope', null, {
      worn: false,
      location: 'party handcart',
    }),
    item('0193b3c0-f1f0-7000-8000-00000000c203', 'Spare cloak', null, {
      worn: false,
      location: 'Greyhaven inn',
    }),
    item('0193b3c0-f1f0-7000-8000-00000000c204', 'Lamp', null, { worn: false }),
    item('0193b3c0-f1f0-7000-8000-00000000c205', 'Chest', null, {
      worn: false,
      container: true,
      location: 'Greyhaven inn',
    }),
    item(
      '0193b3c0-f1f0-7000-8000-00000000c206',
      'Coin purse',
      '0193b3c0-f1f0-7000-8000-00000000c205',
    ),
  ];

  it('groups stashed items by location with unlocated items last', () => {
    renderPanel(undefined, { inventory: stashedInventory });
    const stashed = screen.getByRole('table', { name: 'Stashed inventory' });
    expect(
      within(stashed)
        .getAllByRole('rowheader')
        .map((header) => header.textContent),
    ).toEqual(['Greyhaven inn', 'Party handcart', 'No location']);
    const handcart = within(stashed)
      .getByRole('rowheader', { name: /Party handcart/ })
      .closest('tbody');
    expect(within(handcart as HTMLElement).getByText('Tent')).toBeVisible();
    expect(within(handcart as HTMLElement).getByText('Rope')).toBeVisible();
    const inn = within(stashed)
      .getByRole('rowheader', { name: /Greyhaven inn/ })
      .closest('tbody');
    expect(within(inn as HTMLElement).getByText('Chest')).toBeVisible();
    expect(within(inn as HTMLElement).queryByText('Tent')).toBeNull();
    // The section names the location, so rows do not repeat it.
    expect(within(inn as HTMLElement).getAllByText('Greyhaven inn')).toHaveLength(1);
  });

  it('switches the stashed list between location and type sections', () => {
    renderPanel(undefined, { inventory: stashedInventory });
    const stashed = screen.getByRole('table', { name: 'Stashed inventory' });
    const heading = within(stashed).getByRole('button', { name: 'Sort by Item' }).closest('th');
    if (!heading) throw new Error('Item heading missing');
    fireEvent.contextMenu(heading);
    const menu = screen.getByRole('dialog', { name: 'Filter Item type' });
    const toggle = within(menu).getByRole('switch', { name: 'Group by type' });
    expect(toggle).not.toBeChecked();
    fireEvent.click(toggle);
    expect(
      within(stashed)
        .getAllByRole('rowheader')
        .map((header) => header.textContent),
    ).toEqual(['Container', 'Other']);
    fireEvent.click(toggle);
    expect(
      within(stashed)
        .getAllByRole('rowheader')
        .map((header) => header.textContent),
    ).toEqual(['Greyhaven inn', 'Party handcart', 'No location']);
  });

  it('folds a location and remembers it', () => {
    const first = renderPanel(undefined, { inventory: stashedInventory });
    fireEvent.click(screen.getByRole('button', { name: 'Collapse Party handcart' }));
    expect(screen.getByText('Tent', { exact: true })).not.toBeVisible();
    expect(screen.getByLabelText('2 items')).toBeVisible();
    first.unmount();
    renderPanel(undefined, { inventory: stashedInventory });
    expect(screen.getByRole('button', { name: 'Expand Party handcart' })).toBeVisible();
    expect(screen.getByRole('button', { name: 'Collapse Greyhaven inn' })).toBeVisible();
  });

  it('offers existing stash locations in a combobox that still accepts a new one', async () => {
    const db = getLocalDb();
    await db.characterInventory.bulkPut(
      stashedInventory.map((entry) => ({ ...entry, revision: 1 })),
    );
    renderPanel(undefined, { canWrite: true, inventory: stashedInventory });
    fireEvent.click(within(row('Lamp')).getByRole('button', { name: /Edit/ }));
    const field = await screen.findByRole('combobox', { name: 'Stash location' });
    const listed = Array.from(
      document.querySelectorAll(`datalist[id="${field.getAttribute('list')}"] option`),
    ).map((option) => option.getAttribute('value'));
    expect(listed).toEqual(['Greyhaven inn', 'Party handcart']);
    fireEvent.change(field, { target: { value: 'Party handcart' } });
    fireEvent.blur(field);
    await waitFor(async () =>
      expect((await db.characterInventory.get(LAMP_ID))?.externalLocation).toBe('Party handcart'),
    );

    // A value that is not in the list is kept as typed.
    fireEvent.change(field, { target: { value: 'Cellar' } });
    fireEvent.blur(field);
    await waitFor(async () =>
      expect((await db.characterInventory.get(LAMP_ID))?.externalLocation).toBe('Cellar'),
    );
  });
});

describe('Inventory group by type', () => {
  function openItemTypeMenu(tableName: string) {
    const table = screen.getByRole('table', { name: tableName });
    const heading = within(table).getByRole('button', { name: 'Sort by Item' }).closest('th');
    if (!heading) throw new Error('Item heading missing');
    fireEvent.contextMenu(heading);
    return screen.getByRole('dialog', { name: 'Filter Item type' });
  }

  it('keeps same-named stash and type folds independent and deselects hidden contents', () => {
    const inventory = [
      item(PACK_ID, 'Chest', null, { worn: false, container: true, location: 'Other' }),
      item(LAMP_ID, 'Lamp', PACK_ID),
    ];
    renderPanel(undefined, { canWrite: true, inventory });
    const stashed = within(screen.getByRole('table', { name: 'Stashed inventory' }));
    fireEvent.click(within(row('Chest')).getByRole('button', { name: 'Expand contents' }));
    fireEvent.click(stashed.getByText('Lamp'));
    expect(screen.getByText('1 selected')).toBeVisible();
    fireEvent.click(stashed.getByRole('button', { name: 'Collapse Other' }));
    expect(screen.queryByText('1 selected')).not.toBeInTheDocument();
    expect(stashed.getByLabelText('2 items')).toBeVisible();

    const menu = openItemTypeMenu('Stashed inventory');
    const toggle = within(menu).getByRole('switch', { name: 'Group by type' });
    fireEvent.click(toggle);
    expect(stashed.getByRole('button', { name: 'Collapse Other' })).toBeVisible();
    expect(within(row('Lamp')).getByText('in Chest')).toBeVisible();
    fireEvent.click(toggle);
    expect(stashed.getByRole('button', { name: 'Expand Other' })).toBeVisible();
    expect(stashed.getByText('Chest')).not.toBeVisible();
  });

  it('groups each list into folding type sections that are not containers', () => {
    const first = renderPanel(undefined, { canWrite: true });
    const menu = openItemTypeMenu('Carried inventory');
    const toggle = within(menu).getByRole('switch', { name: 'Group by type' });
    expect(toggle).not.toBeChecked();
    fireEvent.click(toggle);
    expect(toggle).toBeChecked();
    fireEvent.click(within(menu).getByRole('button', { name: 'Close filter' }));

    const carried = screen.getByRole('table', { name: 'Carried inventory' });
    expect(
      within(carried)
        .getAllByRole('rowheader')
        .map((header) => header.textContent),
    ).toEqual(['Weapon', 'Container', 'Other']);
    // Nested items are listed in their own type with their container named.
    expect(within(row('Broadsword')).getByText('in Backpack')).toBeVisible();
    expect(within(row('Moon Gem')).getByText('in Small pouch')).toBeVisible();
    expect(within(carried).queryByRole('button', { name: 'Expand contents' })).toBeNull();
    // Stashed is grouped by location, not by type.
    const stashed = screen.getByRole('table', { name: 'Stashed inventory' });
    expect(
      within(stashed)
        .getAllByRole('rowheader')
        .map((header) => header.textContent),
    ).toEqual(['No location']);

    fireEvent.click(screen.getByText('Broadsword', { exact: true }));
    fireEvent.click(screen.getByText('Apple', { exact: true }), { ctrlKey: true });
    expect(screen.getByText('2 selected')).toBeVisible();
    fireEvent.click(within(carried).getByRole('button', { name: 'Collapse Weapon' }));
    expect(screen.getByText('Broadsword', { exact: true })).not.toBeVisible();
    expect(within(carried).getByLabelText('1 item')).toBeVisible();
    expect(screen.getByText('1 selected')).toBeVisible();
    expect(row('Apple')).toHaveAttribute('aria-selected', 'true');

    first.unmount();
    renderPanel(undefined, { canWrite: true });
    const remembered = screen.getByRole('table', { name: 'Carried inventory' });
    expect(within(remembered).getAllByRole('rowheader')).toHaveLength(3);
    expect(screen.getByText('Broadsword', { exact: true })).not.toBeVisible();
    expect(within(remembered).getByRole('button', { name: 'Expand Weapon' })).toBeVisible();
  });

  it('reveals a deep-linked item in a collapsed section and shows only search matches', () => {
    window.localStorage.setItem(`gurps:inventoryGroupByType:${CHARACTER_ID}:worn`, 'true');
    window.localStorage.setItem(
      `gpc:inventory-type-group-expanded:${CHARACTER_ID}:worn:Other`,
      'false',
    );
    const linked = renderPanel('gem');
    expect(screen.getByText('Moon Gem', { exact: true })).toBeVisible();
    linked.unmount();

    renderPanel();
    expect(screen.getByText('Moon Gem', { exact: true })).not.toBeVisible();
    fireEvent.change(screen.getByRole('searchbox', { name: 'Filter inventory' }), {
      target: { value: 'gem' },
    });
    const carried = screen.getByRole('table', { name: 'Carried inventory' });
    expect(screen.getByText('Moon Gem', { exact: true })).toBeVisible();
    expect(screen.queryByText('Backpack', { exact: true })).not.toBeInTheDocument();
    expect(
      within(carried)
        .getAllByRole('rowheader')
        .filter((header) => !header.closest('tbody')?.hidden)
        .map((header) => header.textContent),
    ).toEqual(['Other']);
  });
});

describe('Inventory container disclosure', () => {
  it('reveals a linked item through nested closed containers', () => {
    renderPanel('gem');
    expect(screen.getByText('Backpack')).toBeVisible();
    expect(screen.getByText('Small pouch')).toBeVisible();
    expect(screen.getByText('Moon Gem').closest('tr')).toHaveAttribute('id', 'inventory-gem');
    expect(screen.getByText('Apple')).toBeVisible();
  });
  it('starts collapsed and reports every recursively contained item', () => {
    renderPanel();

    expect(screen.queryByText('Apple')).not.toBeInTheDocument();
    expect(screen.queryByText('Small pouch')).not.toBeInTheDocument();
    expect(screen.getByText('Backpack')).toBeVisible();
    expect(screen.getByLabelText('4 contained items')).toHaveTextContent('4 items');
  });

  it('excludes stashed equipment from the carried encumbrance total', () => {
    renderPanel();

    expect(screen.getByText(/^0 lbs$/)).toBeVisible();
    expect(screen.getByRole('table', { name: 'Carried inventory' })).toContainElement(
      screen.getByText('Backpack'),
    );
    expect(screen.getByRole('table', { name: 'Stashed inventory' })).toContainElement(
      screen.getByText('Tent'),
    );
    expect(screen.getByText(/^1(?:\.0)? lb$/)).toBeVisible();
    expect(screen.queryByRole('table', { name: 'Worn inventory' })).not.toBeInTheDocument();
  });

  it('uses one leading control to expand a container and keeps its settings separate', async () => {
    renderPanel(undefined, { canWrite: true });
    const backpack = row('Backpack');

    expect(within(backpack).getAllByRole('button', { name: /contents$/ })).toHaveLength(1);
    fireEvent.click(within(backpack).getByRole('button', { name: 'Expand contents' }));
    expect(screen.getByText('Apple')).toBeVisible();
    expect(within(backpack).getByRole('button', { name: 'Collapse contents' })).toBeVisible();
    expect(screen.queryByRole('region', { name: 'Backpack: Container' })).toBeNull();

    fireEvent.click(
      within(backpack).getByRole('button', { name: 'Container settings for Backpack' }),
    );
    expect(await screen.findByRole('region', { name: 'Backpack: Container' })).toBeVisible();
    expect(screen.getByText('Apple')).toBeVisible();
  });

  it('reports encumbrance once in the summary and keeps only extra totals in the footer', () => {
    renderPanel();

    expect(screen.getAllByText(/\bBL\b/)).toHaveLength(1);
    expect(screen.getByText('BL 20 lbs')).toBeVisible();
    expect(screen.getAllByText('Encumbrance', { exact: false })).toHaveLength(1);
    const footer = screen.getByText('Totals').parentElement as HTMLElement;
    expect(footer).toHaveTextContent('raw 6 lb');
    expect(footer).toHaveTextContent('cost 6');
    expect(footer).not.toHaveTextContent(/BL|encumbrance|None/i);
  });

  it('remembers expansion on this device without forcing nested containers open', () => {
    const first = renderPanel();
    fireEvent.click(screen.getByRole('button', { name: 'Expand contents' }));

    expect(screen.getByText('Apple')).toBeVisible();
    expect(screen.getByText('Small pouch')).toBeVisible();
    expect(screen.queryByText('Moon Gem')).not.toBeInTheDocument();
    expect(screen.getByLabelText('1 contained item')).toHaveTextContent('1 item');

    first.unmount();
    renderPanel();
    expect(screen.getByText('Small pouch')).toBeVisible();
    expect(screen.queryByText('Moon Gem')).not.toBeInTheDocument();
  });
});

describe('InventoryPanel filtering', () => {
  it('shows matches and ancestor containers while hiding unrelated contents', () => {
    renderPanel();

    fireEvent.change(screen.getByRole('searchbox', { name: 'Filter inventory' }), {
      target: { value: 'gem' },
    });

    expect(screen.getByText('Backpack')).toBeVisible();
    expect(screen.getByText('Small pouch')).toBeVisible();
    expect(screen.getByText('Moon Gem')).toBeVisible();
    expect(screen.queryByText('Apple')).not.toBeInTheDocument();
    expect(screen.queryByText('Broadsword')).not.toBeInTheDocument();
    expect(screen.queryByText('Tent')).not.toBeInTheDocument();
    expect(screen.getByText('1 of 6')).toBeVisible();
  });

  it('filters by item type from the Item heading with the same ancestor-only hierarchy', () => {
    renderPanel();
    const carried = screen.getByRole('table', { name: 'Carried inventory' });

    const itemHeading = within(carried).getByRole('button', { name: 'Sort by Item' }).closest('th');
    if (!itemHeading) throw new Error('Item heading missing');
    fireEvent.contextMenu(itemHeading);
    const menu = screen.getByRole('dialog', { name: 'Filter Item type' });
    expect(
      within(menu)
        .getAllByRole('checkbox')
        .map((box) => box.closest('label')?.textContent),
    ).toEqual(['Container', 'Other', 'Weapon']);
    fireEvent.click(within(menu).getByRole('checkbox', { name: 'Weapon' }));

    expect(screen.getByText('Backpack')).toBeVisible();
    expect(screen.getByText('Broadsword')).toBeVisible();
    expect(screen.queryByText('Apple')).not.toBeVisible();
    expect(screen.queryByText('Small pouch')).not.toBeVisible();
    expect(screen.getByRole('button', { name: 'Remove filter Item type: Weapon' })).toBeVisible();
    // The stashed list keeps its own (unfiltered) column filters, so Tent still counts.
    expect(screen.getByText('Tent')).toBeVisible();
    expect(screen.getByText('2 of 6')).toBeVisible();
    expect(screen.queryByRole('combobox', { name: 'Filter inventory by tag' })).toBeNull();
  });

  it('keeps only the matching nested branch and its visible ancestors during search', () => {
    const inventory = [
      item('pack', 'Travel pack', null, { container: true }),
      item('case', 'Map case', 'pack', { container: true }),
      item('charts', 'Coastal charts', 'case'),
      item('rations', 'Trail rations', 'case'),
      item('unrelated', 'Spare gloves', 'pack'),
      item('sword', 'Broadsword', null, { weapon: true }),
    ];
    renderPanel(undefined, { inventory });

    fireEvent.change(screen.getByRole('searchbox', { name: 'Filter inventory' }), {
      target: { value: 'Trail rations' },
    });

    expect(screen.getByText('Travel pack')).toBeVisible();
    expect(screen.getByText('Map case')).toBeVisible();
    expect(screen.getByText('Trail rations')).toBeVisible();
    expect(screen.queryByText('Coastal charts')).not.toBeInTheDocument();
    expect(screen.queryByText('Spare gloves')).not.toBeInTheDocument();
    expect(screen.queryByText('Broadsword')).not.toBeInTheDocument();
    expect(screen.getByText('1 of 6')).toBeVisible();
  });

  it('deselects nested items but retains an open editor when an ancestor is collapsed', () => {
    const pouchWeapon = item('gem', 'Moon Gem', 'pouch', { weapon: true });
    pouchWeapon.weaponData = {
      damage: 'sw+1 cut',
      reach: '1',
      parry: '0',
      stRequired: 10,
      skill: 'Broadsword',
      db: null,
      ranged: null,
      notes: null,
      alternateModes: [],
    };
    const inventory = [
      item('pack', 'Backpack', null, { container: true }),
      item('apple', 'Apple', 'pack'),
      item('pouch', 'Small pouch', 'pack', { container: true }),
      pouchWeapon,
      item('sword', 'Broadsword', null, { weapon: true }),
    ];
    renderPanel(undefined, { canWrite: true, inventory });

    const packRow = screen.getByText('Backpack', { exact: true }).closest('tr');
    expect(packRow).not.toBeNull();
    if (!packRow) throw new Error('Expected root container summary row');
    fireEvent.click(within(packRow).getByRole('button', { name: 'Expand contents' }));
    const pouchRow = screen.getByText('Small pouch', { exact: true }).closest('tr');
    expect(pouchRow).not.toBeNull();
    if (!pouchRow) throw new Error('Expected nested container summary row');
    fireEvent.click(within(pouchRow).getByRole('button', { name: 'Expand contents' }));
    const gemRow = screen.getByText('Moon Gem', { exact: true }).closest('tr');
    expect(gemRow).not.toBeNull();
    if (!gemRow) throw new Error('Expected nested weapon summary row');
    fireEvent.click(screen.getByText('Moon Gem', { exact: true }));
    expect(gemRow).toHaveAttribute('aria-selected', 'true');

    fireEvent.click(screen.getByRole('button', { name: 'Weapon settings for Moon Gem' }));
    const editor = screen.getByRole('region', { name: 'Moon Gem: Weapon' });
    expect(editor).toBeVisible();
    expect(screen.getByLabelText('Damage', { exact: true })).toHaveValue('sw+1 cut');
    fireEvent.change(screen.getByLabelText('Damage', { exact: true }), {
      target: { value: 'sw+2 cut' },
    });
    expect(screen.getByLabelText('Damage', { exact: true })).toHaveValue('sw+2 cut');

    fireEvent.click(within(packRow).getByRole('button', { name: 'Collapse contents' }));
    expect(editor).not.toBeVisible();
    fireEvent.click(within(packRow).getByRole('button', { name: 'Expand contents' }));

    expect(gemRow).toBeVisible();
    expect(gemRow).toHaveAttribute('aria-selected', 'false');
    expect(screen.getByRole('region', { name: 'Moon Gem: Weapon' })).toBeVisible();
    expect(screen.getByLabelText('Damage', { exact: true })).toHaveValue('sw+2 cut');
  });
});

describe('InventoryPanel sorting and range filters', () => {
  const priced = (
    id: string,
    name: string,
    quantity: number,
    cost: number,
    weight: number,
    worn = true,
  ) => ({
    ...item(id, name, null, { worn }),
    quantity,
    cost,
    weightLbs: weight,
    effectiveWeightLbs: weight * quantity,
  });
  const inventory = [
    priced('sword', 'Broadsword', 1, 500, 3),
    priced('bolts', 'Crossbow bolts', 20, 2, 0.06),
    priced('rations', 'Rations', 6, 2, 0.5),
    priced('tent', 'Tent', 1, 80, 12, false),
    priced('bedroll', 'Bedroll', 1, 25, 7, false),
  ];
  const names = (table: HTMLElement) =>
    within(table)
      .getAllByRole('row')
      .filter((row) => row.classList.contains('inventory-item-row') && !row.hidden)
      .map((row) => row.querySelector('.inventory-item-title')?.textContent);

  it('sorts each list independently by the clicked column and reverses on a second click', () => {
    renderPanel(undefined, { inventory });
    const carried = screen.getByRole('table', { name: 'Carried inventory' });
    const stashed = screen.getByRole('table', { name: 'Stashed inventory' });
    expect(names(carried)).toEqual(['Broadsword', 'Crossbow bolts', 'Rations']);

    fireEvent.click(within(carried).getByRole('button', { name: 'Sort by Cost' }));
    // Cost sorts by price × quantity: 12, 40, 500.
    expect(names(carried)).toEqual(['Rations', 'Crossbow bolts', 'Broadsword']);
    expect(within(carried).getByRole('columnheader', { name: /Cost/ })).toHaveAttribute(
      'aria-sort',
      'ascending',
    );
    expect(within(carried).getByText('40')).toBeVisible();
    // Rations and bolts both cost 2 each.
    expect(within(carried).getAllByText('2 ea')).toHaveLength(2);

    fireEvent.click(within(carried).getByRole('button', { name: 'Sort by Cost' }));
    expect(names(carried)).toEqual(['Broadsword', 'Crossbow bolts', 'Rations']);
    expect(within(carried).getByRole('columnheader', { name: /Cost/ })).toHaveAttribute(
      'aria-sort',
      'descending',
    );
    expect(names(stashed)).toEqual(['Bedroll', 'Tent']);

    fireEvent.click(within(stashed).getByRole('button', { name: 'Sort by Wt' }));
    fireEvent.click(within(stashed).getByRole('button', { name: 'Sort by Wt' }));
    expect(names(stashed)).toEqual(['Tent', 'Bedroll']);
    expect(names(carried)).toEqual(['Broadsword', 'Crossbow bolts', 'Rations']);
  });

  it('remembers each list sort on this device', () => {
    const first = renderPanel(undefined, { inventory });
    const carried = screen.getByRole('table', { name: 'Carried inventory' });
    fireEvent.click(within(carried).getByRole('button', { name: 'Sort by Qty' }));
    first.unmount();

    renderPanel(undefined, { inventory });
    expect(names(screen.getByRole('table', { name: 'Carried inventory' }))).toEqual([
      'Broadsword',
      'Rations',
      'Crossbow bolts',
    ]);
    expect(names(screen.getByRole('table', { name: 'Stashed inventory' }))).toEqual([
      'Bedroll',
      'Tent',
    ]);
  });

  it('filters quantity with a range from zero to the list maximum', () => {
    renderPanel(undefined, { inventory });
    const carried = screen.getByRole('table', { name: 'Carried inventory' });

    fireEvent.contextMenu(within(carried).getByRole('columnheader', { name: /Qty/ }));
    const menu = screen.getByRole('dialog', { name: 'Filter Qty' });
    const maximum = within(menu).getByRole('slider', { name: 'Maximum Qty' });
    expect(maximum).toHaveAttribute('max', '20');
    expect(within(menu).getByText('All values shown')).toBeVisible();

    fireEvent.change(maximum, { target: { value: '6' } });
    expect(names(carried)).toEqual(['Broadsword', 'Rations']);
    expect(within(menu).getByText('0 to 6')).toBeVisible();

    const minimum = within(menu).getByRole('spinbutton', { name: 'Minimum Qty value' });
    fireEvent.change(minimum, { target: { value: '2' } });
    fireEvent.blur(minimum);
    expect(names(carried)).toEqual(['Rations']);

    fireEvent.click(within(menu).getByRole('button', { name: 'Clear column filter' }));
    expect(names(carried)).toEqual(['Broadsword', 'Crossbow bolts', 'Rations']);
    expect(names(screen.getByRole('table', { name: 'Stashed inventory' }))).toEqual([
      'Bedroll',
      'Tent',
    ]);
  });
});

describe('Inventory selection toggles and visible ranges', () => {
  const toggle = (name: string) => screen.getByRole('checkbox', { name: `Select ${name}` });

  it('checkbox toggles add to the selection and Shift ranges skip folded contents', () => {
    renderPanel(undefined, { canWrite: true });
    fireEvent.click(toggle('Backpack'));
    expect(screen.getByText('1 selected')).toBeVisible();
    expect(toggle('Backpack')).toBeChecked();
    // The Backpack is collapsed: its contents are not between it and Tent.
    fireEvent.click(toggle('Tent'), { shiftKey: true });
    expect(screen.getByText('2 selected')).toBeVisible();
    expect(row('Tent')).toHaveAttribute('aria-selected', 'true');

    fireEvent.click(within(row('Backpack')).getByRole('button', { name: 'Expand contents' }));
    // Keyboard: Space toggles one item; Shift+Space ranges over visible rows.
    // The browser's synthesized click need not carry the Shift modifier.
    fireEvent.keyDown(toggle('Apple'), { key: ' ' });
    fireEvent.click(toggle('Apple'));
    expect(screen.getByText('3 selected')).toBeVisible();
    fireEvent.keyDown(toggle('Small pouch'), { key: ' ', shiftKey: true });
    fireEvent.click(toggle('Small pouch'));
    expect(screen.getByText('5 selected')).toBeVisible();
    for (const name of ['Apple', 'Broadsword', 'Small pouch'])
      expect(row(name)).toHaveAttribute('aria-selected', 'true');
    // Moon Gem stays folded inside the pouch and is never reached.
    expect(screen.queryByText('Moon Gem', { exact: true })).toBeNull();

    // Pointer behavior is unchanged: a plain row click replaces the selection.
    fireEvent.click(screen.getByText('Broadsword', { exact: true }));
    expect(screen.getByText('1 selected')).toBeVisible();
    expect(toggle('Apple')).not.toBeChecked();
    expect(toggle('Broadsword')).toBeChecked();
  });

  it('ranges follow the grouped display order', () => {
    window.localStorage.setItem(`gurps:inventoryGroupByType:${CHARACTER_ID}:worn`, 'true');
    renderPanel(undefined, { canWrite: true });
    const carried = screen.getByRole('table', { name: 'Carried inventory' });
    // Sections: Weapon (Broadsword), Container (Backpack, Small pouch), Other (Apple, Moon Gem).
    fireEvent.click(within(carried).getByRole('button', { name: 'Collapse Container' }));
    fireEvent.click(toggle('Broadsword'));
    fireEvent.click(toggle('Apple'), { shiftKey: true });
    expect(screen.getByText('2 selected')).toBeVisible();
    expect(row('Backpack')).toHaveAttribute('aria-selected', 'false');
    expect(row('Small pouch')).toHaveAttribute('aria-selected', 'false');
  });

  it('a column filter that hides a selected row deselects it', async () => {
    renderPanel(undefined, { canWrite: true });
    fireEvent.click(within(row('Backpack')).getByRole('button', { name: 'Expand contents' }));
    fireEvent.click(toggle('Apple'));
    fireEvent.click(toggle('Broadsword'));
    expect(screen.getByText('2 selected')).toBeVisible();

    const carried = screen.getByRole('table', { name: 'Carried inventory' });
    const heading = within(carried).getByRole('button', { name: 'Sort by Item' }).closest('th');
    if (!heading) throw new Error('Item heading missing');
    fireEvent.contextMenu(heading);
    const menu = screen.getByRole('dialog', { name: 'Filter Item type' });
    fireEvent.click(within(menu).getByRole('checkbox', { name: 'Weapon' }));
    expect(screen.getByText('Apple', { exact: true })).not.toBeVisible();
    await waitFor(() => expect(screen.getByText('1 selected')).toBeVisible());

    fireEvent.click(within(menu).getByRole('checkbox', { name: 'Weapon' }));
    expect(screen.getByText('Apple', { exact: true })).toBeVisible();
    expect(toggle('Apple')).not.toBeChecked();
    expect(toggle('Broadsword')).toBeChecked();
  });

  it('searching keeps visible selections and drops the ones it hides', async () => {
    renderPanel(undefined, { canWrite: true });
    fireEvent.click(toggle('Backpack'));
    fireEvent.click(toggle('Tent'));
    fireEvent.change(screen.getByRole('searchbox', { name: 'Filter inventory' }), {
      target: { value: 'tent' },
    });
    await waitFor(() => expect(screen.getByText('1 selected')).toBeVisible());
    expect(row('Tent')).toHaveAttribute('aria-selected', 'true');
    fireEvent.change(screen.getByRole('searchbox', { name: 'Filter inventory' }), {
      target: { value: '' },
    });
    expect(toggle('Backpack')).not.toBeChecked();
    expect(screen.getByText('1 selected')).toBeVisible();
  });

  it('read-only rows offer no selection toggle', () => {
    renderPanel();
    expect(screen.queryByRole('checkbox', { name: /^Select / })).toBeNull();
  });
});

describe('Inventory bulk delete confirmation', () => {
  const BAG_ID = '0193b3c0-f1f0-7000-8000-00000000c301';
  const roots = ['Candle', 'Dagger', 'Flint', 'Lantern', 'Map', 'Torch'];
  const inventory = [
    item(BAG_ID, 'Backpack', null, { container: true }),
    item('0193b3c0-f1f0-7000-8000-00000000c302', 'Apple', BAG_ID),
    item('0193b3c0-f1f0-7000-8000-00000000c303', 'Rope', BAG_ID),
    ...roots.map((name, index) =>
      item(`0193b3c0-f1f0-7000-8000-00000000c3${10 + index}`, name, null),
    ),
    { ...item('0193b3c0-f1f0-7000-8000-00000000c320', 'Arrows', null), quantity: 20 },
  ];

  it('names the items, folds the rest and lists the contents kept', async () => {
    const db = getLocalDb();
    await db.characterInventory.bulkPut(inventory.map((entry) => ({ ...entry, revision: 1 })));
    renderPanel(undefined, { canWrite: true, inventory });
    // Arrows sorts first and is left out of the Backpack..Torch range.
    fireEvent.click(screen.getByText('Backpack', { exact: true }));
    fireEvent.click(screen.getByText('Torch', { exact: true }), { shiftKey: true });
    expect(screen.getByText('7 selected')).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: 'Delete 7' }));

    const dialog = screen.getByRole('dialog', { name: 'Delete 7 items?' });
    const named = () =>
      within(dialog)
        .getAllByRole('listitem')
        .filter((entry) => !entry.closest('[aria-label="Contents kept"]'))
        .map((entry) => entry.textContent);
    expect(named()).toEqual(['Backpack', 'Candle', 'Dagger', 'Flint', 'Lantern']);
    const more = within(dialog).getByRole('button', { name: 'Show 2 more' });
    expect(more).toHaveAttribute('aria-expanded', 'false');
    fireEvent.click(more);
    expect(named()).toEqual(['Backpack', ...roots]);
    expect(within(dialog).getByRole('button', { name: 'Show fewer' })).toHaveAttribute(
      'aria-expanded',
      'true',
    );
    expect(
      within(within(dialog).getByRole('list', { name: 'Contents kept' }))
        .getAllByRole('listitem')
        .map((entry) => entry.textContent),
    ).toEqual(['Apple → On the player', 'Rope → On the player']);
    expect(dialog).not.toHaveTextContent('Arrows');

    fireEvent.click(within(dialog).getByRole('button', { name: 'Delete' }));
    await waitFor(async () => expect(await db.outbox.count()).toBe(7));
    const deleted = (await db.outbox.toArray()).map(
      (op) => inventory.find((entry) => entry.id === op.entityId)?.name,
    );
    expect(new Set(deleted)).toEqual(new Set(['Backpack', ...roots]));
    expect(await db.characterInventory.get(inventory[1]?.id ?? '')).toMatchObject({
      parentId: null,
      worn: true,
    });
  });

  it('names a single item in the title', () => {
    renderPanel(undefined, { canWrite: true, inventory });
    fireEvent.click(screen.getByText('Arrows', { exact: true }));
    fireEvent.click(screen.getByRole('button', { name: 'Delete 1' }));
    const dialog = screen.getByRole('dialog', { name: 'Delete Arrows?' });
    expect(dialog).toHaveTextContent('This item will be permanently removed');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    expect(screen.queryByRole('dialog', { name: 'Delete Arrows?' })).toBeNull();
    expect(screen.getByText('1 selected')).toBeVisible();
  });
});

describe('Inventory add form and move copy', () => {
  it('labels every quick-create field persistently, with units', () => {
    renderPanel(undefined, { canWrite: true });
    fireEvent.click(screen.getByRole('button', { name: 'Add item' }));
    const dialog = screen.getByRole('dialog', { name: 'Add item' });
    for (const label of ['Item name', 'Quantity', 'Weight (lb)', 'Cost ($)', 'Location']) {
      expect(within(dialog).getByText(label, { exact: true })).toBeVisible();
      expect(within(dialog).getByLabelText(label, { exact: true })).toBeVisible();
    }
    // Typed values never replace the label.
    fireEvent.change(within(dialog).getByLabelText('Weight (lb)'), { target: { value: '2.5' } });
    expect(within(dialog).getByText('Weight (lb)', { exact: true })).toBeVisible();
  });

  it('offers Stashed in the move menu without internal jargon', () => {
    renderPanel(undefined, { canWrite: true });
    fireEvent.click(screen.getByText('Backpack', { exact: true }));
    fireEvent.click(screen.getByRole('button', { name: 'Move to ▾' }));
    expect(screen.getByRole('button', { name: 'Stashed' })).toHaveTextContent(/^Stashed$/);
    expect(screen.queryByText(/off-player/i)).toBeNull();
  });
});
