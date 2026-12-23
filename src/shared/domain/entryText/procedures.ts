/** "When", "Action" and "Benefit" lines of a skill. Together they own its procedures. */
import type { SituationalModifier } from '../../schemas/skill.ts';
import type {
  RelativeLevelBenefit,
  RuleInput,
  SkillAction,
  SkillModifierRule,
  SkillProcedures,
} from '../../schemas/skillProcedures.ts';
import { sameRule } from '../ruleText.ts';
import { withLegacyModifiers } from '../skillProcedures.ts';
import { oneClause } from './clauses.ts';
import { type EntryFields, type EntryLine, entryLine } from './contract.ts';
import { phrases, together } from './effects.ts';
import { markAction, readAction, writeAction } from './procedures/actions.ts';
import { readBenefit, writeBenefit } from './procedures/benefits.ts';
import { actionBreakdown, benefitBreakdown, whenBreakdown } from './procedures/marks.ts';
import { readModifier, sameCondition, writeModifier } from './procedures/modifiers.ts';
import {
  fold,
  inputsOf,
  isAskedInput,
  keyFrom,
  mapInputs,
  sameInputKey,
  sameTitle,
} from './procedures/phrases.ts';

/** Older skills keep simple choices in a list of their own, copied into the procedures. */
const oldChoices = (entry: EntryFields) =>
  (entry.situationalModifiers as readonly SituationalModifier[] | null | undefined) ?? [];
const copiesOf = (choices: readonly SituationalModifier[]) =>
  withLegacyModifiers(undefined, choices).modifiers;
const COPY_ID = /^legacy-\d+$/;

const proceduresOf = (entry: EntryFields): SkillProcedures =>
  (entry.procedures as SkillProcedures | null | undefined) ??
  withLegacyModifiers(undefined, oldChoices(entry));

/** Keeps each stored id once and gives every other rule one made from its name. */
function withIds<T extends { readonly id: string; readonly label: string }>(
  rules: readonly T[],
  reserved: RegExp | null = null,
): T[] {
  const used = new Set<string>();
  const kept = rules.map(({ id }) => {
    if (!id || used.has(id) || reserved?.test(id)) return false;
    used.add(id);
    return true;
  });
  return rules.map((rule, index) => {
    if (kept[index]) return rule;
    const base = keyFrom(rule.label);
    let id = base;
    for (let count = 2; used.has(id); count++) id = `${base}_${count}`;
    used.add(id);
    return { ...rule, id };
  });
}
/** A new line asking what a stored rule already asks shares its answer. */
function withSharedInputs<T>(rules: readonly T[], entry: EntryFields): T[] {
  const asked = inputsOf(proceduresOf(entry)).filter(
    (input) => isAskedInput(input) && !COPY_ID.test(input.key),
  );
  const share = (input: RuleInput): RuleInput => {
    if (!isAskedInput(input) || asked.some((item) => sameInputKey(item, input))) return input;
    const same = asked.find((item) => fold(item.label) === fold(input.label));
    return same ? { ...same, label: input.label } : input;
  };
  return rules.map((rule) => mapInputs(rule, share));
}

interface When {
  readonly rule: SkillModifierRule;
  /** Set when the rule comes from the older list, which is then where it is stored. */
  readonly choice?: SituationalModifier;
}
/** The older form of a rule, or null when it says more than the older list can hold. */
function asChoice(rule: SkillModifierRule, stored: SituationalModifier) {
  if (rule.value.kind !== 'fixed') return null;
  const { value } = rule.value;
  const choice = { ...stored, name: rule.label, modifier: value };
  const [copy] = copiesOf([choice]);
  const input = rule.when[0]?.input;
  const same =
    Number.isInteger(value) &&
    Math.abs(value) <= 50 &&
    rule.label.length <= 160 &&
    rule.when.length === 1 &&
    input !== undefined &&
    isAskedInput(input) &&
    sameRule(
      mapInputs({ ...rule, id: '' }, ({ label }) => label),
      mapInputs({ ...copy, id: '' }, ({ label }) => label),
    );
  return same ? choice : null;
}

