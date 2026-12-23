import { describe, expect, it } from 'bun:test';
import { libraryItemCreate } from '../../schemas/campaignLibrary.ts';
import type { EnchantmentRef, WeaponData } from '../../schemas/inventory.ts';
import { evaluateCalculation, fixedCalculation } from '../calculation.ts';
import { sameRule } from '../ruleText.ts';
import { normalizeWeaponData } from '../weaponModes.ts';
import type { EntryFields } from './contract.ts';
import { readEntry, readEntryDocument, writeEntry, writeEntryDocument } from './entryText.ts';
import { recorded } from './exactLine.ts';
import { readCoverage, writeCoverage } from './items/armor.ts';
import { choices, libraryOf } from './lineTests.ts';
import { ENTRY_LINES } from './sections.ts';

const enchantment = (n: number, name: string, more: EntryFields = {}) => ({
  id: `00000000-0000-4000-8000-00000000000${n}`,
  name,
  source: null,
  revision: 3,
  applicability: 'any',
  effects: [{ target: 'dr', value: 1 }],
  levels: [],
  stackingPolicy: { kind: 'stack' },
  ...more,
});
const MAGIC = '00000000-0000-4000-8000-0000000000a1';
const OLD = '00000000-0000-4000-8000-0000000000a2';
const library = libraryOf(
  {
    skills: ['Broadsword', 'Shield', 'Bow', 'Reedbow'].map((name) => ({ name })),
    spells: ['Fireball', 'Light', 'Create Fire'].map((name) => ({ name })),
    enchantments: [
      enchantment(1, 'Fortify', { levels: [1, 2, 3].map((level) => ({ level, effects: [] })) }),
      enchantment(2, "Warden's Stitch, Greater"),
      enchantment(3, 'Deflect', { sourceId: MAGIC }),
      enchantment(4, 'Deflect', { sourceId: OLD }),
      enchantment(5, 'Lighten', { sourceId: MAGIC, preferredEdition: true }),
      enchantment(6, 'Lighten', { sourceId: OLD }),
      enchantment(7, 'Unfinished', { status: 'needs_review' }),
    ],
  },
  [
    { id: MAGIC, name: 'Magic', abbreviation: 'M' },
    { id: OLD, name: 'Old Magic', abbreviation: 'OM' },
  ],
);
const item = (fields: EntryFields = {}) =>
  libraryItemCreate.parse({ name: 'Thing', ...fields }) as EntryFields;
const document = (...lines: string[]) =>
  ['Name: Thing', 'Category: gear', 'Cost: $10', 'Weight: 2 lb', ...lines].join('\n');
/** Reads new writing, or fails with what was refused. */
function read(...lines: string[]) {
  const result = readEntryDocument('items', document(...lines), library);
  if (!result.ok) throw new Error(result.problems.map((problem) => problem.message).join('\n'));
  return result.body as ReturnType<typeof libraryItemCreate.parse>;
}
function refusal(line: string) {
  const result = readEntryDocument('items', document(line), library);
  return result.ok ? null : result.problems[0];
}
/** Rewrites some lines of a stored item, leaving the others as printed. */
function edit(stored: EntryFields, changes: Record<string, string | null>) {
  const { text } = writeEntry('items', stored, library);
  const lines = Object.fromEntries(
    Object.entries({ ...text.lines, ...changes }).map(([id, value]) => [
      id,
      typeof value === 'string'
        ? [{ text: value, from: text.lines[id]?.length ? 0 : undefined }]
        : (value ?? []),
    ]),
  );
  const result = readEntry('items', { ...text, lines }, library, stored);
  if (!result.ok) throw new Error(result.problems.map((problem) => problem.message).join('\n'));
  return result.body as ReturnType<typeof libraryItemCreate.parse>;
}
const printed = (stored: EntryFields, id: string) =>
  writeEntry('items', stored, library).text.lines[id]?.map((line) => line.text);
