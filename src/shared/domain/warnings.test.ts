import { describe, expect, it } from 'bun:test';
import { evaluateWarnings, getWarningLabel, listWarningCodes } from './warnings.ts';
import type { CampaignCaps } from './warnings.ts';

const noCaps: CampaignCaps = {
  pointTarget: null,
  disadvantageCap: null,
  quirkCap: null,
};

const okPoints = {
  attributes: 0,
  secondary: 0,
  advantages: 0,
  disadvantages: 0,
  quirks: 0,
  languages: 0,
  skills: 0,
  spells: 0,
  techniques: 0,
  total: 0,
  unspent: 0,
} as const;

const okCaps = { capUsage: { disadvantages: 0, quirks: 0 }, permanentIq: 10, languageCount: 0 };

const okEnc = {
  level: 0 as const,
  label: 'None' as const,
  moveMultiplier: 1,
  dodgePenalty: 0,
  playerWeightLbs: 0,
  basicLift: 20,
  ratio: 0,
};

describe('listWarningCodes', () => {
  it('contains stable codes', () => {
    const codes = listWarningCodes();
    expect(codes).toContain('attr.st.below_minimum');
    expect(codes).toContain('attr.st.very_high');
    expect(codes).toContain('attr.dx.very_high');
    expect(codes).toContain('encumbrance.heavy');
    expect(codes).toContain('encumbrance.x-heavy');
    expect(codes).toContain('disadvantages.over_cap');
    expect(codes).toContain('quirks.over_cap');
    expect(codes).toContain('points.over_target');
    expect(codes).toContain('points.under_target');
  });
});

describe('getWarningLabel', () => {
  it('gives every registered API code an intentional human label', () => {
    const labels = new Map(listWarningCodes().map((code) => [code, getWarningLabel(code)]));

    expect(labels.get('points.over_target')).toBe('Point target exceeded');
    expect(labels.get('points.under_target')).toBe('Unspent points');
    expect(labels.get('disadvantages.over_cap')).toBe('Disadvantage cap exceeded');
    expect(labels.get('quirks.over_cap')).toBe('Quirk cap exceeded');
    expect(labels.get('encumbrance.over_carry_cap')).toBe('Carry limit exceeded');
    expect(labels.get('hp.mod_out_of_range')).toBe('HP modifier out of range');
    expect(labels.get('fp.mod_out_of_range')).toBe('FP modifier out of range');
    for (const [code, label] of labels) {
      expect(label.trim().length).toBeGreaterThan(0);
      expect(label).not.toBe(code);
    }
  });

  it('humanizes unknown persisted codes instead of leaking API syntax', () => {
    expect(getWarningLabel('legacy.some_old-warning')).toBe('Legacy: Some old warning');
  });
});