const whenLine = entryLine<When>({
  id: 'when',
  label: 'When',
  owns: ['procedures', 'situationalModifiers'],
  repeats: true,
  suggests: ['skills', 'traits'],
  examples: [
    {
      text: 'the beacon lens is cracked: −2 to the roll',
      means: 'The player presses this in the roll when it is so.',
    },
    {
      text: 'the light is poor: −1 to −5 to the roll, only the lowest of the visibility modifiers counts',
      means: 'The amount is chosen when rolling, and it does not add to others of its group.',
    },
    {
      text: 'always: −1 to the roll for every 2 points of the wind speed minus 10, never above 0',
      means: 'The modifier is worked out from a number the player enters.',
    },
    {
      text: 'the target is moving: −1 to the roll when the distance is 0 to 5, −3 when it is 6 or more',
      means: 'A small table, looked up by one number.',
    },
  ],
  marks: oneClause(({ rule }, { entry, context }) => whenBreakdown(rule, entry, context)),
  rules: (entry) => {
    const choices = oldChoices(entry);
    const copies = copiesOf(choices);
    const own = proceduresOf(entry).modifiers.filter(
      (rule) => !copies.some((copy) => sameRule(copy, rule)),
    );
    return [
      ...own.map((rule) => ({ rule })),
      ...copies.map((rule, index) => ({ rule, choice: choices[index] as SituationalModifier })),
    ];
  },
  write: ({ rule }, context) => writeModifier(rule, context),
  read: (text, context, stored) => {
    if (stored && writeModifier(stored.rule, context) === text.trim())
      return { ok: true, value: stored, links: [] };
    const read = readModifier(text, context, stored?.rule);
    if (!read.ok) return read;
    if (!stored?.choice) return { ...read, value: { rule: read.value } };
    const choice = asChoice(read.value, stored.choice);
    if (choice) return { ...read, value: { rule: read.value, choice } };
    // It now says more than the older list holds, so it becomes a rule of its own.
    const own = readModifier(text, context, undefined);
    const { sourceText } = stored.rule;
    return own.ok
      ? { ...own, value: { rule: { ...own.value, ...(sourceText ? { sourceText } : {}) } } }
      : own;
  },
  fields: (rules, entry) => {
    const choices = rules.flatMap(({ choice }) => choice ?? []);
    const own = rules.filter(({ choice }) => !choice).map(({ rule }) => rule);
    return {
      procedures: {
        ...proceduresOf(entry),
        modifiers: [
          ...withIds(withSharedInputs(own, entry), choices.length ? COPY_ID : null),
          ...copiesOf(choices),
        ],
      },
      situationalModifiers: choices,
    };
  },
  continues: (text, rules) => {
    const found = rules.filter(({ rule }) => sameCondition(text, rule.when));
    return found.length === 1 ? found[0] : undefined;
  },
});

const actionLine = entryLine<SkillAction>({
  id: 'action',
  label: 'Action',
  owns: [],
  repeats: true,
  suggests: ['skills'],
  examples: [
    {
      text: 'Examine a beacon pulse: takes 10 minutes; roll the skill; success: the GM names a likely pattern; failure: the reading is misleading.',
      means: 'Something the skill is used for, with its time, its roll and what happens.',
    },
    {
      text: 'Bandage a wound: takes 1 minute; costs 2 bandages; roll the skill at −2; success by 5 or more, healing 2: The bleeding stops. Failure: No help.',
      means: 'A cost, a modifier, and a better result for succeeding by 5 or more.',
    },
    {
      text: 'Slip past the lookout: roll the skill; quick contest against Perception; success: reach cover unseen.',
      means: 'The opponent rolls too, against Perception.',
    },
    {
      text: 'Name a rare plant: roll Naturalist at +1; critical failure: "Poison; roll again: the GM decides."',
      means: 'Another skill is rolled. Double quotes keep the words of an outcome together.',
    },
  ],
  marks: (written) => markAction(written, actionBreakdown),
  rules: (entry) => proceduresOf(entry).actions,
  write: writeAction,
  read: (text, context, stored) =>
    stored && writeAction(stored, context) === text.trim()
      ? { ok: true, value: stored, links: [] }
      : readAction(text, context, stored),
  fields: (actions, entry) => ({
    procedures: { ...proceduresOf(entry), actions: withIds(withSharedInputs(actions, entry)) },
  }),
  continues: sameTitle,
});

const benefitLine = entryLine<RelativeLevelBenefit>({
  id: 'benefit',
  label: 'Benefit',
  owns: [],
  repeats: true,
  suggests: ['skills'],
  examples: [
    {
      text: 'Practiced herbalist: at attribute+2 or better; gives +1 to Naturalist',
      means: 'Gained when the skill is at least 2 above its attribute.',
    },
    {
      text: 'Known to the guild: at level 14 or better and with 8 points or more',
      means: 'Both are needed. It changes no numbers; the description says what it means.',
    },
  ],
  marks: oneClause((benefit) => benefitBreakdown(benefit, phrases(benefit.effects, together))),
  rules: (entry) => proceduresOf(entry).benefits,
  write: writeBenefit,
  read: (text, context, stored) =>
    stored && writeBenefit(stored, context) === text.trim()
      ? { ok: true, value: stored, links: [] }
      : readBenefit(text, context, stored),
  fields: (benefits, entry) => ({
    procedures: { ...proceduresOf(entry), benefits: withIds(benefits) },
  }),
  continues: sameTitle,
});

export const procedureLines: readonly EntryLine[] = [whenLine, actionLine, benefitLine];
