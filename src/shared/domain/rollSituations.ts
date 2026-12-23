/**
 * Which situations matter to one number, and what each would change. Nothing is
 * mapped by hand: the sheet is rebuilt with a situation on, and if the number
 * moves the situation is offered. Totals always come from a whole rebuild, so no
 * change is counted twice.
 */
import type { DamageDice } from '../constants/damage.ts';
import type { CharacterDetail, CharacterSituation } from '../schemas/character.ts';
import type { SkillOut } from '../schemas/skill.ts';
import type {
  NumericExpression,
  RuleInput,
  SkillModifierRule,
} from '../schemas/skillProcedures.ts';
import {
  type SituationState,
  alternatives,
  asksOf,
  evaluateRules,
  mildest,
  needsPick,
  numberKey,
  pickKey,
  possible,
  situationKey,
  situationState,
  startingNumber,
  switchSituation,
} from './situations.ts';
import { KNOWN_TO_SHEET, type RuleContext, inputKey } from './skillProcedures.ts';

/** A sheet that can be worked out again for other situations. Without `rebuild` only When rules change. */
export type SituationSheet = CharacterDetail & {
  readonly rebuild?: (state: SituationState) => CharacterDetail;
};

export const signed = (value: number) => `${value < 0 ? '−' : '+'}${Math.abs(value)}`;

// ------------------------------------------------------------------- views

interface Views {
  /** Groups that change more than a roll. */
  readonly groups: ReadonlySet<string>;
  /** What is left on, as a key. */
  readonly now: string;
  readonly byKey: Map<string, CharacterDetail>;
}
const viewsBySheet = new WeakMap<object, Views>();
/** Kept while `rebuild` stays the same, which outlives a change of HP or of what is left on. */
const built = new WeakMap<object, Map<string, CharacterDetail>>();
const released = new WeakMap<object, ReadonlyMap<string, ReadonlySet<string>>>();
const alternativesOf = (sheet: SituationSheet) => {
  const known = released.get(sheet) ?? alternatives(sheet.skills);
  released.set(sheet, known);
  return known;
};
const NONE: ReadonlySet<string> = new Set();
/** Situations that go off when this one comes on. */
export const releasedBy = (sheet: SituationSheet, group: string) =>
  alternativesOf(sheet).get(group) ?? NONE;

/** The situations left on, as one roll starts with them. */
export const leftOn = (sheet: SituationSheet): SituationState =>
  situationState((sheet.situations ?? []).flatMap(({ group, active }) => (active ? [group] : [])));

const viewKey = (groups: ReadonlySet<string>, { on, numbers, picks }: SituationState) =>
  JSON.stringify([
    [...on].filter((group) => groups.has(group)).sort(),
    Object.entries(numbers).sort(),
    Object.entries(picks).sort(),
  ]);
function viewsOf(sheet: SituationSheet): Views {
  const known = viewsBySheet.get(sheet);
  if (known) return known;
  const groups = new Set(
    (sheet.situations ?? []).flatMap(({ group, sheet: changes }) => (changes ? [group] : [])),
  );
  const views = { groups, now: viewKey(groups, leftOn(sheet)), byKey: new Map() };
  viewsBySheet.set(sheet, views);
  return views;
}
/** The whole sheet for these situations. Each is calculated once while its inputs stay the same. */
export function sheetFor(sheet: SituationSheet, state: SituationState): CharacterDetail {
  const { rebuild } = sheet;
  if (!rebuild) return sheet;
  const { groups, now, byKey } = viewsOf(sheet);
  const key = viewKey(groups, state);
  if (key === now) return sheet;
  const known = byKey.get(key);
  if (known) return known;
  const lasting = built.get(rebuild) ?? new Map<string, CharacterDetail>();
  built.set(rebuild, lasting);
  const calculated = lasting.get(key) ?? rebuild(state);
  // Numbers the player types have no end, so those views go with their sheet.
  if (!Object.keys(state.numbers).length && !Object.keys(state.picks).length)
    lasting.set(key, calculated);
  const { combat, activeConditionGroups, revision, updatedAt } = sheet;
  const view = { ...calculated, combat, activeConditionGroups, revision, updatedAt };
  byKey.set(key, view);
  return view;
}

