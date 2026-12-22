import { describe, expect, it } from 'bun:test';
import { readFileSync } from 'node:fs';
import type { SituationalModifier } from '../../schemas/skill.ts';
import {
  type RuleInput,
  type SkillAction,
  type SkillModifierRule,
  type SkillProcedures,
  skillAction,
  skillModifierRule,
  skillProcedures,
} from '../../schemas/skillProcedures.ts';
import { parseLibraryYaml } from '../../yaml/library.ts';
import { sameRule } from '../ruleText.ts';
import { withLegacyModifiers } from '../skillProcedures.ts';
import type { EntryContext, EntryFields } from './contract.ts';
import { readEntry, readEntryDocument, writeEntry, writeEntryDocument } from './entryText.ts';
import { readAction, writeAction } from './procedures/actions.ts';
import { readBenefit, writeBenefit } from './procedures/benefits.ts';
import { readModifier, writeModifier } from './procedures/modifiers.ts';
import { mapInputs } from './procedures/phrases.ts';

const doc = parseLibraryYaml(
  readFileSync(new URL('../../../../bootstrap/lantern_coast.yaml', import.meta.url), 'utf8'),
);
const bundled = doc.library.skills ?? [];
const skills = [
  ...bundled.map(({ name }) => name),
  'First Aid',
  'Stealth',
  'Observation',
  'Survival',
  'Naturalist',
];
const context = {
  names: { skills, traits: ['Magery', 'Night Vision'], items: [], spells: [] },
  sources: [],
  entries: () => [],
} as unknown as EntryContext;

/** What a line does not show: ids, the book's wording, and the keys behind a question. */
const shown = (rule: object) => {
  const { id: _id, sourceText: _sourceText, ...rest } = rule as Record<string, unknown>;
  return mapInputs(rest, ({ domain, key, label }: RuleInput) =>
    ['character', 'skill', 'trait', 'tech_level'].includes(domain) ||
    `${domain}:${key}` === 'task:margin'
      ? `${domain}:${key}`
      : label,
  );
};
const value = <T>(
  read: { ok: true; value: T } | { ok: false; problem: { message: string } },
): T => {
  if (!read.ok) throw new Error(read.problem.message);
  return read.value;
};
const when = (text: string) => value(readModifier(text, context, undefined));
const action = (text: string) => value(readAction(text, context, undefined));
const benefit = (text: string) => value(readBenefit(text, context, undefined));

describe('bundled skills', () => {
  it('print every procedure and read it back without the stored rule', () => {
    let count = 0;
    for (const skill of bundled) {
      const { modifiers = [], actions = [], benefits = [] } = skill.procedures ?? {};
      for (const rule of modifiers)
        expect(shown(when(writeModifier(rule, context) ?? ''))).toEqual(shown(rule));
      for (const rule of actions)
        expect(shown(action(writeAction(rule, context) ?? ''))).toEqual(shown(rule));
      for (const rule of benefits)
        expect(shown(benefit(writeBenefit(rule, context) ?? ''))).toEqual(shown(rule));
      count += modifiers.length + actions.length + benefits.length;
    }
    expect(count).toBeGreaterThan(90);
  });
  it('print as a book would', () => {
    const rules = bundled.find(({ name }) => name === 'Beacon Resonance')?.procedures;
    expect(rules?.modifiers.map((rule) => writeModifier(rule, context))).toEqual([
      'The beacon lens is cracked: −2 to the roll',
    ]);
    expect(rules?.actions.map((rule) => writeAction(rule, context))).toEqual([
      'Examine a beacon pulse: takes 10 minutes; roll the skill; success: The GM identifies a plausible resonance pattern or a specific missing reference. Failure: The reading is inconclusive or misleading; the GM resolves any dangerous exposure manually.',
    ]);
  });
});

