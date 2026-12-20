import { describe, expect, it } from 'bun:test';
import { type EquipmentSwitch, equipmentSwitch } from '../schemas/loadout.ts';
import { inventoryStackKey } from './inventoryStacks.ts';
import {
  type LoadoutInventoryItem,
  type LoadoutRef,
  applySwitchRows,
  equipmentSwitchProblem,
  isRedundantSwitch,
  loadoutDelta,
  loadoutMoveUpdates,
  nextLoadoutSortOrder,
  planLastEquippedRestore,
  planLoadoutSwitch,
  resolveLoadout,
  sortLoadouts,
} from './loadouts.ts';

const NOW = '2026-10-19T12:00:00.000Z';
const ids = {
  sword: '00000000-0000-4000-8000-000000000001',
  shield: '00000000-0000-4000-8000-000000000002',
  armor: '00000000-0000-4000-8000-000000000003',
  chest: '00000000-0000-4000-8000-000000000004',
  bow: '00000000-0000-4000-8000-000000000005',
  backpack: '00000000-0000-4000-8000-000000000006',
  rope: '00000000-0000-4000-8000-000000000007',
  arrows: '00000000-0000-4000-8000-000000000008',
  quiver: '00000000-0000-4000-8000-000000000009',
  potion: '00000000-0000-4000-8000-000000000011',
  cache: '00000000-0000-4000-8000-000000000012',
  coins: '00000000-0000-4000-8000-000000000013',
  bank: '00000000-0000-4000-8000-000000000014',
  gem: '00000000-0000-4000-8000-000000000015',
  pouch: '00000000-0000-4000-8000-000000000016',
  melee: '10000000-0000-4000-8000-000000000001',
  travel: '10000000-0000-4000-8000-000000000002',
  potions: '10000000-0000-4000-8000-000000000003',
  healing: '10000000-0000-4000-8000-000000000004',
  nested: '10000000-0000-4000-8000-000000000005',
  deleted: '10000000-0000-4000-8000-000000000006',
} as const;

let created = 0;
/** Fresh ids for remainder rows, distinct from every fixture id. */
function newId() {
  created += 1;
  return `20000000-0000-4000-8000-${String(created).padStart(12, '0')}`;
}

function item(
  id: string,
  patch: Omit<Partial<LoadoutInventoryItem>, 'name'> = {},
): LoadoutInventoryItem & { name: string } {
  return {
    id,
    name: Object.entries(ids).find(([, value]) => value === id)?.[0] ?? id,
    parentId: null,
    worn: true,
    externalLocation: null,
    equipped: false,
    quantity: 1,
    isContainer: false,
    ...patch,
  };
}

/** Rows of one stack share a name and stack key. */
function potion(id: string, patch: Omit<Partial<LoadoutInventoryItem>, 'name'> = {}) {
  return { ...item(id, { stackKey: 'potion', ...patch }), name: 'Potion' };
}

function createdIds(record: EquipmentSwitch): string[] {
  return record.changes.filter((change) => change.before === null).map((c) => c.itemId);
}

/** The first row `record` creates. */
function createdId(record: EquipmentSwitch): string {
  const [id] = createdIds(record);
  if (!id) throw new Error('expected a created row');
  return id;
}

function total(items: readonly LoadoutInventoryItem[]) {
  return items.reduce((sum, row) => sum + row.quantity, 0);
}

function inventory() {
  return [
    item(ids.sword, { equipped: true }),
    item(ids.shield, { equipped: true }),
    item(ids.armor),
    item(ids.chest, { worn: false, isContainer: true }),
    item(ids.bow, { parentId: ids.chest, worn: false }),
    item(ids.backpack, { isContainer: true }),
    item(ids.rope, { parentId: ids.backpack, worn: false }),
  ];
}