const charged = (entry: { calculation?: unknown }) =>
  evaluateCalculation(entry.calculation as Parameters<typeof evaluateCalculation>[0], {});

describe('equipment ratings', () => {
  it('round-trips an inclusive tech range and integer LC zero without changing price', () => {
    const equipment = read('Tech level: 8-10', 'Superscience: Yes', 'Legality class: LC 0');
    expect(equipment).toMatchObject({
      techLevel: { min: 8, max: 10 },
      superscience: true,
      legalityClass: 0,
    });
    expect(printed(equipment, 'techLevel')).toEqual(['8–10']);
    expect(printed(equipment, 'legalityClass')).toEqual(['0']);
    expect(charged(equipment)).toEqual({ cost: 10, weightLbs: 2 });
  });

  it('keeps superscience independent of TL and leaves LC unrecorded', () => {
    const equipment = read('Superscience: ^');
    expect(equipment.superscience).toBe(true);
    expect(equipment.techLevel ?? null).toBeNull();
    expect(equipment.legalityClass ?? null).toBeNull();
    const recorded = edit(equipment, { techLevel: '0' });
    expect(recorded).toMatchObject({ superscience: true, techLevel: { min: 0, max: 0 } });
    expect(edit(recorded, { techLevel: null }).superscience).toBe(true);
  });

  it.each([
    'Tech level: 12–13',
    'Tech level: 10–8',
    'Tech level: 8.5',
    'Tech level: 9^',
    'Legality class: 5',
    'Legality class: 0.5',
  ])('refuses invalid %s without guessing', (line) => expect(refusal(line)).not.toBeNull());

  it('keeps the dormant rating when viewing or changing other fields with LC off', () => {
    const stored = read('Tech level: 3', 'Legality class: 4');
    const off = { ...library, enforceLegalityClass: false };
    const { text } = writeEntry('items', stored, off);
    expect(text.lines.legalityClass).toBeUndefined();
    const result = readEntry(
      'items',
      { ...text, name: 'Renamed', lines: { ...text.lines, legalityClass: [{ text: '0' }] } },
      off,
      stored,
    );
    expect(result).toMatchObject({
      ok: true,
      body: { name: 'Renamed', legalityClass: 4, techLevel: { min: 3, max: 3 } },
    });
    expect(edit(stored, { legalityClass: null }).legalityClass).toBeNull();
  });
});

