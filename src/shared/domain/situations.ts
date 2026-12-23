/**
 * Situations: the words after "when". The player says which ones are true and
 * the app does the arithmetic. The same words on a trait, a race, a skill or a
 * default are one situation. Pure; shared by server, sheet and rolls.
 */
import type { SkillOut } from '../schemas/skill.ts';
import type {
  NumericExpression,
  RuleInput,
  SkillModifierRule,
  SkillProcedures,
} from '../schemas/skillProcedures.ts';
import {
  KNOWN_TO_SHEET,
  type ModifierEvaluation,
  type RuleContext,
  evaluateModifiers,
  inputKey,
  predicateHolds,
} from './skillProcedures.ts';

// -------------------------------------------------------------------- keys

const hash = (text: string) => {
  let value = 0x811c9dc5;
  for (const char of text) value = Math.imul(value ^ (char.codePointAt(0) ?? 0), 0x01000193) >>> 0;
  return value.toString(36).padStart(6, '0').slice(-6);
};
/**
 * The stored key behind a printed name: "Beacon Ward" is beacon_ward. Words a
 * plain key cannot tell apart, such as "HP < 5" and "HP > 5", stay different.
 */
export function ruleKey(name: string, max: number): string {
  const text = name
    .normalize('NFKD')
    .replace(/\p{M}/gu, '')
    .replace(/[‐‑–−]/g, '-')
    .toLowerCase()
    .trim();
  const key = text
    .replace(/['‘’]/g, '')
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '');
  const exact = !/[^a-z0-9\s.,'‘’()/:;!?"“”_-]|(?:^|\s)-\s*\d/.test(text);
  if (key && exact && key.length <= max) return key;
  return `${key.slice(0, max - 7).replace(/_+$/, '') || 'x'}_${hash(text)}`;
}
/** The condition group a situation's words are stored under. */
export function situationKey(label: string): string {
  const key = ruleKey(label, 40);
  return /^[a-z]/.test(key) ? key : ruleKey(`when ${label}`, 40);
}

// ------------------------------------------------------------------- state

export interface SituationState {
  /** Condition groups that are on. */
  readonly on: ReadonlySet<string>;
  /** Numbers the player gave, by the words they answer. */
  readonly numbers: Readonly<Record<string, number>>;
  /** Amounts and alternatives the player picked, by rule. */
  readonly picks: Readonly<Record<string, number>>;
}
export const situationState = (on: Iterable<string> = []): SituationState => ({
  on: new Set(on),
  numbers: {},
  picks: {},
});

// ----------------------------------------------------- what a rule asks for

type Predicate = SkillModifierRule['when'][number];
export interface RuleHolder {
  readonly id: string;
  readonly procedures?: SkillProcedures | undefined;
}

/** Everything else the sheet answers by itself. A missing tech level is asked for. */
const isAsked = (input: RuleInput, known: RuleContext) =>
  !KNOWN_TO_SHEET.has(input.domain) ||
  (input.domain === 'tech_level' && known[inputKey(input)] === undefined);
const plain = (value: number) => (value < 0 ? `−${-value}` : String(value));

/** The words a condition is known by: "mounted", "unless mounted", "the wind is 12 or more". */
export function predicateWords({ input, operator, value }: Predicate): string {
  if (value === true) return input.label;
  if (value === false) return `unless ${input.label}`;
  const said = typeof value === 'number' ? plain(value) : value;
  const tail = operator === 'at_least' ? ' or more' : operator === 'at_most' ? ' or less' : '';
  return `${input.label} is ${operator === 'not_equals' ? 'not ' : ''}${said}${tail}`;
}
/** A value for which the condition holds. */
const satisfying = ({ operator, value }: Predicate) =>
  operator !== 'not_equals'
    ? value
    : typeof value === 'number'
      ? value + 1
      : typeof value === 'boolean'
        ? !value
        : `not ${value}`;

const numberInputs = (rule: SkillModifierRule): RuleInput[] => {
  const of = (expression: NumericExpression) =>
    expression.kind === 'input' ? [expression.input] : [];
  if (rule.value.kind === 'table') return [rule.value.input];
  return rule.value.kind === 'per_difference'
    ? [...of(rule.value.left), ...of(rule.value.right)]
    : [];
};
/**
 * Values asked for as a number: those an amount is worked out from, and those
 * compared in more than one way, where one answer settles every comparison.
 */
function askedNumbers(rules: readonly SkillModifierRule[], known: RuleContext) {
  const found = new Map<string, RuleInput>();
  const compared = new Map<string, Set<string>>();
  for (const rule of rules) {
    for (const input of numberInputs(rule)) found.set(inputKey(input), input);
    for (const predicate of rule.when) {
      if (typeof predicate.value !== 'number') continue;
      const id = inputKey(predicate.input);
      const ways = compared.get(id) ?? new Set();
      compared.set(id, ways.add(`${predicate.operator} ${predicate.value}`));
      if (ways.size > 1) found.set(id, predicate.input);
    }
  }
  return new Map([...found].filter(([, input]) => isAsked(input, known)));
}
export const numberKey = (label: string) => situationKey(label);

export type RuleAsk =
  | { readonly kind: 'flag'; readonly key: string; readonly label: string }
  | { readonly kind: 'number'; readonly key: string; readonly input: RuleInput };
/** What the player must say before a rule can count, in the order it is written. */
export function asksOf(
  rule: SkillModifierRule,
  rules: readonly SkillModifierRule[],
  known: RuleContext,
  numbers = askedNumbers(rules, known),
): RuleAsk[] {
  const asks: RuleAsk[] = [];
  const ask = (input: RuleInput) => {
    const key = numberKey(input.label);
    if (!asks.some((item) => item.kind === 'number' && item.key === key))
      asks.push({ kind: 'number', key, input });
  };
  for (const predicate of rule.when) {
    if (!isAsked(predicate.input, known)) continue;
    if (numbers.has(inputKey(predicate.input))) ask(predicate.input);
    else {
      const label = predicateWords(predicate);
      asks.push({ kind: 'flag', key: situationKey(label), label });
    }
  }
  for (const input of numberInputs(rule)) if (isAsked(input, known)) ask(input);
  return asks;
}
/** False when a fact on the sheet already rules it out. */
export const possible = (rule: SkillModifierRule, known: RuleContext) =>
  rule.when.every(
    (predicate) =>
      isAsked(predicate.input, known) ||
      predicateHolds(predicate, known[inputKey(predicate.input)]),
  );

// --------------------------------------------------------------- evaluation

export const pickKey = (holder: RuleHolder, rule: SkillModifierRule) =>
  rule.value.kind === 'reference' ? `reference:${rule.value.ruleKey}` : `${holder.id}:${rule.id}`;
/** The value of a range closest to no change. */
export const mildest = ({ minimum, maximum }: { minimum: number; maximum: number }) =>
  Math.max(minimum, Math.min(maximum, 0));

/** A contest rule on an ordinary roll counts only when the player says it is a contest. */
export function needsPick(
  rule: SkillModifierRule,
  rules: readonly SkillModifierRule[],
  known: RuleContext,
  contest = true,
): boolean {
  const asks = asksOf(rule, rules, known);
  if (rule.appliesTo === 'contest' && !contest)
    return (
      !asks.length ||
      rules.some(
        (other) =>
          other.appliesTo === 'task_roll' &&
          asksOf(other, rules, known).some(({ key }) => asks.some((ask) => ask.key === key)),
      )
    );
  return (
    !asks.length &&
    (rule.value.kind === 'range' ||
      rule.value.kind === 'reference' ||
      rule.stacking === 'exclusive_group')
  );
}

/** Works out a skill's When rules for what the player has said. Nothing unsaid counts. */
export function evaluateRules(
  holder: RuleHolder,
  known: RuleContext,
  state: SituationState,
  { contest = true }: { contest?: boolean } = {},
): ModifierEvaluation[] {
  const rules = holder.procedures?.modifiers ?? [];
  if (!rules.length) return [];
  const numbers = askedNumbers(rules, known);
  const context: Record<string, boolean | string | number> = { ...known };
  for (const [id, input] of numbers) {
    const given = state.numbers[numberKey(input.label)];
    if (given !== undefined) context[id] = given;
  }
  for (const { when } of rules)
    for (const predicate of when) {
      const id = inputKey(predicate.input);
      if (context[id] !== undefined || numbers.has(id) || !isAsked(predicate.input, known))
        continue;
      if (state.on.has(situationKey(predicateWords(predicate))))
        context[id] = satisfying(predicate);
    }
  const choices: Record<string, number> = {};
  const references: Record<string, number> = {};
  const counted = rules.filter((rule) => {
    const picked = state.picks[pickKey(holder, rule)];
    const waits = needsPick(rule, rules, known, contest);
    if (waits && picked === undefined) return false;
    if (rule.value.kind === 'range') choices[rule.id] = picked ?? mildest(rule.value);
    if (rule.value.kind === 'reference') references[rule.value.ruleKey] = picked ?? 0;
    return true;
  });
  const first = evaluateModifiers(counted, context, choices, references);
  if (!counted.some(({ stacking }) => stacking === 'exclusive_group')) return first;
  // Alternatives release each other as they are pressed; one the player said comes first.
  const chosen = new Map<string, ModifierEvaluation>();
  for (const entry of first) {
    const { rule } = entry;
    if (rule.stacking !== 'exclusive_group' || entry.reason !== 'Choose an alternative') continue;
    const group = `${rule.appliesTo}:${rule.group}`;
    if (!chosen.has(group)) chosen.set(group, entry);
  }
  for (const { rule } of chosen.values()) choices[`exclusive:${rule.id}`] = 1;
  return evaluateModifiers(counted, context, choices, references);
}

/** The mildest number that makes a difference, so a pressed chip does something at once. */
export function startingNumber(
  holder: RuleHolder,
  input: RuleInput,
  known: RuleContext,
  state: SituationState,
): number {
  const id = inputKey(input);
  const rules = (holder.procedures?.modifiers ?? []).filter(
    (rule) =>
      possible(rule, known) &&
      [...numberInputs(rule), ...rule.when.map((item) => item.input)].some(
        (item) => inputKey(item) === id,
      ),
  );
  // Judge each rule as if the rest of what it asks were already true.
  const said = {
    ...state,
    on: new Set([
      ...state.on,
      ...rules.flatMap((rule) =>
        asksOf(rule, holder.procedures?.modifiers ?? [], known).flatMap((ask) =>
          ask.kind === 'flag' ? [ask.key] : [],
        ),
      ),
    ]),
  };
  const edges = rules.flatMap(({ when, value }) => [
    ...when.flatMap((item) =>
      inputKey(item.input) === id && typeof item.value === 'number' ? [item.value] : [],
    ),
    ...(value.kind === 'table'
      ? value.rows.flatMap((row) => [row.minimum, row.maximum]).filter((n) => Math.abs(n) < 10000)
      : []),
  ]);
  let best = 1;
  let size = Number.POSITIVE_INFINITY;
  for (const number of new Set([...Array.from({ length: 101 }, (_, n) => n), ...edges])) {
    const change = Math.abs(
      evaluateRules(
        { id: holder.id, procedures: { modifiers: rules, actions: [], benefits: [] } },
        known,
        {
          ...said,
          numbers: { ...said.numbers, [numberKey(input.label)]: number },
        },
      ).reduce((sum, entry) => sum + (entry.applied ? (entry.value ?? 0) : 0), 0),
    );
    if (change > 0 && change < size) {
      best = number;
      size = change;
    }
  }
  return best;
}

// ----------------------------------------------------------------- catalog

export interface Declared {
  readonly group?: string | undefined;
  readonly label?: string | undefined;
  /** A short name written for the roll, used when nothing else shares the situation. */
  readonly shownAs?: string | undefined;
  /** Changes a number on the sheet, not only a roll. */
  readonly sheet: boolean;
}
export interface Situation {
  readonly group: string;
  readonly label: string;
  /** Every stored group with these words; any of them switches it on. */
  readonly groups: string[];
  readonly active: boolean;
  readonly sheet: boolean;
}
const labelOf = ({ group = '', label }: Declared) => label ?? group.replace(/_+/g, ' ').trim();
/** The situation a declaration belongs to: its words, or its stored group when it has none. */
export const conditionKey = ({ group, label }: Pick<Declared, 'group' | 'label'>) =>
  label === undefined ? (group ?? '') : situationKey(label);

/**
 * The words decide what is one situation. Older entries can store them under a
 * group of another name, which still switches them on.
 */
export function situationGroups(declared: readonly Declared[]) {
  const labels = new Map(
    declared.flatMap(({ group, label }) =>
      group !== undefined && label !== undefined ? [[group, label] as const] : [],
    ),
  );
  /** A declaration without words is called what the rest of its group is called. */
  const named = (item: Declared): Declared =>
    item.label === undefined && item.group !== undefined && labels.has(item.group)
      ? { ...item, label: labels.get(item.group) }
      : item;
  const keys = new Set(declared.map((item) => conditionKey(named(item))));
  const older = new Map<string, Set<string>>();
  for (const item of declared) {
    const { group } = item;
    const key = conditionKey(named(item));
    if (group !== undefined && group !== key && (!keys.has(group) || item.label === undefined))
      older.set(group, (older.get(group) ?? new Set()).add(key));
  }
  return {
    named,
    /** Stored names that switch a situation on. */
    names: (key: string) => [
      key,
      ...[...older].flatMap(([group, of]) => (of.has(key) && !keys.has(group) ? [group] : [])),
    ],
    /** What is on, by situation. A declaration without words also answers to its group. */
    expand(stored: Iterable<string>): ReadonlySet<string> {
      const on = new Set<string>();
      for (const name of stored)
        for (const key of keys.has(name) ? [name] : (older.get(name) ?? [name])) on.add(key);
      for (const [group, of] of older) if ([...of].some((key) => on.has(key))) on.add(group);
      return on;
    },
  };
}
export type SituationGroups = ReturnType<typeof situationGroups>;

export function listSituations(
  declared: readonly Declared[],
  groups: SituationGroups,
  on: ReadonlySet<string>,
): Situation[] {
  const found = new Map<string, Declared[]>();
  for (const item of declared.map(groups.named)) {
    const key = conditionKey(item);
    found.set(key, [...(found.get(key) ?? []), item]);
  }
  return [...found]
    .map(([group, items]) => {
      const [first] = items as [Declared];
      return {
        group,
        label: (items.length === 1 ? first.shownAs : undefined) ?? labelOf(first),
        groups: groups.names(group),
        active: on.has(group),
        sheet: items.some(({ sheet }) => sheet),
      };
    })
    .sort((a, b) => a.label.localeCompare(b.label));
}
/** The stored list after one situation is switched. Its alternatives go off with it coming on. */
export function switchSituation(
  stored: readonly string[],
  situations: readonly Situation[],
  group: string,
  on: boolean,
  released: ReadonlySet<string> = new Set(),
): string[] {
  const names = new Set(situations.flatMap(({ groups }) => groups));
  const known = situations.filter(({ group: key, active }) =>
    key === group ? on : active && !(on && released.has(key)),
  );
  return [
    ...stored.filter((name) => !names.has(name) && name !== group),
    ...known.map((item) => item.group),
    ...(on && !names.has(group) ? [group] : []),
  ];
}

/** Situations a skill's When rules ask about. */
export function ruleSituations(holder: RuleHolder, known: RuleContext): Declared[] {
  const rules = holder.procedures?.modifiers ?? [];
  const numbers = askedNumbers(rules, known);
  return rules
    .filter((rule) => possible(rule, known))
    .flatMap((rule) => {
      const asks = asksOf(rule, rules, known, numbers);
      const written = rule.when.map(predicateWords).join(', and when ');
      return asks.flatMap((ask) =>
        ask.kind === 'flag'
          ? [
              {
                label: ask.label,
                ...(rule.when.length === 1 && rule.label !== written
                  ? { shownAs: rule.label }
                  : {}),
                sheet: rule.appliesTo === 'base_level',
              },
            ]
          : [],
      );
    });
}

/** Situations that cannot be true together: turning one on turns the others off. */
export function alternatives(
  skills: readonly Pick<SkillOut, 'id' | 'procedures' | 'procedureContext' | 'defaults'>[],
) {
  const pairs = new Map<string, Set<string>>();
  const together = (keys: readonly string[]) => {
    for (const key of keys)
      for (const other of keys)
        if (key !== other) pairs.set(key, (pairs.get(key) ?? new Set()).add(other));
  };
  for (const skill of skills) {
    const answers = new Map<string, Set<string>>();
    const groups = new Map<string, string[][]>();
    const rules = skill.procedures?.modifiers ?? [];
    const known = skill.procedureContext ?? {};
    for (const rule of rules) {
      for (const predicate of rule.when) {
        if (typeof predicate.value === 'number') continue;
        const id = inputKey(predicate.input);
        const key = situationKey(predicateWords(predicate));
        answers.set(id, (answers.get(id) ?? new Set()).add(key));
      }
      if (rule.stacking !== 'exclusive_group' || !possible(rule, known)) continue;
      // Only what the player answers can be switched off; the sheet settles the rest.
      const said = asksOf(rule, rules, known).flatMap((ask) =>
        ask.kind === 'flag' ? [ask.key] : [],
      );
      const group = `${rule.appliesTo}:${rule.group}`;
      groups.set(group, [...(groups.get(group) ?? []), said]);
    }
    for (const rows of groups.values())
      for (const one of rows)
        for (const other of rows) {
          // What both wait for does not tell them apart.
          const mine = one.find((key) => !other.includes(key));
          const theirs = other.find((key) => !one.includes(key));
          if (mine && theirs) together([mine, theirs]);
        }
    const tasks = (skill.defaults ?? []).flatMap(({ conditions = [] }) =>
      conditions.flatMap((item) => (item.kind === 'task' ? [situationKey(item.task)] : [])),
    );
    for (const keys of [...answers.values(), tasks]) together([...new Set(keys)]);
  }
  return pairs;
}