describe('planLoadoutSwitch', () => {
  it('equips loadout items, unequips the rest and keeps their locations', () => {
    const items = inventory();
    const { record, skipped } = planLoadoutSwitch(
      items,
      { id: ids.travel, name: 'Travel', itemIds: [ids.armor, ids.rope] },
      null,
      NOW,
      newId,
    );
    expect(equipmentSwitch.parse(record)).toEqual(record);
    const after = applySwitchRows(items, record);
    expect(after.filter((row) => row.equipped).map((row) => row.id)).toEqual([ids.armor, ids.rope]);
    // The rope stays inside the carried backpack; the sword stays carried.
    expect(after.find((row) => row.id === ids.rope)?.parentId).toBe(ids.backpack);
    expect(after.find((row) => row.id === ids.sword)).toMatchObject({
      worn: true,
      equipped: false,
    });
    expect(skipped).toEqual([]);
    expect(record).toMatchObject({
      kind: 'loadout',
      activeLoadoutId: ids.travel,
      previousActiveLoadoutId: null,
      previousEquippedIds: [ids.sword, ids.shield],
    });
    expect(equipmentSwitchProblem(items, record)).toBeNull();
  });

  it('moves a stashed item alone to the root of On the player', () => {
    const items = inventory();
    const { record } = planLoadoutSwitch(
      items,
      { id: ids.melee, name: 'Melee', itemIds: [ids.bow] },
      null,
      NOW,
      newId,
    );
    const bow = applySwitchRows(items, record).find((row) => row.id === ids.bow);
    expect(bow).toMatchObject({
      parentId: null,
      worn: true,
      externalLocation: null,
      equipped: true,
    });
    const chest = applySwitchRows(items, record).find((row) => row.id === ids.chest);
    expect(chest).toMatchObject({ worn: false, parentId: null });
  });

  it('brings a container in with its contents rather than pulling contents out', () => {
    const items = [
      item(ids.chest, { worn: false, isContainer: true, externalLocation: 'Inn room' }),
      item(ids.bow, { parentId: ids.chest, worn: false }),
    ];
    const { record } = planLoadoutSwitch(
      items,
      { id: ids.melee, name: 'Melee', itemIds: [ids.bow, ids.chest] },
      null,
      NOW,
      newId,
    );
    const after = applySwitchRows(items, record);
    expect(after.find((row) => row.id === ids.chest)).toMatchObject({
      parentId: null,
      worn: true,
      externalLocation: null,
      equipped: true,
    });
    expect(after.find((row) => row.id === ids.bow)).toMatchObject({
      parentId: ids.chest,
      equipped: true,
    });
  });

  it('distinguishes deleted IDs from items with no quantity', () => {
    const items = [item(ids.arrows, { quantity: 0 }), item(ids.sword)];
    const { record, skipped, missingIds } = planLoadoutSwitch(
      items,
      { id: ids.melee, name: 'Melee', itemIds: [ids.arrows, ids.sword, ids.quiver] },
      null,
      NOW,
      newId,
    );
    expect(skipped).toEqual([{ itemId: ids.arrows, reason: 'quantity' }]);
    expect(missingIds).toEqual([ids.quiver]);
    expect(
      applySwitchRows(items, record)
        .filter((row) => row.equipped)
        .map((row) => row.id),
    ).toEqual([ids.sword]);
  });

  it('stashes a partial pack, extracting only explicit carry and equip exceptions', () => {
    const items = [
      item(ids.arrows, { parentId: ids.quiver, worn: false }),
      item(ids.quiver, { parentId: ids.backpack, worn: false, isContainer: true }),
      item(ids.bow, { parentId: ids.backpack, worn: false }),
      item(ids.rope, { parentId: ids.backpack, worn: false, equipped: true }),
      item(ids.backpack, { equipped: true, isContainer: true }),
      item(ids.sword, { equipped: true }),
    ];
    const loadout = {
      id: ids.travel,
      name: 'Drop pack',
      mode: 'partial',
      itemIds: [
        ids.bow,
        { itemId: ids.arrows, action: 'carry' },
        { itemId: ids.quiver, action: 'carry' },
        { itemId: ids.backpack, action: 'stash', location: 'Camp' },
      ],
    } as const;
    const { record } = planLoadoutSwitch(items, loadout, null, NOW, newId);
    expect(equipmentSwitchProblem(items, record)).toBeNull();
    const after = applySwitchRows(items, record);
    expect(after).toMatchObject([
      { parentId: ids.quiver },
      { parentId: null, worn: true, equipped: false },
      { parentId: null, worn: true, equipped: true },
      { parentId: ids.backpack, equipped: false },
      { parentId: null, worn: false, equipped: false, externalLocation: 'Camp' },
      { equipped: true },
    ]);
    expect(loadoutDelta(after, loadout).exact).toBe(true);
    const undo = planLastEquippedRestore(after, record, NOW, false, newId);
    expect(undo.conflicts).toEqual([]);
    expect(undo.retrievals).toEqual([]);
    expect(applySwitchRows(after, undo.record)).toEqual(items);
  });

  it('keeps compatible nesting, splits different named stashes and warns on inherited retrieval', () => {
    const items = [
      item(ids.chest, { isContainer: true, worn: false, externalLocation: 'Inn' }),
      item(ids.backpack, { parentId: ids.chest, isContainer: true, worn: false }),
      item(ids.rope, { parentId: ids.backpack, worn: false }),
      item(ids.sword, { parentId: ids.backpack, worn: false }),
      item(ids.shield, { parentId: ids.backpack, worn: false }),
    ];
    const loadout = {
      id: ids.travel,
      name: 'Travel',
      itemIds: [
        { itemId: ids.shield, action: 'stash', location: 'Stable' },
        { itemId: ids.backpack, action: 'stash', location: 'Stable' },
        { itemId: ids.rope, action: 'stash', location: 'Inn' },
        { itemId: ids.sword, action: 'carry' },
      ],
    } as const;
    const plan = planLoadoutSwitch(items, loadout, null, NOW, newId);
    expect(plan.retrievals).toEqual([{ itemId: ids.sword, location: 'Inn' }]);
    const after = applySwitchRows(items, plan.record);
    expect(after).toMatchObject([
      { externalLocation: 'Inn' },
      { parentId: null, worn: false, externalLocation: 'Stable' },
      { parentId: null, worn: false, externalLocation: 'Inn' },
      { parentId: null, worn: true, equipped: false, externalLocation: null },
      { parentId: ids.backpack, externalLocation: null },
    ]);
    expect(loadoutDelta(after, loadout).exact).toBe(true);
    expect(
      applySwitchRows(after, planLastEquippedRestore(after, plan.record, NOW, false, newId).record),
    ).toEqual(items);
  });

  it('allows explicit unchanged in complete mode while unequipping unspecified gear', () => {
    const items = inventory();
    const loadout = {
      id: ids.melee,
      name: 'Melee',
      itemIds: [
        { itemId: ids.sword, action: 'unchanged' },
        { itemId: ids.bow, action: 'carry' },
      ],
    } as const;
    const after = applySwitchRows(
      items,
      planLoadoutSwitch(items, loadout, null, NOW, newId).record,
    );
    expect(after.filter((row) => row.equipped).map((row) => row.id)).toEqual([ids.sword]);
    expect(after.find((row) => row.id === ids.bow)).toMatchObject({
      parentId: null,
      worn: true,
      equipped: false,
    });
    expect(loadoutDelta(after, loadout).exact).toBe(true);
  });

  it('leaves exhausted items and inaccessible contents in place and marks the loadout incomplete', () => {
    const items = [
      item(ids.chest, { isContainer: true, worn: false, quantity: 0, externalLocation: 'Inn' }),
      item(ids.bow, { parentId: ids.chest, worn: false }),
      item(ids.arrows, { worn: false, quantity: 0, externalLocation: 'Inn' }),
      item(ids.rope, { quantity: 0 }),
    ];
    const loadout = {
      id: ids.travel,
      name: 'Travel',
      itemIds: [
        ids.bow,
        { itemId: ids.arrows, action: 'carry' },
        { itemId: ids.rope, action: 'stash' },
      ],
    } as const;
    const plan = planLoadoutSwitch(items, loadout, null, NOW, newId);
    expect(plan.skipped).toEqual([
      { itemId: ids.bow, reason: 'unavailable' },
      { itemId: ids.arrows, reason: 'quantity' },
      { itemId: ids.rope, reason: 'quantity' },
    ]);
    expect(plan.record.changes).toEqual([]);
    expect(plan.retrievals).toEqual([]);
    const delta = loadoutDelta(items, loadout);
    expect(delta.exact).toBe(false);
    expect(delta.different).toEqual(items.slice(1));
  });

  it('protects a useful switch only for an already-active no-op', () => {
    const items = inventory();
    const loadout = { id: ids.melee, name: 'Melee', itemIds: [ids.sword] };
    const first = planLoadoutSwitch(items, loadout, null, NOW, newId);
    const after = applySwitchRows(items, first.record);
    const repeat = planLoadoutSwitch(after, loadout, first.record, NOW, newId);
    expect(isRedundantSwitch(repeat, first.record)).toBe(true);
    const different = planLoadoutSwitch(
      after,
      { ...loadout, id: ids.travel },
      first.record,
      NOW,
      newId,
    );
    expect(isRedundantSwitch(different, first.record)).toBe(false);
    const repaired = planLoadoutSwitch(items, loadout, first.record, NOW, newId);
    expect(isRedundantSwitch(repaired, first.record)).toBe(false);
  });

  it('remembers the previously active loadout', () => {
    const items = inventory();
    const first = planLoadoutSwitch(
      items,
      { id: ids.melee, name: 'Melee', itemIds: [ids.sword] },
      null,
      NOW,
      newId,
    );
    const second = planLoadoutSwitch(
      applySwitchRows(items, first.record),
      { id: ids.travel, name: 'Travel', itemIds: [ids.rope] },
      first.record,
      NOW,
      newId,
    );
    expect(second.record).toMatchObject({
      activeLoadoutId: ids.travel,
      activeLoadoutName: 'Travel',
      previousActiveLoadoutId: ids.melee,
      previousActiveLoadoutName: 'Melee',
    });
  });
});

