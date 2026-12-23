/** What a skill's When, Action and Benefit lines were understood as, part by part. */
import type {
  RelativeLevelBenefit,
  SkillAction,
  SkillModifierRule,
} from '../../../schemas/skillProcedures.ts';
import { bonusParts, change, skillThing } from '../bonusParts.ts';
import { type Breakdown, type Part, type Row, amount, what, when, word } from '../clauses.ts';
import type { EntryContext, EntryFields } from '../contract.ts';
import { signed } from '../effects.ts';
import { costText, marginText, timeText } from './actions.ts';
import { conditionLabel, predicateText, rowText } from './modifiers.ts';
import { amountText, attributeText, inputText, isConstant, plain } from './phrases.ts';

const ofSkill = (entry: EntryFields) => String(entry.name || 'This skill');
function valueParts(rule: SkillModifierRule, context: EntryContext): readonly (readonly Part[])[] {
  const { value } = rule;
  switch (value.kind) {
    case 'fixed':
      return [[change(value.value)]];
    case 'range': {
      const ends = [value.minimum, value.maximum];
      if (value.maximum <= 0) ends.reverse();
      return [[amount(ends.map(signed).join(' to '), value.maximum <= 0 ? 'penalty' : 'modifier')]];
    }
    case 'per_difference': {
      const left = amountText(value.left, context, false) ?? '';
      const right = isConstant(value.right, 0)
        ? ''
        : ` minus ${amountText(value.right, context, false)}`;
      const rounded = { floor: '', ceil: 'rounded up', truncate: 'rounded toward 0' }[
        value.rounding
      ];
      return [
        [
          amount(
            signed(value.factor),
            value.step === 1 ? 'each point' : `every ${value.step} points`,
          ),
          when(`${left}${right}`, 'of'),
          ...(rounded ? [word(rounded)] : []),
        ],
      ];
    }
    case 'table': {
      const of = inputText(value.input, context, false) ?? value.input.label;
      return value.rows.map((row) => [
        change(row.value),
        when(rowText(row.minimum, row.maximum), of),
      ]);
    }
    case 'reference':
      return [[amount(value.ruleKey, 'modifier from')]];
  }
}
function limitParts({ cap, group, groupCap, stacking }: SkillModifierRule): readonly Part[] {
  const name = group?.replaceAll('_', ' ') ?? '';
  const bounds = (limit: typeof cap, of: string) => [
    ...(limit?.minimum === undefined ? [] : [when(plain(limit.minimum), `${of}at least`)]),
    ...(limit?.maximum === undefined ? [] : [when(plain(limit.maximum), `${of}at most`)]),
  ];
  return [
    ...bounds(cap, ''),
    ...(group && stacking !== 'stack'
      ? [when(name, stacking === 'exclusive_group' ? 'only one of' : `only the ${stacking} of`)]
      : []),
    ...(group && stacking === 'stack' && !groupCap ? [when(name, 'counts with')] : []),
    ...bounds(groupCap, `${name} total `),
  ];
}
export function whenBreakdown(
  rule: SkillModifierRule,
  entry: EntryFields,
  context: EntryContext,
): Breakdown {
  const skill = ofSkill(entry);
  const target = {
    task_roll: what(skill, 'roll'),
    base_level: what(skill, 'level'),
    contest: what(skill, 'contest'),
    damage: what('Damage', 'changes'),
    time: what('Time', 'changes'),
  }[rule.appliesTo];
  const conditions = rule.when.map((item) => {
    const text = predicateText(item, context, false) ?? item.input.label;
    return when(text.replace(/^"(.*)"$/, '$1'), 'when');
  });
  const [first = [], ...rest] = valueParts(rule, context);
  const size = first.find(({ is }) => is === 'amount');
  return {
    rows: [
      { parts: [target, ...first, ...conditions, ...limitParts(rule)] },
      ...rest.map((parts) => ({ parts })),
    ],
    shown: [
      // The time has no unit to work with, so the player adds it.
      ...(rule.appliesTo === 'time' && size?.is === 'amount'
        ? [size.items.map(({ text }) => text).join(', ')]
        : []),
      ...(rule.label === conditionLabel(rule.when) ? [] : [`“${rule.label}”`]),
    ],
  };
}

/** One breakdown for an action and its outcomes. Null when nothing is rolled. */
export function actionBreakdown(
  {
    roll,
    time,
    costs,
    contest,
    outcomes,
  }: Pick<SkillAction, 'roll' | 'time' | 'contest'> &
    Pick<SkillAction, 'costs'> & {
      readonly outcomes: readonly Omit<SkillAction['outcomes'][number], 'text'>[];
    },
  entry: EntryFields,
  context: EntryContext,
): Breakdown | null {
  if (!roll || roll.basis === 'prose_only') return null;
  const target: Part =
    roll.basis === 'other_skill'
      ? { is: 'what', items: [skillNamed(roll.skillName ?? '')], caption: 'roll' }
      : what(roll.basis === 'skill' ? ofSkill(entry) : attributeText(roll.attribute ?? ''), 'roll');
  return {
    rows: [
      { parts: [target, ...(roll.modifier ? [change(roll.modifier)] : [])] },
      ...outcomes.map((outcome): Row => {
        const value = outcome.amount && amountText(outcome.amount, context, false);
        return {
          parts: [
            when(`${outcome.on.replace('_', ' ')}${marginText(outcome) ?? ''}`, 'on'),
            value == null
              ? word(outcome.kind === 'note' ? 'text only' : outcome.kind)
              : amount(value, outcome.kind === 'note' ? 'amount' : outcome.kind),
          ],
        };
      }),
    ],
    shown: [
      ...(time ? [timeText(time, context, false)?.replace(/^takes /, '') ?? ''] : []),
      ...costs.map((cost) => costText(cost, context, false)?.replace(/^costs /, '') ?? ''),
      ...(contest ? [`${contest.kind} contest against ${contest.opponent}`] : []),
      ...(roll.notes ? [roll.notes] : []),
    ].filter(Boolean),
  };
}
/** Sheets know a specialty as "Survival/Desert". */
function skillNamed(name: string) {
  const slash = name.indexOf('/');
  return slash > 0 ? skillThing(name.slice(0, slash), name.slice(slash + 1)) : skillThing(name);
}

export function benefitBreakdown(
  { label, when: needs, effects }: RelativeLevelBenefit,
  phrases: readonly (readonly RelativeLevelBenefit['effects'][number][])[],
): Breakdown {
  const given = phrases.map((group) => bonusParts(group, false));
  const threshold = [
    ...(needs.minimumRelativeLevel === undefined
      ? []
      : [when(`attribute${signed(needs.minimumRelativeLevel)}`, 'needs')]),
    ...(needs.minimumAbsoluteLevel === undefined
      ? []
      : [when(`level ${plain(needs.minimumAbsoluteLevel)}`, 'needs')]),
    ...(needs.minimumPoints === undefined ? [] : [when(`${needs.minimumPoints} points`, 'needs')]),
    ...(needs.specialization === undefined ? [] : [when(needs.specialization, 'specialty')]),
  ];
  const [first, ...rest] = given.map(({ parts }) => parts);
  return {
    rows: [
      { parts: [...(first ?? [what(label, 'benefit')]), ...threshold] },
      ...rest.map((parts) => ({ parts })),
    ],
    shown: [...(effects.length ? [`“${label}”`] : []), ...given.flatMap(({ shown }) => shown)],
  };
}
