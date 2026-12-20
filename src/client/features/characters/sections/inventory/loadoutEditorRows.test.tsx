// @vitest-environment node
import { expect, it } from 'vitest';
import { planLoadoutSwitch } from '../../../../../shared/domain/loadouts.ts';
import type { InventoryItemOut } from '../../../../../shared/schemas/inventory.ts';
import type { LoadoutEntry, LoadoutMode } from '../../../../../shared/schemas/loadout.ts';
import {
  applyCapture,
  editorRows,
  indexedEntries,
  instructionReview,
  quantityError,
  stackTree,
} from './loadoutEditorRows.ts';
import { withStackKeys } from './loadoutPresentation.ts';

const now = '2026-01-01T00:00:00Z';
function item(name: string, patch: Partial<InventoryItemOut> = {}): InventoryItemOut {
  return {
    id: name.toLowerCase(),
    characterId: 'hero',
    name,
    quantity: 1,
    weightLbs: 1,
    cost: 0,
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
    createdAt: now,
    updatedAt: now,
    ...patch,
  };
}

function rowsFor(rows: InventoryItemOut[], itemIds: LoadoutEntry[], mode?: LoadoutMode) {
  let created = 0;
  const items = withStackKeys(rows);
  const plan = planLoadoutSwitch(
    items,
    { id: 'travel', name: 'Travel', itemIds, mode },
    null,
    now,
    () => `created-${++created}`,
  );
  return editorRows(items, plan, indexedEntries(itemIds), new Map());
}

it('shows inherited changes in Differences even when the contents keep their own location fields', () => {
  const rows = rowsFor(
    [
      item('Pack', { isContainer: true }),
      item('Pouch', { isContainer: true, parentId: 'pack' }),
      item('Key', { parentId: 'pouch' }),
      item('Knife', { parentId: 'pouch' }),
      item('Boots'),
    ],
    [
      { itemId: 'pack', action: 'stash', location: 'Camp' },
      { itemId: 'knife', action: 'carry' },
    ],
  );
  const changed = rows.filter((row) => row.different);
  expect(changed.map(({ item }) => item.name)).toEqual(['Pack', 'Pouch', 'Key', 'Knife']);
  expect(changed.find(({ item }) => item.id === 'key')?.effect).toMatch(/Pouch.*Camp/);
  expect(changed.find(({ item }) => item.id === 'knife')?.effect).toMatch(/On the player/);
});

it('reviews conflicting stash instructions without losing unrelated directives or missing items on capture', () => {
  const entries: LoadoutEntry[] = [
    'bow',
    'missing',
    { itemId: 'tent', action: 'stash', location: 'Camp' },
    { itemId: 'coat', action: 'carry' },
    { itemId: 'sword', action: 'stash', location: 'Inn' },
  ];
  const rows = rowsFor(
    [item('Bow'), item('Tent'), item('Coat'), item('Sword', { equipped: true })],
    entries,
  );
  const review = instructionReview(rows);
  expect(review.get('sword')).toMatchObject({
    before: { action: 'stash', location: 'Inn' },
    after: { action: 'equip' },
  });
  expect(applyCapture(entries, review)).toEqual([
    'missing',
    { itemId: 'tent', action: 'stash', location: 'Camp' },
    { itemId: 'coat', action: 'carry' },
    { itemId: 'sword', action: 'equip', name: 'Sword' },
  ]);
});

it('shows remainder rows only inside their source row', () => {
  const rows = rowsFor(
    [
      item('Potion', { quantity: 2 }),
      item('Potion rest', {
        name: 'Potion',
        quantity: 10,
        worn: false,
        externalLocation: 'Inn',
        splitFromId: 'potion',
      }),
    ],
    [],
    'partial',
  );
  expect(rows).toHaveLength(1);
  expect(rows[0]).toMatchObject({ total: 12, split: '2 on you · 10 at Inn', splittable: true });
  expect(rows[0]?.different).toBe(false);
});

