import { describe, expect, it } from 'bun:test';
import type { BuildNode, BuildTarget } from '../../schemas/buildTemplate.ts';
import { characterRace } from '../../schemas/race.ts';
import { legacyTraitCalculation } from '../calculation.ts';
import { Example, applied, buy, entry, id, ready, review, select, stat } from './fixtures.ts';

const trait = (
  name: string,
  more: Partial<Extract<BuildTarget, { kind: 'trait' }>> = {},
): BuildTarget => ({ kind: 'trait', traitKind: 'advantage', entry: entry(name), ...more });

describe('choices and consent', () => {
  it('Harbor Runner: signed credit on fresh, partially met and fully met plans', () => {
    const f = new Example();
    const input = f.input(
      [
        stat('dx', 1, 'adjustment'),
        f.trait('Quay', 5),
        { kind: 'spend', id: 'debts', points: -5, children: ['watch', 'dues'] },
        f.trait('watch', -5),
        f.trait('dues', -10),
      ],
      [select('watch')],
      {},
      20,
    );
    const fresh = ready(input).review;
    expect(fresh).toMatchObject({
      creationConfirmationRequired: true,
      matchedPoints: 0,
      customizedPoints: 20,
      after: { available: 130 },
    });
    const once = applied(input);
    const partial = {
      ...once,
      sheet: { ...once.sheet, traits: once.sheet.traits.filter((t) => t.points > 0) },
    };
    expect(ready(partial).review).toMatchObject({
      creationConfirmationRequired: true,
      before: { total: 25 },
      matchedPoints: 25,
      after: { total: 20 },
    });
    once.sheet.character.earnedPoints = 4;
    expect(review(once)).toMatchObject({
      review: { state: 'unchanged', matchedPoints: 20, after: { total: 20, available: 134 } },
      writes: [],
    });
    input.answers.decisions = [select('dues')];
    expect(review(input).review.state).toBe('blocked');
    input.answers.decisions.push({
      id: 'adjust',
      action: 'adjust_group',
      nodeId: 'debts',
      unit: 'points',
      value: -10,
    });
    expect(ready(input).review.customizedPoints).toBe(15);
  });
  it('checks reductions separately from net change, including a lowered adjustment at the same score', () => {
    const f = new Example();
    const input = f.input([stat('iq', 11), stat('per', 10), f.trait('burden', -15)]);
    expect(ready(input).review).toMatchObject({
      creationConfirmationRequired: true,
      before: { total: 0 },
      after: { total: 0 },
    });
    for (const earned of [-1, 1]) {
      input.sheet.character.earnedPoints = earned;
      input.answers.decisions = [{ id: 'skip', nodeId: 'burden', action: 'skip' }];
      expect(review(input)).toMatchObject({
        review: {
          state: 'blocked',
          changes: [
            { delta: 20, reduction: false },
            { delta: -5, reduction: true },
          ],
        },
        writes: [],
      });
      input.answers.decisions.push({ id: 'other', nodeId: 'per', action: 'skip' });
      expect(ready(input).review.creationConfirmationRequired).toBe(false);
    }
  });
  it('keeps a purchased secondary adjustment when its base rises during a build', () => {
    const f = new Example();
    f.sheet.character.perMod = 1;
    f.sheet.character.earnedPoints = 1;
    const input = f.input([stat('iq', 11), stat('per', 11)]);
    expect(ready(input)).toMatchObject({
      review: { creationConfirmationRequired: false, after: { total: 25 } },
      writes: [{ kind: 'stats', values: { iq: 11 } }],
    });
    input.answers.decisions = [select('per', { resolution: 'use_template' })];
    expect(review(input).review.state).toBe('blocked');
    input.answers.decisions = [select('per', { resolution: 'keep_mine' })];
    const once = applied(input);
    expect(once.sheet.character.perMod).toBe(1);
    expect(review(once).review.state).toBe('unchanged');
  });
  it('reprices an absolute secondary against the retained primary without inventing credit', () => {
    const f = new Example();
    f.sheet.character.iq = 12;
    const input = f.input([stat('iq', 11), stat('per', 13)]);
    expect(ready(input).review).toMatchObject({
      customizedPoints: 45,
      matchedPoints: 40,
      lines: [
        { targetPoints: 40, matchedPoints: 40 },
        { targetPoints: 5, matchedPoints: 0 },
      ],
      after: { total: 45 },
    });
    expect(review(applied(input)).review).toMatchObject({ state: 'unchanged', matchedPoints: 45 });
  });
  it('does not let a package of checks alone fill a choice slot', () => {
    const f = new Example();
    const input = f.input(
      [
        f.trait('Watch', 5),
        { kind: 'choose', id: 'choice', min: 1, max: 1, children: ['package'] },
        { kind: 'all', id: 'package', children: ['check'] },
        { kind: 'check', id: 'check', target: trait('Watch') },
      ],
      [select('package')],
    );
    expect(review(input).review).toMatchObject({
      state: 'blocked',
      issues: [{ kind: 'unanswered', nodeId: 'choice' }],
    });
  });
  it('does not count a language Check toward its enclosing point pool', () => {
    const f = new Example();
    const tongue = f.language('River');
    if (tongue.kind !== 'buy') throw new Error('Expected a language purchase');
    const input = f.input(
      [
        { kind: 'spend', id: 'pool', points: 4, children: ['pair'] },
        { kind: 'all', id: 'pair', children: ['River', 'check'] },
        tongue,
        { kind: 'check', id: 'check', target: tongue.target },
      ],
      [select('pair')],
    );
    expect(ready(input).review.lines.map((l) => l.targetPoints)).toEqual([4, 0]);
    const pool = input.template.plan.nodes.find((n) => n.kind === 'spend');
    if (pool?.kind !== 'spend') throw new Error('Missing pool');
    pool.points = 8;
    expect(review(input).review.state).toBe('blocked');
  });
  it('ignores an inactive unavailable rule, rejects active missing or unavailable answers and preserves additions', () => {
    const f = new Example();
    const nodes: BuildNode[] = [
      { id: 'choose', kind: 'choose', min: 1, max: 1, children: ['pack', 'other'] },
      { id: 'pack', kind: 'all', children: ['bad'] },
      buy('bad', trait('missing')),
      f.trait('other', 3),
    ];
    const input = f.input(nodes, [select('bad')]);
    expect(review(input).review.state).toBe('blocked');
    input.answers.decisions.push(select('pack'));
    expect(review(input).review.issues.some((i) => i.kind === 'unavailable')).toBe(true);
    input.answers.decisions = [
      select('other'),
      select('bad'),
      {
        id: 'add',
        action: 'add',
        nodeId: 'root',
        target: { kind: 'stat', axis: 'st', value: 1, basis: 'add' },
      },
    ];
    expect(ready(input).review.after.total).toBe(13);
  });
  it('same edition and immutable decisions; timestamps, row order and irrelevant entries do not affect the basis', () => {
    const f = new Example();
    const input = f.input([f.trait('reason', 5), f.trait('rescue', 2)]);
    const original = ready(input).review.basis;
    input.template.revision = -1;
    Object.assign(input.template, {
      description: null,
      printedPoints: null,
      restricted: false,
      role: 'definition',
      preferredEdition: false,
      status: 'complete',
    });
    input.template.updatedAt = '2025-12-12T01:12:33Z';
    f.trait('unrelated', 3);
    f.catalog.traits.reverse();
    expect(ready(input).review.basis).toBe(original);
    const rescue = f.catalog.traits[1];
    if (!rescue) throw new Error('Missing fixture trait');
    rescue.description = 'Changed the purchase';
    expect(ready(input).review.basis).not.toBe(original);
    expect(review({ ...input, complete: false })).toMatchObject({
      review: { state: 'blocked', after: null },
      writes: [],
    });
    rescue.sourceId = id(8);
    expect(review(input).review.state).toBe('blocked');
  });
  it('quarters precede Move and adjustment follows planned IQ even when listed first', () => {
    const f = new Example();
    const input = f.input([
      stat('move', 7),
      stat('speedQuarter', 23),
      stat('dx', 11),
      stat('will', -1, 'adjustment'),
      stat('iq', 12),
    ]);
    expect(ready(input).writes).toEqual([
      { kind: 'stats', values: { dx: 11, iq: 12, willMod: -1, speedQuarterMod: 2, moveMod: 2 } },
    ]);
    expect(review(f.input([stat('iq', 20), stat('per', 1, 'adjustment')])).review.state).toBe(
      'blocked',
    );
  });
});