describe('When lines', () => {
  const yes = (label: string) => ({ input: { label }, operator: 'equals', value: true });
  const fixed = (amount: number) => ({ kind: 'fixed', value: amount });
  const cases: [string, object][] = [
    [
      'the beacon lens is cracked, -2 to the roll.',
      { when: [yes('the beacon lens is cracked')], value: fixed(-2), appliesTo: 'task_roll' },
    ],
    [
      'when the deck is wet, and when the wind is high: – 3 to rolls',
      { when: [yes('the deck is wet'), yes('the wind is high')], value: fixed(-3) },
    ],
    [
      'Holds are wet and crumbling: −2 to the roll',
      { when: [yes('Holds are wet and crumbling')], label: 'Holds are wet and crumbling' },
    ],
    [
      'note: a 6" gap, 3" deep: +1 to damage',
      { when: [yes('note: a 6" gap, 3" deep')], value: fixed(1), appliesTo: 'damage' },
    ],
    [
      'unless the lens is clean: −1 to the contest',
      {
        when: [{ input: { label: 'the lens is clean' }, operator: 'equals', value: false }],
        appliesTo: 'contest',
      },
    ],
    [
      'IQ 12+: +1 to the skill level',
      {
        when: [{ input: { domain: 'character', key: 'IQ' }, operator: 'at_least', value: 12 }],
        appliesTo: 'base_level',
      },
    ],
    [
      'the first aid skill is at least 14: +1 to the roll',
      { when: [{ input: { domain: 'skill', key: 'First Aid' }, operator: 'at_least', value: 14 }] },
    ],
    [
      'the Survival (Desert) skill is 12 or more: +1 to the roll',
      { when: [{ input: { domain: 'skill', key: 'Survival/Desert' }, value: 12 }] },
    ],
    [
      'the terrain is not "open": −1 to the time',
      {
        when: [{ input: { label: 'the terrain' }, operator: 'not_equals', value: 'open' }],
        appliesTo: 'time',
      },
    ],
    [
      'the light is poor: -5 to -2 to the roll',
      { value: { kind: 'range', minimum: -5, maximum: -2 } },
    ],
    [
      "always: −5 to the roll for each point of the campaign's tech level minus the skill's tech level",
      {
        when: [],
        value: {
          kind: 'per_difference',
          left: { input: { domain: 'tech_level', key: 'campaign' } },
          right: { input: { domain: 'tech_level', key: 'learned' } },
          factor: -5,
          step: 1,
        },
      },
    ],
    [
      'always: −1 to the roll when the distance is 0 to 5, −3 when it is 6 or more, shown as "Range"',
      {
        label: 'Range',
        value: {
          kind: 'table',
          rows: [
            { minimum: 0, maximum: 5, value: -1 },
            { minimum: 6, maximum: 10000, value: -3 },
          ],
        },
      },
    ],
    [
      'it is far: the modifier from "Size and Speed/Range" to the roll',
      { value: { kind: 'reference', ruleKey: 'Size and Speed/Range' } },
    ],
    [
      'it is dark: −4 to the roll, never below -6, only the lowest of the poor light modifiers counts, the poor light total is never below −8',
      {
        cap: { minimum: -6 },
        stacking: 'lowest',
        group: 'poor_light',
        groupCap: { minimum: -8 },
      },
    ],
  ];
  for (const [text, rule] of cases)
    it(text, () => {
      const read = when(text);
      expect(read).toMatchObject(rule);
      const again = writeModifier(read, context);
      expect(shown(when(again ?? ''))).toEqual(shown(read));
    });

  const refusals = [
    '',
    'the lens is cracked',
    'the lens is cracked:',
    'the lens is cracked: −2',
    'the lens is cracked: 2 to the roll',
    'the lens is cracked: −2 to skill',
    'the lens is cracked: −2 to the rol',
    'the lens is cracked: −2 to the roll and damage',
    'the lens is cracked: −2 to the roll, at most −4',
    'the lens is cracked: −2 to the roll, unless repaired',
    'the lens is cracked: −2 to the roll, never below −4, never below −6',
    'the lens is cracked: −2 to the roll, never below 2, never above 1',
    'the lens is cracked: −1 to the roll per yard',
    'always: −1 to the roll for each point of wind, maximum −5',
    'always: −1 to the roll for each point of wind minus 2 minus 3',
    'always: −1 to the roll when the distance is 0 to 5, −2 when it is 5 to 9',
    'always: −1 to the roll for each point of 2 × the margin',
    '−2 to the roll if the lens is cracked',
    'the Fist Aid skill is 12 or more: +1 to the roll',
    'the wind > 12: −1 to the roll',
    'the wind is over 12: −1 to the roll',
    'the wind 12+: −1 to the roll',
    'IQ: −1 to the roll',
    'it is dark: −1 to the roll, counts with the A modifiers, the B total is never below −3',
    'it is far: the modifier from Range to the roll',
    ': −2 to the roll',
  ];
  for (const text of refusals)
    it(`refuses “${text}”`, () => {
      const read = readModifier(text, context, undefined);
      if (read.ok) throw new Error(JSON.stringify(read.value));
      expect(read.problem.start).toBeGreaterThanOrEqual(0);
      expect(read.problem.end).toBeLessThanOrEqual(text.length);
    });
  it('fixes read as offered', () => {
    for (const text of [
      'the lens is cracked: −2',
      'the lens is cracked: 2 to the roll',
      'the lens is cracked: −2 to skill',
      'the lens is cracked: −2 to the roll, at most −4',
      '−2 to the roll if the lens is cracked',
      'the Fist Aid skill is 12 or more: +1 to the roll',
      'the wind 12+: −1 to the roll',
    ]) {
      const read = readModifier(text, context, undefined);
      if (read.ok) throw new Error(text);
      expect(read.problem.fixes.length).toBeGreaterThan(0);
      for (const { text: fix } of read.problem.fixes)
        when(text.slice(0, read.problem.start) + fix + text.slice(read.problem.end));
    }
  });
});

