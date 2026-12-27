import { describe, expect, it } from 'bun:test';
import { LIBRARY_SECTIONS, type LibrarySectionKey } from '../../schemas/campaignLibrary.ts';
import { parseDamageSpec } from '../damageParse.ts';
import { parseParryString } from '../defenseCalc.ts';
import { parseSpellDurationText } from '../effectDuration.ts';
import { type Breakdown, type Clause, type Row, breakdownText } from './clauses.ts';
import type { EntryContext, EntryFields, EntryLine } from './contract.ts';
import { exampleLibrary, libraryOf } from './lineTests.ts';
import { markLine } from './markLine.ts';
import { ENTRY_LINES } from './sections.ts';

const lineOf = (section: LibrarySectionKey, id: string): EntryLine => {
  const line = ENTRY_LINES[section].find((item) => item.id === id);
  if (!line) throw new Error(`${section} has no ${id}`);
  return line;
};
interface Place {
  readonly context?: EntryContext;
  readonly entry?: EntryFields;
  readonly stored?: unknown;
}
const clausesOf = (
  section: LibrarySectionKey,
  id: string,
  text: string,
  { context = exampleLibrary, entry = { name: 'Surgery' }, stored }: Place = {},
) => markLine(lineOf(section, id), text, { context, section, entry }, stored);
/** The text with ⟦rules⟧ and ⟪problems⟫ bracketed. */
function drawn(text: string, clauses: readonly Clause[]) {
  let shown = '';
  let at = 0;
  for (const { start, end, problem } of clauses) {
    expect(start).toBeGreaterThanOrEqual(at);
    shown += text.slice(at, start);
    shown += problem ? `⟪${text.slice(start, end)}⟫` : `⟦${text.slice(start, end)}⟧`;
    at = end;
  }
  return shown + text.slice(at);
}
const unmarked = (text: string) => text.replace(/[⟦⟧⟪⟫]/g, '');
const marked = (section: LibrarySectionKey, id: string, text: string, place?: Place) =>
  drawn(text, clausesOf(section, id, text, place));

/** "(Parry defense) [+1 bonus] <mounted when>", rows on lines of their own. */
function shape({ rows, shown }: Breakdown): string {
  const say = (row: Row): string =>
    [
      row.join,
      row.group
        ? `{${row.group.map(say).join(' ')}}`
        : row.parts
            ?.map((part) => {
              if (part.is === 'word') return part.text;
              const text = `${part.items.map((item) => item.text).join('|')} ${part.caption}`;
              return { what: `(${text})`, amount: `[${text}]`, when: `<${text}>` }[part.is];
            })
            .join(' '),
    ]
      .filter(Boolean)
      .join(' ');
  return [rows.map(say).join(' / '), ...(shown.length ? [`shown: ${shown.join(', ')}`] : [])].join(
    ' — ',
  );
}
const parts = (section: LibrarySectionKey, id: string, text: string, place?: Place) =>
  clausesOf(section, id, text, place).map(({ breakdown, problem }) =>
    problem ? `! ${problem.message}` : breakdown ? shape(breakdown) : '',
  );

// ------------------------------------------------------------------ classes

/** Lines in which nothing changes a character, whatever they say. */
const PLAIN = new Set([
  ...LIBRARY_SECTIONS.flatMap((section) =>
    ['source', 'edition', 'access'].map((id) => `${section}.${id}`),
  ),
  ...['abbreviation', 'bookEdition', 'priority'].map((id) => `sources.${id}`),
  ...['category', 'advice', 'tags'].map((id) => `modifiers.${id}`),
  ...['features', 'tags'].map((id) => `races.${id}`),
  'skills.prerequisiteText',
  ...['college', 'class', 'resistedBy', 'castingTime', 'prerequisites'].map((id) => `spells.${id}`),
  ...['category', 'armorNotes', 'techLevel', 'superscience', 'legalityClass'].map(
    (id) => `items.${id}`,
  ),
  'techniques.prerequisites',
  'maneuvers.eligibility',
  'maneuvers.procedure',
  ...['skills', 'techniques', 'perks'].map((id) => `styles.${id}`),
  'enchantments.tags',
  'activeEffects.tags',
  'buildTemplates.points',
  'buildTemplates.tags',
]);

