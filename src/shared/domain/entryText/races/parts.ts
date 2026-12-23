/**
 * The parts of a racial template as a book lists them: "HT +1",
 * "Shoal Breath 2 [4]", "Landsick [−1]", "Current Riding (HT/Easy) [1]".
 */
import {
  SKILL_ATTRIBUTES,
  SKILL_DIFFICULTIES,
  type SkillAttribute,
  type SkillDifficulty,
} from '../../../constants/skills.ts';
import { TRAIT_KINDS, type TraitKind } from '../../../constants/traits.ts';
import type { RacialSkill, RacialTrait } from '../../../schemas/race.ts';
import type { RuleFix, RuleRead } from '../../ruleText.ts';
import { similarNames } from '../../ruleText.ts';
import { refused, understood } from '../common.ts';
import { type EntryContext, entriesNamed } from '../contract.ts';
import { quoted } from '../exactLine.ts';
import { type Piece, fold, insideQuotes, numeric, plain, signed } from '../words.ts';
import type { Axis } from './profile.ts';

const fail = (text: string, at: Piece, message: string, fixes: readonly RuleFix[] = []) =>
  refused(text, message, fixes, at.start, at.end);

// -------------------------------------------------------------- attributes

export const AXES = [
  ['st', 'ST', 'strength'],
  ['dx', 'DX', 'dexterity'],
  ['iq', 'IQ', 'intelligence'],
  ['ht', 'HT', 'health'],
  ['hp', 'HP', 'hit points'],
  ['will', 'Will', 'will'],
  ['per', 'Perception', 'per'],
  ['fp', 'FP', 'fatigue points'],
  ['speedQuarter', 'Basic Speed', 'speed'],
  ['move', 'Basic Move', 'move'],
  ['sizeModifier', 'SM', 'size modifier'],
] as const satisfies readonly (readonly [Axis, string, string])[];
const NAMES = AXES.flatMap(([, name, other]) => [name, other])
  .sort((a, b) => b.length - a.length)
  .join('|');
const ATTRIBUTE = new RegExp(`^(${NAMES})\\s*([+\\-−–]\\s*(?:\\d+(?:\\.\\d+)?|\\.\\d+))$`, 'i');
const ATTRIBUTE_NAME = new RegExp(`^(${NAMES})$`, 'i');
const axisOf = (name: string) =>
  AXES.find(([, first, second]) => fold(first) === fold(name) || second === fold(name));

export interface AttributePart {
  readonly is: 'attribute';
  readonly axis: Axis;
  readonly value: number;
}
export const attributeText = (axis: Axis, value: number) => {
  const name = AXES.find(([item]) => item === axis)?.[1] ?? axis;
  // Basic Speed is stored in quarter points.
  return `${name} ${signed(axis === 'speedQuarter' ? value / 4 : value)}`;
};
export const looksLikeAttribute = (text: string) =>
  ATTRIBUTE.test(text) || ATTRIBUTE_NAME.test(text);
export const namedAxis = (text: string): Axis | undefined =>
  ATTRIBUTE_NAME.test(text) ? axisOf(text)?.[0] : undefined;

/** "HT +1"; null when the text is about something else. */
export function readAttribute(text: string, at: Piece): RuleRead<AttributePart> | null {
  const priced = /^(.*?\d)\s*(\[[^\]]*\])$/.exec(at.text);
  if (priced && ATTRIBUTE.test(priced[1] ?? ''))
    return fail(text, at, 'Leave out what the attribute costs. It is part of the race’s Points.', [
      { label: `Use ${priced[1]}`, text: priced[1] ?? '' },
    ]);
  const found = ATTRIBUTE.exec(at.text);
  if (!found) return null;
  const [axis, name] = axisOf(found[1] ?? '') ?? AXES[0];
  if (/^(?:speed|move)$/i.test(found[1] ?? ''))
    return fail(text, at, `Write ${name}.`, [
      { label: `Use ${name}`, text: `${name} ${found[2]}` },
    ]);
  const typed = numeric(found[2] ?? '');
  const value = axis === 'speedQuarter' ? typed * 4 : typed;
  if (!Number.isInteger(value))
    return fail(
      text,
      at,
      axis === 'speedQuarter'
        ? 'Basic Speed changes in steps of 0.25.'
        : `${name} changes by whole numbers.`,
    );
  if (Math.abs(value) > 1000) return fail(text, at, 'An attribute changes by at most 1000.');
  return understood({ is: 'attribute', axis, value: value || 0 });
}