describe('planLastEquippedRestore', () => {
  it('returns moved items and the equipped set, and toggles back on a second restore', () => {
    const items = inventory();
    const equip = planLoadoutSwitch(
      items,
      { id: ids.melee, name: 'Melee', itemIds: [ids.bow] },
      null,
      NOW,
      newId,
    );
    const switched = applySwitchRows(items, equip.record);
    const restore = planLastEquippedRestore(switched, equip.record, NOW, false, newId);
    const restored = applySwitchRows(switched, restore.record);
    expect(restored).toEqual(items);
    expect(restore.record).toMatchObject({
      kind: 'restore',
      activeLoadoutId: null,
      previousActiveLoadoutId: ids.melee,
    });
    expect(equipmentSwitchProblem(switched, restore.record)).toBeNull();
    const again = planLastEquippedRestore(restored, restore.record, NOW, false, newId);
    expect(applySwitchRows(restored, again.record)).toEqual(switched);
    expect(again.record.activeLoadoutId).toBe(ids.melee);
  });

  it('keeps an item in place when its recorded container is gone', () => {
    const items = inventory();
    const equip = planLoadoutSwitch(
      items,
      { id: ids.melee, name: 'Melee', itemIds: [ids.bow] },
      null,
      NOW,
      newId,
    );
    const switched = applySwitchRows(items, equip.record).filter((row) => row.id !== ids.chest);
    const restore = planLastEquippedRestore(switched, equip.record, NOW, false, newId);
    expect(restore.unrestored).toEqual([ids.bow]);
    expect(
      applySwitchRows(switched, restore.record).find((row) => row.id === ids.bow),
    ).toMatchObject({
      parentId: null,
      worn: true,
      equipped: false,
    });
  });

  it('refuses a restore that would put a container inside its own contents', () => {
    const items = [
      item(ids.chest, { worn: false, isContainer: true }),
      item(ids.backpack, { parentId: ids.chest, worn: false, isContainer: true }),
    ];
    const equip = planLoadoutSwitch(
      items,
      { id: ids.melee, name: 'Melee', itemIds: [ids.backpack] },
      null,
      NOW,
      newId,
    );
    // The player later packs the chest inside the backpack it once held.
    const reorganized = applySwitchRows(items, equip.record).map((row) =>
      row.id === ids.chest ? { ...row, parentId: ids.backpack } : row,
    );
    const restore = planLastEquippedRestore(reorganized, equip.record, NOW, false, newId);
    expect(restore.unrestored).toEqual([ids.backpack]);
    expect(equipmentSwitchProblem(reorganized, restore.record)).toBeNull();
  });

  it('brings a previously equipped item back on the player after it was stashed', () => {
    const items = [item(ids.sword, { equipped: true }), item(ids.armor)];
    const equip = planLoadoutSwitch(
      items,
      { id: ids.melee, name: 'Melee', itemIds: [ids.armor] },
      null,
      NOW,
      newId,
    );
    const stashed = applySwitchRows(items, equip.record).map((row) =>
      row.id === ids.sword ? { ...row, worn: false } : row,
    );
    const restore = planLastEquippedRestore(stashed, equip.record, NOW, false, newId);
    expect(
      applySwitchRows(stashed, restore.record).find((row) => row.id === ids.sword),
    ).toMatchObject({
      worn: true,
      equipped: true,
    });
  });

  it('offers to preserve manually changed equipment, including rows outside the switch', () => {
    const items = inventory();
    const { record } = planLoadoutSwitch(
      items,
      { id: ids.travel, name: 'Travel', itemIds: [ids.sword, ids.bow] },
      null,
      NOW,
      newId,
    );
    const manual = applySwitchRows(items, record).map((row) => {
      if (row.id === ids.sword) return { ...row, equipped: false };
      if (row.id === ids.armor) return { ...row, equipped: true };
      if (row.id === ids.bow)
        return { ...row, equipped: false, parentId: ids.backpack, worn: false };
      return row;
    });
    const full = planLastEquippedRestore(manual, record, NOW, false, newId);
    expect(full.conflicts).toEqual([ids.sword, ids.armor, ids.bow]);
    expect(applySwitchRows(manual, full.record)).toEqual(items);
    const kept = planLastEquippedRestore(manual, record, NOW, true, newId);
    expect(kept.conflicts).toEqual(full.conflicts);
    expect(kept.record.previousEquippedIds).toEqual([ids.armor]);
    expect(kept.record.changes.map((change) => change.itemId)).toEqual([ids.shield]);
    expect(equipmentSwitchProblem(manual, kept.record)).toBeNull();
  });

  it('does not send manually equipped contents back into a stash when preserving edits', () => {
    const items = inventory();
    const { record } = planLoadoutSwitch(
      items,
      {
        id: ids.travel,
        name: 'Travel',
        mode: 'partial',
        itemIds: [{ itemId: ids.chest, action: 'carry' }],
      },
      null,
      NOW,
      newId,
    );
    const manual = applySwitchRows(items, record).map((row) =>
      row.id === ids.bow ? { ...row, equipped: true } : row,
    );
    const keep = planLastEquippedRestore(manual, record, NOW, true, newId);
    expect(keep.conflicts).toEqual([ids.bow]);
    expect(applySwitchRows(manual, keep.record)).toEqual(manual);
    const full = planLastEquippedRestore(manual, record, NOW, false, newId);
    expect(applySwitchRows(manual, full.record)).toEqual(items);
  });

  it('warns for manually stashed containers even when their child did not move directly', () => {
    const items = [
      item(ids.backpack, { isContainer: true }),
      item(ids.bow, { parentId: ids.backpack, worn: false, equipped: true }),
    ];
    const { record } = planLoadoutSwitch(
      items,
      { id: ids.melee, name: 'Melee', itemIds: [] },
      null,
      NOW,
      newId,
    );
    const manual = applySwitchRows(items, record).map((row) =>
      row.id === ids.backpack ? { ...row, worn: false, externalLocation: 'Inn' } : row,
    );
    const full = planLastEquippedRestore(manual, record, NOW, false, newId);
    expect(full.conflicts).toEqual([ids.bow]);
    expect(full.retrievals).toEqual([{ itemId: ids.bow, location: 'Inn' }]);
    expect(equipmentSwitchProblem(manual, full.record)).toBeNull();
    const keep = planLastEquippedRestore(manual, record, NOW, true, newId);
    expect(keep.retrievals).toEqual([]);
    expect(applySwitchRows(manual, keep.record)).toEqual(manual);
  });

  it('keeps current gear when preserving an incomplete previous equipped set', () => {
    const items = [item(ids.sword, { equipped: true }), item(ids.bow)];
    const { record } = planLoadoutSwitch(
      items,
      { id: ids.travel, name: 'Travel', itemIds: [ids.bow] },
      null,
      NOW,
      newId,
    );
    const remaining = applySwitchRows(items, record).filter((row) => row.id !== ids.sword);
    const restore = planLastEquippedRestore(remaining, record, NOW, true, newId);
    expect(restore.missingIds).toEqual([ids.sword]);
    expect(restore.skipped).toEqual([]);
    expect(applySwitchRows(remaining, restore.record)).toEqual(remaining);
  });

  it('does not retrieve a previously equipped item exhausted since the switch', () => {
    const items = [item(ids.sword, { equipped: true })];
    const { record } = planLoadoutSwitch(
      items,
      {
        id: ids.travel,
        name: 'Travel',
        itemIds: [{ itemId: ids.sword, action: 'stash', location: 'Camp' }],
      },
      null,
      NOW,
      newId,
    );
    const empty = applySwitchRows(items, record).map((row) => ({ ...row, quantity: 0 }));
    const restore = planLastEquippedRestore(empty, record, NOW, true, newId);
    expect(restore.skipped).toEqual([{ itemId: ids.sword, reason: 'quantity' }]);
    expect(restore.conflicts).toEqual([]);
    expect(applySwitchRows(empty, restore.record)).toEqual(empty);
  });
});

describe('equipmentSwitchProblem', () => {
  it('refuses a stale switch planned against another inventory', () => {
    const items = inventory();
    const { record } = planLoadoutSwitch(
      items,
      { id: ids.melee, name: 'Melee', itemIds: [ids.bow] },
      null,
      NOW,
      newId,
    );
    const changed = items.map((row) =>
      row.id === ids.bow ? { ...row, quantity: 1, worn: true } : row,
    );
    expect(equipmentSwitchProblem(changed, record)).toContain('changed on another device');
    const extraEquip = items.map((row) =>
      row.id === ids.armor ? { ...row, equipped: true } : row,
    );
    expect(equipmentSwitchProblem(extraEquip, record)).toContain('changed on another device');
  });

  it('refuses equipping off the player, foreign parents and cycles', () => {
    const items = inventory();
    const base = {
      kind: 'loadout' as const,
      activeLoadoutId: ids.melee,
      activeLoadoutName: 'Melee',
      previousActiveLoadoutId: null,
      previousActiveLoadoutName: null,
      switchedAt: NOW,
      previousEquippedIds: [ids.sword, ids.shield],
    };
    const before = { equipped: false, worn: false, parentId: ids.chest, externalLocation: null };
    expect(
      equipmentSwitchProblem(items, {
        ...base,
        changes: [{ itemId: ids.bow, before, after: { ...before, equipped: true } }],
      }),
    ).toBe('Equipped items must be on the player');
    expect(
      equipmentSwitchProblem(items, {
        ...base,
        changes: [{ itemId: ids.bow, before, after: { ...before, parentId: ids.quiver } }],
      }),
    ).toContain('not on this character');
    expect(
      equipmentSwitchProblem(items, {
        ...base,
        changes: [{ itemId: ids.bow, before, after: { ...before, parentId: ids.sword } }],
      }),
    ).toContain('not a container');
    const chestBefore = { equipped: false, worn: false, parentId: null, externalLocation: null };
    expect(
      equipmentSwitchProblem(
        [...items, item(ids.quiver, { parentId: ids.chest, worn: false, isContainer: true })],
        {
          ...base,
          changes: [
            {
              itemId: ids.chest,
              before: chestBefore,
              after: { ...chestBefore, parentId: ids.quiver },
            },
          ],
        },
      ),
    ).toContain('cycle');
  });
});

