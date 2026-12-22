import { describe, expect, it } from 'bun:test';
import { type LibrarySectionKey, libraryItemCreate } from '../../schemas/campaignLibrary.ts';
import { evaluateCalculation } from '../calculation.ts';
import type { EntryFields } from './contract.ts';
import { readEntryDocument } from './entryText.ts';
import { libraryOf } from './lineTests.ts';

const library = libraryOf({
  skills: [
    'Broadsword',
    'Bow',
    'Guns',
    'Throwing',
    'Garrote',
    'Karate',
    'First Aid',
    'Physician',
    'Naturalist',
    'Survival',
    'Stealth',
    'Meditation',
  ].map((name) => ({ name })),
  spells: [{ name: 'Fireball' }, { name: 'Light' }],
  traits: [
    { name: 'Magery', kind: 'advantage' },
    { name: 'Night Vision', kind: 'advantage' },
    { name: 'Bully', kind: 'disadvantage' },
    { name: 'Alcohol Tolerance', kind: 'perk' },
    { name: 'Dislikes Dogs', kind: 'quirk' },
    { name: 'Status', kind: 'advantage' },
    { name: 'Status', kind: 'disadvantage' },
  ],
});
const headings: Partial<Record<LibrarySectionKey, string[]>> = {
  items: ['Category: weapon', 'Cost: $50', 'Weight: 2 lb'],
  skills: ['Rating: IQ/Hard'],
  spells: ['Difficulty: Hard'],
  traits: ['Type: Advantage', 'Cost: 5 points'],
  races: ['Type: Race', 'Points: 35'],
  modifiers: ['Type: Limitation'],
  enchantments: ['Fits: armor'],
};
const document = (section: LibrarySectionKey, ...lines: string[]) =>
  ['Name: Transcribed entry', ...(headings[section] ?? []), ...lines].join('\n');
function read(section: LibrarySectionKey, text: string, stored: EntryFields | null = null) {
  const result = readEntryDocument(section, text, library, stored);
  if (!result.ok) throw new Error(result.problems.map(({ message }) => message).join('\n'));
  return result.body;
}
function refused(section: LibrarySectionKey, text: string, label: string) {
  const result = readEntryDocument(section, text, library);
  if (result.ok) throw new Error(`Accepted ambiguous writing: ${text}`);
  const problem = result.problems.find((item) => item.label === label);
  expect(problem).toBeDefined();
  if (!problem) throw new Error(`No problem on ${label}`);
  return problem;
}
const attack = (text: string) => {
  const body = read('items', document('items', `Attack: ${text}`));
  return libraryItemCreate.parse(body).weaponData?.modes?.[0];
};

