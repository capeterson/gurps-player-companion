import { act, renderHook } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { editionOf } from '../../../components/ui/LibraryAutocomplete.tsx';
import { getLocalDb, resetLocalDb } from '../../../db/dexie.ts';
import { useLibraryFetcher } from './useLibraryFetcher.ts';

const CAMPAIGN = '0193b3c0-f1f0-7000-8000-0000000000a1';

afterEach(async () => {
  await resetLocalDb();
});

interface Seed {
  id: string;
  name: string;
  sourceId: string;
  tags?: string[];
  restricted?: boolean;
  preferredEdition?: boolean;
}

async function seed(
  skills: Seed[],
  sources: { id: string; name: string; edition?: string | null; priority: number }[] = [],
) {
  const db = getLocalDb();
  await db.campaignLibrarySkills.bulkPut(
    skills.map((skill) => ({
      key: skill.name.toLowerCase(),
      campaignId: CAMPAIGN,
      status: 'complete',
      role: 'definition',
      tags: [],
      revision: 1,
      ...skill,
    })) as never,
  );
  await db.campaignLibrarySources.bulkPut(
    sources.map((source) => ({ campaignId: CAMPAIGN, edition: null, ...source })) as never,
  );
}

async function query(q: string, allSources = false) {
  const { result } = renderHook(() => useLibraryFetcher('skills', CAMPAIGN));
  if (allSources) act(() => result.current.setAllSources(true));
  return result.current.fetchOptions(q);
}

describe('useLibraryFetcher', () => {
  it('ranks prefix matches above substring and tag matches, case-insensitively', async () => {
    await seed([
      { id: 's1', name: 'Dark Vision', sourceId: 'x', tags: [] },
      { id: 's2', name: 'Vision Quest', sourceId: 'x' },
      { id: 's3', name: 'Sight', sourceId: 'x', tags: ['VISION'] },
      { id: 's4', name: 'Axe', sourceId: 'x' },
    ]);
    const names = (await query('vis')).map((o) => o.name);
    expect(names).toEqual(['Vision Quest', 'Dark Vision', 'Sight']);
  });

  it('caps a typed query at 12 and an empty query at 20, alphabetically', async () => {
    await seed(
      Array.from({ length: 30 }, (_, i) => ({
        id: `s${i}`,
        name: `Skill ${String(i).padStart(2, '0')}`,
        sourceId: 'x',
      })),
    );
    const typed = await query('skill');
    expect(typed).toHaveLength(12);
    const empty = await query('');
    expect(empty).toHaveLength(20);
    expect(empty[0]?.name).toBe('Skill 00');
    expect(empty[19]?.name).toBe('Skill 19');
  });

  it('hides restricted entries and returns nothing without a campaign', async () => {
    await seed([
      { id: 's1', name: 'Secret Art', sourceId: 'x', restricted: true },
      { id: 's2', name: 'Open Art', sourceId: 'x' },
    ]);
    expect((await query('art')).map((o) => o.name)).toEqual(['Open Art']);
    const { result } = renderHook(() => useLibraryFetcher('skills', null));
    expect(await result.current.fetchOptions('art')).toEqual([]);
  });

  it('uses numeric prices and weights from a legacy cache without rewriting it or mixing campaigns', async () => {
    const item = {
      id: 'lamp',
      campaignId: CAMPAIGN,
      name: 'Lamp',
      status: 'complete',
      role: 'definition',
      cost: '12.30',
      weightLbs: '0.5',
      hideawayCapacityLbs: '0.00',
      revision: 3,
    };
    // These are pre-normalization IndexedDB values, not the current TypeScript row type.
    const table = getLocalDb().table('campaignLibraryItems');
    await table.bulkPut([item, { ...item, id: 'other', campaignId: 'other-campaign' }]);
    const { result } = renderHook(() => useLibraryFetcher('items', CAMPAIGN));
    expect(await result.current.fetchOptions('Lamp')).toMatchObject([
      { id: 'lamp', cost: 12.3, weightLbs: 0.5, hideawayCapacityLbs: 0 },
    ]);
    expect(await table.get('lamp')).toEqual(item);
  });

  it('keeps only the preferred edition until other sources are requested, then names publications', async () => {
    await seed(
      [
        { id: 'a', name: 'Karate', sourceId: 'new' },
        { id: 'b', name: 'Karate', sourceId: 'old' },
      ],
      [
        { id: 'new', name: 'Martial Arts', edition: '4th Edition', priority: 1 },
        { id: 'old', name: 'Martial Arts', edition: '3rd Edition', priority: 2 },
      ],
    );
    const preferred = await query('karate');
    expect(preferred.map((o) => o.id)).toEqual(['a']);

    const all = await query('karate', true);
    expect(all.map((o) => o.id).sort()).toEqual(['a', 'b']);
    expect(all.map((o) => editionOf(o)).sort()).toEqual([
      'Martial Arts, 3rd Edition',
      'Martial Arts, 4th Edition',
    ]);
  });

  it('does not label same-named entries that share a publication label', async () => {
    await seed(
      [
        { id: 'a', name: 'Karate', sourceId: 'p' },
        { id: 'b', name: 'Karate', sourceId: 'q' },
      ],
      [
        { id: 'p', name: 'Martial Arts', priority: 1 },
        { id: 'q', name: 'Martial Arts', priority: 2 },
      ],
    );
    const all = await query('karate', true);
    expect(all.map((o) => editionOf(o))).toEqual([undefined, undefined]);
  });
});
