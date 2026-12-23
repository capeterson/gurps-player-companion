import { describe, expect, it } from 'bun:test';
import { readFileSync } from 'node:fs';
import { type WeaponMode, ammoWeight, weaponMode } from '../schemas/inventory.ts';
import { skillDefaults, skillPrerequisite } from '../schemas/skillRules.ts';
import type { SkillDefault, SkillPrerequisite } from '../schemas/skillRules.ts';
import { parseLibraryYaml } from '../yaml/library.ts';
import {
  type RuleRead,
  readAttack,
  readDefaults,
  readRequirement,
  readTraitCost,
  sameRule,
  writeAttack,
  writeDefaults,
  writeRequirement,
  writeTraitCost,
} from './ruleText.ts';

const names = {
  skills: [
    'First Aid',
    'Physician',
    'Physiology',
    'Physics',
    'Veterinary',
    'Two-Handed Sword',
    'Broadsword',
    'Survival',
    'Naturalist',
    'Fishing',
    'Fishing, Deep Sea',
    'Karate',
    'Stealth',
  ],
  traits: ['Magery', 'Magery (Tideglass attunement)', 'Stealth', 'Trained by a Master'],
};
const value = <T>(read: RuleRead<T>): T => {
  if (!read.ok) throw new Error(`${read.problem.message} at ${read.problem.start}`);
  return read.value;
};
const problem = (read: RuleRead<unknown>) => {
  if (read.ok) throw new Error(`Expected a problem, read ${JSON.stringify(read.value)}`);
  return read.problem;
};
/** The library plus every name a rule uses, so it can be read without the stored rule. */
const knowing = (library: typeof names, rule: unknown): typeof names => {
  const found = { skills: [...library.skills], traits: [...library.traits] };
  JSON.stringify(rule, (_, item) => {
    if (item?.kind === 'skill') found.skills.push(item.name);
    if (item?.kind === 'trait') found.traits.push(item.name);
    return item;
  });
  return found;
};
const skill = (name: string, modifier: number, specialization?: object) => ({
  kind: 'skill',
  name,
  modifier,
  ...(specialization ? { specialization } : {}),
});
const iq = (modifier: number) => ({ kind: 'attribute', attribute: 'IQ', modifier });
const attack = (line: string) => readAttack(line, names);

describe('lines a GM would type or paste', () => {
  it.each([
    ['Defaults: IQ-4', [iq(-4)]],
    ['default to IQ－4', [iq(-4)]],
    ['Per–5', [{ kind: 'attribute', attribute: 'Per', modifier: -5 }]],
    ['Physician/TL-5; first aid/TL-4', [skill('Physician', -5), skill('First Aid', -4)]],
    ['IQ-4 or First Aid-4 or Physician', [iq(-4), skill('First Aid', -4), skill('Physician', 0)]],
    ['Survival (Desert)-3', [skill('Survival', -3, { kind: 'exact', value: 'Desert' })]],
    ['Two\u2011Handed Sword-4.', [skill('Two-Handed Sword', -4)]],
  ])('defaults: %s', (line, expected) => {
    expect(value(readDefaults(line, names))).toEqual(expected as never);
  });
  it.each([
    'Physican-5',
    'other Survival specialty-3',
    'First Aid/TL8-4',
    'Survival (Desert or Mountain)-3',
    'First Aid-4 at night',
    'IQ-4 First Aid-4',
    'IQ-4 and DX-4',
    'any combat skill-3',
  ])('refuses defaults: %s', (line) => {
    problem(readDefaults(line, names));
  });
  it('keeps an unknown name only once it is quoted', () => {
    const { fixes } = problem(readDefaults('Moon Lore-5', names));
    expect(value(readDefaults(`${fixes.at(-1)?.text}-5`, names))).toEqual([
      skill('Moon Lore', -5),
    ] as never);
  });
  it('asks for no second confirmation of a name already stored', () => {
    const stored: SkillDefault[] = [{ kind: 'skill', name: 'Moon Lore', modifier: -5 }];
    expect(writeDefaults(stored, names)).toBe('Moon Lore−5');
    expect(value(readDefaults('Moon Lore−4 or IQ−6', names, stored))).toEqual([
      skill('Moon Lore', -4),
      iq(-6),
    ] as never);
  });
  it.each([
    'Magery 2 and at least one spell from each of ten colleges',
    'Karate and First Aid or Physician',
    'Magery 2; First Aid or Physician',
    'Physician/TL8 12+',
    'Survival (Desert or Mountain)',
    'First Aid, Physician',
    'TL 9 to 4',
  ])('refuses prerequisites: %s', (line) => {
    problem(readRequirement(line, names));
  });
  it.each([
    ['Swing: sw+1 cut; reach 1; Broadsword', { damage: 'sw+1 cut', skill: 'Broadsword' }],
    ['Chop: sw+2 cut, reach 1,2*, parry 0U', { reach: '1,2*', parry: '0U' }],
    ['Burst: 6dx2 cr ex, RoF 1', { damage: '6dx2 cr ex' }],
    [
      'Shot: 5d pi, 1/2D 500 Max 3,500, Shots 15+1(3), Rcl 2',
      {
        ranged: {
          range: { kind: 'fixed', halfDamageYards: 500, maxYards: 3500 },
          shots: '15+1(3)',
          recoil: 2,
        },
      },
    ],
  ])('attack: %s', (line, expected) => {
    expect(value(attack(line))).toMatchObject(expected as never);
  });
  it.each([
    'thr+1 imp',
    'Swing: sw+1 cut reach 1',
    'Swing: sw+1 cut or thr+1 cr',
    'Thrust: thr imp, ST 10†',
    'Shot: range 100/500 weapon ST',
    'Shot: Acc 2, Acc 3',
    'Swing: sw+1 cut, reach 1 parry 0',
    'Swing: sw+1 cut, 500',
    'Swing: sw+1 cut, Brodsword',
  ])('refuses attack: %s', (line) => {
    problem(attack(line));
  });
  it.each(['Variable', '10 or 15 points', '5/level, max 0', ''])('refuses cost: %s', (line) => {
    problem(readTraitCost(line));
  });
});

