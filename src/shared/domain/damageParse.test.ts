import { describe, expect, it } from 'bun:test';
import type { DamageDice } from '../constants/damage.ts';
import {
  type DamageMode,
  canTargetVitals,
  convertDamageAdds,
  formatDamageDice,
  minBasicDamageFor,
  parseDamageSpec,
  resolveDamage,
} from './damageParse.ts';

/** Render a resolved damage result the way a UI would display it, e.g. "1d-1 cr". */
function displayString(mode: DamageMode, thrust: DamageDice, swing: DamageDice): string {
  const resolved = resolveDamage(mode, thrust, swing);
  if (!resolved) return '';
  const parts = [formatDamageDice(resolved.dice)];
  if (resolved.armorDivisor) parts[0] += `(${resolved.armorDivisor})`;
  if (resolved.type) parts.push(resolved.type);
  return parts.join(' ');
}

describe('parseDamageSpec', () => {
  it('parses "sw+1 cut / thr+1 cr" into two modes', () => {
    const modes = parseDamageSpec('sw+1 cut / thr+1 cr');
    expect(modes).toHaveLength(2);
    expect(modes[0]).toMatchObject({ base: 'sw', adds: 1, type: 'cut', armorDivisor: null });
    expect(modes[1]).toMatchObject({ base: 'thr', adds: 1, type: 'cr', armorDivisor: null });
  });

  it('parses "1d+2 cut" as explicit dice', () => {
    const modes = parseDamageSpec('1d+2 cut');
    expect(modes).toHaveLength(1);
    expect(modes[0]).toMatchObject({
      base: { dice: 1, adds: 2 },
      adds: 0,
      type: 'cut',
      armorDivisor: null,
    });
  });

  it('parses "thr imp" with no add', () => {
    const modes = parseDamageSpec('thr imp');
    expect(modes).toHaveLength(1);
    expect(modes[0]).toMatchObject({ base: 'thr', adds: 0, type: 'imp', armorDivisor: null });
  });

  it('parses "2d(2) pi" with an armor divisor', () => {
    const modes = parseDamageSpec('2d(2) pi');
    expect(modes).toHaveLength(1);
    expect(modes[0]).toMatchObject({
      base: { dice: 2, adds: 0 },
      adds: 0,
      type: 'pi',
      armorDivisor: '2',
    });
  });

  it('parses "sw+2 cut / thr+1 imp"', () => {
    const modes = parseDamageSpec('sw+2 cut / thr+1 imp');
    expect(modes).toHaveLength(2);
    expect(modes[0]).toMatchObject({ base: 'sw', adds: 2, type: 'cut' });
    expect(modes[1]).toMatchObject({ base: 'thr', adds: 1, type: 'imp' });
  });

  it('handles a fractional armor divisor like (0.5)', () => {
    const modes = parseDamageSpec('thr-1 pi-(0.5)');
    expect(modes).toHaveLength(1);
    expect(modes[0]).toMatchObject({ base: 'thr', adds: -1, armorDivisor: '0.5' });
    expect(modes[0]?.type).toBe('pi-');
  });

  it('is case-insensitive on the base token', () => {
    const modes = parseDamageSpec('SW+1 cut');
    expect(modes[0]).toMatchObject({ base: 'sw', adds: 1, type: 'cut' });
  });

  it('allows a mode with no damage type', () => {
    const modes = parseDamageSpec('thr');
    expect(modes[0]).toMatchObject({ base: 'thr', adds: 0, type: null });
  });

  it.each(['special', '', 'see notes', '   '])('returns [] for garbage input %j', (input) => {
    expect(parseDamageSpec(input)).toEqual([]);
  });

  it('drops unparseable modes but keeps parseable siblings', () => {
    const modes = parseDamageSpec('sw+1 cut / special / thr imp');
    expect(modes).toHaveLength(2);
    expect(modes[0]?.base).toBe('sw');
    expect(modes[1]?.base).toBe('thr');
  });

  it('never throws on arbitrary text', () => {
    for (const input of ['???', '1d1d1d', '((()))', 'thr-thr-thr', '/ / /']) {
      expect(() => parseDamageSpec(input)).not.toThrow();
    }
  });

  it('rejects an explicit dice count above the sane cap', () => {
    // A player-typed or imported absurd die count must not reach the
    // roll path (allocating/rolling that many dice would freeze the UI).
    expect(parseDamageSpec('99999999d cr')).toEqual([]);
    expect(parseDamageSpec('101d cr')).toEqual([]);
  });

  it('allows an explicit dice count at the cap boundary', () => {
    const modes = parseDamageSpec('100d cr');
    expect(modes[0]).toMatchObject({ base: { dice: 100, adds: 0 } });
  });
});

