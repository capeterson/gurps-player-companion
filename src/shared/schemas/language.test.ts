import { describe, expect, it } from 'bun:test';
import {
  SPOKEN_POINTS,
  WRITTEN_POINTS,
  computeLanguagePoints,
  languageCreate,
  languageOut,
  languageUpdate,
  usedNativeAllowance,
} from './language.ts';

const UUID = '0193b3c0-f1f0-7000-8000-0000000000a1';

describe('languageCreate', () => {
  it('defaults both fluencies to none and points to 0', () => {
    const parsed = languageCreate.parse({ name: 'Latin' });
    expect(parsed).toMatchObject({
      name: 'Latin',
      spokenFluency: 'none',
      writtenFluency: 'none',
      points: 0,
    });
  });

  it('trims the name', () => {
    expect(languageCreate.parse({ name: '  Aramaic  ' }).name).toBe('Aramaic');
  });

  it('rejects an empty name', () => {
    expect(languageCreate.safeParse({ name: '' }).success).toBe(false);
  });

  it('rejects an unknown fluency level', () => {
    expect(languageCreate.safeParse({ name: 'Latin', spokenFluency: 'fluent' }).success).toBe(
      false,
    );
  });

  it("accepts 'n/a' written fluency for sign languages", () => {
    const parsed = languageCreate.parse({
      name: 'Sign Language (Thieves)',
      spokenFluency: 'accented',
      writtenFluency: 'n/a',
    });
    expect(parsed.writtenFluency).toBe('n/a');
  });

  it('allows native deficits down to -6', () => {
    expect(languageCreate.safeParse({ name: 'Latin', points: -6 }).success).toBe(true);
    expect(languageCreate.safeParse({ name: 'Latin', points: -7 }).success).toBe(false);
  });

  it('rejects points above the 100 cap', () => {
    expect(languageCreate.safeParse({ name: 'Latin', points: 101 }).success).toBe(false);
  });
});

describe('languageUpdate', () => {
  it('is fully partial so single-field sync patches validate', () => {
    expect(languageUpdate.parse({ spokenFluency: 'broken' })).toEqual({
      spokenFluency: 'broken',
    });
    expect(languageUpdate.parse({})).toEqual({});
  });

  it('exposes every writable field in its shape (sync WRITABLE_FOR_PATCH source)', () => {
    expect(Object.keys(languageUpdate.shape).sort()).toEqual([
      'libraryLanguageId',
      'name',
      'notes',
      'points',
      'spokenFluency',
      'writtenFluency',
    ]);
  });
});

describe('languageOut', () => {
  it('round-trips a full row', () => {
    const row = {
      id: UUID,
      characterId: UUID,
      name: 'Latin',
      spokenFluency: 'accented' as const,
      writtenFluency: 'native' as const,
      points: 5,
      notes: null,
      libraryLanguageId: null,
      createdAt: '2024-01-01T00:00:00.000Z',
      updatedAt: '2024-01-01T00:00:00.000Z',
    };
    expect(languageOut.parse(row)).toEqual(row);
  });
});

describe('computeLanguagePoints', () => {
  it('is the sum of the spoken and written tables', () => {
    expect(computeLanguagePoints('accented', 'native')).toBe(
      SPOKEN_POINTS.accented + WRITTEN_POINTS.native,
    );
  });

  it('prices a native tongue at 0 and an additional native language at 6 (B23-24)', () => {
    const both = { spoken: true, written: true };
    expect(computeLanguagePoints('native', 'native', both)).toBe(0);
    expect(computeLanguagePoints('native', 'native')).toBe(6);
    expect(computeLanguagePoints('accented', 'accented')).toBe(4);
  });

  it('charges native illiteracy, semi-literacy and a broken tongue as disadvantages', () => {
    const both = { spoken: true, written: true };
    expect(computeLanguagePoints('native', 'none', both)).toBe(-3);
    expect(computeLanguagePoints('native', 'broken', both)).toBe(-2);
    expect(computeLanguagePoints('broken', 'broken', both)).toBe(-4);
    expect(computeLanguagePoints('none', 'none', both)).toBe(-6);
  });

  it('splits the allowance between a sign language and a written language (B25)', () => {
    const both = { spoken: true, written: true };
    expect(computeLanguagePoints('native', 'n/a', both)).toBe(0);
    expect(computeLanguagePoints('native', 'n/a')).toBe(3);
    const sign = { spokenFluency: 'native', writtenFluency: 'n/a', points: 0 } as const;
    expect(usedNativeAllowance([sign])).toEqual({ spoken: true, written: false });
    expect(computeLanguagePoints('none', 'native', { written: true })).toBe(0);
    const written = { spokenFluency: 'none', writtenFluency: 'native', points: 0 } as const;
    expect(usedNativeAllowance([sign, written])).toEqual({ spoken: true, written: true });
  });

  it('reads used allowance from saved prices without changing them', () => {
    const entry = { spokenFluency: 'native', writtenFluency: 'native' } as const;
    expect(usedNativeAllowance([{ ...entry, points: 6 }])).toEqual({
      spoken: false,
      written: false,
    });
    // Priced under the old table: only one half was discounted.
    expect(usedNativeAllowance([{ ...entry, points: 3 }])).toEqual({
      spoken: true,
      written: false,
    });
    expect(languageCreate.parse({ name: 'Old', points: 3, ...entry }).points).toBe(3);
  });

  it('costs 1 for broken spoken only', () => {
    expect(computeLanguagePoints('broken', 'none')).toBe(1);
  });

  it('costs 2 for accented spoken only', () => {
    expect(computeLanguagePoints('accented', 'none')).toBe(2);
  });

  it("treats 'n/a' as free on both axes (sign languages have no written form)", () => {
    expect(computeLanguagePoints('n/a', 'n/a')).toBe(0);
    expect(computeLanguagePoints('accented', 'n/a')).toBe(2);
  });
});
