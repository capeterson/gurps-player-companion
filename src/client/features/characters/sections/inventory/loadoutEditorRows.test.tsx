// @vitest-environment node
import { expect, it } from 'vitest';
import { planLoadoutSwitch } from '../../../../../shared/domain/loadouts.ts';
import type { InventoryItemOut } from '../../../../../shared/schemas/inventory.ts';
import type { LoadoutEntry } from '../../../../../shared/schemas/loadout.ts';
import {
  applyCapture,
  editorRows,
  indexedEntries,
  instructionReview,
} from './loadoutEditorRows.ts';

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

function rowsFor(items: InventoryItemOut[], itemIds: LoadoutEntry[]) {
  const plan = planLoadoutSwitch(items, { id: 'travel', name: 'Travel', itemIds }, null, now);
  return editorRows(items, indexedEntries(itemIds), plan);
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
