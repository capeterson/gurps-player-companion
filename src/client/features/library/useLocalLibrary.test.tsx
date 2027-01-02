import { renderHook, waitFor } from '@testing-library/react';
import { liveQuery } from 'dexie';
import { afterEach, describe, expect, it } from 'vitest';
import { fixedCalculation } from '../../../shared/domain/calculation.ts';
import { libraryTraitOut } from '../../../shared/schemas/campaignLibrary.ts';
import { libraryModifierOut } from '../../../shared/schemas/libraryMetadata.ts';
import { getLocalDb, resetLocalDb } from '../../db/dexie.ts';
import { patchLibraryEntries, updateLibraryEntry, useLocalLibrary } from './useLocalLibrary.ts';

const CAMPAIGN_ID = '0193b3c0-f1f0-7000-8000-00000000f301';
const TRAIT_ID = '0193b3c0-f1f0-7000-8000-00000000f302';

afterEach(async () => {
  await resetLocalDb();
});

describe('useLocalLibrary pricing views', () => {
  it('marks queued pricing edits speculative without changing the stored revision', async () => {
    const db = getLocalDb();
    const stored = {
      ...libraryTraitOut.parse({
        id: TRAIT_ID,
        campaignId: CAMPAIGN_ID,
        name: 'Mutable Vision',
        key: 'mutable-vision',
        sourceId: '0193b3c0-f1f0-7000-8000-00000000f303',
        status: 'complete',
        role: 'template',
        preferredEdition: false,
        kind: 'advantage',
        basePoints: 5,
        pointsPerLevel: null,
        maxLevel: null,
        description: null,
        source: null,
        availableModifiers: [],
        variants: [],
        effects: [],
        tags: [],
        calculation: fixedCalculation({ points: { value: 5, unit: 'points' } }),
        createdAt: '2026-01-01T00:00:00.000Z',
        updatedAt: '2026-01-01T00:00:00.000Z',
      }),
      revision: 4,
    };
    const current = {
      ...stored,
      calculation: fixedCalculation({ points: { value: 8, unit: 'points' } }),
    };
    await db.campaignLibraryTraits.put(current);
    await db.outbox.put({
      clientOpId: 'pending-rule-edit',
      entityClass: 'campaign_library_trait',
      entityId: TRAIT_ID,
      command: 'patch',
      coalesceKey: `${TRAIT_ID}|entry`,
      attemptedValue: { calculation: current.calculation },
      prevValue: { calculation: stored.calculation },
      parentId: CAMPAIGN_ID,
      validationVersion: 1,
      status: 'pending',
      enqueuedAt: '2026-01-01T00:00:01.000Z',
      attemptCount: 0,
    });

    const { result } = renderHook(() => useLocalLibrary(CAMPAIGN_ID));
    await waitFor(() => expect(result.current?.traits[0]?.revision).toBe(-1));
    expect(result.current?.traits[0]?.calculation?.nodes[0]).toMatchObject({ value: 8 });
    const persisted = await db.campaignLibraryTraits.get(TRAIT_ID);
    expect(persisted?.revision).toBe(4);
    expect(persisted?.calculation?.nodes[0]).toMatchObject({ value: 8 });
  });
});

