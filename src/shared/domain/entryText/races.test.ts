import { describe, expect, it } from 'bun:test';
import { type RaceOption, type RaceProfile, libraryRaceCreate } from '../../schemas/race.ts';
import { validateRaceDefinition } from '../race.ts';
import { sameRule } from '../ruleText.ts';
import type { EntryContext, EntryFields } from './contract.ts';
import { readEntry, readEntryDocument, writeEntry, writeEntryDocument } from './entryText.ts';
import { changeText, keepVariantValue, variantChanges } from './races.ts';

const race = (entry: object) =>
  libraryRaceCreate.parse({ kind: 'race', ...entry }) as EntryFields & RaceProfile;
const trait = (key: string, name: string, points: number, more: object = {}) => ({
  key,
  name,
  points,
  kind: points === -1 ? 'quirk' : points < 0 ? 'disadvantage' : 'advantage',
  level: null,
  description: null,
  effects: [],
  ...more,
});
const riding = {
  key: 'current-riding',
  name: 'Current Riding',
  attribute: 'HT',
  difficulty: 'E',
  specialization: null,
  techLevel: null,
  points: 1,
  description: 'Learned before walking.',
};
const breath = trait('shoal-breath', 'Shoal Breath', 4, {
  level: 2,
  description: 'Hold breath twice as long as normal, enough to free a fouled anchor.',
});
const squint = trait('salt-squint', 'Salt-Squint', 5, { description: 'No glare.' });
const landsick = trait('landsick', 'Landsick', -1);
const shoalborn = race({
  name: 'Shoalborn',
  key: 'lc_shoalborn',
  points: 24,
  attributeModifiers: { ht: 1, per: 1 },
  traits: [breath, squint, landsick],
  skills: [riding],
  features: ['Broad, calloused hands.'],
  variants: [
    {
      key: 'fogward',
      name: 'Fogward Shoalborn',
      points: 20,
      attributeModifiers: { ht: 1 },
      traits: [
        trait('fog-ear', 'Fog Ear', 6, { level: 3 }),
        { ...breath, description: 'Hold breath twice as long as normal.' },
        landsick,
      ],
      skills: [riding],
      features: ['Bell charms in the hair.'],
    },
  ],
});
const library: Partial<Record<string, readonly EntryFields[]>> = {
  races: [
    shoalborn,
    race({ name: 'Elf', key: 'elf', traits: [trait('night-eyes', 'Night Vision', 5)] }),
  ],
  skills: [
    { name: 'Current Riding', attribute: 'HT', difficulty: 'E' },
    { name: 'Climbing', attribute: 'DX', difficulty: 'A' },
    { name: 'Stealth', attribute: 'DX', difficulty: 'A' },
  ],
  traits: [{ name: 'Stealth', kind: 'advantage' }],
};
const context: EntryContext = {
  sources: [],
  names: new Proxy(
    {},
    {
      get: (_, section) => (library[String(section)] ?? []).map((entry) => String(entry.name)),
    },
  ) as EntryContext['names'],
  entries: (section) => library[section] ?? [],
};
const printed = (entry: EntryFields) => writeEntryDocument('races', entry, context).text;
const read = (text: string, stored: EntryFields | null = null) => {
  const result = readEntryDocument('races', text, context, stored);
  if (!result.ok) throw new Error(result.problems.map(({ message }) => message).join('\n'));
  validateRaceDefinition(result.body);
  return result.body as EntryFields & RaceProfile & { variants: RaceOption[]; forms: RaceOption[] };
};
const problems = (text: string, stored: EntryFields | null = null) => {
  const result = readEntryDocument('races', text, context, stored);
  if (result.ok) throw new Error(`Expected a problem, read ${JSON.stringify(result.body)}`);
  return result.problems;
};
const edit = (entry: EntryFields, from: string, to: string) => {
  const text = printed(entry);
  if (!text.includes(from)) throw new Error(`${from} is not in\n${text}`);
  return read(text.replace(from, to), entry);
};