export function withFlag(
  sheet: SituationSheet,
  state: SituationState,
  group: string,
  on: boolean,
): SituationState {
  const next = new Set(state.on);
  if (on) {
    for (const other of releasedBy(sheet, group)) next.delete(other);
    next.add(group);
  } else next.delete(group);
  return { ...state, on: next };
}

/**
 * The stored groups after a situation is switched. Every door to the list goes through here.
 * An older name shared by several situations switches them all.
 */
export function storedAfter(
  sheet: SituationSheet,
  stored: readonly string[],
  name: string,
  on: boolean,
): string[] {
  const situations = sheet.situations ?? [];
  const named = situations.some(({ group }) => group === name)
    ? []
    : situations.flatMap(({ group, groups }) => (groups.includes(name) ? [group] : []));
  return (named.length ? named : [name]).reduce<string[]>(
    (list, group) =>
      switchSituation(
        list,
        situations.map((item) => ({
          ...item,
          active: item.groups.some((other) => list.includes(other)),
        })),
        group,
        on,
        releasedBy(sheet, group),
      ),
    [...stored],
  );
}
/**
 * A roll's situations with what has been left on, or ended, on the sheet since.
 * The newer choice wins, and what was only said in the roll stays.
 */
export function since(
  sheet: SituationSheet,
  state: SituationState,
  then: ReadonlySet<string>,
): SituationState {
  const { on: now } = leftOn(sheet);
  let next = state;
  for (const group of then) if (!now.has(group)) next = withFlag(sheet, next, group, false);
  for (const group of now) if (!then.has(group)) next = withFlag(sheet, next, group, true);
  return next;
}

/** Changes alone, with every other situation on, or as things stand: a +1 lost to rounding still shows. */
function moves(
  sheet: SituationSheet,
  now: SituationState,
  press: (state: SituationState) => SituationState,
  number: (state: SituationState) => string,
) {
  const all = situationState(
    (sheet.situations ?? []).flatMap((item) => (item.sheet ? [item.group] : [])),
  );
  return [situationState(), now, all].some((state) => {
    const without = unpress(sheet, state, press);
    return number(press(without)) !== number(without);
  });
}
/** The same state without what a press would add, or turn off. */
function unpress(
  sheet: SituationSheet,
  state: SituationState,
  press: (state: SituationState) => SituationState,
): SituationState {
  const added = press(situationState());
  const off = new Set([...added.on].flatMap((key) => [key, ...releasedBy(sheet, key)]));
  const drop = (values: Readonly<Record<string, number>>, gone: object) =>
    Object.fromEntries(Object.entries(values).filter(([key]) => !(key in gone)));
  return {
    on: new Set([...state.on].filter((key) => !off.has(key))),
    numbers: drop(state.numbers, added.numbers),
    picks: drop(state.picks, added.picks),
  };
}

/** True for a skill without a level that a task or fact would give one. */
export function canGainLevel(sheet: SituationSheet, skill: SkillOut | undefined): boolean {
  if (!skill || skill.level !== null) return false;
  const offered = new Set((sheet.situations ?? []).map(({ group }) => group));
  return defaultConditions(skill).some((key) => offered.has(key));
}
/** The tasks and facts a skill's defaults wait for. */
const defaultConditions = (skill: SkillOut | undefined) =>
  (skill?.defaults ?? []).flatMap(({ conditions = [] }) =>
    conditions.flatMap((item) =>
      item.kind === 'task'
        ? [situationKey(item.task)]
        : item.kind === 'character_fact'
          ? [situationKey(item.fact)]
          : [],
    ),
  );

// ------------------------------------------------------ numbers on the sheet

export interface StandingChange {
  readonly situation: CharacterSituation;
  /** What switching it changes now; null when there is no number without it. */
  readonly change: number | null;
  /** The number with it on. */
  readonly gives: number | null;
}
export interface Standing {
  readonly changes: readonly StandingChange[];
  /** What the situations that are on add up to. */
  readonly added: number;
}
const offeredOn = (sheet: SituationSheet) =>
  sheet.rebuild ? (sheet.situations ?? []).filter((item) => item.sheet) : [];
