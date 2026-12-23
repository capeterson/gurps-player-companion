import type { LibrarySectionKey, StyleTechniqueRef } from '../../schemas/campaignLibrary.ts';
import { TECHNIQUE_DIFFICULTY_LABELS } from '../../schemas/technique.ts';
import type { RuleRead } from '../ruleText.ts';
import { NOT_HERE, similarNames } from '../ruleText.ts';
import {
  LEAVE_OUT,
  extraSeparator,
  publicationLines,
  refused,
  saysNothing,
  understood,
} from './common.ts';
import { type EntryContext, type EntryLine, entriesNamed } from './contract.ts';
import { exactLine, quoted } from './exactLine.ts';
import {
  type Piece,
  fold,
  insideQuotes,
  nameList,
  numeric,
  pieces,
  plainQuotes,
  signed,
} from './words.ts';

const NOTHING_READS_A_STYLE = 'No sheet, roll or purchase reads a style.';

/** A library name, or any name in quotes. */
function readName(
  text: string,
  part: Piece,
  names: readonly string[],
): string | (RuleRead<never> & { ok: false }) {
  const kept = insideQuotes(part.text);
  if (kept) return kept;
  const known = nameList(names).known(part.text);
  if (known) return known;
  return refused(
    text,
    `${part.text} is not in this library.`,
    [
      ...similarNames(part.text, names).map((name) => ({ label: `Use ${name}`, text: name })),
      ...(part.text.includes('"')
        ? []
        : [{ label: `Keep “${part.text}”`, text: quoted(part.text) }]),
    ],
    part.start,
    part.end,
    NOT_HERE,
  ) as RuleRead<never> & { ok: false };
}

const namesLine = (options: {
  id: string;
  label: string;
  field: string;
  section: LibrarySectionKey;
  examples: EntryLine['examples'];
}): EntryLine =>
  exactLine<readonly string[]>({
    id: options.id,
    label: options.label,
    owns: [options.field],
    suggests: [options.section],
    examples: options.examples,
    marks: { plain: NOTHING_READS_A_STYLE, listed: /[,;]/ },
    rules: (entry) => {
      const names = (entry[options.field] as readonly string[] | undefined) ?? [];
      return names.length ? [names] : [];
    },
    forms: (names, context) => [
      names.map(nameList(context.names[options.section]).print).join(', '),
    ],
    read: (written, context) => {
      const text = plainQuotes(written).replace(/[\s.]+$/, '');
      const names: string[] = [];
      const list = nameList(context.names[options.section]);
      if (saysNothing(text)) return refused(written, LEAVE_OUT);
      // "Karate, Judo, and Jumping"; a name may have "and" in it too.
      const parts = pieces(text, /[,;]/).flatMap((part) => {
        if (list.known(part.text)) return [part];
        const split = pieces(part.text, /\s+and\s+|^and\s+/i).filter((item) => item.text);
        return split.length &&
          split.every((item) => insideQuotes(item.text) || list.known(item.text))
          ? split.map((item) => ({
              ...item,
              start: item.start + part.start,
              end: item.end + part.start,
            }))
          : [part];
      });
      for (const part of parts) {
        if (!part.text) return extraSeparator(written, part);
        const name = readName(written, part, context.names[options.section]);
        if (typeof name !== 'string') return name;
        if (names.some((other) => fold(other) === fold(name)))
          return refused(written, `${name} is listed twice.`, [], part.start, part.end);
        names.push(name);
      }
      return understood(names);
    },
    fields: ([names]) => ({ [options.field]: names ? [...names] : [] }),
  });

// -------------------------------------------------------------- techniques