describe('a race', () => {
  it('reads what a book prints', () => {
    const body = read(
      [
        'Name: Test',
        'Type: race',
        'Points: 31',
        'Attributes: ST+2, iq -1; Basic Speed +0.25 and SM +1.',
        'Traits: Night Vision 3 [3]; Fur [1, perk], Honesty [-10] and Vow [-1, disadvantage]',
        'Traits: "Talent 2" [5]: Has: a colon.',
        '  Gives +1 to DX',
        'Skills: Climbing [2], First Aid/TL3 (Human) (IQ/E) [1], Moon Lore (unrated) [1]',
        'Feature: No hair, at all.',
      ].join('\n'),
    );
    expect(body.attributeModifiers).toEqual({ st: 2, iq: -1, speedQuarter: 1, sizeModifier: 1 });
    expect(body.traits).toEqual([
      trait('night-vision', 'Night Vision', 3, { level: 3 }),
      trait('fur', 'Fur', 1, { kind: 'perk' }),
      trait('honesty', 'Honesty', -10),
      trait('vow', 'Vow', -1, { kind: 'disadvantage' }),
      trait('talent-2', 'Talent 2', 5, {
        description: 'Has: a colon.',
        effects: [{ target: 'dx', value: 1, scaling: 'flat' }],
      }),
    ] as never);
    expect(body.skills).toMatchObject([
      { name: 'Climbing', attribute: 'DX', difficulty: 'A', points: 2 },
      { name: 'First Aid', techLevel: 3, specialization: 'Human', attribute: 'IQ' },
      { name: 'Moon Lore', attribute: null, difficulty: null },
    ]);
  });
  it.each([
    ['Attributes: ST +2 [20]', 'ST +2'],
    ['Attributes: Speed +1', 'Basic Speed +1'],
    ['Attributes: Basic Speed +0.1', ''],
    ['Attributes: ST 2', ''],
    ['Attributes: ST +1, ST +2', ''],
    ['Attributes: Luck +1', ''],
    ['Traits: Night Vision', ''],
    ['Traits: Night Vision (5)', ''],
    ['Traits: Fur [1, trait]', ''],
    ['Traits: ST +2 [20]', ''],
    ['Traits: Fur [1], Claws [3]: Sharp.', ''],
    ['Traits: Fur [1]\n  Warm in winter.', ''],
    ['Traits: Fur [1, no note]', ''],
    ['Skills: Climbng [1]', 'Climbing [1]'],
    ['Skills: Climbing (DX/Average)', ''],
    ['Points: about 20', ''],
    ['Removes: Night Vision', ''],
    ['Compatible races: Elf', ''],
  ])('refuses %s', (line, fix) => {
    const [found] = problems(`Name: Test\nType: Race\nPoints: 0\n${line}`);
    if (fix) expect(found?.fixes.map(({ text }) => text)).toContain(fix);
  });
  it('keeps keys through a rename, and gives a new trait its own', () => {
    const renamed = edit(shoalborn, 'Traits: Salt-Squint [5]', 'Traits: Glare-Blind [6]');
    // The document pairs lines by name, so a rename there is a new trait.
    expect(renamed.traits[1]?.key).toBe('glare-blind');
    const { text } = writeEntry('races', shoalborn, context);
    const lines = text.lines.traits?.map((line) => ({
      ...line,
      text: line.text.replace('Salt-Squint [5]', 'Glare-Blind [6]'),
    }));
    const result = readEntry(
      'races',
      { ...text, lines: { ...text.lines, traits: lines ?? [] } },
      context,
      shoalborn,
    );
    expect(result.ok && result.body.traits).toMatchObject([
      { key: 'shoal-breath' },
      { key: 'salt-squint', name: 'Glare-Blind', points: 6, description: 'No glare.' },
      { key: 'landsick' },
    ]);
  });
});