interface Probe {
  readonly situation: CharacterSituation;
  readonly without: CharacterDetail;
  readonly given: CharacterDetail;
  /** Sheets that differ by this situation alone, off and on. */
  readonly pairs: readonly (readonly [CharacterDetail, CharacterDetail])[];
}
const probes = new WeakMap<object, readonly Probe[]>();
/** The sheets every number is judged by. They are the same for all of them. */
function probesOf(sheet: SituationSheet): readonly Probe[] {
  const known = probes.get(sheet);
  if (known) return known;
  const offered = offeredOn(sheet);
  const now = leftOn(sheet);
  const contexts = [situationState(), now, situationState(offered.map(({ group }) => group))];
  const at = (state: SituationState) => sheetFor(sheet, state);
  const found = offered.map((situation): Probe => {
    const press = (state: SituationState) => withFlag(sheet, state, situation.group, true);
    return {
      situation,
      without: at(situation.active ? withFlag(sheet, now, situation.group, false) : now),
      given: at(situation.active ? now : press(now)),
      pairs: contexts.map((state) => {
        const without = unpress(sheet, state, press);
        return [at(without), at(press(without))];
      }),
    };
  });
  probes.set(sheet, found);
  return found;
}
export function standingOf(
  sheet: SituationSheet,
  value: (detail: CharacterDetail) => number | null,
): Standing {
  const values = new Map<CharacterDetail, number | null>();
  const at = (detail: CharacterDetail) => {
    const known = values.get(detail);
    if (known !== undefined) return known;
    const found = value(detail);
    values.set(detail, found);
    return found;
  };
  const changes = probesOf(sheet).flatMap(({ situation, without, given, pairs }) => {
    if (pairs.every(([off, on]) => Object.is(at(off), at(on)))) return [];
    const [before, gives] = [at(without), at(given)];
    return [
      { situation, gives, change: before === null || gives === null ? null : gives - before },
    ];
  });
  if (!changes.some(({ situation }) => situation.active)) return { changes, added: 0 };
  const total = at(sheet);
  const base = at(sheetFor(sheet, situationState()));
  return { changes, added: total === null || base === null ? 0 : total - base };
}
/** Situations that also change a skill's own roll, where its level alone would mislead. */
export function rollSituationsOf(skill: SkillOut): ReadonlySet<string> {
  const rules = skill.procedures?.modifiers ?? [];
  const known = skill.procedureContext ?? {};
  return new Set(
    rules
      .filter((rule) => rule.appliesTo === 'task_roll' && possible(rule, known))
      .flatMap((rule) => asksOf(rule, rules, known).map(({ key }) => key)),
  );
}
/** "10; 9 mounted; 11 on open water", for a page nobody can press. */
export function standingText(
  sheet: SituationSheet,
  value: (detail: CharacterDetail) => number | null,
  {
    print = String,
    most = Number.POSITIVE_INFINITY,
    except = NONE,
  }: {
    print?: (value: number) => string;
    /** Each situation is a calculation of the whole sheet; past this many they are left out. */
    most?: number;
    except?: ReadonlySet<string>;
  } = {},
): string | null {
  const now = value(sheet);
  const start = leftOn(sheet);
  const others = offeredOn(sheet)
    .filter(({ active }) => !active)
    .slice(0, most)
    .flatMap(({ group, label }) => {
      if (except.has(group)) return [];
      const press = (state: SituationState) => withFlag(sheet, state, group, true);
      const gives = value(sheetFor(sheet, press(start)));
      // An alternative going off is not something this one gives.
      return gives === null ||
        gives === now ||
        gives === value(sheetFor(sheet, unpress(sheet, start, press)))
        ? []
        : [`${print(gives)} ${label}`];
    });
  if (now === null && !others.length) return null;
  return [now === null ? '—' : print(now), ...others].join('; ');
}

// ------------------------------------------------------------------- rolls

