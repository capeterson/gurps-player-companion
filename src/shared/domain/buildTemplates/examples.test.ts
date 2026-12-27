import { describe, expect, it } from 'bun:test';
import type { BuildNode, BuildReviewV1 } from '../../schemas/buildTemplate.ts';
import { Example, applied, buy, entry, ready, review, select, stat, stats } from './fixtures.ts';

/** Original catalog; the costs, difficulty ladders and choice structures follow
 * the itemizations on B259–260 and B448–449, not an imported rules library. */
function ledger(r: BuildReviewV1) {
  expect(r.after?.total ?? null).toBe(r.customizedPoints);
  return r.lines.map((l) => l.targetPoints);
}
function investigator(trade: boolean) {
  const f = new Example();
  const nodes: BuildNode[] = [
    ...stats(10, 12, 12, 11),
    stat('hp', 11),
    stat('per', 13),
    { id: 'perks', kind: 'spend', children: ['awareness', 'raise'], points: 15 },
    f.trait('awareness', 5),
    buy('raise', { kind: 'stat', axis: 'per', basis: 'add', value: { min: 1, max: 3 } }),
    { id: 'debts', kind: 'spend', children: ['watch', 'secret'], points: -30 },
    f.trait('watch', -15),
    f.trait('secret', -15),
    { kind: 'choose', id: 'main', children: ['climb', 'decode', 'search'], min: 2, max: 2 },
    f.skill('climb', 'DX', 'A', 1, 'relative'),
    f.skill('decode', 'IQ', 'H', 12, 'level'),
    f.skill('search', 'Per', 'A', 1, 'relative'),
    { kind: 'choose', id: 'trade', children: ['third', 'pair'], min: 1, max: 1 },
    f.skill('third', 'IQ', 'VH', 11, 'level'),
    { kind: 'all', id: 'pair', children: ['sail', 'run'] },
    f.skill('sail', 'DX', 'A', 12, 'level'),
    f.skill('run', 'HT', 'A', 11, 'level'),
    f.skill('spar', 'DX', 'H', 11, 'level'),
    f.skill('feint', 'IQ', 'A', 12, 'level'),
    f.skill('local', 'IQ', 'E', 13, 'level'),
  ];
  return f.input(
    nodes,
    [
      select('awareness'),
      select('raise', { value: 2 }),
      select('watch'),
      select('secret'),
      select('search'),
      select('decode'),
      select(trade ? 'pair' : 'third'),
    ],
    {},
    100,
  );
}
function mage() {
  const f = new Example();
  f.trait('Harbor Magery', 5, {
    pointsPerLevel: 10,
    availableModifiers: [
      { name: 'Fog only', costType: 'percent', category: 'limitation', costValue: -40 },
    ],
  });
  for (let n = 0; n < 12; n++) f.spell(`mist${n}`, n % 2 ? 'VH' : 'H');
  const nodes: BuildNode[] = [
    stat('hp', 10),
    stat('per', 10),
    stat('fp', 13),
    ...stats(9, 11, 13, 11),
    f.language('Reef'),
    buy('talent', {
      kind: 'trait',
      traitKind: 'advantage',
      entry: entry('Harbor Magery'),
      levels: 2,
    }),
    f.trait('insight', 5),
    { id: 'debts', kind: 'spend', children: ['oath', 'burden'], points: -30 },
    f.trait('oath', -15),
    f.trait('burden', -15),
    { id: 'major', kind: 'choose', children: ['four'], min: 2, max: 2 },
    {
      id: 'four',
      kind: 'buy',
      repeat: 2,
      target: { kind: 'spell', entry: { college: 'Mist' }, unit: 'points', value: 4 },
    },
    { id: 'minor', kind: 'choose', children: ['one'], min: 10, max: 10 },
    {
      id: 'one',
      kind: 'buy',
      repeat: 10,
      target: { kind: 'spell', entry: {}, unit: 'points', value: 1 },
    },
    f.skill('vault', 'IQ', 'A', 0, 'relative'),
    f.skill('trance', 'Will', 'H', -1, 'relative'),
    f.skill('blade', 'DX', 'E', 11, 'level'),
  ];
  return f.input(
    nodes,
    [
      select('oath'),
      select('burden'),
      ...Array.from({ length: 12 }, (_, n) =>
        select(n < 2 ? 'four' : 'one', { entry: entry(`mist${n}`) }, `spell${n}`),
      ),
    ],
    {},
    100,
  );
}

