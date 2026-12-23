import { describe, expect, it } from 'bun:test';
import { libraryTraitCreate } from '../../schemas/campaignLibrary.ts';
import type { EntryContext, EntryFields } from './contract.ts';
import { readEntry, readEntryDocument, writeEntry, writeEntryDocument } from './entryText.ts';

const context: EntryContext = {
  sources: [],
  names: new Proxy({}, { get: () => [] }) as EntryContext['names'],
  entries: () => [],
};
const trait = (more: object) =>
  libraryTraitCreate.parse({
    name: 'Luck',
    kind: 'advantage',
    basePoints: 15,
    ...more,
  }) as EntryFields;
const read = (rows: string, stored: EntryFields | null = null) =>
  readEntryDocument(
    'traits',
    `Name: Luck\nType: Advantage\nCost: 15 points\n${rows}`,
    context,
    stored,
  );
const body = (rows: string, stored: EntryFields | null = null) => {
  const result = read(rows, stored);
  if (!result.ok) throw new Error(result.problems[0]?.message);
  return result.body;
};

describe('options', () => {
  it('read tiers, multipliers and explanations', () => {
    expect(
      body(
        'Options: Extraordinary Luck +15 points; Ridiculous Luck + 45 pts\nOptions: Tough Skin x0.5 -1 point: Only against: cuts.\nOptions: Plain (same cost)',
      ).variants,
    ).toEqual([
      { name: 'Extraordinary Luck', pointCostDelta: 15 },
      { name: 'Ridiculous Luck', pointCostDelta: 45 },
      {
        name: 'Tough Skin',
        pointCostMultiplier: 0.5,
        pointCostDelta: -1,
        description: 'Only against: cuts.',
      },
      { name: 'Plain' },
    ]);
  });
  it.each([
    ['Extraordinary Luck 30 points', ' +30 points'],
    ['Extraordinary Luck', 'Extraordinary Luck (same cost)'],
    ['Tough Skin ×50', ''],
    ['Tough Skin ×0.5, tough skin ×2', ''],
    ['Tough Skin ×0.5, Hardened +5 points: Both explained.', ''],
    ['+15 points', ''],
    ['Tough Skin ×0.5,', ''],
  ])('refuse “%s”', (text, fix) => {
    const result = read(`Options: ${text}`);
    expect(result.ok).toBe(false);
    if (fix && !result.ok) expect(result.problems[0]?.fixes[0]?.text).toBe(fix);
  });
});

describe('enhancements and limitations', () => {
  const mixed = trait({
    availableModifiers: [
      { name: 'Reliable', category: 'enhancement', costType: 'percent', costValue: 5 },
      {
        name: 'Mitigator (-50%)',
        category: 'limitation',
        costType: 'percent',
        costValue: -50,
        description: 'Daily.\nReally.',
      },
      { name: 'Cosmic', category: 'enhancement', costType: 'percent', costValue: 50, group: 'odd' },
    ],
  });
  it('keep their shared order while one of them changes', () => {
    const { text } = writeEntryDocument('traits', mixed, context);
    expect(text).toContain(
      'Enhancement: Reliable, +5%\nEnhancement: Cosmic, +50%, group odd\nLimitation: Mitigator (-50%), −50%: Daily. ¶ Really.',
    );
    const next = readEntryDocument(
      'traits',
      text
        .replace('+50%, group odd', '+60%')
        .replace('Limitation:', 'Limitation: New, −1 point\nLimitation:'),
      context,
      mixed,
    );
    expect(next.ok && next.body.availableModifiers).toMatchObject([
      { name: 'Reliable' },
      { name: 'New', category: 'limitation', costType: 'flat', costValue: -1 },
      { name: 'Cosmic', costValue: 60 },
      { name: 'Mitigator (-50%)', description: 'Daily.\nReally.' },
    ]);
  });
  it('store a rule only for a cost the player chooses', () => {
    const [leveled, fixed] = body(
      'Limitation: Resist on 12, +0%, group self-control\nEnhancement: Reliable, +5% per level, up to level 10: Steadier.',
    ).availableModifiers as Record<string, unknown>[];
    expect([fixed, leveled]).toMatchObject([
      { name: 'Resist on 12', costValue: 0, group: 'self-control' },
      {
        name: 'Reliable',
        costType: 'percent',
        calculation: { inputs: [{ key: 'level', max: 10 }] },
      },
    ]);
    expect(fixed).not.toHaveProperty('calculation');
  });
  it.each(['Mitigator', 'Mitigator −60%', 'Mitigator, 60%', ', −60%', 'Mitigator, −60%, odd'])(
    'refuse “%s”',
    (text) => {
      expect(read(`Limitation: ${text}`).ok).toBe(false);
    },
  );
});

