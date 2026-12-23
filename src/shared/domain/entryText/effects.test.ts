import { describe, expect, it } from 'bun:test';
import { HIT_LOCATIONS } from '../../constants/hitLocations.ts';
import {
  EFFECT_TARGETS,
  type LibraryTraitEffect,
  WEAPON_EFFECT_TARGETS,
  libraryTraitEffect,
} from '../../schemas/effects.ts';
import { sameRule } from '../ruleText.ts';
import { ruleKey } from '../situations.ts';
import type { EntryContext, EntryFields } from './contract.ts';
import { givesLines, readGives, writeGives } from './effects.ts';
import { choices } from './lineTests.ts';

const context = {
  names: {
    skills: [
      'First Aid',
      'Broadsword',
      'Guns',
      'Thaumatology',
      'Parry Missile Weapons',
      'Hide and Seek',
      'Hide',
      'Naturalist (Earth)',
      'Naturalist',
      'Karate',
    ],
    items: ['Broadsword', 'Rapier, Fine (TL4)', 'Buckler', 'Shortsword'],
  } as unknown as EntryContext['names'],
  sources: [],
  entries: () => [],
} satisfies EntryContext;
const read = (text: string, stored?: readonly LibraryTraitEffect[]) => {
  const result = readGives(text, context, stored);
  if (!result.ok) throw new Error(`${text}: ${result.problem.message}`);
  return result.value;
};
const effect = (rest: Record<string, unknown>) =>
  libraryTraitEffect.parse(rest) as LibraryTraitEffect;
const skill = (skillName: string, more: object = {}) => ({
  weaponSelector: { kind: 'weapon_skill', skillName, ...more },
});
const item = (libraryItemName: string, more: object = {}) => ({
  weaponSelector: { kind: 'library_item', libraryItemName, ...more },
});