describe('transcribing attacks', () => {
  it('keeps colon-labelled ranged statistics and a skill specialty as rules', () => {
    expect(
      attack(
        'Shot: 2d+2 pi, Acc: 2, Range: 150/1,850, RoF: 3, Shots: 15+1(3), minimum ST: 9, Bulk: -2, Recoil: 2, Guns (Pistol)',
      ),
    ).toMatchObject({
      damage: '2d+2 pi',
      skill: 'Guns (Pistol)',
      stRequired: 9,
      ranged: {
        acc: 2,
        range: { kind: 'fixed', halfDamageYards: 150, maxYards: 1850 },
        rof: '3',
        shots: '15+1(3)',
        bulk: -2,
        recoil: 2,
      },
    });
  });
  it('keeps the thousands separator when correcting an unlabeled range', () => {
    const text = document('items', 'Attack: Shot: 2d pi, 175/1,700, Guns (Pistol)');
    const { start, end, fixes } = refused('items', text, 'Attack');
    const row = text.slice(text.lastIndexOf('\n') + 1);
    const fixed = row.slice(0, start) + fixes[0]?.text + row.slice(end);
    expect(fixed).toBe('Attack: Shot: 2d pi, range 175/1,700, Guns (Pistol)');
    expect(attack(fixed.slice('Attack: '.length))?.ranged?.range).toMatchObject({
      halfDamageYards: 175,
      maxYards: 1700,
    });
  });
  it('distinguishes minimum strength from the weapon strength', () => {
    expect(
      attack('Shot: thr+2 imp, range x15/x20 weapon ST, min ST 7, weapon ST 14, Bow'),
    ).toMatchObject({
      stRequired: 7,
      weaponSt: 14,
      ranged: {
        range: {
          kind: 'st_multiplier',
          halfDamageFactor: 15,
          maxFactor: 20,
          strengthSource: 'weapon',
        },
      },
    });
  });
  it('retains fragmentation damage and player notes separately', () => {
    expect(attack('Blast: 8d cr ex [2d], Throwing. Fuse: 4.')).toMatchObject({
      damage: '8d cr ex [2d]',
      skill: 'Throwing',
      notes: 'Fuse: 4.',
    });
  });
  it('accepts special damage without treating its full stop as the start of notes', () => {
    expect(attack('Strangle: spec., reach C, parry No, Garrote')).toMatchObject({
      damage: 'spec.',
      reach: 'C',
      parry: 'No',
      skill: 'Garrote',
    });
  });
  it('reads an explicit damage basis after decimal range multipliers', () => {
    expect(
      attack('Shot: thr+2 imp, range x0.5/x1, Bow. Damage as an ordinary weapon.'),
    ).toMatchObject({
      strengthKind: 'ordinary',
      ranged: { range: { halfDamageFactor: 0.5, maxFactor: 1 } },
    });
  });
  it.each([
    'Swing: sw+3 cut, reach 1, ST 12†, Broadsword',
    'Shot: 5d pi, Acc 5+1, Guns (Rifle)',
    'Shot: 1d pi, Rcl 1/5, Guns (Shotgun)',
    'Shot: 2d pi, 175/1,700, Guns (Pistol)',
    'Swing: sw+1 cut or thr+2 imp, Broadsword',
    'Poke: thr cr. Reach: C. Parry: 0',
    'Poke: thr cr. ST 12†',
  ])('refuses statistics it cannot store rather than swallowing them as notes: %s', (text) => {
    refused('items', document('items', `Attack: ${text}`), 'Attack');
  });
  it('preserves actual prose that mentions a different parry', () => {
    expect(attack('Swing: thr cr, Broadsword. Parry is -1 with Karate.')).toMatchObject({
      notes: 'Parry is -1 with Karate.',
    });
  });
});

describe('transcribing armor', () => {
  it('reads parenthesized crushing DR and parenthesized facing', () => {
    expect(
      read(
        'items',
        document(
          'items',
          'DR: 4 (2 vs. crushing)',
          'Armor: flexible',
          'Covers: torso (front only)',
        ),
      ),
    ).toMatchObject({
      isArmor: true,
      armor: { dr: 4, drCrushing: 2, flexible: true, locations: ['torso'], frontOnly: true },
    });
  });
  it('applies all piercing DR to all four sizes, but not other damage', () => {
    expect(
      read('items', document('items', 'DR: 2, 8 against all piercing and cutting')),
    ).toMatchObject({
      armor: { dr: 2, typedDr: { pi_minus: 8, pi: 8, pi_plus: 8, pi_pp: 8, cut: 8 } },
    });
  });
  it.each(['pi', 'ordinary piercing', 'medium piercing'])(
    'keeps %s distinct from all piercing',
    (word) => {
      const body = read('items', document('items', `DR: 2, 8 against ${word}`));
      expect(libraryItemCreate.parse(body).armor?.typedDr).toEqual({ pi: 8 });
    },
  );
  it('asks which piercing sizes are meant and offers usable replacements', () => {
    const text = document('items', 'DR: 2, 8 against piercing and cutting');
    const problem = refused('items', text, 'DR');
    const rows = text.split('\n');
    const row = rows[problem.documentLine - 1] ?? '';
    expect(row.slice(problem.start, problem.end)).toBe('piercing');
    expect(problem.fixes.map(({ text }) => text)).toEqual(
      expect.arrayContaining(['all piercing', 'ordinary piercing']),
    );
    for (const fix of problem.fixes) {
      const repaired = [...rows];
      repaired[problem.documentLine - 1] =
        row.slice(0, problem.start) + fix.text + row.slice(problem.end);
      read('items', repaired.join('\n'));
    }
  });
  it('refuses overlapping exceptions rather than letting the last one win', () => {
    refused('items', document('items', 'DR: 2, 8 against all piercing, 5 against pi+'), 'DR');
  });
});

