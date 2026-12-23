/** Words shared by the "When", "Action" and "Benefit" lines of a skill. */
import type { z } from 'zod';
import {
  type NumericExpression,
  type RuleInput,
  numericExpression,
} from '../../../schemas/skillProcedures.ts';
import {
  LOOSE_SPECIALTY,
  NOT_HERE,
  type RuleFix,
  type RuleLink,
  type RuleNote,
  type RuleRead,
  sameRule,
  similarNames,
} from '../../ruleText.ts';
import type { EntryContext } from '../contract.ts';
import { quote } from '../effects.ts';

class LineProblem extends Error {
  constructor(readonly note: RuleNote) {
    super(note.message);
  }
}

/** Part of a line without its outer spaces, and where it stands in the line. */
export interface Span {
  readonly text: string;
  readonly at: number;
}
export const span = (text: string, at = 0): Span => ({
  text: text.trim(),
  at: at + text.length - text.trimStart().length,
});
export const fail = (
  part: Span,
  message: string,
  fixes: readonly RuleFix[] = [],
  brief?: string,
): never => {
  throw new LineProblem({
    start: part.at,
    end: part.at + part.text.length,
    message,
    fixes: [...fixes],
    ...(brief ? { brief } : {}),
  });
};
export const failWith = (note: RuleNote): never => {
  throw new LineProblem(note);
};

/** Printing needs only the names that may stand without quotes. */
export interface SkillNames {
  readonly names: Pick<EntryContext['names'], 'skills' | 'traits'>;
}
export interface Reading {
  readonly context: EntryContext;
  /** Inputs of the rule this line was printed from. Their keys are kept while the words are. */
  readonly inputs: readonly RuleInput[];
  readonly links: RuleLink[];
}
export function readLine<T>(
  context: EntryContext,
  inputs: readonly RuleInput[],
  body: (reading: Reading) => T,
): RuleRead<T> {
  const reading: Reading = { context, inputs, links: [] };
  const value = attempt(reading, () => body(reading));
  return value instanceof LineProblem
    ? { ok: false, problem: value.note }
    : { ok: true, value, links: reading.links };
}
/** Runs one way of reading; a refusal is returned, and leaves no links behind. */
export function attempt<T>(reading: Reading, body: () => T): T | LineProblem {
  const links = reading.links.length;
  try {
    return body();
  } catch (cause) {
    if (!(cause instanceof LineProblem)) throw cause;
    reading.links.length = links;
    return cause;
  }
}
export const isProblem = (value: unknown): value is LineProblem => value instanceof LineProblem;

/** Checks a finished rule against its schema and says what is wrong in plain words. */
export function checked<T>(schema: z.ZodType<T>, value: unknown, line: Span): T {
  const result = schema.safeParse(value);
  if (result.success) return result.data;
  const issue = result.error.issues[0];
  if (issue?.code === 'too_big' && issue.origin === 'string')
    return fail(line, `One part of this line is longer than ${issue.maximum} characters.`);
  if (issue?.code === 'too_big' && issue.origin === 'array')
    return fail(line, `One line holds at most ${issue.maximum} of these.`);
  if (issue?.code === 'too_big' || issue?.code === 'too_small')
    return fail(line, 'A number here is too large or too small.');
  return fail(line, issue?.message ?? 'This line is not valid.');
}

// ------------------------------------------------------------------ quotes

export const QUOTED = '(?:"(?:[^"\\\\]|\\\\.)*"|“[^“”]*”)';
const WHOLE_QUOTED = new RegExp(`^${QUOTED}$`, 'u');
export const unquoted = (text: string): string | undefined => {
  if (!WHOLE_QUOTED.test(text)) return undefined;
  const inside = text.slice(1, -1);
  return text.startsWith('"') ? inside.replace(/\\(.)/g, '$1') : inside;
};
/** Matches of a pattern that do not stand inside double quotes. */
export function outsideQuotes(text: string, pattern: string): RegExpExecArray[] {
  const found: RegExpExecArray[] = [];
  const either = new RegExp(`(?<quoted>${QUOTED})|(?:${pattern})`, 'giu');
  for (const match of text.matchAll(either))
    if (match.groups?.quoted === undefined) found.push(match);
  return found;
}
export function split(part: Span, pattern: string): Span[] {
  const parts: Span[] = [];
  let from = 0;
  for (const match of outsideQuotes(part.text, pattern)) {
    parts.push(span(part.text.slice(from, match.index), part.at + from));
    from = match.index + match[0].length;
  }
  parts.push(span(part.text.slice(from), part.at + from));
  return parts;
}
/** A captured group of a match, as a span. The pattern needs the `d` flag. */
export const group = (part: Span, match: RegExpExecArray, index: number): Span =>
  span(match[index] ?? '', part.at + (match.indices?.[index]?.[0] ?? 0));

