/** "When: the beacon lens is cracked: −2 to the roll". */
import type { z } from 'zod';
import {
  type SkillModifierRule,
  type modifierValue,
  type rulePredicate,
  skillModifierRule,
} from '../../../schemas/skillProcedures.ts';
import type { RuleRead } from '../../ruleText.ts';
import type { EntryContext } from '../contract.ts';
import { quote, signed } from '../effects.ts';
import {
  DIGITS,
  NUMBER,
  QUOTED,
  type Reading,
  SIGN,
  SIGNED,
  type SkillNames,
  type Span,
  amountText,
  askedInput,
  attempt,
  checked,
  fail,
  fold,
  group,
  inputText,
  inputsOf,
  isConstant,
  isProblem,
  knownInput,
  plain,
  readAmount,
  readInput,
  readLine,
  span,
  split,
  toNumber,
  unquoted,
  writeLine,
} from './phrases.ts';

type Predicate = z.infer<typeof rulePredicate>;
type Value = z.infer<typeof modifierValue>;
type Bounds = NonNullable<SkillModifierRule['cap']>;

// -------------------------------------------------------------- conditions

const JOIN = /,?\s+and\s+when\s+/iu;
const ORDER: Partial<Record<Predicate['operator'], string>> = {
  at_least: ' or more',
  at_most: ' or less',
  equals: '',
};
/** Words after the value's name: "is 12 or more", 'is not "heavy"'. */
function comparison({ operator, value }: Predicate): string | null {
  if (typeof value === 'boolean') return null;
  const words = typeof value === 'number' ? plain(value) : quote(value);
  if (operator === 'not_equals') return `is not ${words}`;
  if (typeof value === 'string' && operator !== 'equals') return null;
  return `is ${words}${ORDER[operator]}`;
}
function predicateText(item: Predicate, context: SkillNames, quoted: boolean): string | null {
  if (typeof item.value !== 'boolean') {
    const name = inputText(item.input, context, quoted);
    const rest = comparison(item);
    return name === null || rest === null ? null : `${name} ${rest}`;
  }
  // Only a question for the player can be a plain yes or no.
  if (
    item.operator !== 'equals' ||
    inputText(item.input, context, true) !== quote(item.input.label)
  )
    return null;
  const { label } = item.input;
  const words =
    quoted || label !== label.trim() || /^["“]/.test(label) || REPEATED.test(label)
      ? quote(label)
      : label;
  return item.value ? words : `unless ${words}`;
}
export function conditionText(
  when: readonly Predicate[],
  context: SkillNames,
  quoted: boolean,
): string | null {
  const parts = when.map((item) => predicateText(item, context, quoted));
  return parts.includes(null) ? null : parts.join(', and when ') || 'always';
}
/** The name players see for a modifier that is not given another. */
function conditionLabel(when: readonly Predicate[]): string {
  const parts = when.map((item) => {
    const { input, value } = item;
    if (value === true) return input.label;
    return value === false ? `unless ${input.label}` : `${input.label} ${comparison(item)}`;
  });
  return parts.join(', and when ') || 'Always';
}

const COMPARED = new RegExp(
  `^(.*\\S)\\s+(?:is|are)\\s+(not\\s+)?(?:(${QUOTED})|(at\\s+(?:least|most)\\s+)?(${NUMBER})(\\s+or\\s+(?:more|higher|less|lower)|\\+)?)$`,
  'diu',
);
const SHORT = new RegExp(`^(.*\\S)\\s+(${DIGITS})(\\+|\\s+or\\s+(?:more|less))$`, 'diu');
/** "For each extra hour" and "per yard" scale a modifier, which a yes or no question cannot. */
const REPEATED = /^(?:for\s+)?(?:each|every|per)\b(?!-)/i;
/** Another rule's modifier inside a condition: "light rain: −1 to the roll; heavy rain". */
const INNER_EFFECT = new RegExp(`[:;,]\\s*${SIGNED}|${SIGNED}\\s+to\\s+`, 'i');
const UNCLEAR =
  /[<>≥≤=]\s*[+\-−–]?\d|\b(?:is|are)\s+(?:over|under|above|below|more\s+than|less\s+than)\s+[+\-−–]?\d[\d.]*$|\b(?:is|are)\s+(?:not\s+)?["“]/i;
function readPredicate(part: Span, reading: Reading): Predicate {
  if (!part.text) return fail(part, 'Say when this applies, or write “always”.');
  const label = unquoted(part.text);
  if (label !== undefined)
    return label
      ? { input: askedInput(label, reading), operator: 'equals', value: true }
      : fail(part, 'Say when this applies.');
  const match = COMPARED.exec(part.text);
  if (match) {
    const input = readInput(group(part, match, 1), reading);
    const text = match[3];
    const value = text === undefined ? toNumber(match[5] ?? '') : (unquoted(text) ?? '');
    const low = /least/i.test(match[4] ?? '') || /more|higher|\+/i.test(match[6] ?? '');
    const high = /most/i.test(match[4] ?? '') || /less|lower/i.test(match[6] ?? '');
    if ((match[2] && (low || high)) || (match[4] && match[6]))
      fail(part, 'Write one comparison, such as “is 12 or more” or “is not 12”.');
    return {
      input,
      operator: match[2] ? 'not_equals' : low ? 'at_least' : high ? 'at_most' : 'equals',
      value,
    };
  }
  const short = SHORT.exec(part.text);
  if (short) {
    const name = group(part, short, 1);
    const compared = `is ${short[2]} or ${/less/i.test(short[3] ?? '') ? 'less' : 'more'}`;
    if (!knownInput(name.text))
      fail(part, `Write “${name.text} ${compared}”.`, [
        { label: `Use “${compared}”`, text: `${name.text} ${compared}` },
        { label: 'Keep it as a yes or no question', text: quote(part.text) },
      ]);
    return {
      input: readInput(name, reading),
      operator: compared.endsWith('less') ? 'at_most' : 'at_least',
      value: toNumber(short[2] ?? ''),
    };
  }
  const unless = /^unless\s+(.*)$/dis.exec(part.text);
  if (unless) {
    const inner = group(part, unless, 1);
    const read = readPredicate(inner, reading);
    if (read.value !== true) fail(inner, 'After “unless”, write something that is true or not.');
    return { ...read, value: false };
  }
  if (/^["“]/.test(part.text) || UNCLEAR.test(part.text) || knownInput(part.text))
    fail(part, 'Compare a value with “is 12 or more”, “is 12 or less”, “is 12” or “is not 12”.', [
      { label: 'Keep it as a yes or no question', text: quote(part.text) },
    ]);
  if (INNER_EFFECT.test(part.text))
    fail(part, 'Give each situation a When line of its own.', [
      { label: 'It is one situation', text: quote(part.text) },
    ]);
  if (REPEATED.test(part.text))
    fail(
      part,
      'A yes or no question counts once. For an amount that grows, write “always: −1 to the roll for each point of the distance”.',
      [{ label: 'It counts once', text: quote(part.text) }],
    );
  return { input: askedInput(part.text, reading), operator: 'equals', value: true };
}
const LEADING_QUOTE = new RegExp(`^\\s*(?:unless\\s+)?${QUOTED}`, 'iu');
function readCondition(line: Span, reading: Reading): Predicate[] {
  const lead = /^(?:when|if)\s+/i.exec(line.text)?.[0].length ?? 0;
  const part = span(line.text.slice(lead), line.at + lead);
  if (/^always$/i.test(part.text)) return [];
  const found: Predicate[] = [];
  let from = 0;
  // Quotes count only where they open a condition; elsewhere they may be inch marks.
  for (;;) {
    const rest = part.text.slice(from);
    const skip = LEADING_QUOTE.exec(rest)?.[0].length ?? 0;
    const join = JOIN.exec(rest.slice(skip));
    const end = join ? skip + join.index : rest.length;
    found.push(readPredicate(span(rest.slice(0, end), part.at + from), reading));
    if (!join) return found;
    from += end + join[0].length;
  }
}

// ----------------------------------------------------------------- effects

const TARGETS = [
  ['task_roll', 'the roll', /^(?:the |this )?(?:(?:task|skill) )?rolls?$/i],
  ['base_level', 'the skill level', /^(?:the |this )?(?:skill )?level$/i],
  ['contest', 'the contest', /^(?:the |a |any )?contests?(?: rolls?)?$/i],
  ['damage', 'damage', /^(?:the )?damage$/i],
  ['time', 'the time', /^(?:the )?time(?: (?:needed|taken))?$/i],
] as const satisfies readonly (readonly [SkillModifierRule['appliesTo'], string, RegExp])[];

const EXTREME = 10000;
const rowText = (minimum: number, maximum: number) =>
  minimum === maximum
    ? plain(minimum)
    : maximum === EXTREME && minimum !== -EXTREME
      ? `${plain(minimum)} or more`
      : minimum === -EXTREME && maximum !== EXTREME
        ? `${plain(maximum)} or less`
        : `${plain(minimum)} to ${plain(maximum)}`;
const ROW = `(${NUMBER})(?:\\s+to\\s+(${NUMBER})|\\s+or\\s+(more|less))?`;
function readRow(low: string, high: string | undefined, open: string | undefined) {
  const first = toNumber(low);
  if (open) {
    const more = open.toLowerCase() === 'more';
    return { minimum: more ? first : -EXTREME, maximum: more ? EXTREME : first };
  }
  const second = high === undefined ? first : toNumber(high);
  return { minimum: Math.min(first, second), maximum: Math.max(first, second) };
}

function valueText(
  value: Value,
  target: string,
  context: EntryContext,
  quoted: boolean,
): string | null {
  switch (value.kind) {
    case 'fixed':
      return `${signed(value.value)} to ${target}`;
    case 'range': {
      const ends = [value.minimum, value.maximum];
      if (value.maximum <= 0) ends.reverse();
      return `${ends.map(signed).join(' to ')} to ${target}`;
    }
    case 'per_difference': {
      const left = amountText(value.left, context, quoted);
      const right = amountText(value.right, context, quoted);
      if (left === null || right === null) return null;
      const each = value.step === 1 ? 'for each point' : `for every ${value.step} points`;
      const rounded =
        value.rounding === 'ceil'
          ? ', rounded up'
          : value.rounding === 'truncate'
            ? ', rounded toward zero'
            : '';
      return `${signed(value.factor)} to ${target} ${each} of ${left}${
        isConstant(value.right, 0) ? '' : ` minus ${right}`
      }${rounded}`;
    }
    case 'table': {
      const name = inputText(value.input, context, quoted);
      return name === null
        ? null
        : value.rows
            .map(
              (row, index) =>
                `${signed(row.value)}${index ? ' when it' : ` to ${target} when ${name}`} is ${rowText(row.minimum, row.maximum)}`,
            )
            .join(', ');
    }
    case 'reference':
      // A code is not something a book prints.
      return value.ruleKey.includes('_')
        ? null
        : `the modifier from ${quote(value.ruleKey)} to ${target}`;
  }
}

/** Groups are stored as lower-case words joined by "_", or as the exact text in quotes. */
const groupText = (name: string) =>
  /^[\p{Ll}\p{N}]+(?:_[\p{Ll}\p{N}]+)*$/u.test(name) ? name.replaceAll('_', ' ') : quote(name);
function readGroup(part: Span): string {
  const exact = unquoted(part.text);
  if (exact?.trim()) return exact.trim();
  if (!/^[\p{L}\p{N}]+(?:\s+[\p{L}\p{N}]+)*$/u.test(part.text))
    fail(part, 'Name the group in plain words, such as “visibility”.');
  return part.text.toLowerCase().replace(/\s+/g, '_');
}

function modifierText(rule: SkillModifierRule, context: EntryContext, quoted: boolean) {
  const target = TARGETS.find(([key]) => key === rule.appliesTo)?.[1] ?? '';
  const condition = conditionText(rule.when, context, quoted);
  const value = valueText(rule.value, target, context, quoted);
  if (condition === null || value === null) return null;
  const parts = [`${condition}: ${value}`];
  if (rule.label !== conditionLabel(rule.when)) parts.push(`shown as ${quote(rule.label)}`);
  if (rule.cap?.minimum !== undefined) parts.push(`never below ${plain(rule.cap.minimum)}`);
  if (rule.cap?.maximum !== undefined) parts.push(`never above ${plain(rule.cap.maximum)}`);
  if (rule.group) {
    const name = groupText(rule.group);
    if (rule.stacking === 'exclusive_group') parts.push(`only one of the ${name} modifiers counts`);
    else if (rule.stacking !== 'stack')
      parts.push(`only the ${rule.stacking} of the ${name} modifiers counts`);
    else if (!rule.groupCap) parts.push(`counts with the ${name} modifiers`);
    if (rule.groupCap?.minimum !== undefined)
      parts.push(`the ${name} total is never below ${plain(rule.groupCap.minimum)}`);
    if (rule.groupCap?.maximum !== undefined)
      parts.push(`the ${name} total is never above ${plain(rule.groupCap.maximum)}`);
  }
  return parts.join(', ');
}

const TARGET_WORDS =
  '(?:the |this |a |any )?(?:(?:task |skill )?rolls?|(?:skill )?level|contests?(?: rolls?)?|damage|time(?: (?:needed|taken))?)';
const EFFECT = new RegExp(
  `^(?:between\\s+)?(${NUMBER})(?:\\s+(?:to|and)\\s+(${NUMBER}))?\\s+to\\s+(${TARGET_WORDS})(?:\\s+(\\S.*))?$`,
  'dis',
);
const REFERENCE = new RegExp(
  `^the\\s+modifier\\s+from\\s+(${QUOTED})\\s+to\\s+(${TARGET_WORDS})$`,
  'diu',
);
const EACH = new RegExp(
  `^(?:(?:for\\s+each|per)\\s+point|for\\s+every\\s+(${DIGITS})\\s+points)\\s+of\\s+(.*)$`,
  'dis',
);
const FIRST_ROW = new RegExp(`^(?:when|if)\\s+(.*\\S)\\s+is\\s+${ROW}$`, 'dis');
const NEXT_ROW = new RegExp(`^(${SIGNED}|0)\\s+(?:when|if)\\s+it\\s+is\\s+${ROW}$`, 'i');
const EFFECT_HELP = 'Write the modifier and what it changes, such as “−2 to the roll”.';

function readTarget(text: string) {
  return TARGETS.find(([, , pattern]) => pattern.test(text))?.[0];
}
function refuseEffect(part: Span): never {
  const bare = new RegExp(`^(${SIGNED})(?:\\s+(?:to\\s+)?(?:the\\s+)?skill)?$`, 'i').exec(
    part.text,
  );
  if (bare) {
    const amount = signed(toNumber(bare[1] ?? ''));
    return fail(
      part,
      `Say what ${amount} changes: the roll, the skill level, the contest, damage or the time.`,
      ['the roll', 'the skill level'].map((target) => ({
        label: `Use “${amount} to ${target}”`,
        text: `${amount} to ${target}`,
      })),
    );
  }
  return fail(part, EFFECT_HELP);
}
function readValue(
  pieces: Span[],
  reading: Reading,
): Pick<SkillModifierRule, 'value' | 'appliesTo'> {
  const first = pieces.shift() ?? span('');
  const named = REFERENCE.exec(first.text);
  if (named)
    return {
      value: { kind: 'reference', ruleKey: (unquoted(named[1] ?? '') ?? '').trim() },
      appliesTo: readTarget(named[2] ?? '') ?? refuseEffect(first),
    };
  const match = EFFECT.exec(first.text);
  if (!match) return refuseEffect(first);
  const appliesTo = readTarget(match[3] ?? '') ?? refuseEffect(first);
  const amounts = [match[1] ?? '', ...(match[2] === undefined ? [] : [match[2]])].map((text, i) => {
    const amount = toNumber(text);
    if (amount && !new RegExp(`^${SIGN}`).test(text)) {
      const typed = group(first, match, i + 1);
      fail(typed, 'Write + for a bonus or − for a penalty.', [
        { label: `Use −${amount}`, text: `−${amount}` },
        { label: `Use +${amount}`, text: `+${amount}` },
      ]);
    }
    return amount;
  });
  const [amount = 0, other] = amounts;
  if (match[4] === undefined)
    return {
      appliesTo,
      value:
        other === undefined
          ? { kind: 'fixed', value: amount }
          : { kind: 'range', minimum: Math.min(amount, other), maximum: Math.max(amount, other) },
    };
  const tail = group(first, match, 4);
  if (other !== undefined) fail(tail, 'A range of modifiers is chosen when rolling. End it here.');
  const each = EACH.exec(tail.text);
  if (each) {
    const [left = tail, right, extra] = split(group(tail, each, 2), '\\s+minus\\s+');
    if (extra) fail(extra, 'Subtract only one value, or put a name in double quotes.');
    const value: Value = {
      kind: 'per_difference',
      left: readAmount(left, reading),
      right: right ? readAmount(right, reading) : { kind: 'constant', value: 0 },
      factor: amount,
      step: each[1] === undefined ? 1 : toNumber(each[1]),
      rounding: 'floor',
    };
    const rounded = /^rounded\s+(down|up|towards?\s+zero)$/i.exec(pieces[0]?.text ?? '')?.[1];
    if (rounded) {
      pieces.shift();
      value.rounding = /^up$/i.test(rounded)
        ? 'ceil'
        : /^down$/i.test(rounded)
          ? 'floor'
          : 'truncate';
    }
    return { appliesTo, value };
  }
  const row = FIRST_ROW.exec(tail.text);
  if (!row)
    return fail(
      tail,
      'Write “for each point of …”, “for every 2 points of …” or “when … is 0 to 5” here.',
    );
  const input = readInput(group(tail, row, 1), reading);
  const rows = [{ ...readRow(row[2] ?? '', row[3], row[4]), value: amount }];
  for (;;) {
    const next = NEXT_ROW.exec(pieces[0]?.text ?? '');
    if (!next) break;
    const at = pieces.shift() ?? tail;
    const added = { ...readRow(next[2] ?? '', next[3], next[4]), value: toNumber(next[1] ?? '') };
    if (rows.some((item) => added.minimum <= item.maximum && item.minimum <= added.maximum))
      fail(at, 'This overlaps an earlier range. Each value may stand in one range.');
    rows.push(added);
  }
  return { appliesTo, value: { kind: 'table', input, rows } };
}

type Options = Pick<
  Partial<SkillModifierRule>,
  'cap' | 'groupCap' | 'group' | 'stacking' | 'label'
>;
const LIMIT = new RegExp(
  `^(?:the\\s+(.*\\S)\\s+total\\s+is\\s+)?never\\s+(below|above)\\s+(${NUMBER})$`,
  'dis',
);
const STACKING =
  /^(?:only\s+(?:the\s+)?(highest|lowest|one)\s+of|counts\s+with)\s+the\s+(.*\S)\s+modifiers(?:\s+counts?)?$/dis;
const SHOWN = new RegExp(`^shown\\s+as\\s+(${QUOTED})$`, 'iu');
function readOptions(pieces: readonly Span[]): Options {
  const options: { -readonly [K in keyof Options]: Options[K] } = {};
  const inGroup = (part: Span, name: string) => {
    if (options.group !== undefined && options.group !== name)
      fail(part, 'Name the same group in one line.');
    options.group = name;
  };
  for (const piece of pieces) {
    const twice = () => fail(piece, 'This is said twice. Keep one of them.');
    const shown = SHOWN.exec(piece.text);
    const limit = LIMIT.exec(piece.text);
    const stacking = STACKING.exec(piece.text);
    if (shown) {
      if (options.label !== undefined) twice();
      options.label = unquoted(shown[1] ?? '') || fail(piece, 'Enter a name in the quotes.');
    } else if (limit) {
      const field = limit[1] === undefined ? 'cap' : 'groupCap';
      if (limit[1] !== undefined) inGroup(piece, readGroup(group(piece, limit, 1)));
      const side = /^below$/i.test(limit[2] ?? '') ? 'minimum' : 'maximum';
      const bounds: Bounds = options[field] ?? {};
      if (bounds[side] !== undefined) twice();
      options[field] = { ...bounds, [side]: toNumber(limit[3] ?? '') };
    } else if (stacking) {
      if (options.stacking !== undefined) twice();
      inGroup(piece, readGroup(group(piece, stacking, 2)));
      const kind = stacking[1]?.toLowerCase();
      options.stacking =
        kind === 'one'
          ? 'exclusive_group'
          : ((kind as 'highest' | 'lowest' | undefined) ?? 'stack');
    } else {
      const loose =
        /^(?:at\s+(?:most|least)|max(?:imum)?|min(?:imum)?|up\s+to|to\s+a\s+(?:max|min)imum\s+of)\b.*?([+\-−–]?\d+(?:\.\d+)?)$/i.exec(
          piece.text,
        );
      if (loose) {
        const bound = plain(toNumber(loose[1] ?? ''));
        fail(piece, `Write “never below ${bound}” or “never above ${bound}”.`, [
          { label: `Never below ${bound}`, text: `never below ${bound}` },
          { label: `Never above ${bound}`, text: `never above ${bound}` },
        ]);
      }
      fail(
        piece,
        'After the modifier, write “never below −4”, “only the highest of the visibility modifiers counts” or “shown as "a short name"”.',
      );
    }
  }
  for (const bounds of [options.cap, options.groupCap])
    if (
      bounds &&
      (bounds.minimum ?? Number.NEGATIVE_INFINITY) > (bounds.maximum ?? Number.POSITIVE_INFINITY)
    )
      fail(pieces.at(-1) ?? span(''), 'The lower limit is above the upper limit.');
  return options;
}

type Written = Omit<SkillModifierRule, 'id' | 'sourceText'>;
function readParts(condition: Span, effect: Span, reading: Reading): Written {
  const pieces = split(effect, ',');
  const value = readValue(pieces, reading);
  const options = readOptions(pieces);
  const when = readCondition(condition, reading);
  return {
    label: options.label ?? conditionLabel(when),
    when,
    ...value,
    stacking: options.stacking ?? 'stack',
    ...(options.group === undefined ? {} : { group: options.group }),
    ...(options.cap ? { cap: options.cap } : {}),
    ...(options.groupCap ? { groupCap: options.groupCap } : {}),
  };
}
const STARTS_EFFECT = new RegExp(
  `^\\s*(?:between\\s+)?${NUMBER}|^\\s*the\\s+modifier\\s+from\\b`,
  'iu',
);
function readModifierLine(text: string, reading: Reading): Written {
  const line = span(text.replace(/\s*\.\s*$/, ''));
  if (!line.text) fail(line, 'Say when this applies, then a colon and the modifier.');
  const at = (mark: string) =>
    [...line.text.matchAll(mark === ':' ? /:/g : /,/g)].map(({ index }) => ({
      condition: span(line.text.slice(0, index), line.at),
      effect: span(line.text.slice(index + 1), line.at + index + 1),
    }));
  const colons = at(':');
  let problem: unknown;
  // A condition may hold colons itself, so each is tried; "cracked, −2 to the roll" reads too.
  for (const places of [colons, at(',').filter(({ effect }) => STARTS_EFFECT.test(effect.text))]) {
    const reads = places.map((place) =>
      attempt(reading, () => readParts(place.condition, place.effect, reading)),
    );
    const good = reads.filter((item) => !isProblem(item)) as Written[];
    if (good.length > 1)
      fail(line, 'This can be read in two ways. Put the condition in double quotes.');
    if (good[0]) return good[0];
    const likely = places.findLastIndex(({ effect }) => STARTS_EFFECT.test(effect.text));
    problem ??= reads[likely] ?? reads.at(-1);
  }
  const reversed = new RegExp(
    `^(${SIGNED}(?:\\s+to\\s+${TARGET_WORDS})?)\\s+(?:when|if|for)\\s+(.+)$`,
    'is',
  ).exec(line.text);
  if (reversed && !colons.length) {
    const effect = /\sto\s/i.test(reversed[1] ?? '') ? reversed[1] : `${reversed[1]} to the roll`;
    const turned = `${reversed[2]}: ${effect}`;
    fail(line, `Write the condition first: “${turned}”.`, [
      { label: `Use “${turned}”`, text: turned },
    ]);
  }
  if (isProblem(problem)) throw problem;
  return fail(
    line,
    'Say when it applies, then a colon and the modifier, such as “the lens is cracked: −2 to the roll”.',
  );
}

/** A rule without an id is new; `fields` gives it one that no other rule has. */
export function readModifier(
  text: string,
  context: EntryContext,
  stored: SkillModifierRule | undefined,
): RuleRead<SkillModifierRule> {
  return readLine(context, inputsOf(stored), (reading) => {
    const line = span(text);
    const written = readModifierLine(text, reading);
    if (written.label.length > 200)
      fail(line, 'This is long for a name on the sheet. Add “shown as "a short name"”.');
    checked(skillModifierRule, { id: 'new', ...written }, line);
    return {
      id: stored?.id ?? '',
      ...written,
      ...(stored?.sourceText === undefined ? {} : { sourceText: stored.sourceText }),
    };
  });
}
export const writeModifier = (rule: SkillModifierRule, context: EntryContext): string | null =>
  writeLine(
    rule,
    (quoted) => modifierText(rule, context, quoted),
    (text) => readModifier(text, context, undefined),
  );
/** Whether a line still opens with a stored rule's condition. */
export function sameCondition(text: string, when: readonly Predicate[]): boolean {
  const named = inputsOf(when).map(({ key }) => key);
  const names = { names: { skills: named, traits: named } };
  return [false, true].some((quoted) => {
    const condition = conditionText(when, names, quoted);
    return condition !== null && fold(text).startsWith(`${fold(condition)}:`);
  });
}
