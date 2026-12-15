import { describe, expect, it } from 'vitest';
import {
  type DraftLibrary,
  type PackageSnapshot,
  libraryImportExpectation,
  packageDrift,
  rebasePackage,
  reviewCampaignSettings,
  reviewLibraryImport,
} from './libraryImportReview.ts';

const BOOK = '0193b3c0-f1f0-7000-8000-0000000000b0';
const OTHER_BOOK = '0193b3c0-f1f0-7000-8000-0000000000b1';
const id = (n: number) => `0193b3c0-f1f0-7000-8000-${String(n).padStart(12, '0')}`;
const trait = (n: number, name: string, extra: Record<string, unknown> = {}) => ({
  id: id(n),
  name,
  kind: 'advantage',
  basePoints: 1,
  revision: 1,
  ...extra,
});
const books = [
  { id: BOOK, name: 'Basic Set', abbreviation: 'B' },
  { id: OTHER_BOOK, name: 'Martial Arts', abbreviation: 'MA' },
];

function snapshot(
  traits: Record<string, unknown>[],
  campaign: Record<string, unknown> = {},
): PackageSnapshot {
  const rows = Object.fromEntries(
    [
      'sources',
      'modifiers',
      'traits',
      'skills',
      'spells',
      'items',
      'enchantments',
      'activeEffects',
      'races',
      'languages',
      'techniques',
      'styles',
    ].map((section) => [section, section === 'traits' ? traits : []]),
  ) as unknown as DraftLibrary;
  return {
    rows,
    revisions: new Map(traits.map((row) => [String(row.id), Number(row.revision)])),
    campaign,
  };
}

describe('reviewLibraryImport', () => {
  const current = {
    sources: books,
    traits: [
      trait(1, 'Keep', { sourceId: BOOK }),
      trait(2, 'Drop', { sourceId: BOOK }),
      trait(3, 'Edit', { sourceId: BOOK }),
      trait(4, 'Elsewhere', { sourceId: OTHER_BOOK }),
    ],
  };
  const incoming = {
    traits: [
      trait(1, 'Keep', { sourceId: BOOK }),
      trait(3, 'Edit', { sourceId: BOOK, basePoints: 5 }),
      trait(9, 'Fresh', { sourceId: BOOK }),
    ],
  };

  it('names added, changed, unchanged and — in Replace — removed entries with their sourcebook', () => {
    const [review] = reviewLibraryImport({ current, incoming, mode: 'replace' });
    expect(review).toMatchObject({
      section: 'traits',
      excluded: false,
      incoming: 3,
      added: ['Fresh (B)'],
      changed: ['Edit (B)'],
      unchanged: ['Keep (B)'],
    });
    expect(review?.removed).toEqual(['Drop (B)', 'Elsewhere (MA)']);
  });

  it('removes nothing in Merge and limits Replace removals to the sourcebook scope', () => {
    expect(reviewLibraryImport({ current, incoming, mode: 'merge' })[0]?.removed).toBeNull();
    const scoped = reviewLibraryImport({
      current,
      incoming,
      mode: 'replace',
      scopeSourceIds: new Set([BOOK]),
    });
    expect(scoped[0]?.removed).toEqual(['Drop (B)']);
  });

  it('lists an excluded category as untouched even when the document carries entries for it', () => {
    const [review] = reviewLibraryImport({
      current,
      incoming,
      mode: 'replace',
      excludeSections: ['traits'],
    });
    expect(review).toMatchObject({
      section: 'traits',
      excluded: true,
      incoming: 0,
      added: [],
      changed: [],
    });
    expect(review?.removed).toBeNull();
  });
});

describe('libraryImportExpectation', () => {
  it('lists only reviewed sections and in-scope, synced rows, with campaign values for named keys', () => {
    const expected = libraryImportExpectation({
      current: {
        traits: [
          trait(1, 'In', { sourceId: BOOK }),
          trait(2, 'Out', { sourceId: OTHER_BOOK }),
          trait(3, 'Unsynced', { sourceId: BOOK, revision: -1 }),
        ],
        skills: [{ id: id(5), name: 'Not reviewed', revision: 1 }],
      },
      sections: ['traits'],
      scopeSourceIds: new Set([BOOK]),
      campaign: { pointTarget: 100, quirkCap: 5 },
      campaignKeys: ['pointTarget'],
    });
    expect(expected).toEqual({
      entries: { traits: [{ id: id(1), revision: 1, name: 'In' }] },
      campaign: { pointTarget: 100 },
    });
  });
});

describe('reviewCampaignSettings', () => {
  it('lists only settings that would change, showing short values', () => {
    const settings = reviewCampaignSettings(
      { pointTarget: 200, quirkCap: 5, description: 'x'.repeat(100) },
      { pointTarget: 100, quirkCap: 5, description: 'old' },
    );
    expect(settings.map((setting) => setting.key)).toEqual(['description', 'pointTarget']);
    expect(settings.find((setting) => setting.key === 'pointTarget')).toMatchObject({
      before: '100',
      after: '200',
    });
    expect(settings.find((setting) => setting.key === 'description')).toMatchObject({
      before: null,
      after: null,
    });
  });
});

describe('packageDrift and rebasePackage', () => {
  const base = snapshot([trait(1, 'One'), trait(2, 'Two')], { pointTarget: 100 });

  it('ignores identical libraries and flags revisions, additions and removals within scope', () => {
    expect(packageDrift(base, base, ['traits'], undefined, ['pointTarget'])).toEqual([]);
    const live = snapshot([trait(1, 'One', { revision: 2 }), trait(3, 'Three')], {
      pointTarget: 150,
    });
    const drift = packageDrift(base, live, ['traits'], undefined, ['pointTarget']);
    expect(drift.map((entry) => `${entry.section}:${entry.name}:${entry.change}`)).toEqual([
      'traits:One:changed',
      'traits:Three:added',
      'traits:Two:removed',
      'campaign:pointTarget:changed',
    ]);
    // An unlisted section or setting never counts.
    expect(packageDrift(base, live, ['skills'], undefined)).toEqual([]);
  });

  it('adopts untouched concurrent changes and keeps authored ones, reporting the override', () => {
    const live = snapshot(
      [
        trait(1, 'One', { revision: 2, basePoints: 4 }),
        trait(2, 'Two', { revision: 2, basePoints: 8 }),
        trait(3, 'Three'),
      ],
      { pointTarget: 150 },
    );
    const draft = structuredClone(base.rows);
    draft.traits[1] = { ...draft.traits[1], basePoints: 6 } as never;
    const result = rebasePackage({
      draft,
      campaignDraft: { pointTarget: 100 },
      baseline: base,
      live,
    });
    expect(result.draft.traits.map((row) => [row.name, row.basePoints])).toEqual([
      ['One', 4],
      ['Two', 6],
      ['Three', 1],
    ]);
    expect(result.campaignDraft.pointTarget).toBe(150);
    expect(result.overridden).toEqual([
      { section: 'traits', id: id(2), name: 'Two', change: 'changed' },
    ]);
  });
});
