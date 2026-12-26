import { describe, expect, it } from 'bun:test';
import { computeCapUsage, computePointBreakdown } from './characterCalc.ts';
import { buildCharacterDetail } from './characterDetail.ts';
import { sheetInput } from './situationFixture.ts';

const attrs = {
  st: 10,
  dx: 10,
  iq: 10,
  ht: 10,
  hpMod: 0,
  willMod: 0,
  perMod: 0,
  fpMod: 0,
  speedQuarterMod: 0,
  moveMod: 0,
  tempEffects: [],
  dodgeMod: 0,
  parryMod: 0,
  blockMod: 0,
  drMod: 0,
  frightCheckMod: 0,
};
// B260's Mage: ST 9 and Per 10 at IQ 13, plus 30 points of chosen disadvantages.
const mage = { ...attrs, st: 9, iq: 13, perMod: -3 };
const chosen = [
  { kind: 'disadvantage' as const, points: -15 },
  { kind: 'disadvantage' as const, points: -15 },
  { kind: 'quirk' as const, points: -1 },
  { kind: 'advantage' as const, points: 35 },
];

describe('disadvantage cap usage', () => {
  it('counts an ordinary Mage as 55, with quirks separate', () => {
    expect(computeCapUsage(mage, chosen)).toEqual({ disadvantages: 55, quirks: 1 });
  });

  it('counts each lowered purchase and language deficit without netting positives', () => {
    expect(
      computeCapUsage(
        { ...attrs, dx: 12, hpMod: -1, willMod: 2, speedQuarterMod: -1, moveMod: -1 },
        [{ kind: 'advantage', points: 20 }],
        [{ points: -3 }, { points: 6 }],
      ),
    ).toEqual({ disadvantages: 15, quirks: 0 });
  });

  it('leaves campaign-required disadvantages out of the limit but not out of the total', () => {
    const traits = [
      { kind: 'disadvantage' as const, points: -15, disadvantageLimitExempt: true },
      { kind: 'disadvantage' as const, points: -10, disadvantageLimitExempt: false },
      { kind: 'quirk' as const, points: -1, disadvantageLimitExempt: true },
    ];
    expect(computeCapUsage(attrs, traits)).toEqual({ disadvantages: 10, quirks: 1 });
    expect(computePointBreakdown(attrs, traits, []).disadvantages).toBe(-25);
  });

  it('leaves the signed point ledger and Available math unchanged', () => {
    const points = computePointBreakdown(mage, chosen, [], [{ points: -3 }], [], [], 150);
    expect(points.disadvantages).toBe(-30);
    expect(points.languages).toBe(-3);
    expect(points.total).toBe(-10 + 60 - 15 + 35 - 30 - 1 - 3);
    expect(points.unspent).toBe(150 - points.total);
  });
});

const stamps = { createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z' };
const language = {
  id: 'l',
  characterId: 'c',
  name: 'Trade Cant',
  spokenFluency: 'native' as const,
  writtenFluency: 'none' as const,
  points: -3,
  notes: null,
  libraryLanguageId: null,
  ...stamps,
};

function warnings(iq: number, disadvantageCap: number, dismissed: string[] = []) {
  const base = sheetInput({});
  return buildCharacterDetail({
    ...base,
    character: { ...base.character, iq, dismissedWarnings: dismissed },
    traits: [],
    skills: [],
    languages: [language],
    campaign: { pointTarget: 100, disadvantageCap, quirkCap: null },
  }).warnings;
}

describe('sheet warnings', () => {
  it('warns with the counted total, and dismissal is the GM exemption', () => {
    // IQ 8 is −40, the illiterate native tongue −3.
    const over = warnings(8, 42).find((w) => w.code === 'disadvantages.over_cap');
    expect(over?.message).toContain('43 points');
    expect(warnings(8, 43).map((w) => w.code)).not.toContain('disadvantages.over_cap');
    expect(warnings(8, 0, ['disadvantages.over_cap']).map((w) => w.code)).not.toContain(
      'disadvantages.over_cap',
    );
  });

  it('flags languages below IQ 6 only', () => {
    expect(warnings(5, 200).map((w) => w.code)).toContain('languages.iq_too_low');
    expect(warnings(6, 200).map((w) => w.code)).not.toContain('languages.iq_too_low');
  });
});
