import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { useEffect } from 'react';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { OperationOutcome } from '../../../../../shared/schemas/sync.ts';
import {
  type LocalCharacterInventory,
  type OutboxEntry,
  getLocalDb,
  resetLocalDb,
} from '../../../../db/dexie.ts';
import { ToastProvider, useToasts } from '../../../../lib/toast.tsx';
import { flashBus } from '../../../../sync/flashBus.ts';
import { getSyncOrchestrator, setRejectionNotifier } from '../../../../sync/orchestrator.ts';
import { rejectionToastText } from '../../../../sync/syncLogPresentation.ts';
import { useCharacterDetail } from '../../useCharacterDetail.ts';
import { InventoryPanel } from '../InventoryPanel.tsx';

const CHARACTER = '0193b3c0-f1f0-7000-8000-00000000f001';
const SWORD = '0193b3c0-f1f0-7000-8000-00000000f011';
const BOW = '0193b3c0-f1f0-7000-8000-00000000f012';
const CHEST = '0193b3c0-f1f0-7000-8000-00000000f013';
const ANVIL = '0193b3c0-f1f0-7000-8000-00000000f014';
const MELEE = '0193b3c0-f1f0-7000-8000-00000000f021';
const ARCHERY = '0193b3c0-f1f0-7000-8000-00000000f022';

function row(id: string, name: string, patch: Partial<LocalCharacterInventory> = {}) {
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
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    revision: 3,
    ...patch,
  } satisfies LocalCharacterInventory;
}

function loadout(id: string, name: string, itemIds: string[], sortOrder: number) {
  return {
    id,
    characterId: CHARACTER,
    name,
    itemIds,
    includedLoadoutIds: [],
    sortOrder,
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    revision: 2,
  };
}

async function seed(extra: LocalCharacterInventory[] = []) {
  const db = getLocalDb();
  await db.characters.put({
    id: CHARACTER,
    ownerId: 'owner',
    campaignId: null,
    name: 'Ash',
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
    dismissedWarnings: [],
    activeConditionGroups: [],
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    revision: 5,
  });
  await db.characterInventory.bulkPut([
    row(SWORD, 'Sword', { equipped: true }),
    row(CHEST, 'Chest', { worn: false, isContainer: true }),
    row(BOW, 'Bow', { parentId: CHEST, worn: false }),
    ...extra,
  ]);
  await db.characterLoadouts.bulkPut([
    loadout(MELEE, 'Melee', [SWORD], 0),
    loadout(ARCHERY, 'Archery', [BOW], 1),
  ]);
}

/** The panel over live Dexie rows, as the sheet renders it. */
function LiveInventory({ canWrite }: { canWrite: boolean }) {
  const character = useCharacterDetail(CHARACTER);
  if (!character) return null;
  return <InventoryPanel character={character} canWrite={canWrite} />;
}

// Feed server outcomes deterministically without starting timers or the socket.
function RejectionToasts() {
  const toasts = useToasts();
  useEffect(() => {
    setRejectionNotifier((record) => {
      toasts.push(rejectionToastText(record), { kind: 'error', persistent: true, id: record.id });
    });
    return () => setRejectionNotifier(null);
  }, [toasts]);
  return null;
}

function applyOutcomes(ops: OutboxEntry[], outcomes: OperationOutcome[]) {
  // Use the same outcome handler as the drain without running background sync.
  const orchestrator = getSyncOrchestrator() as unknown as {
    applyOutcomes(ops: OutboxEntry[], outcomes: OperationOutcome[]): Promise<void>;
  };
  return orchestrator.applyOutcomes(ops, outcomes);
}

async function renderInventory(canWrite = true) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <ToastProvider>
        <RejectionToasts />
        <LiveInventory canWrite={canWrite} />
      </ToastProvider>
    </QueryClientProvider>,
  );
  // The live inventory and loadout queries resolve before the toolbar shows them.
  await screen.findByRole('button', { name: /▾$/ });
  await waitFor(() => expect(menuButton()).toBeVisible());
}

