import { describe, expect, it } from 'bun:test';
import { type BuildPlanV1, type BuildTarget, buildPlan } from '../../../schemas/buildTemplate.ts';
import { Example, ready, select } from '../../buildTemplates/fixtures.ts';
import { libraryOf } from '../lineTests.ts';
import { markLine } from '../markLine.ts';
import { buildTemplateLines, markPlan, planLine, readPlan, writePlan } from './index.ts';

const HC = '00000000-0000-4000-8000-0000000000c1';
const FC = '00000000-0000-4000-8000-0000000000c2';
const trait = (name: string, kind = 'advantage', more: object = {}) => ({
  name,
  kind,
  sourceId: HC,
  sourceLocator: '8',
  ...more,
});
const sources = [
  { id: HC, name: 'Harbor Code', abbreviation: 'HC' },
  { id: FC, name: 'Far Coast', abbreviation: 'FC' },
];
const context = libraryOf(
  {
    traits: [
      trait('Quay Sense (Tides)'),
      trait('Quay Sense (Tides)', 'advantage', { sourceId: FC, sourceLocator: '12' }),
      trait('Sure Footing', 'advantage', { sourceLocator: '9' }),
      trait('Night Watch', 'disadvantage', { sourceLocator: '18' }),
      trait('Guild Dues', 'disadvantage', { sourceLocator: '19' }),
      trait('Dock Oath', 'disadvantage', { sourceLocator: '20' }),
      trait('Bad Temper', 'disadvantage'),
      trait('Magery', 'advantage', {
        variants: [{ name: 'Tides' }, { name: 'Winds' }],
        availableModifiers: [{ name: 'Limited College', category: 'limitation' }],
      }),
      trait('Saltfolk', 'cultural_familiarity'),
      trait('Loose Trick', 'perk', { sourceId: null, sourceLocator: null }),
    ],
    skills: [
      { name: 'Guns', attribute: 'DX', sourceId: HC, sourceLocator: '30' },
      { name: 'Stealth', attribute: 'DX' },
      { name: 'Light', attribute: 'IQ' },
    ],
    spells: [{ name: 'Light' }, { name: 'Fireball' }],
    languages: [{ name: 'Latin' }],
    modifiers: [{ name: 'Reduced Time', sourceId: HC, sourceLocator: '40' }],
  },
  sources,
);

const ref = (name: string, sourceId: string | null = HC) => ({ key: name.toLowerCase(), sourceId });
const plan = (...targets: BuildTarget[]): BuildPlanV1 => ({
  version: 1,
  root: 'root',
  nodes: [
    { id: 'root', kind: 'all', children: targets.map((_, n) => `t${n}`) },
    ...targets.map((target, n) => ({ id: `t${n}`, kind: 'buy' as const, target })),
  ],
});
const roundTrip = (given: BuildPlanV1) => {
  expect(buildPlan.safeParse(given).success).toBe(true);
  const text = writePlan(given, context);
  expect(text).not.toBeNull();
  const back = readPlan(text as string, context, given);
  if (!back.ok) throw new Error(`${back.problem.message}\n${text}`);
  expect(back.value).toEqual(given);
  return text as string;
};
const read = (text: string, stored?: BuildPlanV1) => {
  const result = readPlan(text, context, stored);
  if (!result.ok) throw new Error(`${result.problem.message} in ${JSON.stringify(text)}`);
  return result.value;
};
const problem = (text: string) => {
  const result = readPlan(text, context);
  if (result.ok) throw new Error(`accepted ${JSON.stringify(text)}`);
  return result.problem;
};
const HARBOR = `DX +1 or better
Choose 1 advantage:
  Quay Sense (Tides) [HC8]
  Sure Footing [HC9]
Spend −5 points on disadvantages:
  Night Watch [HC18]
  Guild Dues [HC19]
  Dock Oath [HC20]`;

