import type { RaceOption, RacialSkill, RacialTrait } from '../../../schemas/race.ts';
import { canonicalLibraryKey } from '../../libraryIdentity.ts';
import { type RuleRead, similarNames } from '../../ruleText.ts';
import { cutBonuses } from '../bonusParts.ts';
import { amount, byClause, clauseOf, cutAt, explain, oneClause, what } from '../clauses.ts';
import { LEAVE_OUT, extraSeparator, refused, saysNothing, understood } from '../common.ts';
import type { EntryContext, EntryFields, EntryLine } from '../contract.ts';
import { readGives, writeGives } from '../effects.ts';
import { choiceLine, exactLine, quoted } from '../exactLine.ts';
import { grouped, headAndNote, noteFrom, withNote } from '../traitOptions.ts';
import {
  type Piece,
  fold,
  fromOneRow,
  insideQuotes,
  numeric,
  onOneRow,
  pieces,
  plain,
  plainQuotes,
} from '../words.ts';
import { attributeParts, bonusesOf, skillParts, toldAs, traitParts } from './marks.ts';
import {
  AXES,
  type AttributePart,
  ITEM_SEPARATOR,
  attributeText,
  readAttribute,
  readSkill,
  readTrait,
  skillPart,
  skillText,
  traitPart,
  traitText,
} from './parts.ts';
import { labelOf, profileOf, unusedKey } from './profile.ts';

export const DESCRIPTION_MAX = 4000;

const typeLine = choiceLine<'race' | 'lens'>({
  id: 'kind',
  label: 'Type',
  field: 'kind',
  required: 'Race',
  choices: [
    ['race', 'Race'],
    ['lens', 'Lens'],
  ],
  examples: [
    { text: 'Race', means: 'A character belongs to one race.' },
    { text: 'Lens', means: 'Added on top of a race, such as a curse or a culture.' },
  ],
  caption: 'type',
});

export const pointsText = (points: number) =>
  `${plain(points)} ${Math.abs(points) === 1 ? 'point' : 'points'}`;
export const POINTS = /^([+−–-]?\s*\d+)(?:\s*(?:points?|pts?))?$/i;
const pointsLine = exactLine<number>({
  id: 'points',
  label: 'Points',
  owns: ['points'],
  required: '0 points',
  examples: [
    { text: '24 points', means: 'What the whole race costs, as the book prints it.' },
    { text: '−10 points', means: 'A race can also give points back.' },
  ],
  marks: oneClause((points) => explain([[amount(plain(points), 'points')]])),
  rules: (entry) => [Number(entry.points ?? 0)],
  forms: (points) => [pointsText(points)],
  read: (text) => {
    const found = POINTS.exec(
      text
        .trim()
        .replace(/^\[(.*)\]$/, '$1')
        .replace(/[\s.]+$/, ''),
    );
    const points = numeric(found?.[1] ?? '') || 0;
    return found && points >= -5000 && points <= 10_000
      ? understood(points)
      : refused(text, 'Write a cost from −5000 to 10000, such as “24 points”.');
  },
  fields: ([points]) => ({ points }),
});

type Modifiers = RaceOption['attributeModifiers'];
const attributesLine = exactLine<Modifiers>({
  id: 'attributes',
  label: 'Attributes',
  owns: ['attributeModifiers'],
  examples: [
    { text: 'ST +2, IQ −1, Basic Speed +0.25', means: 'Added to what the player buys.' },
    { text: 'SM +1', means: 'One size larger than a human.' },
  ],
  marks: byClause(
    ({ text }) => cutAt(text, ITEM_SEPARATOR),
    (modifiers) =>
      toldAs(
        AXES.map(([axis]) =>
          modifiers[axis] === undefined ? null : attributeParts({ axis, value: modifiers[axis] }),
        ),
      ),
  ),
  rules: (entry) => {
    const { attributeModifiers } = profileOf(entry);
    return Object.keys(attributeModifiers).length ? [attributeModifiers] : [];
  },
  forms: (modifiers) => [
    AXES.flatMap(([axis]) => {
      const value = modifiers[axis];
      return value === undefined ? [] : [attributeText(axis, value)];
    }).join(', '),
  ],
  read: (text) => {
    const modifiers: Modifiers = {};
    for (const part of pieces(text.replace(/[\s.]+$/, ''), ITEM_SEPARATOR)) {
      if (!part.text) return extraSeparator(text, part);
      const read: RuleRead<AttributePart> =
        readAttribute(text, part) ??
        refused(
          text,
          'Write an attribute and its change, such as “ST +2” or “Perception −1”.',
          [],
          part.start,
          part.end,
        );
      if (!read.ok) return read;
      if (modifiers[read.value.axis] !== undefined)
        return refused(text, 'This attribute is listed twice.', [], part.start, part.end);
      modifiers[read.value.axis] = read.value.value;
    }
    return understood(modifiers);
  },
  fields: ([modifiers]) => ({ attributeModifiers: modifiers ?? {} }),
});