describe('B259–260', () => {
  for (const trade of [false, true])
    it(`Investigator, trade ${trade}`, () => {
      const input = investigator(trade);
      const r = ready(input).review;
      expect(ledger(r)).toEqual([
        0,
        40,
        40,
        10,
        2,
        5,
        5,
        10,
        -15,
        -15,
        4,
        4,
        ...(trade ? [2, 2] : [4]),
        2,
        2,
        2,
      ]);
      expect(r.after.total).toBe(100);
      expect(r.lines.find((l) => l.nodeId === 'search')?.label).toContain('Per+1 [4]-16');
      const once = applied(input);
      expect(once.sheet.character.perMod).toBe(3);
      for (let n = 0; n < 2; n++)
        expect(review(once)).toMatchObject({
          review: { state: 'unchanged', matchedPoints: 100 },
          writes: [],
        });
    });
  it('Mage, personal reductions and twelve learned spells including Magery', () => {
    const input = mage();
    const r = ready(input).review;
    expect(ledger(r)).toEqual([
      2, -15, 6, -10, 20, 60, 10, 4, 25, 5, -15, -15, 4, 4, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 2, 2, 1,
    ]);
    expect(r.after).toEqual({ total: 100, available: 50, disadvantages: 55, quirks: 0 });
    expect(r.creationConfirmationRequired).toBe(true);
    expect(r.lines.slice(12, 16).map((l) => l.label)).toEqual([
      'mist0 (IQ/H) IQ+2 [4]-15',
      'mist1 (IQ/VH) IQ+1 [4]-14',
      'mist2 (IQ/H) IQ+0 [1]-13',
      'mist3 (IQ/VH) IQ-1 [1]-12',
    ]);
    const once = applied(input);
    expect(once.sheet.character).toMatchObject({ st: 9, hpMod: 1, iq: 13, perMod: -3, fpMod: 2 });
    expect(once.sheet.spells.map((s) => s.points)).toEqual([4, 4, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1]);
    expect(review(once).review.state).toBe('unchanged');
    input.answers.decisions.push(
      select('talent', { modifiers: [{ rule: { localKey: 'Fog only' } }] }),
    );
    expect(ready(input).review.after.total).toBe(92); // 5 + 20 × 60%, not 25 × 60%.
    input.answers.decisions.splice(4, 1, select('one', { entry: entry('mist0') }, 'spell2'));
    expect(review(input).review.state).toBe('blocked');
  });
  it('keeps the zero-point ST 10 and higher Per when combining with Mage', () => {
    const current = applied(investigator(true));
    const input = mage();
    input.answers.mode = 'combine';
    // Independent library IDs and application IDs for sequential purchases.
    const sheet = {
      ...current.sheet,
      traits: current.sheet.traits.map((r) => ({ ...r, libraryTraitId: null })),
      skills: current.sheet.skills.map((r) => ({ ...r, librarySkillId: null })),
    };
    const combined = applied({ ...input, sheet });
    expect(combined.sheet.character).toMatchObject({ st: 10, iq: 13, perMod: 2, hpMod: 1, dx: 12 });
  });
  for (const axis of ['st', 'ht'] as const)
    it(`Soldier of Fortune: +1 ${axis} and four HP`, () => {
      const f = new Example();
      const input = f.input(
        [
          ...stats(11, 13, 11, 11),
          stat('hp', 0, 'adjustment'),
          { kind: 'spend', id: 'training', children: ['boost', 'health', 'talent'], points: 20 },
          buy('boost', { kind: 'stat', axis, basis: 'add', value: 1 }),
          buy('health', { kind: 'stat', axis: 'hp', basis: 'add', value: { min: 1, max: 4 } }),
          f.trait('talent', 2),
          f.trait('storm', -15),
          f.trait('tide', -10),
          f.trait('debt', -10),
          f.skill('arm', 'DX', 'E', 15, 'level'),
          f.skill('spear', 'DX', 'A', 14, 'level'),
          f.skill('guard', 'DX', 'E', 14, 'level'),
          f.skill('pilot', 'DX', 'A', 13, 'level'),
          f.skill('aid', 'IQ', 'E', 11, 'level'),
          f.skill('hide', 'DX', 'A', 12, 'level'),
          f.skill('track', 'Per', 'A', 10, 'level'),
        ],
        [select('boost'), select('health', { value: 4 }), select('talent')],
        {},
        100,
      );
      const r = ready(input).review;
      expect(ledger(r)).toEqual([10, 60, 20, 10, 0, 10, 8, 2, -15, -10, -10, 4, 4, 2, 2, 1, 1, 1]);
      expect(r.after.total).toBe(100);
      const once = applied(input);
      expect(once.sheet.character[axis]).toBe(12);
      expect(once.sheet.character.hpMod).toBe(4);
      expect(review(once).review.state).toBe('unchanged');
      input.answers.decisions[1] = select('health', { value: 5 });
      expect(review(input).review.state).toBe('blocked');
    });
});