describe('the printed plan', () => {
  it('reads the Harbor Runner example and prints it back', () => {
    const value = read(HARBOR);
    expect(buildPlan.safeParse(value).success).toBe(true);
    expect(value.nodes.map((node) => node.kind)).toEqual([
      'all',
      'buy',
      'choose',
      'buy',
      'buy',
      'spend',
      'buy',
      'buy',
      'buy',
    ]);
    expect(writePlan(value, context)).toBe(HARBOR);
  });

  it('keeps the named attribute on open relative training, even without an offset', () => {
    expect(read('Any skill, at DX+2').nodes[1]).toMatchObject({
      target: { entry: { attribute: 'DX' }, unit: 'relative', value: 2 },
    });
    expect(read('Any skill, at Will').nodes[1]).toMatchObject({
      target: { entry: { attribute: 'Will' }, unit: 'relative', value: 0 },
    });
    expect(problem('Any skill, IQ-based, at DX+2').message).toContain('IQ-based');
    roundTrip(plan({ kind: 'skill', entry: { attribute: 'Other' }, unit: 'relative', value: -1 }));
    roundTrip(plan({ kind: 'skill', entry: {}, unit: 'relative', value: 2 }));
  });

  it('round-trips every kind of target', () => {
    const targets: BuildTarget[] = [
      { kind: 'stat', axis: 'st', basis: 'score', value: 9 },
      { kind: 'stat', axis: 'per', basis: 'adjustment', value: -1 },
      { kind: 'stat', axis: 'per', basis: 'add', value: { min: 1, max: 3 } },
      { kind: 'stat', axis: 'st', basis: 'add', value: -1 },
      { kind: 'stat', axis: 'speedQuarter', basis: 'score', value: 21 },
      { kind: 'stat', axis: 'speedQuarter', basis: 'adjustment', value: 1 },
      { kind: 'stat', axis: 'move', basis: 'score', value: { min: 5, max: 6 } },
      { kind: 'stat', axis: 'hp', basis: 'adjustment', value: 0 },
      {
        kind: 'trait',
        traitKind: 'advantage',
        entry: ref('Magery'),
        levels: { min: 0, max: 3 },
        variants: ['Tides', 'Winds'],
      },
      { kind: 'trait', traitKind: 'disadvantage', entry: ref('Bad Temper'), selfControl: [9, 12] },
      {
        kind: 'trait',
        traitKind: 'advantage',
        entry: ref('Magery'),
        levels: 1,
        inputs: { college: 'Fire, mostly', rate: -2, steady: true },
        modifiers: [
          { rule: { localKey: 'Limited College' }, inputs: { college: 'Fire' } },
          { rule: ref('Reduced Time'), levels: 2 },
        ],
      },
      { kind: 'trait', traitKind: 'perk', entry: ref('Loose Trick', null) },
      { kind: 'trait', traitKind: 'advantage', entry: {}, levels: 2 },
      {
        kind: 'trait',
        traitKind: 'quirk',
        entry: { sourceId: null, tag: 'sea, salt', namePrefix: 'Code' },
        variants: ['a or b', 'c'],
        selfControl: [6],
      },
      { kind: 'culture', entry: ref('Saltfolk'), origin: 'home' },
      { kind: 'culture', entry: { sourceId: FC, tag: 'coast' }, origin: 'other_species' },
      {
        kind: 'language',
        entry: ref('Latin', null),
        spoken: ['accented', 'native'],
        written: ['none', 'n/a'],
      },
      { kind: 'language', entry: {}, spoken: ['broken'], written: ['broken'] },
      {
        kind: 'skill',
        entry: ref('Guns'),
        specialty: 'Pistol',
        techLevel: 3,
        unit: 'points',
        value: 2,
      },
      { kind: 'skill', entry: ref('Stealth', null), unit: 'relative', value: { min: -1, max: 1 } },
      { kind: 'skill', entry: ref('Stealth', null), unit: 'level', value: 12 },
      { kind: 'skill', entry: ref('Light', null), unit: 'points', value: 1 },
      { kind: 'spell', entry: ref('Light', null), unit: 'relative', value: 0 },
      {
        kind: 'skill',
        entry: { group: 'Combat', attribute: 'DX', difficulty: 'VH', sourceId: HC },
        specialty: 'Sword (Long)',
        unit: 'points',
        value: 4,
      },
      {
        kind: 'spell',
        entry: { college: 'Fire', difficulty: 'H', namePrefix: 'F' },
        unit: 'points',
        value: { min: 1, max: 4 },
      },
    ];
    for (const target of targets) roundTrip(plan(target));
    roundTrip(plan(...targets));
  });

  it('round-trips packages, selectors, pools, lenses, labels, checks and repeats', () => {
    const given: BuildPlanV1 = {
      version: 1,
      root: 'root',
      nodes: [
        { id: 'root', kind: 'all', children: ['pick', 'pool', 'lenses', 'pack', 'check'] },
        {
          id: 'pick',
          label: 'Primary skills',
          kind: 'choose',
          children: ['a', 'b'],
          min: 1,
          max: 4,
        },
        {
          id: 'a',
          kind: 'buy',
          repeat: 3,
          match: 'exact',
          target: { kind: 'spell', entry: {}, unit: 'points', value: 1 },
        },
        {
          id: 'b',
          kind: 'buy',
          label: 'Trade',
          target: { kind: 'stat', axis: 'iq', basis: 'score', value: 12 },
        },
        { id: 'pool', kind: 'spend', children: ['c'], points: -10 },
        {
          id: 'c',
          kind: 'buy',
          match: 'at_least',
          target: { kind: 'stat', axis: 'st', basis: 'add', value: -1 },
        },
        { id: 'lenses', kind: 'choose', children: ['h', 'k'], min: 0, max: 2 },
        {
          id: 'h',
          kind: 'lens',
          label: 'Heroic',
          children: ['h1'],
          printedPoints: -9,
          excludes: ['k'],
        },
        {
          id: 'h1',
          kind: 'buy',
          target: { kind: 'stat', axis: 'st', basis: 'adjustment', value: -1 },
        },
        { id: 'k', kind: 'lens', label: 'Knight, of the Sea', children: ['k1'], excludes: ['h'] },
        {
          id: 'k1',
          kind: 'buy',
          target: { kind: 'stat', axis: 'dx', basis: 'adjustment', value: 1 },
        },
        { id: 'pack', kind: 'all', label: 'Kit', children: ['p1'] },
        { id: 'p1', kind: 'buy', target: { kind: 'stat', axis: 'ht', basis: 'score', value: 11 } },
        {
          id: 'check',
          kind: 'check',
          label: 'Required',
          target: { kind: 'stat', axis: 'iq', basis: 'score', value: 10 },
        },
      ],
    };
    const text = roundTrip(given);
    expect(text.startsWith('\nPrimary skills — Choose 1 to 4:')).toBe(true);
    expect(text).toContain('Lens "Knight, of the Sea", not with Heroic:');
  });

  it('round-trips random trees', () => {
    let state = 7;
    const random = (max: number) => {
      state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
      return (state >>> 8) % max;
    };
    const leaves: BuildTarget[] = [
      { kind: 'stat', axis: 'dx', basis: 'adjustment', value: 1 },
      { kind: 'trait', traitKind: 'advantage', entry: ref('Sure Footing') },
      { kind: 'skill', entry: ref('Stealth', null), unit: 'points', value: 2 },
    ];
    for (let round = 0; round < 60; round++) {
      const nodes: BuildPlanV1['nodes'] = [];
      let n = 0;
      const make = (depth: number, parent: string): string => {
        const own = `k${n++}`;
        const selector = parent === 'choose' || parent === 'spend';
        const shape = depth > 3 || (depth > 0 && random(2) === 0) ? 0 : 1 + random(3);
        if (shape === 0) {
          const target = leaves[random(leaves.length)] as BuildTarget;
          nodes.push({
            id: own,
            kind: 'buy',
            target,
            ...(selector && random(3) === 0 ? { repeat: 2 } : {}),
          });
          return own;
        }
        const kind = depth === 0 ? 'all' : shape === 1 ? 'all' : shape === 2 ? 'choose' : 'spend';
        const children = Array.from({ length: 1 + random(3) }, () => make(depth + 1, kind));
        if (kind === 'choose') nodes.push({ id: own, kind, children, min: random(2), max: 1 });
        else if (kind === 'spend') nodes.push({ id: own, kind, children, points: random(11) - 5 });
        else nodes.push({ id: own, kind: 'all', children });
        return own;
      };
      const root = make(0, '');
      nodes.reverse();
      const given = { version: 1 as const, root, nodes };
      const text = writePlan(given, context) as string;
      const back = read(text, given);
      expect(writePlan(back, context)).toBe(text);
      expect(back.nodes.map(({ id }) => id).sort()).toEqual(nodes.map(({ id }) => id).sort());
    }
  });
});

