import {
  SKILL_ATTRIBUTES,
  SKILL_DIFFICULTIES,
  type SkillAttribute,
  type SkillDifficulty,
} from '../../constants/skills.ts';
import type {
  SkillDefaults,
  SkillPrerequisite,
  SkillTechLevelPolicy,
} from '../../schemas/skillRules.ts';
import { readDefaults, readRequirement, writeDefaults, writeRequirement } from '../ruleText.ts';
import { listLine, plainLine, publicationLines, refused, tagsLine, understood } from './common.ts';
import { type EntryLine, entryLine } from './contract.ts';
import { givesLines } from './effects.ts';
import { procedureLines } from './procedures.ts';
import { specialtyLines } from './specialties.ts';

export const DIFFICULTY_NAMES: Readonly<Record<SkillDifficulty, string>> = {
  E: 'Easy',
  A: 'Average',
  H: 'Hard',
  VH: 'Very Hard',
};
interface Rating {
  readonly attribute: SkillAttribute;
  readonly difficulty: SkillDifficulty;
}
const ratingLine = entryLine<Rating>({
  id: 'rating',
  label: 'Rating',
  owns: ['attribute', 'difficulty'],
  required: 'IQ/Average',
  examples: [
    { text: 'IQ/Very Hard', means: 'Learned from IQ, at Very Hard difficulty.' },
    { text: 'DX/A', means: 'The short form works too.' },
  ],
  rules: (entry) =>
    [entry as unknown as Rating].map(({ attribute, difficulty }) => ({ attribute, difficulty })),
  write: ({ attribute, difficulty }) =>
    `${attribute === 'Per' ? 'Perception' : attribute}/${DIFFICULTY_NAMES[difficulty]}`,
  read: (text) => {
    const [first = '', second = ''] = plainLine(text)
      .toLowerCase()
      .replace(/^\((.*)\)$/, '$1')
      .split(/\s*\/\s*/);
    const attribute = SKILL_ATTRIBUTES.find(
      (item) => item.toLowerCase() === (first === 'perception' ? 'per' : first),
    );
    const difficulty = SKILL_DIFFICULTIES.find(
      (item) => item.toLowerCase() === second || DIFFICULTY_NAMES[item].toLowerCase() === second,
    );
    return attribute && difficulty
      ? understood({ attribute, difficulty })
      : refused(text, 'Write the attribute and difficulty, such as “IQ/Average”.');
  },
  fields: ([rating]) => ({ ...rating }),
});

const SUGGESTED_TL = [
  ['campaign', 'chosen when learned'],
  ['character', 'chosen when learned, usually the character\u2019s own'],
  ['none', 'chosen when learned, with no suggestion'],
] as const;
const techLevelLine = entryLine<SkillTechLevelPolicy>({
  id: 'techLevel',
  label: 'Tech level',
  owns: ['techLevelPolicy', 'techLevel'],
  examples: [
    { text: 'chosen when learned', means: 'A /TL skill: each learner picks a tech level.' },
    { text: '8', means: 'Always learned at TL8.' },
  ],
  rules: (entry) => {
    const policy =
      (entry.techLevelPolicy as SkillTechLevelPolicy | undefined) ??
      (typeof entry.techLevel === 'number'
        ? { kind: 'fixed' as const, techLevel: entry.techLevel }
        : { kind: 'not_applicable' as const });
    return policy.kind === 'not_applicable' ? [] : [policy];
  },
  write: (policy) =>
    policy.kind === 'fixed'
      ? String(policy.techLevel)
      : policy.kind === 'required'
        ? (SUGGESTED_TL.find(([value]) => value === policy.suggestedFrom)?.[1] ?? null)
        : null,
  read: (text) => {
    const typed = plainLine(text).toLowerCase().replaceAll("'", '\u2019');
    const fixed = /^(?:tl\s*)?(\d{1,2})$/.exec(typed);
    if (fixed && Number(fixed[1]) <= 12)
      return understood({ kind: 'fixed', techLevel: Number(fixed[1]) });
    const suggested = SUGGESTED_TL.find(([, words]) => words === typed);
    return suggested
      ? understood({ kind: 'required', suggestedFrom: suggested[0] })
      : refused(text, 'Write “chosen when learned”, or a tech level from 0 to 12.');
  },
  fields: ([policy]) => ({
    techLevelPolicy: policy ?? { kind: 'not_applicable' },
    techLevel: policy?.kind === 'fixed' ? policy.techLevel : null,
  }),
});

export const defaultsLine = entryLine<NonNullable<SkillDefaults>>({
  id: 'defaults',
  label: 'Defaults',
  owns: ['defaults'],
  suggests: ['skills'],
  examples: [
    {
      text: 'First Aid\u221212, Physician\u22125',
      means: 'Tried at the best of these when unlearned.',
    },
    {
      text: 'IQ\u22125 or Naturalist (same)\u22123',
      means: 'The other skill must have the same specialty.',
    },
    { text: 'None', means: 'Cannot be tried without learning it.' },
  ],
  rules: (entry) => (entry.defaults ? [entry.defaults as NonNullable<SkillDefaults>] : []),
  write: (defaults, context) => writeDefaults(defaults, context.names),
  read: (text, context, stored) => {
    const read = readDefaults(text, context.names, stored);
    return read.ok ? { ...read, value: read.value ?? [] } : read;
  },
  fields: ([defaults]) => ({ defaults: defaults ?? null }),
  absent: () => ({ defaults: null }),
});
export const prerequisitesLine = entryLine<SkillPrerequisite>({
  id: 'prerequisites',
  label: 'Prerequisites',
  owns: ['prerequisiteRules'],
  suggests: ['skills', 'traits'],
  examples: [
    { text: 'First Aid or Physician', means: 'Either skill is enough.' },
    { text: 'IQ 12+ and Magery 0+', means: 'Both are needed.' },
    { text: '(First Aid or Physician) and TL 6+', means: 'Brackets keep a choice together.' },
    { text: '1 point in First Aid', means: 'At least one point must be spent on the skill.' },
  ],
  rules: (entry) => (entry.prerequisiteRules ? [entry.prerequisiteRules as SkillPrerequisite] : []),
  write: (rule, context) => writeRequirement(rule, context.names),
  read: (text, context, stored) => {
    const read = readRequirement(text, context.names, stored);
    if (!read.ok) return read;
    return read.value === null
      ? refused(text, 'Leave the line out when there are no prerequisites.')
      : { ...read, value: read.value };
  },
  fields: ([rule]) => ({ prerequisiteRules: rule ?? null }),
});
/** Older entries carry the book's wording apart from the rule. It is kept, not offered. */
const wordingLine = entryLine<string>({
  id: 'prerequisiteText',
  label: 'Prerequisite wording',
  owns: ['prerequisites'],
  examples: [],
  rules: (entry) => (entry.prerequisites ? [String(entry.prerequisites)] : []),
  write: (text) => (/\n/.test(text.trim()) ? null : text.trim()),
  read: (text, _context, stored) =>
    understood(stored?.trim() === text.trim() ? stored : text.trim()),
  fields: ([text]) => ({ prerequisites: text ?? null }),
});

export const skillLines: readonly EntryLine[] = [
  ratingLine,
  techLevelLine,
  ...specialtyLines,
  defaultsLine,
  prerequisitesLine,
  wordingLine,
  ...givesLines,
  ...procedureLines,
  listLine({
    id: 'groups',
    label: 'Groups',
    field: 'groups',
    examples: [{ text: 'Melee Weapon', means: 'Rules can name the whole group.' }],
  }),
  tagsLine,
  ...publicationLines,
];