describe('evaluateWarnings', () => {
  it('emits no warnings for a typical character with no campaign caps', () => {
    expect(
      evaluateWarnings({
        ...okCaps,
        attrs: { st: 10, dx: 10, iq: 10, ht: 10, hpMod: 0, fpMod: 0 },
        points: okPoints,
        encumbrance: okEnc,
        campaign: noCaps,
      }),
    ).toEqual([]);
  });

  it('warns on ST below 1', () => {
    const ws = evaluateWarnings({
      ...okCaps,
      attrs: { st: 0, dx: 10, iq: 10, ht: 10, hpMod: 0, fpMod: 0 },
      points: okPoints,
      encumbrance: okEnc,
      campaign: noCaps,
    });
    expect(ws.find((w) => w.code === 'attr.st.below_minimum')).toBeDefined();
  });

  it('notes IQ above 20', () => {
    const ws = evaluateWarnings({
      ...okCaps,
      attrs: { st: 10, dx: 10, iq: 21, ht: 10, hpMod: 0, fpMod: 0 },
      points: okPoints,
      encumbrance: okEnc,
      campaign: noCaps,
    });
    const warning = ws.find((w) => w.code === 'attr.iq.very_high');
    expect(warning?.severity).toBe('note');
  });

  it('does not flag ST above 20 because B14 explicitly exempts it', () => {
    const ws = evaluateWarnings({
      ...okCaps,
      attrs: { st: 30, dx: 10, iq: 10, ht: 10, hpMod: 0, fpMod: 0 },
      points: okPoints,
      encumbrance: okEnc,
      campaign: noCaps,
    });
    expect(ws.find((w) => w.code === 'attr.st.very_high')).toBeUndefined();
  });

  it('warns when encumbrance level is Heavy', () => {
    const ws = evaluateWarnings({
      ...okCaps,
      attrs: { st: 10, dx: 10, iq: 10, ht: 10, hpMod: 0, fpMod: 0 },
      points: okPoints,
      encumbrance: { ...okEnc, level: 3, label: 'Heavy', moveMultiplier: 0.4, dodgePenalty: -3 },
      campaign: noCaps,
    });
    expect(ws.find((w) => w.code === 'encumbrance.heavy')).toBeDefined();
  });

  it('warns when total points exceed campaign target', () => {
    const ws = evaluateWarnings({
      ...okCaps,
      attrs: { st: 10, dx: 10, iq: 10, ht: 10, hpMod: 0, fpMod: 0 },
      points: { ...okPoints, total: 175 },
      encumbrance: okEnc,
      campaign: { ...noCaps, pointTarget: 150 },
    });
    expect(ws.find((w) => w.code === 'points.over_target')).toBeDefined();
  });

  it('notes when total points are under target', () => {
    const ws = evaluateWarnings({
      ...okCaps,
      attrs: { st: 10, dx: 10, iq: 10, ht: 10, hpMod: 0, fpMod: 0 },
      points: { ...okPoints, total: 120 },
      encumbrance: okEnc,
      campaign: { ...noCaps, pointTarget: 150 },
    });
    expect(ws.find((w) => w.code === 'points.under_target')?.severity).toBe('note');
  });

  it('warns when quirks exceed default cap of 5', () => {
    const ws = evaluateWarnings({
      ...okCaps,
      attrs: { st: 10, dx: 10, iq: 10, ht: 10, hpMod: 0, fpMod: 0 },
      points: { ...okPoints, quirks: -6 },
      capUsage: { disadvantages: 0, quirks: 6 },
      encumbrance: okEnc,
      campaign: noCaps,
    });
    expect(ws.find((w) => w.code === 'quirks.over_cap')).toBeDefined();
  });

  it('warns when disadvantage cap is exceeded', () => {
    const ws = evaluateWarnings({
      ...okCaps,
      attrs: { st: 10, dx: 10, iq: 10, ht: 10, hpMod: 0, fpMod: 0 },
      points: { ...okPoints, disadvantages: -75 },
      capUsage: { disadvantages: 75, quirks: 0 },
      encumbrance: okEnc,
      campaign: { ...noCaps, disadvantageCap: 50 },
    });
    expect(ws.find((w) => w.code === 'disadvantages.over_cap')).toBeDefined();
  });

  it('warns when the HP modifier exceeds ±30% of ST (B16)', () => {
    const ws = evaluateWarnings({
      ...okCaps,
      attrs: { st: 10, dx: 10, iq: 10, ht: 10, hpMod: 4, fpMod: 0 },
      points: okPoints,
      encumbrance: okEnc,
      campaign: noCaps,
    });
    expect(ws.find((w) => w.code === 'hp.mod_out_of_range')).toBeDefined();
    // ±3 for ST 10 is legal.
    const ok = evaluateWarnings({
      ...okCaps,
      attrs: { st: 10, dx: 10, iq: 10, ht: 10, hpMod: 3, fpMod: 0 },
      points: okPoints,
      encumbrance: okEnc,
      campaign: noCaps,
    });
    expect(ok.find((w) => w.code === 'hp.mod_out_of_range')).toBeUndefined();
  });

  it('warns when the FP modifier exceeds ±30% of HT (B16)', () => {
    const ws = evaluateWarnings({
      ...okCaps,
      attrs: { st: 10, dx: 10, iq: 10, ht: 10, hpMod: 0, fpMod: -4 },
      points: okPoints,
      encumbrance: okEnc,
      campaign: noCaps,
    });
    expect(ws.find((w) => w.code === 'fp.mod_out_of_range')).toBeDefined();
  });

  it('warns that an exceptional back load costs 1 FP/second between 10× and 15× BL', () => {
    const ws = evaluateWarnings({
      ...okCaps,
      attrs: { st: 10, dx: 10, iq: 10, ht: 10, hpMod: 0, fpMod: 0 },
      points: okPoints,
      encumbrance: {
        ...okEnc,
        level: 4,
        label: 'X-Heavy',
        moveMultiplier: 0.2,
        dodgePenalty: -4,
        playerWeightLbs: 220,
        ratio: 11,
      },
      campaign: noCaps,
    });
    expect(ws.find((w) => w.code === 'encumbrance.over_carry_cap')?.message).toContain(
      'carrying on the back allows X-Heavy Move, costing 1 FP per second',
    );
  });

  it('warns that loads above 15×BL exceed carrying-on-back capacity', () => {
    const ws = evaluateWarnings({
      ...okCaps,
      attrs: { st: 10, dx: 10, iq: 10, ht: 10, hpMod: 0, fpMod: 0 },
      points: okPoints,
      encumbrance: {
        ...okEnc,
        level: 4,
        label: 'X-Heavy',
        moveMultiplier: 0.2,
        dodgePenalty: -4,
        playerWeightLbs: 301,
        ratio: 15.05,
      },
      campaign: noCaps,
    });
    expect(ws.find((w) => w.code === 'encumbrance.over_carry_cap')?.message).toContain(
      'exceeds carrying-on-back capacity',
    );
  });

  it('skips dismissed codes', () => {
    const ws = evaluateWarnings(
      {
        ...okCaps,
        attrs: { st: 0, dx: 10, iq: 10, ht: 10, hpMod: 0, fpMod: 0 },
        points: okPoints,
        encumbrance: okEnc,
        campaign: noCaps,
      },
      new Set(['attr.st.below_minimum']),
    );
    expect(ws.find((w) => w.code === 'attr.st.below_minimum')).toBeUndefined();
  });
});