describe('loadoutDelta', () => {
  it('reports extra and missing equipment', () => {
    const items = inventory();
    expect(loadoutDelta(items, { itemIds: [ids.sword, ids.shield] }).exact).toBe(true);
    const delta = loadoutDelta(items, { itemIds: [ids.sword, ids.armor, ids.quiver] });
    expect(delta.exact).toBe(false);
    expect(delta.extraEquipped.map((row) => row.name)).toEqual(['shield']);
    expect(delta.missing.map((row) => row.name)).toEqual(['armor']);
    expect(delta.missingIds).toEqual([ids.quiver]);
  });

  it('checks inherited stash labels, carry status and missing references even in partial mode', () => {
    const items = inventory();
    const loadout = {
      mode: 'partial',
      itemIds: [
        { itemId: ids.bow, action: 'stash', location: 'Inn' },
        { itemId: ids.sword, action: 'carry' },
        { itemId: ids.rope, action: 'carry' },
      ],
    } as const;
    const delta = loadoutDelta(items, loadout);
    expect(delta.extraEquipped.map((row) => row.id)).toEqual([ids.sword]);
    expect(delta.different.map((row) => row.id)).toEqual([ids.bow]);
    const matching = items.map((row) => {
      if (row.id === ids.chest) return { ...row, externalLocation: 'Inn' };
      if (row.id === ids.sword) return { ...row, equipped: false };
      return row;
    });
    expect(loadoutDelta(matching, loadout).exact).toBe(true);
    const missing = loadoutDelta(matching, {
      ...loadout,
      itemIds: [...loadout.itemIds, ids.quiver],
    });
    expect(missing.exact).toBe(false);
    expect(missing.missingIds).toEqual([ids.quiver]);
  });
});

describe('loadout ordering', () => {
  const alpha = { id: 'a', name: 'Alpha', sortOrder: 0 };
  const beta = { id: 'b', name: 'Beta', sortOrder: 1 };
  const gamma = { id: 'c', name: 'Gamma', sortOrder: 2 };
  const list = [alpha, beta, gamma];

  it('sorts by order, then name', () => {
    expect(sortLoadouts([gamma, { ...beta, sortOrder: 0 }, alpha]).map((l) => l.id)).toEqual([
      'a',
      'b',
      'c',
    ]);
    expect(nextLoadoutSortOrder(list)).toBe(3);
    expect(nextLoadoutSortOrder([])).toBe(0);
  });

  it('moves one loadout to the midpoint of its new neighbours', () => {
    expect(loadoutMoveUpdates(list, 2, 0)).toEqual([{ id: 'c', sortOrder: -1 }]);
    expect(loadoutMoveUpdates(list, 0, 1)).toEqual([{ id: 'a', sortOrder: 1.5 }]);
    expect(loadoutMoveUpdates(list, 0, 2)).toEqual([{ id: 'a', sortOrder: 3 }]);
    expect(loadoutMoveUpdates(list, 1, 1)).toEqual([]);
  });

  it('renumbers the list when the gap is exhausted', () => {
    const tight = [
      { id: 'a', name: 'A', sortOrder: 0 },
      { id: 'b', name: 'B', sortOrder: 1e-7 },
      { id: 'c', name: 'C', sortOrder: 2e-7 },
    ];
    expect(loadoutMoveUpdates(tight, 2, 1)).toEqual([
      { id: 'c', sortOrder: 1 },
      { id: 'b', sortOrder: 2 },
    ]);
  });
});