describe('defaults', () => {
  it('reads the line as the book prints it, with either kind of minus', () => {
    const line = 'First Aid-12, Physician−5, Physiology-8, or Veterinary-5.';
    expect(value(readDefaults(line, names))).toEqual([
      { kind: 'skill', name: 'First Aid', modifier: -12 },
      { kind: 'skill', name: 'Physician', modifier: -5 },
      { kind: 'skill', name: 'Physiology', modifier: -8 },
      { kind: 'skill', name: 'Veterinary', modifier: -5 },
    ]);
  });
  it('tells an unwritten line from a written None', () => {
    expect(value(readDefaults('  ', names))).toBeNull();
    expect(value(readDefaults('None.', names))).toEqual([]);
  });
  it('reads hyphens, commas and specialties that belong to names', () => {
    expect(
      value(readDefaults('two-handed sword-4, Fishing, Deep Sea-2, or Naturalist (same)-3', names)),
    ).toEqual([
      { kind: 'skill', name: 'Two-Handed Sword', modifier: -4 },
      { kind: 'skill', name: 'Fishing, Deep Sea', modifier: -2 },
      { kind: 'skill', name: 'Naturalist', specialization: { kind: 'same' }, modifier: -3 },
    ]);
  });
  it('marks only the misspelled name and offers the likely one', () => {
    const line = 'First Aid-12, Physican-5';
    const { start, end, fixes } = problem(readDefaults(line, names));
    expect(line.slice(start, end)).toBe('Physican');
    expect(fixes[0]?.text).toBe('Physician');
  });
  it('gives stored details to one copy of a clause, not to every copy', () => {
    const conditional: SkillDefault = {
      kind: 'skill',
      name: 'Survival',
      specialization: 'Bank',
      modifier: -3,
    };
    const line = writeDefaults([conditional], names);
    const next = value(readDefaults(`${line} or ${line}`, names, [conditional]));
    expect(next?.[0]).toBe(conditional);
    expect(next?.[1]).toEqual(skill('Survival', -3, { kind: 'exact', value: 'Bank' }) as never);
  });
  it('refuses rather than keeping half of an unfinished line', () => {
    for (const line of [
      'First Aid-12,',
      'First Aid-12 or',
      'IQ+2',
      'IQ-4 and DX-4',
      'Survival (Ba',
    ])
      expect(problem(readDefaults(line, names)).message).not.toBe('');
  });
  it('keeps what a line cannot say while other clauses change', () => {
    const conditional: SkillDefault = {
      kind: 'skill',
      name: 'Physician',
      modifier: -5,
      conditions: [{ kind: 'campaign_rule', rule: 'field_medicine', value: true }],
    };
    const legacy: SkillDefault = {
      kind: 'skill',
      name: 'Survival',
      specialization: 'Bank',
      modifier: -3,
    };
    const stored = [
      conditional,
      legacy,
      { kind: 'attribute', attribute: 'IQ', modifier: -6 },
    ] as const;
    const line = writeDefaults([...stored], names);
    if (line === null) throw new Error('not writable');
    const next = value(readDefaults(line.replace('IQ−6', 'IQ−5'), names, [...stored]));
    expect(next?.[0]).toBe(conditional);
    expect(next?.[1]).toBe(legacy);
    expect(next?.[2]).toEqual({ kind: 'attribute', attribute: 'IQ', modifier: -5 });
  });
});