describe('Action lines', () => {
  it('reads what people type', () => {
    expect(
      action(
        'Bandage: takes a minute; roll vs. IQ -2; costs 1 FP and 2 bandages; Success by 5+, healing the margin × 2: Better. On a failure by 3 or more: Worse.',
      ),
    ).toEqual({
      id: '',
      label: 'Bandage',
      time: { amount: { kind: 'constant', value: 1 }, unit: 'minutes' },
      roll: { basis: 'attribute', attribute: 'IQ', modifier: -2 },
      costs: [
        { resource: 'fp', amount: { kind: 'constant', value: 1 } },
        { resource: 'quantity', amount: { kind: 'constant', value: 2 }, label: 'bandages' },
      ],
      outcomes: [
        {
          on: 'success',
          minimumMargin: 5,
          kind: 'healing',
          amount: {
            kind: 'input',
            input: { domain: 'task', key: 'margin', label: 'Margin' },
            factor: 2,
            offset: 0,
          },
          text: 'Better.',
        },
        { on: 'failure', maximumMargin: -3, kind: 'note', text: 'Worse.' },
      ],
    });
    expect(action('Sneak: roll stealth at −3; a Quick Contest vs. Observation')).toMatchObject({
      roll: { basis: 'other_skill', skillName: 'Stealth', modifier: -3 },
      contest: { kind: 'quick', opponent: 'Observation' },
    });
    expect(action('Trek: roll Survival (Desert)').roll?.skillName).toBe('Survival/Desert');
    expect(
      action('Rest: takes hours equal to the depth + 1; roll as described').time,
    ).toMatchObject({
      amount: { input: { label: 'the depth' }, factor: 1, offset: 1 },
      unit: 'hours',
    });
    expect(action('Wait:')).toMatchObject({ label: 'Wait', costs: [], outcomes: [] });
  });

  const prose = [
    'The GM says: roll again; note: this is final.',
    'Plain',
    'It takes 10 minutes; costs vary.',
    'lost; failure: is not an option',
    'Good. Failure: also good.',
    'good, failure: bad',
    'failure: at the start',
    'a critical success: rare',
    'one; costs 1 FP; two',
    'one. Roll the skill. two',
    'one; falure: two',
    'one; on a fumble: two',
    '"Stop!" he shouts.',
    '"Stop!"',
    '“Stop!”',
    'he says "wait; failure: no" and leaves',
    'a 6" gap; a 3" drop',
    'back\\slash and "quote',
    'ends with a semicolon;',
    ';',
    '"',
    ': : ;; ..',
    ' spaced ',
    'double  space',
    'success',
    'success by 5: again',
    'takes 10 minutes',
    'Stop. "Go; success: now."',
    'What? Success: maybe!',
    'e.g. 1.5 yards; i.e. close: enough',
  ];
  const make = (texts: readonly string[]): SkillAction =>
    skillAction.parse({
      id: 'a',
      label: 'Try: it',
      roll: { basis: 'skill' },
      outcomes: texts.map((text, index) => ({
        on: index % 2 ? 'failure' : 'success',
        kind: 'note',
        text,
      })),
    });
  it('keeps any outcome words exactly, alone and beside every other', () => {
    for (const first of prose)
      for (const texts of [[first], ...prose.map((second) => [first, second])]) {
        const rule = make(texts);
        const text = writeAction(rule, context);
        if (text === null) throw new Error(JSON.stringify(texts));
        expect(text).not.toContain('\n');
        expect(shown(action(text))).toEqual(shown(rule));
      }
  });
  it('leaves ordinary sentences without quotes', () => {
    for (const text of [prose[0], prose[1], prose[2], prose[12], prose[16], prose[29]])
      expect(writeAction(make([text ?? '']), context)).toEndWith(`success: ${text}`);
  });
  it('has no line for a break inside an outcome', () => {
    expect(writeAction(make(['one\ntwo']), context)).toBeNull();
    expect(writeAction(make(['one\u2028two']), context)).toBeNull();
  });

  for (const text of [
    '',
    'Bandage',
    'takes 10 minutes: roll the skill',
    'Bandage; takes 10 minutes; success: done',
    'Bandage: takes 10 minutes, roll the skill',
    'Bandage: takes 2 weeks',
    'Bandage: takes a while',
    'Bandage: takes 1 minute; takes 2 minutes',
    'Bandage: roll Fist Aid',
    'Bandage: roll the skill at 2',
    'Bandage: roll the skill twice',
    'Bandage: costs 10 minutes',
    'Bandage: costs 2 fatigue and pain',
    'Bandage: quick contest against Stelth',
    'Bandage: quick contest',
    'Bandage: contest against Stealth',
    'Bandage: success',
    'Bandage: success:',
    'Bandage: success by: done',
    'Bandage: success by a lot: done',
    'Bandage: success, healing 2d: done',
    'Bandage: success, joy 2: done',
    'Bandage: success: done; costs 1 FP',
    'Bandage: success: done; takes 10 minutes.',
    'Bandage: success: done; falure: worse',
    'Bandage: success: done; crit failure: worse',
    'Bandage: success: done, failure: worse',
    'Bandage: success: done; on a fail: worse',
    'Bandage: success: "done" and more; failure: "worse; success: no" then',
    'Bandage: sucess: done',
    'Bandage: something else',
  ])
    it(`refuses “${text}”`, () => {
      const read = readAction(text, context, undefined);
      if (read.ok) throw new Error(JSON.stringify(read.value));
      expect(read.problem.end).toBeLessThanOrEqual(Math.max(1, text.length));
    });
});