describe('row ids', () => {
  const idOf = (value: BuildPlanV1, name: string) => {
    const found = value.nodes.find(
      (node) =>
        node.kind === 'buy' &&
        'entry' in node.target &&
        'key' in node.target.entry &&
        node.target.entry.key === name,
    );
    return found?.id;
  };

  it('stay with their rows when rows are reordered or added', () => {
    const before = read(HARBOR);
    const after = read(
      'Choose 1 advantage:\n  Sure Footing [HC9]\n  Quay Sense (Tides) [HC8]\nDX +1 or better\nIQ +1\nSpend −5 points on disadvantages:\n  Dock Oath [HC20]\n  Night Watch [HC18]\n  Guild Dues [HC19]',
      before,
    );
    for (const name of ['sure footing', 'quay sense (tides)', 'night watch', 'dock oath'])
      expect(idOf(after, name)).toBe(idOf(before, name) as string);
    const ids = new Set(before.nodes.map((node) => node.id));
    expect(after.nodes.filter((node) => !ids.has(node.id))).toHaveLength(1);
  });

  it('stay with one edited row, and are not reused by a different one', () => {
    const before = read(HARBOR);
    const after = read(HARBOR.replace('DX +1 or better', 'DX +2 or better'), before);
    expect(after.nodes.map(({ id }) => id)).toEqual(before.nodes.map(({ id }) => id));
    const replaced = read(HARBOR.replace('Sure Footing [HC9]', 'DX +1'), before);
    expect(replaced.nodes.map(({ id }) => id)).not.toContain(idOf(before, 'sure footing'));
  });

  it('keep identical rows apart', () => {
    const before = read('ST +1\nST +1\nChoose 1:\n  ST +1');
    expect(new Set(before.nodes.map(({ id }) => id)).size).toBe(before.nodes.length);
    expect(read('ST +1\nST +1\nChoose 1:\n  ST +1', before)).toEqual(before);
  });
});