export interface RollNumbers {
  /** Null while there is no level to roll against. */
  readonly target: number | null;
  readonly damage?: { readonly dice: DamageDice; readonly unconvertedDice?: DamageDice } | null;
  readonly accuracy?: number;
  /** The skill being used, whose When lines count. */
  readonly skill?: SkillOut | undefined;
}
export interface RollSource {
  readonly from: (detail: CharacterDetail) => RollNumbers;
  /** `skill` rolls also show what changes damage or the time; an active defense is not a skill roll. */
  readonly rolls: 'skill' | 'attack' | 'defense' | 'damage';
  readonly contest?: boolean;
  /** Numbers an action's time, costs or results are worked out from. */
  readonly amounts?: readonly NumericExpression[];
}
type Applies = SkillModifierRule['appliesTo'];
const FITS: Record<RollSource['rolls'], readonly Applies[]> = {
  skill: ['task_roll', 'contest', 'base_level', 'damage', 'time'],
  attack: ['task_roll', 'contest', 'base_level'],
  defense: ['base_level'],
  damage: ['damage'],
};
const COUNTS: Record<RollSource['rolls'], readonly Applies[]> = {
  skill: ['task_roll', 'contest'],
  attack: ['task_roll', 'contest'],
  defense: [],
  damage: [],
};

export interface RollTotals {
  readonly detail: CharacterDetail;
  readonly numbers: RollNumbers;
  readonly target: number | null;
  /** Flat adds from When lines, for a damage roll. */
  readonly adds: number;
  readonly time: number;
}
export function rollTotals(
  sheet: SituationSheet,
  state: SituationState,
  source: RollSource,
): RollTotals {
  const detail = sheetFor(sheet, state);
  const all = source.from(detail);
  // An attack knows its damage too; each roll is judged by the number it rolls.
  const numbers: RollNumbers =
    source.rolls === 'damage'
      ? { target: null, damage: all.damage ?? null, skill: all.skill }
      : { ...all, damage: null };
  const { skill } = numbers;
  const entries = skill
    ? evaluateRules(skill, skill.procedureContext ?? {}, state, {
        contest: source.contest === true,
      })
    : [];
  const sum = (applies: readonly Applies[]) =>
    entries.reduce(
      (total, { applied, rule, value }) =>
        total + (applied && applies.includes(rule.appliesTo) ? (value ?? 0) : 0),
      0,
    );
  return {
    detail,
    numbers,
    target: numbers.target === null ? null : numbers.target + sum(COUNTS[source.rolls]),
    adds: sum(['damage']),
    time: sum(['time']),
  };
}
const adjust = (dice: DamageDice, adds: number) => ({ dice: dice.dice, adds: dice.adds + adds });
/** The dice to roll before any conversion, with what the situations add. */
export function rollDice({ numbers: { damage }, adds }: RollTotals): DamageDice | null {
  return damage ? adjust(damage.unconvertedDice ?? damage.dice, adds) : null;
}

export interface ChipStep {
  readonly key: string;
  /** "damage" or "time" when the amount is not for the roll itself. */
  readonly of?: string | undefined;
  readonly value: number;
  readonly minimum: number;
  readonly maximum: number;
}
export interface RollChip {
  readonly id: string;
  readonly label: string;
  readonly on: boolean;
  /** Always counts; the sheet settled it. */
  readonly locked?: true;
  /** "−2", "level 11", "time −2" */
  readonly amount?: string | undefined;
  /** The number the player gives. */
  readonly number?: number | undefined;
  /** Amounts the player picks. */
  readonly steps: readonly ChipStep[];
  /** It is on and changes the time, wherever its amount is shown. */
  readonly time?: boolean | undefined;
  readonly press: (state: SituationState) => SituationState;
}

const without = (values: Readonly<Record<string, number>>, key: string) =>
  Object.fromEntries(Object.entries(values).filter(([name]) => name !== key));
export const withoutNumber = (state: SituationState, id: string): SituationState => ({
  ...state,
  numbers: without(state.numbers, id),
});
export const withNumber = (state: SituationState, id: string, value: number): SituationState => ({
  ...state,
  numbers: { ...state.numbers, [id]: value },
});
export const withPick = (state: SituationState, key: string, value: number): SituationState => ({
  ...state,
  picks: { ...state.picks, [key]: value },
});
const togglePick = (state: SituationState, key: string, value: number): SituationState =>
  key in state.picks ? { ...state, picks: without(state.picks, key) } : withPick(state, key, value);

