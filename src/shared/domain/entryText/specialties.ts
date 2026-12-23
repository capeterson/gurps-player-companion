import type { LibrarySkillSpecializationPolicy } from '../../schemas/campaignLibrary.ts';
import type { SkillDefaults } from '../../schemas/skillRules.ts';
import { readDefaults, writeDefaults } from '../ruleText.ts';
import { explain, oneClause, when } from './clauses.ts';
import { extraSeparator, refused, understood } from './common.ts';
import { type EntryFields, type EntryLine, entryLine } from './contract.ts';
import { quoted } from './exactLine.ts';
import { defaultRows } from './skillParts.ts';
import { fold, insideQuotes, piece, pieces, plainQuotes, topMatches } from './words.ts';

type Policy = LibrarySkillSpecializationPolicy;
type Option = Extract<Policy, { kind: 'required_catalog' }>['options'][number];
interface Specialties {
  readonly policy: Exclude<Policy, { kind: 'none' }>;
  readonly usual: string | null;
}
const policyOf = (entry: EntryFields): Policy =>
  (entry.specializationPolicy as Policy | undefined) ??
  (entry.defaultSpecialization ? { kind: 'optional_freeform' } : { kind: 'none' });
const optionsOf = (policy: Policy): readonly Option[] =>
  policy.kind === 'required_catalog' || policy.kind === 'optional_catalog' ? policy.options : [];
