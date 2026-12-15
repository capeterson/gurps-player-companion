import { renderHook, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { fixedCalculation } from '../../../shared/domain/calculation.ts';
import { libraryTraitOut } from '../../../shared/schemas/campaignLibrary.ts';
import { getLocalDb, resetLocalDb } from '../../db/dexie.ts';
import { useLocalLibrary } from './useLocalLibrary.ts';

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
});