describe('traits and allowances', () => {
  for (const [roll, expected] of [
    [6, -10],
    [9, -7],
    [12, -5],
    [15, -2],
  ] as const)
    it(`B120–121 self-control ${roll}`, () => {
      const f = new Example();
      f.trait('urge', -5);
      const input = f.input(
        [buy('urge', trait('urge', { traitKind: 'disadvantage', selfControl: [6, 9, 12, 15] }))],
        [select('urge', { selfControl: roll })],
      );
      expect(ready(input).review.after.total).toBe(expected);
      const next = applied(input);
      expect(review(next).review.state).toBe('unchanged');
      next.answers.decisions = [select('urge', { selfControl: roll === 6 ? 9 : 6 })];
      expect(review(next).review.state).toBe('blocked');
    });
  it('does not exchange variants, relink by name or discard notes silently, and gates either side of a replacement', () => {
    const f = new Example();
    f.trait('gift', 10, {
      variants: [{ name: 'spring' }, { name: 'winter', pointCostMultiplier: 2 }],
    });
    const input = applied(
      f.input(
        [buy('gift', trait('gift', { variants: ['spring', 'winter'] }))],
        [select('gift', { variant: 'spring' })],
      ),
    );
    const old = input.sheet.traits[0];
    if (!old) throw new Error('Missing fixture trait');
    old.notes = 'Retain this promise';
    old.disadvantageLimitExempt = true;
    input.answers.decisions = [select('gift', { variant: 'winter' })];
    expect(review(input).review.state).toBe('blocked');
    input.answers.decisions = [select('gift', { variant: 'winter', resolution: 'keep_mine' })];
    expect(review(input).review.state).toBe('unchanged');
    input.answers.decisions = [select('gift', { variant: 'winter', resolution: 'use_template' })];
    expect(ready(input)).toMatchObject({
      review: { creationConfirmationRequired: true },
      writes: [
        {
          kind: 'trait',
          operation: 'update',
          id: old.id,
          value: {
            notes: old.notes,
            points: 20,
            variantName: 'winter',
            disadvantageLimitExempt: true,
          },
        },
      ],
    });
    input.sheet.character.earnedPoints = 1;
    expect(review(input).review.state).toBe('blocked');
    old.libraryTraitId = null;
    input.answers.decisions = [select('gift', { variant: 'spring' })];
    expect(review(input).review.state).toBe('blocked');
  });
  it('protects the calculated Magery 0 price from both percent and flat limitations', () => {
    const f = new Example();
    const gift = f.trait('Shore Magery', 0, {
      calculation: legacyTraitCalculation(5, 10),
      availableModifiers: [
        { name: 'Mist', category: 'limitation', costType: 'percent', costValue: -40 },
        { name: 'Tide', category: 'limitation', costType: 'flat', costValue: -10 },
      ],
    });
    const input = f.input(
      [gift],
      [select(gift.id, { value: 2, modifiers: [{ rule: { localKey: 'Mist' } }] })],
    );
    expect(ready(input).review.after.total).toBe(17);
    input.answers.decisions = [
      select(gift.id, { value: 0, modifiers: [{ rule: { localKey: 'Tide' } }] }),
    ];
    expect(ready(input).review.after.total).toBe(5);
    expect(review(applied(input)).review.state).toBe('unchanged');
  });
  it('prices the racial match and the remaining trait levels with the declared calculation', () => {
    const f = new Example();
    f.sheet.character.race = characterRace.parse({
      snapshot: {
        name: 'Mist',
        description: null,
        sources: [],
        points: 7,
        traits: [{ key: 'ward', name: 'Ward', level: 1, points: 7 }],
      },
    });
    const gift = f.trait('Ward', 0, { calculation: legacyTraitCalculation(2, 5) });
    const input = f.input([gift], [select('Ward', { value: 3 })]);
    expect(ready(input)).toMatchObject({
      review: { matchedPoints: 7, customizedPoints: 17, after: { total: 17 } },
      writes: [{ kind: 'trait', value: { level: 2, points: 10 } }],
    });
    expect(review(applied(input)).review.state).toBe('unchanged');
  });
  it('requires consent to drop a trait level even when the replacement costs more', () => {
    const f = new Example();
    const gift = f.trait('Gift', 0, { pointsPerLevel: 5 });
    const input = applied(f.input([gift], [select('Gift', { value: 2 })]));
    const source = f.catalog.traits[0];
    if (!source) throw new Error('Missing fixture trait');
    source.pointsPerLevel = null;
    source.basePoints = 15;
    input.answers.decisions = [];
    expect(review(input).review.state).toBe('blocked');
    input.answers.decisions = [select('Gift', { resolution: 'use_template' })];
    expect(ready(input).review).toMatchObject({
      creationConfirmationRequired: true,
      changes: [{ delta: 5, reduction: true }],
    });
    input.sheet.character.earnedPoints = -1;
    expect(review(input).review.state).toBe('blocked');
  });
  it('preserves a personal trait name, notes and custom effects when raising its level', () => {
    const f = new Example();
    const input = applied(f.input([f.trait('Ward', 0, { pointsPerLevel: 5 })]));
    const row = input.sheet.traits[0];
    if (!row) throw new Error('Missing fixture trait');
    row.name = 'My ward';
    row.notes = 'Family heirloom';
    row.customEffects = [{ target: 'dr', value: 1, scaling: 'per_level' }];
    input.answers.decisions = [select('Ward', { value: 2 })];
    expect(applied(input).sheet.traits[0]).toMatchObject({
      name: row.name,
      notes: row.notes,
      customEffects: row.customEffects,
      level: 2,
      points: 10,
    });
  });
  it('opposites cannot cancel, and a Check can reuse an existing purchase without spending it twice', () => {
    const f = new Example();
    const plus = f.trait('Status', 10);
    const input = f.input([plus, { kind: 'check', id: 'check', target: trait('Status') }]);
    expect(ready(input).review.customizedPoints).toBe(10);
    const next = applied(input);
    const old = next.sheet.traits[0];
    if (!old) throw new Error('Missing fixture trait');
    old.kind = 'disadvantage';
    old.points = -10;
    next.answers.mode = 'combine';
    expect(review(next).review.state).toBe('blocked');
  });
  it('checks the other native half already on the character, even outside the plan', () => {
    const f = new Example();
    f.language('gestures', true);
    const first = applied(
      f.input(
        [
          buy('sign', {
            kind: 'language',
            entry: entry('gestures'),
            spoken: ['native'],
            written: ['n/a'],
          }),
        ],
        [select('sign')],
        { nativeSpoken: { answerId: 'sign' } },
      ),
    );
    f.sheet = first.sheet;
    f.language('letters');
    const input = f.input(
      [
        buy('text', {
          kind: 'language',
          entry: entry('letters'),
          spoken: ['none'],
          written: ['native'],
        }),
        f.trait('Mute', -25),
      ],
      [select('text'), { id: 'skip', nodeId: 'Mute', action: 'skip' }],
      { nativeWritten: { answerId: 'text' } },
    );
    expect(review(input)).toMatchObject({
      review: { state: 'blocked', issues: [{ kind: 'illegal' }] },
      writes: [],
    });
    input.answers.decisions.pop();
    expect(ready(input).review.lines[0]?.targetPoints).toBe(0);
  });
  it('splits signed and written halves exactly once, even on reapplication', () => {
    const f = new Example();
    f.language('gestures', true);
    f.language('letters');
    const input = f.input(
      [
        buy('sign', {
          kind: 'language',
          entry: entry('gestures'),
          spoken: ['native'],
          written: ['n/a'],
        }),
        buy('text', {
          kind: 'language',
          entry: entry('letters'),
          spoken: ['none'],
          written: ['native'],
        }),
        f.trait('Deafness', -20),
      ],
      [select('text'), select('sign')],
      { nativeSpoken: { answerId: 'sign' }, nativeWritten: { answerId: 'text' } },
    );
    expect(ready(input).review.lines.map((l) => l.targetPoints)).toEqual([0, 0, -20]);
    expect(review(applied(input)).review.state).toBe('unchanged');
    input.answers.decisions.push({ id: 'omit', nodeId: 'Deafness', action: 'skip' });
    expect(review(input).review.state).toBe('blocked');
  });
  it('does not interpret an above-list saved language price as a native allowance', () => {
    const f = new Example();
    const input = applied(f.input([f.language('Reef')]));
    const row = input.sheet.languages[0];
    if (!row) throw new Error('Missing fixture language');
    row.points = 7;
    expect(review(input).review).toMatchObject({
      state: 'unchanged',
      matchedPoints: 7,
      after: { total: 7 },
    });
  });
  it('validates a native half against the chosen owned row, not the first candidate', () => {
    const f = new Example();
    const input = applied(
      f.input([f.language('Harbor')], [select('Harbor')], {
        nativeWritten: { answerId: 'Harbor' },
      }),
    );
    const row = input.sheet.languages[0];
    if (!row) throw new Error('Missing fixture language');
    input.sheet.languages.push({ ...row, id: id(7), writtenFluency: 'n/a', points: 2 });
    input.answers.decisions = [select('Harbor', { ownedId: row.id })];
    expect(review(input).review.state).toBe('unchanged');
  });
  it('checks language eligibility on the finished permanent sheet, regardless of row order', () => {
    const f = new Example();
    f.sheet.character.iq = 5;
    const input = f.input([
      f.language('Harbor'),
      f.trait('Insight', 10, { effects: [{ target: 'iq', value: 1, scaling: 'flat' }] }),
    ]);
    expect(ready(input).review.lines[0]?.targetPoints).toBe(4);
    const source = f.catalog.traits[0];
    if (!source) throw new Error('Missing fixture trait');
    f.sheet.character.iq = 6;
    source.effects = [{ target: 'iq', value: -1, scaling: 'flat' }];
    expect(review(input).review.state).toBe('blocked');
  });
  it('only one culture can be home; paid familiarities cost one or two points', () => {
    const f = new Example();
    const home = f.trait('Shore', 1, { kind: 'cultural_familiarity' });
    const inland = f.trait('Inland', 1, { kind: 'cultural_familiarity' });
    f.trait('Scale', 2, { kind: 'cultural_familiarity' });
    expect(review(f.input([home, inland])).review.state).toBe('blocked');
    const input = f.input([
      home,
      buy('Inland', { kind: 'culture', entry: entry('Inland'), origin: 'same_species' }),
      buy('Scale', { kind: 'culture', entry: entry('Scale'), origin: 'other_species' }),
    ]);
    expect(ready(input).review.lines.map((l) => l.targetPoints)).toEqual([0, 1, 2]);
    expect(review(applied(input)).review.state).toBe('unchanged');
  });
  it('native allowance is not inferred from fluency, and cannot be claimed twice or at IQ 5', () => {
    const f = new Example();
    f.language('harbor');
    f.language('ridge');
    const input = f.input(
      ['harbor', 'ridge'].map((name) =>
        buy(name, {
          kind: 'language',
          entry: entry(name),
          spoken: ['native'],
          written: name === 'ridge' ? ['native'] : ['none'],
        }),
      ),
      [select('harbor'), select('ridge')],
      { nativeSpoken: { answerId: 'harbor' }, nativeWritten: { answerId: 'harbor' } },
    );
    expect(ready(input).review.after).toMatchObject({ total: 3, disadvantages: 3 });
    const once = applied(input);
    expect(review(once).review.state).toBe('unchanged');
    once.answers.nativeSpoken = once.answers.nativeWritten = { answerId: 'ridge' };
    expect(review(once).review.state).toBe('blocked');
    f.sheet.character.iq = 5;
    expect(review(input).review.state).toBe('blocked');
  });
});