describe('bonuses people write', () => {
  const cases: [string, Record<string, unknown>[], string?][] = [
    [
      '+1 to Dodge, Parry, and Block',
      ['dodge', 'parry', 'block'].map((target) => ({ target, value: 1 })),
      '+1 to Dodge, Parry and Block',
    ],
    [
      'Gives +1 to all active defenses.',
      ['dodge', 'parry', 'block'].map((target) => ({ target, value: 1 })),
      '+1 to Dodge, Parry and Block',
    ],
    ['- 2 to dexterity', [{ target: 'dx', value: -2 }], '−2 to DX'],
    ['+1 ST', [{ target: 'st', value: 1 }], '+1 to ST'],
    ['+2 to first aid', [{ target: 'skill', skillName: 'First Aid', value: 2 }], '+2 to First Aid'],
    ['+1 to First Aid/TL', [{ target: 'skill', skillName: 'First Aid', value: 1 }]],
    [
      '+1/level to Thaumatology',
      [{ target: 'skill', skillName: 'Thaumatology', value: 1, scaling: 'per_level' }],
      '+1 to Thaumatology per level',
    ],
    [
      '+1 to Guns (Pistol) and Guns (any)',
      [
        { target: 'skill', skillName: 'Guns', skillSpecialty: 'Pistol', value: 1 },
        { target: 'skill', skillName: 'Guns', skillSpecialty: '*', value: 1 },
      ],
      '+1 to Guns (Pistol) and Guns (any)',
    ],
    ['+1 to all skills', [{ target: 'skill', skillName: '*', value: 1 }], '+1 to all skills'],
    [
      '+1 to Parry Missile Weapons',
      [{ target: 'skill', skillName: 'Parry Missile Weapons', value: 1 }],
    ],
    ['+1 to Hide and Seek', [{ target: 'skill', skillName: 'Hide and Seek', value: 1 }]],
    [
      '+1 to “Old Lore”',
      [{ target: 'skill', skillName: 'Old Lore', value: 1 }],
      '+1 to "Old Lore"',
    ],
    ['DR 2', [{ target: 'dr', value: 2 }], '+2 DR'],
    ['+1 DR everywhere', [{ target: 'dr', value: 1 }], '+1 DR'],
    [
      '+2 DR on the skull, face and left arm',
      ['skull', 'face', 'arm_left'].map((hitLocation) => ({ target: 'dr', value: 2, hitLocation })),
      '+2 DR on the skull, face and left arm',
    ],
    [
      '+1 DR to the arms',
      ['arm_left', 'arm_right'].map((hitLocation) => ({ target: 'dr', value: 1, hitLocation })),
      '+1 DR on the left arm and right arm',
    ],
    [
      '+1 DR on the eyes and the "tail"',
      ['eye', 'tail'].map((hitLocation) => ({ target: 'dr', value: 1, hitLocation })),
      '+1 DR on the eyes and "tail"',
    ],
    [
      '+1 to thrust and swing damage',
      ['damage_thrust', 'damage_swing'].map((target) => ({ target, value: 1 })),
      '+1 to thrust damage and swing damage',
    ],
    [
      '+1 to hit with the Broadsword skill',
      [{ target: 'weapon_attack', value: 1, ...skill('Broadsword') }],
      '+1 to hit on attacks using the Broadsword skill',
    ],
    [
      '+2 damage on the Primary attack of the item Broadsword',
      [{ target: 'weapon_damage', value: 2, ...item('Broadsword', { modeName: 'Primary' }) }],
      '+2 damage on the Primary attack of the item Broadsword',
    ],
    [
      '+1 to hit and damage on attacks with the item Rapier, Fine (TL4)',
      ['weapon_attack', 'weapon_damage'].map((target) => ({
        target,
        value: 1,
        ...item('Rapier, Fine (TL4)'),
      })),
    ],
    [
      '+1 Acc on attacks using the Guns (Pistol) skill',
      [{ target: 'weapon_accuracy', value: 1, ...skill('Guns', { skillSpecialty: 'Pistol' }) }],
      '+1 to Accuracy on attacks using the Guns (Pistol) skill',
    ],
    [
      '+1 to hit on attacks using any skill',
      [{ target: 'weapon_attack', value: 1, ...skill('*') }],
    ],
    [
      '+1 to Parry and Block with any weapon named "Old Buckler"',
      ['weapon_parry', 'weapon_block'].map((target) => ({
        target,
        value: 1,
        weaponSelector: { kind: 'weapon_name', weaponName: 'Old Buckler' },
      })),
    ],
    [
      '+1 to Fright Checks when facing the undead; +1 to HT',
      [
        {
          target: 'fright_check',
          value: 1,
          conditionGroup: 'facing_the_undead',
          conditionLabel: 'facing the undead',
        },
        { target: 'ht', value: 1 },
      ],
    ],
    [
      '+2 to Will against fear, +1 to Perception',
      [
        {
          target: 'will',
          value: 2,
          conditionGroup: 'against_fear',
          conditionLabel: 'against fear',
        },
        { target: 'per', value: 1 },
      ],
      '+2 to Will when against fear; +1 to Perception',
    ],
    [
      '+1 to ST per level, only when raging',
      [
        {
          target: 'st',
          value: 1,
          scaling: 'per_level',
          conditionGroup: 'raging',
          conditionLabel: 'raging',
        },
      ],
      '+1 to ST per level when raging',
    ],
  ];
  for (const [text, effects, printed] of cases)
    it(text, () => {
      const value = read(text);
      expect(value).toEqual(effects.map(effect));
      if (printed) expect(writeGives(value, context)).toBe(printed);
      expect(read(writeGives(value, context) ?? '')).toEqual(value);
    });
});

describe('bonuses that are refused', () => {
  // The part named is what the problem must point at.
  const cases: [string, string, string?][] = [
    ['1 to Dodge', '1', '+1'],
    ['+1', ''],
    ['+1.5 to ST', '+1.5'],
    ['+10% to ST', '+10%'],
    ['+1d damage on attacks using the Karate skill', '+1d'],
    ['+101 to ST', '+101'],
    ['+1 to Dodge or Parry', 'or', 'and'],
    ['+1 to Dodge,', ','],
    ['+1 to Dodge;', ';'],
    ['+1 to Frist Aid', 'Frist Aid', 'First Aid'],
    ['+1 to First Aid kits', 'First Aid kits'],
    ['+1 to Dodge rolls sometimes', 'Dodge rolls sometimes'],
    ['+1 to Move', 'Move', 'Basic Move'],
    ['+1 to hit', '+1 to hit'],
    ['+1 damage', '+1 damage'],
    ['+1 to hit using Broadsword', ' using Broadsword'],
    ['+1 to hit with Shortsword', ' with Shortsword', ' with the item Shortsword'],
    ['+1 to hit with the Broadsword', ' with the Broadsword'],
    ['+1 to DX on attacks using the Broadsword skill', 'on attacks using the Broadsword skill'],
    ['+1 to Parry on attacks using the Broadsword skill', 'on attacks using the Broadsword skill'],
    ['+1 to hit on Mondays', 'on Mondays'],
    ['+2 DR on the skul', 'skul', 'skull'],
    ['+2 DR on the skull and Dodge', 'Dodge'],
    ['+1 to Guns (Pistol or Rifle)', '(Pistol or Rifle)'],
    ['+1 to First Aid/TL8', '/TL8'],
    ['+1 to Dodge in low mana', 'in low mana', 'when in low mana'],
    ['+1 to Dodge when', ''],
    ['+1 to Dodge when mounted, Parry', 'mounted, Parry', '"mounted, Parry"'],
    ['+1 to ST when raging per level', ' per level'],
    ['+1/level to ST per level', 'per level'],
    ['+1 to ST and +1 to HT when raging', '+1 to ST and +1 to HT when raging'],
    ['+1 to ST and +1 to HT per level', '+1 to ST and +1 to HT per level'],
    ['+1 to ""', '""'],
    ['fast', 'fast'],
  ];
  for (const [text, part, fix] of cases)
    it(text, () => {
      const result = readGives(text, context);
      if (result.ok) throw new Error(`read as ${JSON.stringify(result.value)}`);
      const { start, end, fixes } = result.problem;
      expect(text.slice(start, end).trim()).toBe(part.trim());
      if (fix) expect(fixes.map((item) => item.text)).toContain(fix);
    });
  it('offers both readings of a shared ending, and each is understood', () => {
    const result = readGives('+1 to ST and +1 to HT when raging', context);
    const fixes = result.ok ? [] : result.problem.fixes;
    expect(fixes.map((fix) => read(fix.text).map((item) => item.conditionLabel))).toEqual([
      ['raging', 'raging'],
      [undefined, 'raging'],
    ]);
  });
});