describe('refusals', () => {
  const fixOf = (text: string) => {
    const found = problem(text);
    return {
      ...found,
      fixed: found.fixes.map(
        (fix) => text.slice(0, found.start) + fix.text + text.slice(found.end),
      ),
    };
  };

  it('asks which edition, with a fix for each', () => {
    const found = fixOf('Choose 1:\n  Quay Sense (Tides)\n  Sure Footing [HC9]');
    expect(found.message).toBe('Which book? Choose an edition.');
    expect(found.fixes.map((fix) => fix.label)).toEqual([
      'Quay Sense (Tides) [HC8]',
      'Quay Sense (Tides) [FC12]',
    ]);
    for (const fixed of found.fixed) expect(readPlan(fixed, context).ok).toBe(true);
  });

  it.each([
    ['Choose 1:\n    DX +1\n  IQ +1', 'Indent'],
    ['DX +1\n  IQ +1', 'margin'],
    ['Choose 1:\nDX +1', 'Indent this row 2 spaces.'],
    ['Choose 1:\n\tDX +1', 'Indent'],
    ['Choose 1:', 'under it'],
    ['Choose 1\n  DX +1\n  IQ +1', 'colon'],
    ['Choose 3:\n  DX +1', 'Only 1'],
    ['Choose 2 to 1:\n  DX +1\n  IQ +1', 'smaller number'],
    ['Choose 1:\n  Check: DX 10', 'check'],
    ['Lens Heroic:\n  DX +1', '“Choose” group'],
    ['Choose 1:\n  Lens Heroic, not with Knight:\n    DX +1', 'No lens'],
    ['Choose 1:\n  Lens Heroic, not with Heroic:\n    DX +1', 'itself'],
    ['DX +1, up to 2 different', 'Choose or Spend'],
    ['Stealth', 'how much training'],
    ['Stealth, at IQ+1', 'DX-based'],
    ['Light, 1 point', 'skill or the spell'],
    ['Magery (Fire)', 'no variant'],
    ['Bad Temper (10)', 'self-control'],
    ['Sure Footing [HC10]', 'not on page'],
    ['Latin, spoken Native', 'both spoken and written'],
    ['ST 1.5', 'whole number'],
    ['Basic Speed 5.3', '0.25'],
    ['Sure Fooing', 'No trait'],
    ['Do something clever', 'No trait'],
    ['Sure Footing, sometimes', 'Not understood'],
    ['Perks:\n  DX +1', 'Start a group'],
  ])('%j', (text, message) => {
    expect(problem(text).message).toContain(message);
  });

  it('gives a fix that reads for malformed nesting', () => {
    const found = fixOf('Choose 1:\nDX +1');
    expect(found.fixed.length).toBe(1);
    expect(readPlan(found.fixed[0] as string, context).ok).toBe(true);
  });

  it('refuses nesting that is too deep', () => {
    const rows = Array.from({ length: 12 }, (_, depth) => `${'  '.repeat(depth)}All of these:`);
    expect(problem([...rows, `${'  '.repeat(12)}DX +1`].join('\n')).message).toContain('at most');
  });

  it('never prints a cycle or a dangling reference', () => {
    const cyclic: BuildPlanV1 = {
      version: 1,
      root: 'root',
      nodes: [
        { id: 'root', kind: 'all', children: ['a'] },
        { id: 'a', kind: 'all', children: ['root'] },
      ],
    };
    expect(buildPlan.safeParse(cyclic).success).toBe(false);
    expect(writePlan(cyclic, context)).toBeNull();
    expect(
      writePlan(plan({ kind: 'trait', traitKind: 'advantage', entry: ref('Gone') }), context),
    ).toBeNull();
    expect(planLine.write(cyclic, context)).toBeNull();
  });
});

