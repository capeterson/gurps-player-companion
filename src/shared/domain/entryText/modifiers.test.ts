import { describe, expect, it } from 'bun:test';
import { type CalculationDefinitionV1, calculationDefinition } from '../../schemas/calculation.ts';
import { libraryModifierCreate } from '../../schemas/libraryMetadata.ts';
import { evaluateCalculation, fixedCalculation, validateCalculation } from '../calculation.ts';
import type { EntryContext, EntryFields } from './contract.ts';
import { readEntry, readEntryDocument, writeEntry, writeEntryDocument } from './entryText.ts';
import {
  type Cost,
  type ModifierCost,
  calculationOf,
  costForms,
  costOf,
  readCost,
} from './modifierCost.ts';

const BASIC = '00000000-0000-4000-8000-0000000000b0';
const MARTIAL = '00000000-0000-4000-8000-0000000000a0';
const traits: EntryFields[] = [
  { name: 'Magery', key: 'magery', kind: 'advantage', sourceId: BASIC },
  { name: 'Status', key: 'status', kind: 'advantage', sourceId: BASIC },
  { name: 'Status', key: 'status', kind: 'disadvantage', sourceId: BASIC },
  { name: 'Luck', key: 'luck', kind: 'advantage', sourceId: BASIC },
  { name: 'Luck', key: 'ma-luck', kind: 'advantage', sourceId: MARTIAL },
  { name: 'Cutting and Running', key: 'c-r', kind: 'perk', sourceId: null },
];
const context: EntryContext = {
  sources: [
    { id: BASIC, name: 'Basic Set', abbreviation: 'B' },
    { id: MARTIAL, name: 'Martial Arts', abbreviation: 'MA' },
  ],
  names: { traits: traits.map(({ name }) => String(name)) } as unknown as EntryContext['names'],
  entries: (section) => (section === 'traits' ? traits : []),
};
const cost = (text: string) => {
  const read = readCost(text);
  if (!read.ok) throw new Error(read.problem.message);
  return read.value;
};
const price = (text: string, inputs: Record<string, number | string> = {}) =>
  evaluateCalculation(calculationOf(cost(text)), inputs).modifier;