// ------------------------------------------------------- traits and skills

/** A part whose key is still to be chosen. */
type Unkeyed<T> = Omit<T, 'key'> & { readonly key?: string | undefined };
/** The rows of a block, each with its place in the text. */
export function rowsOf(text: string): readonly Piece[] {
  const rows: Piece[] = [];
  let start = 0;
  for (const row of text.split('\n')) {
    const inner = row.trim();
    const from = start + row.length - row.trimStart().length;
    if (inner) rows.push({ text: inner, start: from, end: from + inner.length });
    start += row.length + 1;
  }
  return rows;
}
export const within = <T>(read: RuleRead<T>, by: number): RuleRead<T> =>
  read.ok
    ? {
        ...read,
        links: read.links.map((link) => ({ ...link, start: link.start + by, end: link.end + by })),
      }
    : {
        ok: false,
        problem: { ...read.problem, start: read.problem.start + by, end: read.problem.end + by },
      };
/**
 * Chooses keys for a race's parts. A part keeps the key of the stored one it
 * was printed from; a new one gets a key of its own, made from its name.
 */
export function keyed<T extends RacialTrait | RacialSkill>(
  parts: readonly Unkeyed<T>[],
  stored: readonly T[],
): T[] {
  const used = new Set(parts.flatMap(({ key }) => (key === undefined ? [] : [key])));
  return parts.map((part) => {
    if (part.key !== undefined) return part as T;
    const before = stored.find(
      (item) => !used.has(item.key) && fold(labelOf(item)) === fold(labelOf(part as T)),
    );
    // A stored key still names its part for lenses, so a new part never takes it over.
    const key =
      before?.key ?? unusedKey(labelOf(part as T), [...used, ...stored.map((item) => item.key)]);
    used.add(key);
    return { ...part, key } as T;
  });
}
/** The stored part a written one continues: by name, or the only one its line held. */
function continued<T extends RacialTrait | RacialSkill>(
  parts: readonly Unkeyed<T>[],
  stored: readonly Unkeyed<T>[] | undefined,
): Unkeyed<T>[] {
  const free = new Set(stored);
  const find = (part: Unkeyed<T>) =>
    [...free].find((item) => fold(labelOf(item as T)) === fold(labelOf(part as T))) ??
    (parts.length === 1 && stored?.length === 1 ? stored[0] : undefined);
  return parts.map((part) => {
    const before = find(part);
    if (before) free.delete(before);
    return before?.key === undefined ? part : { ...part, key: before.key };
  });
}

