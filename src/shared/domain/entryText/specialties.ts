import type { LibrarySkillSpecializationPolicy } from '../../schemas/campaignLibrary.ts';
import type { SkillDefaults } from '../../schemas/skillRules.ts';
import { readDefaults, writeDefaults } from '../ruleText.ts';
import { refused, understood } from './common.ts';
import { type EntryFields, type EntryLine, entryLine } from './contract.ts';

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
const fold = (text: string) => text.trim().replace(/\s+/g, ' ').toLowerCase();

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
  rules: (entry) => {
    const policy = policyOf(entry);
    return policy.kind === 'none'
      ? []
      : [{ policy, usual: String(entry.defaultSpecialization ?? '').trim() || null }];
  },
  write: ({ policy, usual }) => {
    const names = optionsOf(policy).map((option) => option.name);
    if ([...names, usual ?? ''].some((name) => /[,;]|\b(?:or|usually)\b/i.test(name))) return null;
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
    const typed = /^\s*(may\s+)?choose\s+(.+?)(?:\s*,?\s+usually\s+(.+?))?\s*\.?\s*$/i.exec(text);
    if (!typed?.[2])
      return refused(
        text,
        'Start with “choose” or “may choose”, such as “choose Arctic or Desert”.',
      );
    const required = !typed[1];
    const usual = typed[3]?.trim() ?? null;
    if (/^any(?:\s+one)?$/i.test(typed[2]))
      return understood({
        policy: { kind: required ? 'required_freeform' : 'optional_freeform' },
        usual,
      });
    const names = typed[2].split(/\s*,\s*(?:or\s+)?|\s+or\s+/i).map((name) => name.trim());
    if (names.some((name) => !name)) return refused(text, 'Remove the extra comma.');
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