describe('a variant', () => {
  it('is written as its differences, down to a description', () => {
    expect(writeEntry('races', shoalborn, context).text.lines.variants?.[0]?.text).toBe(
      [
        'Fogward Shoalborn, 20 points',
        'As Shoalborn, without Perception +1, Salt-Squint, or its features, but Shoal Breath 2 [4]. Adds Fog Ear 3 [6].',
        'Shoal Breath: Hold breath twice as long as normal.',
        'Feature: Bell charms in the hair.',
      ].join('\n'),
    );
  });
  it('follows base edits except where it differs', () => {
    const body = read(
      printed(shoalborn)
        .replace('HT +1, Perception +1', 'HT +2, Perception +3, DX +1')
        .replace('Shoal Breath 2 [4]: Hold', 'Shoal Breath 3 [6]: Hold')
        .replace('Traits: Landsick [−1]', 'Traits: Seasick [−1], Gills [10]')
        .replace('Broad, calloused hands.', 'Broad hands.'),
      shoalborn,
    );
    const [fogward] = body.variants;
    expect(fogward?.attributeModifiers).toEqual({ ht: 2, dx: 1 });
    expect(fogward?.points).toBe(20);
    expect(fogward?.traits.map(({ name, level }) => [name, level])).toEqual([
      ['Fog Ear', 3],
      ['Shoal Breath', 2],
      ['Seasick', null],
      ['Gills', null],
    ]);
    expect(fogward?.features).toEqual(['Bell charms in the hair.']);
    const changes = variantChanges(shoalborn, body).map((change) => changeText(change, context));
    expect(changes).toEqual([
      { before: null, after: 'DX +1' },
      { before: 'HT +1', after: 'HT +2' },
      { before: 'Landsick [−1]', after: null },
      { before: null, after: 'Seasick [−1]' },
      { before: null, after: 'Gills [10]' },
    ]);
  });
  it('keeps an old value when asked, in words that read the same', () => {
    const body = edit(shoalborn, 'HT +1, Perception +1', 'HT +2, Perception +1');
    const [change] = variantChanges(shoalborn, body);
    if (!change) throw new Error('Nothing flowed');
    const kept = keepVariantValue(body, change);
    expect((kept.variants as RaceOption[])[0]?.attributeModifiers).toEqual({ ht: 1 });
    expect(variantChanges(shoalborn, kept)).toEqual([]);
    const text = printed(kept);
    expect(text).toContain('or its features, but HT +1, Shoal Breath 2 [4].');
    expect(sameRule(read(text, shoalborn), kept)).toBe(true);
    // Later base edits leave the kept value alone.
    expect(edit(kept, 'Attributes: HT +2', 'Attributes: HT +3').variants[0]).toEqual(
      (kept.variants as RaceOption[])[0] as RaceOption,
    );
  });
  it('restores every kind of value a base edit changed', () => {
    const body = read(
      printed(shoalborn)
        .replace('HT +1, Perception +1', 'Perception +1, DX −1')
        .replace('Traits: Landsick [−1]\n', 'Traits: Gills [10]\n')
        .replace('(HT/Easy) [1]', '(HT/Easy) [2]')
        .replace('Feature: Broad', 'Gives: +1 to Dodge\nFeature: Slow.\nFeature: Broad'),
      shoalborn,
    );
    const changes = variantChanges(shoalborn, body);
    expect(changes.map(({ part }) => part).sort()).toEqual([
      'attribute',
      'attribute',
      'bonus',
      'feature',
      'skill',
      'trait',
      'trait',
    ]);
    const kept = changes.reduce<EntryFields>(keepVariantValue, body);
    const [before, after] = [shoalborn, kept].map((entry) => {
      const [option] = entry.variants as RaceOption[];
      return { ...option, traits: new Set(option?.traits) };
    });
    expect(after).toEqual(before as never);
  });
  it('reads one typed from a book, and gives it a key', () => {
    const body = edit(
      shoalborn,
      '\n  Feature: Bell charms in the hair.',
      '\n  Feature: Bell charms in the hair.\nVariant: Deep Shoalborn, 31 points\n  As shoalborn, without Landsick, but HT +2 and Shoal Breath 4 [8]; adds Gills [10], Climbing [1].\n  Gills gives +1 to HT\n  Climbing: Up the nets.',
    );
    expect(body.variants[1]).toEqual({
      key: 'deep-shoalborn',
      name: 'Deep Shoalborn',
      description: null,
      points: 31,
      attributeModifiers: { ht: 2, per: 1 },
      traits: [
        squint,
        { ...breath, level: 4, points: 8 },
        trait('gills', 'Gills', 10, { effects: [{ target: 'ht', value: 1, scaling: 'flat' }] }),
      ],
      skills: [
        riding,
        {
          ...riding,
          key: 'climbing',
          name: 'Climbing',
          attribute: 'DX',
          difficulty: 'A',
          description: 'Up the nets.',
        },
      ],
      features: ['Broad, calloused hands.'],
      effects: [],
    } as never);
    expect(body.variants[0]).toEqual((shoalborn.variants as RaceOption[])[0] as RaceOption);
  });
  it.each([
    ['As Elf.', 'As Shoalborn'],
    ['As Shoalborn, without Salt-Squnt.', 'no Salt-Squnt'],
    ['As Shoalborn, without Strength.', 'no change to ST'],
    ['As Shoalborn, without Perception +2.', 'has Perception +1'],
    ['As Shoalborn, without Landsick or Landsick.', 'twice'],
    ['As Shoalborn, but Gills [10].', 'Adds'],
    ['As Shoalborn. Adds Landsick [−1].', 'already has'],
    ['As Shoalborn. Adds Stealth [1].', 'both a trait and a skill'],
    ['As Shoalborn. Adds Gills.', 'square brackets'],
    ['As Shoalborn.\n  Gills: Under the jaw.', 'has no Gills'],
    ['As Shoalborn.\n  Current Riding gives +1 to HT', 'Only a trait'],
    ['As Shoalborn.\n  It is a very long story.', 'Start a row'],
    ['Without Landsick.', 'Start a row'],
    ['Description: Tall.', 'which race'],
  ])('refuses “%s”', (rows, message) => {
    const variant = `\nVariant: Deep Shoalborn, 31 points\n  ${rows}`;
    const [found] = problems(`${printed({ ...shoalborn, variants: [] })}${variant}`, null);
    expect(found?.message).toContain(message);
  });
  it('refuses two of one name, and any on a lens', () => {
    const text = printed(shoalborn);
    expect(
      problems(`${text}\nVariant: Fogward Shoalborn, 1 point\n  As Shoalborn.`, shoalborn)[0]
        ?.message,
    ).toContain('Two are called');
    const lens = text.replace('Type: Race', 'Type: Lens');
    expect(problems(lens)[0]?.message).toContain('A lens');
    expect(problems(lens, shoalborn)[0]?.message).toContain('A lens');
  });
});

