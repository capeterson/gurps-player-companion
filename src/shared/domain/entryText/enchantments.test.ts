import { describe, expect, it } from 'bun:test';
import {
  type LibraryEnchantmentCreate,
  libraryEnchantmentCreate,
} from '../../schemas/campaignLibrary.ts';
import { enchantmentEffectTarget } from '../../schemas/inventory.ts';
import { sameRule } from '../ruleText.ts';
import type { EntryContext, EntryFields } from './contract.ts';
import { readEntry, readEntryDocument, writeEntry } from './entryText.ts';
import { choices } from './lineTests.ts';

const context = {
  names: {
    skills: ['First Aid', 'Guns', 'Broadsword', 'Parry Missile Weapons', 'Damage Control'],
  } as unknown as EntryContext['names'],
  sources: [],
  entries: () => [],
} satisfies EntryContext;
const read = (text: string) =>
  readEntryDocument('enchantments', `Name: Puissance\n${text}`, context);
const body = (text: string) => {
  const result = read(text);
  if (!result.ok) throw new Error(`${text}: ${result.problems[0]?.message}`);
  return result.body as unknown as LibraryEnchantmentCreate;
};

describe('enchantment lines people write', () => {
  const gives: [string, object[], string?][] = [
    [
      '+1 to hit, damage and accuracy',
      ['weapon_attack', 'weapon_damage', 'weapon_accuracy'].map((target) => ({ target, value: 1 })),
      '+1 to hit, damage and Accuracy',
    ],
    ['-1 Acc', [{ target: 'weapon_accuracy', value: -1 }], '−1 to Accuracy'],
    ['+2 fire damage', [{ target: 'weapon_damage', value: 2, damageType: 'fire' }]],
    ['+2 "void" damage', [{ target: 'weapon_damage', value: 2, damageType: 'void' }]],
    ['armour divisor 2', [{ target: 'armor_divisor', value: 2 }], 'armor divisor (2)'],
    [
      '+3 DR, +1 DB and 25% lighter',
      [
        { target: 'dr', value: 3 },
        { target: 'db', value: 1 },
        { target: 'weight_reduction_percent', value: 25 },
      ],
      '+3 DR',
    ],
    ['10% heavier', [{ target: 'weight_reduction_percent', value: -10 }]],
    [
      '+1 to Guns (Pistol) and first aid',
      [
        { target: 'skill', skillName: 'Guns (Pistol)', value: 1 },
        { target: 'skill', skillName: 'First Aid', value: 1 },
      ],
      '+1 to Guns (Pistol) and First Aid',
    ],
    ['+1 to Damage Control', [{ target: 'skill', skillName: 'Damage Control', value: 1 }]],
  ];
  for (const [text, effects, printed] of gives)
    it(text, () => {
      const entry = body(`Gives: ${text}`);
      expect(entry.effects).toEqual(effects as never);
      const lines = writeEntry('enchantments', entry as unknown as EntryFields, context).text.lines;
      expect(lines.gives?.[0]?.text).toBe(printed ?? text);
    });
  it('levels, with and without a name', () => {
    expect(
      body(
        'Level: 1 gives +1 damage\nLevel: Level 2 (Greater): +2 damage; +1 to hit\nLevel: 3 gives nothing',
      ).levels,
    ).toEqual([
      { level: 1, effects: [{ target: 'weapon_damage', value: 1 }] },
      {
        level: 2,
        label: 'Greater',
        effects: [
          { target: 'weapon_damage', value: 2 },
          { target: 'weapon_attack', value: 1 },
        ],
      },
      { level: 3, effects: [] },
    ]);
  });
  it('unwritten lines fit any item and add up', () => {
    const { applicability, stackingPolicy } = body('Fits: any item');
    expect({ applicability, stackingPolicy }).toEqual({
      applicability: 'any',
      stackingPolicy: { kind: 'stack' },
    });
    expect(
      body('With other: Puissance enchantments, only the highest bonus counts').stackingPolicy,
    ).toEqual({ kind: 'highest', key: 'puissance' });
  });
});