describe('quantity instructions', () => {
  const carry = (quantity: number): LoadoutRef => ({
    id: ids.potions,
    name: 'Potions',
    mode: 'partial',
    itemIds: [{ itemId: ids.potion, action: 'carry', quantity }],
  });

  it('takes 2 of 10 from a stash and leaves the rest there', () => {
    const source = potion(ids.potion, { worn: false, externalLocation: 'Inn', quantity: 10 });
    const items = [source];
    const plan = planLoadoutSwitch(items, carry(2), null, NOW, newId);
    expect(equipmentSwitch.parse(plan.record)).toEqual(plan.record);
    expect(equipmentSwitchProblem(items, plan.record)).toBeNull();
    expect(plan.retrievals).toEqual([{ itemId: ids.potion, location: 'Inn' }]);
    expect(plan.shortfalls).toEqual([]);
    const after = applySwitchRows(items, plan.record);
    const rest = createdId(plan.record);
    expect(after).toEqual([
      { ...source, worn: true, externalLocation: null, quantity: 2 },
      { ...source, id: rest, splitFromId: ids.potion, quantity: 8 },
    ]);
    expect(loadoutDelta(items, carry(2)).different).toEqual(items);
    expect(loadoutDelta(after, carry(2)).exact).toBe(true);
    expect(loadoutDelta(after, carry(3)).exact).toBe(false);
  });

  it('keeps carried coins at 20, sending the surplus to the named stash and reusing it', () => {
    const coins = { ...item(ids.coins, { quantity: 200, stackKey: 'coin' }), name: 'Coins' };
    const loadout: LoadoutRef = {
      id: ids.travel,
      name: 'Travel',
      mode: 'partial',
      itemIds: [{ itemId: ids.coins, action: 'carry', quantity: 20, location: 'Bank' }],
    };
    const first = planLoadoutSwitch([coins], loadout, null, NOW, newId);
    expect(first.retrievals).toEqual([]);
    const bank = createdId(first.record);
    const after = applySwitchRows([coins], first.record);
    expect(after).toEqual([
      { ...coins, quantity: 20 },
      {
        ...coins,
        id: bank,
        splitFromId: ids.coins,
        worn: false,
        externalLocation: 'Bank',
        quantity: 180,
      },
    ]);
    // Loot picked up since then joins the existing remainder, not a new one.
    const looted = after.map((row) => (row.id === ids.coins ? { ...row, quantity: 50 } : row));
    const second = planLoadoutSwitch(looted, loadout, first.record, NOW, newId);
    expect(createdIds(second.record)).toEqual([]);
    expect(equipmentSwitchProblem(looted, second.record)).toBeNull();
    expect(applySwitchRows(looted, second.record).map((row) => row.quantity)).toEqual([20, 210]);
  });

  it('recombines the whole stack for a carry without quantity and splits it back on restore', () => {
    const coins = { ...item(ids.coins, { quantity: 20, stackKey: 'coin' }), name: 'Coins' };
    const bank = {
      ...coins,
      id: ids.bank,
      splitFromId: ids.coins,
      worn: false,
      externalLocation: 'Bank',
      quantity: 180,
    };
    const sword = item(ids.sword);
    const split = [coins, bank, sword];
    const allCoins: LoadoutRef = {
      id: ids.travel,
      name: 'Travel',
      mode: 'partial',
      itemIds: [{ itemId: ids.coins, action: 'carry' }],
    };
    expect(loadoutDelta(split, allCoins).different).toEqual([coins]);
    const equip = planLoadoutSwitch(split, allCoins, null, NOW, newId);
    expect(equip.retrievals).toEqual([{ itemId: ids.coins, location: 'Bank' }]);
    expect(equipmentSwitchProblem(split, equip.record)).toBeNull();
    const whole = applySwitchRows(split, equip.record);
    expect(whole).toEqual([{ ...coins, quantity: 200 }, sword]);
    expect(loadoutDelta(whole, allCoins).exact).toBe(true);

    const restore = planLastEquippedRestore(whole, equip.record, NOW, false, newId);
    expect(equipmentSwitchProblem(whole, restore.record)).toBeNull();
    const recreated = createdId(restore.record);
    expect(recreated).not.toBe(ids.bank);
    expect(applySwitchRows(whole, restore.record)).toEqual([
      coins,
      sword,
      { ...bank, id: recreated },
    ]);

    // A partial loadout that doesn't mention the coins leaves both rows alone.
    const swordSwitch = planLoadoutSwitch(
      split,
      { id: ids.melee, name: 'Melee', mode: 'partial', itemIds: [ids.sword] },
      null,
      NOW,
      newId,
    );
    expect(swordSwitch.record.changes.map((change) => change.itemId)).toEqual([ids.sword]);
  });

  it('pulls units from off-player places in order without moving units between them', () => {
    const items = [
      potion(ids.potion, { worn: false, externalLocation: 'Inn', quantity: 3 }),
      potion(ids.cache, {
        worn: false,
        externalLocation: 'Camp',
        quantity: 5,
        splitFromId: ids.potion,
      }),
    ];
    const both = planLoadoutSwitch(items, carry(6), null, NOW, newId);
    expect(createdIds(both.record)).toEqual([]);
    expect(both.retrievals).toEqual([
      { itemId: ids.potion, location: 'Inn' },
      { itemId: ids.potion, location: 'Camp' },
    ]);
    expect(applySwitchRows(items, both.record)).toMatchObject([
      { worn: true, externalLocation: null, quantity: 6 },
      { worn: false, externalLocation: 'Camp', quantity: 2 },
    ]);
    // The source's own place comes first; its leftover stays at the Inn.
    const one = planLoadoutSwitch(items, carry(2), null, NOW, newId);
    expect(one.retrievals).toEqual([{ itemId: ids.potion, location: 'Inn' }]);
    const after = applySwitchRows(items, one.record);
    expect(after).toMatchObject([
      { worn: true, externalLocation: null, quantity: 2 },
      { id: ids.cache, externalLocation: 'Camp', quantity: 5 },
      { id: createdIds(one.record)[0], externalLocation: 'Inn', quantity: 1 },
    ]);
    expect(total(after)).toBe(total(items));
    expect(equipmentSwitchProblem(items, one.record)).toBeNull();
  });

  it('merges the whole stack when the quantity covers it and reports a shortfall', () => {
    const source = potion(ids.potion, { quantity: 2 });
    const items = [
      source,
      potion(ids.cache, {
        worn: false,
        externalLocation: 'Inn',
        quantity: 8,
        splitFromId: ids.potion,
      }),
    ];
    for (const wanted of [10, 15]) {
      const plan = planLoadoutSwitch(items, carry(wanted), null, NOW, newId);
      expect(plan.shortfalls).toEqual(
        wanted > 10 ? [{ itemId: ids.potion, wanted, available: 10 }] : [],
      );
      expect(plan.record.changes).toEqual([
        {
          itemId: ids.potion,
          before: {
            equipped: false,
            worn: true,
            parentId: null,
            externalLocation: null,
            quantity: 2,
          },
          after: {
            equipped: false,
            worn: true,
            parentId: null,
            externalLocation: null,
            quantity: 10,
          },
        },
        {
          itemId: ids.cache,
          before: {
            equipped: false,
            worn: false,
            parentId: null,
            externalLocation: 'Inn',
            quantity: 8,
          },
          after: null,
          sourceId: ids.potion,
        },
      ]);
      expect(plan.retrievals).toEqual([{ itemId: ids.potion, location: 'Inn' }]);
      expect(equipmentSwitchProblem(items, plan.record)).toBeNull();
      expect(applySwitchRows(items, plan.record)).toEqual([{ ...source, quantity: 10 }]);
    }
  });

  it('moves a powerstone or a container as a whole', () => {
    const gem = {
      ...item(ids.gem, { worn: false, externalLocation: 'Inn', quantity: 3 }),
      stackKey: inventoryStackKey({
        name: 'Powerstone',
        weightLbs: 0,
        cost: 100,
        notes: null,
        libraryItemId: null,
        isContainer: false,
        isArmor: false,
        armor: null,
        weaponData: null,
        magicItemData: null,
        enchantments: [],
        hideawayCapacityLbs: 0,
        weightReductionPercent: 0,
        pricingResolution: null,
        powerstoneData: { energy: 5 },
      }),
    };
    const items = [
      gem,
      item(ids.pouch, {
        worn: false,
        externalLocation: 'Inn',
        quantity: 3,
        isContainer: true,
        // Even with a stale stack key, a container never splits.
        stackKey: 'pouch',
      }),
      item(ids.rope, { parentId: ids.pouch, worn: false }),
    ];
    const plan = planLoadoutSwitch(
      items,
      {
        id: ids.travel,
        name: 'Travel',
        mode: 'partial',
        itemIds: [
          { itemId: ids.gem, action: 'carry', quantity: 1 },
          { itemId: ids.pouch, action: 'carry', quantity: 1 },
        ],
      },
      null,
      NOW,
      newId,
    );
    expect(plan.unsplittable).toEqual([ids.gem, ids.pouch]);
    expect(createdIds(plan.record)).toEqual([]);
    expect(applySwitchRows(items, plan.record)).toMatchObject([
      { worn: true, externalLocation: null, quantity: 3 },
      { worn: true, externalLocation: null, quantity: 3 },
      { parentId: ids.pouch },
    ]);
  });

  it('leaves units at their stash when their container comes onto the player', () => {
    const pack = item(ids.backpack, { isContainer: true, worn: false, externalLocation: 'Inn' });
    const source = potion(ids.potion, { parentId: ids.backpack, worn: false, quantity: 10 });
    const items = [pack, source];
    const plan = planLoadoutSwitch(
      items,
      {
        id: ids.travel,
        name: 'Travel',
        mode: 'partial',
        itemIds: [
          { itemId: ids.backpack, action: 'carry' },
          { itemId: ids.potion, action: 'carry', quantity: 2, location: 'Bank' },
        ],
      },
      null,
      NOW,
      newId,
    );
    expect(equipmentSwitchProblem(items, plan.record)).toBeNull();
    expect(plan.retrievals).toEqual([
      { itemId: ids.backpack, location: 'Inn' },
      { itemId: ids.potion, location: 'Inn' },
    ]);
    // Two potions travel in the pack; the other eight stay at the Inn, not the Bank.
    expect(applySwitchRows(items, plan.record)).toEqual([
      { ...pack, worn: true, externalLocation: null },
      { ...source, quantity: 2 },
      {
        ...source,
        id: createdId(plan.record),
        splitFromId: ids.potion,
        parentId: null,
        externalLocation: 'Inn',
        quantity: 8,
      },
    ]);
  });

  it('sends surplus to its own stash when its container is stashed elsewhere', () => {
    const pack = item(ids.backpack, { isContainer: true });
    const source = potion(ids.potion, { parentId: ids.backpack, worn: false, quantity: 10 });
    const items = [pack, source];
    const plan = planLoadoutSwitch(
      items,
      {
        id: ids.travel,
        name: 'Travel',
        mode: 'partial',
        itemIds: [
          { itemId: ids.backpack, action: 'stash', location: 'Camp' },
          { itemId: ids.potion, action: 'carry', quantity: 2, location: 'Bank' },
        ],
      },
      null,
      NOW,
      newId,
    );
    expect(equipmentSwitchProblem(items, plan.record)).toBeNull();
    expect(plan.retrievals).toEqual([]);
    expect(applySwitchRows(items, plan.record)).toEqual([
      { ...pack, worn: false, externalLocation: 'Camp' },
      { ...source, parentId: null, worn: true, quantity: 2 },
      {
        ...source,
        id: createdId(plan.record),
        splitFromId: ids.potion,
        parentId: null,
        externalLocation: 'Bank',
        quantity: 8,
      },
    ]);
  });

  it('never puts more than the quantity maximum in one row', () => {
    const max = 1_000_000;
    const coins = { ...item(ids.coins, { quantity: 600_000, stackKey: 'coin' }), name: 'Coins' };
    const bank = {
      ...coins,
      id: ids.bank,
      splitFromId: ids.coins,
      worn: false,
      externalLocation: 'Bank',
      quantity: 400_000,
    };
    const all: LoadoutRef = {
      id: ids.travel,
      name: 'Travel',
      mode: 'partial',
      itemIds: [{ itemId: ids.coins, action: 'carry' }],
    };
    // Exactly the maximum recombines into one row.
    const exact = planLoadoutSwitch([coins, bank], all, null, NOW, newId);
    expect(applySwitchRows([coins, bank], exact.record)).toEqual([{ ...coins, quantity: max }]);

    // Above it, the overflow stays behind in the remainder.
    const richer = [coins, { ...bank, quantity: 600_000 }];
    const over = planLoadoutSwitch(richer, all, null, NOW, newId);
    expect(over.shortfalls).toEqual([]);
    expect(equipmentSwitchProblem(richer, over.record)).toBeNull();
    const carried = applySwitchRows(richer, over.record);
    expect(carried.map((row) => row.quantity)).toEqual([max, 200_000]);
    expect(loadoutDelta(carried, all).exact).toBe(true);

    // Surplus deposited into a nearly full remainder overflows into a new one.
    const full = [
      { ...coins, quantity: max },
      { ...bank, quantity: max - 1 },
    ];
    const deposit = planLoadoutSwitch(
      full,
      {
        ...all,
        itemIds: [{ itemId: ids.coins, action: 'carry', quantity: 1, location: 'Bank' }],
      },
      null,
      NOW,
      newId,
    );
    expect(deposit.shortfalls).toEqual([]);
    expect(equipmentSwitchProblem(full, deposit.record)).toBeNull();
    const deposited = applySwitchRows(full, deposit.record);
    expect(deposited.map((row) => [row.externalLocation, row.quantity])).toEqual([
      [null, 1],
      ['Bank', max],
      ['Bank', max - 2],
    ]);
    expect(total(deposited)).toBe(total(full));
  });

  it('leaves leftovers at the original named stash when their container moves', () => {
    const pack = item(ids.backpack, { isContainer: true, worn: false, externalLocation: 'Inn' });
    const source = potion(ids.potion, { parentId: ids.backpack, worn: false, quantity: 10 });
    const items = [pack, source];
    const plan = planLoadoutSwitch(
      items,
      {
        id: ids.travel,
        name: 'Travel',
        mode: 'partial',
        itemIds: [
          { itemId: ids.backpack, action: 'stash', location: 'Bank' },
          { itemId: ids.potion, action: 'carry', quantity: 2 },
        ],
      },
      null,
      NOW,
      newId,
    );
    expect(equipmentSwitchProblem(items, plan.record)).toBeNull();
    expect(applySwitchRows(items, plan.record)).toMatchObject([
      { externalLocation: 'Bank' },
      { quantity: 2, worn: true, parentId: null },
      { quantity: 8, parentId: null, worn: false, externalLocation: 'Inn' },
    ]);
  });

  it('recombines compatible descendants but stops at independent instructions', () => {
    const source = potion(ids.potion, { quantity: 2 });
    const items = [
      source,
      potion(ids.cache, { quantity: 3, splitFromId: ids.potion }),
      potion(ids.bank, { quantity: 4, splitFromId: ids.cache }),
    ];
    const all: LoadoutRef = {
      id: ids.travel,
      name: 'Travel',
      mode: 'partial',
      itemIds: [{ itemId: ids.potion, action: 'carry' }],
    };
    expect(loadoutDelta(items, all).exact).toBe(false);
    const plan = planLoadoutSwitch(items, all, null, NOW, newId);
    expect(equipmentSwitchProblem(items, plan.record)).toBeNull();
    expect(applySwitchRows(items, plan.record)).toEqual([{ ...source, quantity: 9 }]);
    const restored = planLastEquippedRestore(
      applySwitchRows(items, plan.record),
      plan.record,
      NOW,
      false,
      newId,
    );
    expect(equipmentSwitchProblem(applySwitchRows(items, plan.record), restored.record)).toBeNull();
    expect(total(applySwitchRows(applySwitchRows(items, plan.record), restored.record))).toBe(9);

    const separate = {
      ...all,
      itemIds: [...all.itemIds, { itemId: ids.cache, action: 'unchanged' as const }],
    };
    const bounded = planLoadoutSwitch(items, separate, null, NOW, newId);
    expect(applySwitchRows(items, bounded.record)).toEqual(items);
    expect(loadoutDelta(items, separate).exact).toBe(true);
  });
});

