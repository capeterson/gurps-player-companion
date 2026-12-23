import { describe, expect, it } from 'vitest';
import type { EntryContext } from '../../../shared/domain/entryText/contract.ts';
import type { LibraryGraph } from '../../../shared/domain/libraryGraph.ts';
import { getLocalDb } from '../../db/dexie.ts';
import { planAccess, planDelete } from './libraryBulk.ts';
import type { LibraryRow } from './librarySections.ts';
import { CAMPAIGN, trait } from './libraryTestKit.tsx';
import { deleteLibraryEntries } from './useLocalLibrary.ts';

const id = (n: number) => `0193b3c0-f1f0-7000-8000-0000000000a${n}`;
const context: EntryContext = {
  names: {} as EntryContext['names'],
  sources: [],
  entries: () => [],
};
const priced = (key: string) => ({
  version: 1,
  inputs: [],
  tables: [],
  nodes: [
    {
      id: 'total',
      op: 'call',
      reference: { section: 'traits', kind: 'advantage', key, sourceId: null },
      output: 'points',
      arguments: {},
    },
  ],
  outputs: [
    {
      key: 'points',
      node: 'total',
      unit: 'points',
      rounding: 'exact',
      increment: 1,
      min: 0,
      max: 99,
    },
  ],
});
const luck = trait(id(1), { name: 'Luck', basePoints: 15 });
const fortune = trait(id(2), { name: 'Fortune', calculation: priced('luck') });
const fate = trait(id(3), { name: 'Fate', calculation: priced('fortune') });
const graph = { traits: [luck, fortune, fate] } as unknown as LibraryGraph;

describe('changing several entries at once', () => {
  it('keeps an entry that a remaining price uses, and whatever that entry uses', () => {
    const plan = planDelete(graph, 'traits', [luck, fortune] as LibraryRow[]);
    expect(plan.changes).toEqual([]);
    expect(plan.kept).toEqual([
      { name: 'Fortune', reason: 'Fate refers to it' },
      { name: 'Luck', reason: 'Fortune refers to it' },
    ]);
    expect(
      planDelete(graph, 'traits', [luck, fortune, fate] as LibraryRow[]).changes.map(
        ({ name }) => name,
      ),
    ).toEqual(['Luck', 'Fortune', 'Fate']);
  });

  it('explains why a used entry cannot be held for review', () => {
    const plan = planAccess(
      graph,
      'traits',
      [luck, fate] as LibraryRow[],
      { status: 'needs_review' },
      context,
    );
    expect(plan.changes.map(({ name }) => name)).toEqual(['Fate']);
    expect(plan.kept).toEqual([{ name: 'Luck', reason: 'the price of Fortune uses it' }]);
  });

  it('deletes a price before the entry it uses, as the server requires', async () => {
    const db = getLocalDb();
    await db.campaignLibraryTraits.bulkPut([luck, fortune, fate]);
    await deleteLibraryEntries(CAMPAIGN, 'traits', [luck, fate, fortune]);
    const ops = (await db.outbox.toArray()).sort((a, b) =>
      a.enqueuedAt.localeCompare(b.enqueuedAt),
    );
    expect(new Set(ops.map((op) => op.batchId)).size).toBe(1);
    expect(ops.map((op) => op.humanName)).toEqual([
      'library trait "Fate"',
      'library trait "Fortune"',
      'library trait "Luck"',
    ]);
  });
});