it('reads an alternate form like a variant, and its edits change only what they say', () => {
  const selkie = race({
    name: 'Selkie',
    points: 26,
    attributeModifiers: { ht: 1, will: 1 },
    traits: [
      trait('skin', 'Sealskin', 10),
      trait('cold', 'Cold-Hardy', 5, { description: 'Snug.' }),
    ],
    features: ['Damp hair.', 'Bright eyes.'],
    forms: [
      {
        key: 'seal',
        name: 'Seal form',
        points: 26,
        attributeModifiers: { dx: -2, ht: 1 },
        traits: [trait('cold', 'Cold-Hardy', 5), trait('no-hands', 'Flippers', -15)],
        features: ['Damp hair.'],
      },
    ],
  });
  const text = printed(selkie);
  expect(text).toContain(
    'As Selkie, without Will +1, Sealskin, or the feature "Bright eyes.", but Cold-Hardy [5, no note]. Adds DX −2, Flippers [−15].',
  );
  const [form] = edit(selkie, 'Flippers [−15]', 'Flippers [−20]').forms;
  expect(form?.traits).toMatchObject([
    { key: 'cold', description: null },
    { key: 'no-hands', points: -20 },
  ]);
  const edited = edit(selkie, 'Feature: Bright eyes.', 'Feature: Very bright eyes.');
  expect(edited.forms).toEqual(selkie.forms as RaceOption[]);
});

