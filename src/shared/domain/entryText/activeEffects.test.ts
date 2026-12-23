import { describe, expect, it } from 'bun:test';
import {
  type ActiveEffectDefinition,
  activeEffectDefinitionCreate,
} from '../../schemas/activeEffects.ts';
import { sameRule } from '../ruleText.ts';
import type { EntryContext, EntryFields } from './contract.ts';
import { readEntry, readEntryDocument, writeEntry, writeEntryDocument } from './entryText.ts';
import { choices } from './lineTests.ts';

const context = {
  names: { skills: ['First Aid'], items: [] } as unknown as EntryContext['names'],
  sources: [],
  entries: () => [],
} satisfies EntryContext;
const document = (text: string, stored: EntryFields | null = null) =>
  readEntryDocument('activeEffects', `Name: Beacon Ward\n${text}`, context, stored);
const body = (text: string, stored: EntryFields | null = null) => {
  const read = document(text, stored);
  if (!read.ok) throw new Error(`${text}: ${read.problems.map((item) => item.message).join(' ')}`);
  return read.body as unknown as ActiveEffectDefinition;
};
const make = (rest: Record<string, unknown>) =>
  activeEffectDefinitionCreate.parse({
    name: 'Beacon Ward',
    stacking: { kind: 'highest', key: 'beacon_ward' },
    ...rest,
  }) as unknown as EntryFields;
const lines = (entry: EntryFields) => writeEntryDocument('activeEffects', entry, context).text;

describe('lasts', () => {
  for (const [text, duration] of [
    ['6 rounds', { kind: 'rounds', amount: 6 }],
    ['for 10 min.', { kind: 'minutes', amount: 10 }],
    ['an hour', { kind: 'hours', amount: 1 }],
    ['1,000 turns', { kind: 'rounds', amount: 1000 }],
    ['Until ended.', { kind: 'indefinite' }],
    ['indefinitely', { kind: 'indefinite' }],
  ] as const)
    it(text, () => expect(body(`Lasts: ${text}`).duration).toEqual(duration));
  for (const [text, fix] of [
    ['10 seconds', '10 rounds'],
    ['2 days', '48 hours'],
    ['0 rounds'],
    ['1 hour 30 minutes'],
    ['a while'],
    ['6'],
    ['100001 rounds'],
    ['1.5 hours'],
  ] as const)
    it(`refuses ${text}`, () => {
      const read = document(`Lasts: ${text}`);
      expect(read.ok).toBe(false);
      if (!read.ok && fix) expect(read.problems[0]?.fixes[0]?.text).toBe(fix);
    });
});

describe('repeats', () => {
  it('unwritten, only the highest of the same effect counts, and no line says so', () => {
    const entry = body('Gives: +1 DR');
    expect(entry.stacking).toEqual({ kind: 'highest', key: 'beacon_ward' });
    expect(lines(entry as unknown as EntryFields)).not.toContain('With other');
  });
  for (const [text, stacking] of [
    ['With other Beacon Ward effects, bonuses add up', { kind: 'additive', key: 'beacon_ward' }],
    ['effects with this name, they add up', { kind: 'additive', key: 'beacon_ward' }],
    ['bonuses stack', { kind: 'additive', key: 'beacon_ward' }],
    ['ward spell effects, only the highest counts', { kind: 'highest', key: 'ward_spell' }],
    ['"Ward Spells" effects, the newest replaces', { kind: 'replace', key: 'Ward Spells' }],
  ] as const)
    it(text, () => {
      const entry = body(`With other: ${text}`);
      expect(entry.stacking).toEqual(stacking);
      expect(
        body(
          lines(entry as unknown as EntryFields)
            .split('\n')
            .slice(1)
            .join('\n'),
        ),
      ).toEqual(entry);
    });
  for (const text of [
    'effects',
    'Beacon Ward effects',
    'effects, the highest wins',
    'Beacon Ward, bonuses add up',
  ])
    it(`refuses ${text}`, () => expect(document(`With other: ${text}`).ok).toBe(false));
  it('a stored family is shown, kept when renamed, and dropped with its line', () => {
    const entry = make({ stacking: { kind: 'highest', key: 'wards' } });
    const { text } = writeEntry('activeEffects', entry, context);
    expect(text.lines.repeats?.[0]?.text).toBe('wards effects, only the highest bonus counts');
    const renamed = readEntry('activeEffects', { ...text, name: 'Harbor Ward' }, context, entry);
    expect(renamed.ok && renamed.body.stacking).toEqual({ kind: 'highest', key: 'wards' });
    const { repeats: _repeats, ...rest } = text.lines;
    const dropped = readEntry('activeEffects', { ...text, lines: rest }, context, entry);
    expect(dropped.ok && dropped.body.stacking).toEqual({ kind: 'highest', key: 'beacon_ward' });
  });
  it('renaming an effect keeps the group its copies already share', () => {
    const entry = make({});
    const { text } = writeEntry('activeEffects', entry, context);
    const renamed = readEntry('activeEffects', { ...text, name: 'Harbor Ward' }, context, entry);
    expect(renamed.ok && renamed.body.stacking).toEqual({ kind: 'highest', key: 'beacon_ward' });
  });
});