function menuButton() {
  return screen.getByRole('button', { name: /^(Loadouts: )?\S+ ▾$|^Loadouts ▾$/ });
}

function openMenu() {
  fireEvent.click(menuButton());
  return screen.getByRole('menu', { name: 'Loadouts' });
}

beforeEach(async () => {
  await resetLocalDb();
});

afterEach(() => {
  window.localStorage.clear();
});

describe('Inventory loadouts', () => {
  it('equips a loadout, names it as active, and restores Last Equipped from the toast', async () => {
    await seed();
    await renderInventory();
    const menu = openMenu();
    expect(within(menu).getByText('Melee')).toBeVisible();
    expect(within(menu).getByText('Archery')).toBeVisible();
    expect(within(menu).getByRole('menuitem', { name: 'New partial loadout' })).toBeVisible();
    fireEvent.click(
      within(within(menu).getByText('Archery').closest('li') as HTMLElement).getByRole('menuitem', {
        name: 'Equip',
      }),
    );
    expect(await screen.findByText('Equipped Archery: 1 equipped, 1 unequipped, 1 moved.')).toBe(
      screen.getByText('Equipped Archery: 1 equipped, 1 unequipped, 1 moved.'),
    );
    const db = getLocalDb();
    expect(await db.characterInventory.get(BOW)).toMatchObject({
      equipped: true,
      parentId: null,
      worn: true,
    });
    // The name and the inventory that matches it arrive from separate live reads.
    await waitFor(() =>
      expect(within(menuButton()).getByText('Archery')).toHaveClass(
        'font-semibold',
        'text-primary',
      ),
    );
    expect(menuButton()).toHaveTextContent('Archery ▾');

    fireEvent.click(screen.getByRole('button', { name: 'Restore' }));
    expect(
      await screen.findByText('Restored Last Equipped: 1 equipped, 1 unequipped, 1 moved.'),
    ).toBeVisible();
    expect(await db.characterInventory.get(BOW)).toMatchObject({
      equipped: false,
      parentId: CHEST,
    });
    await waitFor(() => expect(menuButton()).toHaveTextContent('Loadouts ▾'));
    expect(await db.outbox.count()).toBe(2);
  });

  it('de-emphasizes a changed active loadout and explains the difference', async () => {
    await seed();
    await renderInventory();
    fireEvent.click(
      within(within(openMenu()).getByText('Melee').closest('li') as HTMLElement).getByRole(
        'menuitem',
        { name: 'Equip' },
      ),
    );
    await waitFor(() =>
      expect(within(menuButton()).getByText('Melee')).toHaveClass('font-semibold'),
    );
    // A manual edit after the switch.
    await getLocalDb().characterInventory.update(SWORD, { equipped: false });
    await waitFor(() =>
      expect(within(menuButton()).getByText('Melee')).toHaveClass('italic', 'text-base-content/60'),
    );
    fireEvent.focus(menuButton());
    expect(await screen.findByRole('tooltip')).toHaveTextContent('Not equipped: Sword');
    expect(
      within(screen.getByRole('tooltip')).getByRole('link', { name: 'Sword' }),
    ).toHaveAttribute('href', `#inventory-${SWORD}`);
  });

  it('names a changed encumbrance level and skipped items in the switch toast', async () => {
    await seed([
      row(ANVIL, 'Anvil', { worn: false, weightLbs: 45 }),
      row('0193b3c0-f1f0-7000-8000-00000000f015', 'Arrows', { quantity: 0 }),
    ]);
    await getLocalDb().characterLoadouts.put(
      loadout(MELEE, 'Melee', [SWORD, ANVIL, '0193b3c0-f1f0-7000-8000-00000000f015'], 0),
    );
    await renderInventory();
    fireEvent.click(
      within(within(openMenu()).getByText('Melee').closest('li') as HTMLElement).getByRole(
        'menuitem',
        { name: 'Equip' },
      ),
    );
    const review = await screen.findByRole('dialog', { name: 'Equip Melee?' });
    expect(within(review).getByText('Arrows: quantity 0')).toBeVisible();
    expect(await getLocalDb().characterInventory.get(ANVIL)).toMatchObject({ worn: false });
    fireEvent.click(within(review).getByRole('button', { name: 'Equip' }));
    expect(
      await screen.findByText(
        'Equipped Melee: 1 equipped, 1 moved. Skipped Arrows (quantity 0). Encumbrance now Medium.',
      ),
    ).toBeVisible();
  });

  it('creates, edits, reorders and deletes loadouts', async () => {
    await seed();
    await renderInventory();
    fireEvent.click(within(openMenu()).getByRole('menuitem', { name: 'New loadout' }));
    const editor = await screen.findByRole('region', { name: 'Loadout New loadout' });
    const name = within(editor).getByLabelText('Name');
    await waitFor(() => expect(name).toHaveFocus());
    expect(within(editor).getByLabelText('Instruction for Sword')).toHaveValue('equip');
    expect(within(editor).getByLabelText('Instruction for Bow')).toHaveValue('default');
    expect(within(editor).getByText('On the player')).toBeVisible();
    expect(within(editor).getByText('Stashed')).toBeVisible();

    fireEvent.change(name, { target: { value: 'Travel' } });
    fireEvent.blur(name);
    fireEvent.change(within(editor).getByLabelText('Instruction for Bow'), {
      target: { value: 'equip' },
    });
    fireEvent.change(within(editor).getByLabelText('Instruction for Sword'), {
      target: { value: 'default' },
    });
    const db = getLocalDb();
    await waitFor(async () => {
      const created = (await db.characterLoadouts.toArray()).find(
        (entry) => entry.name === 'Travel',
      );
      expect(created?.itemIds).toEqual([{ itemId: BOW, action: 'equip', name: 'Bow' }]);
    });
    fireEvent.click(within(editor).getByRole('button', { name: 'Done' }));
    expect(screen.queryByRole('region', { name: /^Loadout / })).not.toBeInTheDocument();

    let menu = openMenu();
    fireEvent.keyDown(within(menu).getByRole('button', { name: 'Reorder Travel' }), {
      key: 'ArrowUp',
    });
    await waitFor(() =>
      expect(
        within(screen.getByRole('menu', { name: 'Loadouts' }))
          .getAllByRole('button', { name: /^Reorder / })
          .map((item) => item.getAttribute('aria-label')),
      ).toEqual(['Reorder Melee', 'Reorder Travel', 'Reorder Archery']),
    );
    expect(screen.getByRole('button', { name: 'Reorder Travel' })).toHaveFocus();

    menu = screen.getByRole('menu', { name: 'Loadouts' });
    fireEvent.click(within(menu).getByRole('menuitem', { name: 'Edit Archery' }));
    const archery = await screen.findByRole('region', { name: 'Loadout Archery' });
    fireEvent.click(within(archery).getByRole('button', { name: 'Delete loadout' }));
    const confirmation = screen.getByRole('dialog', { name: 'Delete Archery?' });
    expect(within(confirmation).getByText('Its items stay in the inventory.')).toBeVisible();
    fireEvent.click(within(confirmation).getByRole('button', { name: 'Delete' }));
    await waitFor(async () => expect(await db.characterLoadouts.get(ARCHERY)).toBeUndefined());
    expect(await db.characterInventory.get(BOW)).toBeDefined();
  });

  it('keeps later manual equipment on restore by default and retires older undo actions', async () => {
    await seed([row(ANVIL, 'Anvil')]);
    await renderInventory();
    function equip(name: string) {
      const row = within(openMenu()).getByText(name).closest('li') as HTMLElement;
      fireEvent.click(within(row).getByRole('menuitem', { name: 'Equip' }));
    }
    equip('Melee');
    await screen.findByText(/^Equipped Melee:/);
    equip('Archery');
    await screen.findByText(/^Equipped Archery:/);
    expect(screen.queryByText(/^Equipped Melee:/)).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Equipped: Anvil' }));
    await screen.findByRole('button', { name: 'Equipped: Anvil', pressed: true });
    // The switch notification has its own Restore action; dismiss it first.
    fireEvent.click(screen.getByRole('button', { name: 'Dismiss notification' }));
    fireEvent.click(within(openMenu()).getByRole('menuitem', { name: 'Restore Melee' }));
    const dialog = await screen.findByRole('dialog', { name: 'Restore Melee?' });
    expect(within(dialog).getByLabelText('Keep my later changes')).toBeChecked();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Restore' }));
    await screen.findByText(/^Restored Melee:/);
    expect(await getLocalDb().characterInventory.get(ANVIL)).toMatchObject({ equipped: true });
    expect(await getLocalDb().characterInventory.get(SWORD)).toMatchObject({ equipped: true });
  });

  it('bulk edits a filtered copy without rewriting the source or hidden items', async () => {
    await seed();
    await renderInventory();
    fireEvent.click(within(openMenu()).getByRole('menuitem', { name: 'Edit Melee' }));
    fireEvent.click(screen.getByRole('button', { name: 'Duplicate loadout' }));
    const editor = within(await screen.findByRole('region', { name: 'Loadout Copy of Melee' }));
    fireEvent.change(editor.getByLabelText('Filter loadout items'), { target: { value: 'Bow' } });
    fireEvent.change(editor.getByLabelText('Visible items instruction'), {
      target: { value: 'carry' },
    });
    fireEvent.click(editor.getByRole('button', { name: 'Assign to visible items' }));
    fireEvent.click(screen.getByRole('button', { name: 'Apply instructions' }));
    await waitFor(() => expect(editor.getByLabelText('Instruction for Bow')).toHaveValue('carry'));
    fireEvent.change(editor.getByLabelText('Filter loadout items'), { target: { value: '' } });
    expect(editor.getByLabelText('Instruction for Sword')).toHaveValue('equip');
    expect(editor.getByLabelText('Instruction for Chest')).toHaveValue('default');
    expect((await getLocalDb().characterLoadouts.get(MELEE))?.itemIds).toEqual([SWORD]);
  });

  it('retains a later stash destination and independent mode change, and flashes on refusal', async () => {
    await seed();
    const db = getLocalDb();
    const stash = { itemId: SWORD, name: 'Sword', action: 'stash' as const, location: 'Inn' };
    await db.characterLoadouts.update(MELEE, { itemIds: [stash] });
    await renderInventory();
    fireEvent.click(within(openMenu()).getByRole('menuitem', { name: 'Edit Melee' }));
    const editor = within(await screen.findByRole('region', { name: 'Loadout Melee' }));
    const location = editor.getByLabelText('Stash location for Sword');
    const mode = editor.getByLabelText('Loadout mode');
    fireEvent.change(location, { target: { value: 'Camp' } });
    fireEvent.blur(location);
    fireEvent.change(mode, { target: { value: 'partial' } });
    fireEvent.change(location, { target: { value: 'Wagon' } });
    fireEvent.blur(location);
    await waitFor(async () =>
      expect(await db.characterLoadouts.get(MELEE)).toMatchObject({
        mode: 'partial',
        itemIds: [{ ...stash, location: 'Wagon' }],
      }),
    );
    expect(location).toHaveValue('Wagon');
    expect(mode).toHaveValue('partial');
    await db.characterLoadouts.update(MELEE, { itemIds: [stash] });
    flashBus.emit({ key: `character_loadout:${MELEE}:itemIds`, reason: 'denied' });
    await waitFor(() => expect(location).toHaveValue('Inn'));
    expect(location).toHaveAttribute('data-flashing', 'true');
    expect(mode).toHaveValue('partial');
  });

  it('repairs a missing item by name without losing the stash destination and reviews capture', async () => {
    await seed();
    const db = getLocalDb();
    await db.characterLoadouts.update(MELEE, {
      itemIds: [{ itemId: ANVIL, name: 'Lost blade', action: 'stash', location: 'Camp' }],
    });
    await renderInventory();
    fireEvent.click(within(openMenu()).getByRole('menuitem', { name: 'Edit Melee' }));
    const editor = within(await screen.findByRole('region', { name: 'Loadout Melee' }));
    fireEvent.change(editor.getByLabelText('Replace Lost blade with'), {
      target: { value: SWORD },
    });
    fireEvent.click(editor.getByRole('button', { name: 'Replace' }));
    expect(await editor.findByLabelText('Stash location for Sword')).toHaveValue('Camp');
    fireEvent.click(editor.getByRole('button', { name: 'Update from current' }));
    const dialog = within(await screen.findByRole('dialog', { name: 'Update Melee?' }));
    expect(dialog.getByText('Sword: Stash at Camp → Equip')).toBeVisible();
    fireEvent.click(dialog.getByRole('button', { name: 'Update loadout' }));
    await waitFor(() =>
      expect(editor.getByLabelText('Instruction for Sword')).toHaveValue('equip'),
    );
    expect((await db.characterInventory.get(SWORD))?.equipped).toBe(true);
  });

  it('captures an equipped stack remainder even when grouped under its source', async () => {
    const SOURCE = '0193b3c0-f1f0-7000-8000-00000000f016';
    const REMAINDER = '0193b3c0-f1f0-7000-8000-00000000f017';
    await seed([
      row(SOURCE, 'Potions', { quantity: 2 }),
      row(REMAINDER, 'Potions', { quantity: 3, splitFromId: SOURCE, equipped: true }),
    ]);
    await renderInventory();
    fireEvent.click(within(openMenu()).getByRole('menuitem', { name: 'Edit Melee' }));
    const editor = within(await screen.findByRole('region', { name: 'Loadout Melee' }));
    fireEvent.click(editor.getByRole('button', { name: 'Update from current' }));
    const dialog = within(await screen.findByRole('dialog', { name: 'Update Melee?' }));
    expect(dialog.getByText(/Potions:.* → Equip/)).toBeVisible();
    fireEvent.click(dialog.getByRole('button', { name: 'Update loadout' }));
    await waitFor(async () =>
      expect((await getLocalDb().characterLoadouts.get(MELEE))?.itemIds).toContainEqual({
        itemId: REMAINDER,
        action: 'equip',
        name: 'Potions',
      }),
    );
  });

  it('refuses a reviewed switch when the included loadout conflict changes', async () => {
    const FIRST = '0193b3c0-f1f0-7000-8000-00000000f023';
    const SECOND = '0193b3c0-f1f0-7000-8000-00000000f024';
    const THIRD = '0193b3c0-f1f0-7000-8000-00000000f025';
    await seed();
    const db = getLocalDb();
    const carry = { itemId: SWORD, action: 'carry' as const };
    await db.characterLoadouts.bulkPut([
      { ...loadout(MELEE, 'Melee', [], 0), includedLoadoutIds: [FIRST, SECOND, THIRD] },
      { ...loadout(FIRST, 'First', [SWORD], 2), mode: 'partial' },
      { ...loadout(SECOND, 'Second', [], 3), mode: 'partial', itemIds: [carry] },
      { ...loadout(THIRD, 'Third', [], 4), mode: 'partial' },
    ]);
    await renderInventory();
    const menu = within(openMenu());
    fireEvent.click(
      within(menu.getByText('Melee').closest('li') as HTMLElement).getByRole('menuitem', {
        name: 'Equip',
      }),
    );
    const review = within(await screen.findByRole('dialog', { name: 'Equip Melee?' }));
    expect(review.getByText('Sword: First takes priority over Second')).toBeVisible();
    // The same directive wins, but an unreviewed include now conflicts as well.
    await db.characterLoadouts.update(THIRD, { itemIds: [carry] });
    fireEvent.click(review.getByRole('button', { name: 'Equip' }));
    expect(
      await screen.findByText("Couldn't equip Melee — This loadout changed. Review it again."),
    ).toBeVisible();
    expect(await db.outbox.count()).toBe(0);
  });

  it('takes part of a stack through an included partial loadout and keeps the total', async () => {
    const COINS = '0193b3c0-f1f0-7000-8000-00000000f016';
    const PURSE = '0193b3c0-f1f0-7000-8000-00000000f023';
    await seed([row(COINS, 'Coins', { quantity: 200, weightLbs: 0.02 })]);
    const db = getLocalDb();
    await db.characterLoadouts.bulkPut([
      {
        ...loadout(PURSE, 'Purse', [], 2),
        mode: 'partial',
        itemIds: [{ itemId: COINS, action: 'carry', name: 'Coins' }],
      },
      { ...loadout('0193b3c0-f1f0-7000-8000-00000000f024', 'Rope', [], 3), mode: 'partial' },
    ]);
    await renderInventory();

    fireEvent.click(within(openMenu()).getByRole('menuitem', { name: 'Edit Purse' }));
    const purse = within(await screen.findByRole('region', { name: 'Loadout Purse' }));
    const quantity = purse.getByLabelText('Quantity of Coins');
    fireEvent.change(quantity, { target: { value: '20' } });
    fireEvent.blur(quantity);
    const rest = await purse.findByLabelText('Rest of Coins kept at');
    fireEvent.change(rest, { target: { value: 'Bank' } });
    fireEvent.blur(rest);
    await waitFor(async () =>
      expect((await db.characterLoadouts.get(PURSE))?.itemIds).toEqual([
        { itemId: COINS, action: 'carry', name: 'Coins', quantity: 20, location: 'Bank' },
      ]),
    );
    fireEvent.click(purse.getByRole('button', { name: 'Done' }));

    fireEvent.click(within(openMenu()).getByRole('menuitem', { name: 'Edit Melee' }));
    const melee = within(await screen.findByRole('region', { name: 'Loadout Melee' }));
    fireEvent.click(melee.getByRole('checkbox', { name: 'Include Purse' }));
    await waitFor(async () =>
      expect((await db.characterLoadouts.get(MELEE))?.includedLoadoutIds).toEqual([PURSE]),
    );
    // Purse is now included by Melee, so it can't include the otherwise eligible Rope.
    fireEvent.click(melee.getByRole('button', { name: 'Done' }));
    fireEvent.click(within(openMenu()).getByRole('menuitem', { name: 'Edit Purse' }));
    const again = within(await screen.findByRole('region', { name: 'Loadout Purse' }));
    expect(again.getByRole('checkbox', { name: 'Include Rope' })).toBeDisabled();
    expect(again.getByText('Used by Melee. This loadout cannot include others.')).toBeVisible();
    fireEvent.click(again.getByRole('button', { name: 'Done' }));

    fireEvent.click(
      within(within(openMenu()).getByText('Melee').closest('li') as HTMLElement).getByRole(
        'menuitem',
        { name: 'Equip' },
      ),
    );
    expect(await screen.findByText(/^Equipped Melee: 1 stack split\./)).toBeVisible();
    const coins = (await db.characterInventory.toArray()).filter((item) => item.name === 'Coins');
    expect(coins).toHaveLength(2);
    expect(coins.find((item) => item.id === COINS)).toMatchObject({ quantity: 20, worn: true });
    expect(coins.find((item) => item.id !== COINS)).toMatchObject({
      quantity: 180,
      worn: false,
      externalLocation: 'Bank',
      splitFromId: COINS,
    });
  });

  it('queues quantity edits, keeps an independent rest place and flashes a refused quantity', async () => {
    const COINS = '0193b3c0-f1f0-7000-8000-00000000f016';
    await seed([row(COINS, 'Coins', { quantity: 200 })]);
    const db = getLocalDb();
    await db.characterLoadouts.put({
      ...loadout(MELEE, 'Melee', [], 0),
      itemIds: [{ itemId: COINS, action: 'carry', name: 'Coins', quantity: 10 }],
    });
    await renderInventory();
    fireEvent.click(within(openMenu()).getByRole('menuitem', { name: 'Edit Melee' }));
    const editor = within(await screen.findByRole('region', { name: 'Loadout Melee' }));
    const quantity = editor.getByLabelText('Quantity of Coins');
    // Same field twice in a row, then a different field: the latest of each wins.
    fireEvent.change(quantity, { target: { value: '20' } });
    fireEvent.blur(quantity);
    fireEvent.change(quantity, { target: { value: '30' } });
    fireEvent.blur(quantity);
    const rest = editor.getByLabelText('Rest of Coins kept at');
    fireEvent.change(rest, { target: { value: 'Bank' } });
    fireEvent.blur(rest);
    const saved = {
      itemId: COINS,
      action: 'carry' as const,
      name: 'Coins',
      quantity: 30,
      location: 'Bank',
    };
    await waitFor(async () =>
      expect((await db.characterLoadouts.get(MELEE))?.itemIds).toEqual([saved]),
    );
    expect(quantity).toHaveValue('30');

    // Accept the coalesced edits before the next edit starts.
    const accepted = await db.outbox.toArray();
    await applyOutcomes(
      accepted,
      accepted.map(({ clientOpId }) => ({
        clientOpId,
        status: 'applied',
        newRevision: 3,
      })),
    );

    // Zero is not "all": it stays in the field with a correction, unsaved.
    fireEvent.change(quantity, { target: { value: '0' } });
    fireEvent.blur(quantity);
    expect(await editor.findByText(/whole number from 1/)).toBeVisible();
    expect((await db.characterLoadouts.get(MELEE))?.itemIds).toEqual([saved]);

    fireEvent.change(quantity, { target: { value: '40' } });
    fireEvent.blur(quantity);
    await waitFor(async () =>
      expect((await db.characterLoadouts.get(MELEE))?.itemIds).toEqual([
        { ...saved, quantity: 40 },
      ]),
    );
    const rejected = await db.outbox.toArray();
    await applyOutcomes(
      rejected,
      rejected.map(({ clientOpId }) => ({
        clientOpId,
        status: 'rejected',
        reason: 'This loadout can no longer be edited.',
      })),
    );
    expect(
      await screen.findByText(
        "Couldn't sync Melee: Coins quantity — This loadout can no longer be edited.",
      ),
    ).toBeVisible();
    await waitFor(() => expect(quantity).toHaveValue('30'));
    expect(quantity).toHaveAttribute('data-flashing', 'true');
    expect(editor.getByLabelText('Rest of Coins kept at')).toHaveValue('Bank');
  });

  it('rolls a refused rename back in the editor with a flash', async () => {
    await seed();
    await renderInventory();
    fireEvent.click(within(openMenu()).getByRole('menuitem', { name: 'Edit Melee' }));
    const editor = await screen.findByRole('region', { name: 'Loadout Melee' });
    const name = within(editor).getByLabelText('Name');
    fireEvent.change(name, { target: { value: 'Duel' } });
    fireEvent.blur(name);
    const db = getLocalDb();
    await waitFor(async () => expect((await db.characterLoadouts.get(MELEE))?.name).toBe('Duel'));
    // The orchestrator's rollback: restore the row, then flash the field.
    await db.characterLoadouts.update(MELEE, { name: 'Melee' });
    flashBus.emit({ key: `character_loadout:${MELEE}:name`, reason: 'denied' });
    await waitFor(() =>
      expect(
        within(screen.getByRole('region', { name: /^Loadout / })).getByLabelText('Name'),
      ).toHaveValue('Melee'),
    );
    expect(
      within(screen.getByRole('region', { name: /^Loadout / })).getByLabelText('Name'),
    ).toHaveAttribute('data-flashing', 'true');
  });

  it('shows loadouts without actions to read-only viewers', async () => {
    await seed();
    await renderInventory(false);
    const menu = openMenu();
    expect(within(menu).getByText('Melee')).toBeVisible();
    expect(within(menu).getAllByText(/^Move \d/)).toHaveLength(2);
    expect(within(menu).getAllByText(/^Dodge \d/)).toHaveLength(2);
    expect(within(menu).queryByRole('menuitem', { name: 'Equip' })).not.toBeInTheDocument();
    expect(within(menu).queryByRole('menuitem', { name: 'New loadout' })).not.toBeInTheDocument();
    expect(within(menu).queryByRole('button', { name: /^Reorder/ })).not.toBeInTheDocument();
  });
});