describe('every kind of line', () => {
  for (const section of LIBRARY_SECTIONS)
    for (const line of ENTRY_LINES[section])
      it(`${section} ${line.label} finds its clauses or says why it is plain`, () => {
        const plain = PLAIN.has(`${section}.${line.id}`);
        if (typeof line.marks === 'function') expect(plain).toBe(false);
        else {
          expect(line.marks.plain.trim().length).toBeGreaterThan(10);
          expect(plain).toBe(true);
        }
        for (const { text } of line.examples) {
          const clauses = clausesOf(section, line.id, text);
          expect(clauses.filter(({ problem }) => problem)).toEqual([]);
          if (section === 'races' && text === 'SM +1') expect(clauses).toEqual([]);
          else expect(clauses.length > 0).toBe(!plain);
        }
      });
});

describe('what counts as a rule', () => {
  it.each<[LibrarySectionKey, string, string]>([
    ['races', 'attributes', '⟦ST +2⟧, ⟦IQ −1⟧, SM +1'],
    ['skills', 'action', 'Look around: takes 1 minute; success: something turns up.'],
    ['skills', 'action', 'Look around: roll as described; success: something turns up.'],
    ['skills', 'action', '⟦Look around: roll the skill⟧; ⟦success:⟧ something turns up.'],
    ['spells', 'duration', '⟦5 minutes⟧ or until broken'],
    ['spells', 'duration', 'Permanent'],
    ['spells', 'duration', '1 day'],
    ['spells', 'duration', '10-⟦15 minutes⟧'],
    ['modifiers', 'advice', '+1 to Parry'],
    ['items', 'armorNotes', '+1 to Parry'],
    ['styles', 'skills', 'Karate, ⟪Karrate⟫'],
    ['skills', 'specialtyDefaults', 'Bank: not recorded'],
  ])('%s %s: %s', (section, id, text) => {
    expect(marked(section, id, unmarked(text))).toBe(text);
  });
  it('agrees with the tracker about a duration', () => {
    expect(parts('spells', 'duration', '10-15 minutes')).toEqual(['[15 minutes lasts]']);
    expect(parseSpellDurationText('10-15 minutes')).toEqual({ unit: 'minutes', amount: 15 });
  });
});

// ------------------------------------------------------------ clause ranges