describe('enchantment lines that are refused', () => {
  for (const text of [
    'Fits: swords',
    'Fits: weapons and armor',
    'Gives: damage +1',
    'Gives: +1',
    'Gives: +2 weird damage',
    'Gives: +1 to Frist Aid',
    'Gives: +1 to hit when angry',
    'Gives: +1 damage per level',
    'Gives: armor divisor (0.5)',
    'Gives: 20% cheaper',
    'Gives: 200% lighter',
    'Gives: +1 to hit or damage',
    'Gives: +1 to hit;',
    'Gives: +3 DR on the skull',
    'Level: +1 damage',
    'Level: 0 gives +1 damage',
    'Level: 101 gives +1 damage',
    'Level: 1.5 gives +1 damage',
    'Level: 1 +1 damage',
    'Level: 1 (Greater gives +1 damage',
    'Level: 1 gives nothing much',
    'Level: 1 gives +1 damage\nLevel: 1 gives +2 damage',
    'With other: Puissance enchantments, the newest replaces the others',
    'With other: Puissance effects, only the highest bonus counts',
  ])
    it(text, () => expect(read(text).ok).toBe(false));
});

describe('generated enchantments', () => {
  const { int, pick } = choices(99);
  const maybe = (make: () => object) => (int(0, 1) === 0 ? make() : {});
  const name = (max: number) =>
    Array.from({ length: int(1, 4) }, () =>
      pick([
        ...context.names.skills,
        ...['to', 'hit', 'damage', 'fire', 'DR', 'and', 'or', '+1', '20%', 'lighter', 'gives'],
        ...['nothing', '(Pistol)', '(', ')', ',', ';', '"', '”', '\\', '.', '*', 'é', '’', ':'],
        ...['armor divisor', 'enchantments', 'other', 'per level', 'the', 'skill'],
      ]),
    )
      .join(pick([' ', '', ', ', '  ']))
      .slice(0, max)
      .trim() || 'X';
  const effects = () =>
    Array.from({ length: int(0, 3) }, () => {
      const target = pick(enchantmentEffectTarget.options);
      return {
        target,
        value: pick([1, 1, -100, 0, 2, 100]),
        ...(target === 'skill' ? { skillName: name(160) } : {}),
        ...(target === 'weapon_damage'
          ? maybe(() => ({ damageType: pick([name(40), 'cut', 'Fire']) }))
          : {}),
      };
    });
  it('print and read back exactly, with and without what is stored', () => {
    let rules = 0;
    for (let i = 0; i < 6000; i++) {
      const parsed = libraryEnchantmentCreate.safeParse({
        name: name(160),
        applicability: pick(['any', 'weapon', 'armor', 'shield']),
        effects: effects(),
        levels: [3, 1].map((level) => ({
          level,
          ...maybe(() => ({ label: name(80) })),
          effects: effects(),
        })),
        stackingPolicy: pick([{ kind: 'stack' }, { kind: 'highest', key: name(80) }]),
      });
      if (!parsed.success) continue;
      rules++;
      const entry = parsed.data as unknown as EntryFields;
      const { text, unwritable } = writeEntry('enchantments', entry, context);
      expect({ entry, unwritable }).toEqual({ entry, unwritable: [] });
      for (const stored of [entry, null]) {
        const lines = stored
          ? text.lines
          : Object.fromEntries(
              Object.entries(text.lines).map(([id, items]) => [
                id,
                items.map((item) => ({ text: item.text })),
              ]),
            );
        const back = readEntry('enchantments', { ...text, lines }, context, stored);
        if (!back.ok) throw new Error(JSON.stringify({ lines, problems: back.problems }));
        const { description: _none, ...rest } = back.body;
        const wanted = Object.fromEntries(Object.keys(entry).map((key) => [key, rest[key]]));
        expect({ lines, same: sameRule(wanted, entry) }).toEqual({ lines, same: true });
      }
    }
    expect(rules).toBeGreaterThan(5000);
  });
});