describe('details a line does not show', () => {
  const id = '00000000-0000-4000-8000-000000000001';
  const stored = [
    effect({
      target: 'weapon_attack',
      value: 1,
      ...item('Broadsword', { libraryItemId: id, modeName: 'Swing', modeKey: 'swing-1' }),
      conditionGroup: 'vs_fear',
      conditionLabel: 'against fear',
    }),
  ];
  it('survive a change of the number, and go when their words go', () => {
    const text = '+1 to hit on the Swing attack of the item Broadsword when against fear';
    expect(writeGives(stored, context)).toBe(text);
    expect(read(text.replace('+1', '+3'), stored)).toEqual([{ ...stored[0], value: 3 } as never]);
    expect(read(text.replace('Swing', 'Thrust').replace('fear', 'fire'), stored)).toEqual([
      {
        ...stored[0],
        weaponSelector: {
          kind: 'library_item',
          libraryItemName: 'Broadsword',
          libraryItemId: id,
          modeName: 'Thrust',
        },
        conditionGroup: 'against_fire',
        conditionLabel: 'against fire',
      } as never,
    ]);
  });
  it('an older situation without a label shows its group and stays as it is', () => {
    const old = [effect({ target: 'st', value: 1, conditionGroup: 'low_mana' })];
    expect(writeGives(old, context)).toBe('+1 to ST when low mana');
    expect(read('+2 to ST when low mana', old)).toEqual([{ ...old[0], value: 2 } as never]);
  });
  it('a bonus only YAML can hold is not written', () => {
    const only = effect({
      target: 'weapon_attack',
      value: 1,
      ...item('Broadsword', { modeKey: 'swing-1' }),
    });
    expect(writeGives([only], context)).toBeNull();
  });
  it('one situation is one switch across lines, and two never share one', () => {
    const [line] = givesLines;
    const entry: EntryFields = {
      effects: [
        effect({ target: 'st', value: 1, conditionGroup: 'rage', conditionLabel: 'angry' }),
      ],
    };
    const rules = [...read('+1 to HT when angry'), ...read('+1 to DX when rage')];
    const { effects } = line?.fields([rules], entry) as { effects: LibraryTraitEffect[] };
    expect(effects.map((item) => item.conditionGroup)).toEqual(['rage', 'rage_2']);
  });
  it('generated keys keep different wording apart', () => {
    expect(ruleKey('Warden’s Stitch', 80)).toBe('wardens_stitch');
    const labels = [
      'HP < 5',
      'HP > 5',
      'at -1',
      'at 1',
      '雪',
      '雨',
      'x'.repeat(50),
      'x'.repeat(51),
    ];
    const keys = labels.map((label) => ruleKey(label, 40));
    expect(new Set(keys).size).toBe(labels.length);
    expect(keys.every((key) => key.length <= 40)).toBe(true);
  });
});

