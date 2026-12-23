import { describe, expect, it } from 'vitest';
import {
  libraryImportExpectation,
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
  it('reviews an omitted Legality Class flag as On and expects that value at import time', () => {
    const legacyCampaign = { pointTarget: 100 };
    expect(reviewCampaignSettings({ enforceLegalityClass: true }, legacyCampaign)).toEqual([]);
    expect(reviewCampaignSettings({ enforceLegalityClass: false }, legacyCampaign)).toEqual([
      { key: 'enforceLegalityClass', label: 'Enforce Legality Class', before: 'On', after: 'Off' },
    ]);
    expect(
      libraryImportExpectation({
        current: {},
        sections: [],
        campaign: legacyCampaign,
        campaignKeys: ['enforceLegalityClass'],
      }).campaign,
    ).toEqual({ enforceLegalityClass: true });
  });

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
