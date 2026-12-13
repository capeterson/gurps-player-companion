import { describe, expect, it } from 'bun:test';
import { rangedRange } from '../schemas/inventory.ts';
import {
  formatRangedRange,
  rangeBandForYards,
  resolveRangedRange,
  upgradeLegacyRange,
  upgradeLegacyWeaponRanges,
} from './rangedRange.ts';

describe('structured weapon Range', () => {
  it('requires a positive Max and 1/2D no greater than Max', () => {
    expect(() =>
      rangedRange.parse({ kind: 'fixed', halfDamageYards: 100, maxYards: 150 }),
    ).not.toThrow();
    expect(() => rangedRange.parse('100/150')).toThrow();
    expect(() =>
      rangedRange.parse({ kind: 'fixed', halfDamageYards: 160, maxYards: 150 }),
    ).toThrow();
    expect(() =>
      rangedRange.parse({ kind: 'fixed', halfDamageYards: null, maxYards: 0 }),
    ).toThrow();
  });

  it('resolves ST multipliers from the specified strength source', () => {
    const bow = {
      kind: 'st_multiplier',
      halfDamageFactor: 10,
      maxFactor: 15,
      strengthSource: 'weapon',
    } as const;
    expect(resolveRangedRange(bow, 14, 10)).toEqual({
      halfDamageYards: 100,
      maxYards: 150,
      minimumYards: null,
    });
    expect(resolveRangedRange({ ...bow, strengthSource: 'wielder' }, 14, 10)?.maxYards).toBe(210);
    expect(resolveRangedRange(bow, 14, null)).toBeNull();
    expect(formatRangedRange(bow)).toBe('×10/×15 ST');
  });

  it('keeps exact boundaries in the lower band and advances across decades', () => {
    expect(rangeBandForYards(0.5)).toEqual({ lower: 0, upper: 2, next: 3, penalty: 0 });
    for (let decade = 0; decade <= 8; decade++) {
      const scale = 10 ** decade;
      for (const [i, upper] of [2, 3, 5, 7, 10, 15].entries()) {
        const boundary = upper * scale;
        const band = rangeBandForYards(boundary);
        expect(band.upper).toBe(boundary);
        expect(band.penalty).toBe(0 - (6 * decade + i));
        expect(rangeBandForYards(boundary + 0.1)).toMatchObject({
          lower: boundary,
          upper: band.next,
          penalty: band.penalty - 1,
        });
      }
    }
    expect(rangeBandForYards(24)).toEqual({ lower: 20, upper: 30, next: 50, penalty: -7 });
  });

  it('upgrades old notation once and preserves unknown text for repair', () => {
    expect(upgradeLegacyRange('100/150')).toEqual({
      kind: 'fixed',
      halfDamageYards: 100,
      maxYards: 150,
    });
    expect(upgradeLegacyRange('x10/x15', 'weapon')).toEqual({
      kind: 'st_multiplier',
      halfDamageFactor: 10,
      maxFactor: 15,
      strengthSource: 'weapon',
    });
    expect(upgradeLegacyRange('special')).toEqual({ kind: 'legacy', notation: 'special' });
    expect(upgradeLegacyRange('  ')).toBeNull();
    const value = upgradeLegacyWeaponRanges({
      skill: 'Bow',
      ranged: { range: 'x10/x15' },
      modes: [{ skill: 'Guns (Pistol)', ranged: { range: '100/150' } }],
    });
    expect(value.ranged.range as unknown).toEqual(upgradeLegacyRange('x10/x15', 'weapon'));
    expect(value.modes[0]?.ranged.range as unknown).toEqual(upgradeLegacyRange('100/150'));
  });
});