describe('Benefit lines', () => {
  it('reads thresholds and effects', () => {
    expect(
      benefit('Old hand: relative level +2, level 14+ and 8 points; gives +1 to Stealth'),
    ).toMatchObject({
      label: 'Old hand',
      when: { minimumRelativeLevel: 2, minimumAbsoluteLevel: 14, minimumPoints: 8 },
      effects: [{ target: 'skill', skillName: 'Stealth', value: 1 }],
    });
    expect(benefit('Local: for the Desert specialty.')).toMatchObject({
      when: { specialization: 'Desert' },
      effects: [],
    });
  });
  for (const text of [
    'Old hand',
    'Old hand:',
    'Old hand: DX+2',
    'Old hand: at attribute 2; gives +1 to Stealth',
    'Old hand: always; gives',
    'Old hand: always; gives +1 to Stelth',
    'Old hand: at level 12, at level 14',
    'Old hand: gives +1 to Stealth',
  ])
    it(`refuses “${text}”`, () => expect(readBenefit(text, context, undefined).ok).toBe(false));
});

describe('a whole skill', () => {
  const base: EntryFields = { name: 'Lockwork', attribute: 'DX', difficulty: 'A' };
  const choices = [
    { name: 'Vs. blind opponent', modifier: 4, description: 'Apply when it cannot see.' },
    { name: 'Crowded street', modifier: 2 },
  ];
  const old = readBack({
    ...base,
    situationalModifiers: choices,
    procedures: withLegacyModifiers(
      skillProcedures.parse({
        modifiers: [
          {
            id: 'rust',
            label: 'The lock is rusty',
            when: [
              {
                input: { domain: 'equipment', key: 'rusty', label: 'The lock is rusty' },
                operator: 'equals',
                value: true,
              },
            ],
            value: { kind: 'fixed', value: -2 },
            appliesTo: 'task_roll',
            sourceText: 'Kept wording',
          },
        ],
        actions: [{ id: 'open', label: 'Open a lock', sourceText: 'Kept action' }],
      }),
      choices,
    ),
  });
  function readBack(entry: EntryFields, stored: EntryFields | null = null): EntryFields {
    const read = readEntry(
      'skills',
      writeEntry('skills', entry, context).text,
      context,
      stored ?? entry,
    );
    if (!read.ok) throw new Error(JSON.stringify(read.problems));
    return read.body;
  }
  const lines = (entry: EntryFields) =>
    writeEntryDocument('skills', entry, context)
      .text.split('\n')
      .filter((line) => line.startsWith('When'));
  const edit = (change: (text: string) => string, stored: EntryFields = old) => {
    const { text } = writeEntryDocument('skills', stored, context);
    const read = readEntryDocument('skills', change(text), context, stored);
    if (!read.ok) throw new Error(JSON.stringify(read.problems));
    return read.body as {
      procedures: SkillProcedures;
      situationalModifiers: SituationalModifier[];
    };
  };

  it('prints an older choice once', () => {
    expect(lines(old)).toEqual([
      'When: The lock is rusty: −2 to the roll',
      'When: Vs. blind opponent: +4 to the roll',
      'When: Crowded street: +2 to the roll',
    ]);
    // A skill saved before procedures existed has only the older list.
    const { procedures: _, ...before } = old;
    expect(lines(before)).toHaveLength(2);
  });
  it('keeps an older choice and its copy in step', () => {
    const { procedures, situationalModifiers } = edit((text) => text.replace('+4', '+3'));
    expect(situationalModifiers).toEqual([
      { name: 'Vs. blind opponent', modifier: 3, description: 'Apply when it cannot see.' },
      { name: 'Crowded street', modifier: 2 },
    ]);
    expect(sameRule(procedures, withLegacyModifiers(procedures, situationalModifiers))).toBe(true);
    expect(procedures.modifiers.map(({ id }) => id)).toEqual(['rust', 'legacy-1', 'legacy-2']);
    expect(procedures.modifiers[0]?.sourceText).toBe('Kept wording');
  });
  it('removes an older choice with its copy', () => {
    const next = edit((text) => text.replace(/When: Vs.*\n/, ''));
    expect(next.situationalModifiers).toEqual([{ name: 'Crowded street', modifier: 2 }]);
    expect(next.procedures.modifiers.map(({ id }) => id)).toEqual(['rust', 'legacy-1']);
  });
  it('turns an older choice that says more into a rule of its own', () => {
    const next = edit((text) => text.replace('+4 to the roll', '+4 to damage'));
    expect(next.situationalModifiers).toEqual([{ name: 'Crowded street', modifier: 2 }]);
    const [, moved] = next.procedures.modifiers;
    expect(moved).toMatchObject({
      id: 'vs_blind_opponent',
      appliesTo: 'damage',
      sourceText: 'Apply when it cannot see.',
    });
    expect(moved?.when[0]?.input.key).not.toContain('legacy');
    expect(lines(next)).toHaveLength(3);
  });
  it('keeps the copies when only an action is added to a skill without procedures', () => {
    const { procedures: _, ...before } = old;
    const next = edit((text) => `${text}\nAction: Pick it: roll the skill`, before);
    expect(next.procedures.modifiers.map(({ id }) => id)).toEqual(['legacy-1', 'legacy-2']);
    expect(next.procedures.actions).toHaveLength(1);
  });
  it('asks a question once and gives every rule its own id', () => {
    const next = edit(
      (text) =>
        `${text}\nWhen: the lock is rusty: −1 to damage\nWhen: rust: −1 to the roll\nWhen: Rust: +1 to the time`,
    );
    const [first, second, third, fourth] = next.procedures.modifiers;
    expect(second?.when[0]?.input).toEqual({
      domain: 'equipment',
      key: 'rusty',
      label: 'the lock is rusty',
    });
    expect(first?.when[0]?.input.key).toBe('rusty');
    expect([third?.id, fourth?.id]).toEqual(['rust_2', 'rust_3']);
    expect(third?.when[0]?.input.key).toBe(fourth?.when[0]?.input.key ?? '');
  });
  it('keeps what an edited action does not show', () => {
    const next = edit((text) => text.replace('Open a lock:', 'Open a lock: takes 5 minutes'));
    expect(next.procedures.actions[0]).toMatchObject({
      id: 'open',
      sourceText: 'Kept action',
      time: { unit: 'minutes' },
    });
  });
});