describe('requirements', () => {
  it('reads levels, points, traits with parentheses and groups', () => {
    expect(value(readRequirement('IQ 12+ and Magery (Tideglass attunement) 0+', names))).toEqual({
      kind: 'all',
      children: [
        { kind: 'attribute', attribute: 'IQ', minimum: 12 },
        { kind: 'trait', name: 'Magery (Tideglass attunement)', minimumLevel: 0 },
      ],
    });
    expect(
      value(readRequirement('(First Aid or 1 point in Physician (any)) and TL 6+', names)),
    ).toEqual({
      kind: 'all',
      children: [
        {
          kind: 'any',
          children: [
            { kind: 'skill', name: 'First Aid' },
            {
              kind: 'skill',
              name: 'Physician',
              specialization: { kind: 'any' },
              minimumPoints: 1,
            },
          ],
        },
        { kind: 'tech_level', minimum: 6 },
      ],
    });
  });
  it('offers both readings of mixed and/or, and each one reads cleanly', () => {
    const { fixes } = problem(readRequirement('IQ 12 and First Aid or Physician', names));
    expect(fixes.map((fix) => fix.text)).toEqual([
      'IQ 12 and (First Aid or Physician)',
      '(IQ 12 and First Aid) or Physician',
    ]);
    for (const fix of fixes) expect(readRequirement(fix.text, names).ok).toBe(true);
  });
  it('asks which kind is meant when a name is both, or neither', () => {
    for (const line of ['Stealth', 'Moon Lore']) {
      const { fixes } = problem(readRequirement(line, names));
      expect(fixes.length).toBeGreaterThan(1);
      for (const fix of fixes) expect(readRequirement(fix.text, names).ok).toBe(true);
    }
  });
});

describe('trait costs and attacks', () => {
  it.each([
    ['15 points', { basePoints: 15, pointsPerLevel: null, maxLevel: null }],
    ['[-10]', { basePoints: -10, pointsPerLevel: null, maxLevel: null }],
    ['5 points + 10/level', { basePoints: 5, pointsPerLevel: 10, maxLevel: null }],
    ['1 point per level, up to 9 levels', { basePoints: 0, pointsPerLevel: 1, maxLevel: 9 }],
  ])('reads %s', (line, cost) => {
    expect(value(readTraitCost(line))).toEqual(cost);
    expect(value(readTraitCost(writeTraitCost(cost)))).toEqual(cost);
  });
  it('reads melee and bow lines and keeps what they do not show', () => {
    const stored: WeaponMode = { key: 'k1', name: 'Swing', notes: 'Heavy', parry: null };
    expect(
      value(readAttack('Swing: sw+1 cut, reach C, 1, ST 10, Broadsword', names, stored)),
    ).toEqual({
      key: 'k1',
      name: 'Swing',
      notes: 'Heavy',
      parry: null,
      damage: 'sw+1 cut',
      reach: 'C, 1',
      stRequired: 10,
      skill: 'Broadsword',
    });
    expect(
      value(
        readAttack('Shoot: thr+2 imp, Acc 2, range x15/x20, RoF 1, Shots 1(2), Bulk -6', names),
      ),
    ).toMatchObject({
      damage: 'thr+2 imp',
      ranged: {
        acc: 2,
        range: { kind: 'st_multiplier', halfDamageFactor: 15, maxFactor: 20 },
        shots: '1(2)',
        bulk: -6,
      },
    });
  });
});