describe('restoring quantity switches', () => {
  const carryTwo: LoadoutRef = {
    id: ids.potions,
    name: 'Potions',
    itemIds: [{ itemId: ids.potion, action: 'carry', quantity: 2 }],
  };

  it('splits and merges both ways, recreating merged rows with new ids', () => {
    // The source waits at the Inn while one remainder is equipped on the player.
    const source = potion(ids.potion, { worn: false, externalLocation: 'Inn', quantity: 10 });
    const cache = potion(ids.cache, { equipped: true, quantity: 3, splitFromId: ids.potion });
    const items = [source, cache];
    const equip = planLoadoutSwitch(items, carryTwo, null, NOW, newId);
    expect(equipmentSwitch.parse(equip.record)).toEqual(equip.record);
    expect(equipmentSwitchProblem(items, equip.record)).toBeNull();
    const switched = applySwitchRows(items, equip.record);
    // The cache's units cover the carry; the surplus unit goes to a plain stash.
    expect(switched).toMatchObject([
      { id: ids.potion, worn: true, externalLocation: null, quantity: 2, equipped: false },
      { externalLocation: 'Inn', worn: false, quantity: 10 },
      { externalLocation: null, worn: false, quantity: 1 },
    ]);
    expect(total(switched)).toBe(13);

    const restore = planLastEquippedRestore(switched, equip.record, NOW, false, newId);
    expect(restore.conflicts).toEqual([]);
    expect(restore.missingIds).toEqual([]);
    expect(equipmentSwitch.parse(restore.record)).toEqual(restore.record);
    expect(equipmentSwitchProblem(switched, restore.record)).toBeNull();
    const recreated = createdId(restore.record);
    expect(recreated).not.toBe(ids.cache);
    expect(applySwitchRows(switched, restore.record)).toEqual([
      source,
      { ...cache, id: recreated },
    ]);
  });

  it('keeps a stack changed since the switch when preserving changes', () => {
    const source = potion(ids.potion, { worn: false, externalLocation: 'Inn', quantity: 10 });
    const items = [source];
    const equip = planLoadoutSwitch(items, carryTwo, null, NOW, newId);
    const switched = applySwitchRows(items, equip.record);
    // A potion was drunk since the switch.
    const drunk = switched.map((row) => (row.id === ids.potion ? { ...row, quantity: 1 } : row));
    const keep = planLastEquippedRestore(drunk, equip.record, NOW, true, newId);
    expect(keep.conflicts).toContain(ids.potion);
    expect(applySwitchRows(drunk, keep.record)).toEqual(drunk);
    const full = planLastEquippedRestore(drunk, equip.record, NOW, false, newId);
    expect(equipmentSwitchProblem(drunk, full.record)).toBeNull();
    expect(applySwitchRows(drunk, full.record)).toEqual([{ ...source, quantity: 9 }]);
  });

  it('returns carried coins and a stashed potion through an included loadout', () => {
    const coins = { ...item(ids.coins, { quantity: 200, stackKey: 'coin' }), name: 'Silver coins' };
    const source = potion(ids.potion, { worn: false, externalLocation: 'Inn', quantity: 5 });
    const items = [coins, source];
    const purse: LoadoutRef = {
      id: ids.potions,
      name: 'Purse',
      mode: 'partial',
      itemIds: [
        { itemId: ids.coins, action: 'carry', quantity: 20, location: 'Inn' },
        { itemId: ids.potion, action: 'carry', quantity: 2 },
      ],
    };
    const town: LoadoutRef = {
      id: ids.travel,
      name: 'Town',
      mode: 'complete',
      itemIds: [],
      includedLoadoutIds: [ids.potions],
    };
    const { loadout } = resolveLoadout(town, [purse, town]);
    const equip = planLoadoutSwitch(items, loadout, null, NOW, newId);
    const switched = applySwitchRows(items, equip.record);
    expect(switched).toMatchObject([
      { id: ids.coins, worn: true, externalLocation: null, quantity: 20 },
      { id: ids.potion, worn: true, externalLocation: null, quantity: 2 },
      { splitFromId: ids.coins, worn: false, externalLocation: 'Inn', quantity: 180 },
      { splitFromId: ids.potion, worn: false, externalLocation: 'Inn', quantity: 3 },
    ]);
    const restore = planLastEquippedRestore(switched, equip.record, NOW, false, newId);
    expect(restore.conflicts).toEqual([]);
    expect(equipmentSwitchProblem(switched, restore.record)).toBeNull();
    expect(restore.record.changes.find((change) => change.itemId === ids.coins)?.after).toEqual({
      equipped: false,
      worn: true,
      parentId: null,
      externalLocation: null,
      quantity: 200,
    });
    expect(applySwitchRows(switched, restore.record)).toEqual(items);
  });

  it('notices a unit used after an equal-size exchange', () => {
    // The remainder on the player covers the carry; the source's own units stay at the Inn.
    const items = [
      potion(ids.potion, { worn: false, externalLocation: 'Inn', quantity: 2 }),
      potion(ids.cache, { quantity: 2, splitFromId: ids.potion }),
    ];
    const equip = planLoadoutSwitch(items, carryTwo, null, NOW, newId);
    const source = equip.record.changes.find((change) => change.itemId === ids.potion);
    expect(source?.before?.quantity).toBe(2);
    expect(source?.after?.quantity).toBe(2);
    const switched = applySwitchRows(items, equip.record);
    const used = switched.map((row) => (row.id === ids.potion ? { ...row, quantity: 1 } : row));
    const keep = planLastEquippedRestore(used, equip.record, NOW, true, newId);
    expect(keep.conflicts).toContain(ids.potion);
    expect(applySwitchRows(used, keep.record)).toEqual(used);
  });

  it('splits a remainder that has its own instruction within its lineage', () => {
    // Rows as the server reads them: stack keys from the full inventory columns.
    const stored = (
      id: string,
      patch: Pick<Partial<LoadoutInventoryItem>, 'quantity' | 'externalLocation' | 'splitFromId'>,
    ) => {
      const row = {
        id,
        name: 'Arrow',
        weightLbs: 0.1,
        cost: 2,
        notes: null,
        libraryItemId: null,
        isContainer: false,
        isArmor: false,
        armor: null,
        weaponData: null,
        magicItemData: null,
        enchantments: [],
        hideawayCapacityLbs: 0,
        weightReductionPercent: 0,
        pricingResolution: null,
        powerstoneData: null,
        parentId: null,
        worn: false,
        externalLocation: 'Inn',
        equipped: false,
        quantity: 1,
        splitFromId: null,
        ...patch,
      };
      const { name, parentId, worn, externalLocation, equipped, quantity, isContainer } = row;
      return {
        id,
        name,
        parentId,
        worn,
        externalLocation,
        equipped,
        quantity,
        isContainer,
        splitFromId: row.splitFromId,
        stackKey: inventoryStackKey(row),
      };
    };
    const items = [
      stored(ids.arrows, { quantity: 2 }),
      stored(ids.quiver, { quantity: 8, externalLocation: 'Bank', splitFromId: ids.arrows }),
    ];
    const loadout: LoadoutRef = {
      id: ids.travel,
      name: 'Travel',
      mode: 'partial',
      itemIds: [
        { itemId: ids.arrows, action: 'carry', quantity: 1 },
        { itemId: ids.quiver, action: 'carry', quantity: 2 },
      ],
    };
    const equip = planLoadoutSwitch(items, loadout, null, NOW, newId);
    expect(equipmentSwitchProblem(items, equip.record)).toBeNull();
    const switched = applySwitchRows(items, equip.record);
    expect(switched.map((row) => [row.externalLocation, row.quantity, row.splitFromId])).toEqual([
      [null, 1, null],
      [null, 2, ids.arrows],
      ['Inn', 1, ids.arrows],
      ['Bank', 6, ids.quiver],
    ]);
    const restore = planLastEquippedRestore(switched, equip.record, NOW, false, newId);
    expect(equipmentSwitchProblem(switched, restore.record)).toBeNull();
    expect(applySwitchRows(switched, restore.record)).toEqual(items);
  });

  it('keeps a surviving remainder linked through an emptied intermediate row', () => {
    const items = [
      potion(ids.potion, { quantity: 2 }),
      potion(ids.cache, { quantity: 3, splitFromId: ids.potion }),
      potion(ids.arrows, {
        quantity: 4,
        splitFromId: ids.cache,
        worn: false,
        externalLocation: 'Bank',
      }),
    ];
    const takeFive: LoadoutRef = {
      ...carryTwo,
      itemIds: [{ itemId: ids.potion, action: 'carry', quantity: 5 }],
    };
    const partial = planLoadoutSwitch(items, takeFive, null, NOW, newId);
    expect(equipmentSwitchProblem(items, partial.record)).toBeNull();
    const switched = applySwitchRows(items, partial.record);
    expect(switched.find((row) => row.id === ids.cache)?.quantity).toBe(0);
    const all = planLoadoutSwitch(
      switched,
      {
        ...carryTwo,
        itemIds: [{ itemId: ids.potion, action: 'carry' }],
      },
      partial.record,
      NOW,
      newId,
    );
    expect(equipmentSwitchProblem(switched, all.record)).toBeNull();
    expect(applySwitchRows(switched, all.record)).toMatchObject([{ id: ids.potion, quantity: 9 }]);
  });

  it('journals an unchanged source in a redistribution and protects later consumption', () => {
    const items = [
      potion(ids.potion, { quantity: 2 }),
      potion(ids.cache, { quantity: 3, splitFromId: ids.potion }),
    ];
    const plan = planLoadoutSwitch(items, carryTwo, null, NOW, newId);
    const source = plan.record.changes.find((change) => change.itemId === ids.potion);
    expect(source?.before?.quantity).toBe(2);
    expect(source?.after?.quantity).toBe(2);
    const used = applySwitchRows(items, plan.record).map((row) =>
      row.id === ids.potion ? { ...row, quantity: 1 } : row,
    );
    const restore = planLastEquippedRestore(used, plan.record, NOW, true, newId);
    expect(restore.conflicts).toContain(ids.potion);
    expect(applySwitchRows(used, restore.record)).toEqual(used);
  });

  it('uses the original journal identity for warnings about a recreated equipped remainder', () => {
    const items = [
      item(ids.backpack, { isContainer: true }),
      potion(ids.potion, { quantity: 2 }),
      potion(ids.cache, {
        quantity: 3,
        splitFromId: ids.potion,
        parentId: ids.backpack,
        equipped: true,
      }),
    ];
    const equip = planLoadoutSwitch(
      items,
      {
        id: ids.travel,
        name: 'Travel',
        mode: 'partial',
        itemIds: [{ itemId: ids.potion, action: 'carry' }],
      },
      null,
      NOW,
      newId,
    );
    const switched = applySwitchRows(items, equip.record).map((row) =>
      row.id === ids.backpack ? { ...row, worn: false, externalLocation: 'Inn' } : row,
    );
    const first = planLastEquippedRestore(switched, equip.record, NOW, false, newId);
    const second = planLastEquippedRestore(switched, equip.record, NOW, false, newId);
    expect(first.conflicts).toContain(ids.cache);
    expect(second.conflicts).toEqual(first.conflicts);
    expect(second.retrievals).toEqual(first.retrievals);
  });
});