// ------------------------------------------------------------------ traits

const KIND_NAMES: Readonly<Record<TraitKind, string>> = {
  advantage: 'advantage',
  disadvantage: 'disadvantage',
  perk: 'perk',
  quirk: 'quirk',
  language: 'language',
  cultural_familiarity: 'cultural familiarity',
};
/** A −1-point trait is a quirk and any other negative one a disadvantage unless it says so. */
const usualKind = (points: number): TraitKind =>
  points >= 0 ? 'advantage' : points === -1 ? 'quirk' : 'disadvantage';
export interface TraitPart extends Pick<RacialTrait, 'name' | 'level' | 'points' | 'kind'> {
  readonly is: 'trait';
}
export interface SkillPart
  extends Pick<
    RacialSkill,
    'name' | 'attribute' | 'difficulty' | 'specialization' | 'techLevel' | 'points'
  > {
  readonly is: 'skill';
}
const RATING = /\s*\(([^()]*)\)$/;
const PRICE = /\s*\[([^\][]*)\]$/;
const PLAIN_NAME = /^(?!the\s+(?:skill|trait)\s)[\p{L}\p{N}](?:[^",;:\\[\]]*[^",;:\\[\]\s])?$/iu;
const nameText = (name: string, quote: boolean) =>
  quote || !PLAIN_NAME.test(name) || /\s\+?\d+$|\d\s+and\s/i.test(name) || looksLikeAttribute(name)
    ? quoted(name)
    : name;

export const traitPart = ({ name, level, points, kind }: RacialTrait): TraitPart => ({
  is: 'trait',
  name,
  level,
  points,
  kind,
});
export function traitText({ name, level, points, kind }: TraitPart, quote: boolean, more = '') {
  return `${nameText(name, quote)}${level === null ? '' : ` ${level}`} [${plain(points)}${
    kind === usualKind(points) ? '' : `, ${KIND_NAMES[kind]}`
  }${more}]`;
}
/** "[4]" or "[−1, disadvantage]", and what else the brackets say. */
function readPrice(text: string, at: Piece) {
  const found = PRICE.exec(at.text);
  if (!found) return null;
  const [points = '', ...words] = (found[1] ?? '').split(/\s*,\s*/).map((word) => word.trim());
  const typed = /^[+−–-]?\s*\d+(?=(?:\s*(?:points?|pts?))?$)/i.exec(points)?.[0];
  const start = at.start + found.index + (/^\s*/.exec(found[0])?.[0].length ?? 0);
  const where = { text: found[0].trim(), start, end: at.end };
  return {
    points: typed === undefined ? null : numeric(typed) || 0,
    words: words.map(fold),
    before: at.text.slice(0, found.index),
    where,
    text,
  };
}
const NOT_PRICED =
  'Write the points in square brackets after the name, such as “Night Vision 3 [3]”.';
