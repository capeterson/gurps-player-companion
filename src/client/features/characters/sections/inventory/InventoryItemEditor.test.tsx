import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent, { type UserEvent } from '@testing-library/user-event';
import { useLiveQuery } from 'dexie-react-hooks';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { buildInventoryItemOut } from '../../../../../shared/domain/characterDetail.ts';
import type { LibraryEnchantmentOut } from '../../../../../shared/schemas/campaignLibrary.ts';
import {
  type InventoryItemOut,
  armorData,
  inventoryItemOut,
  weaponData,
} from '../../../../../shared/schemas/inventory.ts';
import type { OperationOutcome } from '../../../../../shared/schemas/sync.ts';
import { getLocalDb } from '../../../../db/dexie.ts';
import type { LocalCharacter, LocalLibraryItem, OutboxEntry } from '../../../../db/dexie.ts';
import { ToastProvider } from '../../../../lib/toast.tsx';
import { flashBus } from '../../../../sync/flashBus.ts';
import { getSyncOrchestrator } from '../../../../sync/orchestrator.ts';
import { InventoryRow } from '../InventoryRow.tsx';
import { buildTree, inventoryCostTotals } from '../inventoryTree.ts';
import { clearOpenSections } from './inventoryEditorState.ts';
import * as moves from './inventoryMoves.ts';
import * as mutations from './itemMutations.ts';

const ID = '0193b3c0-f1f0-7000-8000-00000000a001';
const CHARACTER = '0193b3c0-f1f0-7000-8000-00000000c001';
function item(overrides: Partial<InventoryItemOut> = {}): InventoryItemOut {
  return inventoryItemOut.parse({
    id: ID,
    characterId: CHARACTER,
    name: 'Coat',
    quantity: 1,
    weightLbs: 10,
    cost: 100,
    notes: null,
    parentId: null,
    externalLocation: null,
    worn: true,
    equipped: true,
    isContainer: false,
    hideawayCapacityLbs: 0,
    weightReductionPercent: 0,
    isArmor: true,
    armor: armorData.parse({ dr: 2, locations: ['torso'] }),
    weaponData: null,
    powerstoneData: null,
    magicItemData: null,
    enchantments: [],
    libraryItemId: null,
    effectiveWeightLbs: 10,
    createdAt: '2026-01-01T00:00:00Z',
    updatedAt: '2026-01-01T00:00:00Z',
    ...overrides,
  });
}
const selection = vi.fn();
function Harness({
  canEdit = true,
  fetchEnchantmentOptions,
  enforceLegalityClass = true,
}: {
  canEdit?: boolean;
  fetchEnchantmentOptions?: (query: string) => Promise<LibraryEnchantmentOut[]>;
  enforceLegalityClass?: boolean;
}) {
  const items =
    useLiveQuery(
      async () =>
        (await getLocalDb().characterInventory.toArray()).map((row) =>
          buildInventoryItemOut(row, new Map()),
        ),
      [],
    ) ?? [];
  const tree = buildTree(items);
  return (
    <ToastProvider>
      <table>
        <tbody>
          {(tree.byParent.get(null) ?? []).map((row) => (
            <InventoryRow
              key={row.id}
              item={row}
              depth={0}
              byParent={tree.byParent}
              costTotals={inventoryCostTotals(items)}
              isSelected={() => false}
              onRowClick={selection}
              canEdit={canEdit}
              enforceLegalityClass={enforceLegalityClass}
              {...(fetchEnchantmentOptions ? { fetchEnchantmentOptions } : {})}
            />
          ))}
        </tbody>
      </table>
    </ToastProvider>
  );
}
async function setup(
  overrides: Partial<InventoryItemOut> = {},
  canEdit = true,
  fetchEnchantmentOptions?: (query: string) => Promise<LibraryEnchantmentOut[]>,
  enforceLegalityClass = true,
) {
  await getLocalDb().characterInventory.put({ ...item(overrides), revision: 1 });
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <Harness
        canEdit={canEdit}
        enforceLegalityClass={enforceLegalityClass}
        {...(fetchEnchantmentOptions ? { fetchEnchantmentOptions } : {})}
      />
    </QueryClientProvider>,
  );
  await screen.findByText('Coat');
  return userEvent.setup();
}
async function armorEditor(user: ReturnType<typeof userEvent.setup>) {
  await user.click(screen.getByRole('button', { name: 'Armor settings for Coat' }));
  return within(screen.getByRole('region', { name: 'Coat: Armor' }));
}
async function stored() {
  return inventoryItemOut.parse({
    ...(await getLocalDb().characterInventory.get(ID)),
    effectiveWeightLbs: 10,
  });
}
async function change(label: string, value: string) {
  const input = screen.getByLabelText(label, { exact: true });
  fireEvent.change(input, { target: { value } });
  fireEvent.blur(input);
}
afterEach(() => {
  clearOpenSections();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  selection.mockClear();
});

async function ratingEditor(user: UserEvent) {
  await user.click(screen.getByRole('button', { name: 'Edit Coat' }));
  const editor = within(screen.getByRole('region', { name: 'Coat: Item details' }));
  await user.click(editor.getByRole('button', { name: 'More options' }));
  return editor;
}

describe('owned equipment ratings', () => {
  it('retains invalid raw TL and distinguishes a cleared rating from LC zero', async () => {
    const user = await setup({ legalityClass: 0 });
    const editor = await ratingEditor(user);
    const techLevel = editor.getByRole('textbox', { name: 'Tech level' });
    const legality = editor.getByRole('combobox', { name: 'Legality Class' });
    expect(legality).toHaveDisplayValue('LC 0');
    await change('Tech level', '10-8');
    expect(techLevel).toHaveValue('10-8');
    expect(techLevel).toHaveAccessibleDescription(/ascending order/);
    expect(await getLocalDb().outbox.count()).toBe(0);

    await change('Tech level', '8-10');
    await user.click(editor.getByRole('checkbox', { name: 'Superscience' }));
    await user.selectOptions(legality, '');
    await waitFor(async () => {
      expect(await stored()).toMatchObject({
        techLevel: { min: 8, max: 10 },
        superscience: true,
        legalityClass: null,
      });
    });
    expect(legality).toHaveDisplayValue('Not specified');
    await change('Tech level', '');
    await waitFor(async () => {
      expect(await stored()).toMatchObject({ techLevel: null, superscience: true });
    });
  });

  it('keeps new TL and Superscience edits when an earlier TL save is still settling', async () => {
    const user = await setup();
    const editor = await ratingEditor(user);
    const original = mutations.writeItemPath;
    const { promise: barrier, resolve: release } = Promise.withResolvers<void>();
    vi.spyOn(mutations, 'writeItemPath').mockImplementationOnce(async (...args) => {
      await original(...args);
      await barrier;
    });
    try {
      await change('Tech level', '7');
      await waitFor(async () => expect((await stored()).techLevel).toEqual({ min: 7, max: 7 }));
      await change('Tech level', '0-12');
      await user.click(editor.getByRole('checkbox', { name: 'Superscience' }));
      await waitFor(async () => {
        expect(await stored()).toMatchObject({
          techLevel: { min: 0, max: 12 },
          superscience: true,
        });
      });
    } finally {
      await act(async () => release());
    }
    await waitFor(() => {
      expect(editor.getByRole('textbox', { name: 'Tech level' })).toHaveValue('0–12');
      expect(editor.getByRole('checkbox', { name: 'Superscience' })).toBeChecked();
    });
  });

  it('names and flashes a refused LC edit and restores the original zero', async () => {
    const user = await setup({ legalityClass: 0 });
    const editor = await ratingEditor(user);
    const legality = editor.getByRole('combobox', { name: 'Legality Class' });
    await user.selectOptions(legality, '4');
    await waitFor(async () => expect((await stored()).legalityClass).toBe(4));
    await act(async () => rejectAll('The item changed elsewhere'));
    await waitFor(() => expect(legality).toHaveValue('0'));
    expect(legality).toHaveAttribute('data-flashing', 'true');
    expect(await getLocalDb().rejectionToasts.toArray()).toMatchObject([
      { humanName: 'Coat: Legality Class', reason: 'The item changed elsewhere' },
    ]);
  });

  it('hides LC but does not clear a recorded rating when the campaign disables it', async () => {
    const user = await setup({ legalityClass: 0 }, true, undefined, false);
    const editor = await ratingEditor(user);
    expect(editor.queryByRole('combobox', { name: 'Legality Class' })).toBeNull();
    await user.click(editor.getByRole('checkbox', { name: 'Superscience' }));
    await waitFor(async () => {
      expect(await stored()).toMatchObject({ superscience: true, legalityClass: 0 });
    });
  });
});