describe('transcribing defaults and requirements', () => {
  it('distinguishes an explicit lack of defaults from an unrecorded default', () => {
    expect(read('skills', document('skills', 'Defaults: No default')).defaults).toEqual([]);
    expect(read('skills', document('skills')).defaults).toBeNull();
  });
  it('keeps same-specialty and any-specialty defaults distinct', () => {
    expect(
      read('skills', document('skills', 'Defaults: Naturalist (same)-3 or Survival (any)-3'))
        .defaults,
    ).toEqual([
      { kind: 'skill', name: 'Naturalist', specialization: { kind: 'same' }, modifier: -3 },
      { kind: 'skill', name: 'Survival', specialization: { kind: 'any' }, modifier: -3 },
    ]);
  });
  it.each(['other', 'any other', 'appropriate terrain', 'all'])(
    'does not turn (%s) into a literal specialty',
    (word) => {
      refused('skills', document('skills', `Defaults: Survival (${word})-3`), 'Defaults');
    },
  );
  it('allows a quoted specialty to mean exactly its words', () => {
    expect(
      read('skills', document('skills', 'Defaults: Survival ("any other")-3')).defaults,
    ).toMatchObject([{ specialization: { kind: 'exact', value: 'any other' } }]);
  });
  it('reads book wording for minimum levels and alternative requirements', () => {
    expect(
      read(
        'skills',
        document('skills', 'Prerequisites: either Magery 1 or higher or IQ 12 or better'),
      ).prerequisiteRules,
    ).toEqual({
      kind: 'any',
      children: [
        { kind: 'trait', name: 'Magery', minimumLevel: 1 },
        { kind: 'attribute', attribute: 'IQ', minimum: 12 },
      ],
    });
  });
  it('reads points invested and an explicit skill level without confusing them', () => {
    expect(
      read(
        'skills',
        document(
          'skills',
          'Prerequisites: at least 1 point in First Aid and Karate at skill 12 or higher',
        ),
      ).prerequisiteRules,
    ).toMatchObject({
      kind: 'all',
      children: [
        { kind: 'skill', name: 'First Aid', minimumPoints: 1 },
        { kind: 'skill', name: 'Karate', minimumLevel: 12 },
      ],
    });
  });
  it.each([
    'Karate-12',
    'Karate 12 or lower',
    'IQ 12 or less',
    'either First Aid and Physician',
    'Magery or Karate and Meditation',
  ])('refuses an ambiguous or unsupported requirement: %s', (text) => {
    refused('skills', document('skills', `Prerequisites: ${text}`), 'Prerequisites');
  });
  it('reads a complete catalog introduced by choose from', () => {
    expect(
      read('skills', document('skills', 'Specialties: choose from Arctic, Desert, Jungle'))
        .specializationPolicy,
    ).toEqual({
      kind: 'required_catalog',
      options: [{ name: 'Arctic' }, { name: 'Desert' }, { name: 'Jungle' }],
    });
  });
  it.each([
    'choose any terrain type',
    'choose any, such as Desert or Jungle',
    'choose Pistol, Rifle, etc.',
    'choose a tradition',
  ])('refuses an incomplete catalog: %s', (text) => {
    refused('skills', document('skills', `Specialties: ${text}`), 'Specialties');
  });
  it.each(['per yard of Move above 1: -5 to the roll', 'dry stone wall: +0, wet: -2 to the roll'])(
    'does not save a scaling rule or multiple situations as one yes/no question: %s',
    (text) => {
      refused('skills', document('skills', `When: ${text}`), 'When');
    },
  );
});