it('keeps a modifier no line can print beside the ones that changed', () => {
  const odd = {
    name: 'Odd',
    category: 'limitation',
    costType: 'percent',
    costValue: 0,
    calculation: {
      version: 1,
      inputs: [{ key: 'on', kind: 'boolean', label: 'On' }],
      tables: [],
      nodes: [
        { id: 'on', op: 'input', key: 'on' },
        { id: 'a', op: 'constant', value: -10 },
        { id: 'c', op: 'abs', arg: 'a' },
      ],
      outputs: [
        {
          key: 'modifier',
          unit: 'percentage',
          node: 'c',
          rounding: 'exact',
          increment: 1,
          min: -200,
          max: 0,
        },
      ],
    },
  };
  const plain = { name: 'Plain', category: 'limitation', costType: 'percent', costValue: -10 };
  const stored = trait({ availableModifiers: [odd, plain] });
  const printed = writeEntry('traits', stored, context);
  expect(printed.unwritable).toEqual(['limitation']);
  expect(printed.text.lines.limitation).toEqual([{ text: 'Plain, −10%', from: 1 }]);
  expect(readEntry('traits', printed.text, context, stored)).toEqual({ ok: true, body: stored });
  const lines = { ...printed.text.lines, limitation: [{ text: 'Plain, −15%', from: 1 }] };
  const next = readEntry('traits', { ...printed.text, lines }, context, stored);
  expect(next.ok && next.body.availableModifiers).toMatchObject([
    odd,
    { ...plain, costValue: -15 },
  ]);
});

it('never reads random options and modifiers back as others', () => {
  let state = 99;
  const random = () => {
    state = (Math.imul(state ^ (state >>> 15), 1 | state) + 0x6d2b79f5) | 0;
    return ((state ^ (state >>> 14)) >>> 0) / 4294967296;
  };
  const pick = <T>(items: readonly T[]) => items[Math.floor(random() * items.length)] as T;
  const maybe = (value: object) => (random() < 0.4 ? value : {});
  const NAMES = [
    'Luck ×2',
    'A, b',
    'x: y',
    '"q"',
    'Tier 2',
    'Up +5 points',
    'group a',
    '(same cost)',
    'Oak',
  ];
  const NOTES = ['Plain.', 'One\n\ntwo', 'a: b, −20%', '"q"'];
  for (let round = 0; round < 1000; round++) {
    const entry = trait({
      variants: [...new Set([pick(NAMES), pick(NAMES), pick(NAMES)])].map((name) => ({
        name,
        ...maybe({ pointCostDelta: pick([0, 5, -1]) }),
        ...maybe({ pointCostMultiplier: pick([0.5, 1, 20]) }),
        ...maybe({ description: pick(NOTES) }),
      })),
      availableModifiers: [pick(NAMES), pick(NAMES)].map((name) => ({
        name,
        ...pick([
          { category: 'enhancement', costValue: pick([0, 2.5, 100]) },
          { category: 'limitation', costValue: pick([0, -2.5, -20]) },
        ]),
        costType: pick(['percent', 'flat']),
        ...maybe({ group: pick(['range', 'a, b', 'group: c']) }),
        ...maybe({ description: pick(NOTES) }),
      })),
    });
    const { text, unwritable } = writeEntryDocument('traits', entry, context);
    expect({ text, unwritable }).toEqual({ text, unwritable: [] });
    const back = readEntryDocument('traits', text, context);
    if (!back.ok) throw new Error(`${text}\n${back.problems[0]?.message}`);
    expect(back.body.variants).toEqual(entry.variants);
    const sorted = (value: unknown) =>
      [...(value as { category: string }[])].sort((a, b) =>
        a.category < b.category ? -1 : a.category > b.category ? 1 : 0,
      );
    expect(sorted(back.body.availableModifiers)).toEqual(sorted(entry.availableModifiers));
  }
});
