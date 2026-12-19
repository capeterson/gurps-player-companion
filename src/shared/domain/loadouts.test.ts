import { describe, expect, it } from 'bun:test';
import { equipmentSwitch } from '../schemas/loadout.ts';
import {
  type LoadoutInventoryItem,
  equipmentSwitchProblem,
  equipmentSwitchUpdates,
  isRedundantSwitch,
  loadoutDelta,
  loadoutMoveUpdates,
  nextLoadoutSortOrder,
  planLastEquippedRestore,
  planLoadoutSwitch,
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
  melee: '10000000-0000-4000-8000-000000000001',
  travel: '10000000-0000-4000-8000-000000000002',
} as const;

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

function apply(
  items: readonly LoadoutInventoryItem[],
  record: Parameters<typeof equipmentSwitchUpdates>[0],
) {
  const updates = equipmentSwitchUpdates(record);
  return items.map((row) => ({ ...row, ...updates.get(row.id) }));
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
    );
    expect(equipmentSwitch.parse(record)).toEqual(record);
    const after = apply(items, record);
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
    );
    const bow = apply(items, record).find((row) => row.id === ids.bow);
    expect(bow).toMatchObject({
      parentId: null,
      worn: true,
      externalLocation: null,
      equipped: true,
    });
    const chest = apply(items, record).find((row) => row.id === ids.chest);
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
    );
    const after = apply(items, record);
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
    );
    expect(skipped).toEqual([{ itemId: ids.arrows, reason: 'quantity' }]);
    expect(missingIds).toEqual([ids.quiver]);
    expect(
      apply(items, record)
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
    const { record } = planLoadoutSwitch(items, loadout, null, NOW);
    expect(equipmentSwitchProblem(items, record)).toBeNull();
    const after = apply(items, record);
    expect(after).toMatchObject([
      { parentId: ids.quiver },
      { parentId: null, worn: true, equipped: false },
      { parentId: null, worn: true, equipped: true },
      { parentId: ids.backpack, equipped: false },
      { parentId: null, worn: false, equipped: false, externalLocation: 'Camp' },
      { equipped: true },
    ]);
    expect(loadoutDelta(after, loadout).exact).toBe(true);
    const undo = planLastEquippedRestore(after, record, NOW);
    expect(undo.conflicts).toEqual([]);
    expect(undo.retrievals).toEqual([]);
    expect(apply(after, undo.record)).toEqual(items);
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
    const plan = planLoadoutSwitch(items, loadout, null, NOW);
    expect(plan.retrievals).toEqual([{ itemId: ids.sword, location: 'Inn' }]);
    const after = apply(items, plan.record);
    expect(after).toMatchObject([
      { externalLocation: 'Inn' },
      { parentId: null, worn: false, externalLocation: 'Stable' },
      { parentId: null, worn: false, externalLocation: 'Inn' },
      { parentId: null, worn: true, equipped: false, externalLocation: null },
      { parentId: ids.backpack, externalLocation: null },
    ]);
    expect(loadoutDelta(after, loadout).exact).toBe(true);
    expect(apply(after, planLastEquippedRestore(after, plan.record, NOW).record)).toEqual(items);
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
    const after = apply(items, planLoadoutSwitch(items, loadout, null, NOW).record);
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
    const plan = planLoadoutSwitch(items, loadout, null, NOW);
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
    const first = planLoadoutSwitch(items, loadout, null, NOW);
    const after = apply(items, first.record);
    const repeat = planLoadoutSwitch(after, loadout, first.record, NOW);
    expect(isRedundantSwitch(repeat, first.record)).toBe(true);
    const different = planLoadoutSwitch(after, { ...loadout, id: ids.travel }, first.record, NOW);
    expect(isRedundantSwitch(different, first.record)).toBe(false);
    const repaired = planLoadoutSwitch(items, loadout, first.record, NOW);
    expect(isRedundantSwitch(repaired, first.record)).toBe(false);
  });

  it('remembers the previously active loadout', () => {
    const items = inventory();
    const first = planLoadoutSwitch(
      items,
      { id: ids.melee, name: 'Melee', itemIds: [ids.sword] },
      null,
      NOW,
    );
    const second = planLoadoutSwitch(
      apply(items, first.record),
      { id: ids.travel, name: 'Travel', itemIds: [ids.rope] },
      first.record,
      NOW,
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
    );
    const switched = apply(items, equip.record);
    const restore = planLastEquippedRestore(switched, equip.record, NOW);
    const restored = apply(switched, restore.record);
    expect(restored).toEqual(items);
    expect(restore.record).toMatchObject({
      kind: 'restore',
      activeLoadoutId: null,
      previousActiveLoadoutId: ids.melee,
    });
    expect(equipmentSwitchProblem(switched, restore.record)).toBeNull();
    const again = planLastEquippedRestore(restored, restore.record, NOW);
    expect(apply(restored, again.record)).toEqual(switched);
    expect(again.record.activeLoadoutId).toBe(ids.melee);
  });

  it('keeps an item in place when its recorded container is gone', () => {
    const items = inventory();
    const equip = planLoadoutSwitch(
      items,
      { id: ids.melee, name: 'Melee', itemIds: [ids.bow] },
      null,
      NOW,
    );
    const switched = apply(items, equip.record).filter((row) => row.id !== ids.chest);
    const restore = planLastEquippedRestore(switched, equip.record, NOW);
    expect(restore.unrestored).toEqual([ids.bow]);
    expect(apply(switched, restore.record).find((row) => row.id === ids.bow)).toMatchObject({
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
    );
    // The player later packs the chest inside the backpack it once held.
    const reorganized = apply(items, equip.record).map((row) =>
      row.id === ids.chest ? { ...row, parentId: ids.backpack } : row,
    );
    const restore = planLastEquippedRestore(reorganized, equip.record, NOW);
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
    );
    const stashed = apply(items, equip.record).map((row) =>
      row.id === ids.sword ? { ...row, worn: false } : row,
    );
    const restore = planLastEquippedRestore(stashed, equip.record, NOW);
    expect(apply(stashed, restore.record).find((row) => row.id === ids.sword)).toMatchObject({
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
    );
    const manual = apply(items, record).map((row) => {
      if (row.id === ids.sword) return { ...row, equipped: false };
      if (row.id === ids.armor) return { ...row, equipped: true };
      if (row.id === ids.bow)
        return { ...row, equipped: false, parentId: ids.backpack, worn: false };
      return row;
    });
    const full = planLastEquippedRestore(manual, record, NOW);
    expect(full.conflicts).toEqual([ids.sword, ids.armor, ids.bow]);
    expect(apply(manual, full.record)).toEqual(items);
    const kept = planLastEquippedRestore(manual, record, NOW, true);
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
    );
    const manual = apply(items, record).map((row) =>
      row.id === ids.bow ? { ...row, equipped: true } : row,
    );
    const keep = planLastEquippedRestore(manual, record, NOW, true);
    expect(keep.conflicts).toEqual([ids.bow]);
    expect(apply(manual, keep.record)).toEqual(manual);
    const full = planLastEquippedRestore(manual, record, NOW);
    expect(apply(manual, full.record)).toEqual(items);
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
    );
    const manual = apply(items, record).map((row) =>
      row.id === ids.backpack ? { ...row, worn: false, externalLocation: 'Inn' } : row,
    );
    const full = planLastEquippedRestore(manual, record, NOW);
    expect(full.conflicts).toEqual([ids.bow]);
    expect(full.retrievals).toEqual([{ itemId: ids.bow, location: 'Inn' }]);
    expect(equipmentSwitchProblem(manual, full.record)).toBeNull();
    const keep = planLastEquippedRestore(manual, record, NOW, true);
    expect(keep.retrievals).toEqual([]);
    expect(apply(manual, keep.record)).toEqual(manual);
  });

  it('keeps current gear when preserving an incomplete previous equipped set', () => {
    const items = [item(ids.sword, { equipped: true }), item(ids.bow)];
    const { record } = planLoadoutSwitch(
      items,
      { id: ids.travel, name: 'Travel', itemIds: [ids.bow] },
      null,
      NOW,
    );
    const remaining = apply(items, record).filter((row) => row.id !== ids.sword);
    const restore = planLastEquippedRestore(remaining, record, NOW, true);
    expect(restore.missingIds).toEqual([ids.sword]);
    expect(restore.skipped).toEqual([]);
    expect(apply(remaining, restore.record)).toEqual(remaining);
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
    );
    const empty = apply(items, record).map((row) => ({ ...row, quantity: 0 }));
    const restore = planLastEquippedRestore(empty, record, NOW, true);
    expect(restore.skipped).toEqual([{ itemId: ids.sword, reason: 'quantity' }]);
    expect(restore.conflicts).toEqual([]);
    expect(apply(empty, restore.record)).toEqual(empty);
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