describe('attack ammo weight', () => {
  it.each([
    [0.4, 'reload', 'full reload'],
    [0.01, 'projectile', 'projectile'],
    [1_000_000, 'power_cell', 'power cell'],
    [1e-8, 'pack', 'pack'],
  ] as const)('reads and prints %s lb per %s', (weightLbs, per, basis) => {
    const clause = `Ammo weight ${weightLbs} lb per ${basis}`;
    const canonical = `Pulse: 1d burn, Shots 4(2), ${clause}`;
    const read = value(attack(`Pulse: 1d burn, Shots 4(2), ${clause.toUpperCase()}`));
    expect(read.ammoWeight).toEqual({ weightLbs, per });
    expect(writeAttack(read, names)).toBe(canonical);
    expect(value(attack(canonical))).toEqual(read);
  });

  it.each([
    '',
    'lb per pack',
    '0.4 per pack',
    '0.4 lb',
    '0.4 lb per',
    '0.4 kg per pack',
    '0.4 lb per pair',
    '0.4 lb per amp',
    '0.4 lb per pack & 0.2 lb per power cell',
    '0.4/0.8 lb per pack',
  ])('refuses incomplete or ambiguous ammo weight: %s', (clause) => {
    expect(problem(attack(`Pulse: 1d burn, Ammo weight ${clause}`)).message).toContain(
      'an amount in pounds and a basis',
    );
  });

  it.each(['0', '-0.4', '1000001', '1e500'])('refuses out-of-range ammo weight %s', (amount) => {
    expect(problem(attack(`Pulse: Ammo weight ${amount} lb per pack`)).message).toContain(
      'greater than 0 and at most 1,000,000 lb',
    );
  });

  it('refuses two ammo weights in one mode', () => {
    expect(
      problem(attack('Pulse: Ammo weight 0.4 lb per pack, Ammo weight 0.8 lb per full reload'))
        .message,
    ).toContain('already has ammo weight');
  });

  it.each([
    { weightLbs: Number.POSITIVE_INFINITY, per: 'pack' },
    { weightLbs: Number.NaN, per: 'pack' },
    { weightLbs: 0.4 },
    { weightLbs: 0.4, per: 'pair' },
    { weightLbs: 0.4, per: 'pack', quantity: 2 },
  ])('rejects invalid structured ammo weight %j', (ammo) => {
    expect(ammoWeight.safeParse(ammo).success).toBe(false);
  });

  it('does not infer ammo weight from Shots or from the source row', () => {
    const stored: WeaponMode = { name: 'Pulse', sourceRow: 'Ammo weight 0.4 lb per pack & 4(2)' };
    const read = value(readAttack('Pulse: 1d burn, Shots 4(2)', names, stored));
    expect(read.sourceRow).toBe(stored.sourceRow);
    expect(read.ranged).toEqual({ shots: '4(2)' });
    expect(read.ammoWeight).toBeUndefined();
    expect(writeAttack(read, names)).toBe('Pulse: 1d burn, Shots 4(2)');
  });

  it('keeps attacks printable with omitted or null ammo weight', () => {
    for (const weight of [undefined, null]) {
      const mode: WeaponMode = { name: 'Pulse', damage: '1d burn', ammoWeight: weight };
      expect(writeAttack(mode, names)).toBe('Pulse: 1d burn');
      expect(value(readAttack('Pulse: 2d burn', names, mode)).ammoWeight).toBe(weight);
    }
  });

  it('does not make a mode ranged when only informational ammo weight is written', () => {
    const read = value(attack('Jab: thr cr, Ammo weight 0.4 lb per pack'));
    expect(read).toEqual({
      name: 'Jab',
      damage: 'thr cr',
      ammoWeight: { weightLbs: 0.4, per: 'pack' },
    });
  });
});

describe('every rule in the bundled libraries', () => {
  for (const file of ['lantern_coast', 'sample_library']) {
    const { library } = parseLibraryYaml(
      readFileSync(new URL(`../../../bootstrap/${file}.yaml`, import.meta.url), 'utf8'),
    );
    const catalog = {
      skills: (library.skills ?? []).map((entry) => entry.name),
      traits: (library.traits ?? []).map((entry) => entry.name),
    };
    it(`${file}: is written as a line and read back without the stored rule`, () => {
      let rules = 0;
      const check = (
        label: string,
        stored: unknown,
        line: string | null,
        read: RuleRead<unknown>,
      ) => {
        rules++;
        expect({ label, line, back: read.ok ? read.value : read.problem }).toEqual({
          label,
          line,
          back: stored as never,
        });
      };
      for (const skill of library.skills ?? []) {
        const defaults = skill.defaults ?? null;
        const line = writeDefaults(defaults, catalog);
        check(skill.name, defaults, line, readDefaults(line ?? '(', knowing(catalog, defaults)));
        const requirement = skill.prerequisiteRules ?? null;
        const text = writeRequirement(requirement, catalog);
        check(
          skill.name,
          requirement,
          text,
          readRequirement(text ?? '(', knowing(catalog, requirement)),
        );
      }
      for (const item of library.items ?? [])
        for (const mode of item.weaponData?.modes ?? []) {
          const line = writeAttack(mode, catalog);
          check(`${item.name} ${mode.name}`, mode, line, readAttack(`${line} `, catalog, mode));
        }
      expect(rules).toBeGreaterThan(0);
    });
  }
});