/** The kind this library gives a trait of this name, when all of them agree. */
function libraryKind(name: string, context: EntryContext): TraitKind | undefined {
  const base = fold(name.replace(/\s*\([^()]*\)$/, ''));
  const known = context.names.traits.find(
    (item) => fold(item) === fold(name) || fold(item) === base,
  );
  if (known === undefined) return undefined;
  const kinds = new Set(entriesNamed(context, 'traits', known).map((entry) => entry.kind));
  return kinds.size === 1 ? ([...kinds][0] as TraitKind) : undefined;
}
export type Omitted = readonly ('note' | 'bonuses')[];
/** A quoted name stands for itself; any other means the library's trait of that name. */
export function readTrait(
  text: string,
  at: Piece,
  context: EntryContext,
): RuleRead<{ readonly part: TraitPart; readonly omits: Omitted }> {
  const price = readPrice(text, at);
  const starred = /^(.*)\[([^\][*]*)\*?\]\*?$/.exec(at.text);
  if (starred && (!price || price.points === null) && /\*\]?$/.test(at.text))
    return fail(text, at, 'Leave out the star. Write a self-control number after the name.', [
      { label: 'Remove the star', text: `${starred[1]}[${starred[2]}]` },
    ]);
  if (!price || price.points === null) return fail(text, price?.where ?? at, NOT_PRICED);
  const omits: ('note' | 'bonuses')[] = [];
  let kind: TraitKind | undefined;
  for (const word of price.words) {
    const named = TRAIT_KINDS.find((item) => KIND_NAMES[item] === word);
    if (word === 'no note' || word === 'no bonuses')
      omits.push(word === 'no note' ? 'note' : 'bonuses');
    else if (named && !kind) kind = named;
    else
      return fail(
        text,
        price.where,
        'After the points, the brackets may say what kind of trait it is, such as “[1, perk]”.',
      );
  }
  const literal = /^("(?:[^"\\]|\\.)*")(?:\s+(\d+))?$/.exec(price.before.trim());
  const leveled = literal ?? /^(.*\S)\s+\+?(\d+)$/.exec(price.before.trim());
  const typed = leveled ? (leveled[1] ?? '') : price.before.trim();
  const name = insideQuotes(typed) ?? typed;
  if (!name || (name.includes('"') && !insideQuotes(typed))) return fail(text, at, NOT_PRICED);
  if (!literal && name.includes('['))
    return fail(text, at, 'Separate traits with commas. A race has every trait listed here.');
  if (looksLikeAttribute(typed))
    return fail(text, at, `${typed} is an attribute. Put it on the Attributes line.`);
  const level = leveled?.[2] === undefined ? null : Number(leveled[2]);
  if (level !== null && level > 1000) return fail(text, at, 'A level runs from 0 to 1000.');
  if (price.points < -5000 || price.points > 10_000)
    return fail(text, price.where, 'A trait costs from −5000 to 10000 points.');
  const { points } = price;
  const known = kind || literal ? undefined : libraryKind(name, context);
  if (points > 0 && (known === 'disadvantage' || known === 'quirk'))
    return fail(
      text,
      price.where,
      `${name} is a ${known} in this library, so it gives points back.`,
      [{ label: `Use [${plain(0 - points)}]`, text: `[${plain(0 - points)}]` }],
    );
  const listed = (known === 'perk' && points > 0) || (known === 'quirk' && points < 0);
  return understood({
    part: {
      is: 'trait',
      name,
      level,
      points,
      kind: kind ?? (listed && known ? known : usualKind(points)),
    },
    omits,
  });
}

// ------------------------------------------------------------------ skills

const DIFFICULTIES: Readonly<Record<SkillDifficulty, string>> = {
  E: 'Easy',
  A: 'Average',
  H: 'Hard',
  VH: 'Very Hard',
};
const UNRATED = 'unrated';
interface Rating {
  readonly attribute: SkillAttribute | null;
  readonly difficulty: SkillDifficulty | null;
}
export const ratingText = ({ attribute, difficulty }: Rating) =>
  attribute === null && difficulty === null
    ? UNRATED
    : `${attribute === null ? UNRATED : attribute === 'Per' ? 'Perception' : attribute}/${
        difficulty === null ? UNRATED : DIFFICULTIES[difficulty]
      }`;