type TraitRow = readonly Unkeyed<RacialTrait>[];
const traitsLine = exactLine<TraitRow>({
  id: 'traits',
  label: 'Traits',
  owns: ['traits'],
  repeats: true,
  block: true,
  suggests: ['traits'],
  examples: [
    {
      text: 'Night Vision 3 [3], Bad Temper [−10], Fur [1, perk]',
      means: 'The points follow each trait. −1 is a quirk and less is a disadvantage.',
    },
    {
      text: 'Shoal Breath 2 [4]: Holds breath twice as long as normal.',
      means: 'A trait with an explanation has a line to itself.',
    },
    {
      text: 'Keen Balance [15]\nGives +1 to DX.',
      means: 'The next row says what the trait gives.',
    },
  ],
  marks: (written) => {
    const { text, context, stored } = written;
    const [first, second] = rowsOf(plainQuotes(text));
    if (!first) return [];
    const head = text.slice(0, first.start + Math.min(noteFrom(first.text), first.text.length));
    const traits = byClause<TraitRow>(
      () => cutAt(head, ITEM_SEPARATOR),
      (row) => toldAs(row.map((trait) => traitParts(trait))),
    )(written);
    if (!second || !/^gives\b/i.test(second.text)) return traits;
    const row = text.slice(second.start, second.end);
    return [
      ...traits,
      ...cutBonuses(row).map(({ start, end }) =>
        clauseOf(
          { start: start + second.start, end: end + second.start },
          readGives(row.slice(start, end), context, stored?.[0]?.effects),
          start + second.start,
          (effects) => toldAs(bonusesOf(effects, true)),
        ),
      ),
    ];
  },
  rules: (entry) =>
    grouped(profileOf(entry).traits, ({ description, effects }) =>
      Boolean(description || effects.length),
    ),
  forms: (traits, context) =>
    [false, true].flatMap((quote) => {
      const [first] = traits;
      const head = withNote(
        traits.map((trait) => traitText(traitPart(trait as RacialTrait), quote)).join(', '),
        first?.description,
      );
      if (head === null) return [];
      if (!first?.effects.length) return [head];
      const gives = writeGives(first.effects, context);
      return gives === null ? [] : [`${head}\nGives ${gives}`];
    }),
  shown: (traits) =>
    traits.map(({ key: _key, description, ...trait }) => ({
      ...trait,
      description: description || null,
    })),
  read: (written, context, stored) => {
    const text = plainQuotes(written);
    const [first, second, extra] = rowsOf(text);
    if (!first) return refused(written, 'Write a trait.');
    const { head, note, noteAt } = headAndNote(first.text);
    const parts: Unkeyed<RacialTrait>[] = [];
    for (const item of pieces(head.replace(/[\s.]+$/, ''), ITEM_SEPARATOR)) {
      const at = { ...item, start: item.start + first.start, end: item.end + first.start };
      if (!at.text) return extraSeparator(written, at);
      const read = readTrait(written, at, context);
      if (!read.ok) return read;
      if (read.value.omits.length)
        return refused(written, 'Only a variant says this of a trait.', [], at.start, at.end);
      const { is: _is, ...trait } = read.value.part;
      parts.push({ ...trait, description: note, effects: [] });
    }
    const alone = 'Give a trait with an explanation or bonuses its own line.';
    if (parts.length > 1 && (note || second))
      return refused(written, alone, [], first.start, first.end);
    if (note && note.length > DESCRIPTION_MAX)
      return refused(
        written,
        'Keep the explanation to 4,000 characters.',
        [],
        first.start + noteAt + DESCRIPTION_MAX,
      );
    if (extra) return refused(written, 'Write one row of bonuses.', [], extra.start, extra.end);
    const next = continued(parts, stored);
    if (!second) return understood(next);
    if (!/^gives\b/i.test(second.text))
      return refused(
        written,
        'The next row says what the trait gives, such as “Gives +1 to DX”. Explanations follow the colon above.',
        [],
        second.start,
        second.end,
      );
    const gives = within(readGives(second.text, context, stored?.[0]?.effects), second.start);
    return gives.ok
      ? { ...gives, value: next.map((trait) => ({ ...trait, effects: gives.value })) }
      : gives;
  },
  continues: (text, rules) => {
    const name = fold(headAndNote(plainQuotes(text)).head.replace(/\s*(?:\d+\s*)?\[.*$/s, ''));
    return rules.find((traits) =>
      traits.some((trait) => fold(trait.name) === name || fold(quoted(trait.name)) === name),
    );
  },
  fields: (rules, entry) => ({ traits: keyed(rules.flat(), profileOf(entry).traits) }),
});

type SkillRow = readonly Unkeyed<RacialSkill>[];
const skillsLine = exactLine<SkillRow>({
  id: 'skills',
  label: 'Skills',
  owns: ['skills'],
  repeats: true,
  suggests: ['skills'],
  examples: [
    {
      text: 'Broadsword (DX/Average) [2], First Aid/TL3 (IQ/Easy) [1]',
      means: 'Points every member of the race has in the skill.',
    },
    {
      text: 'Broadsword [1]: Every child learns the forms.',
      means: 'A skill from this library may leave its rating out.',
    },
  ],
  marks: byClause(
    ({ text }) => cutAt(text.slice(0, noteFrom(text)), ITEM_SEPARATOR),
    (row) => toldAs(row.map((skill) => skillParts(skill))),
  ),
  rules: (entry) => grouped(profileOf(entry).skills, ({ description }) => Boolean(description)),
  forms: (skills) =>
    [false, true].flatMap((quote) => {
      const text = withNote(
        skills.map((skill) => skillText(skillPart(skill as RacialSkill), quote)).join(', '),
        skills[0]?.description,
      );
      return text === null ? [] : [text];
    }),
  shown: (skills) =>
    skills.map(({ key: _key, description, ...skill }) => ({
      ...skill,
      description: description || null,
    })),
  read: (written, context, stored) => {
    const text = plainQuotes(written);
    const { head, note, noteAt } = headAndNote(text);
    const parts: Unkeyed<RacialSkill>[] = [];
    for (const at of pieces(head.replace(/[\s.]+$/, ''), ITEM_SEPARATOR)) {
      if (!at.text) return extraSeparator(written, at);
      const read = readSkill(written, at, context);
      if (!read.ok) return read;
      if (read.value.omits.length)
        return refused(written, 'Only a variant says this of a skill.', [], at.start, at.end);
      const { is: _is, ...skill } = read.value.part;
      parts.push({ ...skill, description: note });
    }
    if (parts.length > 1 && note)
      return refused(written, 'Give a skill with an explanation its own line.', [], noteAt);
    if (note && note.length > DESCRIPTION_MAX)
      return refused(
        written,
        'Keep the explanation to 4,000 characters.',
        [],
        noteAt + DESCRIPTION_MAX,
      );
    return understood(continued(parts, stored));
  },
  continues: (text, rules) => {
    const name = fold(headAndNote(plainQuotes(text)).head.replace(/\s*(?:\/TL|\(|\[).*$/is, ''));
    return rules.find((skills) => skills.some((skill) => fold(skill.name) === name));
  },
  fields: (rules, entry) => ({ skills: keyed(rules.flat(), profileOf(entry).skills) }),
});

const featuresLine = exactLine<string>({
  id: 'features',
  label: 'Feature',
  owns: ['features'],
  repeats: true,
  examples: [
    {
      text: 'Eyes reflect light like a cat’s.',
      means: 'Something true of the race that costs no points. One to a line.',
    },
  ],
  marks: { plain: 'Something true of the race that changes no number.' },
  rules: (entry) => profileOf(entry).features,
  forms: (feature) => [onOneRow(feature)].filter((text) => text !== null),
  read: (text, context) => {
    if (text.trim().length > 2000)
      return refused(text, 'Keep a feature to 2,000 characters.', [], 2000);
    if (saysNothing(text)) return refused(text, LEAVE_OUT);
    const typed = text.trim().replace(/\s*\.$/, '');
    const at = { text: typed, start: 0, end: text.length };
    const trait = readTrait(text, at, context);
    // Words that change numbers elsewhere would do nothing as a feature.
    const place = readAttribute(text, at)?.ok
      ? 'the Attributes line'
      : trait.ok && trait.value.part.points
        ? 'the Traits line'
        : readGives(typed, context).ok
          ? 'a Gives line'
          : null;
    return place
      ? refused(text, `A feature changes no numbers. Write this on ${place}.`)
      : understood(fromOneRow(text));
  },
  fields: (rules) => ({ features: [...rules] }),
});

// ------------------------------------------------------------- lens rules

/** Races a lens may be added to, by the key it stores. */
function raceNames(context: EntryContext): ReadonlyMap<string, string> {
  const names = new Map([['human', 'Human']]);
  for (const entry of context.entries('races'))
    if (entry.kind !== 'lens') {
      const name = String(entry.name);
      names.set(canonicalLibraryKey(String(entry.key ?? name)), name);
    }
  return names;
}
const plainName = (name: string) => !/[",;\\]|^the\s+(?:skill|trait)\s|\s(?:and|or)\s/i.test(name);
/** A key as the one name that means it, or the key itself in quotes. */
function keyName(key: string, names: ReadonlyMap<string, string>): string {
  const name = names.get(canonicalLibraryKey(key));
  const alone =
    name !== undefined &&
    plainName(name) &&
    [...names.values()].filter((other) => fold(other) === fold(name)).length === 1;
  return alone ? name : quoted(key);
}
function keyOf(
  text: string,
  at: Piece,
  names: ReadonlyMap<string, string>,
  what: string,
): RuleRead<string> {
  const literal = insideQuotes(at.text);
  if (literal) return understood(literal);
  const found = [...names].filter(([, name]) => fold(name) === fold(at.text)).map(([key]) => key);
  if (found.length === 1 && found[0]) return understood(found[0]);
  return refused(
    text,
    found.length
      ? `Several ${what}s here are called ${at.text}. Which one?`
      : `No ${what} here is called ${at.text}.`,
    found.length
      ? found.map((key) => ({ label: key, text: quoted(key) }))
      : similarNames(at.text, [...names.values()]).map((name) => ({
          label: `Use ${name}`,
          text: name,
        })),
    at.start,
    at.end,
  );
}
const NAME_SEPARATOR = /\s*[,;]\s*(?:(?:and|or)\s+)?|\s+(?:and|or)\s+/i;

const compatibleLine = exactLine<readonly string[]>({
  id: 'compatible',
  label: 'Compatible races',
  owns: ['compatibleRaceKeys'],
  suggests: ['races'],
  examples: [
    { text: 'Elf, Human', means: 'This lens fits only these. Without the line it fits any race.' },
  ],
  marks: byClause(
    ({ text }) => cutAt(text, NAME_SEPARATOR),
    (keys, { context }) => {
      const names = raceNames(context);
      return explain(
        keys.map((key) => {
          const name = names.get(canonicalLibraryKey(key)) ?? key;
          return [what(name, 'race', { section: 'races', name })];
        }),
      );
    },
  ),
  rules: (entry) => {
    const keys = (entry.compatibleRaceKeys as readonly string[] | undefined) ?? [];
    return keys.length ? [keys] : [];
  },
  forms: (keys, context) => {
    const names = raceNames(context);
    return [keys.map((key) => keyName(key, names)).join(', ')];
  },
  shown: (keys) => keys.map(canonicalLibraryKey),
  read: (written, context, stored) => {
    const names = raceNames(context);
    const keys: string[] = [];
    for (const at of pieces(plainQuotes(written).replace(/[\s.]+$/, ''), NAME_SEPARATOR)) {
      if (!at.text) return extraSeparator(written, at);
      const read = keyOf(written, at, names, 'race');
      if (!read.ok) return read;
      const same = canonicalLibraryKey(read.value);
      keys.push(stored?.find((key) => canonicalLibraryKey(key) === same) ?? read.value);
    }
    return understood(keys);
  },
  fields: ([keys]) => ({ compatibleRaceKeys: keys ? [...keys] : [] }),
  check: (_keys, entry) =>
    entry.kind === 'lens' ? null : 'Only a lens is limited to certain races.',
});

interface Removals {
  readonly traits: readonly string[];
  readonly skills: readonly string[];
}
/** What the traits or skills of every race here are called, by the key a lens removes. */
function partNames(context: EntryContext, list: 'traits' | 'skills'): ReadonlyMap<string, string> {
  const names = new Map<string, string>();
  for (const entry of context.entries('races')) {
    if (entry.kind === 'lens') continue;
    const options = ['variants', 'forms'].flatMap(
      (field) => (entry[field] as readonly EntryFields[] | undefined) ?? [],
    );
    for (const profile of [entry, ...options])
      for (const part of (profile[list] as readonly RacialTrait[] | undefined) ?? []) {
        const key = canonicalLibraryKey(part.key);
        if (!names.has(key)) names.set(key, labelOf(part));
      }
  }
  return names;
}
const removesLine = exactLine<Removals>({
  id: 'removes',
  label: 'Removes',
  owns: ['removesTraits', 'removesSkills'],
  examples: [
    {
      text: 'Night Vision',
      means: 'A race that has this trait loses it. Name a skill as “the skill Climbing”.',
    },
  ],
  marks: byClause(
    ({ text }) => cutAt(text, NAME_SEPARATOR),
    (removed, { context }) =>
      explain(
        (['traits', 'skills'] as const).flatMap((section) => {
          const names = partNames(context, section);
          return removed[section].map((key) => {
            const name = names.get(canonicalLibraryKey(key)) ?? key;
            return [what(name, `${section.slice(0, -1)} removed`, { section, name })];
          });
        }),
      ),
  ),
  rules: (entry) => {
    const traits = (entry.removesTraits as readonly string[] | undefined) ?? [];
    const skills = (entry.removesSkills as readonly string[] | undefined) ?? [];
    return traits.length || skills.length ? [{ traits, skills }] : [];
  },
  forms: ({ traits, skills }, context) => {
    const traitNames = partNames(context, 'traits');
    const skillNames = partNames(context, 'skills');
    return [
      [
        ...traits.map((key) => keyName(key, traitNames)),
        ...skills.map((key) => `the skill ${keyName(key, skillNames)}`),
      ].join(', '),
    ];
  },
  shown: ({ traits, skills }) => ({
    traits: traits.map(canonicalLibraryKey),
    skills: skills.map(canonicalLibraryKey),
  }),
  read: (written, context, stored) => {
    const names = {
      traits: partNames(context, 'traits'),
      skills: partNames(context, 'skills'),
    };
    const removed = { traits: [] as string[], skills: [] as string[] };
    for (const at of pieces(plainQuotes(written).replace(/[\s.]+$/, ''), NAME_SEPARATOR)) {
      if (!at.text) return extraSeparator(written, at);
      const said = /^the\s+(skill|trait)\s+/i.exec(at.text);
      const inner = {
        text: at.text.slice(said?.[0].length ?? 0),
        start: at.start + (said?.[0].length ?? 0),
        end: at.end,
      };
      const isSkill = [...names.skills.values()].some((name) => fold(name) === fold(inner.text));
      const isTrait = [...names.traits.values()].some((name) => fold(name) === fold(inner.text));
      if (!said && isSkill && isTrait)
        return refused(
          written,
          `${inner.text} is both a trait and a skill. Which one?`,
          ['trait', 'skill'].map((kind) => ({
            label: `The ${kind}`,
            text: `the ${kind} ${inner.text}`,
          })),
          at.start,
          at.end,
        );
      const list = said ? /^s/i.test(said[1] ?? '') : isSkill;
      const field = list ? 'skills' : 'traits';
      const read = keyOf(written, inner, names[field], list ? 'racial skill' : 'racial trait');
      if (!read.ok) return read;
      const same = canonicalLibraryKey(read.value);
      removed[field].push(
        stored?.[field].find((key) => canonicalLibraryKey(key) === same) ?? read.value,
      );
    }
    return understood(removed);
  },
  fields: ([removed]) => ({
    removesTraits: [...(removed?.traits ?? [])],
    removesSkills: [...(removed?.skills ?? [])],
  }),
  check: (_removed, entry) =>
    entry.kind === 'lens' ? null : 'Only a lens removes parts of another race.',
});

export const baseLines: readonly EntryLine[] = [
  typeLine,
  pointsLine,
  attributesLine,
  traitsLine,
  skillsLine,
  featuresLine,
];
export const lensLines: readonly EntryLine[] = [compatibleLine, removesLine];