// Deterministic adversarial input: names made of the words and marks the grammar itself uses.
function generator(seed: number) {
  let state = seed;
  const random = () => {
    state = (Math.imul(state ^ (state >>> 15), 1 | state) + 0x6d2b79f5) | 0;
    return ((state ^ (state >>> 14)) >>> 0) / 4294967296;
  };
  const int = (min: number, max: number) => min + Math.floor(random() * (max - min + 1));
  const pick = <T>(items: readonly T[]) => items[int(0, items.length - 1)] as T;
  const maybe = <T>(make: () => T) => (random() < 0.4 ? make() : undefined);
  const word = () =>
    pick([
      ...names.skills,
      ...names.traits,
      'or',
      'and',
      'IQ',
      'None',
      'TL 8',
      'Jr.',
      '-4',
      '−3',
      '(any)',
      ')',
      '(',
      ',',
      '"',
      '\\',
      '3+',
      'at',
      'Wu-Shu',
      'skill',
      'trait',
      'é',
      'any',
      ':',
      'all of (',
    ]);
  const name = (max = 160) =>
    (
      Array.from({ length: int(1, 4) }, word)
        .join(pick([' ', '', ', ']))
        .trim() || 'X'
    )
      .slice(0, max)
      .trim();
  return { random, int, pick, maybe, name, word };
}
const drop = <T extends object>(row: T): T =>
  Object.fromEntries(Object.entries(row).filter(([, item]) => item !== undefined)) as T;