describe('where a clause starts and ends', () => {
  it.each<[LibrarySectionKey, string, string]>([
    ['traits', 'gives', '⟦+1 to Dodge, Parry and Block when mounted⟧; ⟦+2 DR on the skull⟧'],
    ['traits', 'gives', '⟦+1 to ST⟧ and ⟦+1 to HT⟧'],
    ['traits', 'gives', 'Gives ⟦+1 to DX⟧.'],
    ['traits', 'gives', '⟦+1 to DX when "tired, cold; or wet and +2 to go."⟧, ⟦DR 2⟧'],
    ['enchantments', 'gives', '⟦25% lighter⟧; ⟦armor divisor (2)⟧'],
    ['enchantments', 'level', '⟦2 (Greater) gives +2 damage⟧'],
    ['skills', 'defaults', '⟦IQ−5⟧ or ⟦Naturalist (same)−3⟧'],
    ['skills', 'defaults', '⟦First Aid-12⟧, ⟦Physician –5⟧.'],
    ['skills', 'defaults', '⟦First\u00a0Aid−12⟧，  ⟦Physician−5⟧'.replace('\u00a0', ' ')],
    ['skills', 'defaults', '⟦None⟧'],
    ['skills', 'defaults', '⟦"Fog, Song: and or (x)."−3⟧, ⟦IQ−5⟧'],
    ['skills', 'specialtyDefaults', '⟦Bank: Perception−5 or Naturalist−3⟧'],
    ['skills', 'prerequisites', '⟦(First Aid or Physician) and TL 6+⟧'],
    ['skills', 'prerequisites', '⟦(Karate and (IQ 12+ or Magery 1+)) or GM permission "x"⟧'],
    [
      'skills',
      'when',
      '⟦the target is moving: −1 to the roll when the distance is 0 to 5, −3 when it is 6 or more⟧',
    ],
    [
      'skills',
      'action',
      '⟦Bandage a wound: takes 1 minute; costs 2 bandages; roll the skill at −2⟧; ⟦success by 5 or more, healing 2:⟧ The bleeding stops, with +1 to hit. ⟦Failure:⟧ No help.',
    ],
    [
      'skills',
      'benefit',
      '⟦Practiced herbalist: at attribute+2 or better; gives +1 to Naturalist⟧',
    ],
    [
      'items',
      'attacks',
      '⟦Swing: sw+1 cut, reach 1, parry 0, ST 10, Broadsword⟧. Needs room, +1 to hit.',
    ],
    ['items', 'attacks', '⟦Shot: thr+2 imp, Acc 3. Damage as a bow⟧. Loud.'],
    ['items', 'dr', '⟦3⟧, ⟦4 against cutting⟧, ⟦1 against crushing⟧'],
    ['items', 'dr', '⟦4⟧ (⟦2 vs. crushing⟧)'],
    ['items', 'dr', '⟦3⟧, ⟦4 against cutting and impaling⟧ and ⟦1 against crushing⟧.'],
    ['items', 'covers', '⟦torso, groin and both arms, front only⟧'],
    ['items', 'armor', '⟦flexible⟧, ⟦Defense Bonus 1⟧'],
    ['items', 'enchantments', '⟦Puissance, level 2, Power 17⟧. Found in the barrow.'],
    ['items', 'casts', '⟦Fireball at skill 16, costing 2 energy⟧. Hot.'],
    ['traits', 'options', '⟦Tough Skin ×0.5⟧: Protects only against cutting, and piercing.'],
    ['traits', 'options', '⟦Extraordinary Luck +15 points⟧, ⟦Ridiculous Luck +45 points⟧'],
    ['traits', 'limitation', '⟦Resist on 12, +0%, group self-control⟧'],
    ['modifiers', 'cost', '⟦Hearing −10%, Vision −20%⟧'],
    ['modifiers', 'applies', '⟦perks⟧, ⟦traits tagged beacon⟧'],
    ['modifiers', 'applies', '⟦advantages⟧ and ⟦perks⟧'],
    ['traits', 'tags', '⟦exotic⟧,  ⟦mental⟧'],
    ['skills', 'groups', '⟦Melee Weapon⟧, ⟦Swords⟧'],
    ['skills', 'specialties', '⟦choose Arctic, Desert, or Jungle, usually Desert⟧'],
    ['races', 'traits', '⟦Shoal Breath 2 [4]⟧: Holds breath twice as long.'],
    ['races', 'traits', '⟦Keen Balance [15]⟧\nGives ⟦+1 to DX⟧; ⟦+1 to Dodge⟧.'],
    ['races', 'compatible', '⟦Elf⟧, ⟦Human⟧'],
    [
      'races',
      'variants',
      '⟦High Elf, 40 points⟧\n  ⟦As Elf⟧, ⟦without Night Vision⟧. ⟦Adds IQ +1, Magery 0 [5]⟧.\n\nDescription: +1 to Parry\nFeature: Tall.\n⟦Magery gives +1 to IQ and +1 to Will⟧\nGives ⟦+1 to ST⟧; ⟦+1 to HT⟧',
    ],
  ])('%s %s: %s', (section, id, text) => {
    expect(marked(section, id, unmarked(text))).toBe(text);
  });
  it('keeps a library name with a comma or "or" in it whole', () => {
    const context = libraryOf({ skills: [{ name: 'Song, Fog or Sea' }, { name: 'Karate' }] });
    expect(marked('skills', 'defaults', 'Song, Fog or Sea−3 or Karate−2', { context })).toBe(
      '⟦Song, Fog or Sea−3⟧ or ⟦Karate−2⟧',
    );
  });
});

// --------------------------------------------------------------- breakdowns