describe('cost and weight', () => {
  const stored = item({
    cost: 777,
    weightLbs: 3.5,
    calculation: fixedCalculation({
      cost: { value: 32, unit: 'currency' },
      weightLbs: { value: 3.5, unit: 'pounds' },
    }),
  });
  it('shows what players are charged, not the ignored field', () => {
    expect(printed(stored, 'cost')).toEqual(['$32']);
  });
  it('changes the charged amount when either line is edited alone', () => {
    const dearer = edit(stored, { cost: '$1,250.75' });
    expect(charged(dearer)).toEqual({ cost: 1250.75, weightLbs: 3.5 });
    expect(dearer).toMatchObject({ cost: 1250.75, weightLbs: 3.5 });
    const heavier = edit(stored, { weight: '4 lb' });
    expect(charged(heavier)).toEqual({ cost: 32, weightLbs: 4 });
    expect(heavier).toMatchObject({ cost: 32, weightLbs: 4 });
  });
  it('gives an item without a formula one that matches', () => {
    expect(charged(edit(item({ cost: 5, weightLbs: 1 }), { cost: '$6' }))).toEqual({
      cost: 6,
      weightLbs: 1,
    });
    expect(charged(read())).toEqual({ cost: 10, weightLbs: 2 });
  });
  it('keeps a cost formula when only the weight is edited', () => {
    const base = fixedCalculation({
      cost: { value: 10, unit: 'currency' },
      weightLbs: { value: 2, unit: 'pounds' },
    });
    const formula = {
      ...base,
      nodes: [...base.nodes, { id: 'twice', op: 'add', args: ['cost', 'weightLbs'] }],
      outputs: base.outputs.map((output) =>
        output.key === 'cost' ? { ...output, node: 'twice' } : output,
      ),
    };
    const entry = item({ cost: 12, weightLbs: 2, calculation: formula });
    expect(writeEntry('items', entry, library).unwritable).toEqual(['cost']);
    expect(charged(edit(entry, { weight: '9 lb' }))).toEqual({ cost: 12, weightLbs: 9 });
    expect(charged(edit(entry, { cost: '$50' }))).toEqual({ cost: 50, weightLbs: 2 });
  });
  it.each([
    ['Cost: 285', 285],
    ['Cost: $ 1,000', 1000],
    ['Cost: $1.1K.', 1100],
    ['Cost: $2.5M', 2_500_000],
    ['Cost: free', 0],
    ['Cost: $10 each', 10],
    ['Cost: $100,000,000,000', 100_000_000_000],
  ])('reads %s', (line, cost) => {
    const result = readEntryDocument('items', `Name: X\nCategory: a\nWeight: 1\n${line}`, library);
    expect(result.ok && result.body.cost).toBe(cost);
  });
  it.each(['$1,5', '$10-20', '-$5', '$200B', '€5', '$', '.', '10 lb'])(
    'refuses the cost %s',
    (cost) => {
      const result = readEntryDocument(
        'items',
        `Name: X\nCategory: a\nWeight: 1\nCost: ${cost}`,
        library,
      );
      expect(result.ok).toBe(false);
    },
  );
  it('offers pounds for ounces', () => {
    const result = readEntryDocument(
      'items',
      'Name: X\nCategory: a\nCost: 1\nWeight: 8 oz',
      library,
    );
    expect(!result.ok && result.problems[0]?.fixes[0]?.text).toBe('0.5 lb');
  });
});