const RAISED = /^(?:can be raised to|up to|cannot exceed|max(?:imum)?)\s+(.+)$/i;
const HELP = 'Write a technique such as “Kicking (Hard): Karate−2, can be raised to Karate”.';
/** "Karate−2": a skill with an optional bonus or penalty. */
function readLevel(text: string, part: Piece, skills: readonly string[]) {
  const found = /^("(?:[^"\\]|\\.)*"|.*?)\s*(?:([+\-−–]\s*\d+))?$/.exec(part.text);
  const name = found?.[1] ?? '';
  // "Two-Handed Sword-4" ends in a penalty; the hyphen inside a known name does not start one.
  const skill = readName(text, { ...part, text: name, end: part.start + name.length }, skills);
  return { skill, by: found?.[2] ? numeric(found[2]) : 0 };
}
function readTechnique(
  text: string,
  part: Piece,
  context: EntryContext,
): RuleRead<StyleTechniqueRef> {
  const fail = (
    message: string,
    at: Piece = part,
    fixes = [] as { label: string; text: string }[],
  ) => refused(text, message, fixes, at.start, at.end);
  const [head, ...rest] = pieces(part.text, /:/).map((item) => ({
    ...item,
    start: item.start + part.start,
    end: item.end + part.start,
  }));
  if (!head?.text) return fail(HELP);
  const body = rest[0];
  if (!body) {
    const name = insideQuotes(head.text) ?? head.text;
    const found = entriesNamed(context, 'techniques', name).map(
      (entry): StyleTechniqueRef => ({
        name: String(entry.name),
        defaultSkillName: String(entry.defaultSkillName),
        difficulty: entry.difficulty === 'H' ? 'H' : 'A',
        ...(typeof entry.maxLevel === 'number' ? { maxLevel: entry.maxLevel } : {}),
        defaultModifier: Number(entry.defaultModifier ?? 0),
      }),
    );
    const distinct = [...new Set(found.map((item) => techniqueText(item, context, false)))];
    if (distinct.length === 1 && found[0]) return understood(found[0]);
    return fail(
      distinct.length
        ? `Several books here describe ${name}. Which one does this style use?`
        : `${name} is not a technique in this library. ${HELP}`,
      head,
      distinct.length
        ? distinct.map((label) => ({ label, text: label }))
        : similarNames(name, context.names.techniques).map((label) => ({
            label: `Use ${label}`,
            text: label,
          })),
    );
  }
  if (rest.length > 1) return fail(HELP);
  const titled = /^("(?:[^"\\]|\\.)*"|.*?)\s*\((average|hard|a|h)\)$/i.exec(head.text);
  if (!titled?.[1])
    return fail('Say how hard the technique is after its name, as (Average) or (Hard).', head);
  const name = insideQuotes(titled[1]) ?? titled[1];
  if (/[,;]/.test(titled[1]) && !insideQuotes(titled[1]))
    return fail(
      'Separate techniques with semicolons, or put a name with a comma in quotes.',
      head,
      [{ label: 'It is one name', text: `${quoted(titled[1])} (${titled[2]})` }],
    );
  const [first, second, extra] = pieces(body.text, /,/).map((item) => ({
    ...item,
    start: item.start + body.start,
    end: item.end + body.start,
  }));
  if (!first?.text || extra) return fail(HELP);
  const lead = /^(?:defaults? to\s+)/i.exec(first.text)?.[0].length ?? 0;
  const base = readLevel(
    text,
    { ...first, text: first.text.slice(lead), start: first.start + lead },
    context.names.skills,
  );
  if (typeof base.skill !== 'string') return base.skill;
  if (base.by > 0 || base.by < -99)
    return fail('A technique defaults to its skill, or to the skill at a penalty.', first);
  let maxLevel: number | undefined;
  if (second) {
    const raised = RAISED.exec(second.text);
    if (!raised?.[1]) return fail(`Write the limit as “can be raised to ${base.skill}”.`, second);
    const start = second.end - raised[1].length;
    const top = readLevel(text, { text: raised[1], start, end: second.end }, [
      ...context.names.skills,
      base.skill,
    ]);
    if (typeof top.skill !== 'string') return top.skill;
    if (fold(top.skill) !== fold(base.skill))
      return fail(`The limit is a level of the same skill, such as ${base.skill}.`, second);
    maxLevel = top.by - base.by;
    if (maxLevel < 0 || maxLevel > 20)
      return fail('The limit is from 0 to 20 levels above the default.', second);
  }
  return understood({
    name,
    defaultSkillName: base.skill,
    difficulty: /^h/i.test(titled[2] ?? '') ? 'H' : 'A',
    ...(maxLevel === undefined ? {} : { maxLevel }),
    defaultModifier: base.by === 0 ? 0 : base.by,
  });
}
const level = (skill: string, by: number) => `${skill}${by ? signed(by) : ''}`;
function techniqueText(
  { name, defaultSkillName, difficulty, maxLevel, defaultModifier }: StyleTechniqueRef,
  context: EntryContext,
  quote: boolean,
) {
  const skill = quote
    ? quoted(defaultSkillName)
    : nameList(context.names.skills).print(defaultSkillName);
  return `${quote ? quoted(name) : name} (${TECHNIQUE_DIFFICULTY_LABELS[difficulty]}): ${level(
    skill,
    defaultModifier,
  )}${maxLevel == null ? '' : `, can be raised to ${level(skill, defaultModifier + maxLevel)}`}`;
}
/** One technique a line when printed; several may be typed on one, separated by semicolons. */
const techniquesLine = exactLine<readonly StyleTechniqueRef[]>({
  id: 'techniques',
  label: 'Techniques',
  owns: ['techniques'],
  repeats: true,
  suggests: ['techniques', 'skills'],
  examples: [
    {
      text: 'Kicking (Hard): Karate−2, can be raised to Karate',
      means: 'Starts two below Karate and can be bought up to it.',
    },
    { text: 'Kicking', means: 'Copies the technique of that name from this library.' },
  ],
  marks: { plain: NOTHING_READS_A_STYLE, listed: /;/ },
  rules: (entry) =>
    ((entry.techniques as readonly StyleTechniqueRef[] | undefined) ?? []).map((item) => [item]),
  forms: (techniques, context) =>
    [false, true].map((quote) =>
      techniques.map((item) => techniqueText(item, context, quote)).join('; '),
    ),
  read: (written, context) => {
    const text = plainQuotes(written).replace(/[\s.]+$/, '');
    const techniques: StyleTechniqueRef[] = [];
    const listed = pieces(text, /;/);
    // Names alone may also be listed with commas.
    const parts =
      listed.length === 1 && pieces(text, /:/).length === 1 ? pieces(text, /[,;]/) : listed;
    for (const part of parts) {
      if (!part.text) return extraSeparator(written, part, 'separator');
      const read = readTechnique(text, part, context);
      if (!read.ok) return read;
      techniques.push(read.value);
    }
    return understood(techniques);
  },
  continues: (text, rules) =>
    rules.find(([item]) => item && fold(text).startsWith(fold(item.name))),
  fields: (rules) => ({ techniques: rules.flat() }),
});

export const styleLines: readonly EntryLine[] = [
  namesLine({
    id: 'skills',
    label: 'Skills',
    field: 'skills',
    section: 'skills',
    examples: [{ text: 'Karate, Broadsword', means: 'Everyone in the style learns these.' }],
  }),
  techniquesLine,
  namesLine({
    id: 'perks',
    label: 'Perks',
    field: 'perks',
    section: 'traits',
    examples: [
      { text: '"Special Exercises"', means: 'Quotes keep a perk this library does not define.' },
    ],
  }),
  ...publicationLines,
];