function diceChange(from: DamageDice, to: DamageDice): string | null {
  const dice = to.dice - from.dice;
  const adds = to.adds - from.adds;
  if (!dice && !adds) return null;
  return dice ? `${signed(dice)}d${adds ? signed(adds) : ''}` : signed(adds);
}
/** What changed between two states of one roll, in the words of a chip. */
function changesOf(from: RollTotals, to: RollTotals, source: RollSource): string[] {
  const [before, after] = [rollDice(from), rollDice(to)];
  const accuracy = (to.numbers.accuracy ?? 0) - (from.numbers.accuracy ?? 0);
  const asides = source.rolls === 'skill';
  return [
    from.target === null || to.target === null
      ? to.target === null || source.rolls === 'damage'
        ? null
        : `level ${to.target}`
      : to.target === from.target
        ? null
        : signed(to.target - from.target),
    before && after ? diceChange(before, after) : null,
    accuracy ? `Acc ${signed(accuracy)}` : null,
    asides && to.adds !== from.adds ? `damage ${signed(to.adds - from.adds)}` : null,
    asides && to.time !== from.time ? `time ${signed(to.time - from.time)}` : null,
  ].filter((text) => text !== null);
}
const rangeText = ({ minimum, maximum }: { minimum: number; maximum: number }) =>
  [minimum, maximum]
    .sort((a, b) => Math.abs(a) - Math.abs(b))
    .map(signed)
    .join(' to ');
const ASIDE: Partial<Record<Applies, string>> = { damage: 'damage ', time: 'time ' };
const stepText = ({ of, value }: ChipStep) => `${of ?? ''}${signed(value)}`;
const EXTREME = 10000;