describe('training', () => {
  it('specialties, filters, campaign TL and signed allocation: no duplicate credit', () => {
    const f = new Example();
    f.sheet.campaign.techLevel = 5;
    f.skill('Navigation', 'IQ', 'H', 1, 'points', {
      specializationPolicy: { kind: 'required_freeform' },
      techLevelPolicy: { kind: 'required', suggestedFrom: 'campaign' },
      groups: ['Travel'],
      tags: ['River'],
    });
    const input = f.input(
      [
        { kind: 'spend', id: 'pool', children: ['open'], points: 4 },
        {
          kind: 'buy',
          id: 'open',
          repeat: 2,
          target: {
            kind: 'skill',
            unit: 'points',
            value: 2,
            entry: {
              attribute: 'IQ',
              difficulty: 'H',
              group: 'travel',
              tag: 'river',
              namePrefix: 'Nav',
            },
          },
        },
      ],
      ['Stars', 'Paths'].map((specialty) =>
        select('open', { entry: entry('Navigation'), specialty }, specialty),
      ),
    );
    expect(
      applied(input).sheet.skills.map((s) => [s.specialization, s.techLevel, s.points]),
    ).toEqual([
      ['Stars', 5, 2],
      ['Paths', 5, 2],
    ]);
    input.answers.decisions[1] = select(
      'open',
      { entry: entry('Navigation'), specialty: 'stars' },
      'other',
    );
    expect(review(input).review.state).toBe('blocked');
  });
  it('only campaign owners can grant a new GM permission', () => {
    const f = new Example();
    const input = f.input([
      f.skill('Seals', 'IQ', 'H', 2, 'points', {
        prerequisiteRules: { kind: 'gm_permission', label: 'Seals guild' },
      }),
    ]);
    expect(review(input).review.state).toBe('blocked');
    expect(ready({ ...input, isCampaignOwner: true }).review.after.total).toBe(2);
  });
  it('prices an owned spell independently of a skill with the same row ID', () => {
    const f = new Example();
    f.sheet.character.dx = 12;
    f.spell('Mist');
    const spell = { kind: 'spell', entry: entry('Mist') } as const;
    const bridge = f.skill('Bridge', 'DX', 'E', 4);
    f.sheet = applied(f.input([bridge, buy('mist', { ...spell, unit: 'points', value: 1 })])).sheet;
    const skill = f.sheet.skills[0];
    const old = f.sheet.spells[0];
    if (!skill || !old) throw new Error('Missing purchased training');
    old.id = skill.id;
    const input = f.input([bridge, buy('mist', { ...spell, unit: 'level', value: 10 })]);
    expect(ready(input).writes).toMatchObject([
      { kind: 'spell', operation: 'update', id: old.id, value: { points: 4 } },
    ]);
    expect(review(applied(input)).review.state).toBe('unchanged');
  });
  it('does not grant new library bonuses from a matched skill with no write', () => {
    const f = new Example();
    const guide = f.skill('Guide', 'IQ', 'A', 2);
    f.sheet = applied(f.input([guide])).sheet;
    const source = f.catalog.skills[0];
    if (!source) throw new Error('Missing fixture skill');
    source.effects = [{ target: 'skill', skillName: 'Stars', value: 2, scaling: 'flat' }];
    const input = f.input([guide, f.skill('Stars', 'IQ', 'A', 11, 'level')]);
    expect(ready(input).writes).toMatchObject([
      { kind: 'skill', operation: 'create', value: { name: 'Stars', points: 4 } },
    ]);
    expect(review(applied(input)).review.state).toBe('unchanged');
  });
  it('does not grant effects from a skill that racial training already satisfies', () => {
    const f = new Example();
    f.sheet.character.race = characterRace.parse({
      snapshot: {
        name: 'Mist',
        description: null,
        sources: [],
        skills: [{ key: 'nav', name: 'Stars', attribute: 'IQ', difficulty: 'A', points: 4 }],
      },
    });
    const input = f.input([
      f.skill('Stars', 'IQ', 'A', 2, 'points', {
        effects: [{ target: 'skill', skillName: 'Lanterns', value: 2, scaling: 'flat' }],
      }),
      f.skill('Lanterns', 'IQ', 'A', 11, 'level'),
    ]);
    const result = ready(input);
    expect(result.writes).toMatchObject([
      { kind: 'skill', value: { name: 'Lanterns', points: 4 } },
    ]);
    expect(result.review.lines[0]?.matchedBy).toBe('race');
  });
  it('prices against later training and checks prerequisites on the finished sheet', () => {
    const f = new Example();
    f.sheet.campaign.skillPrerequisitePolicy = 'block';
    const input = f.input([
      f.skill('convoy', 'DX', 'A', 11, 'level', {
        defaults: [{ kind: 'skill', name: 'piloting', modifier: -1 }],
        prerequisiteRules: { kind: 'skill', name: 'piloting', minimumPoints: 4 },
      }),
      f.skill('piloting', 'DX', 'A', 4),
    ]);
    expect(ready(input).review.lines.map((l) => l.targetPoints)).toEqual([2, 4]);
    input.answers.decisions.push({ action: 'skip', nodeId: 'piloting', id: 'skip' });
    expect(review(input).review.state).toBe('blocked');
  });
  it('racial training buys only the gap; bonuses alone never count as training', () => {
    const f = new Example();
    f.sheet.character.race = characterRace.parse({
      snapshot: {
        name: 'Fogborn',
        description: null,
        sources: [],
        points: 12,
        attributeModifiers: { iq: 1, per: 1 },
        skills: [{ key: 's', name: 'Ropes', attribute: 'DX', difficulty: 'A', points: 2 }],
        effects: [{ target: 'skill', skillName: 'Waves', value: 2 }],
        traits: [{ key: 'voice', name: 'Voice', kind: 'advantage', level: 1, points: 5 }],
      },
    });
    f.trait('Voice', 0, { pointsPerLevel: 5 });
    const input = f.input([
      f.skill('Ropes', 'DX', 'A', 4),
      f.skill('Waves', 'Per', 'A', 13, 'level'),
      buy('voice', trait('Voice', { levels: 3 })),
    ]);
    const r = ready(input).review;
    expect(r.lines.map((l) => [l.targetPoints, l.matchedPoints])).toEqual([
      [4, 2],
      [1, 0],
      [15, 5],
    ]);
    expect(r.after.total).toBe(25);
    expect(r.lines[1]?.label).toContain('Per+1 [1]-13');
    expect(review(applied(input)).review.state).toBe('unchanged');
  });
});
