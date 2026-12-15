import { describe, expect, it } from 'vitest';
import {
  describeLibraryImportConflicts,
  libraryImportConflicts,
} from './libraryImportConflicts.ts';

const A = '0193b3c0-f1f0-7000-8000-00000000000a';
const B = '0193b3c0-f1f0-7000-8000-00000000000b';
const BOOK = '0193b3c0-f1f0-7000-8000-0000000000b0';
const OTHER_BOOK = '0193b3c0-f1f0-7000-8000-0000000000b1';

describe('libraryImportConflicts', () => {
  it('reports entries changed, added and removed since review, by name', () => {
    const conflicts = libraryImportConflicts(
      {
        traits: [
          { id: A, name: 'Edited', revision: 3 },
          { id: B, name: 'Added later', revision: 1 },
        ],
      },
      {
        entries: {
          traits: [
            { id: A, revision: 2, name: 'Edited' },
            { id: '0193b3c0-f1f0-7000-8000-00000000000c', revision: 1, name: 'Deleted' },
          ],
        },
      },
    );
    expect(conflicts).toEqual([
      { section: 'traits', id: A, name: 'Edited', change: 'changed' },
      { section: 'traits', id: B, name: 'Added later', change: 'added' },
      {
        section: 'traits',
        id: '0193b3c0-f1f0-7000-8000-00000000000c',
        name: 'Deleted',
        change: 'removed',
      },
    ]);
  });

  it('checks only listed sections and only rows inside a sourcebook scope', () => {
    const current = {
      traits: [
        { id: A, name: 'In scope', revision: 2, sourceId: BOOK },
        { id: B, name: 'Elsewhere', revision: 9, sourceId: OTHER_BOOK },
      ],
      skills: [{ id: B, name: 'Unlisted', revision: 5 }],
    };
    expect(
      libraryImportConflicts(
        current,
        { entries: { traits: [{ id: A, revision: 2 }] } },
        { scopeSourceIds: new Set([BOOK]) },
      ),
    ).toEqual([]);
    // Without a scope the out-of-scope trait is a conflict.
    expect(
      libraryImportConflicts(current, { entries: { traits: [{ id: A, revision: 2 }] } }),
    ).toEqual([expect.objectContaining({ id: B, change: 'added' })]);
  });

  it('compares campaign settings regardless of key order, null/undefined and house-rule defaults', () => {
    const expected = { entries: {}, campaign: { pointTarget: 100, description: null } };
    expect(
      libraryImportConflicts({}, expected, {
        campaign: { pointTarget: 100, description: undefined },
      }),
    ).toEqual([]);
    expect(libraryImportConflicts({}, expected, { campaign: { pointTarget: 150 } })).toEqual([
      { section: 'campaign', id: 'pointTarget', name: 'pointTarget', change: 'changed' },
    ]);
  });

  it('summarizes at most twenty conflicts', () => {
    const conflicts = Array.from({ length: 22 }, (_, index) => ({
      section: 'traits' as const,
      id: String(index),
      name: `T${index}`,
      change: 'added' as const,
    }));
    const text = describeLibraryImportConflicts(conflicts);
    expect(text).toContain('traits: T19 (added)');
    expect(text).not.toContain('T20');
    expect(text).toContain('2 more');
  });
});