// Deterministic adversarial input: names made of the words and marks the grammar itself uses.
const { int, pick } = choices(20261222);
const maybe = <T extends object>(make: () => T) => (int(0, 4) < 2 ? make() : {});
const WORDS = [
  ...context.names.skills,
  ...context.names.items,
  ...['to', 'and', 'or', 'on', 'the', 'item', 'skill', 'when', 'against', 'per level', '/level'],
  ...['+1', '−2', '-3', 'DR 2', 'DR', 'hit', 'damage', 'Parry', 'ST', 'all skills', 'any skill'],
  ...['any', '*', '(any)', '(', ')', ',', ';', '"', '“', '”', '\\', '.', '&', 'é', '’', 'attacks'],
  ...[
    'on attacks',
    'using',
    'with the item',
    'any weapon named',
    'skull',
    'left arm',
    'gives',
    '%',
  ],
];
const name = (max: number) =>
  Array.from({ length: int(1, 4) }, () => pick(WORDS))
    .join(pick([' ', ' ', '', ', ', '  ']))
    .slice(0, max)
    .trim() || 'X';
const make = (): unknown => {
  const target = pick(EFFECT_TARGETS);
  const weapon = (WEAPON_EFFECT_TARGETS as readonly string[]).includes(target);
  const mode =
    target === 'weapon_parry' || target === 'weapon_block'
      ? {}
      : maybe(() => ({ modeName: name(40), ...maybe(() => ({ modeKey: 'key-1' })) }));
  return {
    target,
    value: int(-100, 100),
    ...maybe(() => ({ scaling: 'per_level' })),
    ...(target === 'skill'
      ? { skillName: name(160), ...maybe(() => ({ skillSpecialty: name(160) })) }
      : {}),
    ...(target === 'dr' ? maybe(() => ({ hitLocation: pick([...HIT_LOCATIONS, name(40)]) })) : {}),
    ...(weapon
      ? {
          weaponSelector: {
            ...pick([
              { kind: 'library_item', libraryItemName: name(160) },
              { kind: 'weapon_name', weaponName: name(160) },
              {
                kind: 'weapon_skill',
                skillName: name(160),
                ...maybe(() => ({ skillSpecialty: name(160) })),
              },
            ]),
            ...mode,
          },
        }
      : {}),
    ...maybe(() => ({ conditionGroup: pick(['in_rain', 'x1']), conditionLabel: name(120) })),
  };
};

describe('generated bonuses', () => {
  it('are never read back as different ones, and always read back', () => {
    let rules = 0;
    for (let i = 0; i < 6000; i++) {
      const effects: LibraryTraitEffect[] = [];
      const base = make() as LibraryTraitEffect;
      for (let n = int(0, 3); n >= 0; n--) {
        // Repeating the amount exercises shared phrases.
        const next = make() as LibraryTraitEffect;
        const parsed = libraryTraitEffect.safeParse(
          int(0, 1) === 0 ? { ...next, value: base.value } : next,
        );
        if (parsed.success) effects.push(parsed.data);
      }
      // Two labels for one switch, or one label for two, are left to YAML.
      const labels = new Map<string, number>();
      const clean = effects.map((item) => {
        if (item.conditionLabel === undefined) return item;
        const key = ruleKey(item.conditionLabel, 40);
        if (!labels.has(key)) labels.set(key, labels.size);
        return { ...item, conditionGroup: `g${labels.get(key)}` };
      });
      if (!clean.length) continue;
      rules++;
      const line = writeGives(clean, context);
      expect({ clean, written: line !== null }).toEqual({ clean, written: true });
      const back = readGives(` ${line} `, context, clean);
      expect({ line, back: back.ok ? sameRule(back.value, clean) : back.problem.message }).toEqual({
        line,
        back: true,
      });
      // Changing the first amount changes nothing else.
      const more = (line ?? '').replace(/^\S\d+/, '+7');
      const changed = readGives(more, context, clean);
      if (!changed.ok) throw new Error(`${more}: ${changed.problem.message}`);
      expect(
        sameRule(
          changed.value.map((item) => ({ ...item, value: 0 })),
          clean.map((item) => ({ ...item, value: 0 })),
        ),
      ).toBe(true);
    }
    expect(rules).toBeGreaterThan(5000);
  });

  it('arbitrary typing never crashes, and anything accepted is stable', () => {
    let accepted = 0;
    for (let i = 0; i < 40_000; i++) {
      const typed = `${pick(['+1 to ', '−2 ', '+1 DR ', ''])}${Array.from({ length: int(0, 7) }, () => pick(WORDS)).join(' ')}`;
      const first = readGives(typed, context);
      if (!first.ok) {
        const { start, end } = first.problem;
        expect(start >= 0 && start <= end && end <= typed.length).toBe(true);
        continue;
      }
      accepted++;
      const line = writeGives(first.value, context);
      const again = readGives(line ?? '', context);
      expect({ typed, line, value: again.ok && again.value }).toEqual({
        typed,
        line,
        value: first.value,
      });
    }
    expect(accepted).toBeGreaterThan(500);
  });
});
