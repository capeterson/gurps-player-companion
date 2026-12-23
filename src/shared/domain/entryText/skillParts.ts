/** What a skill's defaults and prerequisites say, part by part. */
import type { SkillDefault, SkillDefaults, SkillPrerequisite } from '../../schemas/skillRules.ts';
import { typed } from '../ruleText.ts';
import { skillThing } from './bonusParts.ts';
import { type Part, type Range, type Row, amount, cutAt, shielded, what, when } from './clauses.ts';
import type { EntryContext } from './contract.ts';
import { signed } from './words.ts';

const attributeName = (attribute: string) => (attribute === 'Per' ? 'Perception' : attribute);
type Specialization = Extract<SkillDefault, { kind: 'skill' }>['specialization'];
/** The specialty in a skill's name, or on its own when it is not one name. */
function specialty(value: Specialization): { name?: string; parts: readonly Part[] } {
  if (value === undefined) return { parts: [] };
  if (typeof value === 'string') return { name: value, parts: [] };
  if (value.kind === 'exact') return { name: value.value, parts: [] };
  return { parts: [when(value.kind === 'same' ? 'the same' : 'any', 'specialty')] };
}
type Condition = NonNullable<SkillDefault['conditions']>[number];
function condition(item: Condition): Part {
  switch (item.kind) {
    case 'task':
      return when(item.task, 'for');
    case 'character_fact':
      return when(item.fact, 'if');
    case 'campaign_rule':
      return when(`${item.rule} is ${String(item.value)}`, 'campaign rule');
    default:
      return when(item.dimension, 'same');
  }
}
export function defaultParts(value: SkillDefault): readonly Part[] {
  const conditions = (value.conditions ?? []).map(condition);
  const penalty = amount(value.modifier ? signed(value.modifier) : '0', 'penalty');
  if (value.kind === 'attribute')
    return [what(attributeName(value.attribute), 'attribute'), penalty, ...conditions];
  const { name, parts } = specialty(value.specialization);
  const suffix = name === undefined ? '' : ` (${name})`;
  const target: Part =
    value.kind === 'skill'
      ? { is: 'what', items: [skillThing(value.name, name)], caption: 'skill' }
      : value.kind === 'skill_group'
        ? what(`${value.group}${suffix}`, 'any skill in')
        : what(`${value.tag}${suffix}`, 'any skill tagged');
  return [target, penalty, ...parts, ...conditions];
}
/** "None" says there is no default, which is a rule of its own. */
export const defaultRows = (defaults: NonNullable<SkillDefaults>): readonly Row[] =>
  defaults.length
    ? defaults.map((item, index) => ({
        ...(index ? { join: 'or' as const } : {}),
        parts: defaultParts(item),
      }))
    : [{ parts: [what('None', 'default')] }];

const NEXT_DEFAULT = /\s*[,;]\s*(?:or\b\s*)?|\s+or\b\s*/i;
const LEAD = /^\s*defaults?(?:\s*:|\s+to\b\s*:?)\s*/i;
export const cutDefaults = (
  text: string,
  { names }: EntryContext,
  stored: SkillDefaults | undefined,
): readonly Range[] =>
  cutAt(
    shielded(
      typed(text),
      names.skills,
      (stored ?? []).flatMap((item) => (item.kind === 'skill' ? [item.name] : [])),
    ),
    NEXT_DEFAULT,
    LEAD,
  );

function requirementParts(value: Exclude<SkillPrerequisite, { kind: 'all' | 'any' }>) {
  switch (value.kind) {
    case 'attribute':
      return [
        what(attributeName(value.attribute), 'attribute'),
        amount(`${value.minimum}+`, 'level'),
      ];
    case 'tech_level': {
      const { minimum, maximum } = value;
      const range =
        minimum === undefined
          ? `up to ${maximum}`
          : maximum === undefined
            ? `${minimum}+`
            : `${minimum} to ${maximum}`;
      return [what('Tech level', 'skill'), amount(range, 'TL')];
    }
    case 'gm_permission':
      return [when(value.label, 'GM permission')];
    case 'campaign_rule': {
      const wanted = value.expectedValue === undefined ? '' : ` is ${String(value.expectedValue)}`;
      return [when(`${value.ruleKey}${wanted}`, 'campaign rule')];
    }
    case 'trait':
      return [
        what(value.name, 'trait', { section: 'traits', name: value.name }),
        ...(value.minimumLevel === undefined ? [] : [amount(`${value.minimumLevel}+`, 'level')]),
      ];
    case 'skill': {
      const { name, parts } = specialty(value.specialization);
      return [
        { is: 'what', items: [skillThing(value.name, name)], caption: 'skill' } as const,
        ...(value.minimumLevel === undefined ? [] : [amount(`${value.minimumLevel}+`, 'level')]),
        ...(value.minimumRelativeLevel === undefined
          ? []
          : [amount(signed(value.minimumRelativeLevel), 'over attribute')]),
        ...(value.minimumPoints === undefined ? [] : [amount(`${value.minimumPoints}+`, 'points')]),
        ...parts,
      ];
    }
  }
}
/** Requirements joined as they were written, with brackets as groups. */
export function requirementRows(value: SkillPrerequisite): readonly Row[] {
  if (value.kind !== 'all' && value.kind !== 'any') return [{ parts: requirementParts(value) }];
  const join = value.kind === 'all' ? 'and' : 'or';
  return value.children.map((child, index) => ({
    ...(index ? { join: join as 'and' | 'or' } : {}),
    ...(child.kind === 'all' || child.kind === 'any'
      ? { group: requirementRows(child) }
      : { parts: requirementParts(child) }),
  }));
}