describe('resolveLoadout', () => {
  const potions: LoadoutRef = {
    id: ids.potions,
    name: 'Potions',
    mode: 'partial',
    itemIds: [{ itemId: ids.potion, action: 'carry', quantity: 2 }, ids.rope],
    includedLoadoutIds: [ids.nested],
  };
  const healing: LoadoutRef = {
    id: ids.healing,
    name: 'Healing',
    mode: 'partial',
    itemIds: [
      { itemId: ids.potion, action: 'carry', quantity: 3 },
      { itemId: ids.rope, action: 'equip', name: 'Rope' },
      ids.bow,
    ],
  };
  const nested: LoadoutRef = { id: ids.nested, name: 'Nested', itemIds: [ids.shield] };
  const all = [potions, healing, nested];

  it('applies own entries, then includes in order, reporting disagreements', () => {
    const melee: LoadoutRef = {
      id: ids.melee,
      name: 'Melee',
      itemIds: [ids.sword],
      includedLoadoutIds: [ids.potions, ids.deleted, ids.healing, ids.melee],
    };
    const resolved = resolveLoadout(melee, [melee, ...all]);
    expect(resolved.loadout).toEqual({
      ...melee,
      itemIds: [ids.sword, ...potions.itemIds, ids.bow],
    });
    expect(resolved.sources).toEqual(
      new Map([
        [ids.sword, ids.melee],
        [ids.potion, ids.potions],
        [ids.rope, ids.potions],
        [ids.bow, ids.healing],
      ]),
    );
    expect(resolved.missingIncludeIds).toEqual([ids.deleted, ids.melee]);
    // The rope entries agree apart from the label; the potion quantities differ.
    expect(resolved.conflicts).toEqual([
      { itemId: ids.potion, loadoutIds: [ids.potions, ids.healing] },
    ]);
  });

  it('lets own entries override includes without a conflict', () => {
    const own: LoadoutRef = {
      id: ids.melee,
      name: 'Melee',
      itemIds: [{ itemId: ids.potion, action: 'stash' }],
      includedLoadoutIds: [ids.potions, ids.healing],
    };
    const resolved = resolveLoadout(own, all);
    expect(resolved.conflicts).toEqual([]);
    expect(resolved.loadout.itemIds[0]).toEqual({ itemId: ids.potion, action: 'stash' });
    expect(resolved.sources.get(ids.potion)).toBe(ids.melee);
  });
});

