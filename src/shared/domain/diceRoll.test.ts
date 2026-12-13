import { describe, expect, it, spyOn } from 'bun:test';
import { evaluateRoll, roll3d6, rollDamageDice } from './diceRoll.ts';

describe('secure dice', () => {
  it('rejects all four surplus bytes, preserving prior dice across refills', () => {
    const batches = [
      [252, 253, 254],
      [251, 255, 0],
      [3, 4, 5],
    ];
    const result = roll3d6((bytes) => {
      const batch = batches.shift();
      if (!batch) throw new Error('Unexpected extra draw');
      bytes.set(batch);
    });
    expect(result).toEqual({ dice: [6, 1, 4], total: 11 });
  });

  it('maps every accepted byte evenly and in order', () => {
    const { rolls, total } = rollDamageDice({ dice: 252, adds: 1 }, 0, (bytes) => {
      for (let i = 0; i < bytes.length; i++) bytes[i] = i;
    });
    for (let face = 1; face <= 6; face++) {
      expect(rolls.filter((die) => die === face)).toHaveLength(42);
    }
    expect(total).toBe(883);
  });

  it('keeps individual damage dice when the final total hits the damage minimum', () => {
    for (const minimum of [0, 1]) {
      expect(rollDamageDice({ dice: 1, adds: -4 }, minimum, (bytes) => bytes.fill(0))).toEqual({
        rolls: [1],
        total: minimum,
      });
    }
  });

  it('never falls back to Math.random when platform entropy fails', () => {
    const unavailable = spyOn(globalThis.crypto, 'getRandomValues').mockImplementation(() => {
      throw new Error('Entropy unavailable');
    });
    try {
      expect(() => roll3d6()).toThrow('Entropy unavailable');
      expect(() => rollDamageDice({ dice: 2, adds: 0 }, 0)).toThrow('Entropy unavailable');
    } finally {
      unavailable.mockRestore();
    }
  });

  it('uses platform entropy by default and respects the per-call byte quota', () => {
    const check = roll3d6();
    expect(check.dice.every((face) => Number.isInteger(face) && face >= 1 && face <= 6)).toBe(true);
    expect(check.total).toBe(check.dice[0] + check.dice[1] + check.dice[2]);
    const damage = rollDamageDice({ dice: 65_537, adds: 2 }, 0);
    expect(damage.rolls).toHaveLength(65_537);
    expect(damage.total).toBe(damage.rolls.reduce((sum, face) => sum + face, 2));
  });
});