describe('useLocalLibrary row reuse', () => {
  const trait = (id: string, name: string) => ({
    ...libraryTraitOut.parse({
      id,
      campaignId: CAMPAIGN_ID,
      name,
      key: name.toLowerCase().replaceAll(' ', '-'),
      sourceId: '0193b3c0-f1f0-7000-8000-00000000f303',
      status: 'complete',
      role: 'definition',
      preferredEdition: false,
      kind: 'advantage',
      basePoints: 5,
      pointsPerLevel: null,
      maxLevel: null,
      description: 'Original',
      source: null,
      availableModifiers: [],
      variants: [],
      effects: [],
      tags: [],
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
    }),
    revision: 4,
  });

  it('shows content changed without a new revision or updatedAt and keeps untouched rows', async () => {
    const OTHER_ID = '0193b3c0-f1f0-7000-8000-00000000f304';
    const db = getLocalDb();
    await db.campaignLibraryTraits.bulkPut([
      trait(TRAIT_ID, 'Mutable Vision'),
      trait(OTHER_ID, 'Steady Hand'),
    ]);
    const { result } = renderHook(() => useLocalLibrary(CAMPAIGN_ID));
    await waitFor(() => expect(result.current?.traits).toHaveLength(2));
    const before = result.current?.traits ?? [];
    const untouched = before.find((row) => row.id === OTHER_ID);

    // A rollback restores fields without stamping revision or updatedAt.
    await db.campaignLibraryTraits.update(TRAIT_ID, {
      description: 'Restored',
      tags: ['night'],
    });

    await waitFor(() =>
      expect(result.current?.traits.find((row) => row.id === TRAIT_ID)).toMatchObject({
        description: 'Restored',
        tags: ['night'],
        revision: 4,
        updatedAt: '2026-01-01T00:00:00.000Z',
      }),
    );
    expect(result.current?.traits.find((row) => row.id === OTHER_ID)).toBe(untouched);
  });

  it('never changes rows that other live queries on the same store are showing', async () => {
    const OTHER_ID = '0193b3c0-f1f0-7000-8000-00000000f304';
    const db = getLocalDb();
    await db.campaignLibraryTraits.bulkPut([
      trait(TRAIT_ID, 'Zeal'),
      trait(OTHER_ID, 'Acute Vision'),
    ]);
    await db.outbox.put({
      clientOpId: 'pending-edit',
      entityClass: 'campaign_library_trait',
      entityId: TRAIT_ID,
      command: 'patch',
      coalesceKey: `${TRAIT_ID}|entry`,
      attemptedValue: { description: 'Original' },
      prevValue: { description: 'Earlier' },
      parentId: CAMPAIGN_ID,
      validationVersion: 1,
      status: 'pending',
      enqueuedAt: '2026-01-01T00:00:01.000Z',
      attemptCount: 0,
    });
    const seen = () => shown.map((row) => [row.name, row.revision]);
    let shown: { name: string; revision: number }[] = [];
    const other = liveQuery(() =>
      db.campaignLibraryTraits.where('campaignId').equals(CAMPAIGN_ID).toArray(),
    ).subscribe((rows) => {
      shown = rows;
    });
    await waitFor(() => expect(shown).toHaveLength(2));
    const stored = seen();

    const { result } = renderHook(() => useLocalLibrary(CAMPAIGN_ID));
    await waitFor(() =>
      expect(result.current?.traits.map((row) => [row.name, row.revision])).toEqual([
        ['Acute Vision', 4],
        ['Zeal', -1],
      ]),
    );
    expect(seen()).toEqual(stored);

    // Only the outbox changes, so the trait rows come from the same cached read.
    await db.outbox.delete('pending-edit');
    await waitFor(() => expect(result.current?.traits[1]).toMatchObject({ revision: 4 }));
    other.unsubscribe();
  });
});