/** Everything the player can say about one roll. */
export function rollChips(
  sheet: SituationSheet,
  state: SituationState,
  source: RollSource,
): RollChip[] {
  const now = rollTotals(sheet, state, source);
  const { skill } = now.numbers;
  const known = skill?.procedureContext ?? {};
  const rules = skill?.procedures?.modifiers ?? [];
  const contest = source.contest === true;
  const labels = new Map((sheet.situations ?? []).map((item) => [item.group, item.label]));
  const chips = new Map<string, RollChip>();
  const defaults = new Set(defaultConditions(skill));
  const at = (next: SituationState) => rollTotals(sheet, next, source);
  const aside = ({ appliesTo }: Pick<SkillModifierRule, 'appliesTo'>) =>
    source.rolls === 'skill' ? ASIDE[appliesTo] : undefined;
  const amount = (on: boolean, press: RollChip['press'], group?: string) => {
    const other = at(press(state));
    const [from, to] = on ? [other, now] : [now, other];
    return group && defaults.has(group) && to.target !== null && to.target !== from.target
      ? [`level ${to.target}`]
      : changesOf(from, to, source);
  };
  const changesTime = (changes: readonly string[]) =>
    changes.some((text) => text.startsWith('time '));
  /** A picked amount is already in its stepper. */
  const besides = (changes: readonly string[], steps: readonly ChipStep[]) =>
    changes.filter((text) => !steps.some((step) => stepText(step) === text)).join(', ') ||
    undefined;
  const add = (chip: RollChip) => {
    if (!chips.has(chip.id)) chips.set(chip.id, chip);
  };
  const flag = (group: string, label: string, stepped: readonly SkillModifierRule[] = []) => {
    if (chips.has(group)) return;
    const on = state.on.has(group);
    const press = (from: SituationState) => withFlag(sheet, from, group, !from.on.has(group));
    const steps = skill && on ? stepped.map((rule) => stepOf(skill, rule, state, aside(rule))) : [];
    const ranges = stepped.flatMap(({ value, appliesTo }) =>
      value.kind === 'range' ? [`${aside({ appliesTo }) ?? ''}${rangeText(value)}`] : [],
    );
    const change = amount(on, press, group);
    add({
      id: group,
      label: labels.get(group) ?? label,
      on,
      steps,
      press,
      time: on && changesTime(change),
      amount: !on && ranges.length ? ranges.join(', ') : besides(change, steps),
    });
  };
  const number = (
    holder: SkillOut,
    input: RuleInput,
    stepped: readonly SkillModifierRule[] = [],
  ) => {
    const key = numberKey(input.label);
    const id = `#${key}`;
    if (chips.has(id)) return;
    const given = state.numbers[key];
    const on = given !== undefined;
    const press = (from: SituationState): SituationState =>
      key in from.numbers
        ? withoutNumber(from, key)
        : withNumber(
            from,
            key,
            startingNumber(holder, input, holder.procedureContext ?? {}, state),
          );
    const change = amount(on, press);
    add({
      id,
      label: input.label,
      on,
      time: on && changesTime(change),
      number: given,
      steps: on ? stepped.map((rule) => stepOf(holder, rule, state, aside(rule))) : [],
      press,
      amount: change.join(', ') || undefined,
    });
  };
  const pick = (holder: SkillOut, rule: SkillModifierRule) => {
    const key = pickKey(holder, rule);
    if (chips.has(key)) return;
    const on = key in state.picks;
    const alone = rule.when.length === 0 && rule.label === 'Always';
    const extra = rule.appliesTo === 'contest' && !contest;
    const start =
      rule.value.kind === 'range' ? mildest(rule.value) : rule.value.kind === 'reference' ? 0 : 1;
    const rivals = (holder.procedures?.modifiers ?? []).filter(
      (other) =>
        other.id !== rule.id &&
        rule.stacking === 'exclusive_group' &&
        other.stacking === 'exclusive_group' &&
        other.appliesTo === rule.appliesTo &&
        other.group === rule.group,
    );
    const press = (from: SituationState): SituationState => {
      const next = togglePick(from, key, start);
      if (!(key in next.picks)) return next;
      const gone = new Set(rivals.map((other) => pickKey(holder, other)));
      return {
        ...next,
        picks: Object.fromEntries(Object.entries(next.picks).filter(([name]) => !gone.has(name))),
      };
    };
    const steps =
      on && (rule.value.kind === 'range' || rule.value.kind === 'reference')
        ? [stepOf(holder, rule, state, aside(rule))]
        : [];
    const change = amount(on, press);
    add({
      id: key,
      time: on && changesTime(change),
      label:
        rule.value.kind === 'reference' && alone
          ? rule.value.ruleKey
          : extra
            ? alone
              ? 'contest'
              : `${rule.label} (contest)`
            : rule.label,
      on,
      steps,
      press,
      amount: steps.length
        ? undefined
        : rule.value.kind === 'range'
          ? `${aside(rule) ?? ''}${rangeText(rule.value)}`
          : change.join(', ') || undefined,
    });
  };

  if (skill) {
    const fitting = rules.filter(
      (rule) =>
        FITS[source.rolls].includes(rule.appliesTo) &&
        // A skill level is worked out with the sheet, and reaches more than this roll.
        (rule.appliesTo !== 'base_level' || sheet.rebuild) &&
        possible(rule, known),
    );
    const asked = fitting.map((rule) => ({ rule, asks: asksOf(rule, rules, known) }));
    /** An amount the player picks is stepped on the first thing its rule asks. */
    const stepped = (key: string) =>
      asked.flatMap(({ rule, asks }) =>
        asks[0]?.key === key &&
        (rule.value.kind === 'range' || rule.value.kind === 'reference') &&
        !needsPick(rule, rules, known, contest)
          ? [rule]
          : [],
      );
    for (const { rule, asks } of asked) {
      for (const ask of asks)
        if (ask.kind === 'flag') flag(ask.key, ask.label, stepped(ask.key));
        else number(skill, ask.input, stepped(ask.key));
      if (needsPick(rule, rules, known, contest)) pick(skill, rule);
    }
    const settled = evaluateRules(skill, known, situationState(), { contest });
    for (const { rule, asks } of asked) {
      const value = settled.find((entry) => entry.rule === rule);
      if (asks.length || rule.appliesTo === 'base_level' || !value?.applied || !value.value)
        continue;
      add({
        id: `always:${rule.id}`,
        label: rule.label,
        on: true,
        locked: true,
        time: rule.appliesTo === 'time',
        amount: `${aside(rule) ?? ''}${signed(value.value)}`,
        steps: [],
        press: (from) => from,
      });
    }
    for (const input of askedAmounts(source.amounts ?? [])) number(skill, input);
  }

  // Everything else that moves this number, however far away it is written.
  if (sheet.rebuild) {
    const start = leftOn(sheet);
    const shown = (next: SituationState) => {
      const total = at(next);
      return JSON.stringify([total.target, rollDice(total), total.numbers.accuracy]);
    };
    for (const { group, label, sheet: changes } of sheet.situations ?? [])
      if (
        changes &&
        !chips.has(group) &&
        moves(sheet, start, (from) => withFlag(sheet, from, group, true), shown)
      )
        flag(group, label);
    for (const other of now.detail.skills) {
      if (other.id === skill?.id) continue;
      const context = other.procedureContext ?? {};
      const all = other.procedures?.modifiers ?? [];
      for (const rule of all) {
        if (rule.appliesTo !== 'base_level' || !possible(rule, context)) continue;
        for (const ask of asksOf(rule, all, context)) {
          if (ask.kind !== 'number' || chips.has(`#${ask.key}`)) continue;
          const first = startingNumber(other, ask.input, context, state);
          if (moves(sheet, start, (from) => withNumber(from, ask.key, first), shown))
            number(other, ask.input);
        }
        if (!needsPick(rule, all, context) || rule.value.kind === 'reference') continue;
        const worst =
          rule.value.kind === 'range'
            ? Math.abs(rule.value.minimum) > Math.abs(rule.value.maximum)
              ? rule.value.minimum
              : rule.value.maximum
            : 1;
        if (moves(sheet, start, (from) => withPick(from, pickKey(other, rule), worst), shown))
          pick(other, rule);
      }
    }
  }
  return [...chips.values()];
}
function stepOf(
  holder: SkillOut,
  rule: SkillModifierRule,
  state: SituationState,
  of: string | undefined,
): ChipStep {
  const key = pickKey(holder, rule);
  const { value } = rule;
  return value.kind === 'range'
    ? {
        key,
        of,
        value: state.picks[key] ?? mildest(value),
        minimum: value.minimum,
        maximum: value.maximum,
      }
    : { key, of, value: state.picks[key] ?? 0, minimum: -EXTREME, maximum: EXTREME };
}