describe('evaluateRoll', () => {
  // Matrix: skills x totals, per B556 (crit thresholds) and B345-346 (17 always fails).
  const cases: Array<{
    skill: number;
    total: number;
    success: boolean;
    crit: 'success' | 'failure' | null;
  }> = [
    // skill 3
    { skill: 3, total: 3, success: true, crit: 'success' },
    { skill: 3, total: 4, success: true, crit: 'success' },
    { skill: 3, total: 5, success: false, crit: null },
    { skill: 3, total: 6, success: false, crit: null },
    { skill: 3, total: 7, success: false, crit: null },
    { skill: 3, total: 16, success: false, crit: 'failure' },
    { skill: 3, total: 17, success: false, crit: 'failure' },
    { skill: 3, total: 18, success: false, crit: 'failure' },

    // skill 10
    { skill: 10, total: 3, success: true, crit: 'success' },
    { skill: 10, total: 4, success: true, crit: 'success' },
    { skill: 10, total: 5, success: true, crit: null },
    { skill: 10, total: 6, success: true, crit: null },
    { skill: 10, total: 7, success: true, crit: null },
    { skill: 10, total: 16, success: false, crit: null },
    { skill: 10, total: 17, success: false, crit: 'failure' },
    { skill: 10, total: 18, success: false, crit: 'failure' },

    // skill 14
    { skill: 14, total: 3, success: true, crit: 'success' },
    { skill: 14, total: 4, success: true, crit: 'success' },
    { skill: 14, total: 5, success: true, crit: null },
    { skill: 14, total: 6, success: true, crit: null },
    { skill: 14, total: 7, success: true, crit: null },
    { skill: 14, total: 16, success: false, crit: null },
    { skill: 14, total: 17, success: false, crit: 'failure' },
    { skill: 14, total: 18, success: false, crit: 'failure' },

    // skill 15 (5 becomes crit success at 15+)
    { skill: 15, total: 3, success: true, crit: 'success' },
    { skill: 15, total: 4, success: true, crit: 'success' },
    { skill: 15, total: 5, success: true, crit: 'success' },
    { skill: 15, total: 6, success: true, crit: null },
    { skill: 15, total: 7, success: true, crit: null },
    { skill: 15, total: 16, success: false, crit: null },
    { skill: 15, total: 17, success: false, crit: 'failure' },
    { skill: 15, total: 18, success: false, crit: 'failure' },

    // skill 16 (5 and 6 both crit success; 17 becomes ordinary failure)
    { skill: 16, total: 3, success: true, crit: 'success' },
    { skill: 16, total: 4, success: true, crit: 'success' },
    { skill: 16, total: 5, success: true, crit: 'success' },
    { skill: 16, total: 6, success: true, crit: 'success' },
    { skill: 16, total: 7, success: true, crit: null },
    { skill: 16, total: 16, success: true, crit: null },
    { skill: 16, total: 17, success: false, crit: null },
    { skill: 16, total: 18, success: false, crit: 'failure' },

    // skill 17 (17 is still always a failure, ordinary since skill >= 16)
    { skill: 17, total: 3, success: true, crit: 'success' },
    { skill: 17, total: 4, success: true, crit: 'success' },
    { skill: 17, total: 5, success: true, crit: 'success' },
    { skill: 17, total: 6, success: true, crit: 'success' },
    { skill: 17, total: 7, success: true, crit: null },
    { skill: 17, total: 16, success: true, crit: null },
    { skill: 17, total: 17, success: false, crit: null },
    { skill: 17, total: 18, success: false, crit: 'failure' },

    // skill 24 (very high skill: 17 and 18 still fail)
    { skill: 24, total: 3, success: true, crit: 'success' },
    { skill: 24, total: 4, success: true, crit: 'success' },
    { skill: 24, total: 5, success: true, crit: 'success' },
    { skill: 24, total: 6, success: true, crit: 'success' },
    { skill: 24, total: 7, success: true, crit: null },
    { skill: 24, total: 16, success: true, crit: null },
    { skill: 24, total: 17, success: false, crit: null },
    { skill: 24, total: 18, success: false, crit: 'failure' },
  ];

  for (const c of cases) {
    it(`skill ${c.skill} vs total ${c.total} -> success=${c.success} crit=${c.crit}`, () => {
      const outcome = evaluateRoll(c.skill, c.total);
      expect(outcome.success).toBe(c.success);
      expect(outcome.crit).toBe(c.crit);
      expect(outcome.margin).toBe(c.skill - c.total);
    });
  }

  it('applies the total >= skill+10 critical-failure rule for low skills', () => {
    // skill 6, total 16: 16 >= 6+10 -> critical failure even though 16 != 17/18.
    const outcome = evaluateRoll(6, 16);
    expect(outcome.success).toBe(false);
    expect(outcome.crit).toBe('failure');
    expect(outcome.margin).toBe(-10);
  });

  it('a roll of 4 against skill 3 is a critical success despite failing arithmetically', () => {
    const outcome = evaluateRoll(3, 4);
    expect(outcome.success).toBe(true);
    expect(outcome.crit).toBe('success');
    expect(outcome.margin).toBe(-1);
  });

  it('a roll of 17 against skill 20 is a failure despite beating the skill arithmetically', () => {
    const outcome = evaluateRoll(20, 17);
    expect(outcome.success).toBe(false);
    expect(outcome.crit).toBeNull();
    expect(outcome.margin).toBe(3);
  });

  it('margin is effectiveSkill - total, negative on a failed roll', () => {
    expect(evaluateRoll(10, 12).margin).toBe(-2);
    expect(evaluateRoll(10, 8).margin).toBe(2);
  });
});