describe('generated rules', () => {
  const g = generator(20261221);
  const specialty = () =>
    g.pick([{ kind: 'any' }, { kind: 'same' }, { kind: 'exact', value: g.name() }] as const);
  const makeDefault = (): SkillDefault =>
    drop(
      g.random() < 0.3
        ? {
            kind: 'attribute',
            attribute: g.pick(['ST', 'DX', 'IQ', 'HT', 'Will', 'Per', 'Other'] as const),
            modifier: g.int(-50, 0),
          }
        : g.random() < 0.8
          ? {
              kind: 'skill',
              name: g.name(),
              specialization: g.maybe(specialty),
              modifier: g.int(-50, 0),
            }
          : g.random() < 0.5
            ? {
                kind: 'skill_group',
                group: g.name(),
                specialization: g.maybe(specialty),
                modifier: g.int(-50, 0),
              }
            : { kind: 'skill_tag', tag: g.name(40), modifier: g.int(-50, 0) },
    ) as SkillDefault;
  const makeRequirement = (depth: number): SkillPrerequisite => {
    if (depth > 0 && g.random() < 0.6)
      return {
        kind: g.pick(['all', 'any'] as const),
        children: Array.from({ length: g.int(1, 4) }, () => makeRequirement(depth - 1)),
      };
    const minimum = g.int(0, 6);
    return drop(
      g.pick<() => SkillPrerequisite>([
        () => ({
          kind: 'attribute',
          attribute: g.pick(['IQ', 'Per', 'Will'] as const),
          minimum: g.int(0, 100),
        }),
        () => ({ kind: 'trait', name: g.name(), minimumLevel: g.maybe(() => g.int(0, 100)) }),
        () => ({ kind: 'tech_level', minimum, maximum: g.maybe(() => g.int(minimum, 12)) }),
        () => ({ kind: 'gm_permission', label: g.name() }),
        () => ({
          kind: 'skill',
          name: g.name(),
          specialization: g.maybe(specialty),
          minimumLevel: g.maybe(() => g.int(-100, 100)),
          minimumRelativeLevel: g.maybe(() => g.int(-50, 50)),
          minimumPoints: g.maybe(() => g.int(0, 1000)),
        }),
      ])(),
    );
  };
  const text = (max: number) => g.name(max);
  const makeAttack = (): WeaponMode =>
    drop({
      name: text(40),
      damage: g.maybe(() => g.pick(['sw+1 cut', '2d-1 pi+', 'thr+1(2) imp', text(160)])),
      reach: g.maybe(() => g.pick(['C, 1', '1, 2*', '1-3', text(40)])),
      parry: g.maybe(() => g.pick(['0U', '-1', 'No', text(40)])),
      skill: g.maybe(() => text(160)),
      stRequired: g.maybe(() => g.int(0, 99)),
      weaponSt: g.maybe(() => g.int(1, 999)),
      notes: g.maybe(() => 'Kept'),
      ranged: g.maybe(() =>
        drop({
          acc: g.maybe(() => g.int(0, 20)),
          rof: g.maybe(() => g.pick(['3', '2x9', text(20)])),
          shots: g.maybe(() => g.pick(['1(2)', 'T(1)', text(20)])),
          bulk: g.maybe(() => g.int(-12, 0)),
          recoil: g.maybe(() => g.int(1, 9)),
          range: g.maybe(() =>
            g.pick([
              { kind: 'fixed', halfDamageYards: 100, maxYards: 1500.5 },
              { kind: 'fixed', halfDamageYards: null, maxYards: 30, minimumYards: 5 },
              {
                kind: 'st_multiplier',
                halfDamageFactor: 0.5,
                maxFactor: 1,
                strengthSource: 'wielder',
              },
              {
                kind: 'st_multiplier',
                halfDamageFactor: 15,
                maxFactor: 20,
                strengthSource: 'weapon',
              },
              { kind: 'legacy', notation: 'x2, or 9' },
            ] as const),
          ),
        }),
      ),
    }) as WeaponMode;

  it('never read back as a different rule, and always read back', () => {
    const tally = { rules: 0, unwritable: [] as unknown[] };
    const check = <T>(rule: T, line: string | null, fresh: (line: string) => RuleRead<unknown>) => {
      tally.rules++;
      if (line === null) {
        tally.unwritable.push(rule);
        return;
      }
      const back = fresh(line);
      expect({ line, back: back.ok ? sameRule(back.value, rule) : back.problem.message }).toEqual({
        line,
        back: true,
      });
    };
    for (let i = 0; i < 6000; i++) {
      const defaults = Array.from({ length: g.int(1, 5) }, makeDefault);
      if (skillDefaults.safeParse(defaults).success)
        check(defaults, writeDefaults(defaults, names), (line) =>
          readDefaults(line, knowing(names, defaults)),
        );
      const requirement = makeRequirement(3);
      if (skillPrerequisite.safeParse(requirement).success)
        check(requirement, writeRequirement(requirement, names), (line) =>
          readRequirement(line, knowing(names, requirement)),
        );
      const mode = makeAttack();
      if (weaponMode.safeParse(mode).success)
        check(mode, writeAttack(mode, names), (line) => readAttack(`${line} `, names, mode));
    }
    expect(tally.rules).toBeGreaterThan(15_000);
    expect(tally.unwritable.slice(0, 3)).toEqual([]);
  });

  it('reads arbitrary typing without crashing, and anything accepted is stable', () => {
    let accepted = 0;
    for (let i = 0; i < 40_000; i++) {
      const typed = Array.from({ length: g.int(0, 8) }, g.word).join(
        g.pick([' ', '', ', ', ' or ', ' and ']),
      );
      const defaults = readDefaults(typed, names);
      const requirement = readRequirement(typed, names);
      readTraitCost(typed);
      readAttack(typed, names);
      for (const read of [defaults, requirement])
        if (!read.ok) {
          expect(read.problem.start).toBeLessThanOrEqual(read.problem.end);
          expect(read.problem.end).toBeLessThanOrEqual(typed.length);
        }
      if (defaults.ok) {
        accepted++;
        const line = writeDefaults(defaults.value, names);
        const back = readDefaults(line ?? '(', knowing(names, defaults.value));
        expect({ typed, line, back }).toMatchObject({ back: { ok: true, value: defaults.value } });
      }
      if (requirement.ok) {
        const line = writeRequirement(requirement.value, names);
        const back = readRequirement(line ?? '(', knowing(names, requirement.value));
        expect({ typed, line, back }).toMatchObject({
          back: { ok: true, value: requirement.value },
        });
      }
    }
    expect(accepted).toBeGreaterThan(1000);
  });
});