describe('resolveDamage + formatDamageDice round trip', () => {
  const thrust: DamageDice = { dice: 1, adds: -2 }; // e.g. ST 9 thrust (B16)
  const swing: DamageDice = { dice: 1, adds: 1 }; // e.g. ST 11 swing (B16)

  it('round-trips "sw+1 cut / thr+1 cr"', () => {
    const modes = parseDamageSpec('sw+1 cut / thr+1 cr');
    expect(displayString(modes[0] as DamageMode, thrust, swing)).toBe('1d+2 cut');
    expect(displayString(modes[1] as DamageMode, thrust, swing)).toBe('1d-1 cr');
  });

  it('round-trips "1d+2 cut" unchanged (explicit dice ignore character stats)', () => {
    const modes = parseDamageSpec('1d+2 cut');
    expect(displayString(modes[0] as DamageMode, thrust, swing)).toBe('1d+2 cut');
  });

  it('round-trips "thr imp"', () => {
    const modes = parseDamageSpec('thr imp');
    expect(displayString(modes[0] as DamageMode, thrust, swing)).toBe('1d-2 imp');
  });

  it('round-trips "2d(2) pi" carrying the armor divisor through', () => {
    const modes = parseDamageSpec('2d(2) pi');
    expect(displayString(modes[0] as DamageMode, thrust, swing)).toBe('2d(2) pi');
  });

  it('round-trips "sw+2 cut / thr+1 imp"', () => {
    const modes = parseDamageSpec('sw+2 cut / thr+1 imp');
    expect(displayString(modes[0] as DamageMode, thrust, swing)).toBe('1d+3 cut');
    expect(displayString(modes[1] as DamageMode, thrust, swing)).toBe('1d-1 imp');
  });

  it('returns null only for a base that cannot resolve', () => {
    // Cast to simulate a corrupt/unexpected base; every mode parseDamageSpec
    // produces is always resolvable.
    const badMode = {
      base: null as unknown as 'thr',
      adds: 0,
      type: null,
      armorDivisor: null,
      raw: 'bad',
    };
    expect(resolveDamage(badMode, thrust, swing)).toBeNull();
  });
});

describe('canTargetVitals', () => {
  it('allows impaling variants (B399)', () => {
    expect(canTargetVitals('imp')).toBe(true);
    expect(canTargetVitals('Imp')).toBe(true);
  });

  it('allows all piercing variants (B399)', () => {
    expect(canTargetVitals('pi')).toBe(true);
    expect(canTargetVitals('pi-')).toBe(true);
    expect(canTargetVitals('pi+')).toBe(true);
    expect(canTargetVitals('pi++')).toBe(true);
  });

  it('is case-insensitive and tolerates surrounding whitespace', () => {
    expect(canTargetVitals('  PI+ ')).toBe(true);
  });

  it('excludes burning damage — tight-beam cannot be inferred from free text', () => {
    expect(canTargetVitals('burn')).toBe(false);
  });

  it('excludes cutting, crushing, toxic, and other non-imp/pi types', () => {
    expect(canTargetVitals('cut')).toBe(false);
    expect(canTargetVitals('cr')).toBe(false);
    expect(canTargetVitals('tox')).toBe(false);
    expect(canTargetVitals('special-homebrew')).toBe(false);
  });

  it('returns false for null (no parseable damage type)', () => {
    expect(canTargetVitals(null)).toBe(false);
  });
});