describe('transcribing trait prices', () => {
  it('reads book abbreviations and a printed maximum level', () => {
    expect(
      read('traits', 'Name: Animal Friend\nType: Advantage\nCost: 5 pts/level (max. 4 levels)'),
    ).toMatchObject({
      basePoints: 0,
      pointsPerLevel: 5,
      maxLevel: 4,
    });
  });
  it.each([
    ['Disadvantage', '10 points'],
    ['Quirk', '1 pt'],
    ['Perk', '-1 point'],
  ])('refuses a %s price with the opposite sign: %s', (kind, cost) => {
    refused('traits', `Name: Trait\nType: ${kind}\nCost: ${cost}`, 'Cost');
  });
  it.each(['-10 points*', '15, 30, or 60 points', '5 or 15 points', '10 points per +1'])(
    'does not guess at a self-control price or a choice of prices: %s',
    (cost) => {
      refused('traits', `Name: Trait\nType: Advantage\nCost: ${cost}`, 'Cost');
    },
  );
});

describe('transcribing modifier costs', () => {
  it.each([
    ['Limitation', '+20%'],
    ['Enhancement', '-40%'],
    ['Limitation', '+5% per level, up to level 4'],
    ['Limitation', 'Hearing +10%, Vision +20%'],
    ['Enhancement', '-40% to -10%'],
  ])('refuses a %s whose entire cost has the wrong sign: %s', (kind, cost) => {
    refused('modifiers', `Name: Modifier\nType: ${kind}\nCost: ${cost}`, 'Cost');
  });
  it('does not prohibit a deliberate choice of positive and negative costs', () => {
    const body = read(
      'modifiers',
      document('modifiers', 'Cost: Hearing -10%, Vision +20%', 'Applies to: all advantages'),
    );
    expect(body.applicability).toMatchObject({ traitKinds: ['advantage'] });
    expect(
      evaluateCalculation(body.calculation as Parameters<typeof evaluateCalculation>[0], {
        option: 'hearing',
      }).modifier,
    ).toBe(-10);
    expect(
      evaluateCalculation(body.calculation as Parameters<typeof evaluateCalculation>[0], {
        option: 'vision',
      }).modifier,
    ).toBe(20);
  });
  it('does not invalidate an unchanged stored oddity when editing its description', () => {
    const stored: EntryFields = {
      ...read('modifiers', 'Name: Old rule\nType: Enhancement\nCost: +20%'),
      category: 'limitation',
    };
    expect(
      read(
        'modifiers',
        'Name: Old rule\nType: Limitation\nCost: +20%\n\nExisting campaign exception.',
        stored,
      ),
    ).toMatchObject({
      category: 'limitation',
      calculation: stored.calculation,
      description: 'Existing campaign exception.',
    });
  });
  it('checks offered limitations too, without rejecting explicitly grouped choices', () => {
    refused('traits', document('traits', 'Limitation: Onset, +10%'), 'Limitation');
    expect(
      read('traits', document('traits', 'Limitation: Self-control 6, +50%, group self-control'))
        .availableModifiers,
    ).toMatchObject([{ name: 'Self-control 6', group: 'self-control', category: 'limitation' }]);
  });
});

describe('transcribing spell costs', () => {
  it.each([
    ['5 to cast. 3 to maintain.', 5, 3],
    ['1 to cast; same to maintain', 1, 1],
    ['4 to cast, free to maintain', 4, 0],
    ['5. Cannot be maintained', 5, null],
    ['0', 0, null],
  ])('stores the cast and maintenance costs of %s', (text, baseEnergyCost, maintenanceCost) => {
    expect(read('spells', document('spells', `Cost: ${text}`))).toMatchObject({
      baseEnergyCost,
      maintenanceCost,
    });
  });
  it.each([
    '2/4/6',
    '1 to 3',
    '2 per yard of radius. Half that to maintain',
    '3 to cast, 2 to maintain. HT resists',
  ])('does not silently reduce a varying cost or extra rule to one number: %s', (text) => {
    refused('spells', document('spells', `Cost: ${text}`), 'Cost');
  });
});

