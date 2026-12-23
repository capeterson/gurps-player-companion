/** "Action: Examine a beacon pulse: takes 10 minutes; roll the skill; success: …". */
import { type SkillAction, skillAction } from '../../../schemas/skillProcedures.ts';
import { type RuleRead, similarNames } from '../../ruleText.ts';
import { type Clause, type Range, type Written, trimmed } from '../clauses.ts';
import type { EntryContext } from '../contract.ts';
import { quote, signed } from '../effects.ts';
import type { actionBreakdown } from './marks.ts';
import {
  DIGITS,
  NUMBER,
  QUOTED,
  type Reading,
  SIGNED,
  type Span,
  amountText,
  attempt,
  attributeNamed,
  attributeText,
  checked,
  fail,
  group,
  inputsOf,
  isProblem,
  nameText,
  outsideQuotes,
  readAmount,
  readLine,
  readName,
  readTitle,
  span,
  split,
  titleText,
  toNumber,
  unquoted,
  writeLine,
} from './phrases.ts';

type Roll = NonNullable<SkillAction['roll']>;
type Time = NonNullable<SkillAction['time']>;
type Cost = SkillAction['costs'][number];
type Contest = NonNullable<SkillAction['contest']>;
type Outcome = SkillAction['outcomes'][number];

// ----------------------------------------------------------------- clauses

const UNITS = [
  ['seconds', /^sec(?:ond)?s?$/i],
  ['minutes', /^min(?:ute)?s?$/i],
  ['hours', /^(?:hours?|hrs?)$/i],
  ['days', /^days?$/i],
] as const satisfies readonly (readonly [Time['unit'], RegExp])[];
const FIXED = new RegExp(`^(an?|${NUMBER})\\s*(\\p{L}+)\\.?$`, 'iu');
const EQUAL = new RegExp(`^(${QUOTED}|.*\\S)\\s+equal\\s+to\\s+(.*)$`, 'dsiu');

export function timeText({ amount, unit }: Time, context: EntryContext, quoted: boolean) {
  const words = amountText(amount, context, quoted);
  if (words === null) return null;
  if (amount.kind === 'input') return `takes ${unit} equal to ${words}`;
  return `takes ${words} ${amount.value === 1 ? unit.slice(0, -1) : unit}`;
}
function readTime(part: Span, reading: Reading): Time {
  const equal = EQUAL.exec(part.text);
  const fixed = FIXED.exec(part.text);
  const typed = (equal ? equal[1] : fixed?.[2]) ?? '';
  const unit = UNITS.find(([, pattern]) => pattern.test(typed))?.[0];
  if (unit && equal) return { amount: readAmount(group(part, equal, 2), reading), unit };
  if (unit && fixed) {
    const count = /^an?$/i.test(fixed[1] ?? '') ? 1 : toNumber(fixed[1] ?? '');
    return { amount: { kind: 'constant', value: count }, unit };
  }
  return fail(part, 'Write a time in seconds, minutes, hours or days, such as “10 minutes”.');
}

function rollText(roll: Roll, context: EntryContext, quoted: boolean) {
  const against =
    roll.basis === 'skill'
      ? 'the skill'
      : roll.basis === 'prose_only'
        ? 'as described'
        : roll.basis === 'attribute'
          ? attributeText(roll.attribute ?? '')
          : nameText(roll.skillName ?? '', context.names.skills, quoted);
  const modifier = roll.modifier ? ` at ${signed(roll.modifier)}` : '';
  return `roll ${against}${modifier}${roll.notes === undefined ? '' : ` (note ${quote(roll.notes)})`}`;
}
const NOTE = new RegExp(`^(.*?)\\s*\\(note\\s*:?\\s*(${QUOTED})\\)$`, 'dsiu');
const MODIFIED = new RegExp(`^(.*?\\S)\\s*(?:\\s+at\\s*)?(${SIGNED})$`, 'dsi');
function readRoll(part: Span, reading: Reading): Roll {
  const note = NOTE.exec(part.text);
  const rest = note ? group(part, note, 1) : part;
  const modified = MODIFIED.exec(rest.text);
  const against = modified ? group(rest, modified, 1) : rest;
  const shared = {
    modifier: modified ? toNumber(modified[2] ?? '') : 0,
    ...(note ? { notes: unquoted(note[2] ?? '') ?? '' } : {}),
  };
  if (/^(?:(?:the|this)\s+)?skill$/i.test(against.text)) return { basis: 'skill', ...shared };
  if (/^as\s+described$/i.test(against.text)) return { basis: 'prose_only', ...shared };
  const attribute = against.text === 'Other' ? 'Other' : attributeNamed(against.text);
  if (attribute) return { basis: 'attribute', attribute, ...shared };
  return {
    basis: 'other_skill',
    skillName: readName(against, reading, 'skill', [
      { label: 'Use this entry’s own skill', text: 'the skill' },
    ]),
    ...shared,
  };
}