describe('an entry that moved to another book and has not synced yet', () => {
  const book = '0193b3c0-f1f0-7000-8000-00000000f303';
  const other = '0193b3c0-f1f0-7000-8000-00000000f305';
  const row = (id: string, name: string, extra: object = {}) => ({
    ...libraryTraitOut.parse({
      id,
      campaignId: CAMPAIGN_ID,
      name,
      key: name.toLowerCase(),
      kind: 'advantage',
      basePoints: 5,
      pointsPerLevel: null,
      maxLevel: null,
      description: null,
      source: null,
      sourceId: book,
      availableModifiers: [],
      variants: [],
      effects: [],
      tags: [],
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
      ...extra,
    }),
    revision: 4,
  });
  const luckAt = (sourceId: string) => ({
    ...fixedCalculation({ points: { value: 1, unit: 'points' } }),
    nodes: [
      {
        id: 'points',
        op: 'call',
        reference: { section: 'traits', kind: 'advantage', key: 'luck', sourceId },
        output: 'points',
        arguments: {},
      },
    ],
  });

  it('edits a referring modifier offline using the moved identity and retains its real and settled baselines', async () => {
    const MODIFIER = '0193b3c0-f1f0-7000-8000-00000000f307';
    const db = getLocalDb();
    await db.campaignLibrarySources.bulkPut(
      [book, other].map((id) => ({
        id,
        campaignId: CAMPAIGN_ID,
        name: id,
        abbreviation: id,
      })) as never,
    );
    await db.campaignLibraryTraits.put(row(TRAIT_ID, 'Luck'));
    const applicabilityAt = (sourceId: string) => ({
      universal: false,
      traitKinds: [],
      traitTags: [],
      traits: [{ section: 'traits' as const, kind: 'advantage', key: 'luck', sourceId }],
    });
    const modifier = libraryModifierOut.parse({
      id: MODIFIER,
      campaignId: CAMPAIGN_ID,
      name: 'Reliable',
      key: 'reliable',
      revision: 4,
      category: 'enhancement',
      description: 'Original',
      calculation: fixedCalculation({ modifier: { value: 10, unit: 'percentage' } }),
      applicability: applicabilityAt(book),
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
    });
    await db.campaignLibraryModifiers.put(modifier);
    await patchLibraryEntries(CAMPAIGN_ID, 'traits', [
      { id: TRAIT_ID, name: 'Luck', body: { sourceId: other } },
    ]);
    const { result } = renderHook(() => useLocalLibrary(CAMPAIGN_ID));
    await waitFor(() =>
      expect(result.current?.modifiers[0]?.applicability).toEqual(applicabilityAt(other)),
    );
    expect((await db.campaignLibraryModifiers.get(MODIFIER))?.applicability).toEqual(
      applicabilityAt(book),
    );

    // A caller can still hold the pre-move rule while editing its other text.
    await updateLibraryEntry(CAMPAIGN_ID, 'modifiers', MODIFIER, {
      applicability: applicabilityAt(book),
      description: 'Local edit',
    });
    await updateLibraryEntry(CAMPAIGN_ID, 'modifiers', MODIFIER, {
      applicability: applicabilityAt(other),
      description: 'Latest local edit',
    });

    expect(await db.campaignLibraryModifiers.get(MODIFIER)).toMatchObject({
      applicability: applicabilityAt(other),
      description: 'Latest local edit',
      revision: 4,
    });
    await waitFor(() =>
      expect(result.current?.modifiers[0]).toMatchObject({
        applicability: applicabilityAt(other),
        description: 'Latest local edit',
        revision: -1,
      }),
    );
    const operations = await db.outbox.toArray();
    expect(operations).toHaveLength(2);
    expect(operations.find((op) => op.entityId === MODIFIER)).toMatchObject({
      status: 'pending',
      attemptedValue: {
        applicability: applicabilityAt(other),
        description: 'Latest local edit',
      },
      prevValue: { applicability: applicabilityAt(book), description: 'Original' },
      localSettledPrev: { applicability: applicabilityAt(other) },
    });
  });

  it('keeps prices that use it resolved and other entries editable, before and after the cursor', async () => {
    const FORTUNE = '0193b3c0-f1f0-7000-8000-00000000f306';
    const db = getLocalDb();
    await db.campaignLibrarySources.bulkPut(
      [book, other].map((id) => ({
        id,
        campaignId: CAMPAIGN_ID,
        name: id,
        abbreviation: id,
      })) as never,
    );
    await db.campaignLibraryTraits.bulkPut([
      row(TRAIT_ID, 'Luck'),
      row(FORTUNE, 'Fortune', { calculation: luckAt(book) }),
    ]);
    await patchLibraryEntries(CAMPAIGN_ID, 'traits', [
      { id: TRAIT_ID, name: 'Luck', body: { sourceId: other } },
    ]);
    const { result } = renderHook(() => useLocalLibrary(CAMPAIGN_ID));
    const reference = () =>
      result.current?.traits.find((entry) => entry.id === FORTUNE)?.calculation?.nodes[0];
    await waitFor(() => expect(reference()).toMatchObject({ reference: { sourceId: other } }));
    // Only the selected entry was written; the server rewrites the other one.
    expect((await db.campaignLibraryTraits.get(FORTUNE))?.calculation).toEqual(luckAt(book));
    expect(await db.outbox.count()).toBe(1);
    await updateLibraryEntry(CAMPAIGN_ID, 'traits', TRAIT_ID, { description: 'Still editable' });

    // The cursor brings the rewritten price while the move is still queued.
    await db.campaignLibraryTraits.update(FORTUNE, {
      calculation: luckAt(other),
      revision: 5,
    } as never);
    await waitFor(() => expect(reference()).toMatchObject({ reference: { sourceId: other } }));
    await updateLibraryEntry(CAMPAIGN_ID, 'traits', TRAIT_ID, { description: 'And again' });
    expect(await db.campaignLibraryTraits.get(TRAIT_ID)).toMatchObject({
      sourceId: other,
      description: 'And again',
    });
  });
});