export function readRating(text: string): Rating | null {
  const words = fold(text);
  if (words === UNRATED) return { attribute: null, difficulty: null };
  const [first = '', second = '', ...rest] = words.split(/\s*\/\s*/);
  const attribute =
    first === UNRATED
      ? null
      : SKILL_ATTRIBUTES.find((item) => fold(item) === (first === 'perception' ? 'per' : first));
  const difficulty =
    second === UNRATED
      ? null
      : SKILL_DIFFICULTIES.find(
          (item) => fold(item) === second || fold(DIFFICULTIES[item]) === second,
        );
  return rest.length || attribute === undefined || difficulty === undefined
    ? null
    : { attribute, difficulty };
}
export const skillPart = ({
  name,
  attribute,
  difficulty,
  specialization,
  techLevel,
  points,
}: RacialSkill): SkillPart => ({
  is: 'skill',
  name,
  attribute,
  difficulty,
  specialization,
  techLevel,
  points,
});
export function skillText(part: SkillPart, quote: boolean, more = '') {
  const { name, specialization, techLevel, points } = part;
  const plainName = !quote && !/[/()]/.test(name);
  const special =
    specialization === null
      ? ''
      : ` (${
          quote || /[()",;:\\[\]]/.test(specialization) || readRating(specialization)
            ? quoted(specialization)
            : specialization
        })`;
  return `${nameText(name, !plainName)}${
    techLevel === null ? '' : `/TL${techLevel}`
  }${special} (${ratingText(part)}) [${plain(points)}${more}]`;
}
const NOT_SKILL = 'Write a skill such as “Climbing (DX/Average) [1]”.';
/** The rating of the one library skill of this name, for a line that leaves it out. */
function libraryRating(name: string, context: EntryContext): readonly Rating[] {
  const ratings = new Map(
    entriesNamed(context, 'skills', name).map((entry) => {
      const rating = {
        attribute: (entry.attribute as SkillAttribute | undefined) ?? null,
        difficulty: (entry.difficulty as SkillDifficulty | undefined) ?? null,
      };
      return [ratingText(rating), rating] as const;
    }),
  );
  return [...ratings.values()];
}
export const saysRating = (at: Piece) => {
  const price = PRICE.exec(at.text);
  const rating = price && RATING.exec(at.text.slice(0, price.index));
  return Boolean(rating && readRating(rating[1] ?? ''));
};
export function readSkill(
  text: string,
  at: Piece,
  context: EntryContext,
): RuleRead<{ readonly part: SkillPart; readonly omits: Omitted }> {
  const price = readPrice(text, at);
  if (!price || price.points === null)
    return fail(
      text,
      price?.where ?? at,
      'Write the points in square brackets after the skill, such as “Climbing (DX/Average) [1]”.',
    );
  const omits = price.words.map((word) => (word === 'no note' ? ('note' as const) : null));
  if (omits.some((item) => item === null)) return fail(text, price.where, NOT_SKILL);
  if (price.points < 0 || price.points > 1000)
    return fail(text, price.where, 'A racial skill has from 0 to 1000 points.');
  let rest = price.before.trim();
  const last = RATING.exec(rest);
  const written = last && readRating(last[1] ?? '');
  if (last && written) rest = rest.slice(0, last.index);
  const found =
    /^("(?:[^"\\]|\\.)*"|[^"()/]+?(?:\/(?!TL)[^"()/]+?)*)(?:\/TL\s*(\d+))?(?:\s*\(((?:"(?:[^"\\]|\\.)*"|[^"()])+)\))?$/i.exec(
      rest,
    );
  const name = found?.[1] && (insideQuotes(found[1]) ?? found[1].trim());
  if (!found || !name) return fail(text, at, NOT_SKILL);
  const specialization = found[3] ? (insideQuotes(found[3]) ?? found[3].trim()) : null;
  const techLevel = found[2] === undefined ? null : Number(found[2]);
  if (techLevel !== null && techLevel > 12) return fail(text, at, 'A tech level is from 0 to 12.');
  const known = written ? [written] : libraryRating(name, context);
  const rating = known.length === 1 ? known[0] : undefined;
  if (!rating) {
    const with_ = (words: string) => `${rest.trim()} (${words}) ${price.where.text}`;
    return fail(
      text,
      at,
      known.length
        ? `Books here rate ${name} differently. Which rating does this race use?`
        : `Give ${name} its attribute and difficulty, such as (DX/Average).`,
      known.length
        ? known.map((item) => ({ label: ratingText(item), text: with_(ratingText(item)) }))
        : [
            ...similarNames(name, context.names.skills).map((other) => ({
              label: `Use ${other}`,
              text: `${other} ${price.where.text}`,
            })),
            { label: 'Its rating is not known', text: with_(UNRATED) },
          ],
    );
  }
  return understood({
    part: { is: 'skill', name, ...rating, specialization, techLevel, points: price.points },
    omits: omits.filter((item) => item !== null),
  });
}
/** Between items: a comma, a semicolon, or an "and" after a finished item. */
export const ITEM_SEPARATOR = /\s*[,;]\s*(?:and\s+)?|(?<=[\]\d])\s+and\s+/i;