describe('equipmentSwitchProblem for stacks', () => {
  it('rejects records that mint units or split what cannot split', () => {
    const items = [
      potion(ids.potion, { quantity: 10 }),
      item(ids.sword),
      item(ids.gem, { stackKey: null, quantity: 4 }),
    ];
    const { record } = planLoadoutSwitch(
      items,
      {
        id: ids.potions,
        name: 'Potions',
        mode: 'partial',
        itemIds: [{ itemId: ids.potion, action: 'carry', quantity: 2 }],
      },
      null,
      NOW,
      newId,
    );
    expect(equipmentSwitchProblem(items, record)).toBeNull();
    const [split, rest] = record.changes;
    if (!split?.before || !split.after || !rest?.after) throw new Error('expected a split');
    const minted = { ...rest, after: { ...rest.after, quantity: 9 } };
    expect(equipmentSwitchProblem(items, { ...record, changes: [split, minted] })).toContain(
      'add or remove units',
    );
    const sword = { equipped: false, worn: true, parentId: null, externalLocation: null };
    const grown = {
      itemId: ids.sword,
      before: { ...sword, quantity: 1 },
      after: { ...sword, quantity: 5 },
    };
    expect(equipmentSwitchProblem(items, { ...record, changes: [grown] })).toContain(
      'add or remove units',
    );
    expect(
      equipmentSwitchProblem(items, {
        ...record,
        changes: [split, { ...rest, itemId: ids.sword }],
      }),
    ).toContain('new item id');
    expect(
      equipmentSwitchProblem(items, { ...record, changes: [{ ...rest, sourceId: ids.gem }] }),
    ).toContain('cannot be split');
    const removed = {
      itemId: ids.sword,
      before: { ...sword, quantity: 1 },
      after: null,
      sourceId: ids.potion,
    };
    expect(equipmentSwitchProblem(items, { ...record, changes: [removed] })).toContain(
      'same stack',
    );
  });

  it('allows a stack source only when the journal creates or removes a row', () => {
    const items = [potion(ids.potion, { quantity: 2 })];
    const plan = planLoadoutSwitch(
      items,
      {
        id: ids.travel,
        name: 'Travel',
        mode: 'partial',
        itemIds: [{ itemId: ids.potion, action: 'carry', quantity: 1 }],
      },
      null,
      NOW,
      newId,
    );
    const [updated, created] = plan.record.changes;
    if (!updated || !created) throw new Error('expected an inventory split');
    expect(equipmentSwitch.safeParse(plan.record).success).toBe(true);
    const marked = { ...plan.record, changes: [{ ...updated, sourceId: ids.potion }, created] };
    expect(equipmentSwitch.safeParse(marked).success).toBe(false);
    expect(equipmentSwitchProblem(items, marked)).toContain('stack source');
  });
});

describe('inventoryStackKey', () => {
  it('ignores jsonb key order and refuses powerstones and containers', () => {
    const base = {
      name: 'Arrow',
      weightLbs: 0.1,
      cost: 2,
      notes: null,
      libraryItemId: null,
      isContainer: false,
      isArmor: false,
      armor: null,
      weaponData: { damage: '1d+1', reach: '1' },
      magicItemData: null,
      enchantments: [],
      hideawayCapacityLbs: 0,
      weightReductionPercent: 0,
      pricingResolution: null,
      powerstoneData: null,
    };
    const reordered = { ...base, weaponData: { reach: '1', damage: '1d+1' } };
    expect(inventoryStackKey(reordered)).toBe(inventoryStackKey(base));
    expect(inventoryStackKey({ ...base, pricingResolution: { b: 2, a: 1 } })).toBe(
      inventoryStackKey({ ...base, pricingResolution: { a: 1, b: 2 } }),
    );
    expect(inventoryStackKey({ ...base, pricingResolution: { price: 3 } })).not.toBe(
      inventoryStackKey({ ...base, pricingResolution: { price: 4 } }),
    );
    expect(inventoryStackKey({ ...base, notes: 'Bent' })).not.toBe(inventoryStackKey(base));
    expect(inventoryStackKey({ ...base, powerstoneData: { energy: 3 } })).toBeNull();
    expect(inventoryStackKey({ ...base, isContainer: true })).toBeNull();
  });
});