describe('attacks', () => {
  it('reads new attacks with keys of their own and notes', () => {
    const { weaponData } = read(
      'Attack: Swing: sw+1 cut, reach 1, parry 0, ST 10, Broadsword',
      'Attack: Swing: thr cr, reach C. Only up close, e.g. in a grapple.',
    );
    expect(weaponData?.modes).toMatchObject([
      { key: 'swing', damage: 'sw+1 cut', skill: 'Broadsword' },
      { key: 'swing-2', notes: 'Only up close, e.g. in a grapple.' },
    ]);
  });
  it('prints separate ammo weights and clears only the one removed from a repeated attack', () => {
    const stored = read(
      'Attack: Pulse: 1d burn, Shots 4(2), Ammo weight 0.4 lb per full reload',
      'Attack: Pulse: 2d burn, Shots 4(2), Ammo weight 0.2 lb per power cell',
      'Attack: Flash: 1d burn, Shots 4(2)',
    );
    const { text } = writeEntryDocument('items', stored, library);
    expect(text).toContain('Shots 4(2), Ammo weight 0.4 lb per full reload');
    expect(text).toContain('Shots 4(2), Ammo weight 0.2 lb per power cell');
    const changed = readEntryDocument(
      'items',
      text.replace(', Ammo weight 0.4 lb per full reload', ''),
      library,
      stored,
    );
    if (!changed.ok) throw new Error(JSON.stringify(changed.problems));
    const weapon = changed.body.weaponData as WeaponData;
    expect(weapon.modes?.map(({ key, ammoWeight }) => ({ key, ammoWeight }))).toEqual([
      { key: 'pulse', ammoWeight: undefined },
      { key: 'pulse-2', ammoWeight: { weightLbs: 0.2, per: 'power_cell' } },
      { key: 'flash', ammoWeight: undefined },
    ]);
    expect(weapon.ammoWeight).toBeUndefined();
    expect(weapon.ranged).toEqual({ shots: '4(2)' });
  });
  it('prints an attack with null ammo weight without a placeholder clause', () => {
    const stored = item({
      weaponData: { modes: [{ key: 'pulse', name: 'Pulse', damage: '1d burn', ammoWeight: null }] },
    });
    expect(printed(stored, 'attacks')).toEqual(['Pulse: 1d burn']);
  });
  it('projects legacy primary ammo weight without copying it to alternate modes', () => {
    const stored = normalizeWeaponData({
      damage: '1d burn',
      ammoWeight: { weightLbs: 0.4, per: 'pack' },
      alternateModes: [{ name: 'Flash', damage: '2d burn' }],
    });
    expect(printed(item({ weaponData: stored }), 'attacks')).toEqual([
      'Primary: 1d burn, Ammo weight 0.4 lb per pack',
      'Flash: 2d burn',
    ]);
  });
  it('keeps every legacy field when one attack is rewritten', () => {
    const legacy: WeaponData = {
      damage: 'sw+1 cut',
      reach: '1',
      parry: '0',
      skill: 'Broadsword',
      stRequired: 10,
      db: 1,
      wieldedSide: 'left',
      notes: 'Heavy.',
      alternateModes: [{ name: 'Thrust', damage: 'thr cr', sourceRow: 'raw row' }],
    };
    const stored = item({ weaponData: legacy });
    expect(printed(stored, 'attacks')).toEqual([
      'Primary: sw+1 cut, reach 1, parry 0, ST 10, Broadsword. Heavy.',
      'Thrust: thr cr, reach 1, parry 0, ST 10, Broadsword',
    ]);
    const changed = readEntryDocument(
      'items',
      writeEntryDocument('items', stored, library).text.replace('thr cr', 'thr+1 cr'),
      library,
      stored,
    );
    if (!changed.ok) throw new Error('refused');
    const weapon = changed.body.weaponData as WeaponData;
    expect(weapon).toMatchObject({ db: 1, wieldedSide: 'left', damage: 'sw+1 cut' });
    expect(weapon.modes).toMatchObject([
      { key: 'primary', notes: 'Heavy.' },
      { key: 'alternate-1', damage: 'thr+1 cr', sourceRow: 'raw row' },
    ]);
  });
  it('quotes a skill the library lacks, so the line can be copied', () => {
    const stored = item({
      weaponData: { modes: [{ key: 'a', name: 'Lash', damage: 'sw cr', skill: 'Whip' }] },
    });
    expect(printed(stored, 'attacks')).toEqual(['Lash: sw cr, "Whip"']);
    expect(read('Attack: Lash: sw cr, "Whip"').weaponData?.modes?.[0]?.skill).toBe('Whip');
  });
  it('never gives a removed attack’s key to a new one', () => {
    const stored = read('Attack: Swing: sw cut', 'Attack: Thrust: thr imp');
    const { text } = writeEntry('items', stored, library);
    const result = readEntry(
      'items',
      { ...text, lines: { ...text.lines, attacks: [{ text: 'Swing: sw+2 cut' }] } },
      library,
      stored,
    );
    expect(result.ok && (result.body.weaponData as WeaponData).modes?.[0]?.key).toBe('swing-2');
  });
  it('drops the attacks and keeps the shield', () => {
    const stored = read('Attack: Bash: thr cr', 'Shield: DB 2');
    expect(edit(stored, { attacks: null }).weaponData).toEqual({
      db: 2,
      wieldedSide: null,
      alternateModes: [],
    });
    expect(edit(stored, { attacks: null, shield: null }).weaponData).toBeNull();
    expect(edit(stored, { shield: null }).weaponData).toMatchObject({ db: null, damage: 'thr cr' });
  });
  it('shows no attack for a shield saved with an empty one', () => {
    const stored = item({ weaponData: normalizeWeaponData({ db: 1, alternateModes: [] }) });
    expect(printed(stored, 'attacks')).toBeUndefined();
    expect(printed(stored, 'shield')).toEqual(['Defense Bonus 1']);
  });
  it('prints a strength rule the skill does not already imply', () => {
    const bow = (skill: string) =>
      item({
        weaponData: {
          modes: [{ key: 'a', name: 'Shot', damage: 'thr imp', skill, strengthKind: 'bow' }],
        },
      });
    expect(printed(bow('Bow'), 'attacks')).toEqual(['Shot: thr imp, Bow']);
    expect(printed(bow('Reedbow'), 'attacks')).toEqual(['Shot: thr imp, Reedbow. Damage as a bow']);
    const modes = read('Attack: Shot: thr imp, Reedbow. Damage as a bow. Whistles.').weaponData
      ?.modes;
    expect(modes).toMatchObject([{ strengthKind: 'bow', notes: 'Whistles.' }]);
  });
  it.each([
    ['Attack: Swing: sw cut. reach 1, parry 0', ', '],
    ['Attack: Swing: sw cut. Broadsword', ', '],
    ['Attack: Pulse: 1d burn. Ammo weight 0.4 lb per pack', ', '],
    ['Attack: Pulse: 1d burn. Ammo weight lb per pair', ', '],
  ])('does not keep part of the rule as a note: %s', (line, fix) => {
    expect(refusal(line)?.fixes[0]?.text).toBe(fix);
  });
});

