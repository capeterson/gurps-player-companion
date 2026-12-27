import { describe, expect, it } from 'bun:test';
import {
  type CombatAdjustmentInput,
  capAttackTarget,
  combatAdjustments,
} from './combatAdjustments.ts';
import { resolveManeuverIntent } from './maneuvers.ts';

const base: CombatAdjustmentInput = {
  hp: 12,
  maxHp: 12,
  fp: 12,
  maxFp: 12,
  posture: 'standing',
  conditions: [],
  maneuver: null,
};
const declarationId = 'c05584ac-dea5-4e31-b845-275ec0acfd2a';
const declare = (key: string, variant?: string) =>
  resolveManeuverIntent(
    {
      kind: 'catalog',
      key,
      ...(variant ? { variant } : {}),
      previousId: null,
      assignment: 0,
      declarationId,
    },
    { campaignId: null, assignment: 0 },
  );

describe('live combat adjustments', () => {
  it.each([
    ['hp', 5, 9],
    ['hp', 4, 9],
    ['hp', 3, 5],
    ['fp', 5, 9],
    ['fp', 4, 9],
    ['fp', 3, 5],
  ] as const)('%s at %s uses a strict one-third boundary', (pool, value, dodge) => {
    const state = combatAdjustments({ ...base, [pool]: value });
    expect(state.defense('dodge', 9)).toBe(dodge);
    expect(state.movement(5)).toBe(dodge === 9 ? 5 : 3);
  });
  it('stacks both pool reductions, rounding up, with DB after the reduction', () => {
    const state = combatAdjustments({ ...base, hp: 3, fp: 3 });
    expect(state.defense('dodge', 9, 2)).toBe(5); // ceil(9/4) + DB2
    expect(state.defense('parry', 10, 2)).toBe(12);
    expect(state.movement(5)).toBe(2);
    expect(state.contestStrength(11)).toBe(6);
  });
  it('does not double-count manually tracked Reeling or Shock', () => {
    const state = combatAdjustments({ ...base, conditions: ['Reeling', 'Shock'] });
    expect(state.defense('dodge', 9)).toBe(9);
    expect(state.movement(5)).toBe(5);
  });
  it('does not invent a minimum Dodge under pool reductions', () => {
    const state = combatAdjustments({ ...base, hp: 3 });
    expect(state.defense('dodge', 0)).toBe(0);
    expect(state.defense('dodge', -4)).toBe(-2);
  });
  it('allows a step for Evaluate but no movement before a Wait triggers (B364, B366)', () => {
    expect(combatAdjustments({ ...base, maneuver: 'evaluate' }).movement(6)).toBe(1);
    expect(combatAdjustments({ ...base, maneuver: 'wait' }).movement(6)).toBe(0);
  });
  it('applies stun and prone penalties to every defense and prevents movement', () => {
    const state = combatAdjustments({ ...base, posture: 'prone', conditions: ['Stunned'] });
    for (const kind of ['dodge', 'parry', 'block'] as const)
      expect(state.defense(kind, 10)).toBe(3);
    expect(state.movement(5)).toBe(0);
  });
  it.each([
    ['prone', 1, 7],
    ['lying', 1, 7],
    ['kneeling', 2, 8],
    ['crawling', 2, 7],
    ['sitting', 0, 8],
    ['crouching', 4, 10],
  ] as const)('%s applies posture movement and defense limits', (posture, move, defense) => {
    const state = combatAdjustments({ ...base, posture });
    expect(state.movement(6)).toBe(move);
    expect(state.defense('parry', 10)).toBe(defense);
  });
  it('All-Out Attack has no defenses and half forward movement', () => {
    const state = combatAdjustments({ ...base, maneuver: 'All-Out Attack' });
    for (const kind of ['dodge', 'parry', 'block'] as const)
      expect(state.defense(kind, 10)).toBeNull();
    expect(state.movement(6)).toBe(3);
  });
  it.each([
    ['dodge', 12, 10, 10, 3],
    ['parry', 10, 12, 10, 1],
    ['block', 10, 10, 12, 1],
    ['double', 10, 10, 10, 1],
  ])(
    'All-Out Defense %s improves only the declared defense',
    (variant, dodge, parry, block, move) => {
      const state = combatAdjustments({
        ...base,
        maneuverSelection: declare('all_out_defense', variant),
      });
      expect(state.defense('dodge', 10)).toBe(dodge);
      expect(state.defense('parry', 10)).toBe(parry);
      expect(state.defense('block', 10)).toBe(block);
      expect(state.movement(6)).toBe(move);
    },
  );
  it.each([
    ['all_out_attack', 'melee_determined'],
    ['all_out_defense', 'dodge'],
  ])('rounds half movement up for %s (B386)', (key, variant) => {
    const maneuverSelection = declare(key, variant);
    const state = combatAdjustments({ ...base, maneuverSelection });
    expect(state.movement(5)).toBe(3);
    expect(state.movement(1)).toBe(1);
    expect(state.movement(0)).toBe(0);
    expect(combatAdjustments({ ...base, hp: 3, fp: 3, maneuverSelection }).movement(4)).toBe(1);
  });
  it('caps Move and Attack melee after modifiers but uses Bulk and no Aim for ranged attacks', () => {
    const state = combatAdjustments({ ...base, maneuverSelection: declare('move_and_attack') });
    const melee = state.attack({ ranged: false });
    expect(capAttackTarget(16 + (melee.skillBonus ?? 0) + 2, melee.skillCap)).toBe(9);
    expect(capAttackTarget(16 + (melee.skillBonus ?? 0) - 5, melee.skillCap)).toBe(7);
    expect(state.attack({ ranged: true, bulk: -5 })).toEqual({ skillBonus: -5, preventsAim: true });
    expect(state.attack({ ranged: true, bulk: 0 })).toEqual({ skillBonus: -2, preventsAim: true });
    expect(state.attack({ ranged: true }).reason).toMatch(/Bulk/);
    expect(state.canRetreat).toBeFalse();
    expect(
      combatAdjustments({ ...base, maneuverSelection: declare('move_and_attack', 'slam') }).attack({
        ranged: false,
      }).reason,
    ).toContain('at the table');
  });
  it('applies an authored Move and Attack bonus before the final melee cap and after ranged Bulk', () => {
    const state = combatAdjustments({
      ...base,
      maneuverSelection: {
        kind: 'campaign',
        campaignId: declarationId,
        definitionId: declarationId,
        declarationId,
        assignment: 0,
        definitionRevision: 1,
        label: 'Mobile drill',
        mechanics: { attack: { mode: 'move_and_attack', skillBonus: 2 } },
      },
    });
    const melee = state.attack({ ranged: false });
    expect(capAttackTarget(10 + (melee.skillBonus ?? 0), melee.skillCap)).toBe(8);
    expect(capAttackTarget(14 + (melee.skillBonus ?? 0), melee.skillCap)).toBe(9);
    expect(state.attack({ ranged: true, bulk: -5 })).toEqual({ skillBonus: -3, preventsAim: true });
  });

  it('checks each affected defense source for expanded Move and Attack (MA107)', () => {
    const state = combatAdjustments({
      ...base,
      maneuverSelection: {
        kind: 'campaign',
        campaignId: declarationId,
        definitionId: declarationId,
        declarationId,
        assignment: 0,
        definitionRevision: 1,
        label: 'Expanded Move and Attack',
        mechanics: { defense: { source: 'expanded_move_and_attack', retreat: false } },
      },
    });
    expect(state.defense('dodge', 10)).toBeNull();
    expect(state.defense('dodge', 10, 0, { usedNonArm: false })).toBe(10);
    expect(state.defense('dodge', 10, 0, { usedNonArm: true })).toBeNull();
    for (const kind of ['parry', 'block'] as const) {
      expect(state.defense(kind, 10)).toBeNull();
      expect(state.defense(kind, 10, 0, { usedToAttack: false })).toBe(10);
      expect(state.defense(kind, 10, 0, { usedToAttack: true })).toBeNull();
    }
    expect(state.canRetreat).toBeFalse();
  });
  it('does not allow a Committed Attack kick to Dodge or guess which source attacked', () => {
    const state = combatAdjustments({
      ...base,
      maneuverSelection: {
        kind: 'campaign',
        campaignId: declarationId,
        definitionId: declarationId,
        declarationId,
        assignment: 0,
        definitionRevision: 1,
        label: 'Committed Attack',
        mechanics: { defense: { source: 'committed_attack', penalty: -2, retreat: false } },
      },
    });
    expect(state.defense('dodge', 10)).toBeNull();
    expect(state.defense('dodge', 10, 0, { usedKick: true })).toBeNull();
    expect(state.defense('dodge', 10, 0, { usedKick: false })).toBe(8);
    expect(state.defense('block', 10, 0, { usedToAttack: false })).toBe(8);
    expect(state.defense('block', 10, 0, { usedToAttack: true })).toBeNull();
    expect(state.canRetreat).toBeFalse();
  });
  it.each(Array.from({ length: 8 }, (_, value) => value))(
    'a custom defense mask %i only subtracts',
    (mask) => {
      const kinds = ['dodge', 'parry', 'block'] as const;
      const unavailable = kinds.filter((_, n) => mask & (1 << n));
      const maneuverSelection = {
        kind: 'campaign',
        campaignId: declarationId,
        definitionId: declarationId,
        assignment: 0,
        definitionRevision: 1,
        declarationId,
        label: 'All-Out Attack',
        mechanics: { defense: { unavailable } },
      } as const;
      const state = combatAdjustments({ ...base, maneuverSelection });
      for (const kind of kinds)
        expect(state.defense(kind, 10)).toBe(unavailable.includes(kind) ? null : 10);
      const unconscious = combatAdjustments({
        ...base,
        conditions: ['unconscious'],
        maneuverSelection,
      });
      for (const kind of kinds) expect(unconscious.defense(kind, 10)).toBeNull();
    },
  );
  it('clearing All-Out Attack does not report restored defense eligibility', () => {
    const state = combatAdjustments({
      ...base,
      maneuver: 'All-Out Attack',
      maneuverSelection: { kind: 'clear', declarationId },
    });
    expect(state.defense('dodge', 10)).toBeNull();
    expect(state.reason('dodge')).toContain('No maneuver is tracked');
  });
  it('Move and Attack blocks parry only, and immobility never gains a minimum move', () => {
    const state = combatAdjustments({ ...base, hp: 3, maneuver: 'Move and Attack' });
    expect(state.defense('parry', 10)).toBeNull();
    expect(state.defense('block', 10)).toBe(10);
    expect(state.movement(0)).toBe(0);
  });
  it.each([{ conditions: ['Unconscious'] }, { conditions: ['sleeping'] }, { fp: -12 }])(
    'has no usable defense while incapacitated %j',
    (patch) => {
      const state = combatAdjustments({ ...base, ...patch });
      expect(state.defense('dodge', 10)).toBeNull();
      expect(state.movement(6)).toBe(0);
    },
  );
});
