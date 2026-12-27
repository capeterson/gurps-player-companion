import { describe, expect, it } from 'bun:test';
import { campaignHouseRules } from '../schemas/campaign.ts';
import type { LibraryManeuverOut } from '../schemas/maneuver.ts';
import { applyHouseRuleSet, normalizeHouseRuleSettings } from './campaignRules.ts';
import { combatAdjustments } from './combatAdjustments.ts';
import {
  maneuverIdentity,
  maneuverProcedures,
  resolveManeuver,
  resolveManeuverIntent,
} from './maneuvers.ts';

const campaignId = '00ab0000-0000-4000-8000-000000000001';
const definitionId = '00ab0000-0000-4000-8000-000000000002';
const declarationId = '00ab0000-0000-4000-8000-000000000003';
const triggerId = '00ab0000-0000-4000-8000-000000000004';
const context = { campaignId, assignment: 4 };
const intent = { declarationId, assignment: 4, previousId: null };
const definition: LibraryManeuverOut = {
  id: definitionId,
  name: 'All-Out Attack',
  campaignId,
  revision: 5,
  mechanics: { defense: { unavailable: ['parry'] } },
  createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-01T00:00:00.000Z',
};

describe('maneuver declarations', () => {
  it('distinguishes a colliding campaign label, explicit Custom, and legacy status', () => {
    const custom = resolveManeuverIntent(
      { ...intent, kind: 'custom', label: 'All-Out Attack' },
      context,
    );
    const campaign = resolveManeuverIntent(
      { ...intent, kind: 'campaign', campaignId, definitionId, definitionRevision: 5 },
      { ...context, definition },
    );
    const legacy = resolveManeuver('All-Out Attack');
    expect(legacy.mechanics.defense?.unavailable).toEqual(['dodge', 'parry', 'block']);
    expect(resolveManeuver('All-Out Attack', custom).mechanics.defense).toBeUndefined();
    expect(resolveManeuver('All-Out Attack', campaign).mechanics.defense?.unavailable).toEqual([
      'parry',
    ]);
    expect(resolveManeuver('All-Out Concentrate').mechanics.defense).toBeUndefined();
  });

  it('rejects a stale revision and an older campaign assignment even when the campaign matches again', () => {
    const request = {
      ...intent,
      kind: 'campaign' as const,
      campaignId,
      definitionId,
      definitionRevision: 5,
    };
    expect(() =>
      resolveManeuverIntent(request, { ...context, definition: { ...definition, revision: 6 } }),
    ).toThrow(/edited/);
    expect(() => resolveManeuverIntent(request, { ...context, assignment: 6, definition })).toThrow(
      /changed campaigns/,
    );
  });

  it('independently gates optional options and retains a pinned accepted selection when disabled', () => {
    const request = {
      ...intent,
      kind: 'catalog' as const,
      key: 'all_out_concentrate',
      scope: { campaignId, source: 'revised' as const },
    };
    expect(() => resolveManeuverIntent(request, context)).toThrow(/no longer enabled/);
    const current = resolveManeuverIntent(request, {
      ...context,
      options: { all_out_concentrate: 'revised' },
    });
    expect(resolveManeuverIntent(request, { ...context, current })).toBe(current);
    expect(resolveManeuver(undefined, current).mechanics.defense?.unavailable).toEqual([
      'dodge',
      'parry',
      'block',
    ]);
    expect(() =>
      resolveManeuverIntent(
        { ...request, declarationId: triggerId, previousId: declarationId },
        { ...context, current },
      ),
    ).toThrow(/no longer enabled/);
  });

  it('retains accepted options but refuses an unaccepted offline choice when its source changed', () => {
    const committed = {
      ...intent,
      kind: 'catalog' as const,
      key: 'committed_attack',
      variant: 'determined',
      scope: { campaignId, source: 'revised' as const },
    };
    const selection = resolveManeuverIntent(committed, {
      ...context,
      options: { committed_attack: 'revised' },
    });
    expect(selection).toMatchObject({
      source: 'revised',
      mechanics: { movement: { allowance: 'step' } },
    });
    expect(() =>
      resolveManeuverIntent(committed, {
        ...context,
        options: { committed_attack: 'martial_arts' },
      }),
    ).toThrow(/rules source changed/);
    const two = resolveManeuverIntent(
      {
        ...committed,
        variant: 'strong_two_steps',
      },
      { ...context, options: { committed_attack: 'revised' } },
    );
    expect(two).toMatchObject({ mechanics: { movement: { allowance: 'two_steps' } } });
    const combined = {
      hp: 10,
      maxHp: 10,
      fp: 10,
      maxFp: 10,
      posture: 'standing' as const,
      conditions: [],
      maneuver: null,
    };
    expect(combatAdjustments({ ...combined, maneuverSelection: selection }).movement(6)).toBe(1);
    expect(combatAdjustments({ ...combined, maneuverSelection: two }).movement(6)).toBe(2);
    expect(combatAdjustments({ ...combined, maneuverSelection: two }).movement(0)).toBe(0);
  });

  it('offers opt-in effort and contact procedures only where the choice applies', () => {
    const policy = {
      giant_step: 'revised',
      close_contact: 'revised',
      feverish_defense: 'revised',
    } as const;
    expect(maneuverProcedures('move', policy).map(({ option }) => option)).not.toContain(
      'giant_step',
    );
    expect(maneuverProcedures('attack', policy)).toContainEqual(
      expect.objectContaining({
        optionLabel: 'Giant Step',
        guidance: expect.stringContaining('1 FP'),
      }),
    );
    expect(maneuverProcedures('all_out_attack', policy, 'melee_determined')).toEqual([]);
    expect(maneuverProcedures('all_out_attack', policy, 'ranged_determined')).toContainEqual(
      expect.objectContaining({
        optionLabel: 'Close-Contact Shots',
        guidance: expect.stringContaining('+4 instead of +1'),
      }),
    );
    expect(maneuverProcedures('all_out_defense', policy, 'dodge')).toContainEqual(
      expect.objectContaining({
        optionLabel: 'Feverish Defense',
        guidance: expect.stringContaining('add +2'),
      }),
    );
  });

  it('switching a house-rule preset does not turn off a published combat option', () => {
    const before = campaignHouseRules.parse({ combatOptions: { ma_stop_hit: 'martial_arts' } });
    for (const preset of ['none', 'j_talisar', 'custom'] as const) {
      const changed = normalizeHouseRuleSettings(applyHouseRuleSet(before, preset));
      expect(changed.combatOptions?.ma_stop_hit).toBe('martial_arts');
    }
    expect(
      campaignHouseRules.safeParse({ combatOptions: { mental_defense: 'martial_arts' } }).success,
    ).toBeFalse();
  });

  it('converting Wait preserves its identity for the same turn but invalidates rolls opened while waiting', () => {
    const waiting = resolveManeuverIntent(
      {
        ...intent,
        kind: 'catalog',
        key: 'wait',
        wait: {
          trigger: 'The opponent steps into reach',
          response: 'all_out_attack',
          variant: 'melee_determined',
        },
      },
      context,
    );
    const trigger = {
      kind: 'trigger_wait' as const,
      declarationId: triggerId,
      previousId: declarationId,
      assignment: 4,
      defended: true,
    };
    expect(() => resolveManeuverIntent(trigger, { ...context, current: waiting })).toThrow(
      /After an active defense/,
    );
    const triggered = resolveManeuverIntent(
      { ...trigger, defended: false },
      { ...context, current: waiting },
    );
    expect(triggered.declarationId).toBe(waiting.declarationId);
    expect(maneuverIdentity(null, triggered)).not.toBe(maneuverIdentity(null, waiting));
    const state = combatAdjustments({
      hp: 10,
      maxHp: 10,
      fp: 10,
      maxFp: 10,
      posture: 'standing',
      conditions: [],
      maneuver: 'Wait',
      maneuverSelection: triggered,
    });
    expect(state.defense('dodge', 9)).toBeNull();
    expect(state.attack({ ranged: false }).skillBonus).toBe(4);
    expect(state.movement(5)).toBe(3);
  });
});