describe('shields', () => {
  it.each([
    ['1', 1, null],
    ['DB +2, left', 2, 'left'],
    ['Defense Bonus 1. Held in the right hand.', 1, 'right'],
    ['defense bonus 3 on the left arm', 3, 'left'],
  ] as const)('reads %s', (text, db, wieldedSide) => {
    expect(read(`Shield: ${text}`).weaponData).toMatchObject({ db, wieldedSide });
  });
  it.each(['DB 5', 'large', 'DB 1, both hands', 'DB 1 left right', '2 lb'])(
    'refuses %s',
    (text) => {
      expect(refusal(`Shield: ${text}`)).not.toBeNull();
    },
  );
});

describe('armor', () => {
  it('reads DR and coverage as armor in use', () => {
    const entry = read(
      'DR: 3, 4 vs. cut and imp, but 1 against crushing',
      'Covers: Torso, groin, and both arms, front only',
      'Armor: concealable and flexible',
    );
    expect(entry.isArmor).toBe(true);
    expect(entry.armor).toMatchObject({
      dr: 3,
      drCrushing: 1,
      typedDr: { cut: 4, imp: 4 },
      locations: ['torso', 'groin', 'arm_left', 'arm_right'],
      frontOnly: true,
      flexible: true,
      concealable: true,
    });
  });
  it('tells piercing sizes apart', () => {
    expect(
      read('DR: 2, 1 against pi-, 3 against pi, 4 against pi+ and pi++').armor?.typedDr,
    ).toEqual({
      pi_minus: 1,
      pi: 3,
      pi_plus: 4,
      pi_pp: 4,
    });
  });
  it.each([
    '4/2',
    '4*',
    '3 torso',
    '4 against cutting',
    '3, 4 against cutting and cutting',
    '3, 4 against silver',
    '3, 4 against cutting blades',
    'some',
    '2000',
    '3, 4',
  ])('refuses the DR %s', (text) => {
    expect(refusal(`DR: ${text}`)).not.toBeNull();
  });
  it('keeps unused armor unused until its words are removed', () => {
    const stored = item({ isArmor: false, armor: { dr: 2, locations: ['torso'] } });
    expect(printed(stored, 'armor')).toEqual(['not used as armor']);
    expect(edit(stored, { dr: '3' })).toMatchObject({ isArmor: false, armor: { dr: 3 } });
    expect(edit(stored, { dr: '3', armor: null })).toMatchObject({
      isArmor: true,
      armor: { dr: 3 },
    });
  });
  it('stops being armor when its last line goes', () => {
    const stored = item({ isArmor: true, armor: { dr: 2, locations: ['torso'], flexible: true } });
    expect(edit(stored, { dr: null, covers: null, armor: null })).toMatchObject({
      isArmor: false,
      armor: null,
    });
    expect(edit(stored, { armor: null })).toMatchObject({
      isArmor: true,
      armor: { flexible: false },
    });
  });
});