describe('grants', () => {
  it('reads every part', () => {
    expect(
      body(
        'Grants: Sense: See beacon markings, type light, range 10, note "Dim; at night." when at sea',
      ).capabilities,
    ).toEqual([
      {
        kind: 'sense',
        key: 'see_beacon_markings',
        label: 'See beacon markings',
        parameters: { type: 'light', range: 10, notes: 'Dim; at night.' },
        conditionGroup: 'at_sea',
        conditionLabel: 'at sea',
      },
    ]);
  });
  it('shares a situation with the bonuses of the same entry', () => {
    const stored = make({
      effects: [{ target: 'st', value: 1, conditionGroup: 'stormy', conditionLabel: 'at sea' }],
    });
    const entry = body('Gives: +1 to ST when at sea\nGrants: ability: Swim when at sea', stored);
    expect(entry.effects[0]?.conditionGroup).toBe('stormy');
    expect(entry.capabilities[0]?.conditionGroup).toBe('stormy');
  });
  it('keeps the stored key while the name stays', () => {
    const stored = make({
      capabilities: [
        { kind: 'sense', key: 'sight', label: 'See beacons', parameters: { type: '', range: 10 } },
      ],
    });
    expect(body('Grants: sense: See beacons, within 20 yards', stored).capabilities).toEqual([
      { kind: 'sense', key: 'sight', label: 'See beacons', parameters: { type: '', range: 20 } },
    ]);
    expect(body('Grants: sense: See ghosts', stored).capabilities[0]?.key).toBe('see_ghosts');
  });
  for (const text of [
    'Dark Vision',
    'sense:',
    'sense: Dark Vision, far away',
    'sense: Dark Vision, within 10 miles',
    'sense: Dark Vision, within 10001 yards',
    'sense: Dark Vision, note not quoted',
    'sense: Dark Vision, type a, type b',
    'sense: Dark Vision; ability: Fly',
    'sense: Dark Vision when',
    'sense: "Dark Vision" at night',
  ])
    it(`refuses ${text}`, () => expect(document(`Grants: ${text}`).ok).toBe(false));
});

describe('generated active effects', () => {
  const { int, pick } = choices(77);
  const maybe = (make: () => object) => (int(0, 1) === 0 ? make() : {});
  const name = (max: number) =>
    Array.from({ length: int(1, 4) }, () =>
      pick([
        ...['Ward', 'other', 'with', 'effects', 'effect', 'bonuses add up', 'the newest', 'note'],
        ...['type', 'when', 'only', 'if', '"', '“', ',', ';', ':', '_', '\\', '.', '1', '-1', 'é'],
        ...['within 10 yards', 'sense:', 'this name', '雪', '’', '(', ')', 'per level', 'and +1'],
      ]),
    )
      .join(pick([' ', '', ', ', '_']))
      .slice(0, max)
      .trim() || 'X';
  it('print, stay as stored, and mean the same when read alone', () => {
    let rules = 0;
    for (let i = 0; i < 6000; i++) {
      const parsed = activeEffectDefinitionCreate.safeParse({
        name: name(160).replaceAll(':', '') || 'X',
        duration: pick([
          { kind: 'indefinite' },
          { kind: pick(['rounds', 'minutes', 'hours']), amount: int(1, 3) },
        ]),
        stacking: { kind: pick(['additive', 'highest', 'replace']), key: name(120) },
        capabilities: [
          {
            kind: pick(['sense', 'resistance', 'capability']),
            key: 'stored',
            label: name(160),
            ...maybe(() => ({
              parameters: {
                ...maybe(() => ({ type: name(80) })),
                ...maybe(() => ({ range: int(0, 1999) / 4 })),
                ...maybe(() => ({ notes: name(1000) })),
              },
            })),
            ...maybe(() => ({ conditionGroup: 'stored', conditionLabel: name(120) })),
          },
        ],
      });
      if (!parsed.success) continue;
      rules++;
      const entry = parsed.data as unknown as EntryFields;
      const { text, unwritable } = writeEntry('activeEffects', entry, context);
      expect({ entry, unwritable }).toEqual({ entry, unwritable: [] });
      const kept = readEntry('activeEffects', text, context, entry);
      expect(kept).toEqual({ ok: true, body: entry as Record<string, unknown> });
      const bare = Object.fromEntries(
        Object.entries(text.lines).map(([id, items]) => [
          id,
          items.map((item) => ({ text: item.text })),
        ]),
      );
      const fresh = readEntry('activeEffects', { ...text, lines: bare }, context);
      if (!fresh.ok) throw new Error(JSON.stringify({ bare, problems: fresh.problems }));
      const plain = (value: EntryFields) => ({
        stacking: value.stacking,
        duration: value.duration,
        capabilities: (value.capabilities as ActiveEffectDefinition['capabilities']).map(
          ({ key: _key, conditionGroup: _group, parameters, ...rest }) => ({
            ...rest,
            ...parameters,
          }),
        ),
      });
      expect({ bare, same: sameRule(plain(fresh.body), plain(entry)) }).toEqual({
        bare,
        same: true,
      });
    }
    expect(rules).toBeGreaterThan(5000);
  });
});