describe('marks', () => {
  it('marks each row, with a problem only on the row that has it', () => {
    const text = 'DX +1 or better\nChoose 1:\n  Quay Sense (Tides)\n  Sure Footing [HC9]';
    const clauses = markPlan(text, context);
    expect(clauses.map((clause) => text.slice(clause.start, clause.end))).toEqual([
      'DX +1 or better',
      'Choose 1:',
      'Quay Sense (Tides)',
      'Sure Footing [HC9]',
    ]);
    expect(clauses.map((clause) => Boolean(clause.problem))).toEqual([false, false, true, false]);
    expect(clauses.every((clause) => clause.problem || clause.breakdown)).toBe(true);
  });

  it('offers a spend example with two valid allocations and a correctly priced lens', () => {
    const f = new Example();
    const example = (prefix: string) => {
      const item = planLine.examples.find((e) => e.text.startsWith(prefix));
      if (!item) throw new Error(`Missing ${prefix} example`);
      return { name: 'Example', tags: [], plan: read(item.text) };
    };
    const pool = example('Spend');
    const spend = pool.plan.nodes.find((node) => node.kind === 'spend');
    if (!spend) throw new Error('Missing pool');
    for (const ids of [spend.children.slice(0, 2), spend.children.slice(2)]) {
      const decisions = ids.map((id) => select(id));
      const { review } = ready(f.forTemplate(pool, decisions));
      expect(review.after.total).toBe(spend.points);
    }
    const optional = example('Choose up to');
    const lens = optional.plan.nodes.find((node) => node.kind === 'lens');
    if (lens?.printedPoints === undefined) throw new Error('Missing lens price');
    const { review } = ready(f.forTemplate(optional, [select(lens.id)]));
    expect(review.after.total).toBe(lens.printedPoints);
  });

  it('agrees with the reader on every example', () => {
    for (const line of buildTemplateLines)
      for (const example of line.examples) {
        const examples = libraryOf(
          {
            traits: [{ name: 'Magery', kind: 'advantage' }],
            skills: [
              { name: 'First Aid', attribute: 'IQ' },
              { name: 'Broadsword', attribute: 'DX' },
            ],
          },
          [
            { id: HC, name: 'Basic Set', abbreviation: 'B' },
            { id: FC, name: 'Martial Arts', abbreviation: 'MA' },
          ],
        );
        const result = line.read(example.text, examples, undefined);
        expect(result.ok ? '' : result.problem.message).toBe('');
        const marks = markLine(line, example.text, {
          context: examples,
          section: 'traits',
          entry: {},
        });
        expect(marks.filter((mark) => mark.problem)).toEqual([]);
        if (result.ok && line === planLine) {
          const written = line.write(result.value, examples) as string;
          const again = line.read(written, examples, result.value);
          expect(again.ok && again.value).toEqual(result.value);
        }
      }
  });
});