describe('transcribing racial traits and features', () => {
  it('reads leading-decimal speed and a plus-marked trait level', () => {
    expect(
      read(
        'races',
        document('races', 'Attributes: Basic Speed +.25', 'Traits: Night Vision +3 [3]'),
      ),
    ).toMatchObject({
      attributeModifiers: { speedQuarter: 1 },
      traits: [{ name: 'Night Vision', level: 3, points: 3 }],
    });
  });
  it('uses the library perk and quirk kinds rather than guessing from the point amount', () => {
    expect(
      read('races', document('races', 'Traits: Alcohol Tolerance [1], Dislikes Dogs [-1]')).traits,
    ).toMatchObject([
      { name: 'Alcohol Tolerance', kind: 'perk', points: 1 },
      { name: 'Dislikes Dogs', kind: 'quirk', points: -1 },
    ]);
  });
  it('refuses a known disadvantage written as a positive cost, including a self-control suffix', () => {
    refused('races', document('races', 'Traits: Bully (12) [10]'), 'Traits');
  });
  it('leaves explicit kinds, quoted names and conflicting library kinds to the author', () => {
    expect(
      read(
        'races',
        document('races', 'Traits: "Bully" [10], Bully (12) [10, advantage], Status [5]'),
      ).traits,
    ).toMatchObject([
      { name: 'Bully', kind: 'advantage', points: 10 },
      { name: 'Bully (12)', kind: 'advantage', points: 10 },
      { name: 'Status', kind: 'advantage', points: 5 },
    ]);
  });
  it.each(['Bully (12) [-10*]', 'Bully (12) [-10]*', 'Night Vision [0] or Magery 0 [5]'])(
    'refuses unrepresented self-control marks or an alternative disguised as one trait: %s',
    (text) => {
      refused('races', document('races', `Traits: ${text}`), 'Traits');
    },
  );
  it.each(['SM +1', 'Fur [1]', 'DR 2', 'none'])(
    'refuses mechanics on a nonmechanical Feature line: %s',
    (text) => {
      refused('races', document('races', `Feature: ${text}`), 'Feature');
    },
  );
  it('retains a genuinely descriptive feature', () => {
    expect(read('races', document('races', 'Feature: Hairy feet.')).features).toEqual([
      'Hairy feet.',
    ]);
  });
});

describe('other book shorthand changed by transcription fixes', () => {
  it('reads a per-item price without changing the amount', () => {
    expect(
      read('items', 'Name: Arrows\nCategory: ammo\nCost: $2 each\nWeight: 0.1 lb\nQuantity: 20'),
    ).toMatchObject({
      cost: 2,
      defaultQuantity: 20,
      weightLbs: 0.1,
    });
  });
  it('refuses a weapon/ammunition weight pair instead of guessing which part to store', () => {
    refused('items', 'Name: Pistol\nCategory: firearm\nCost: $600\nWeight: 2.6/0.6', 'Weight');
  });
  it('keeps a quoted spell name containing casting words intact', () => {
    expect(
      read('items', document('items', 'Casts: "Light at skill 12" at Power 15, 2 FP')),
    ).toMatchObject({
      magicItemData: { spellName: 'Light at skill 12', spellSkillLevel: 15, energyCost: 2 },
    });
  });
  it('does not turn vague specialty wording on a bonus into one literal specialty', () => {
    refused('traits', document('traits', 'Gives: +1 to Survival (any terrain)'), 'Gives');
    expect(
      read('traits', document('traits', 'Gives: +1 to Survival ("any terrain")')).effects,
    ).toMatchObject([
      { target: 'skill', skillName: 'Survival', skillSpecialty: 'any terrain', value: 1 },
    ]);
  });
  it('reads a magic item casting cost in energy shorthand', () => {
    expect(read('items', document('items', 'Casts: Fireball at Power 15, 1 energy'))).toMatchObject(
      {
        magicItemData: {
          spellName: 'Fireball',
          spellSkillLevel: 15,
          mode: 'powered',
          energyCost: 1,
        },
      },
    );
  });
  it('reads printed DR bonuses on enchantment levels', () => {
    expect(
      read('enchantments', document('enchantments', 'Level: 1: DR +1', 'Level: 2: DR +2')).levels,
    ).toMatchObject([
      { level: 1, effects: [{ target: 'dr', value: 1 }] },
      { level: 2, effects: [{ target: 'dr', value: 2 }] },
    ]);
  });
});