describe('modifier costs', () => {
  it('compile to a rule that charges what they say', () => {
    expect(price('−20%')).toBe(-20);
    expect(price('+7.5 percent')).toBe(7.5);
    expect(price('-1 point')).toBe(-1);
    expect(price('-5%/level, max level 4', { level: 3 })).toBe(-15);
    expect(() => price('-5%/level, max level 4', { level: 5 })).toThrow();
    expect(price('+20% plus +10% per die, up to 6 dice', { dice: 2 })).toBe(40);
    expect(price('−2.5% each, from 0 to 4, in steps of 0.5', { count: 1.5 })).toBe(-3.75);
    expect(price('-10% to -40%, in steps of 5%, usually -20%')).toBe(-20);
    expect(price('Hearing -10%, Vision -20%', { option: 'vision' })).toBe(-20);
    expect(price('9 or less -10%; 12 or less -5%, usually 12 or less')).toBe(-5);
  });
  it.each([
    ['20%', '−20%'],
    ['-20', '-20%'],
    ['5 points', '+5 points'],
    ['−20% or so', ''],
    ['−20%, up to level 3', ''],
    ['−5% per yard', ''],
    ['−5% per level, up to level', ''],
    ['−5% per level, up to level 0', ''],
    ['−5% per level, up to 3, up to 4', ''],
    ['+0% per level', ''],
    ['−10% to −5 points', ''],
    ['−10% to −40%, usually −50%', ''],
    ['Hearing −10%, Vision', ''],
    ['Hearing −10%, hearing −20%', ''],
    ['Hearing −10%, Vision −5 points', ''],
    ['Hearing −10%, usually Smell', ''],
    ['−300%', ''],
    ['variable', ''],
    ['', ''],
  ])('refuse “%s”', (text, fix) => {
    const read = readCost(text);
    expect(read.ok).toBe(false);
    if (fix && !read.ok) expect(read.problem.fixes.map((item) => item.text)).toContain(fix);
  });
  it('recognise what the old form’s patterns stored', () => {
    const rule = (unit: 'level' | 'percentage', min: number, max: number) => {
      const made = fixedCalculation({ modifier: { value: -5, unit: 'percentage' } });
      made.inputs = [{ key: 'x', kind: 'number', label: 'x', unit, min, max, step: 1 }];
      if (unit === 'percentage') made.nodes = [{ id: 'modifier', op: 'input', key: 'x' }];
      else {
        made.nodes.push(
          { id: 'units', op: 'input', key: 'x' },
          { id: 'total', op: 'multiply', args: ['modifier', 'units'] },
        );
        if (made.outputs[0]) made.outputs[0].node = 'total';
      }
      return made;
    };
    const text = (stored: CalculationDefinitionV1) => {
      const found = costOf(stored);
      return found && costForms(found)[0];
    };
    expect(text(rule('level', 0, 99))).toBe('−5% per level, from 0 to 99');
    expect(text(rule('level', 1, 3))).toBe('−5% per level, up to level 3');
    expect(text(rule('percentage', -40, -10))).toBe('−40% to −10%');
  });
  it('never print a rule that does more than the line says', () => {
    const fixed = (change: (rule: CalculationDefinitionV1) => void) => {
      const rule = structuredClone(calculationOf(cost('−5% per level, up to level 4')));
      change(rule);
      return costOf(calculationDefinition.parse(rule));
    };
    expect(fixed(() => {})).not.toBeNull();
    expect(
      fixed(({ outputs }) => {
        if (outputs[0]) outputs[0].max = -10;
      }),
    ).toBeNull();
    expect(
      fixed(({ outputs }) => {
        if (outputs[0]) outputs[0].increment = 10;
      }),
    ).toBeNull();
    expect(
      fixed(({ nodes }) => {
        nodes[2] = { id: 'total', op: 'max', args: ['modifier', 'units'] };
      }),
    ).toBeNull();
    expect(
      fixed(({ inputs }) => {
        inputs.push({ key: 'extra', kind: 'boolean', label: 'Extra' });
      }),
    ).toBeNull();
  });
  it('read back to the same cost and a valid rule, whatever they are', () => {
    let state = 7;
    const random = () => {
      state = (Math.imul(state ^ (state >>> 15), 1 | state) + 0x6d2b79f5) | 0;
      return ((state ^ (state >>> 14)) >>> 0) / 4294967296;
    };
    const int = (min: number, max: number) => min + Math.floor(random() * (max - min + 1));
    const pick = <T>(items: readonly T[]) => items[int(0, items.length - 1)] as T;
    const steps = () => {
      const step = pick([1, 1, 5, 0.5]);
      const min = pick([0, 1, 1, 2, -3]);
      const count = int(0, 9);
      return {
        step,
        min,
        max: min + step * count,
        ...(random() < 0.3 ? { usual: min + step * int(0, count) } : {}),
      };
    };
    for (let round = 0; round < 1500; round++) {
      const labels = [
        ...new Set(
          Array.from({ length: int(1, 4) }, () =>
            pick(['Sight', '9 or less', 'usually', 'A, b', '-4', 'x "y"', 'Up to 5', '+5% extra']),
          ),
        ),
      ];
      const made = pick<() => Cost>([
        () => ({ kind: 'fixed', value: pick([0, -20, 12.5, 300, -1, 1]) }),
        () => ({
          kind: 'each',
          base: pick([0, 0, 10, -2.5]),
          each: pick([-5, 1, 2.5]),
          unit: pick(['level', 'dice', 'count', 'divisor'] as const),
          ...steps(),
        }),
        () => ({ kind: 'range', ...steps() }),
        () => ({
          kind: 'choice',
          options: labels.map((label) => ({ label, value: int(-20, 20) })),
          ...(random() < 0.4 ? { usual: labels[0] } : {}),
        }),
      ])();
      const wanted: ModifierCost = { costType: pick(['percent', 'flat'] as const), cost: made };
      const back = costForms(wanted)
        .map((text) => readCost(text))
        .find((read) => read.ok && Bun.deepEquals(read.value, wanted));
      expect({ wanted, back: back?.ok }).toEqual({ wanted, back: true });
      const rule = calculationOf(wanted);
      validateCalculation(rule);
      expect(costOf(rule)).toEqual(wanted);
    }
  });
});

