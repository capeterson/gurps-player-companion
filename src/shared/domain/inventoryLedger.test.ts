import { describe, expect, it } from 'bun:test';
import { type LedgerItem, buildInventoryLedger } from './inventoryLedger.ts';

function item(id: string, overrides: Partial<LedgerItem> = {}): LedgerItem {
  return {
    id,
    parentId: null,
    name: id,
    quantity: 1,
    weightLbs: 1,
    cost: 10,
    effectiveWeightLbs: 1,
    worn: true,
    externalLocation: null,
    equipped: false,
    isContainer: false,
    ...overrides,
  };
}

describe('buildInventoryLedger', () => {
  it('lists containers before their contents, with roll-ups, and counts each cost once', () => {
    const [group, ...rest] = buildInventoryLedger([
      item('Rations', {
        parentId: 'Pouch',
        quantity: 7,
        weightLbs: 0.5,
        effectiveWeightLbs: 1,
        cost: 2,
      }),
      item('Backpack', { isContainer: true, weightLbs: 2, effectiveWeightLbs: 2, cost: 50 }),
      item('Pouch', {
        parentId: 'Backpack',
        isContainer: true,
        weightLbs: 0.5,
        effectiveWeightLbs: 0.25,
        cost: 5,
      }),
      item('Compass', { parentId: 'Backpack', cost: 4, effectiveWeightLbs: 0.5, weightLbs: 0.5 }),
      item('Axe', { cost: 30, weightLbs: 4, effectiveWeightLbs: 4, equipped: true }),
    ]);
    expect(rest).toEqual([]);
    expect(group?.title).toBe('On person');
    expect(group?.rows.map((r) => [r.item.id, r.depth, r.parentName])).toEqual([
      ['Axe', 0, null],
      ['Backpack', 0, null],
      ['Compass', 1, 'Backpack'],
      ['Pouch', 1, 'Backpack'],
      ['Rations', 2, 'Pouch'],
    ]);
    const backpack = group?.rows[1];
    expect(backpack?.contents).toEqual({
      entries: 3,
      rawLbs: 0.5 + 3.5 + 0.5,
      rowLbs: 0.5 + 0.25 + 1,
    });
    expect(backpack?.costTotal).toBe(50 + 4 + 5 + 14);
    expect(group?.rows[3]?.contents).toEqual({ entries: 1, rawLbs: 3.5, rowLbs: 1 });
    expect(group?.rows[0]?.equipped).toBe(true);
    // Axe 30 + Backpack subtree 73; the nested cost cells are not added again.
    expect(group?.costTotal).toBe(30 + 73);
    expect(group?.weightLbs).toBe(4 + 2 + 0.5 + 0.25 + 1);
  });

  it('keeps stashed items at their unreduced weight and groups locations case-insensitively', () => {
    const groups = buildInventoryLedger([
      item('Loose', { worn: false, weightLbs: 3, effectiveWeightLbs: 0 }),
      item('Tent', { externalLocation: 'saddlebags', weightLbs: 5, effectiveWeightLbs: 0 }),
      item('Rope', { externalLocation: 'Saddlebags', weightLbs: 2, effectiveWeightLbs: 0 }),
      item('Deed', { externalLocation: 'Town house' }),
      item('Dagger'),
    ]);
    expect(groups.map((g) => g.title)).toEqual([
      'On person',
      'Stashed — Saddlebags',
      'Stashed — Town house',
      'Stashed — No location',
    ]);
    expect(groups[1]?.rows.map((r) => r.item.id)).toEqual(['Rope', 'Tent']);
    expect(groups[1]?.weightLbs).toBe(7);
    expect(groups[3]?.weightLbs).toBe(3);
    expect(groups.map((g) => g.onPlayer)).toEqual([true, false, false, false]);
  });

  it('inherits a stashed root location for nested items and suppresses equipped there', () => {
    const groups = buildInventoryLedger([
      item('Chest', { externalLocation: 'Cellar', isContainer: true }),
      item('Sword', { parentId: 'Chest', equipped: true, weightLbs: 3, effectiveWeightLbs: 0 }),
    ]);
    expect(groups).toHaveLength(1);
    expect(groups[0]?.title).toBe('Stashed — Cellar');
    expect(groups[0]?.rows[1]).toMatchObject({ onPlayer: false, equipped: false, weightLbs: 3 });
  });

  it('shows an empty container as empty and keeps zero-quantity items', () => {
    const [group] = buildInventoryLedger([
      item('Bag', { isContainer: true }),
      item('Arrows', { quantity: 0, effectiveWeightLbs: 0, equipped: true }),
    ]);
    expect(group?.rows.find((r) => r.item.id === 'Bag')?.contents).toEqual({
      entries: 0,
      rawLbs: 0,
      rowLbs: 0,
    });
    const arrows = group?.rows.find((r) => r.item.id === 'Arrows');
    expect(arrows?.item.quantity).toBe(0);
    expect(arrows?.equipped).toBe(false);
  });

  it('treats an item whose container is missing as a root', () => {
    const [group] = buildInventoryLedger([item('Orphan', { parentId: 'gone' })]);
    expect(group?.rows.map((r) => [r.item.id, r.depth])).toEqual([['Orphan', 0]]);
  });

  it('says why an item marked equipped has no effect', () => {
    const groups = buildInventoryLedger([
      item('Sword', { equipped: true }),
      item('Cloak', { equipped: true, externalLocation: 'Inn' }),
      item('Wand', { equipped: true, quantity: 0 }),
      item('Sold', { quantity: 0, isContainer: true }),
      item('Ring', { equipped: true, parentId: 'Sold' }),
      item('Orb', { equipped: true, parentId: 'gone' }),
      item('A', { parentId: 'B', equipped: true }),
      item('B', { parentId: 'A' }),
      item('Rope'),
    ]);
    const reasons = Object.fromEntries(
      groups.flatMap((g) => g.rows).map((r) => [r.item.id, [r.equipped, r.blocked]]),
    );
    expect(reasons).toMatchObject({
      Sword: [true, null],
      Cloak: [false, 'stashed'],
      Wand: [false, 'quantity'],
      Ring: [false, 'container'],
      Orb: [false, 'missing-container'],
      A: [false, 'loop'],
      Rope: [false, null],
    });
  });

  it('locates an item whose container is missing where encumbrance counts it', () => {
    const groups = buildInventoryLedger([
      item('Kept', { parentId: 'gone', effectiveWeightLbs: 2, weightLbs: 2 }),
      item('Left', { parentId: 'gone', externalLocation: 'Barn' }),
    ]);
    expect(groups.map((g) => [g.title, g.rows.map((r) => r.item.id), g.weightLbs])).toEqual([
      ['On person', ['Kept'], 2],
      ['Stashed — Barn', ['Left'], 1],
    ]);
  });

  it('lists each member of a containment loop once, without roll-ups', () => {
    const groups = buildInventoryLedger([
      item('Fine'),
      item('A', { parentId: 'B', isContainer: true }),
      item('B', { parentId: 'A', isContainer: true }),
      item('Self', { parentId: 'Self', isContainer: true }),
      item('Hanger', { parentId: 'A' }),
    ]);
    expect(groups.map((g) => g.title)).toEqual(['On person', 'Unresolved containment']);
    const unresolved = groups[1];
    expect(unresolved?.unresolved).toBe(true);
    expect(unresolved?.rows.map((r) => r.item.id).sort()).toEqual(['A', 'B', 'Hanger', 'Self']);
    expect(unresolved?.rows.every((r) => r.contents === null && r.depth === 0)).toBe(true);
    expect(groups[0]?.rows.map((r) => r.item.id)).toEqual(['Fine']);
  });

  it('handles very deep chains without recursion', () => {
    const depth = 5_000;
    const chain = Array.from({ length: depth }, (_, i) =>
      item(`n${String(i).padStart(6, '0')}`, {
        parentId: i === 0 ? null : `n${String(i - 1).padStart(6, '0')}`,
        isContainer: true,
        cost: 1,
      }),
    );
    const [group] = buildInventoryLedger(chain);
    expect(group?.rows).toHaveLength(depth);
    expect(group?.rows.at(-1)?.depth).toBe(depth - 1);
    expect(group?.rows[0]?.contents?.entries).toBe(depth - 1);
    expect(group?.costTotal).toBe(depth);
  });
});