describe('coverage', () => {
  it.each([
    ['arms', ['arm_left', 'arm_right']],
    ['left arm & right foot', ['arm_left', 'foot_right']],
    ['eyes; "left wing, tip" and neck.', ['eye', 'left wing, tip', 'neck']],
    ['"left arm"', ['left arm']],
  ])('reads %s', (text, locations) => {
    const coverage = readCoverage(text);
    expect(coverage.ok && coverage.value.locations).toEqual(locations);
  });
  it.each([
    '',
    'and',
    'tail',
    'head',
    'left',
    'arms, left arm',
    'torso front',
    'torso "',
    '""',
    'front only',
  ])('refuses “%s”', (text) => {
    expect(readCoverage(text).ok).toBe(false);
  });
  it('points at the unknown part and offers a likely one', () => {
    const coverage = readCoverage('torso and groinn');
    expect(coverage).toMatchObject({
      ok: false,
      problem: { start: 10, end: 16, fixes: [{ text: 'groin' }, { text: '"groinn"' }] },
    });
  });
  it('writes what the body figure selects', () => {
    const write = (locations: string[], frontOnly = false) =>
      writeCoverage({ locations, frontOnly, backOnly: false });
    expect(write(['torso', 'arm_left', 'arm_right'])).toBe('torso and both arms');
    expect(write(['arm_right', 'arm_left'], true)).toBe('right arm and left arm, front only');
    expect(write([])).toBeNull();
  });
});

describe('containers', () => {
  it('never takes a capacity for weight that vanishes', () => {
    const problem = refusal('Holds: 32 lb');
    expect(problem?.fixes.map((fix) => fix.text)).toEqual([
      'other items',
      'other items, the first 32 lb weightless',
    ]);
    expect(refusal('Holds: up to 40 lbs of gear')?.fixes).toHaveLength(2);
    expect(read('Holds: other items')).toMatchObject({ isContainer: true, hideawayCapacityLbs: 0 });
    expect(read('Holds: the first 20 pounds weigh nothing').hideawayCapacityLbs).toBe(20);
  });
});

describe('magic', () => {
  it.each([
    ['7 energy, starts with 5', 7, 5],
    ['Holds up to 7 points of energy; starting with 5 energy.', 7, 5],
    ['holds 10 energy', 10, 10],
    ['holds up to 5 energy, starts empty', 5, 0],
  ])('reads the powerstone %s', (text, maxEnergy, currentEnergy) => {
    expect(read(`Powerstone: ${text}`).powerstoneData).toEqual({ maxEnergy, currentEnergy });
  });
  it.each(['5/7', 'holds 5, starts with 7', 'holds 0', 'big', 'holds 7 energy. Starts with 5.'])(
    'refuses the powerstone %s',
    (text) => {
      expect(refusal(`Powerstone: ${text}`)).not.toBeNull();
    },
  );
  it('reads a spell item', () => {
    expect(
      read('Casts: create fire at skill 16, costs 2 FP. Three times a day.').magicItemData,
    ).toEqual({
      spellName: 'Create Fire',
      spellSkillLevel: 16,
      mode: 'powered',
      energyCost: 2,
      notes: 'Three times a day.',
    });
    expect(read('Casts: "Home Brew" at skill 15, always on').magicItemData).toMatchObject({
      spellName: 'Home Brew',
      mode: 'continuous',
    });
  });
  it.each([
    'Firebal at skill 15',
    'Fireball',
    'Fireball at skill 50',
    'Fireball at skill 15, daily',
    'Fireball at skill 15.5',
  ])('refuses Casts: %s', (text) => {
    expect(refusal(`Casts: ${text}`)).not.toBeNull();
  });
});