describe('minBasicDamageFor', () => {
  it('gives cut, imp, and every piercing variant a 1-point floor (B378)', () => {
    expect(minBasicDamageFor('cut')).toBe(1);
    expect(minBasicDamageFor('imp')).toBe(1);
    expect(minBasicDamageFor('pi')).toBe(1);
    expect(minBasicDamageFor('pi-')).toBe(1);
    expect(minBasicDamageFor('pi+')).toBe(1);
    expect(minBasicDamageFor('pi++')).toBe(1);
  });

  it('leaves crushing, burning, and other non-point types at a 0 floor', () => {
    expect(minBasicDamageFor('cr')).toBe(0);
    expect(minBasicDamageFor('burn')).toBe(0);
    expect(minBasicDamageFor('tox')).toBe(0);
    expect(minBasicDamageFor('special-homebrew')).toBe(0);
  });

  it('is case-insensitive and returns 0 for null', () => {
    expect(minBasicDamageFor('IMP')).toBe(1);
    expect(minBasicDamageFor(null)).toBe(0);
  });
});

describe('B269 Modifying Dice + Adds', () => {
  it.each([
    [2, 5, 3, 1],
    [1, 6, 2, 2],
    [2, 7, 4, 0],
    [2, 8, 4, 1],
    [2, 11, 5, 0],
    [2, 2, 2, 2],
    [2, 3, 3, -1],
    [2, 4, 3, 0],
    [2, 10, 5, -1],
    [2, -1, 2, -1],
  ])('converts %id%+i into %id%+i', (dice, adds, finalDice, finalAdds) => {
    const converted = convertDamageAdds({ dice, adds });
    expect(converted).toEqual({ dice: finalDice, adds: finalAdds });
    expect(convertDamageAdds(converted)).toEqual(converted);
  });

  it('resolves a swing totaling 2d+3 as 3d-1 only with conversion enabled', () => {
    const [mode] = parseDamageSpec('sw+2 cut');
    if (!mode) throw new Error('Missing mode');
    const swing = { dice: 2, adds: 1 };
    expect(resolveDamage(mode, null, swing)?.dice).toEqual({ dice: 2, adds: 3 });
    expect(resolveDamage(mode, null, swing, { convertAddsToDice: true })).toMatchObject({
      dice: { dice: 3, adds: -1 },
      unconvertedDice: { dice: 2, adds: 3 },
      type: 'cut',
    });
  });

  it('resolves Raphaël’s ST 15 swing and Pride’s Remedy without changing the source', () => {
    const [mode] = parseDamageSpec('sw+4 cut');
    if (!mode) throw new Error('Missing mode');
    const thrust = { dice: 1, adds: 1 };
    const swing = { dice: 2, adds: 1 };
    expect(resolveDamage(mode, thrust, swing)?.dice).toEqual({ dice: 2, adds: 5 });
    expect(resolveDamage(mode, thrust, swing, { convertAddsToDice: true })?.dice).toEqual({
      dice: 3,
      adds: 1,
    });
    expect(mode.raw).toBe('sw+4 cut');
    expect(swing).toEqual({ dice: 2, adds: 1 });
  });

  it('uses original basic dice for per-die bonuses and converts only after all adds', () => {
    const [mode] = parseDamageSpec('sw+4 cut');
    if (!mode) throw new Error('Missing mode');
    const result = resolveDamage(
      mode,
      { dice: 1, adds: 1 },
      { dice: 2, adds: 1 },
      {
        perDieBonus: 2,
        flatBonus: 2,
        convertAddsToDice: true,
      },
    );
    // 2d+1 +4 + (2 original dice ×2) +2 = 2d+11 -> 5d.
    expect(result?.dice).toEqual({ dice: 5, adds: 0 });
  });

  it('converts explicit dice after bonuses, retaining type and divisor in separate modes', () => {
    const modes = parseDamageSpec('2d+3(2) cut / 1d+3 burn');
    const before = JSON.stringify(modes);
    const resolved = modes.map((mode) =>
      resolveDamage(mode, null, null, {
        flatBonus: 1,
        convertAddsToDice: true,
      }),
    );
    expect(resolved).toMatchObject([
      { dice: { dice: 3, adds: 0 }, type: 'cut', armorDivisor: '2' },
      { dice: { dice: 2, adds: 0 }, type: 'burn', armorDivisor: null },
    ]);
    expect(JSON.stringify(modes)).toBe(before);
  });

  it.each(['2d+5x2 cut', 'special', '2d+5 cut + 1d burn', '2d+5 cut ×2'])(
    'leaves unsupported compound/multiplier notation unresolved: %s',
    (raw) => {
      for (const mode of parseDamageSpec(raw))
        expect(resolveDamage(mode, null, null, { convertAddsToDice: true })).toBeNull();
    },
  );
});