it('B448–449: Warrior 101 plus Heroic −9 and Knight +3 reproduce all Heroic Knight purchases', () => {
  const f = new Example();
  const base = [
    f.skill('forge', 'IQ', 'A', -1, 'relative'),
    f.skill('ward', 'DX', 'E', 2, 'relative'),
    f.skill('saber', 'DX', 'A', 2, 'relative'),
    f.skill('pike', 'DX', 'A', 2, 'relative'),
  ];
  f.trait('word', -10);
  const heroic = [
    buy('word', {
      kind: 'trait',
      traitKind: 'disadvantage',
      entry: entry('word'),
      selfControl: [6],
    }),
    f.trait('service', -15),
    f.skill('lead', 'IQ', 'A', 0, 'relative'),
    f.skill('plan', 'IQ', 'H', 0, 'relative'),
  ];
  const knight = [
    f.trait('income', 10),
    f.trait('rank', 10),
    f.trait('law', -15),
    f.trait('liege', -5),
    f.skill('seals', 'IQ', 'A', -1, 'relative'),
    f.skill('mount', 'DX', 'A', 0, 'relative'),
  ];
  const direct = f.input([...stats(12, 12, 11, 12), ...base, ...heroic, ...knight], [], {}, 95);
  const input = f.input(
    [
      ...stats(12, 12, 10, 12),
      ...base,
      { kind: 'choose', id: 'lenses', min: 0, max: 2, children: ['hero', 'knight'] },
      {
        kind: 'lens',
        id: 'hero',
        label: 'Heroic',
        printedPoints: -9,
        children: ['raise', ...heroic.map((n) => n.id)],
      },
      buy('raise', { kind: 'stat', axis: 'iq', basis: 'add', value: 1 }),
      ...heroic,
      {
        kind: 'lens',
        id: 'knight',
        label: 'Knight',
        printedPoints: 3,
        children: knight.map((n) => n.id),
      },
      ...knight,
    ],
    [],
    {},
    101,
  );
  expect(ledger(ready(input).review)).toEqual([20, 40, 0, 20, 1, 4, 8, 8]);
  expect(ready(input).review.after.total).toBe(101);
  input.answers.decisions.push(select('hero'));
  expect(ready(input).review.after.total).toBe(92);
  input.answers.decisions.push(select('knight'));
  const r = ready(input);
  expect(ledger(r.review)).toEqual([
    20, 40, 0, 20, 1, 4, 8, 8, 20, -20, -15, 2, 4, 10, 10, -15, -5, 1, 2,
  ]);
  expect(r.review.after.total).toBe(95);
  expect(r.writes).toEqual(ready(direct).writes);
  const lens = input.template.plan.nodes.find((n) => n.kind === 'lens');
  if (lens?.kind === 'lens') lens.excludes = ['knight'];
  expect(review(input).review.state).toBe('blocked');
});