it('previews the units a quantity keeps on the player and where the rest goes', () => {
  const [potion] = rowsFor(
    [item('Potion', { quantity: 12 })],
    [{ itemId: 'potion', action: 'carry', quantity: 2, location: 'Inn' }],
    'partial',
  );
  expect(potion).toMatchObject({
    total: 12,
    split: null,
    effect: 'Becomes 2 on you · 10 at Inn',
    different: true,
  });
});

it('keeps a quantity and its remainder location when Equip replaces Carry', () => {
  const entries: LoadoutEntry[] = [
    { itemId: 'potion', action: 'carry', quantity: 2, location: 'Inn' },
  ];
  const rows = rowsFor([item('Potion', { quantity: 12 })], entries, 'partial');
  expect(instructionReview(rows, { action: 'carry' }).size).toBe(0);
  expect(instructionReview(rows, { action: 'equip' }).get('potion')?.after).toEqual({
    itemId: 'potion',
    name: 'Potion',
    action: 'equip',
    quantity: 2,
    location: 'Inn',
  });
  expect(instructionReview(rows, { action: 'stash' }).get('potion')?.after).toEqual({
    itemId: 'potion',
    name: 'Potion',
    action: 'stash',
  });
});

it('counts transitive remainders unless they sit behind a separate instruction', () => {
  const source = item('Coins', { quantity: 2 });
  const rest = { ...source, id: 'rest', quantity: 3, splitFromId: source.id };
  const savings = { ...rest, id: 'savings', quantity: 4, splitFromId: rest.id };
  const stacks = stackTree(withStackKeys([source, rest, savings]));
  expect(stacks.total(source.id)).toBe(9);
  expect(stacks.total(source.id, new Map([[rest.id, 'travel']]))).toBe(2);
});

it('does not aggregate containers even if a former stack relationship is recorded', () => {
  const pack = item('Pack', { quantity: 2, isContainer: true });
  const rest = { ...pack, id: 'rest', quantity: 3, splitFromId: 'pack' };
  const rows = rowsFor([pack, rest, item('Rope', { parentId: 'pack' })], [], 'partial');
  expect(rows.find(({ item }) => item.id === 'pack')).toMatchObject({
    total: 2,
    splittable: false,
  });
  expect(rows.find(({ item }) => item.id === 'rest')).toMatchObject({ total: 3 });
});

it('shows where each remainder stays when taking more from a split stack', () => {
  const source = item('Coins', { quantity: 2 });
  const rest = { ...source, splitFromId: source.id, worn: false };
  const rows = rowsFor(
    [
      source,
      { ...rest, id: 'a', quantity: 4, externalLocation: 'Inn' },
      { ...rest, id: 'b', quantity: 6, externalLocation: 'Camp' },
    ],
    [{ itemId: 'coins', action: 'carry', quantity: 5, location: 'Bank' }],
    'partial',
  );
  expect(rows).toMatchObject([
    {
      total: 12,
      split: '2 on you · 4 at Inn · 6 at Camp',
      effect: 'Becomes 5 on you · 1 at Inn · 6 at Camp',
    },
  ]);
});

it('capture leaves a matching inherited quantity live and overrides an unwanted inherited Equip', () => {
  const rows = rowsFor([item('Bow', { equipped: true }), item('Sword')], [], 'partial');
  for (const row of rows) {
    row.inherited = {
      from: 'Weapons',
      entry: { itemId: row.item.id, action: 'equip', quantity: 1 },
    };
  }
  const changes = instructionReview(rows);
  expect(changes.has('bow')).toBe(false);
  expect(changes.get('sword')?.after).toEqual({
    itemId: 'sword',
    name: 'Sword',
    action: 'unchanged',
  });
});

it('accepts blank for all, but not zero, fractional or non-decimal quantity drafts', () => {
  for (const raw of ['', ' ', '1', '1000000']) expect(quantityError(raw)).toBeNull();
  for (const raw of ['0', '-1', '0.5', '2e2', '0x10', '1000001']) {
    expect(quantityError(raw)).toMatch(/1 to 1,000,000/);
  }
});