/** Words that open or join a list, which are a name only in quotes. */
const LOOSE_NAME =
  /[,;"“”\\]|\b(?:or|usually|etc)\b|\sand\s|^(?:any|all|every|each|one|and|other|others|another|such\s+as|like|from|e\.?g|for\s+example|including|at\s+least|up\s+to)\b/i;

const specialtiesLine = entryLine<Specialties>({
  id: 'specialties',
  label: 'Specialties',
  owns: ['specializationPolicy', 'defaultSpecialization'],
  examples: [
    { text: 'choose Arctic, Desert, or Jungle', means: 'One of these must be picked.' },
    { text: 'may choose Arctic, Desert, or Jungle', means: 'Learning it without one is allowed.' },
    { text: 'choose any', means: 'The player must name one.' },
    { text: 'choose any, usually Desert', means: 'Desert is filled in to start with.' },
  ],
  marks: oneClause(({ policy, usual }) => {
    const options = optionsOf(policy);
    const items = options.length ? options.map(({ name }) => ({ text: name })) : [{ text: 'any' }];
    const caption = policy.kind.startsWith('required') ? 'choose one' : 'may choose one';
    return explain([[{ is: 'what', items, caption }, ...(usual ? [when(usual, 'usually')] : [])]]);
  }),
  rules: (entry) => {
    const policy = policyOf(entry);
    return policy.kind === 'none'
      ? []
      : [{ policy, usual: String(entry.defaultSpecialization ?? '').trim() || null }];
  },
  write: ({ policy, usual: stored }) => {
    const print = (name: string) => (LOOSE_NAME.test(name) ? quoted(name) : name);
    const names = optionsOf(policy).map((option) => print(option.name));
    const usual = stored === null ? null : print(stored);
    if ([...names, usual ?? ''].some((name) => /[\r\n]/.test(name))) return null;
    const list = !names.length
      ? 'any'
      : names.length < 3
        ? names.join(' or ')
        : `${names.slice(0, -1).join(', ')}, or ${names.at(-1)}`;
    return `${policy.kind.startsWith('required') ? 'choose' : 'may choose'} ${list}${
      usual ? `, usually ${usual}` : ''
    }`;
  },
  read: (text, _context, stored) => {
    const typed = plainQuotes(text).replace(/\s*\.\s*$/, '');
    const lead =
      /^\s*(?:must\s+|(may)\s+)?choose\s*(?::\s*|\s(?:\s*(?:from(?:\s+among)?|(?:any\s+)?one\s+of|any\s+of)\s*(?::\s*|\s))?)/i.exec(
        typed,
      );
    if (!lead || lead[0].length === typed.length)
      return refused(
        text,
        'Start with “choose” or “may choose”, such as “choose Arctic or Desert”.',
      );
    const required = !lead[1];
    const usually = topMatches(typed, /,?\s+usually\s+/i)[0];
    const last = usually && piece(typed, usually.index + usually[0].length, typed.length).text;
    const usual = last === undefined ? null : (insideQuotes(last) ?? last);
    const list = piece(typed, lead[0].length, usually?.index ?? typed.length);
    const kind = required ? 'required_freeform' : 'optional_freeform';
    if (/^any(?:\s+one)?$/i.test(list.text)) return understood({ policy: { kind }, usual });
    const parts = pieces(typed.slice(0, list.end), /\s*[,;]\s*(?:or\s+)?|\s+or\s+/i).map(
      (part, index) => (index ? part : piece(typed, list.start, part.end)),
    );
    const names: string[] = [];
    for (const { text: part, start, end } of parts) {
      if (!part) return extraSeparator(text, { start });
      const kept = insideQuotes(part);
      if (kept === null && (LOOSE_NAME.test(part) || (parts.length === 1 && /^an?\s/i.test(part))))
        return /^any\b/i.test(part)
          ? refused(text, 'Write “choose any” when the player names one, or list every choice.', [
              { label: 'The player names one', text: `${required ? '' : 'may '}choose any` },
            ])
          : refused(
              text,
              /\sand\s/i.test(part)
                ? 'Separate the choices with commas or “or”. Quotes keep “and” inside a name.'
                : 'List every choice by its name. Quotes keep a name with these words.',
              [
                ...(/\sand\s/i.test(part)
                  ? [{ label: 'Two choices', text: part.replace(/\s+and\s+/gi, ' or ') }]
                  : []),
                { label: 'One choice', text: quoted(part) },
              ],
              start,
              end,
            );
      names.push(kept ?? part);
    }
    const repeated = names.find((name, i) => names.findIndex((n) => fold(n) === fold(name)) < i);
    if (repeated) return refused(text, `${repeated} is listed twice.`);
    if (usual && !names.some((name) => fold(name) === fold(usual)))
      return refused(text, `${usual} is not one of the specialties.`);
    // A specialty that stays listed keeps its own description and rules.
    const before = stored ? optionsOf(stored.policy) : [];
    const options = names.map(
      (name) => ({ ...before.find((option) => fold(option.name) === fold(name)), name }) as Option,
    );
    return understood({
      policy: { kind: required ? 'required_catalog' : 'optional_catalog', options },
      usual,
    });
  },
  fields: ([rule]) => ({
    specializationPolicy: rule?.policy ?? { kind: 'none' },
    defaultSpecialization: rule?.usual ?? null,
  }),
});

interface Exception {
  readonly specialty: string;
  readonly defaults: SkillDefaults;
}
/** Defaults a listed specialty has instead of the skill's own. */
const specialtyDefaultsLine = entryLine<Exception>({
  id: 'specialtyDefaults',
  label: 'Specialty defaults',
  owns: [],
  repeats: true,
  suggests: ['skills'],
  examples: [
    {
      text: 'Bank: Perception\u22125 or Naturalist\u22123',
      means: 'Bank uses these instead of the skill\u2019s own defaults.',
    },
  ],
  marks: oneClause(
    ({ specialty, defaults }) =>
      defaults && {
        rows: [{ parts: [when(specialty, 'specialty')] }, ...defaultRows(defaults)],
        shown: [],
      },
  ),
  rules: (entry) =>
    optionsOf(policyOf(entry)).flatMap((option) =>
      option.defaults === undefined ? [] : [{ specialty: option.name, defaults: option.defaults }],
    ),
  write: ({ specialty, defaults }, context) => {
    const text = defaults === null ? 'not recorded' : writeDefaults(defaults, context.names);
    return text === null || specialty.includes(':') ? null : `${specialty}: ${text}`;
  },
  read: (text, context, stored) => {
    const colon = text.indexOf(':');
    if (colon < 1)
      return refused(text, 'Start with the specialty, such as “Bank: Perception\u22125”.');
    const specialty = text.slice(0, colon).trim();
    const rest = text.slice(colon + 1);
    if (/^\s*not recorded\s*\.?\s*$/i.test(rest)) return understood({ specialty, defaults: null });
    const read = readDefaults(rest, context.names, stored?.defaults);
    const by = colon + 1;
    if (!read.ok)
      return {
        ok: false,
        problem: { ...read.problem, start: read.problem.start + by, end: read.problem.end + by },
      };
    if (read.value === null) return refused(text, 'Write the defaults after the colon, or “None”.');
    return {
      ok: true,
      value: { specialty, defaults: read.value },
      links: read.links.map((link) => ({ ...link, start: link.start + by, end: link.end + by })),
    };
  },
  continues: (text, rules) =>
    rules.find((rule) => fold(rule.specialty) === fold(text.split(':')[0] ?? '')),
  fields: (rules, entry) => {
    const policy = policyOf(entry);
    const options = optionsOf(policy).map(({ defaults: _defaults, ...option }) => {
      const rule = rules.find((item) => fold(item.specialty) === fold(option.name));
      return rule ? { ...option, defaults: rule.defaults } : option;
    });
    return options.length ? { specializationPolicy: { ...policy, options } } : {};
  },
});

export const specialtyLines: readonly EntryLine[] = [specialtiesLine, specialtyDefaultsLine];