// --------------------------------------------------------------- generated

function generator(seed: number) {
  let state = seed;
  const random = () => {
    state = (Math.imul(state ^ (state >>> 15), 1 | state) + 0x6d2b79f5) | 0;
    return ((state ^ (state >>> 14)) >>> 0) / 4294967296;
  };
  const int = (min: number, max: number) => min + Math.floor(random() * (max - min + 1));
  const pick = <T>(items: readonly T[]) => items[int(0, items.length - 1)] as T;
  const maybe = <T>(make: () => T) => (random() < 0.4 ? make() : undefined);
  const words = [
    'the wind',
    'cracked',
    'IQ',
    'Will',
    'the margin',
    'success:',
    '; failure:',
    'by 3',
    ':',
    ';',
    ',',
    '. ',
    '"',
    '\\',
    '“',
    '”',
    'is',
    '12 or more',
    'and when',
    'unless',
    'always',
    'minus',
    '×',
    '2',
    '−2',
    'to the roll',
    'takes 10 minutes',
    'costs 1 FP',
    'roll the skill',
    'Stealth',
    'the Stealth skill',
    '(Desert)',
    '/',
    'and 2',
    'equal to',
    'uses',
    'x',
    '6"',
    '.',
    '!',
    'critical',
    'for',
    '(note',
    'when',
    'legacy-1',
    'shown as',
    'é',
    'if',
    'or',
    'Dress a wound',
    'gives',
    '-',
  ];
  const text = (max = 100) =>
    Array.from({ length: int(1, 5) }, () => pick(words))
      .join(pick([' ', ' ', '']))
      .slice(0, max)
      .trim() || 'X';
  return { random, int, pick, maybe, text };
}
const drop = <T>(row: T): T => JSON.parse(JSON.stringify(row)) as T;

