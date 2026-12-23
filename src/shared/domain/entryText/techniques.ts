import { splitSkillReference } from '../defenseCalc.ts';
import { type RuleRead, readDefaults, writeDefaults } from '../ruleText.ts';
import { skillThing } from './bonusParts.ts';
import { type Part, amount, explain, oneClause } from './clauses.ts';
import { publicationLines, refused, understood } from './common.ts';
import type { EntryContext, EntryFields, EntryLine } from './contract.ts';
import { choiceLine, exactLine, proseLine, quoted, sameName } from './exactLine.ts';

/** A level measured from a skill: "Karate−2", "Karate" or "Karate+4". */
export interface SkillLevel {
  /** `Name` or `Name/Specialty`, as techniques store it. */
  readonly skill: string;
  readonly modifier: number;
}
const signed = (value: number) => (value ? `${value < 0 ? '\u2212' : '+'}${Math.abs(value)}` : '');
const sameSkill = (a: string, b: string) => {
  const [left, right] = [splitSkillReference(a), splitSkillReference(b)];
  return sameName(left.name, right.name) && sameName(left.specialization, right.specialization);
};

export function skillLevelForms({ skill, modifier }: SkillLevel, context: EntryContext) {
  const { name, specialization } = splitSkillReference(skill);
  const whole = [{ kind: 'skill' as const, name: skill, modifier: 0 }];
  const parts = specialization
    ? [
        {
          kind: 'skill' as const,
          name,
          specialization: { kind: 'exact' as const, value: specialization },
          modifier: 0,
        },
      ]
    : whole;
  // A slash is part of some names, such as Axe/Mace, and marks the specialty of others.
  const known = context.names.skills.some((item) => sameName(item, skill));
  const texts = [
    ...(known ? [whole, parts] : [parts, whole]).map((value) =>
      writeDefaults(value, context.names),
    ),
    // Quotes mark a skill the library lacks, which it then accepts on reading.
    `${quoted(name)}${specialization ? ` (${specialization})` : ''}`,
    `${quoted(name)} (${quoted(specialization)})`,
    quoted(skill),
  ];
  return texts.flatMap((text) => (text ? [`${text}${signed(modifier)}`] : []));
}
export function readSkillLevel(text: string, context: EntryContext): RuleRead<SkillLevel> {
  const amount = /\s*([+\-\u2212\u2013])\s*(\d+)[\s.]*$/.exec(text);
  const named = amount ? text.slice(0, amount.index) : text;
  if (
    /^\s*(?:(?:the\s+)?(?:full|default|prerequisite|base|governing)?\s*(?:skill|default)|\d*)[\s.]*$/i.test(
      named,
    )
  )
    return refused(text, 'Name the skill itself, such as “Karate+4”.');
  // "Karate skill" is Karate, unless a skill is called that.
  const known = context.names.skills.some((name) => sameName(name, named));
  const read = readDefaults(known ? named : named.replace(/\s+skill\s*$/i, ''), context.names);
  if (!read.ok) return read;
  const [value, more] = read.value ?? [];
  if (more) return refused(text, 'Write one skill. Give each other skill a technique of its own.');
  const specialty = value?.kind === 'skill' ? value.specialization : undefined;
  const exact = typeof specialty === 'object' && specialty.kind === 'exact';
  if (
    value?.kind !== 'skill' ||
    value.modifier ||
    value.conditions?.length ||
    (specialty !== undefined && !exact)
  )
    return refused(text, 'Name one skill, such as “Karate\u22122”.');
  const size = Number(amount?.[2] ?? 0);
  return {
    ...read,
    value: {
      skill: exact ? `${value.name}/${specialty.value}` : value.name,
      modifier: size && amount?.[1] !== '+' ? -size : size,
    },
  };
}
/** Keeps the stored spelling of a skill that still means the same one. */
const kept = (level: SkillLevel, stored: SkillLevel | undefined): SkillLevel =>
  stored && sameSkill(stored.skill, level.skill) ? { ...level, skill: stored.skill } : level;
/** Compares skills by meaning: older entries write a specialty in brackets. */
const shownLevel = ({ skill, modifier }: SkillLevel) => {
  const { name, specialization } = splitSkillReference(skill);
  return { skill: `${name}/${specialization}`.toLowerCase(), modifier };
};