/** The sheet's facts with the numbers the player gave for an action's time, costs and results. */
export function amountContext(
  known: RuleContext,
  amounts: readonly NumericExpression[],
  state: SituationState,
): RuleContext {
  const context: Record<string, boolean | string | number> = { ...known };
  for (const amount of amounts) {
    if (amount.kind !== 'input') continue;
    const given = state.numbers[numberKey(amount.input.label)];
    if (given !== undefined) context[inputKey(amount.input)] ??= given;
  }
  return context;
}
/** Numbers an action needs from the player. The margin comes from the roll. */
export const askedAmounts = (amounts: readonly NumericExpression[]): RuleInput[] =>
  amounts.flatMap((amount) =>
    amount.kind === 'input' &&
    !KNOWN_TO_SHEET.has(amount.input.domain) &&
    amount.input.key !== 'margin'
      ? [amount.input]
      : [],
  );

/**
 * What each pressed chip adds in turn, so the parts always make the total. A chip there is no
 * level without is part of the base.
 */
export function rollParts(
  sheet: SituationSheet,
  state: SituationState,
  source: RollSource,
  chips: readonly RollChip[],
): { base: number | null; parts: { label: string; value: number }[] } {
  const parts: { label: string; value: number }[] = [];
  let base = rollTotals(sheet, state, source).target;
  let left = state;
  for (const chip of [...chips].reverse()) {
    if (base === null) break;
    if (!chip.on || chip.locked) continue;
    const next = chip.press(left);
    const { target } = rollTotals(sheet, next, source);
    if (target === null) continue;
    if (target !== base) parts.unshift({ label: chip.label, value: base - target });
    base = target;
    left = next;
  }
  return { base, parts };
}