/** Words that name something else, so they cannot be the thing used up. */
const NOT_A_THING =
  /^(?:sec(?:ond)?s?|min(?:ute)?s?|hours?|hrs?|days?|weeks?|points?|fatigue(?: points?)?|hit points?|health|fp|hp|uses?)$/i;
const BARE_THING = /^(?!.*\band\b)\p{L}[\p{L}\p{N}\s'’-]*$/iu;
export function costText(
  { resource, amount, label }: Cost,
  context: EntryContext,
  quoted: boolean,
) {
  const words = amountText(amount, context, quoted);
  if (words === null) return null;
  const one = amount.kind === 'constant' && amount.value === 1;
  const plainLabel = label && !quoted && BARE_THING.test(label) && !NOT_A_THING.test(label);
  const thing =
    resource === 'quantity'
      ? label === undefined
        ? one
          ? 'use'
          : 'uses'
        : plainLabel
          ? label
          : quote(label)
      : resource.toUpperCase();
  const purpose = resource !== 'quantity' && label !== undefined ? ` for ${quote(label)}` : '';
  return amount.kind === 'constant'
    ? `costs ${words} ${thing}${purpose}`
    : `costs ${thing}${purpose} equal to ${words}`;
}
const COUNTED = new RegExp(`^(an?|${NUMBER})\\s+(\\S.*)$`, 'dsi');
const PURPOSE = new RegExp(
  `^(FP|HP|fatigue(?: points?)?|hit points?)\\s+for\\s+(${QUOTED})$`,
  'iu',
);
function readCost(part: Span, reading: Reading): Cost {
  const equal = EQUAL.exec(part.text);
  const counted = COUNTED.exec(part.text);
  const match = equal ?? counted;
  if (!match) return fail(part, 'Write what it costs, such as “1 FP” or “2 bandages”.');
  const thing = group(part, match, equal ? 1 : 2);
  const count = match[1] ?? '';
  const amount = equal
    ? readAmount(group(part, equal, 2), reading)
    : { kind: 'constant' as const, value: /^an?$/i.test(count) ? 1 : toNumber(count) };
  const purpose = PURPOSE.exec(thing.text);
  const word = purpose?.[1] ?? thing.text;
  const label = purpose ? { label: (unquoted(purpose[2] ?? '') ?? '').trim() } : {};
  if (/^(?:FP|fatigue(?: points?)?)$/i.test(word)) return { resource: 'fp', amount, ...label };
  if (/^(?:HP|hit points?)$/i.test(word)) return { resource: 'hp', amount, ...label };
  if (/^uses?$/i.test(thing.text)) return { resource: 'quantity', amount };
  const kept = unquoted(thing.text);
  if (kept === undefined && (NOT_A_THING.test(thing.text) || !BARE_THING.test(thing.text)))
    fail(thing, 'A cost is FP, HP or a number of things. Write time as “takes 10 minutes”.', [
      { label: `Keep “${thing.text}”`, text: quote(thing.text) },
    ]);
  return { resource: 'quantity', amount, label: kept?.trim() ?? thing.text };
}

/** The opponent is named for the reader, so an attribute or a specialty stays as written. */
function readOpponent(part: Span, reading: Reading): string {
  const kept = unquoted(part.text);
  if (kept !== undefined) return kept.trim() || fail(part, 'Name what the opponent rolls.');
  if (/^(?:ST|DX|IQ|HT|Will|Per|Perception)$/i.test(part.text))
    return /^per(ception)?$/i.test(part.text)
      ? part.text.length > 3
        ? 'Perception'
        : 'Per'
      : (attributeNamed(part.text) ?? part.text);
  const name = readName(part, reading, 'skill');
  const special = reading.context.names.skills.includes(name) ? -1 : name.indexOf('/');
  return special < 0 ? name : `${name.slice(0, special)} (${name.slice(special + 1)})`;
}
function opponentText(opponent: string, context: EntryContext, quoted: boolean) {
  const base = opponent.replace(/ \([^()]*\)$/, '');
  return !quoted &&
    (attributeNamed(opponent) ||
      context.names.skills.includes(opponent) ||
      context.names.skills.includes(base))
    ? opponent
    : quote(opponent);
}

type Header = Partial<Pick<SkillAction, 'time' | 'roll' | 'contest'>> & { costs?: Cost[] };
/** One clause before the outcomes, or null when it starts like none of them. */
function readClause(part: Span, reading: Reading): Header | null {
  const time = /^takes?\s+(.*)$/dis.exec(part.text);
  if (time) return { time: readTime(group(part, time, 1), reading) };
  const roll = /^rolls?\s+(?:(?:against|vs\.?|versus)\s+)?(.*)$/dis.exec(part.text);
  if (roll) return { roll: readRoll(group(part, roll, 1), reading) };
  const cost = /^costs?\s+(.*)$/dis.exec(part.text);
  if (cost)
    return {
      costs: split(group(part, cost, 1), '\\s+and\\s+(?:costs\\s+)?(?=\\d)').map((item) =>
        readCost(item, reading),
      ),
    };
  const contest =
    /^(?:an?\s+)?(quick|regular)\s+contest\s+(?:against|vs\.?|versus|with)\s+(.*)$/dis.exec(
      part.text,
    );
  if (contest)
    return {
      contest: {
        kind: (contest[1] ?? '').toLowerCase() as Contest['kind'],
        opponent: readOpponent(group(part, contest, 2), reading),
      },
    };
  return null;
}
function readHeader(header: Span, reading: Reading): Header {
  const found: Header = {};
  for (const item of split(header, ';|(?<!\\bvs)\\.\\s+')) {
    const part = span(item.text.replace(/\s*\.$/, ''), item.at);
    if (!part.text) continue;
    const clause = readClause(part, reading);
    if (!clause)
      return fail(
        part,
        /^(?:on\s+)?(?:an?\s+)?(?:critical\s+)?(?:success|failure)\b/i.test(part.text)
          ? 'Write a colon after “success” or “failure”, then what happens.'
          : 'Write “takes 10 minutes”, “roll the skill”, “costs 1 FP”, “quick contest against Stealth”, or “success:” and what happens, with a semicolon between them.',
      );
    const { costs, ...rest } = clause;
    if (Object.keys(rest).some((key) => key in found))
      fail(part, 'This is said twice. An action has one time, one roll and one contest.');
    Object.assign(found, rest);
    if (costs) found.costs = [...(found.costs ?? []), ...costs];
  }
  return found;
}

// ---------------------------------------------------------------- outcomes

const MARK = `(?:on\\s+)?(?:an?\\s+)?(critical\\s+)?(success|failure)\\b((?:${QUOTED}|[^:;"“”])*):`;
/** An outcome starts the rules, or follows a semicolon or the end of a sentence. */
const BOUNDARY = `(?:^\\s*|;\\s*|(?<=[.!?])\\s+)(?=${MARK})`;
const AT_MARK = new RegExp(MARK, 'diuy');

export function marginText({
  on,
  minimumMargin: low,
  maximumMargin: high,
}: Pick<Outcome, 'on' | 'minimumMargin' | 'maximumMargin'>): string | null {
  if (low === undefined && high === undefined) return '';
  const failure = on.endsWith('failure');
  // A failure's margin is stored below zero; "by 3 or more" is −3 or less.
  const least = failure ? (high === undefined ? undefined : 0 - high) : low;
  const most = failure ? (low === undefined ? undefined : 0 - low) : high;
  if ((least ?? 0) < 0 || (most ?? 0) < 0) return null;
  if (least === undefined) return ` by ${most} or less`;
  if (most === undefined) return ` by ${least} or more`;
  return least === most ? ` by ${least}` : ` by ${least} to ${most}`;
}
function markText(outcome: Outcome, context: EntryContext, quoted: boolean): string | null {
  const margin = marginText(outcome);
  const amount = outcome.amount && amountText(outcome.amount, context, quoted);
  if (margin === null || amount === null) return null;
  const kind = outcome.kind === 'note' ? (amount === undefined ? '' : 'amount') : outcome.kind;
  return `${outcome.on.replace('_', ' ')}${margin}${kind && `, ${kind}`}${
    amount === undefined ? '' : ` ${amount}`
  }:`;
}
const MARGIN = new RegExp(
  `^by\\s+(${DIGITS})(?:\\s*(\\+)|\\s+or\\s+(more|less)|\\s+to\\s+(${DIGITS}))?$`,
  'i',
);
const KIND = /^(healing|recovery|damage|distance|time|amount)(?:\s+(.*))?$/dis;
function readMark(mark: Span, critical: boolean, word: string, reading: Reading) {
  const failure = word.toLowerCase() === 'failure';
  const outcome: Omit<Outcome, 'text'> = {
    on: `${critical ? 'critical_' : ''}${failure ? 'failure' : 'success'}` as Outcome['on'],
    kind: 'note',
  };
  const parts = mark.text ? split(mark, ',').filter((part) => part.text) : [];
  const margin = MARGIN.exec(parts[0]?.text ?? '');
  if (margin) {
    parts.shift();
    const first = toNumber(margin[1] ?? '');
    const second = margin[4] === undefined ? first : toNumber(margin[4]);
    const least = /less/i.test(margin[3] ?? '') ? undefined : Math.min(first, second);
    const most = margin[2] || /more/i.test(margin[3] ?? '') ? undefined : Math.max(first, second);
    const [low, high] = failure
      ? [most === undefined ? undefined : 0 - most, least === undefined ? undefined : 0 - least]
      : [least, most];
    if (low !== undefined) outcome.minimumMargin = low;
    if (high !== undefined) outcome.maximumMargin = high;
  }
  const part = parts.shift();
  const extra = parts[0];
  if (extra) fail(extra, 'Write the colon here, then what happens.');
  if (!part) return outcome;
  const kind = KIND.exec(part.text);
  if (!kind)
    return fail(
      part,
      'After “success” or “failure”, write only a margin such as “by 5 or more”, or “, healing 2”.',
    );
  const named = (kind[1] ?? '').toLowerCase();
  const amount = kind[2] === undefined ? undefined : group(part, kind, 2);
  if (named === 'amount' && !amount) fail(part, 'Write the amount, such as “amount 3”.');
  if (amount && /^\d+\s*d/i.test(amount.text))
    fail(amount, 'Dice are not rolled from here. Write them after the colon.');
  return {
    ...outcome,
    kind: named === 'amount' ? ('note' as const) : (named as Outcome['kind']),
    ...(amount ? { amount: readAmount(amount, reading) } : {}),
  };
}

/** An outcome word in the middle of a sentence, or a misspelled one after a semicolon. */
const LOOSE_MARK =
  /(?:^|[^\p{L}])(?:success\p{L}*|succeed\p{L}*|fail(?:s|ed|ure|ures)?|crit(?:ical)?(?:ly)?|fumbled?s?)(?![\p{L}])[^:;.!?]{0,30}:/iu;
/** True when a semicolon or full stop is followed by something that could be a rule of its own. */
function holdsRule(prose: Span, reading: Reading): boolean {
  if (LOOSE_MARK.test(prose.text)) return true;
  let from = 0;
  const parts: string[] = [];
  for (const { index } of prose.text.matchAll(/[;.!?](?=\s)|;/g)) {
    parts.push(prose.text.slice(from, index));
    from = index + 1;
  }
  parts.push(prose.text.slice(from));
  return parts.some((part, index) => {
    const label = /^\s*((?:[\p{L}'’]+\s+){0,3}[\p{L}'’]+)(?:\s+by\s[^:]{1,20})?\s*:/u.exec(part);
    const words = label?.[1]?.split(/\s+/) ?? [];
    if (words.some((word) => similarNames(word, ['success', 'failure', 'critical']).length))
      return true;
    if (!index) return false;
    const clause = attempt(reading, () => readClause(span(part.replace(/\s*\.\s*$/, '')), reading));
    return clause !== null && !isProblem(clause);
  });
}
/** A quotation left open here goes on past this point; an inch mark follows a digit. */
const quotationOpen = (text: string) =>
  (text.match(/(?<!\d)"/g)?.length ?? 0) % 2 === 1 ||
  (text.match(/“/g)?.length ?? 0) > (text.match(/”/g)?.length ?? 0);

/** The outcome's words from `from`, and where the next outcome starts. */
function readProse(line: Span, from: number, reading: Reading): { text: string; next: number } {
  const start = from + (/^\s*/.exec(line.text.slice(from))?.[0].length ?? 0);
  const quoted = new RegExp(`(${QUOTED})\\s*[.;]?\\s*(?=$|${MARK})`, 'iuy');
  quoted.lastIndex = start;
  const whole = quoted.exec(line.text);
  if (whole)
    return {
      text: unquoted(whole[1] ?? '') || fail(span(whole[0], line.at + start), 'Say what happens.'),
      next: start + whole[0].length,
    };
  const boundary = new RegExp(`(?:;\\s*|(?<=[.!?])\\s+)(?=${MARK})`, 'giu');
  boundary.lastIndex = start;
  const found = boundary.exec(line.text);
  const end = found?.index ?? line.text.length;
  const prose = span(line.text.slice(start, end), line.at + start);
  if (!prose.text) fail({ text: ' ', at: line.at + from - 1 }, 'Say what happens after the colon.');
  if ((found && quotationOpen(prose.text)) || holdsRule(prose, reading))
    fail(
      prose,
      'Part of this outcome reads like another rule. Start each outcome after a semicolon, put time, roll and cost before the outcomes, or put these words in double quotes.',
      [{ label: 'Keep it as one outcome', text: quote(prose.text) }],
    );
  return { text: prose.text, next: found ? found.index + found[0].length : line.text.length };
}
function readOutcomes(line: Span, reading: Reading): Outcome[] {
  const outcomes: Outcome[] = [];
  let at = 0;
  while (at < line.text.length) {
    AT_MARK.lastIndex = at;
    const mark = AT_MARK.exec(line.text);
    if (!mark)
      return fail(span(line.text.slice(at), line.at + at), 'Write “success:” or “failure:”.');
    const outcome = readMark(group(line, mark, 3), Boolean(mark[1]), mark[2] ?? '', reading);
    const prose = readProse(line, at + mark[0].length, reading);
    outcomes.push({ ...outcome, text: prose.text });
    at = prose.next;
  }
  return outcomes;
}

// ------------------------------------------------------------------ action

function readBody(rest: Span, reading: Reading) {
  const first = outsideQuotes(rest.text, BOUNDARY)[0];
  const at = first ? first.index + first[0].length : rest.text.length;
  const header = readHeader(span(rest.text.slice(0, at), rest.at), reading);
  return {
    ...header,
    costs: header.costs ?? [],
    outcomes: readOutcomes(span(rest.text.slice(at), rest.at + at), reading),
  };
}
export function readAction(
  text: string,
  context: EntryContext,
  stored: SkillAction | undefined,
): RuleRead<SkillAction> {
  return readLine(context, inputsOf(stored), (reading) => {
    const line = span(text);
    const { name, rest } = readTitle(line, 'action');
    const written = { label: name, ...readBody(rest, reading) };
    checked(skillAction, { id: 'new', ...written }, line);
    return {
      id: stored?.id ?? '',
      ...written,
      ...(stored?.sourceText === undefined ? {} : { sourceText: stored.sourceText }),
    };
  });
}

/**
 * An action's clauses: from its name to the last words before the outcomes,
 * then the opening of each outcome. What an outcome says is plain text.
 */
export function markAction(
  { text, context, whole, entry }: Written<SkillAction>,
  explained: typeof actionBreakdown,
): readonly Clause[] {
  const line = span(text);
  const reading: Reading = { context, inputs: [], links: [] };
  const title = attempt(reading, () => readTitle(line, 'action'));
  if (isProblem(title)) return [];
  const { rest } = title;
  const ranges: (Range & { readonly problem?: Clause['problem'] })[] = [];
  const first = outsideQuotes(rest.text, BOUNDARY)[0];
  const from = first ? first.index + first[0].length : rest.text.length;
  const header = span(rest.text.slice(0, from), rest.at);
  const read = attempt(reading, () => readHeader(header, reading));
  const opening = trimmed(text.slice(0, header.at + header.text.replace(/\s*;$/, '').length));
  ranges.push({ ...opening, ...(isProblem(read) ? { problem: read.note } : {}) });
  const outcomes: Omit<Outcome, 'text'>[] = [];
  let at = from;
  while (at < rest.text.length) {
    AT_MARK.lastIndex = at;
    const mark = AT_MARK.exec(rest.text);
    if (!mark) break;
    const start = rest.at + at;
    const end = start + mark[0].length;
    const outcome = attempt(reading, () =>
      readMark(group(rest, mark, 3), Boolean(mark[1]), mark[2] ?? '', reading),
    );
    const prose = attempt(reading, () => readProse(rest, at + mark[0].length, reading));
    const wrong = [outcome, prose].find(isProblem);
    if (!isProblem(outcome)) outcomes.push(outcome);
    ranges.push({
      start,
      end: isProblem(prose) ? Math.max(end, prose.note.end) : end,
      ...(wrong ? { problem: wrong.note } : {}),
    });
    if (!isProblem(prose)) at = prose.next;
    else {
      // The words that cannot be read end where the next outcome begins.
      const next = new RegExp(`(?:;\\s*|(?<=[.!?])\\s+)(?=${MARK})`, 'giu');
      next.lastIndex = at + mark[0].length;
      const found = next.exec(rest.text);
      at = found ? found.index + found[0].length : rest.text.length;
    }
  }
  const action = whole.ok
    ? whole.value
    : {
        costs: [],
        ...(isProblem(read) ? { roll: { basis: 'skill' as const, modifier: 0 } } : read),
        outcomes,
      };
  const breakdown = explained(action, entry, context);
  return ranges.map(({ start, end, problem }) => ({
    start,
    end,
    ...(problem && !whole.ok ? { problem } : { breakdown }),
    set: 'action',
  }));
}

function actionText(action: SkillAction, context: EntryContext, quoted: boolean): string | null {
  const header = [
    ...(action.time ? [timeText(action.time, context, quoted)] : []),
    ...action.costs.map((cost) => costText(cost, context, quoted)),
    ...(action.roll ? [rollText(action.roll, context, quoted)] : []),
    ...(action.contest
      ? [
          `${action.contest.kind} contest against ${opponentText(action.contest.opponent, context, quoted)}`,
        ]
      : []),
  ];
  if (header.includes(null)) return null;
  let body = header.join('; ');
  for (const outcome of action.outcomes) {
    const mark = markText(outcome, context, quoted);
    if (mark === null) return null;
    const prose = quoted || !standsBare(outcome.text, context) ? quote(outcome.text) : outcome.text;
    // After a full sentence the next outcome starts like one, as a book prints it.
    const sentence = /[.!?]$/.test(body);
    const start = sentence ? `${mark.charAt(0).toUpperCase()}${mark.slice(1)}` : mark;
    body += `${body && (sentence ? ' ' : '; ')}${start} ${prose}`;
  }
  return `${titleText(action.label, quoted)}:${body && ` ${body}`}`;
}
/** Whether an outcome's words mean only themselves without quotes. */
function standsBare(text: string, context: EntryContext): boolean {
  if (quotationOpen(text)) return false;
  const line = `success: ${text}`;
  const read = readLine(context, [], (reading) => readOutcomes(span(line), reading));
  return read.ok && read.value.length === 1 && read.value[0]?.text === text;
}
export const writeAction = (action: SkillAction, context: EntryContext): string | null =>
  writeLine(
    action,
    (quoted) => actionText(action, context, quoted),
    (text) => readAction(text, context, undefined),
  );