export const fold = (text: string) =>
  text.trim().replace(/\s+/g, ' ').replaceAll('’', "'").toLowerCase();
/** A line is one physical line; text with a line break in it cannot stand there. */
export const BREAK = /[\n\r\u2028\u2029]/;

// ----------------------------------------------------------------- numbers

export const SIGN = '[+\\-−–‐‑]';
export const DIGITS = '\\d+(?:\\.\\d+)?';
export const NUMBER = `${SIGN}?\\s*${DIGITS}`;
export const SIGNED = `${SIGN}\\s*${DIGITS}`;
/** `|| 0` keeps a typed "−0" from becoming negative zero. */
export const toNumber = (text: string) =>
  Number(text.replace(/\s/g, '').replace(/[−–‐‑]/g, '-')) || 0;
export const plain = (value: number) => (value < 0 ? `−${-value}` : String(value));

// ------------------------------------------------------------------- names

const ATTRIBUTES = [
  ['ST', 'ST'],
  ['DX', 'DX'],
  ['IQ', 'IQ'],
  ['HT', 'HT'],
  ['Will', 'Will'],
  ['Perception', 'Per'],
  ['Per', 'Per'],
] as const;
export const attributeNamed = (text: string) =>
  ATTRIBUTES.find(([word]) => word.toLowerCase() === text.toLowerCase())?.[1];
export const attributeText = (attribute: string) =>
  attribute === 'Per' ? 'Perception' : attribute;

/**
 * Sheets know a specialty as "Survival/Desert"; a book prints "Survival (Desert)".
 * Unknown names are refused unless they are quoted.
 */