const skillPill = (skill: string, context: EntryContext): Part => {
  const { name, specialization } = splitSkillReference(skill);
  const whole = context.names.skills.some((item) => sameName(item, skill));
  const item = whole ? skillThing(skill) : skillThing(name, specialization);
  return { is: 'what', items: [item], caption: 'skill' };
};
const startOf = (entry: EntryFields): SkillLevel => ({
  skill: String(entry.defaultSkillName ?? ''),
  modifier: Number(entry.defaultModifier ?? 0),
});
const defaultLine = exactLine<SkillLevel>({
  id: 'defaults',
  label: 'Defaults',
  owns: ['defaultSkillName', 'defaultModifier'],
  required: '',
  suggests: ['skills'],
  examples: [
    { text: 'Karate\u22122', means: 'Starts 2 below the character\u2019s Karate.' },
    { text: 'Broadsword', means: 'Starts at the full skill.' },
  ],
  marks: oneClause(({ skill, modifier }, { context }) =>
    explain([[skillPill(skill, context), amount(signed(modifier) || '0', 'starts at')]]),
  ),
  rules: (entry) => [startOf(entry)],
  forms: skillLevelForms,
  shown: shownLevel,
  read: (text, context, stored) => {
    const read = readSkillLevel(text, context);
    if (!read.ok) return read;
    return read.value.modifier > 0 || read.value.modifier < -99
      ? refused(text, 'A technique starts at its skill or below it, down to \u221299.')
      : { ...read, value: kept(read.value, stored) };
  },
  fields: ([level]) => ({
    defaultSkillName: level?.skill ?? '',
    defaultModifier: level?.modifier ?? 0,
  }),
});

/** Stored as the improvement over the default, printed as the level it leads to. */
const limitLine = exactLine<SkillLevel>({
  id: 'limit',
  label: 'Cannot exceed',
  owns: ['maxLevel'],
  follows: ['defaultSkillName', 'defaultModifier'],
  suggests: ['skills'],
  examples: [
    { text: 'Karate', means: 'Can be raised as high as the skill itself.' },
    { text: 'Karate+4', means: 'Can be raised to 4 above the skill.' },
  ],
  marks: oneClause(({ skill, modifier }, { context }) =>
    explain([[skillPill(skill, context), amount(signed(modifier) || '0', 'at most')]]),
  ),
  rules: (entry) => {
    const { skill, modifier } = startOf(entry);
    return typeof entry.maxLevel === 'number'
      ? [{ skill, modifier: modifier + entry.maxLevel }]
      : [];
  },
  forms: skillLevelForms,
  shown: shownLevel,
  read: (text, context, stored) => {
    const read = readSkillLevel(text, context);
    return read.ok ? understood(kept(read.value, stored)) : read;
  },
  fields: ([limit], entry) => ({
    maxLevel: limit ? limit.modifier - startOf(entry).modifier : null,
  }),
  check: (limit, entry) => {
    const start = startOf(entry);
    if (!sameSkill(limit.skill, start.skill)) {
      const text = `${start.skill}${signed(limit.modifier)}`;
      return {
        message: `The technique defaults to ${start.skill}, so its limit is measured from that too.`,
        fixes: [{ label: `Use ${text}`, text }],
      };
    }
    const raised = limit.modifier - start.modifier;
    return raised < 0
      ? 'This limit is below where the technique starts.'
      : raised > 20
        ? 'A technique can be raised by at most 20.'
        : null;
  },
});

export const techniqueLines: readonly EntryLine[] = [
  choiceLine({
    id: 'difficulty',
    label: 'Difficulty',
    field: 'difficulty',
    required: 'Average',
    choices: [
      ['A', 'Average'],
      ['H', 'Hard'],
    ],
    examples: [
      { text: 'Average', means: 'Each point raises it by 1.' },
      { text: 'Hard', means: 'The first level costs 2 points, each later one 1.' },
    ],
    caption: 'difficulty',
  }),
  defaultLine,
  limitLine,
  proseLine({
    id: 'prerequisites',
    label: 'Prerequisites',
    field: 'prereq',
    max: 2000,
    examples: [
      {
        text: 'Karate at 12+',
        means: 'For the reader. The app does not check who learns the technique.',
      },
    ],
    marks: { plain: 'Nothing checks who learns a technique.' },
  }),
  ...publicationLines,
];