describe('enchantments', () => {
  const refs = (...lines: string[]) =>
    read(...lines.map((line) => `Enchanted with: ${line}`)).enchantments as EnchantmentRef[];
  it('links the library entry and copies its rules', () => {
    const [fortify, stitch] = refs(
      'fortify +2, Power 17',
      "Warden's Stitch, Greater, Power 15. Red thread.",
    );
    expect(fortify).toMatchObject({
      spellName: 'Fortify',
      level: 2,
      spellLevel: 17,
      definitionId: '00000000-0000-4000-8000-000000000001',
      definitionRevision: 3,
      mechanics: { applicability: 'any', stackingPolicy: { kind: 'stack' } },
    });
    expect(stitch).toMatchObject({ spellName: "Warden's Stitch, Greater", notes: 'Red thread.' });
  });
  it('asks which book when several define it', () => {
    expect(refusal('Enchanted with: Deflect')?.fixes.map((fix) => fix.text)).toEqual([
      'Deflect (M)',
      'Deflect (OM)',
    ]);
    expect(refs('Deflect (OM)')[0]?.definitionId).toEndWith('4');
    expect(refs('Lighten')[0]?.definitionId).toEndWith('5');
    const other = item({ enchantments: refs('Lighten (OM), Power 15') });
    expect(printed(other, 'enchantments')).toEqual(['Lighten (OM), Power 15']);
  });
  it.each([
    'Fortify',
    'Fortify, level 9',
    'Fortfy, level 1',
    '"Homebrew"',
    'Unfinished',
    'Fortify +1, level 2',
    'Fortify, level 1, shiny',
  ])('refuses %s', (text) => {
    expect(refusal(`Enchanted with: ${text}`)).not.toBeNull();
  });
  it('keeps links and rules an edit does not mention', () => {
    const gone = {
      spellName: 'Vanished',
      definitionId: '00000000-0000-4000-8000-0000000000ff',
      definitionRevision: 1,
      mechanics: {
        applicability: 'any',
        effects: [],
        levels: [],
        stackingPolicy: { kind: 'stack' },
      },
      spellLevel: 15,
    };
    const stored = item({ enchantments: [gone, { spellName: 'Fortify', category: 'Fortify +3' }] });
    expect(printed(stored, 'enchantments')).toEqual([
      'Vanished, Power 15',
      '"Fortify", labelled "Fortify +3"',
    ]);
    const changed = readEntryDocument(
      'items',
      writeEntryDocument('items', stored, library).text.replace('Power 15', 'Power 18'),
      library,
      stored,
    );
    expect(changed.ok && changed.body.enchantments).toMatchObject([
      { ...gone, spellLevel: 18 },
      { spellName: 'Fortify', category: 'Fortify +3' },
    ]);
  });
  it('prints an old link that never chose a level', () => {
    const [ref] = refs('Fortify, level 1');
    const { level: _level, ...unlevelled } = ref as EnchantmentRef;
    const stored = item({ enchantments: [unlevelled] });
    expect(printed(stored, 'enchantments')).toEqual(['Fortify']);
  });
});

