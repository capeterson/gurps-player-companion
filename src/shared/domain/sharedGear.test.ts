import { describe, expect, it } from 'vitest';
import { sharedGearDetails } from '../schemas/sharedGear.ts';
import {
  type SharedGearInventoryRow,
  SharedGearTransferError,
  inventoryFromSharedGear,
  sharedGearFromInventory,
  sharedGearTakeQuantity,
  sharedGearTotals,
} from './sharedGear.ts';

const CHEST = '00000000-0000-4000-8000-00000000000a';
const POUCH = '00000000-0000-4000-8000-00000000000b';
const GEM = '00000000-0000-4000-8000-00000000000c';
const ROPE = '00000000-0000-4000-8000-00000000000d';
const STONE = '00000000-0000-4000-8000-00000000000e';

function row(overrides: Partial<SharedGearInventoryRow> & { id: string; name: string }) {
  return {
    parentId: null,
    quantity: 1,
    weightLbs: '0',
    cost: '0',
    notes: null,
    isContainer: false,
    hideawayCapacityLbs: '0',
    weightReductionPercent: 0,
    isArmor: false,
    armor: null,
    weaponData: null,
    powerstoneData: null,
    magicItemData: null,
    enchantments: [],
    libraryItemId: null,
    pricingResolution: null,
    ...overrides,
  } satisfies SharedGearInventoryRow;
}

// Deliberately out of tree order: results must not depend on row order.
const inventory = [
  row({ id: GEM, name: 'Ruby', parentId: POUCH, quantity: 3, weightLbs: '0.1', cost: '250' }),
  row({ id: ROPE, name: 'Rope', quantity: 8, weightLbs: '1.5', cost: '2' }),
  row({
    id: POUCH,
    name: 'Pouch',
    parentId: CHEST,
    isContainer: true,
    weightLbs: '0.5',
    cost: '5',
  }),
  row({
    id: CHEST,
    name: 'Travel chest',
    isContainer: true,
    weightLbs: '20',
    cost: '80',
    notes: 'Iron bands',
  }),
  row({
    id: STONE,
    name: 'Powerstone',
    quantity: 2,
    powerstoneData: { maxEnergy: 5, currentEnergy: 3 },
  }),
];

describe('giving inventory to group gear', () => {
  it('rejects circular contents and items packed in a non-container', () => {
    const { contents } = sharedGearFromInventory(inventory, CHEST).entry.details;
    for (const parent of [{ parentKey: POUCH }, { isContainer: false }]) {
      const invalid = [{ ...contents[0], ...parent }, contents[1]];
      expect(sharedGearDetails.safeParse({ isContainer: true, contents: invalid }).success).toBe(
        false,
      );
    }
  });

  it('moves a container whole with its nested contents, independent of row order', () => {
    const { entry, movedIds, partial } = sharedGearFromInventory(inventory, CHEST);
    expect(partial).toBe(false);
    expect(movedIds).toEqual([CHEST, POUCH, GEM]);
    expect(entry).toMatchObject({
      name: 'Travel chest',
      quantity: 1,
      weightLbs: 20,
      cost: 80,
      notes: 'Iron bands',
    });
    expect(entry.details.contents).toEqual([
      expect.objectContaining({ key: POUCH, parentKey: null, name: 'Pouch', isContainer: true }),
      expect.objectContaining({ key: GEM, parentKey: POUCH, name: 'Ruby', quantity: 3, cost: 250 }),
    ]);
    expect(sharedGearFromInventory([...inventory].reverse(), CHEST)).toEqual({
      entry,
      movedIds,
      partial,
    });
    expect(sharedGearTotals(entry)).toEqual({ weightLbs: 20.8, value: 835 });
  });

  it('moves a nested item as its own subtree', () => {
    const { entry, movedIds } = sharedGearFromInventory(inventory, POUCH);
    expect(movedIds).toEqual([POUCH, GEM]);
    expect(entry.details.contents).toEqual([
      expect.objectContaining({ key: GEM, parentKey: null }),
    ]);
  });

  it('splits a plain stack but keeps the remainder in place', () => {
    const { entry, movedIds, partial } = sharedGearFromInventory(inventory, ROPE, 3);
    expect(partial).toBe(true);
    expect(movedIds).toEqual([]);
    expect(entry.quantity).toBe(3);
  });

  it.each([
    [CHEST, 2, 'Choose a quantity from 1 to 1'],
    [ROPE, 9, 'Choose a quantity from 1 to 8'],
    [ROPE, 0, 'Choose a quantity from 1 to 8'],
    [STONE, 1, 'Powerstone can only be moved whole.'],
    ['00000000-0000-4000-8000-0000000000ff', undefined, 'no longer in this inventory'],
  ] as const)('refuses an invalid give of %s × %s', (id, quantity, message) => {
    const attempt = () => sharedGearFromInventory(inventory, id, quantity);
    expect(attempt).toThrow(SharedGearTransferError);
    expect(attempt).toThrow(message);
  });
});

describe('taking group gear', () => {
  const { entry } = sharedGearFromInventory(inventory, CHEST);
  const ids = [
    '00000000-0000-4000-8000-000000000101',
    '00000000-0000-4000-8000-000000000102',
    '00000000-0000-4000-8000-000000000103',
  ];

  it('recreates the container tree under new ids at the chosen location', () => {
    const rows = inventoryFromSharedGear(entry, { quantity: 1, itemIds: ids, location: 'stashed' });
    expect(rows.map((r) => [r.id, r.parentId, r.name, r.worn, r.equipped])).toEqual([
      [ids[0], null, 'Travel chest', false, false],
      [ids[1], ids[0], 'Pouch', false, false],
      [ids[2], ids[1], 'Ruby', false, false],
    ]);
    expect(rows[0]).toMatchObject({
      notes: 'Iron bands',
      isContainer: true,
      externalLocation: null,
    });
    expect(
      inventoryFromSharedGear(entry, { quantity: 1, itemIds: ids, location: 'carried' })[0]?.worn,
    ).toBe(true);
  });

  it('requires one new id per item', () => {
    expect(() =>
      inventoryFromSharedGear(entry, {
        quantity: 1,
        itemIds: ids.slice(0, 2),
        location: 'carried',
      }),
    ).toThrow(SharedGearTransferError);
  });

  it('reports the remaining stock instead of taking less', () => {
    const rope = sharedGearFromInventory(inventory, ROPE).entry;
    expect(sharedGearTakeQuantity(rope, undefined)).toBe(8);
    expect(sharedGearTakeQuantity(rope, 3)).toBe(3);
    expect(() => sharedGearTakeQuantity({ ...rope, quantity: 2 }, 4)).toThrow(
      "Couldn't take 4 × Rope — only 2 remain.",
    );
    expect(() =>
      sharedGearTakeQuantity(sharedGearFromInventory(inventory, STONE).entry, 1),
    ).toThrow('Powerstone can only be taken whole.');
  });
});