it('prints what a lens removes by name and stores the key', () => {
  const body = read(
    'Name: Cursed\nType: Lens\nPoints: −5\nCompatible races: elf and Human\nRemoves: night vision, Current Riding',
  );
  expect(body).toMatchObject({
    compatibleRaceKeys: ['elf', 'human'],
    removesTraits: ['night-eyes'],
    removesSkills: ['current-riding'],
  });
  expect(printed(body)).toContain(
    'Compatible races: Elf, Human\nRemoves: Night Vision, the skill Current Riding',
  );
  expect(printed({ ...body, removesTraits: ['gone'] })).toContain('Removes: "gone", the skill');
  problems('Name: Cursed\nType: Lens\nPoints: 0\nRemoves: Nigth Vision');
});

describe('random races', () => {
  let state = 20261222;
  const random = () => {
    state = (Math.imul(state ^ (state >>> 15), 1 | state) + 0x6d2b79f5) | 0;
    return ((state ^ (state >>> 14)) >>> 0) / 4294967296;
  };
  const int = (min: number, max: number) => min + Math.floor(random() * (max - min + 1));
  const pick = <T>(items: readonly T[]) => items[int(0, items.length - 1)] as T;
  const NAMES = [
    'Fur',
    'Climbing',
    'Stealth',
    'Cloak and Dagger',
    'Talent 2',
    'The skill Fur',
    'As Good, Without',
    'HT +1',
    'Perception',
    'Guns (Pistol)',
    'Sharp "Teeth"',
    'Its features',
    'Gives Hope',
    'Dr. Who. Adds',
    'Feature',
    'A: B',
    'Axe/Mace',
    'x [5]',
    'back\\slash',
    '¶',
  ];
  const TEXTS = [null, '', 'Plain.', 'Two\n\nrows', 'A: b; c, "d".', 'Gives +1 to DX'];
  const part = (skill: boolean) => {
    const name = pick(NAMES);
    const shared = {
      key: `${name.toLowerCase()} ${int(0, 1)}`,
      name,
      description: random() < 0.02 ? pick([' led', '¶']) : pick(TEXTS),
    };
    return skill
      ? {
          ...shared,
          points: int(0, 4),
          attribute: pick(['DX', 'Per', 'Other', null]),
          difficulty: pick(['E', 'VH', null]),
          specialization: pick([null, null, 'Desert', 'DX/Easy', 'a (b)']),
          techLevel: pick([null, 3]),
        }
      : {
          ...shared,
          points: int(-3, 3),
          level: pick([null, null, 0, 2]),
          kind: pick(['advantage', 'disadvantage', 'perk', 'quirk', 'cultural_familiarity']),
          effects: pick([[], [], [{ target: 'dx', value: 1 }], [{ target: 'dr', value: 2 }]]),
        };
  };
  const list = <T>(most: number, make: () => T) => Array.from({ length: int(0, most) }, make);
  const unique = <T extends { key: string }>(items: T[]) => [
    ...new Map(items.map((item) => [item.key, item])).values(),
  ];
  const distinct = <T>(items: readonly T[]) => [
    ...new Map(items.map((item) => [JSON.stringify(item), item])).values(),
  ];
  const profile = () => ({
    points: int(-20, 40),
    attributeModifiers: Object.fromEntries(
      list(4, () => [pick(['st', 'per', 'speedQuarter', 'move', 'sizeModifier']), int(-3, 3)]),
    ),
    traits: unique(list(4, () => part(false))),
    skills: unique(list(2, () => part(true))),
    features: distinct(list(3, () => pick(['No hair.', 'Tall, "very".', 'Two\nrows', 'It’s big']))),
    effects: distinct(list(2, () => ({ target: pick(['st', 'dodge', 'dr']), value: int(1, 2) }))),
  });
  const variantOf = (base: ReturnType<typeof profile>, key: string) => {
    const other = profile();
    const mix = <T>(a: T[], b: T[]) => [...a, ...b].filter(() => random() < 0.6);
    return {
      key,
      name: pick(['High', 'Low, 3 points', 'As "is"']) + key,
      description: pick(TEXTS),
      points: other.points,
      attributeModifiers: random() < 0.5 ? base.attributeModifiers : other.attributeModifiers,
      traits: unique(mix(base.traits, other.traits)),
      skills: unique(mix(base.skills, other.skills)),
      features: distinct(mix(base.features, other.features)),
      effects: distinct(mix(base.effects, other.effects)),
    };
  };
  /** Order and keys aside: what a player would get. */
  const meaning = (value: unknown): string =>
    JSON.stringify(value, (key, item) =>
      key === 'key' || item === null || item === ''
        ? undefined
        : Array.isArray(item)
          ? [...item].map((entry) => meaning(entry)).sort()
          : item && typeof item === 'object'
            ? Object.fromEntries(Object.entries(item).sort(([a], [b]) => (a < b ? -1 : 1)))
            : item,
    );
  it('never reads one back as another', () => {
    let written = 0;
    for (let round = 0; round < 1000; round++) {
      const base = profile();
      const entry = race({
        ...base,
        name: pick(['Elf', 'Elf, High', 'Man but Better', 'Half-Elf']),
        variants: list(2, () => 0).map((_, index) => variantOf(base, ` v${index}`)),
      });
      const { text, unwritable } = writeEntry('races', entry, context);
      const same = readEntry('races', text, context, entry);
      expect(same).toEqual({ ok: true, body: entry });
      if (unwritable.length) continue;
      written++;
      const document = printed(entry);
      const back = readEntryDocument('races', document, context);
      if (!back.ok) throw new Error(`${document}\n${JSON.stringify(back.problems, null, 1)}`);
      expect({ document, meaning: meaning(back.body) }).toEqual({
        document,
        meaning: meaning(entry),
      });
      // Base edits flow the same whether or not the variant's own line was retyped.
      const next = { ...entry, attributeModifiers: { ...entry.attributeModifiers, st: 9, iq: 5 } };
      const [attributes] = writeEntry('races', next, context).text.lines.attributes ?? [];
      const [kept, retyped] = ['', ' '].map((end) => {
        const variants = text.lines.variants?.map((line) => ({ ...line, text: line.text + end }));
        const lines = {
          ...text.lines,
          attributes: attributes ? [attributes] : [],
          ...(variants ? { variants } : {}),
        };
        return readEntry('races', { ...text, lines }, context, entry);
      });
      expect(kept?.ok).toBe(true);
      expect(meaning(retyped)).toBe(meaning(kept));
    }
    expect(written).toBeGreaterThan(300);
  });
});

it('points at the row of a block that is wrong, and refuses stray indented rows', () => {
  const text = printed(shoalborn).replace(
    'Salt-Squint, or its features',
    'Salt-Squnt, or its features',
  );
  const [found] = problems(text, shoalborn);
  const row = text.split('\n')[(found?.documentLine ?? 0) - 1]?.trim() ?? '';
  expect(row.slice(found?.start, found?.end)).toBe('Salt-Squnt');
  expect(found?.fixes[0]?.text).toBe('Salt-Squint');
  const stray = 'Name: Test\nType: Race\nPoints: 0\n  and a half';
  expect(problems(stray)[0]).toMatchObject({ documentLine: 4 });
});