describe('inline inventory editing', () => {
  it('uses readable names for standard and custom protected locations', async () => {
    const user = await setup({
      armor: armorData.parse({
        dr: 2,
        locations: ['arm_left', 'leg_right', 'eye', 'tail_feathers'],
      }),
    });
    const editor = await armorEditor(user);

    for (const label of ['Left Arm', 'Right Leg', 'Eyes']) {
      expect(editor.getByRole('button', { name: label })).toHaveAttribute('aria-pressed', 'true');
    }
    expect(editor.queryByRole('button', { name: 'arm_left' })).not.toBeInTheDocument();
    const remove = editor.getByRole('button', { name: 'Remove location Tail Feathers' });
    expect(remove).toHaveTextContent('Tail Feathers');
    await user.click(remove);
    await waitFor(() => expect(remove).not.toBeInTheDocument());
    await user.click(editor.getByRole('button', { name: 'More options' }));
    await user.type(editor.getByLabelText('Custom armor location'), 'Wing tip{Enter}');
    expect(await editor.findByRole('button', { name: 'Remove location Wing tip' })).toBeVisible();
    expect((await stored()).armor?.locations).toEqual(['arm_left', 'leg_right', 'eye', 'Wing tip']);
  });

  it('updates coverage and facing together without saving inherited vitals as a second location', async () => {
    const user = await setup({
      armor: armorData.parse({ locations: ['torso'], frontOnly: true, backOnly: true }),
    });
    const editor = await armorEditor(user);
    expect(editor.getByRole('alert')).toHaveTextContent('Front only and Back only conflict');
    expect(editor.queryByRole('radio', { checked: true })).toBeNull();
    const front = editor.getByRole('radio', { name: 'Front only' });
    const back = editor.getByRole('radio', { name: 'Back only' });
    const arm = editor.getByRole('button', { name: 'Right Arm' });
    expect(editor.getByRole('button', { name: 'Vitals, covered by torso' })).toHaveAttribute(
      'aria-pressed',
      'false',
    );
    fireEvent.click(front);
    fireEvent.click(arm);
    fireEvent.click(back);
    await waitFor(() => expect(back).toBeChecked());
    expect(editor.queryByRole('alert')).toBeNull();
    expect(front).not.toBeChecked();
    expect(arm).toHaveAttribute('aria-pressed', 'true');
    expect((await stored()).armor).toMatchObject({
      locations: ['torso', 'arm_right'],
      frontOnly: false,
      backOnly: true,
    });
    const unrestricted = editor.getByRole('radio', { name: 'Unrestricted' });
    await user.click(unrestricted);
    await waitFor(() => expect(unrestricted).toBeChecked());
    expect((await stored()).armor).toMatchObject({ frontOnly: false, backOnly: false });
  });

  it('equips from the row without selecting it or duplicating the toggle in item details', async () => {
    const user = await setup({ equipped: false });
    const toggle = screen.getByRole('button', { name: 'Equipped: Coat', pressed: false });
    await user.click(toggle);
    await waitFor(async () => expect((await stored()).equipped).toBe(true));
    expect(toggle).toHaveAttribute('aria-pressed', 'true');
    expect(screen.queryByRole('region', { name: /Coat:/ })).toBeNull();
    expect(await getLocalDb().outbox.toArray()).toMatchObject([
      { entityId: ID, fieldPath: 'equipped', attemptedValue: true, prevValue: false },
    ]);

    await user.click(screen.getByRole('button', { name: 'Edit Coat' }));
    const editor = screen.getByRole('region', { name: 'Coat: Item details' });
    expect(within(editor).queryByRole('checkbox', { name: /Equipped|Worn/ })).toBeNull();
    toggle.focus();
    await user.keyboard(' ');
    await waitFor(async () => expect((await stored()).equipped).toBe(false));
    expect(toggle).toHaveAttribute('aria-pressed', 'false');
    expect(toggle).toHaveFocus();
    expect(editor).toBeVisible();
    expect(selection).not.toHaveBeenCalled();
  });

  it('keeps later toggle and quantity edits when the first local save is slow', async () => {
    const user = await setup();
    await user.click(screen.getByRole('button', { name: 'Edit Coat' }));
    const toggle = screen.getByRole('button', { name: 'Equipped: Coat' });
    const original = mutations.writeItemPath;
    const { promise: barrier, resolve: release } = Promise.withResolvers<void>();
    vi.spyOn(mutations, 'writeItemPath').mockImplementationOnce(async (...args) => {
      await original(...args);
      await barrier;
    });
    await user.click(toggle);
    await waitFor(async () => expect((await stored()).equipped).toBe(false));
    await user.keyboard('{Enter}');
    await change('Quantity', '3');
    await waitFor(async () =>
      expect(await stored()).toMatchObject({ equipped: false, quantity: 3 }),
    );
    await act(async () => release());
    await waitFor(async () =>
      expect(await stored()).toMatchObject({ equipped: true, quantity: 3 }),
    );
    expect(toggle).toHaveAttribute('aria-pressed', 'true');
  });

  it('flashes the toggle and names the item on local failure and server rejection', async () => {
    const user = await setup();
    const db = getLocalDb();
    const toggle = screen.getByRole('button', { name: 'Equipped: Coat' });
    vi.spyOn(db.outbox, 'add').mockRejectedValueOnce(new Error('storage unavailable'));
    await user.click(toggle);
    await screen.findByText("Couldn't save Coat: Equipped — storage unavailable");
    await waitFor(() => expect(toggle).toHaveAttribute('aria-pressed', 'true'));
    expect(toggle).toHaveAttribute('data-flashing', 'true');
    const parity = toggle.getAttribute('data-flash-parity');
    expect((await stored()).equipped).toBe(true);
    expect(await db.outbox.count()).toBe(0);

    await user.click(toggle);
    await waitFor(async () => expect((await stored()).equipped).toBe(false));
    await act(async () => rejectAll('Permission changed'));
    await waitFor(() => expect(toggle).toHaveAttribute('aria-pressed', 'true'));
    expect(toggle).toHaveAttribute('data-flashing', 'true');
    expect(toggle).not.toHaveAttribute('data-flash-parity', parity);
    expect(toggle.closest('tr')).toHaveAttribute('data-flashing', 'true');
    expect((await stored()).equipped).toBe(true);
    expect(await db.rejectionToasts.toArray()).toMatchObject([
      { fieldPath: 'equipped', humanName: 'Coat: Equipped', reason: 'Permission changed' },
    ]);
  });

  it('can clear a legacy off-player Equipped flag without enabling re-equipping', async () => {
    const user = await setup({ worn: false });
    const toggle = screen.getByRole('button', { name: 'Equipped: Coat', pressed: true });
    expect(toggle).toHaveAccessibleDescription('Unavailable while stashed.');
    await user.click(toggle);
    const reason = await screen.findByRole('button', { name: 'Cannot equip Coat' });
    await user.click(reason);
    expect(screen.getByRole('tooltip')).toHaveTextContent('Unavailable while stashed.');
    expect((await stored()).equipped).toBe(false);
    expect(await getLocalDb().outbox.toArray()).toMatchObject([
      { fieldPath: 'equipped', attemptedValue: false },
    ]);
    expect(selection).not.toHaveBeenCalled();
  });

  it('toggles the same category closed with click or keyboard, without removing it or selecting the row', async () => {
    const user = await setup();
    const chip = screen.getByRole('button', { name: 'Armor settings for Coat' });
    await user.click(chip);
    expect(screen.getByRole('region', { name: 'Coat: Armor' })).toBeVisible();
    expect(chip).toHaveAttribute('aria-expanded', 'true');
    await user.click(chip);
    expect(screen.queryByRole('region', { name: 'Coat: Armor' })).toBeNull();
    await user.keyboard('{Enter}');
    expect(chip).toHaveAttribute('aria-expanded', 'true');
    await user.keyboard('{Enter}');
    expect(chip).toHaveAttribute('aria-expanded', 'false');
    expect(selection).not.toHaveBeenCalled();
    expect(await getLocalDb().outbox.count()).toBe(0);
    expect((await stored()).isArmor).toBe(true);
    expect(document.querySelector('dialog')).toBeNull();
  });

  it('saves a focused field before the category click collapses it', async () => {
    const user = await setup();
    await armorEditor(user);
    const dr = screen.getByRole('textbox', { name: 'DR' });
    await user.clear(dr);
    await user.type(dr, '5');
    await user.click(screen.getByRole('button', { name: 'Armor settings for Coat' }));
    await waitFor(async () => expect((await stored()).armor?.dr).toBe(5));
    await armorEditor(user);
    expect(screen.getByRole('textbox', { name: 'DR' })).toHaveValue('5');
  });

  it('edits persisted base armor without baking in an enchantment bonus', async () => {
    const user = await setup({
      armor: armorData.parse({ dr: 3, flexible: false, locations: ['torso'] }),
      enchantments: [
        {
          spellName: 'Fortify',
          spellLevel: 15,
          mechanics: {
            applicability: 'armor',
            effects: [{ target: 'dr', value: 3 }],
            levels: [],
            stackingPolicy: { kind: 'stack' },
          },
        },
      ],
    });
    const editor = await armorEditor(user);
    expect(editor.getByRole('textbox', { name: 'DR' })).toHaveValue('3');
    await user.click(editor.getByRole('button', { name: 'More options' }));
    await user.click(editor.getByRole('checkbox', { name: 'Flexible armor' }));
    await waitFor(async () => {
      expect((await stored()).armor).toMatchObject({ dr: 3, flexible: true });
    });
    const armorIcon = screen.getByRole('button', { name: 'Armor settings for Coat' });
    await user.hover(armorIcon);
    expect(await screen.findByRole('tooltip')).toHaveTextContent('Armor DR 6');
  });

  it('shows Flexible and Concealable without More options and saves Concealable', async () => {
    const user = await setup({ armor: armorData.parse({ dr: 2, locations: ['torso'] }) });
    const editor = await armorEditor(user);
    expect(editor.getByRole('button', { name: 'More options' })).toHaveAttribute(
      'aria-expanded',
      'false',
    );
    expect(editor.getByRole('checkbox', { name: 'Flexible armor' })).toBeVisible();
    const concealable = editor.getByRole('checkbox', { name: 'Concealable inner layer' });
    expect(concealable).toBeVisible();
    expect(concealable).not.toBeChecked();
    await user.click(concealable);
    await waitFor(async () => expect((await stored()).armor?.concealable).toBe(true));
    expect(concealable).toBeChecked();
  });

  it('promotes individual populated advanced fields, including zero; cleared fields can hide again', async () => {
    const user = await setup({
      armor: armorData.parse({ dr: 2, drCrushing: 0, typedDr: { burn: 3 } }),
    });
    const editor = await armorEditor(user);
    expect(editor.getByRole('textbox', { name: 'Crushing DR' })).toHaveValue('0');
    expect(editor.getByRole('textbox', { name: 'Burning DR' })).toHaveValue('3');
    expect(editor.queryByRole('textbox', { name: 'Armor defense bonus' })).toBeNull();
    await user.click(editor.getByRole('button', { name: 'More options' }));
    await change('Armor defense bonus', '0');
    await waitFor(async () => expect((await stored()).armor?.db).toBe(0));
    await user.click(editor.getByRole('button', { name: 'Fewer options' }));
    expect(editor.getByRole('textbox', { name: 'Armor defense bonus' })).toHaveValue('0');
    expect(editor.queryByRole('textbox', { name: 'Cutting DR' })).toBeNull();
    await user.clear(editor.getByRole('textbox', { name: 'Armor defense bonus' }));
    await user.tab();
    await waitFor(() =>
      expect(editor.queryByRole('textbox', { name: 'Armor defense bonus' })).toBeNull(),
    );
    expect((await stored()).armor?.db).toBeNull();
  });

  it('preserves rapid same-field and different-field edits while an earlier save settles', async () => {
    const user = await setup({ armor: armorData.parse({ dr: 2, drCrushing: 1 }) });
    await armorEditor(user);
    let release = () => {};
    const barrier = new Promise<void>((resolve) => {
      release = resolve;
    });
    const original = mutations.writeItemPath;
    vi.spyOn(mutations, 'writeItemPath').mockImplementationOnce(async (...args) => {
      await original(...args);
      await barrier;
    });
    await change('DR', '5');
    await waitFor(async () => expect((await stored()).armor?.dr).toBe(5));
    await change('DR', '6');
    await change('Crushing DR', '4');
    await waitFor(async () =>
      expect((await stored()).armor).toMatchObject({ dr: 6, drCrushing: 4 }),
    );
    await act(async () => release());
    await waitFor(() => expect(screen.getByRole('textbox', { name: 'DR' })).toHaveValue('6'));
    expect(screen.getByRole('textbox', { name: 'Crushing DR' })).toHaveValue('4');
    const ops = await getLocalDb().outbox.toArray();
    expect(ops).toHaveLength(1);
    expect(ops[0]?.fieldPath).toBe('armor');
    expect(ops[0]?.attemptedValue).toMatchObject({ dr: 6, drCrushing: 4 });
    expect(ops[0]?.prevValue).toMatchObject({ dr: 2, drCrushing: 1 });
  });

  it('rolls back a failed save with a named toast and visible input flash', async () => {
    const user = await setup();
    await armorEditor(user);
    vi.spyOn(getLocalDb().outbox, 'add').mockRejectedValueOnce(new Error('storage unavailable'));
    await change('DR', '5');
    await screen.findByText(/Couldn't save Coat: DR — storage unavailable/);
    const dr = screen.getByRole('textbox', { name: 'DR' });
    await waitFor(() => expect(dr).toHaveValue('2'));
    expect(dr).toHaveAttribute('data-flashing', 'true');
    expect((await stored()).armor?.dr).toBe(2);
    expect(await getLocalDb().outbox.count()).toBe(0);
  });

  it('reflects asynchronous server rollback and flashes the collapsed inventory row', async () => {
    const user = await setup();
    await armorEditor(user);
    await change('DR', '5');
    await waitFor(async () => expect((await stored()).armor?.dr).toBe(5));
    await user.click(screen.getByRole('button', { name: 'Armor settings for Coat' }));
    await act(async () => {
      await getLocalDb().characterInventory.update(ID, { armor: armorData.parse({ dr: 2 }) });
      flashBus.emit({ key: `character_inventory:${ID}:armor`, reason: 'rejected' });
    });
    expect(
      screen.getByText('Coat', { selector: 'span.font-medium' }).closest('tr'),
    ).toHaveAttribute('data-flashing', 'true');
    await armorEditor(user);
    await waitFor(() => expect(screen.getByRole('textbox', { name: 'DR' })).toHaveValue('2'));
  });

  it('adds a category alongside armor and requires explicit removal confirmation', async () => {
    const user = await setup();
    // Adding a category starts from the item details, not a chip on every row.
    expect(screen.queryByRole('button', { name: 'Add category to Coat' })).toBeNull();
    await user.click(screen.getByRole('button', { name: 'Edit Coat' }));
    await user.click(screen.getByRole('button', { name: 'Add category to Coat' }));
    await user.click(screen.getByRole('button', { name: '+ Weapon' }));
    await screen.findByRole('region', { name: 'Coat: Weapon' });
    expect((await stored()).isArmor).toBe(true);
    expect((await stored()).weaponData).not.toBeNull();
    await user.click(screen.getByRole('button', { name: 'Remove category' }));
    await user.click(screen.getByRole('button', { name: 'Keep category' }));
    expect((await stored()).weaponData).not.toBeNull();
    await user.click(screen.getByRole('button', { name: 'Remove category' }));
    await user.click(screen.getByRole('button', { name: 'Remove' }));
    await waitFor(async () => expect((await stored()).weaponData).toBeNull());
    expect((await stored()).armor?.dr).toBe(2);
  });

  it('adds an alternate attack when randomUUID is unavailable', async () => {
    const user = await setup({ weaponData: weaponData.parse({ damage: 'sw cut' }) });
    await user.click(screen.getByRole('button', { name: 'Weapon settings for Coat' }));
    await user.click(screen.getByRole('button', { name: 'More options' }));
    expect(screen.getByRole('textbox', { name: 'Attack name' })).toBeVisible();
    expect(screen.queryAllByLabelText(/(mode|attack).*key/i)).toHaveLength(0);
    await user.type(screen.getByRole('textbox', { name: 'New alternate attack name' }), 'Thrust');
    vi.stubGlobal('crypto', {
      getRandomValues: (bytes: Uint8Array) => {
        bytes.fill(7);
        return bytes;
      },
    });

    await user.click(screen.getByRole('button', { name: 'Add alternate attack' }));

    await waitFor(async () => {
      const modes = (await stored()).weaponData?.modes;
      expect(modes?.[1]).toMatchObject({ name: 'Thrust' });
      expect(modes?.[1]?.key).toMatch(
        /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i,
      );
    });
  });

  it('keeps stable attack keys and source references while renaming, editing, adding, and removing attacks', async () => {
    const user = await setup({
      weaponData: weaponData.parse({
        modes: [
          { key: 'primary-stable-id', name: 'Swing', damage: 'sw cut', sourceRow: 'B404' },
          { key: 'alternate-stable-id', name: 'Thrust', damage: 'thr imp', sourceRow: 'B405' },
        ],
        damage: 'sw cut',
      }),
    });
    await user.click(screen.getByRole('button', { name: 'Weapon settings for Coat' }));
    await user.click(screen.getByRole('button', { name: 'More options' }));

    const weapon = screen.getByRole('region', { name: 'Coat: Weapon' });
    const primaryName = within(weapon).getAllByRole('textbox', { name: 'Attack name' })[0];
    const primarySource = within(weapon).getAllByRole('textbox', { name: 'Source reference' })[0];
    if (!primaryName || !primarySource) {
      throw new Error('Expected primary attack fields');
    }
    expect(primaryName).toHaveValue('Swing');
    expect(primarySource).toHaveValue('B404');
    expect(screen.queryAllByLabelText(/(mode|attack).*key/i)).toHaveLength(0);

    await user.clear(primaryName);
    await user.type(primaryName, 'Heavy swing');
    fireEvent.blur(primaryName);
    await user.clear(primarySource);
    await user.type(primarySource, 'B404, p. 4');
    fireEvent.blur(primarySource);

    const alternate = screen.getByRole('group', { name: 'Alternate attack 1' });
    const alternateName = within(alternate).getByRole('textbox', { name: 'Attack name' });
    await user.clear(alternateName);
    await user.type(alternateName, 'Quick thrust');
    fireEvent.blur(alternateName);
    const alternateSource = within(alternate).getByRole('textbox', { name: 'Source reference' });
    await user.clear(alternateSource);
    await user.type(alternateSource, 'B405, p. 12');
    fireEvent.blur(alternateSource);
    const alternateDamage = within(alternate).getByRole('textbox', { name: 'Damage' });
    await user.clear(alternateDamage);
    await user.type(alternateDamage, 'thr+1 imp');
    fireEvent.blur(alternateDamage);
    await waitFor(async () => {
      expect((await stored()).weaponData?.modes?.[0]).toMatchObject({
        key: 'primary-stable-id',
        name: 'Heavy swing',
        sourceRow: 'B404, p. 4',
      });
      expect((await stored()).weaponData?.modes?.[1]).toMatchObject({
        key: 'alternate-stable-id',
        name: 'Quick thrust',
        sourceRow: 'B405, p. 12',
        damage: 'thr+1 imp',
      });
    });

    await user.type(screen.getByRole('textbox', { name: 'New alternate attack name' }), 'Pommel');
    await user.click(screen.getByRole('button', { name: 'Add alternate attack' }));
    await waitFor(async () => expect((await stored()).weaponData?.modes).toHaveLength(3));
    const afterAdd = (await stored()).weaponData?.modes ?? [];
    expect(afterAdd[0]).toMatchObject({
      key: 'primary-stable-id',
      name: 'Heavy swing',
      sourceRow: 'B404, p. 4',
    });
    expect(afterAdd[1]).toMatchObject({ key: 'alternate-stable-id', name: 'Quick thrust' });
    expect(afterAdd[2]).toMatchObject({ name: 'Pommel' });
    expect(afterAdd[2]?.key).toBeTruthy();

    await user.click(screen.getByRole('button', { name: 'Remove alternate attack 1' }));
    await user.click(screen.getByRole('button', { name: /^Remove$/ }));
    await waitFor(async () => expect((await stored()).weaponData?.modes).toHaveLength(2));
    expect((await stored()).weaponData?.modes).toMatchObject([
      { key: 'primary-stable-id', name: 'Heavy swing', sourceRow: 'B404, p. 4' },
      { name: 'Pommel' },
    ]);
  });

  it('edits ammo weight as a pair without changing another attack or carried weight', async () => {
    const user = await setup({
      weaponData: weaponData.parse({
        modes: [
          {
            key: 'main',
            name: 'Marker',
            ranged: { shots: '3' },
            ammoWeight: { weightLbs: 0.4, per: 'reload' },
          },
          { key: 'alternate', name: 'Beacon', ranged: { shots: '1' } },
        ],
      }),
    });
    await user.click(screen.getByRole('button', { name: 'Weapon settings for Coat' }));
    await user.click(screen.getByRole('button', { name: 'More options' }));
    const alternate = within(screen.getByRole('group', { name: 'Alternate attack 1' }));
    const weight = alternate.getByRole('textbox', { name: 'Ammo weight (lb)' });
    const per = alternate.getByRole('combobox', { name: 'Per' });
    expect(weight).toHaveValue('');
    await user.type(weight, '0.2');
    await user.tab();
    expect(per).toHaveFocus();
    expect((await stored()).weaponData?.modes?.[1]?.ammoWeight).toBeUndefined();
    await user.selectOptions(per, 'power_cell');
    await user.tab();
    await waitFor(async () => {
      expect((await stored()).weaponData?.modes?.map((mode) => mode.ammoWeight)).toEqual([
        { weightLbs: 0.4, per: 'reload' },
        { weightLbs: 0.2, per: 'power_cell' },
      ]);
    });
    expect((await stored()).weightLbs).toBe(10);

    await user.clear(weight);
    await user.tab();
    await user.tab();
    expect(await alternate.findByRole('alert')).toHaveTextContent('Enter both a weight');
    expect(weight).toHaveValue('');
    expect(per).toHaveValue('power_cell');
    expect((await stored()).weaponData?.modes?.[1]?.ammoWeight).toEqual({
      weightLbs: 0.2,
      per: 'power_cell',
    });

    await user.selectOptions(per, '');
    await user.tab();
    await waitFor(async () => {
      expect((await stored()).weaponData?.modes?.[1]?.ammoWeight).toBeNull();
    });
  });

  it('shows populated ranged fields, shield side, DB zero and alternate modes without More options', async () => {
    const user = await setup({
      weaponData: weaponData.parse({
        damage: 'sw+1 cut',
        db: 0,
        wieldedSide: 'left',
        ranged: { acc: 0, range: { kind: 'fixed', halfDamageYards: 100, maxYards: 150 } },
        alternateModes: [{ name: 'Thrust', damage: 'thr imp', reach: '1' }],
      }),
    });
    await user.click(screen.getByRole('button', { name: 'Weapon settings for Coat' }));
    expect(screen.getByRole('textbox', { name: 'Shield defense bonus' })).toHaveValue('0');
    expect(screen.getByRole('combobox', { name: 'Shield side' })).toHaveValue('left');
    expect(screen.getAllByRole('textbox', { name: 'Accuracy' })[0]).toHaveValue('0');
    expect(screen.getAllByRole('combobox', { name: 'Range' })[0]).toHaveValue('fixed');
    expect(screen.getAllByRole('spinbutton', { name: '1/2D (yd)' })[0]).toHaveValue(100);
    expect(screen.getAllByRole('spinbutton', { name: 'Max (yd)' })[0]).toHaveValue(150);
    expect(screen.getAllByRole('textbox', { name: 'Reach' }).at(-1)).toHaveValue('1');
    const governingSkill = within(
      screen.getByRole('region', { name: 'Coat: Weapon' }),
    ).getAllByLabelText('Governing skill')[0];
    if (!governingSkill) {
      throw new Error('Expected primary governing skill field');
    }
    fireEvent.change(governingSkill, { target: { value: 'Broadsword' } });
    fireEvent.blur(governingSkill);
    await user.selectOptions(screen.getByRole('combobox', { name: 'Shield side' }), 'right');
    await waitFor(async () => expect((await stored()).weaponData?.skill).toBe('Broadsword'));
    await waitFor(async () => expect((await stored()).weaponData?.wieldedSide).toBe('right'));
    expect((await stored()).weaponData).toMatchObject({
      db: 0,
      wieldedSide: 'right',
      ranged: { acc: 0 },
      alternateModes: [{ name: 'Thrust' }],
    });
  });

  it('saves and visibly rolls back structured Range edits', async () => {
    const user = await setup({
      weaponData: weaponData.parse({
        damage: '1d pi',
        ranged: { acc: 2, range: { kind: 'fixed', halfDamageYards: 100, maxYards: 150 } },
      }),
    });
    await user.click(screen.getByRole('button', { name: 'Weapon settings for Coat' }));
    await change('Max (yd)', '180');
    await waitFor(async () =>
      expect((await stored()).weaponData?.ranged?.range).toMatchObject({ maxYards: 180 }),
    );
    vi.spyOn(getLocalDb().outbox, 'add').mockRejectedValueOnce(new Error('storage unavailable'));
    await change('Max (yd)', '190');
    await screen.findByText(/Couldn't save Coat: Range — storage unavailable/);
    await waitFor(() =>
      expect(screen.getByRole('spinbutton', { name: 'Max (yd)' })).toHaveValue(180),
    );
    expect(
      screen.getByRole('spinbutton', { name: 'Max (yd)' }).closest('.field-rollback-flash'),
    ).toHaveAttribute('data-flashing', 'true');
  });

  it('queues a follow-up Range edit and preserves a different weapon field during a slow save', async () => {
    const user = await setup({
      weaponData: weaponData.parse({
        damage: '1d pi',
        ranged: { acc: 2, range: { kind: 'fixed', halfDamageYards: 100, maxYards: 150 } },
      }),
    });
    await user.click(screen.getByRole('button', { name: 'Weapon settings for Coat' }));
    let release = () => {};
    const barrier = new Promise<void>((resolve) => {
      release = resolve;
    });
    const original = mutations.writeItemPath;
    vi.spyOn(mutations, 'writeItemPath').mockImplementationOnce(async (...args) => {
      await original(...args);
      await barrier;
    });
    await change('Max (yd)', '180');
    await waitFor(async () =>
      expect((await stored()).weaponData?.ranged?.range).toMatchObject({ maxYards: 180 }),
    );
    await change('Max (yd)', '200');
    await change('Accuracy', '3');
    await waitFor(async () =>
      expect((await stored()).weaponData?.ranged).toMatchObject({
        acc: 3,
        range: { maxYards: 200 },
      }),
    );
    await act(async () => release());
    await waitFor(() =>
      expect(screen.getByRole('spinbutton', { name: 'Max (yd)' })).toHaveValue(200),
    );
    expect(screen.getAllByRole('textbox', { name: 'Accuracy' })[0]).toHaveValue('3');
  });

  it('retains existing enchantments and exposes their populated optional fields', async () => {
    const user = await setup({
      enchantments: [
        {
          spellName: 'Fortify',
          spellLevel: 0,
          level: 2,
          category: '+3',
          notes: 'Old runes',
          definitionId: '0193b3c0-f1f0-7000-8000-00000000e002',
          definitionRevision: 7,
          definitionSource: 'M66',
        },
      ],
    });
    await user.click(screen.getByRole('button', { name: 'Enchantments settings for Coat' }));
    expect(screen.getByRole('textbox', { name: 'Item Power' })).toHaveValue('0');
    expect(screen.getByRole('textbox', { name: 'Enchantment level' })).toHaveValue('2');
    expect(screen.getByRole('textbox', { name: 'Enchantment label' })).toHaveValue('+3');
    expect(screen.getByText('Source: M66')).toBeVisible();
    expect(screen.queryByText(/revision|snapshot|follows library|retained/i)).toBeNull();
    // A linked name follows its campaign definition, so it is shown, not edited.
    expect(screen.getByText('Fortify', { selector: 'p' })).toBeVisible();
    expect(screen.queryByRole('textbox', { name: 'Spell name' })).toBeNull();
    await change('Enchantment label', 'Fortify +3');
    await waitFor(async () =>
      expect((await stored()).enchantments[0]?.category).toBe('Fortify +3'),
    );
    expect((await stored()).enchantments[0]).toMatchObject({
      spellName: 'Fortify',
      spellLevel: 0,
      notes: 'Old runes',
      definitionId: '0193b3c0-f1f0-7000-8000-00000000e002',
      definitionRevision: 7,
      definitionSource: 'M66',
    });
  });

  it('attaches campaign definitions as owned snapshots and allows custom typed mechanics', async () => {
    const definition: LibraryEnchantmentOut = {
      id: '0193b3c0-f1f0-7000-8000-00000000e001',
      campaignId: '0193b3c0-f1f0-7000-8000-00000000c002',
      name: 'Fortify',
      description: null,
      source: 'M66',
      tags: ['armor'],
      applicability: 'armor',
      effects: [{ target: 'dr', value: 1 }],
      levels: [],
      stackingPolicy: { kind: 'highest', key: 'fortify' },
      revision: 7,
      createdAt: '2026-01-01T00:00:00Z',
      updatedAt: '2026-01-01T00:00:00Z',
    };
    const fetchOptions = vi.fn(async () => [definition]);
    const user = await setup({ enchantments: [{ spellName: 'Legacy note' }] }, true, fetchOptions);
    await user.click(screen.getByRole('button', { name: 'Enchantments settings for Coat' }));
    expect(screen.getByText('Source: Character sheet')).toBeVisible();
    const name = screen.getByLabelText('New enchantment name');
    await user.type(name, 'Fort');
    const definitionOption = await screen.findByRole('option', { name: /Fortify/ });
    expect(definitionOption).toHaveTextContent('Armor');
    await user.click(definitionOption);
    await user.click(screen.getByRole('button', { name: 'Add enchantment' }));
    await waitFor(async () =>
      expect((await stored()).enchantments[1]).toMatchObject({
        spellName: 'Fortify',
        definitionId: definition.id,
        definitionRevision: 7,
        mechanics: {
          applicability: 'armor',
          effects: [{ target: 'dr', value: 1 }],
        },
      }),
    );
    expect(screen.getByText('Source: M66')).toBeVisible();
    expect(screen.queryByText(/revision|snapshot|follows library|retained/i)).toBeNull();

    await user.type(screen.getByLabelText('New enchantment name'), 'Local ward');
    await user.click(screen.getByRole('button', { name: 'Add enchantment' }));
    // A custom enchantment opens straight into its effects form.
    const form = await screen.findByRole('form', { name: 'Effects of Local ward' });
    await user.click(within(form).getByRole('button', { name: 'Add effect' }));
    expect(within(form).getByLabelText('Base effect 1')).toHaveTextContent(
      'Damage resistance (DR)',
    );
    const value = within(form).getByLabelText('Base effect 1 value');
    await user.clear(value);
    await user.type(value, '2');
    await user.click(within(form).getByRole('button', { name: 'Save effects' }));
    await waitFor(async () =>
      expect((await stored()).enchantments[2]).toMatchObject({
        spellName: 'Local ward',
        mechanics: { effects: [{ target: 'dr', value: 2 }] },
      }),
    );
  });

  it('renders category summaries without edit controls for read-only viewers', async () => {
    const user = await setup({}, false);
    const armorIcon = screen.getByRole('button', { name: 'Armor for Coat' });
    expect(armorIcon).toBeVisible();
    await user.hover(armorIcon);
    expect(await screen.findByRole('tooltip')).toHaveTextContent('Armor DR 2');
    const status = screen.getByRole('button', { name: 'Equipped: Coat (read only)' });
    expect(status).not.toHaveAttribute('aria-pressed');
    await user.click(status);
    expect(screen.getByRole('tooltip')).toHaveTextContent('Equipped · Read only');
    expect(await getLocalDb().outbox.count()).toBe(0);
    expect(
      screen.queryByRole('button', { name: /settings for|Add category|Edit Coat/ }),
    ).toBeNull();
  });

  it('shows plain language activation choices and shield direction', async () => {
    const user = await setup({
      magicItemData: {
        spellName: 'Light',
        spellSkillLevel: 12,
        mode: 'powered',
        energyCost: 1,
      },
      weaponData: weaponData.parse({ db: 1, wieldedSide: null }),
    });
    await user.click(screen.getByRole('button', { name: 'Weapon settings for Coat' }));
    expect(screen.getByLabelText('Shield side')).toHaveTextContent('All directions');
    await user.click(screen.getByRole('button', { name: 'Magic item settings for Coat' }));
    expect(screen.getByLabelText('Activation')).toHaveTextContent('Uses energyAlways on');
  });
});

const CAMPAIGN = '0193b3c0-f1f0-7000-8000-00000000c002';
const PACK = '0193b3c0-f1f0-7000-8000-00000000a002';
const DEFINITION = '0193b3c0-f1f0-7000-8000-00000000e001';

function orchestrator() {
  return getSyncOrchestrator() as unknown as {
    applyOutcomes(ops: OutboxEntry[], outcomes: OperationOutcome[]): Promise<void>;
    applyServerRow(entityClass: string, row: Record<string, unknown>, opts: object): Promise<void>;
  };
}
async function rejectAll(reason: string) {
  const ops = await getLocalDb().outbox.toArray();
  await orchestrator().applyOutcomes(
    ops,
    ops.map((op) => ({ clientOpId: op.clientOpId, status: 'rejected', reason })),
  );
}
function definition(overrides: Partial<LibraryEnchantmentOut> = {}): LibraryEnchantmentOut {
  return {
    id: DEFINITION,
    campaignId: CAMPAIGN,
    name: 'Fortify',
    description: null,
    source: 'M66',
    tags: [],
    applicability: 'armor',
    effects: [{ target: 'dr', value: 1 }],
    levels: [],
    stackingPolicy: { kind: 'highest', key: 'fortify' },
    revision: 7,
    createdAt: '2026-01-01T00:00:00Z',
    updatedAt: '2026-01-01T00:00:00Z',
    ...overrides,
  };
}
const LINKED = {
  spellName: 'Fortify',
  spellLevel: 15,
  definitionId: DEFINITION,
  definitionRevision: 7,
  definitionSource: 'M66',
  mechanics: {
    applicability: 'armor' as const,
    effects: [{ target: 'dr' as const, value: 1 }],
    levels: [],
    stackingPolicy: { kind: 'highest' as const, key: 'fortify' },
  },
};
async function openEnchantments(user: ReturnType<typeof userEvent.setup>) {
  await user.click(screen.getByRole('button', { name: 'Enchantments settings for Coat' }));
  return within(screen.getByRole('region', { name: 'Coat: Enchantments' }));
}

describe('enchantment effects', () => {
  it('edits several effects, a skill effect and levels as one validated draft', async () => {
    const user = await setup({ enchantments: [{ spellName: 'Ward', spellLevel: 15 }] });
    const editor = await openEnchantments(user);
    await user.click(editor.getByRole('button', { name: 'Edit effects of Ward' }));
    const form = within(editor.getByRole('form', { name: 'Effects of Ward' }));
    for (let i = 0; i < 3; i++) await user.click(form.getByRole('button', { name: 'Add effect' }));
    await user.selectOptions(form.getByLabelText('Base effect 2'), 'db');
    await user.selectOptions(form.getByLabelText('Base effect 3'), 'skill');
    await user.click(form.getByRole('button', { name: 'Add level' }));
    await user.click(form.getByRole('button', { name: 'Add level' }));
    await user.click(form.getByRole('button', { name: 'Add level 2 effect' }));
    const secondLevel = form.getByLabelText('Level 2 number');
    await user.clear(secondLevel);
    await user.type(secondLevel, '1');
    await user.click(form.getByRole('button', { name: 'Save effects' }));

    // Invalid drafts stay open with field errors and are never queued.
    expect(form.getByRole('alert')).toHaveTextContent('Fix the 2 highlighted fields');
    expect(form.getByText('Choose a skill')).toBeVisible();
    expect(form.getByText('Use each level number once')).toBeVisible();
    expect(await getLocalDb().outbox.count()).toBe(0);

    fireEvent.change(form.getByLabelText('Base effect 3 skill'), {
      target: { value: 'Broadsword' },
    });
    await user.clear(secondLevel);
    await user.type(secondLevel, '2');
    await user.type(form.getByLabelText('Level 2 label'), 'Greater');
    const levelValue = form.getByLabelText('Level 2 effect 1 value');
    await user.clear(levelValue);
    await user.type(levelValue, '3');
    expect(form.queryByRole('alert')).toBeNull();
    await user.click(form.getByRole('button', { name: 'Save effects' }));

    await waitFor(async () =>
      expect((await stored()).enchantments[0]?.mechanics).toEqual({
        applicability: 'any',
        effects: [
          { target: 'dr', value: 1 },
          { target: 'db', value: 1 },
          { target: 'skill', value: 1, skillName: 'Broadsword' },
        ],
        levels: [
          { level: 1, effects: [] },
          { level: 2, label: 'Greater', effects: [{ target: 'dr', value: 3 }] },
        ],
        stackingPolicy: { kind: 'stack' },
      }),
    );
    expect(editor.queryByRole('form')).toBeNull();
    const summary = editor.getByRole('list', { name: 'Effects of Ward' });
    expect(summary).toHaveTextContent('+1 Broadsword');
    expect(summary).toHaveTextContent('Level 2 (Greater): +3 DR');
    // Defined levels become the selectable enchantment level.
    expect(editor.getByRole('combobox', { name: 'Enchantment level' })).toHaveTextContent(
      'Level 2 (Greater)',
    );
    const ops = await getLocalDb().outbox.toArray();
    expect(ops.map((op) => op.fieldPath)).toEqual(['enchantments']);
  });

  it('rolls back a rejected effects edit with a toast record and a visible flash', async () => {
    const user = await setup({ enchantments: [{ spellName: 'Ward', spellLevel: 15 }] });
    const editor = await openEnchantments(user);
    await user.click(editor.getByRole('button', { name: 'Edit effects of Ward' }));
    await user.click(editor.getByRole('button', { name: 'Add effect' }));
    await user.click(editor.getByRole('button', { name: 'Save effects' }));
    await waitFor(async () => expect((await stored()).enchantments[0]?.mechanics).toBeTruthy());
    await act(async () => rejectAll('Enchantments must be a valid list'));
    expect((await stored()).enchantments[0]?.mechanics).toBeUndefined();
    expect(await getLocalDb().rejectionToasts.toArray()).toEqual([
      expect.objectContaining({ reason: 'Enchantments must be a valid list' }),
    ]);
    expect(screen.getByRole('region', { name: 'Coat: Enchantments' })).toHaveAttribute(
      'data-flashing',
      'true',
    );
    await waitFor(() => expect(editor.getByText('No effects.')).toBeVisible());
  });

  it('keeps linked effects read-only until Make independent, then edits the copy', async () => {
    const user = await setup({ enchantments: [LINKED] });
    const editor = await openEnchantments(user);
    expect(editor.getByRole('list', { name: 'Effects of Fortify' })).toHaveTextContent('+1 DR');
    expect(editor.queryByRole('button', { name: /Edit effects/ })).toBeNull();
    await user.click(editor.getByRole('button', { name: 'Make Fortify independent' }));
    expect(editor.getByText(/Stop following Fortify in the campaign library\?/)).toBeVisible();
    await user.click(editor.getByRole('button', { name: 'Keep linked' }));
    expect((await stored()).enchantments[0]?.definitionId).toBe(DEFINITION);
    await user.click(editor.getByRole('button', { name: 'Make Fortify independent' }));
    await user.click(editor.getByRole('button', { name: 'Make independent' }));
    const form = await editor.findByRole('form', { name: 'Effects of Fortify' });
    expect((await stored()).enchantments[0]).toMatchObject({
      spellName: 'Fortify',
      definitionId: null,
      definitionRevision: null,
      mechanics: LINKED.mechanics,
    });
    expect(within(form).getByLabelText('Base effect 1 value')).toHaveValue('1');
    expect(editor.getByText('Source: Character sheet')).toBeVisible();
  });

  it('previews and applies a newer campaign definition from the local library', async () => {
    await getLocalDb().campaignLibraryEnchantments.put(
      definition({
        name: 'Greater Fortify',
        revision: 9,
        effects: [{ target: 'dr', value: 2 }],
      }),
    );
    const user = await setup({ enchantments: [LINKED] });
    const editor = await openEnchantments(user);
    expect(
      await editor.findByText('Greater Fortify changed in the campaign library.'),
    ).toBeVisible();
    expect(editor.queryByText(/revision|snapshot/i)).toBeNull();
    await user.click(editor.getByRole('button', { name: 'Review update' }));
    expect(editor.getByText('Name: Fortify → Greater Fortify')).toBeVisible();
    expect(editor.getByRole('list', { name: 'Removed effects' })).toHaveTextContent('+1 DR');
    expect(editor.getByRole('list', { name: 'Added effects' })).toHaveTextContent('+2 DR');
    expect(await getLocalDb().outbox.count()).toBe(0);
    await user.click(editor.getByRole('button', { name: 'Update' }));
    await waitFor(async () =>
      expect((await stored()).enchantments[0]).toMatchObject({
        spellName: 'Greater Fortify',
        definitionId: DEFINITION,
        definitionRevision: 9,
        mechanics: { effects: [{ target: 'dr', value: 2 }] },
      }),
    );
    await waitFor(() => expect(editor.queryByText(/changed in the campaign library/)).toBeNull());
  });

  it('never offers an older library row as an update', async () => {
    await getLocalDb().campaignLibraryEnchantments.put(
      definition({ revision: 6, effects: [{ target: 'dr', value: 5 }] }),
    );
    const user = await setup({ enchantments: [LINKED] });
    const editor = await openEnchantments(user);
    expect(editor.getByRole('list', { name: 'Effects of Fortify' })).toBeVisible();
    expect(editor.queryByRole('button', { name: 'Review update' })).toBeNull();
  });
});

describe('library link', () => {
  it('names the linked library item and unlinks it after confirmation', async () => {
    const db = getLocalDb();
    await db.characters.put({ id: CHARACTER, campaignId: CAMPAIGN, revision: 1 } as LocalCharacter);
    await db.campaignLibraryItems.put({
      id: '0193b3c0-f1f0-7000-8000-00000000f001',
      campaignId: CAMPAIGN,
      name: 'Long Coat of the Northern Watch',
      cost: 100,
      weightLbs: 10,
      hideawayCapacityLbs: 0,
      revision: 3,
    } as unknown as LocalLibraryItem);
    const user = await setup({ libraryItemId: '0193b3c0-f1f0-7000-8000-00000000f001' });
    await user.click(screen.getByRole('button', { name: 'Edit Coat' }));
    const editor = within(screen.getByRole('region', { name: 'Coat: Item details' }));
    expect(
      await editor.findByText(
        (_, element) =>
          element?.tagName === 'P' &&
          element.textContent ===
            'Linked to Long Coat of the Northern Watch in the campaign library',
      ),
    ).toBeVisible();
    await user.click(editor.getByRole('button', { name: 'Unlink Coat from the campaign library' }));
    await user.click(editor.getByRole('button', { name: 'Keep link' }));
    expect(await db.outbox.count()).toBe(0);
    await user.click(editor.getByRole('button', { name: 'Unlink Coat from the campaign library' }));
    await user.click(editor.getByRole('button', { name: 'Unlink' }));
    await waitFor(async () => expect((await stored()).libraryItemId).toBeNull());
    // The link is cleared first; this fixture has no pricing record to clear.
    expect((await db.outbox.toArray()).map((op) => op.fieldPath)).toEqual(['libraryItemId']);
    expect((await stored()).pricingResolution ?? null).toBeNull();
    await waitFor(() => expect(editor.queryByText(/Linked to/)).toBeNull());
  });
});

describe('item location', () => {
  async function setupWithPack(overrides: Partial<InventoryItemOut> = {}) {
    await getLocalDb().characterInventory.put({
      ...item({
        id: PACK,
        name: 'Backpack',
        isArmor: false,
        armor: null,
        isContainer: true,
        equipped: false,
      }),
      revision: 1,
    });
    const user = await setup(overrides);
    await user.click(screen.getByRole('button', { name: 'Edit Coat' }));
    return {
      user,
      editor: within(screen.getByRole('region', { name: 'Coat: Item details' })),
    };
  }

  it('moves between the player, the stash and a container with the bulk-move patches', async () => {
    const { user, editor } = await setupWithPack();
    const location = editor.getByRole('combobox', { name: 'Location' });
    expect(location).toHaveValue('player');
    await waitFor(() => expect(location).toHaveTextContent('In Backpack'));
    expect(editor.queryByLabelText('External location')).toBeNull();

    await user.selectOptions(location, 'stashed');
    await waitFor(async () =>
      expect(await stored()).toMatchObject({ worn: false, equipped: false }),
    );
    // Moving off the player unequips; Equipped explains why it is unavailable.
    const equipped = await screen.findByRole('button', { name: 'Cannot equip Coat' });
    await user.hover(equipped);
    expect(equipped).toHaveAccessibleDescription(/Unavailable while stashed/);
    await change('Stash location', 'Inn room');
    await waitFor(async () => expect((await stored()).externalLocation).toBe('Inn room'));

    await user.selectOptions(location, 'player');
    await waitFor(async () =>
      expect(await stored()).toMatchObject({ parentId: null, worn: true, externalLocation: null }),
    );
    expect(
      await screen.findByRole('button', { name: 'Equipped: Coat', pressed: false }),
    ).toBeEnabled();
    expect(editor.queryByLabelText('Stash location')).toBeNull();

    // Entering a container re-parents the row, so it is the last step here.
    await user.selectOptions(location, PACK);
    await waitFor(async () =>
      expect(await stored()).toMatchObject({ parentId: PACK, worn: false, externalLocation: null }),
    );
  });

  it('never offers the item itself or its contents as a destination', async () => {
    await getLocalDb().characterInventory.put({
      ...item({
        id: '0193b3c0-f1f0-7000-8000-00000000a003',
        name: 'Pouch',
        parentId: ID,
        isArmor: false,
        armor: null,
        isContainer: true,
        worn: false,
        equipped: false,
      }),
      revision: 1,
    });
    const { editor } = await setupWithPack({ isContainer: true });
    const location = editor.getByRole('combobox', { name: 'Location' });
    await waitFor(() => expect(location).toHaveTextContent('In Backpack'));
    expect(location).not.toHaveTextContent('In Pouch');
    expect(location).not.toHaveTextContent('In Coat');
  });

  it('rolls back a rejected move with a toast record and flashes the Location control', async () => {
    const { user, editor } = await setupWithPack();
    const location = editor.getByRole('combobox', { name: 'Location' });
    await user.selectOptions(location, 'stashed');
    await waitFor(async () => expect((await stored()).worn).toBe(false));
    await act(async () => rejectAll('Equipped items must be on the player'));
    await waitFor(() => expect(location).toHaveValue('player'));
    expect(location).toHaveAttribute('data-flashing', 'true');
    expect((await stored()).worn).toBe(true);
    expect(await getLocalDb().rejectionToasts.count()).toBeGreaterThan(0);
  });

  it('queues a same-field move and keeps a different-field edit during a slow save', async () => {
    const { user, editor } = await setupWithPack({ equipped: false });
    let release = () => {};
    const barrier = new Promise<void>((resolve) => {
      release = resolve;
    });
    const original = moves.moveInventoryItems;
    vi.spyOn(moves, 'moveInventoryItems').mockImplementationOnce(async (...args) => {
      await original(...args);
      await barrier;
    });
    const location = editor.getByRole('combobox', { name: 'Location' });
    await user.selectOptions(location, 'stashed');
    await waitFor(async () => expect((await stored()).worn).toBe(false));
    // The harness lists roots only, so the follow-up stays a root location.
    await user.selectOptions(location, 'player');
    await change('Quantity', '3');
    await waitFor(async () => expect(await stored()).toMatchObject({ worn: true, quantity: 3 }));
    await act(async () => release());
    await waitFor(() => expect(location).toHaveValue('player'));
    expect(editor.getByRole('textbox', { name: 'Quantity' })).toHaveValue('3');
  });

  it('keeps a pending move when a stale cursor row arrives', async () => {
    const { user, editor } = await setupWithPack();
    const location = editor.getByRole('combobox', { name: 'Location' });
    await user.selectOptions(location, 'stashed');
    await waitFor(async () => expect((await stored()).worn).toBe(false));
    const stale = await getLocalDb().characterInventory.get(ID);
    await act(async () =>
      orchestrator().applyServerRow(
        'character_inventory',
        { ...stale, worn: true, equipped: true, notes: 'server note', revision: 2 },
        {},
      ),
    );
    expect(await stored()).toMatchObject({ worn: false, equipped: false, notes: 'server note' });
    expect(location).toHaveValue('stashed');
  });
});