const document = (rows: string) => `Name: Test\nType: Limitation\nCost: −10%\n${rows}`;
const applied = (text: string, stored: EntryFields | null = null) => {
  const read = readEntryDocument('modifiers', document(`Applies to: ${text}`), context, stored);
  return read.ok ? (read.body.applicability as Record<string, unknown>) : read.problems;
};
describe('what a modifier applies to', () => {
  it.each([
    ['all traits', { universal: true }],
    ['Advantages and perks', { traitKinds: ['advantage', 'perk'] }],
    ['tagged beacon, traits tagged "a, b"', { traitTags: ['beacon', 'a, b'] }],
    [
      'magery',
      { traits: [{ section: 'traits', key: 'magery', kind: 'advantage', sourceId: BASIC }] },
    ],
    [
      'Cutting and Running, the disadvantage Status, Luck from MA',
      {
        traits: [
          { section: 'traits', key: 'c-r', kind: 'perk', sourceId: null },
          { section: 'traits', key: 'status', kind: 'disadvantage', sourceId: BASIC },
          { section: 'traits', key: 'ma-luck', kind: 'advantage', sourceId: MARTIAL },
        ],
      },
    ],
  ])('reads %s', (text, expected) => {
    expect(applied(text)).toEqual({
      universal: false,
      traitKinds: [],
      traitTags: [],
      traits: [],
      ...expected,
    } as never);
  });
  it('asks which of several is meant, and offers names that work', () => {
    for (const [name, choices] of [
      ['Luck', ['Luck from B', 'Luck from MA']],
      ['Status', ['the advantage Status', 'the disadvantage Status']],
    ] as const) {
      const problems = applied(name) as unknown as { fixes: { text: string }[] }[];
      expect(problems[0]?.fixes.map(({ text }) => text)).toEqual([...choices]);
      for (const choice of choices) expect(applied(choice)).toHaveProperty('universal', false);
    }
    expect(applied('Majery')).toHaveProperty('0.fixes.0.text', 'Magery');
    expect(applied('advantages,')).toHaveLength(1);
  });
  it('keeps a stored reference as it is, and the advice beside it', () => {
    const reference = { section: 'traits', key: 'magery', sourceId: BASIC };
    const entry = libraryModifierCreate.parse({
      name: 'Test',
      category: 'limitation',
      calculation: fixedCalculation({ modifier: { value: -10, unit: 'percentage' } }),
      applicability: { traits: [reference], advisory: 'Ask first.\n\nReally.' },
    }) as EntryFields;
    const { text } = writeEntryDocument('modifiers', entry, context);
    expect(text).toContain('Applies to: Magery\nAdvice: Ask first. ¶¶ Really.');
    const read = readEntryDocument(
      'modifiers',
      text.replace('to: Magery', 'to: Magery, perks'),
      context,
      entry,
    );
    expect(read.ok && read.body.applicability).toEqual({
      universal: false,
      traitKinds: ['perk'],
      traitTags: [],
      traits: [reference],
      advisory: 'Ask first.\n\nReally.',
    });
  });
});
it('needs a cost before players can use it', () => {
  const text = 'Name: Test\nType: Limitation';
  expect(readEntryDocument('modifiers', text, context).ok).toBe(false);
  expect(readEntryDocument('modifiers', `${text}\nAccess: needs review`, context).ok).toBe(true);
});
it('prices by what was last written, and leaves a rule it cannot print alone', () => {
  const stored = libraryModifierCreate.parse({
    name: 'Test',
    category: 'enhancement',
    calculation: fixedCalculation({ modifier: { value: 10, unit: 'percentage' } }),
    applicability: { universal: true },
  }) as EntryFields;
  const read = readEntryDocument(
    'modifiers',
    'Name: Test\nType: Enhancement\nCost: +3 points\nApplies to: all traits',
    context,
    stored,
  );
  expect(read.ok && read.body).toMatchObject({
    costType: 'flat',
    calculation: fixedCalculation({ modifier: { value: 3, unit: 'points' } }),
  });
  const odd = { ...stored, costType: 'flat' };
  const printed = writeEntry('modifiers', odd, context);
  expect(printed.unwritable).toEqual(['cost']);
  expect(readEntry('modifiers', printed.text, context, odd)).toEqual({ ok: true, body: odd });
});