export function readName(
  part: Span,
  reading: Reading,
  kind: 'skill' | 'trait',
  fixes: readonly RuleFix[] = [],
): string {
  const kept = unquoted(part.text);
  if (kept !== undefined) return kept.trim() || fail(part, 'Enter a name.');
  const names = kind === 'skill' ? reading.context.names.skills : reading.context.names.traits;
  const typed = part.text.replace(/\/TL$/i, '');
  const known = (text: string) => names.find((name) => fold(name) === fold(text));
  const link = (name: string, length: number) => {
    reading.links.push({ kind, name, start: part.at, end: part.at + length });
    return name;
  };
  const whole = known(typed);
  if (whole) return link(whole, typed.length);
  const special = kind === 'skill' ? /^([^()]*[^()\s])\s*\(([^()"“”]+)\)$/.exec(typed) : null;
  const base = special ? known((special[1] ?? '').replace(/\/TL$/i, '')) : undefined;
  if (special && base) {
    const specialty = (special[2] ?? '').trim();
    if (!specialty || LOOSE_SPECIALTY.test(specialty)) fail(part, 'Name one specialty here.');
    return `${link(base, (special[1] ?? '').length)}/${specialty}`;
  }
  return fail(
    part,
    `${part.text || 'This'} is not a ${kind} in this library.`,
    [
      ...similarNames(typed, names).map((name) => ({ label: `Use ${name}`, text: name })),
      ...fixes,
      ...(part.text ? [{ label: `Keep “${part.text}”`, text: quote(part.text) }] : []),
    ],
    NOT_HERE,
  );
}
export function nameText(name: string, names: readonly string[], quoted: boolean): string {
  if (quoted) return quote(name);
  if (names.includes(name)) return name;
  const slash = name.indexOf('/');
  return slash > 0 &&
    names.includes(name.slice(0, slash)) &&
    !LOOSE_SPECIALTY.test(name.slice(slash + 1))
    ? `${name.slice(0, slash)} (${name.slice(slash + 1)})`
    : quote(name);
}

/** A key made from the wording, so equal wording asks the player one question. */
export function keyFrom(words: string): string {
  const key = fold(words)
    .replace(/[^\p{L}\p{N}]+/gu, '_')
    .replace(/^_|_$/g, '');
  // Wording that punctuation alone tells apart, or that is reserved, needs more than its letters.
  if (
    /^(?:[\p{L}\p{N}\s'’_.,:;!?()\/"“”]|(?<=\p{L})-(?=\p{L}))+$/u.test(words) &&
    key &&
    key.length <= 100 &&
    key !== 'margin'
  )
    return key;
  let hash = 5381;
  for (const char of fold(words)) hash = (Math.imul(hash, 33) ^ (char.codePointAt(0) ?? 0)) >>> 0;
  return `${key.slice(0, 100)}_${hash.toString(36)}`;
}

// ------------------------------------------------------------------ inputs

const input = (domain: RuleInput['domain'], key: string, label: string): RuleInput => ({
  domain,
  key,
  label,
});
/** Values a sheet or a roll already knows. */
const KNOWN: readonly (readonly [string, RuleInput])[] = [
  ...ATTRIBUTES.map(([word, key]) => [word, input('character', key, word)] as const),
  ['the points in this skill', input('character', 'points', 'Points in this skill')],
  ['the campaign’s tech level', input('tech_level', 'campaign', 'Campaign tech level')],
  ['the skill’s tech level', input('tech_level', 'learned', 'Skill tech level')],
  ['the margin', input('task', 'margin', 'Margin')],
];
const sameInput = (a: RuleInput, b: RuleInput) => a.domain === b.domain && a.key === b.key;
const knownPhrase = (value: RuleInput) => KNOWN.find(([, known]) => sameInput(known, value))?.[0];
export const knownInput = (text: string) =>
  KNOWN.find(([phrase]) => fold(phrase) === fold(text))?.[1];
const isAsked = (value: RuleInput) =>
  !['character', 'skill', 'trait', 'campaign', 'tech_level'].includes(value.domain) &&
  !knownPhrase(value);

/** The words for a value, or null for one a line has no words for. */
export function inputText(value: RuleInput, context: SkillNames, quoted: boolean): string | null {
  const phrase = knownPhrase(value);
  if (phrase) return phrase;
  if (value.domain === 'skill')
    return `the ${nameText(value.key, context.names.skills, quoted)} skill`;
  if (value.domain === 'trait')
    return `the ${nameText(value.key, context.names.traits, quoted)} trait`;
  if (!isAsked(value)) return null;
  return quoted || value.label !== value.label.trim() || !BARE_INPUT.test(value.label)
    ? quote(value.label)
    : value.label;
}
/** The question a player answers, keeping the stored key while the words are the same. */
export function askedInput(label: string, reading: Reading): RuleInput {
  const stored = reading.inputs.find((item) => isAsked(item) && fold(item.label) === fold(label));
  return stored ? { ...stored, label } : input('task', keyFrom(label), label);
}
const BARE_INPUT = /^\p{L}[^"“”,;:()×*=<>≥≤]*$/u;
export function readInput(part: Span, reading: Reading): RuleInput {
  const label = unquoted(part.text);
  if (label !== undefined) return label ? askedInput(label, reading) : fail(part, 'Enter a name.');
  const known = knownInput(part.text);
  if (known) return reading.inputs.find((item) => sameInput(item, known)) ?? known;
  const named = /^the\s+(.*\S)\s+(skill|trait)$/dis.exec(part.text);
  if (named) {
    const domain = (named[2] ?? '').toLowerCase() as 'skill' | 'trait';
    const typed = group(part, named, 1);
    const key = readName(typed, reading, domain);
    const next = input(domain, key, key);
    return reading.inputs.find((item) => sameInput(item, next)) ?? next;
  }
  if (!BARE_INPUT.test(part.text) || /\b(?:minus|plus|times|divided by)\b/i.test(part.text))
    fail(
      part,
      'Name one value here, such as “the wind speed”, or put its name in double quotes.',
      part.text ? [{ label: `Keep “${part.text}”`, text: quote(part.text) }] : [],
    );
  return askedInput(part.text, reading);
}

/** "3", "the margin", "the margin × 2 + 1". */
export function amountText(
  value: NumericExpression,
  context: SkillNames,
  quoted: boolean,
): string | null {
  if (value.kind === 'constant') return plain(value.value);
  const words = inputText(value.input, context, quoted);
  if (words === null) return null;
  const { factor, offset } = value;
  return `${words}${factor === 1 ? '' : ` × ${plain(factor)}`}${
    offset ? ` ${offset < 0 ? '−' : '+'} ${Math.abs(offset)}` : ''
  }`;
}
const WHOLE_NUMBER = new RegExp(`^${NUMBER}$`);
const AMOUNT = new RegExp(
  `^(${QUOTED}|.+?)(?:\\s*(?:[×*]|\\sx\\s)\\s*(${NUMBER}))?(?:\\s*(${SIGN})\\s*(${DIGITS}))?$`,
  'du',
);
export function readAmount(part: Span, reading: Reading): NumericExpression {
  if (WHOLE_NUMBER.test(part.text)) return { kind: 'constant', value: toNumber(part.text) };
  const twice = /^twice\s+(.+)$/dis.exec(part.text);
  const match = AMOUNT.exec(part.text);
  if (!match) return fail(part, 'Write a number, or a value such as “the margin × 2”.');
  if (twice && match[2] === undefined && match[3] === undefined)
    return {
      kind: 'input',
      input: readInput(group(part, twice, 1), reading),
      factor: 2,
      offset: 0,
    };
  if (twice) fail(part, 'Write “× 2” after the value instead of “twice”.');
  return {
    kind: 'input',
    input: readInput(group(part, match, 1), reading),
    factor: match[2] === undefined ? 1 : toNumber(match[2]),
    offset: match[3] === undefined ? 0 : toNumber(`${match[3]}${match[4]}`),
  };
}
export const isConstant = (value: NumericExpression, amount: number) =>
  sameRule(value, { kind: 'constant', value: amount }) &&
  numericExpression.safeParse(value).success;

// ---------------------------------------------------------------- compare

const isInput = (value: object): value is RuleInput => 'domain' in value && 'key' in value;
/** Rebuilds a rule with each of its inputs replaced. */
export function mapInputs<T>(rule: T, change: (value: RuleInput) => unknown): T {
  const visit = (value: unknown): unknown =>
    Array.isArray(value)
      ? value.map(visit)
      : value && typeof value === 'object'
        ? isInput(value)
          ? change(value)
          : Object.fromEntries(Object.entries(value).map(([key, item]) => [key, visit(item)]))
        : value;
  return visit(rule) as T;
}
export function inputsOf(rule: unknown): RuleInput[] {
  const found: RuleInput[] = [];
  mapInputs(rule, (value) => {
    found.push(value);
    return value;
  });
  return found;
}
export const isAskedInput = isAsked;
export const sameInputKey = sameInput;

/** What a line shows of a rule: everything but ids, the book's wording and the keys of inputs. */
function shown(rule: object) {
  const { id: _id, sourceText: _sourceText, ...rest } = rule as Record<string, unknown>;
  return mapInputs(rest, (value) =>
    isAsked(value) ? { label: value.label } : { domain: value.domain, key: value.key },
  );
}
/**
 * Prints a rule plainly, or with every name quoted when the plain line would
 * read differently; null when neither reads back as the same rule.
 */
export function writeLine<T extends object>(
  rule: T,
  print: (quoted: boolean) => string | null,
  read: (text: string) => RuleRead<T>,
): string | null {
  const inputs = inputsOf(rule).filter(isAsked);
  // Two questions with the same words could not be told apart once the line is edited.
  if (inputs.some((a) => inputs.some((b) => fold(a.label) === fold(b.label) && !sameInput(a, b))))
    return null;
  for (const quoted of [false, true]) {
    const text = print(quoted);
    if (text === null || BREAK.test(text)) return null;
    const back = read(text);
    if (back.ok && sameRule(shown(back.value), shown(rule))) return text;
  }
  return null;
}

// ---------------------------------------------------------- "Name: the rest"

const CLAUSE_LIKE =
  /^(?:takes?|costs?|gives?|rolls?\s+(?:against|the)|(?:critical\s+)?(?:success|failure)|(?:quick|regular)\s+contest)\b/i;
/** Splits "Dress a wound: takes 1 minute" at the colon after the name. */
export function readTitle(line: Span, what: string): { name: string; rest: Span } {
  const quoted = new RegExp(`^(${QUOTED})\\s*:(.*)$`, 'dsu').exec(line.text);
  const match = quoted ?? /^([^:]*):(.*)$/ds.exec(line.text);
  if (!match)
    return fail(
      line,
      `Name the ${what}, then write a colon.`,
      line.text && !/[;"“”]/.test(line.text)
        ? [{ label: `Name it “${line.text}”`, text: `${line.text}:` }]
        : [],
    );
  const title = group(line, match, 1);
  const name = quoted ? (unquoted(title.text) ?? '') : title.text;
  if (!name.trim()) fail(line, `Name the ${what} before the colon.`);
  if (!quoted && (/^["“]|;/.test(name) || CLAUSE_LIKE.test(name)))
    fail(title, `Start with the ${what}’s name and a colon, or put the name in double quotes.`, [
      { label: `Name it “${name}”`, text: quote(name) },
    ]);
  return { name, rest: group(line, match, 2) };
}
export const titleText = (name: string, quoted: boolean) =>
  quoted || name !== name.trim() || /^["“]|[;:]/.test(name) || CLAUSE_LIKE.test(name)
    ? quote(name)
    : name;
/** The stored rule of the same name, when exactly one has it. */
export function sameTitle<T extends { readonly label: string }>(
  text: string,
  rules: readonly T[],
): T | undefined {
  const line = fold(text);
  const found = rules.filter((rule) =>
    [false, true].some((quoted) => line.startsWith(`${fold(titleText(rule.label, quoted))}:`)),
  );
  return found.length === 1 ? found[0] : undefined;
}