it('never reads a printed rule back as a different one', () => {
  const { int, pick, maybe, list } = choices(7);
  const word = () =>
    pick([
      'Broadsword',
      'Fireball',
      'Fortify',
      'Deflect',
      'reach 1',
      'and',
      'level 2',
      'Power 3',
      '. ',
      ', ',
      '"',
      '\\',
      ':',
      '(M)',
      'always on',
      'costing 2 energy',
      'at skill 9',
      'ST 10',
      'front only',
      'arm_left',
      'Damage as a bow',
      'Dr.',
      '-2',
      'left arm',
      '+1',
      '\n',
      ' ',
      'starts with 5',
      'é',
    ]);
  const text = (max: number) =>
    (list(4, word).join(pick(['', ' '])) || 'x').slice(0, max).trim() || 'x';
  const nullable = <T>(make: () => T) => pick([make, make, () => null, () => undefined])();
  const dr = () => int(0, 9);
  const mode = (index: number) => ({
    key: `k${index}`,
    name: text(40),
    ...(recorded({
      damage: maybe(() => pick(['sw+1 cut', 'thr imp', text(30)])),
      reach: maybe(() => pick(['1', 'C, 1', text(10)])),
      skill: maybe(() => text(40)),
      stRequired: maybe(() => int(0, 20)),
      strengthKind: maybe(() => pick(['ordinary', 'bow', 'crossbow', 'natural'])),
      ranged: maybe(() => ({ acc: int(0, 5), bulk: -int(0, 9) })),
    }) as object),
    notes: nullable(() => text(60)),
  });
  let writable = 0;
  for (let round = 0; round < 3000; round++) {
    const known = pick([1, 3, 4, 5, 6] as const);
    const parsed = libraryItemCreate.safeParse({
      name: 'Thing',
      cost: int(0, 5000000) / pick([1, 10, 100, 1e7]),
      weightLbs: int(0, 5000) / pick([1, 10, 1000]),
      defaultQuantity: pick([1, 1, 0, 20, 5000]),
      isContainer: pick([true, false]),
      hideawayCapacityLbs: pick([0, 0, 12.5]),
      weightReductionPercent: pick([0, 25]),
      isArmor: pick([true, false]),
      armor: nullable(() => ({
        dr: dr(),
        drCrushing: nullable(dr),
        typedDr: { cut: nullable(dr), pi: nullable(dr), pi_plus: nullable(dr), tox: nullable(dr) },
        locations: list(4, () => pick(['torso', 'arm_left', 'arm_right', 'eye', text(20)])),
        frontOnly: pick([true, false]),
        backOnly: pick([false, false, true]),
        flexible: pick([true, false]),
        concealable: maybe(() => pick([true, false])),
        db: nullable(() => int(0, 5)),
        notes: nullable(() => text(60)),
      })),
      weaponData: nullable(() => ({
        ...(pick([true, false])
          ? { modes: [mode(0), ...list(2, () => 1).map((_, index) => mode(index + 1))] }
          : {
              damage: maybe(() => text(20)),
              notes: nullable(() => text(40)),
              alternateModes: list(2, () => mode(9)),
            }),
        db: nullable(() => int(0, 4)),
        wieldedSide: nullable(() => pick(['left', 'right'])),
      })),
      powerstoneData: nullable(() => ({
        maxEnergy: int(5, 9),
        currentEnergy: int(0, 5),
        notes: nullable(() => text(60)),
      })),
      magicItemData: nullable(() => ({
        spellName: text(40),
        spellSkillLevel: int(0, 40),
        mode: pick(['powered', 'continuous']),
        energyCost: nullable(() => int(0, 99)),
        notes: nullable(() => text(60)),
      })),
      enchantments: list(2, () => ({
        spellName: text(40),
        ...(pick([true, false])
          ? {
              definitionId: `00000000-0000-4000-8000-00000000000${known}`,
              spellName: { 1: 'Fortify', 3: 'Deflect', 4: 'Deflect', 5: 'Lighten', 6: 'Lighten' }[
                known
              ],
            }
          : {}),
        level: nullable(() => int(1, 5)),
        spellLevel: nullable(() => int(0, 40)),
        category: nullable(() => text(30)),
        notes: nullable(() => text(60)),
      })),
    });
    if (!parsed.success) continue;
    const stored = parsed.data as EntryFields;
    const { text: lines, unwritable } = writeEntry('items', stored, library);
    const untouched = readEntry('items', lines, library, stored);
    expect(untouched).toEqual({ ok: true, body: stored });
    for (const line of ENTRY_LINES.items) {
      if (unwritable.includes(line.id)) continue;
      const rules = line.rules(stored, library);
      for (const rule of rules) {
        writable++;
        const printedText = line.write(rule, library) ?? '';
        // A space typed after the line forces it to be read again over the stored rule.
        const again = line.read(`${printedText} `, library, rule);
        if (!again.ok || !sameRule(recorded(again.value), recorded(rule)))
          throw new Error(JSON.stringify({ id: line.id, printedText, rule, again }, null, 1));
      }
    }
  }
  expect(writable).toBeGreaterThan(9000);
});