describe('generated rules', () => {
  const g = generator(20261222);
  const number = () => g.pick([0, 1, 2, -1, -5, 0.5, g.int(-20, 20), 10000, -10000]);
  const input = () =>
    ({
      domain: g.pick([
        'task',
        'equipment',
        'environment',
        'character',
        'skill',
        'trait',
        'tech_level',
        'campaign',
      ] as const),
      key: g.pick(['IQ', 'Per', 'margin', 'learned', 'points', 'Stealth', 'Magery', 'a', g.text()]),
      label: g.text(),
    }) satisfies RuleInput;
  const amount = () =>
    g.random() < 0.6
      ? { kind: 'constant', value: number() }
      : {
          kind: 'input',
          input: input(),
          factor: g.pick([1, number()]),
          offset: g.pick([0, number()]),
        };
  const bounds = () => ({
    minimum: g.maybe(() => g.int(-9, 0)),
    maximum: g.maybe(() => g.int(0, 9)),
  });
  const modifier = () => {
    const start = number();
    const conditions = Array.from({ length: g.int(0, 3) }, () => ({
      input: input(),
      operator: g.pick(['equals', 'equals', 'not_equals', 'at_least', 'at_most']),
      value: g.pick([true, true, false, number(), g.text()]),
    }));
    return {
      id: 'stored',
      label: g.pick([g.text(), conditions[0]?.input.label ?? 'Always']),
      when: conditions,
      value: g.pick([
        () => ({ kind: 'fixed', value: number() }),
        () => ({ kind: 'range', minimum: start, maximum: start + g.int(0, 5) }),
        () => ({
          kind: 'per_difference',
          left: amount(),
          right: amount(),
          factor: number(),
          step: g.pick([1, 2, 0.5]),
          rounding: g.pick(['floor', 'ceil', 'truncate']),
        }),
        () => ({
          kind: 'table',
          input: input(),
          rows: [0, 1, 2].slice(g.int(0, 2)).map((row) => ({
            minimum: g.pick([row * 10, row ? row * 10 : -10000]),
            maximum: row * 10 + g.pick([0, 5]),
            value: number(),
          })),
        }),
        () => ({ kind: 'reference', ruleKey: g.text() }),
      ])(),
      appliesTo: g.pick(['base_level', 'task_roll', 'contest', 'damage', 'time']),
      stacking: g.pick(['stack', 'stack', 'highest', 'lowest', 'exclusive_group']),
      group: g.maybe(() => g.pick(['light', 'poor_light', 'Poor light', g.text()])),
      cap: g.maybe(bounds),
      groupCap: g.maybe(bounds),
      sourceText: g.maybe(() => 'Book words'),
    };
  };
  const makeAction = () => ({
    id: 'stored',
    label: g.text(),
    roll: g.maybe(() => ({
      basis: g.pick(['skill', 'attribute', 'other_skill', 'prose_only']),
      attribute: g.maybe(() => g.pick(['IQ', 'Per', 'Other'])),
      skillName: g.maybe(() => g.pick(['Stealth', 'Survival/Desert', g.text()])),
      modifier: g.pick([0, number()]),
      notes: g.maybe(() => g.text()),
    })),
    time: g.maybe(() => ({
      amount: amount(),
      unit: g.pick(['seconds', 'minutes', 'hours', 'days']),
    })),
    costs: Array.from({ length: g.int(0, 2) }, () => ({
      resource: g.pick(['hp', 'fp', 'quantity']),
      amount: amount(),
      label: g.maybe(() => g.pick(['bandages', g.text()])),
    })),
    contest: g.maybe(() => ({
      kind: g.pick(['quick', 'regular']),
      opponent: g.pick(['Stealth', 'Will', 'Per', 'Survival (Desert)', g.text()]),
    })),
    outcomes: Array.from({ length: g.int(0, 3) }, () => ({
      on: g.pick(['success', 'failure', 'critical_success', 'critical_failure']),
      minimumMargin: g.maybe(() => g.int(-6, 3)),
      maximumMargin: g.maybe(() => g.int(-3, 6)),
      kind: g.pick(['note', 'note', 'healing', 'recovery', 'damage', 'distance', 'time']),
      amount: g.maybe(amount),
      text: g.pick([g.text(), `${g.text()}; ${g.text()}`, `${g.text()}. ${g.text()}: ${g.text()}`]),
    })),
    sourceText: g.maybe(() => 'Book words'),
  });

  /** Each kind: make a stored rule, print it, and read it with and without what is stored. */
  function roundTrip<T extends SkillModifierRule | SkillAction>(
    make: () => unknown,
    parse: (raw: unknown) => { success: boolean; data?: T },
    write: (rule: T, context: EntryContext) => string | null,
    read: (
      text: string,
      context: EntryContext,
      stored: T | undefined,
    ) => ReturnType<typeof readModifier> | ReturnType<typeof readAction>,
  ) {
    let written = 0;
    let tried = 0;
    for (let round = 0; round < 6000; round++) {
      const rule = parse(drop(make())).data;
      if (!rule) continue;
      tried++;
      const text = write(rule, context);
      if (text === null) continue;
      written++;
      const fresh = read(text, context, undefined);
      if (!fresh.ok) throw new Error(`${text}\n${fresh.problem.message}`);
      expect({ text, rule: shown(fresh.value) }).toEqual({ text, rule: shown(rule) });
      const kept = read(text, context, rule);
      if (!kept.ok || !sameRule(drop(kept.value), drop(rule)))
        throw new Error(`${text}\n${JSON.stringify(rule)}\n${JSON.stringify(kept)}`);
      // Any damaged line is refused, or means one thing that prints and reads the same.
      const at = g.int(0, text.length);
      const damaged =
        text.slice(0, at) + g.pick(['', ';', ':', '"', ', ', '. ']) + text.slice(at + g.int(0, 4));
      const other = read(damaged, context, undefined);
      if (!other.ok) continue;
      const again = write(other.value as T, context);
      if (again === null) {
        // Only a code used as a rule's name, or one question under two keys, has no line.
        expect(damaged).toMatch(/_|margin/);
        continue;
      }
      const back = read(again, context, undefined);
      expect({ damaged, same: back.ok && sameRule(shown(back.value), shown(other.value)) }).toEqual(
        {
          damaged,
          same: true,
        },
      );
    }
    return written / tried;
  }
  it('modifiers never read as a different rule', () => {
    const share = roundTrip<SkillModifierRule>(
      modifier,
      (raw) => skillModifierRule.safeParse(raw),
      writeModifier,
      readModifier,
    );
    expect(share).toBeGreaterThan(0.2);
  });
  it('actions never read as a different rule', () => {
    const share = roundTrip<SkillAction>(
      makeAction,
      (raw) => skillAction.safeParse(raw),
      writeAction,
      readAction,
    );
    expect(share).toBeGreaterThan(0.2);
  });
});