describe('what a rule breaks down into', () => {
  it.each<[LibrarySectionKey, string, string, string[]]>([
    ['traits', 'gives', '+1 to parry', ['(Parry defense) [+1 bonus]']],
    [
      'traits',
      'gives',
      '+1 to Dodge, Parry and Block',
      ['(Dodge|Parry|Block defenses) [+1 bonus]'],
    ],
    ['traits', 'gives', '+1 to Thaumatology per level', ['(Thaumatology skill) [+1 each level]']],
    [
      'skills',
      'gives',
      '+1 to Thaumatology per level',
      ['(Thaumatology skill) [+1 bonus] — shown: per level'],
    ],
    [
      'traits',
      'gives',
      '+1 to hit on attacks using the Broadsword skill',
      ['(To hit attack) [+1 bonus] <Broadsword using>'],
    ],
    [
      'traits',
      'gives',
      '+2 DR on the skull when facing the undead',
      ['(DR armor) [+2 bonus] <Skull on> <facing the undead when>'],
    ],
    ['enchantments', 'gives', '+2 fire damage', ['(Damage attack) [+2 bonus] — shown: fire']],
    ['enchantments', 'gives', '25% lighter', ['(Weight item) [25% lighter]']],
    [
      'enchantments',
      'level',
      '2 (Greater) gives +2 damage',
      ['(Damage attack) [+2 bonus] <2 level> — shown: Greater'],
    ],
    ['enchantments', 'fits', 'weapons', ['<weapons fits>']],
    ['traits', 'kind', 'Disadvantage', ['(Disadvantage type)']],
    ['traits', 'cost', '5 points + 10/level', ['[5 points] + [10 each level]']],
    ['traits', 'cost', '2/level, up to level 4', ['[2 each level] <level 4 up to>']],
    ['traits', 'options', 'Tough Skin ×0.5', ['(Tough Skin option) [×0.5 cost]']],
    [
      'traits',
      'limitation',
      'Resist on 12, +0%, group self-control',
      ['(Resist on 12 modifier) [+0% cost] <self-control one of>'],
    ],
    ['modifiers', 'cost', '−5% per level, up to level 4', ['[−5% each level] <1 to 4 levels>']],
    [
      'modifiers',
      'cost',
      'Hearing −10%, Vision −20%',
      ['(Hearing choice) [−10% cost] / (Vision choice) [−20% cost]'],
    ],
    ['modifiers', 'applies', 'traits tagged beacon', ['(beacon traits tagged)']],
    ['modifiers', 'group', 'range', ['<range one of>']],
    ['skills', 'rating', 'IQ/Very Hard', ['(IQ attribute) [Very Hard difficulty]']],
    ['skills', 'techLevel', 'chosen when learned', ['(Tech level skill) <when learned chosen>']],
    [
      'skills',
      'specialties',
      'choose Arctic, Desert, or Jungle, usually Desert',
      ['(Arctic|Desert|Jungle choose one) <Desert usually>'],
    ],
    [
      'skills',
      'defaults',
      'Naturalist (same)−3',
      ['(Naturalist skill) [−3 penalty] <the same specialty>'],
    ],
    [
      'skills',
      'specialtyDefaults',
      'Bank: Perception−5 or Naturalist−3',
      [
        '<Bank specialty> / (Perception attribute) [−5 penalty] / or (Naturalist skill) [−3 penalty]',
      ],
    ],
    [
      'skills',
      'prerequisites',
      '(First Aid or Physician) and TL 6+',
      ['{(First Aid skill) or (Physician skill)} / and (Tech level skill) [6+ TL]'],
    ],
    [
      'skills',
      'prerequisites',
      '((Karate or 1 point in First Aid) and Magery 1+) or IQ 12+',
      [
        '{{(Karate skill) or (First Aid skill) [1+ points]} and (Magery trait) [1+ level]} / or (IQ attribute) [12+ level]',
      ],
    ],
    [
      'skills',
      'when',
      'the light is poor: −1 to −5 to the roll, only the lowest of the visibility modifiers counts',
      [
        '(Surgery roll) [−1 to −5 penalty] <the light is poor when> <visibility only the lowest of>',
      ],
    ],
    [
      'skills',
      'when',
      'the lens is cracked: −2 to damage',
      ['(Damage changes) [−2 penalty] <the lens is cracked when>'],
    ],
    [
      'skills',
      'action',
      'Bandage a wound: takes 1 minute; costs 2 bandages; roll the skill at −2; success by 5 or more, healing 2: Better.',
      Array(2).fill(
        '(Surgery roll) [−2 penalty] / <success by 5 or more on> [2 healing] — shown: 1 minute, 2 bandages',
      ),
    ],
    [
      'skills',
      'benefit',
      'Practiced herbalist: at attribute+2 or better; gives +1 to Naturalist',
      ['(Naturalist skill) [+1 bonus] <attribute+2 needs> — shown: “Practiced herbalist”'],
    ],
    ['techniques', 'defaults', 'Karate−2', ['(Karate skill) [−2 starts at]']],
    ['techniques', 'limit', 'Karate+4', ['(Karate skill) [+4 at most]']],
    ['spells', 'cost', '1 to cast, 1 to maintain', ['[1 to cast] [1 to maintain]']],
    ['spells', 'duration', '1 minute', ['[1 minute lasts]']],
    ['items', 'cost', '$285', ['[$285 cost]']],
    [
      'items',
      'attacks',
      'Swing: sw+1 cut, reach 1, parry 0, ST 10, Broadsword',
      ['(Broadsword skill) [sw+1 cut damage] [0 parry] <ST 10 needs> — shown: reach 1'],
    ],
    [
      'items',
      'shield',
      'Defense Bonus 1, held in the left hand',
      ['(Dodge|Parry|Block defenses) [+1 bonus] <left hand>'],
    ],
    [
      'items',
      'dr',
      '3, 4 against cutting',
      ['(DR armor) [3 stops]', '(DR armor) [4 instead of 3] <cutting against>'],
    ],
    ['items', 'covers', 'torso, front only', ['(Torso covered) <front only side>']],
    ['items', 'armor', 'flexible', ['(Armor item) <other armor under>']],
    [
      'items',
      'container',
      'other items, the first 20 lb weightless',
      ['(Other items holds) [20 lb weightless]'],
    ],
    [
      'items',
      'powerstone',
      'holds up to 7 energy, starts with 5',
      ['(Energy powerstone) [7 holds] [5 starts with]'],
    ],
    [
      'items',
      'casts',
      'Fireball at skill 16, costing 2 energy',
      ['(Fireball spell) [16 skill] [2 energy]'],
    ],
    [
      'items',
      'enchantments',
      'Puissance, level 2, Power 17',
      ['(Puissance enchantment) [2 level] [17 Power]'],
    ],
    [
      'enchantments',
      'repeats',
      'ward enchantments, only the highest bonus counts',
      ['(ward enchantments) <the highest counts>'],
    ],
    ['activeEffects', 'lasts', '6 rounds', ['[6 rounds lasts]']],
    [
      'activeEffects',
      'grants',
      'ability: Walk on Water, within 10 yards when at sea',
      ['(Walk on Water ability) <at sea when> — shown: 10 yards'],
    ],
    ['languages', 'form', 'Sign language', ['(Sign language type) <no written form has>']],
    ['races', 'points', '24 points', ['[24 points]']],
    ['races', 'attributes', 'Basic Speed +0.25', ['(Basic Speed attribute) [+0.25 bonus]']],
    ['races', 'traits', 'Night Vision 3 [3]', ['(Night Vision trait) [3 level] — shown: 3 points']],
    [
      'races',
      'skills',
      'Broadsword (DX/Average) [2]',
      ['(Broadsword skill) [2 points] <DX/Average rated>'],
    ],
    ['races', 'removes', 'Night Vision', ['(Night Vision trait removed)']],
    [
      'races',
      'variants',
      'High Elf, 40 points\nAs Elf, without Night Vision. Adds IQ +1, Magery 0 [5].',
      [
        '(High Elf variant) [40 points]',
        '(Elf race)',
        '(Night Vision removed)',
        '(IQ attribute) [+1 bonus] / (Magery trait) [0 level] — shown: 5 points',
      ],
    ],
    ['races', 'forms', 'Wolf, 5 points\nAs Elf', ['(Wolf form) — shown: 5 points', '(Elf race)']],
  ])('%s %s: %s', (section, id, text, expected) => {
    expect(parts(section, id, text)).toEqual(expected);
  });

  it('links names and says who uses a tag or group', () => {
    const context = libraryOf({
      skills: [
        { name: 'Karate' },
        { name: 'Judo', defaults: [{ kind: 'skill_group', group: 'Unarmed', modifier: -3 }] },
      ],
      modifiers: [{ name: 'Beamed', applicability: { traitTags: ['beacon'] } }],
    });
    expect(parts('skills', 'groups', 'Unarmed, Other', { context })).toEqual([
      '(Unarmed group) (Judo used by)',
      '(Other group)',
    ]);
    expect(parts('traits', 'tags', 'beacon', { context })).toEqual([
      '(beacon tag) (Beamed used by)',
    ]);
    const [clause] = clausesOf('skills', 'defaults', 'Karate−2', { context });
    const [part] = clause?.breakdown?.rows[0]?.parts ?? [];
    expect(part?.is === 'what' && part.items[0]?.link).toEqual({
      section: 'skills',
      name: 'Karate',
    });
  });
  it('prints a stored default with a condition from the stored rule', () => {
    const stored = [
      {
        kind: 'skill',
        name: 'Karate',
        modifier: -2,
        conditions: [{ kind: 'task', task: 'kicks' }],
      },
      { kind: 'attribute', attribute: 'DX', modifier: -5 },
    ];
    const text = lineOf('skills', 'defaults').write(stored, exampleLibrary) ?? '';
    expect(marked('skills', 'defaults', text, { stored })).toBe(
      '⟦"Karate"−2 for "kicks"⟧ or ⟦DX−5⟧',
    );
    expect(marked('skills', 'defaults', text.replace('DX−5', 'DX−4'), { stored })).toBe(
      '⟦"Karate"−2 for "kicks"⟧ or ⟦DX−4⟧',
    );
    expect(parts('skills', 'defaults', text, { stored })[0]).toBe(
      '(Karate skill) [−2 penalty] <kicks for>',
    );
  });
  it('never prints a code, key or missing value', () => {
    for (const section of LIBRARY_SECTIONS)
      for (const line of ENTRY_LINES[section])
        for (const { text } of line.examples)
          for (const { breakdown } of clausesOf(section, line.id, text))
            expect(breakdown ? breakdownText(breakdown) : '').not.toMatch(
              /undefined|null|NaN|\[object|\w_\w|: [.,]/,
            );
  });
});

// ------------------------------------------------------------------- states

describe('text that is not understood', () => {
  const faults = (section: LibrarySectionKey, id: string, text: string) =>
    clausesOf(section, id, text).flatMap(({ problem }) =>
      problem ? [text.slice(problem.start, problem.end)] : [],
    );
  it('marks each wrong clause and leaves the others', () => {
    const text = '+1 to Parry; +2 to Flurb; +1 to Dodge; +1 to Blarg';
    expect(marked('traits', 'gives', text)).toBe(
      '⟦+1 to Parry⟧; ⟪+2 to Flurb⟫; ⟦+1 to Dodge⟧; ⟪+1 to Blarg⟫',
    );
    expect(faults('traits', 'gives', text)).toEqual(['Flurb', 'Blarg']);
  });
  it.each<[LibrarySectionKey, string, string]>([
    ['traits', 'gives', '⟦+1 to Parry⟧; ⟪+2 to "Flurb; +1 to Dodge⟫'],
    ['traits', 'gives', '⟦+1 to Parry⟧; ⟪+2 to Karate (Fast; +1 to Dodge⟫'],
    ['traits', 'gives', '⟪+1 to ST and +1 to HT when angry⟫'],
    ['skills', 'defaults', '⟦First Aid−12⟧, ⟪Phisician−5⟫, ⟦IQ−5⟧'],
    ['skills', 'defaults', '⟦First Aid−12⟧⟪,⟫'],
    ['skills', 'when', '⟪the lens is cracked: −2⟫'],
    ['skills', 'action', '⟪Heal: roll Flurb⟫; ⟦success:⟧ Better.'],
    ['skills', 'action', '⟦Heal: roll the skill⟧; ⟪success by lots:⟫ Better; ⟦failure:⟧ Worse.'],
    ['items', 'dr', '⟦3⟧, ⟪4 against flurb⟫, ⟦1 against crushing⟧'],
    ['items', 'attacks', '⟪Swing: sw+1 cut, reach far⟫. Needs room.'],
    ['traits', 'options', '⟦Tough Skin ×0.5⟧, ⟪Weak⟫'],
    ['modifiers', 'applies', '⟦perks⟧, ⟪Flurb⟫, ⟦Magery⟧'],
    ['races', 'removes', '⟪;⟫ ⟦Night Vision⟧'],
    ['races', 'compatible', '⟪,⟫ ⟦Elf⟧'],
    ['skills', 'specialties', '⟪, choose Arctic⟫'],
    ['races', 'attributes', '⟦ST +2⟧, ⟪Charm +1⟫, ⟦HT +1⟧'],
    ['races', 'traits', '⟦Night Vision 3 [3]⟧, ⟪Fur⟫'],
    [
      'races',
      'variants',
      '⟦High Elf, 40 points⟧\n⟦As Elf⟧, ⟪but Fur⟫. ⟦Adds IQ +1⟧.\nGives ⟪+1 to Flurb⟫; ⟦+1 to ST⟧',
    ],
  ])('%s %s: %s', (section, id, text) => {
    expect(marked(section, id, unmarked(text))).toBe(text);
  });
  it('refuses a line exactly when one of its clauses has a problem', () => {
    const tails = ['', ',', ' and', ' "', ' (', '; +1', ' flurb', ', IQ−5', ': x', '. Note.'];
    for (const section of LIBRARY_SECTIONS)
      for (const line of ENTRY_LINES[section])
        for (const example of line.examples)
          for (const tail of tails) {
            const text = example.text + tail;
            const { ok } = line.read(text, exampleLibrary, undefined);
            const clauses = clausesOf(section, line.id, text);
            expect({ text, line: line.id, ok }).toEqual({
              text,
              line: line.id,
              ok: !clauses.some(({ problem }) => problem),
            });
          }
  });
  it('never points outside the text, whatever it starts or ends with', () => {
    for (const section of LIBRARY_SECTIONS)
      for (const line of ENTRY_LINES[section])
        for (const example of line.examples)
          for (const head of [';', ', ', ' ;', 'and ', ': ', '. '])
            for (const text of [head + example.text, `${example.text}${head}`, head]) {
              const read = line.read(text, exampleLibrary, undefined);
              const faults = clausesOf(section, line.id, text).flatMap(
                ({ start, end, problem }) => [{ start, end }, ...(problem ? [problem] : [])],
              );
              for (const { start, end } of [...faults, ...(read.ok ? [] : [read.problem])])
                expect({
                  text,
                  line: line.id,
                  start,
                  end,
                  inside: start >= 0 && start <= end && end <= text.length,
                }).toEqual({ text, line: line.id, start, end, inside: true });
            }
  });
  it('stops after so many mistakes, and the rest stays plain', () => {
    const wrong = Array(60).fill('Flurb');
    const clauses = clausesOf('modifiers', 'applies', ['perks', ...wrong, 'quirks'].join(', '));
    expect(clauses.filter(({ problem }) => problem)).toHaveLength(50);
    expect(clauses.filter(({ breakdown }) => breakdown)).toHaveLength(1);
  });
  it('reads a library’s traits once, however much is written about them', () => {
    let names = 0;
    const traits = Array.from({ length: 300 }, (_, at) => ({
      get name() {
        names++;
        return `Trait ${at}`;
      },
      kind: 'advantage',
    }));
    const context = libraryOf({ traits });
    const text = 'Trait 1, Trait 2, Trait 3 and Trait 4';
    const read = lineOf('modifiers', 'applies').read(text, context, undefined);
    if (!read.ok) throw new Error(read.problem.message);
    const once = names;
    for (const more of ['', ', perks', ', 1, 1, 1'])
      clausesOf('modifiers', 'applies', text + more, { context, stored: read.value });
    expect(names).toBe(once);
  });
  it('knows a trait that a batch of entries adds while it is being read', () => {
    let traits: readonly EntryFields[] = [{ name: 'Sea Legs', kind: 'advantage' }];
    const context: EntryContext = { ...libraryOf({ traits }), entries: () => traits };
    expect(marked('modifiers', 'applies', 'Deck Legs', { context })).toBe('⟪Deck Legs⟫');
    traits = [...traits, { name: 'Deck Legs', kind: 'advantage' }];
    expect(marked('modifiers', 'applies', 'Deck Legs', { context })).toBe('⟦Deck Legs⟧');
  });
  it('keeps a quoted name the library lacks as a rule', () => {
    expect(marked('traits', 'gives', '+1 to "Fog Singing"')).toBe('⟦+1 to "Fog Singing"⟧');
  });
});

// ------------------------------------------- only what the sheet really uses

describe('marks the sheet would honor', () => {
  it('stores a plain hyphen for any minus sign and prints a real one', () => {
    const line = lineOf('items', 'attacks');
    const read = line.read('Swing: sw−1 cut, parry −1U, Broadsword', exampleLibrary, undefined);
    if (!read.ok) throw new Error(read.problem.message);
    expect(read.value).toMatchObject({ damage: 'sw-1 cut', parry: '-1U' });
    expect(line.write(read.value, exampleLibrary)).toBe('Swing: sw−1 cut, parry −1U, Broadsword');
  });
  it('still reads what was stored with a real minus sign', () => {
    expect(parseParryString('−1')).toMatchObject({ kind: 'parry', mod: -1 });
    expect(parseDamageSpec('sw−1 cut')).toMatchObject([{ base: 'sw', adds: -1, type: 'cut' }]);
    expect(parseDamageSpec('2d−1 pi-')).toMatchObject([{ base: { dice: 2, adds: -1 } }]);
    const stored = { key: 'swing', name: 'Swing', damage: 'sw−1 cut', parry: '−1' };
    expect(lineOf('items', 'attacks').write(stored, exampleLibrary)).toBe(
      'Swing: sw−1 cut, parry −1',
    );
  });
  it('shows ammo weight without treating it as a roll or a requirement', () => {
    expect(parts('items', 'attacks', 'Pulse: 1d burn, Ammo weight 0.4 lb per pack')).toEqual([
      '(Pulse attack) [1d burn damage] — shown: Ammo weight 0.4 lb per pack',
    ]);
  });
  it('lists a parry or damage the sheet cannot read as shown only', () => {
    expect(parts('items', 'attacks', 'Swing: spec, parry 0UF, Broadsword')).toEqual([
      '(Broadsword skill) — shown: damage spec, parry 0UF',
    ]);
  });
  it('marks a skill level that waits for the player, who can now answer', () => {
    const text = 'the light is poor: −2 to the skill level';
    expect(marked('skills', 'when', text)).toBe(`⟦${text}⟧`);
    expect(parts('skills', 'when', text)).toEqual([
      '(Surgery level) [−2 penalty] <the light is poor when>',
    ]);
  });
  it('says what Power an enchantment needs while it has too little', () => {
    const known = exampleLibrary.entries('enchantments').map((entry) => ({
      ...entry,
      effects: [{ target: 'weapon_damage', value: 2 }],
    }));
    const context: EntryContext = {
      ...exampleLibrary,
      entries: (section) => (section === 'enchantments' ? known : exampleLibrary.entries(section)),
    };
    const at = (power: number) =>
      parts('items', 'enchantments', `Puissance, level 2, Power ${power}`, { context });
    expect(at(12)).toEqual([
      '(Puissance enchantment) [2 level] [12 Power] <Power 15+ needs> — shown: Damage +2',
    ]);
    expect(at(15)).toEqual([
      '(Puissance enchantment) [2 level] [15 Power] / (Damage attack) [+2 bonus]',
    ]);
  });
  it('lists an amount of time as shown only', () => {
    expect(parts('skills', 'when', 'hurried: −2 to the time')).toEqual([
      '(Time changes) [−2 penalty] <hurried when> — shown: −2',
    ]);
  });
});
