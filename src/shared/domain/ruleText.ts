import { type RangedRange, type WeaponMode, ammoWeight, weaponMode } from '../schemas/inventory.ts';
/**
 * Reads and writes library rules as the lines a GURPS book prints:
 * "First Aid−12, Physician−5, or Veterinary−5", "IQ 12+ and Magery 0+",
 * "Swing: sw+1 cut, reach 1, parry 0, ST 10, Broadsword".
 *
 * The stored rule is the truth and the line is a view of it. Every `write*`
 * reads its own line back and returns null when the result differs, so a rule
 * a line cannot express is never offered for editing as text. Every `read*`
 * takes the stored rule and hands back the original object for each clause
 * whose text did not change, so details a line does not show survive.
 *
 * Text is understood or refused, never guessed: a name the library lacks and
 * wording outside the grammar are problems until corrected or put in quotes.
 */
import type { SkillDefault, SkillDefaults, SkillPrerequisite } from '../schemas/skillRules.ts';
import { skillDefaults, skillPrerequisite } from '../schemas/skillRules.ts';
import { AMMO_WEIGHT_BASES, formatAmmoWeight } from './ammoWeight.ts';

export interface RuleNames {
  readonly skills: readonly string[];
  readonly traits: readonly string[];
}
export interface RuleFix {
  readonly label: string;
  /** Replaces the problem's `start`–`end` range. */
  readonly text: string;
}
export interface RuleNote {
  readonly start: number;
  readonly end: number;
  readonly message: string;
  /** The message in a few words, for beside corrections that say the rest. */
  readonly brief?: string;
  readonly fixes: readonly RuleFix[];
}
export interface RuleLink {
  readonly start: number;
  readonly end: number;
  readonly kind: 'skill' | 'trait';
  readonly name: string;
}
export type RuleRead<T> =
  | {
      readonly ok: true;
      readonly value: T;
      readonly links: readonly RuleLink[];
    }
  | { readonly ok: false; readonly problem: RuleNote };

class Problem extends Error {
  constructor(readonly note: RuleNote) {
    super(note.message);
  }
}
const fail = (
  start: number,
  end: number,
  message: string,
  fixes: RuleFix[] = [],
  brief?: string,
): never => {
  throw new Problem({ start, end, message, fixes, ...(brief ? { brief } : {}) });
};
/** Said beside the corrections for a name the library lacks. */
export const NOT_HERE = 'Not in this library';

const MINUS = '−';
const signed = (value: number) => (value < 0 ? `${MINUS}${-value}` : `+${value}`);
const plain = (value: number) => (value < 0 ? `${MINUS}${-value}` : String(value));
const integer = (text: string) => Number(text.replace(/[−–]/g, '-').replace(/\s/g, ''));
const fold = (text: string) => text.trim().replace(/\s+/g, ' ').toLowerCase();
const quote = (text: string) => `"${text.replace(/[\\"]/g, '\\$&')}"`;
/**
 * Names that may stand in a line without quotes: not led by punctuation or the
 * grammar's own words, with at most one closed pair of parentheses at the end.
 */
const BARE_NAME =
  /^(?!(?:or|and|skill|trait|(?:all|any)\s+of)(?![\p{L}\p{N}])|none$)[\p{L}\p{N}][^"\\()]*(?:\([^"\\()]*\))?$/iu;
const has = (names: readonly string[], name: string) =>
  names.some((item) => fold(item) === fold(name));

/** Pasted full-width and typographic characters as typed ones, position for position. */
export const typed = (text: string) =>
  text.replace(/"(?:[^"\\]|\\.)*"|[\u2010-\u2012\u2014\ufe63\u3000\uff01-\uff5e]/g, (found) =>
    found.startsWith('"')
      ? found
      : found === '\u3000'
        ? ' '
        : found >= '\uff01' && found <= '\uff5e'
          ? String.fromCharCode(found.charCodeAt(0) - 0xfee0)
          : '-',
  );

/** Order-insensitive equality that treats an undefined key as absent. */
export function sameRule(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  if (!a || !b || typeof a !== 'object' || typeof b !== 'object') return false;
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  const left = a as Record<string, unknown>;
  const right = b as Record<string, unknown>;
  for (const key of new Set([...Object.keys(left), ...Object.keys(right)]))
    if (!sameRule(left[key], right[key])) return false;
  return true;
}

/** Edits between two texts, or more than `most` once that is certain. */
function distance(a: string, b: string, most: number): number {
  if (Math.abs(a.length - b.length) > most) return most + 1;
  let row = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const next = [i];
    for (let j = 1; j <= b.length; j++)
      next[j] = Math.min(
        (row[j] ?? 0) + 1,
        (next[j - 1] ?? 0) + 1,
        (row[j - 1] ?? 0) + (a[i - 1] === b[j - 1] ? 0 : 1),
      );
    if (Math.min(...next) > most) return most + 1;
    row = next;
  }
  return row[b.length] ?? 0;
}
const foldedNames = new WeakMap<
  readonly string[],
  readonly (readonly [name: string, folded: string])[]
>();
/** Library names a typed name probably meant, closest first. */
export function similarNames(typed: string, names: readonly string[], limit = 3): string[] {
  // No name is this long, and the text may be a whole passage.
  if (typed.length > 250) return [];
  const wanted = fold(typed);
  const allowed = Math.max(1, Math.floor(wanted.length / 4));
  let known = foldedNames.get(names);
  if (!known) {
    known = [...new Set(names)].map((name) => [name, fold(name)] as const);
    foldedNames.set(names, known);
  }
  return known
    .map(([name, folded]) => ({ name, d: distance(wanted, folded, allowed) }))
    .filter(({ d }) => d <= allowed)
    .sort((a, b) => a.d - b.d || (a.name < b.name ? -1 : 1))
    .slice(0, limit)
    .map(({ name }) => name);
}

/** Book shorthand for a group of specialties, which is one specialty's name only in quotes. */
export const LOOSE_SPECIALTY =
  /^(?:(?:any|same|all|every|each|most|some|other|others|another|matching|appropriate|relevant|corresponding|similar)\b(?!-)|varies$|the\s)/i;
/** The end of "12 or higher", a common way to write "12+". */
const OR_MORE = /\s*(?:\+|or\s+(?:more|higher|better|above|greater)\b)/iy;

/** What may follow a name: nothing, "/TL", a separator, a specialty, a number or a joining word. */
const AFTER_NAME =
  /\s*(?:$|[,;()]|[+\-−–]\s*\d)|\/TL\d*\^?(?=\s|$|[,;()+\-−–])|\s+(?:(?:or|and|at)\b|[−-]?\d)/iy;
const QUOTED = /"((?:[^"\\]|\\.)*)"/y;
const ATTRIBUTE = /(ST|DX|IQ|HT|Will|Perception|Per|Other)\b/iy;
type Attribute = Extract<SkillDefault, { kind: 'attribute' }>['attribute'];
const attributeOf = (text: string): Attribute => {
  const lower = text.toLowerCase();
  if (lower.startsWith('per')) return 'Per';
  if (lower === 'will') return 'Will';
  if (lower === 'other') return 'Other';
  return text.toUpperCase() as Attribute;
};

interface NameRead {
  readonly name: string;
  readonly start: number;
  readonly end: number;
  readonly quoted: boolean;
}

class Reader {
  pos = 0;
  readonly links: RuleLink[] = [];
  readonly text: string;
  /** A final full stop is punctuation, not part of the last name. */
  readonly end: number;
  constructor(
    text: string,
    readonly names: RuleNames,
  ) {
    this.text = typed(text);
    this.end = text.replace(/[\s.]+$/, '').length;
  }
  private get body() {
    return this.text.slice(0, this.end);
  }
  space() {
    while (this.pos < this.end && /\s/.test(this.text[this.pos] ?? '')) this.pos++;
  }
  get done() {
    this.space();
    return this.pos >= this.end;
  }
  match(pattern: RegExp): RegExpExecArray | null {
    pattern.lastIndex = this.pos;
    return pattern.exec(this.body);
  }
  take(pattern: RegExp): RegExpExecArray | null {
    const found = this.match(pattern);
    if (found) this.pos = pattern.lastIndex;
    return found;
  }
  nameEndsAt(at: number) {
    AFTER_NAME.lastIndex = at;
    return AFTER_NAME.test(this.body);
  }
  /** Reads a quoted name, the longest library name here, or the words up to the next separator. */
  name(candidates: readonly string[]): NameRead {
    this.space();
    const start = this.pos;
    const quoted = this.take(QUOTED);
    if (quoted) {
      const name = (quoted[1] ?? '').replace(/\\(.)/g, '$1').trim();
      if (!name) fail(start, this.pos, 'Enter a name.');
      return { name, start, end: this.pos, quoted: true };
    }
    let known = '';
    const rest = this.body.slice(start).toLowerCase();
    if (!/^(?:or|and)\b/.test(rest))
      for (const candidate of candidates)
        if (
          candidate.length > known.length &&
          BARE_NAME.test(candidate) &&
          rest.startsWith(candidate.toLowerCase()) &&
          this.nameEndsAt(start + candidate.length)
        )
          known = candidate;
    if (known) {
      const end = start + known.length;
      this.techLevelSuffix(end);
      return { name: known, start, end, quoted: false };
    }
    let at = start;
    while (at < this.end && !this.nameEndsAt(at)) at++;
    const name = this.body.slice(start, at).trim();
    // A name spelled like the grammar's own words has to be quoted.
    if (!name || name.includes('"') || /^(?:(?:or|and)\b|none$)/i.test(name))
      fail(start, Math.max(at, Math.min(start + 1, this.text.length)), 'Enter a name here.');
    const end = start + name.length;
    this.techLevelSuffix(end);
    return { name, start, end, quoted: false };
  }
  /** Skills are defined without the "/TL" a book prints; a numbered one is a rule of its own. */
  private techLevelSuffix(at: number) {
    this.pos = at;
    if (this.take(/\/TL(?![\d^])/iy)) return;
    const numbered = this.match(/\/TL[\d^]+/iy);
    if (numbered)
      fail(at, at + numbered[0].length, 'A skill can’t be tied to one tech level here.', [
        { label: 'Use any tech level', text: '' },
      ]);
  }
  link(kind: RuleLink['kind'], read: NameRead) {
    const names = kind === 'skill' ? this.names.skills : this.names.traits;
    if (has(names, read.name))
      this.links.push({ kind, name: read.name, start: read.start, end: read.end });
    else if (!read.quoted)
      fail(
        read.start,
        read.end,
        `${read.name} is not in this library.`,
        [
          ...similarNames(read.name, names).map((name) => ({ label: `Use ${name}`, text: name })),
          { label: `Keep “${read.name}”`, text: quote(read.name) },
        ],
        NOT_HERE,
      );
  }
  /** "(Pistol)", "(any)" or "(same)" after a skill name. */
  specialty(): { kind: 'exact'; value: string } | { kind: 'any' } | { kind: 'same' } | undefined {
    const start = this.pos;
    if (!this.take(/\s*\(\s*/y)) return undefined;
    const quoted = this.take(QUOTED);
    const text = quoted
      ? (quoted[1] ?? '').replace(/\\(.)/g, '$1').trim()
      : (this.take(/[^()",]+/y)?.[0] ?? '').trim();
    if (!text || !this.take(/\s*\)/y))
      fail(start, Math.max(this.pos, start + 1), 'Finish the specialty, for example (Pistol).');
    if (!quoted && /\b(?:or|and)\b/i.test(text))
      fail(
        start,
        this.pos,
        'Write one specialty at a time, such as Survival (Desert) or Survival (Bank).',
        [{ label: `“${text}” is one specialty`, text: ` (${quote(text)})` }],
      );
    if (!quoted && /^any$/i.test(text)) return { kind: 'any' };
    if (!quoted && /^same$/i.test(text)) return { kind: 'same' };
    if (!quoted && LOOSE_SPECIALTY.test(text))
      fail(start, this.pos, 'Write (any), (same), or the name of one specialty.', [
        { label: 'Any specialty', text: ' (any)' },
        { label: 'The same specialty', text: ' (same)' },
        { label: `“${text}” is one specialty`, text: ` (${quote(text)})` },
      ]);
    return { kind: 'exact', value: text };
  }
  /** Reuses a stored clause whose written form is still here, once per stored clause. */
  reuse<T>(stored: Map<string, T[]>): T | undefined {
    this.space();
    let found = '';
    for (const [text, clauses] of stored)
      if (
        clauses.length > 0 &&
        text.length > found.length &&
        this.body.startsWith(text, this.pos) &&
        /^\s*(?:$|[,;)]|(?:or|and)\b)/.test(this.body.slice(this.pos + text.length))
      )
        found = text;
    if (!found) return undefined;
    this.pos += found.length;
    return stored.get(found)?.shift();
  }
}

function run<T>(reader: Reader, body: () => T): RuleRead<T> {
  try {
    const value = body();
    return { ok: true, value, links: reader.links };
  } catch (cause) {
    if (cause instanceof Problem) return { ok: false, problem: cause.note };
    throw cause;
  }
}

type Specialty = { kind: 'exact'; value: string } | { kind: 'any' } | { kind: 'same' } | string;
function specialtyText(specialty: Specialty | undefined, quoted: boolean): string {
  if (specialty === undefined) return '';
  const value =
    typeof specialty === 'string'
      ? specialty
      : specialty.kind === 'exact'
        ? specialty.value
        : specialty.kind;
  const literal = typeof specialty !== 'string' && specialty.kind !== 'exact';
  const needsQuotes =
    quoted || /[()",\\]|\b(?:or|and)\b/i.test(value) || LOOSE_SPECIALTY.test(value.trim());
  return ` (${needsQuotes && !literal ? quote(value) : value})`;
}

/** Picks the plain form of a clause, or the quoted one when the plain form reads differently. */
function clause<T>(
  value: T,
  write: (value: T, quoted: boolean) => string | null,
  read: (text: string) => RuleRead<unknown>,
): string | null {
  for (const quoted of [false, true]) {
    const text = write(value, quoted);
    if (text === null) return null;
    const back = read(text);
    if (back.ok && sameRule(back.value, value)) return text;
  }
  // Still shown, and kept whole while untouched, but not readable once changed.
  return write(value, true);
}
/** Written form to stored clauses; empty when two different clauses look the same. */
function clauseMap<T>(clauses: readonly (readonly [string | null, T])[]): Map<string, T[]> {
  const map = new Map<string, T[]>();
  for (const [text, value] of clauses) {
    if (text === null) return new Map();
    const alike = map.get(text);
    if (!alike) map.set(text, [value]);
    else if (sameRule(alike[0], value)) alike.push(value);
    else return new Map();
  }
  return map;
}
/** A stored rule may name something the library lacks; that name needs no second confirmation. */
const withNames = (
  names: RuleNames,
  skills: readonly string[],
  traits: readonly string[] = [],
): RuleNames => ({ skills: [...names.skills, ...skills], traits: [...names.traits, ...traits] });
const joined = (parts: readonly string[], word: 'or' | 'and') =>
  parts.length < 3
    ? parts.join(` ${word} `)
    : `${parts.slice(0, -1).join(', ')}, ${word} ${parts.at(-1)}`;

// ---------------------------------------------------------------- defaults

const conditionText = (condition: NonNullable<SkillDefault['conditions']>[number]) =>
  condition.kind === 'task'
    ? `for ${quote(condition.task)}`
    : condition.kind === 'character_fact'
      ? `if ${quote(condition.fact)}`
      : condition.kind === 'campaign_rule'
        ? `if campaign rule ${quote(condition.rule)} is ${JSON.stringify(condition.value)}`
        : `if same ${quote(condition.dimension)}`;

function defaultText(value: SkillDefault, quoted: boolean): string {
  const name = (text: string) => (quoted || !BARE_NAME.test(text) ? quote(text) : text);
  const base =
    value.kind === 'attribute'
      ? value.attribute === 'Per'
        ? 'Perception'
        : value.attribute
      : value.kind === 'skill'
        ? name(value.name) + specialtyText(value.specialization, quoted)
        : value.kind === 'skill_group'
          ? `any skill in ${quote(value.group)}${specialtyText(value.specialization, quoted)}`
          : `any skill tagged ${quote(value.tag)}${specialtyText(value.specialization, quoted)}`;
  const conditions = (value.conditions ?? []).map((item) => ` ${conditionText(item)}`).join('');
  return `${base}${value.modifier ? signed(value.modifier) : ''}${conditions}`;
}

function defaultClause(reader: Reader): SkillDefault {
  reader.space();
  const start = reader.pos;
  const group = reader.take(/any skill (in|tagged)\s+(?=")/iy);
  let base: SkillDefault;
  const attribute = group ? null : reader.match(ATTRIBUTE);
  if (group) {
    const { name } = reader.name([]);
    const specialization = reader.specialty();
    base =
      group[1]?.toLowerCase() === 'in'
        ? { kind: 'skill_group', group: name, modifier: 0 }
        : { kind: 'skill_tag', tag: name, modifier: 0 };
    if (specialization) base = { ...base, specialization };
  } else if (
    attribute &&
    /^\s*(?:$|,|[+\-−–]\s*\d|or\b|and\b)/.test(
      reader.text.slice(start + attribute[0].length, reader.end),
    )
  ) {
    reader.pos += attribute[0].length;
    base = { kind: 'attribute', attribute: attributeOf(attribute[0]), modifier: 0 };
  } else {
    const read = reader.name(reader.names.skills);
    const specialization = reader.specialty();
    reader.link('skill', read);
    base = { kind: 'skill', name: read.name, modifier: 0 };
    if (specialization) base = { ...base, specialization };
  }
  const at = reader.pos;
  const amount = reader.take(/\s*([+\-−–]\s*\d+)/y);
  if (amount) {
    const modifier = integer(amount[1] ?? '');
    if (modifier > 0 || modifier < -50)
      fail(at, reader.pos, 'A default is a penalty from 0 to −50.', [
        {
          label: `Use ${MINUS}${Math.min(50, Math.abs(modifier))}`,
          text: `${MINUS}${Math.min(50, Math.abs(modifier))}`,
        },
      ]);
    return { ...base, modifier: modifier === 0 ? 0 : modifier };
  }
  return base;
}

/** Empty text is an unwritten line (null); "None" says there is no default (an empty list). */
export function readDefaults(
  text: string,
  library: RuleNames,
  stored?: SkillDefaults | undefined,
): RuleRead<SkillDefaults> {
  const names = withDefaultNames(library, stored);
  const reader = new Reader(text, names);
  return run(reader, () => {
    reader.take(/\s*defaults?(?:\s*:|\s+to\b\s*:?)/iy);
    if (reader.done) return null;
    if (/^\s*(?:none|no\s+defaults?)$/i.test(reader.text.slice(reader.pos, reader.end))) return [];
    const kept = clauseMap(
      (stored ?? []).map((item) => [writeDefault(item, names), item] as const),
    );
    const values: SkillDefault[] = [];
    for (;;) {
      values.push(reader.reuse(kept) ?? defaultClause(reader));
      if (reader.done) break;
      const at = reader.pos;
      if (reader.take(/[,;]\s*(?:or\b)?|or\b/iy)) {
        if (reader.done) fail(at, reader.end, 'Add another default, or remove the separator.');
        continue;
      }
      const and = reader.match(/(?:[,;]\s*)?and\b/iy);
      if (and)
        fail(at, at + and[0].length, 'Defaults are alternatives. Use “or”.', [
          { label: 'Use “or”', text: 'or' },
        ]);
      const rest = reader.text.slice(at, reader.end);
      fail(at, reader.end, 'This isn’t part of a default, such as First Aid−4.', [
        ...(/^[a-z]/i.test(rest) ? [{ label: 'Add a comma', text: `, ${rest}` }] : []),
      ]);
    }
    const checked = skillDefaults.safeParse(values);
    if (!checked.success)
      fail(0, reader.end, checked.error.issues[0]?.message ?? 'These defaults are not valid.');
    return values;
  });
}
const writeDefault = (value: SkillDefault, names: RuleNames) =>
  clause(value, defaultText, (text) => {
    const reader = new Reader(text, names);
    return run(reader, () => {
      const read = defaultClause(reader);
      if (!reader.done) fail(reader.pos, reader.end, 'Unread text.');
      return read;
    });
  });

function withDefaultNames(names: RuleNames, stored: SkillDefaults | undefined): RuleNames {
  return withNames(
    names,
    (stored ?? []).flatMap((item) => (item.kind === 'skill' ? [item.name] : [])),
  );
}

/** The printed line, '' when nothing is recorded, or null when no line can carry the rule. */
export function writeDefaults(value: SkillDefaults | undefined, library: RuleNames): string | null {
  if (value == null) return '';
  if (!value.length) return 'None';
  const names = withDefaultNames(library, value);
  const clauses = value.map((item) => writeDefault(item, names));
  if (clauses.some((item) => item === null)) return null;
  const text = joined(clauses as string[], 'or');
  const back = readDefaults(text, names, value);
  return back.ok && sameRule(back.value, value) ? text : null;
}

// ------------------------------------------------------------ requirements

type Leaf = Exclude<SkillPrerequisite, { kind: 'all' | 'any' }>;
type Group = Extract<SkillPrerequisite, { kind: 'all' | 'any' }>;
const isGroup = (value: SkillPrerequisite): value is Group =>
  value.kind === 'all' || value.kind === 'any';

function leafText(value: Leaf, quoted: boolean, names: RuleNames): string {
  const name = (text: string) => (quoted || !BARE_NAME.test(text) ? quote(text) : text);
  switch (value.kind) {
    case 'attribute':
      return `${value.attribute === 'Per' ? 'Perception' : value.attribute} ${value.minimum}+`;
    case 'tech_level':
      return value.minimum === undefined
        ? `TL up to ${value.maximum}`
        : value.maximum === undefined
          ? `TL ${value.minimum}+`
          : `TL ${value.minimum} to ${value.maximum}`;
    case 'gm_permission':
      return `GM permission ${quote(value.label)}`;
    case 'campaign_rule':
      return `campaign rule ${quote(value.ruleKey)}${
        value.expectedValue === undefined ? '' : ` is ${JSON.stringify(value.expectedValue)}`
      }`;
    case 'trait': {
      const clear = has(names.traits, value.name) && !has(names.skills, value.name);
      return `${clear && !quoted ? '' : 'trait '}${name(value.name)}${
        value.minimumLevel === undefined ? '' : ` ${value.minimumLevel}+`
      }`;
    }
    case 'skill': {
      const clear = has(names.skills, value.name) && !has(names.traits, value.name);
      const points =
        value.minimumPoints === undefined
          ? ''
          : `${value.minimumPoints} ${value.minimumPoints === 1 ? 'point' : 'points'} in `;
      return `${points}${clear && !quoted ? '' : 'skill '}${name(value.name)}${specialtyText(
        value.specialization,
        quoted,
      )}${value.minimumLevel === undefined ? '' : ` ${plain(value.minimumLevel)}+`}${
        value.minimumRelativeLevel === undefined
          ? ''
          : ` at attribute${signed(value.minimumRelativeLevel)}`
      }`;
    }
  }
}

/** Takes "+" or "or higher" after a number, and refuses a limit no requirement can hold. */
function orMore(reader: Reader) {
  reader.take(OR_MORE);
  const less = reader.match(/\s*or\s+(?:less|lower|fewer|below|under)\b/iy);
  if (less)
    fail(
      reader.pos,
      reader.pos + less[0].length,
      'A requirement is a lowest level, such as “12+”.',
    );
}
function leaf(reader: Reader): Leaf {
  reader.space();
  const start = reader.pos;
  const tl = reader.take(/TL\s*(?:up to\s+(\d+)|(\d+)\s*(?:to|-|–|−)\s*(\d+)|(\d+)\s*\+?)/iy);
  if (tl) {
    if (tl[1]) return { kind: 'tech_level', maximum: Number(tl[1]) };
    if (tl[2]) return { kind: 'tech_level', minimum: Number(tl[2]), maximum: Number(tl[3]) };
    return { kind: 'tech_level', minimum: Number(tl[4]) };
  }
  if (reader.take(/GM(?:['’]s)? permission\b/iy)) {
    reader.space();
    const label = reader.take(QUOTED);
    return {
      kind: 'gm_permission',
      label: label ? (label[1] ?? '').replace(/\\(.)/g, '$1').trim() : 'GM permission',
    };
  }
  const attribute = reader.take(
    /(ST|DX|IQ|HT|Will|Perception|Per|Other)\s+(\d+)(?=\s*(?:$|[+,;)]|or\b|and\b))/iy,
  );
  if (attribute) {
    orMore(reader);
    return {
      kind: 'attribute',
      attribute: attributeOf(attribute[1] ?? ''),
      minimum: Number(attribute[2]),
    };
  }
  const points = reader.take(/(?:at\s+least\s+)?(\d+)\s+points?\s+in\s+/iy);
  const forced = reader.take(/(skill|trait)\s+(?=\S)/iy)?.[1]?.toLowerCase();
  const { skills, traits } = reader.names;
  const read = reader.name(
    forced === 'skill' || points ? skills : forced === 'trait' ? traits : [...skills, ...traits],
  );
  let kind = points ? 'skill' : forced;
  if (!kind) {
    const inSkills = has(skills, read.name);
    const inTraits = has(traits, read.name);
    if (inSkills !== inTraits) kind = inSkills ? 'skill' : 'trait';
    else {
      const similar = inSkills
        ? []
        : similarNames(read.name, [...skills, ...traits]).map((name) => ({
            label: `Use ${name}`,
            text: name,
          }));
      const kept = inSkills ? read.name : quote(read.name);
      fail(
        read.start,
        read.end,
        inSkills
          ? `${read.name} is both a skill and a trait. Which one?`
          : `${read.name} is not in this library.`,
        [
          ...similar,
          { label: `Skill “${read.name}”`, text: `skill ${kept}` },
          { label: `Trait “${read.name}”`, text: `trait ${kept}` },
        ],
        inSkills ? 'Which one?' : NOT_HERE,
      );
    }
  }
  if (kind === 'trait') {
    reader.link('trait', read);
    const level = reader.take(/\s+(\d+)(?!\d)/y);
    if (level) orMore(reader);
    return {
      kind: 'trait',
      name: read.name,
      ...(level ? { minimumLevel: Number(level[1]) } : {}),
    };
  }
  const specialization = reader.specialty();
  reader.link('skill', read);
  // "Karate-12" is how books write skill 12, so a bare minus sign is not taken for one.
  const shorthand = reader.match(/\s*[−–-]\s*(\d+)(?!\d|\s*\+)/y);
  if (shorthand)
    fail(
      reader.pos,
      reader.pos + shorthand[0].length,
      `Write level ${shorthand[1]} as “${shorthand[1]}+”.`,
      [{ label: `Level ${shorthand[1]} or more`, text: ` ${shorthand[1]}+` }],
    );
  const level = reader.take(
    /\s+(?:at\s+(?:(?:skill|level)\s+)*)?([−-]?\d+)(?=\s*(?:$|[+,;)]|or\b|and\b|at\b))/iy,
  );
  if (level) orMore(reader);
  const relative = reader.take(/\s+at\s+attribute\s*([+\-−–]\s*\d+)/iy);
  if (!relative && reader.match(/\s+at\b/iy))
    fail(reader.pos, reader.end, 'Write a relative level as “at attribute+2”.');
  if (reader.pos === start) fail(start, reader.end, 'Enter a requirement.');
  return {
    kind: 'skill',
    name: read.name,
    ...(specialization ? { specialization } : {}),
    ...(level ? { minimumLevel: integer(level[1] ?? '') } : {}),
    ...(relative ? { minimumRelativeLevel: integer(relative[1] ?? '') } : {}),
    ...(points ? { minimumPoints: Number(points[1]) } : {}),
  };
}

type JoinWord = 'and' | 'or';
function expression(reader: Reader, kept: Map<string, Leaf[]>, depth: number): SkillPrerequisite {
  if (depth > 30) fail(reader.pos, reader.end, 'These groups are nested too deeply.');
  const terms: { value: SkillPrerequisite; start: number; end: number }[] = [];
  const words: (JoinWord | null)[] = [];
  const from = reader.pos;
  for (;;) {
    reader.space();
    const start = reader.pos;
    const single = reader.take(/(all|any) of\s*\(/iy);
    let value: SkillPrerequisite;
    if (single || reader.take(/\(/y)) {
      const inner = expression(reader, kept, depth + 1);
      if (!reader.take(/\s*\)/y)) fail(start, reader.end, 'Close this group with “)”.');
      value = single
        ? { kind: single[1]?.toLowerCase() === 'all' ? 'all' : 'any', children: [inner] }
        : inner;
    } else value = reader.reuse(kept) ?? leaf(reader);
    terms.push({ value, start, end: reader.pos });
    if (reader.done || reader.match(/\)/y)) break;
    const at = reader.pos;
    const join = reader.take(/[,;]\s*(or|and)\b|(or|and)\b/iy) ?? reader.take(/[,;]/y);
    if (!join) fail(at, reader.end, 'Join requirements with “and” or “or”.');
    // A semicolon separates requirements; only a comma takes the list's closing "and" or "or".
    const word = (join?.[1] ?? join?.[2])?.toLowerCase() as JoinWord | undefined;
    words.push(word ?? (join?.[0].startsWith(';') ? 'and' : null));
    if (reader.done || reader.match(/\)/y))
      fail(at, reader.pos, 'Add another requirement, or remove the separator.');
  }
  const first = terms[0];
  if (!first || terms.length === 1) return first?.value as SkillPrerequisite;
  const used = new Set(words.filter((word) => word !== null));
  const source = reader.text;
  if (used.size === 0) {
    const parts = terms.map((term) => source.slice(term.start, term.end));
    fail(
      from,
      reader.pos,
      'Are all of these required, or any one?',
      [
        { label: 'All of them', text: joined(parts, 'and') },
        { label: 'Any one', text: joined(parts, 'or') },
      ],
      'All, or any one?',
    );
  }
  if (used.size === 2) {
    const full = words.map((word, i) => word ?? words.slice(i).find((next) => next) ?? 'and');
    const reading = (tight: JoinWord) => {
      const loose = tight === 'and' ? 'or' : 'and';
      const runs: string[][] = [[]];
      terms.forEach((term, i) => {
        if (i > 0 && full[i - 1] === loose) runs.push([]);
        runs.at(-1)?.push(source.slice(term.start, term.end));
      });
      return joined(
        runs.map((parts) => (parts.length > 1 ? `(${joined(parts, tight)})` : (parts[0] ?? ''))),
        loose,
      );
    };
    fail(
      from,
      reader.pos,
      'This can be read two ways.',
      [reading('or'), reading('and')].map((text) => ({ label: text, text })),
      'Which one?',
    );
  }
  return { kind: used.has('or') ? 'any' : 'all', children: terms.map((term) => term.value) };
}

const leaves = (value: SkillPrerequisite): Leaf[] =>
  isGroup(value) ? value.children.flatMap(leaves) : [value];
const writeLeaf = (value: Leaf, names: RuleNames) =>
  clause(
    value,
    (item, quoted) => leafText(item, quoted, names),
    (text) => {
      const reader = new Reader(text, names);
      return run(reader, () => {
        const read = leaf(reader);
        if (!reader.done) fail(reader.pos, reader.end, 'Unread text.');
        return read;
      });
    },
  );

/** Empty text is an unwritten line (null). */
export function readRequirement(
  text: string,
  library: RuleNames,
  stored?: SkillPrerequisite | null | undefined,
): RuleRead<SkillPrerequisite | null> {
  const names = withRequirementNames(library, stored);
  const reader = new Reader(text, names);
  return run(reader, () => {
    reader.take(/\s*(?:prerequisites?\s*:|requires\b\s*:?)/iy);
    if (reader.done || /^\s*none$/i.test(reader.text.slice(reader.pos, reader.end))) return null;
    const either = reader.take(/\s*either\s+(?=[^\s,;])/iy);
    const kept = clauseMap(
      (stored ? leaves(stored) : []).map((item) => [writeLeaf(item, names), item] as const),
    );
    const value = expression(reader, kept, 0);
    if (either && value.kind !== 'any') fail(0, reader.end, 'After “either”, write “or”.');
    if (!reader.done) fail(reader.pos, reader.end, 'This “)” has no matching “(”.');
    const checked = skillPrerequisite.safeParse(value);
    if (!checked.success)
      fail(0, reader.end, checked.error.issues[0]?.message ?? 'This requirement is not valid.');
    return value;
  });
}
function withRequirementNames(
  names: RuleNames,
  stored: SkillPrerequisite | null | undefined,
): RuleNames {
  const all = stored ? leaves(stored) : [];
  return withNames(
    names,
    all.flatMap((item) => (item.kind === 'skill' ? [item.name] : [])),
    all.flatMap((item) => (item.kind === 'trait' ? [item.name] : [])),
  );
}
export function writeRequirement(
  value: SkillPrerequisite | null | undefined,
  library: RuleNames,
): string | null {
  if (value == null) return '';
  const names = withRequirementNames(library, value);
  const write = (item: SkillPrerequisite, nested: boolean): string => {
    if (!isGroup(item)) return writeLeaf(item, names) ?? '';
    const only = item.children.length === 1 ? item.children[0] : undefined;
    if (only) return `${item.kind} of (${write(only, false)})`;
    const text = joined(
      item.children.map((child) => write(child, true)),
      item.kind === 'all' ? 'and' : 'or',
    );
    return nested ? `(${text})` : text;
  };
  const text = write(value, false);
  const back = readRequirement(text, names, value);
  return back.ok && sameRule(back.value, value) ? text : null;
}

// -------------------------------------------------------------- trait cost

export interface TraitCostLine {
  readonly basePoints: number;
  readonly pointsPerLevel: number | null;
  readonly maxLevel: number | null;
}
export function writeTraitCost(cost: TraitCostLine): string {
  const points = (value: number) => `${plain(value)} ${Math.abs(value) === 1 ? 'point' : 'points'}`;
  if (cost.pointsPerLevel === null) return points(cost.basePoints);
  const levels = cost.maxLevel === null ? '' : `, up to level ${cost.maxLevel}`;
  return cost.basePoints === 0
    ? `${points(cost.pointsPerLevel)}/level${levels}`
    : `${points(cost.basePoints)} + ${plain(cost.pointsPerLevel)}/level${levels}`;
}
function costProblem(body: string): [message: string, fixes?: RuleFix[]] {
  if (/^[−–-]?\d+[^*]*\*$/.test(body))
    return [
      'The star means a self-control roll. Leave it out, and offer self-control numbers as Limitation lines.',
      [{ label: 'Remove the star', text: body.slice(0, -1).trimEnd() }],
    ];
  if (/^[−–-]?\d+(?:\s*points?)?(?:\s*,\s*(?:or\s+)?|\s+or\s+|\s*\/\s*)[−–-]?\d/i.test(body))
    return [
      'Write the lowest cost here, and what each other version adds on an Options line, such as “Extraordinary Luck +15 points”.',
    ];
  if (/\bper\b|\/\s*\D/i.test(body))
    return [
      'Write what each level costs, such as “5/level”. Say what a level is in the description.',
    ];
  return ['Write a cost such as “15 points” or “5 points + 10/level”.'];
}
export function readTraitCost(text: string): RuleRead<TraitCostLine> {
  const reader = new Reader(text, { skills: [], traits: [] });
  return run(reader, () => {
    const number = '([−–-]?\\d+)(?:\\s*(?:points?|pts?\\.?))?';
    const perLevel = '\\s*(?:/|per)\\s*level';
    const cap =
      '(?:\\s*[,(]?\\s*(?:up to|max(?:imum|\\.)?)\\s+(?:level\\s+)?(\\d+)(?:\\s+levels?)?\\)?)?';
    reader.take(/\s*cost\s*:/iy);
    if (reader.done) fail(0, reader.end, 'Enter a cost.');
    const body = reader.text
      .slice(reader.pos, reader.end)
      .trim()
      .replace(/^\[(.*)\]$/, '$1');
    const fixed = new RegExp(`^${number}$`, 'i').exec(body);
    const leveled = new RegExp(`^${number}${perLevel}${cap}$`, 'i').exec(body);
    const both = new RegExp(`^${number}\\s*(?:\\+|plus)\\s*${number}${perLevel}${cap}$`, 'i').exec(
      body,
    );
    const optional = (value: string | undefined) => (value === undefined ? null : Number(value));
    const cost = fixed
      ? { basePoints: integer(fixed[1] ?? ''), pointsPerLevel: null, maxLevel: null }
      : leveled
        ? {
            basePoints: 0,
            pointsPerLevel: integer(leveled[1] ?? ''),
            maxLevel: optional(leveled[2]),
          }
        : both
          ? {
              basePoints: integer(both[1] ?? ''),
              pointsPerLevel: integer(both[2] ?? ''),
              maxLevel: optional(both[3]),
            }
          : fail(0, reader.end, ...costProblem(body));
    if (
      [cost.basePoints, cost.pointsPerLevel ?? 0].some((value) => Math.abs(value) > 1000) ||
      (cost.maxLevel !== null && (cost.maxLevel < 1 || cost.maxLevel > 99))
    )
      fail(0, reader.end, 'Costs run from −1000 to 1000 points, and levels from 1 to 99.');
    return cost;
  });
}

// ----------------------------------------------------------------- attacks

const amount = '(?:\\d{1,3}(?:,\\d{3})+|\\d+(?:\\.\\d+)?)';
const AMMO_BASES = ammoWeight.shape.per.options;
const AMMO_CLAUSE =
  /\s*([+\-−–]?(?:\d+(?:\.\d+)?|\.\d+)(?:e[+-]?\d+)?)\s+(?:lbs?|pounds?)\s+per\s+([^,;]+)/iy;
/** Values a line carries bare. Anything else is kept, but only in quotes. */
const BARE = {
  damage:
    /^(?:spec\.?$|(?:(?:sw|thr|\d+d)(?:\s*[+\-−–]\s*\d+)?(?:\s*[x×]\s*\d+)?(?:\s*\(\d+(?:\.\d+)?\))?(?:\s+(?:cut|cr|imp|pi(?:-|\+{1,2})?|burn|corr?|tox|fat|aff|spec|ex|inc|dbk|nw|sur|rad)(?![a-z]))*(?:\s*\[\d+d(?:\s*[+\-−–]\s*\d+)?\])?)(?:\s+\/\s+(?=sw|thr|\d)|$))+$/i,
  reach: /^(?:C|\d+)(?:\s*[-–]\s*\d+)?\*?(?:\s*,\s*(?:C|\d+)(?:\s*[-–]\s*\d+)?\*?)*$/i,
  parry: /^(?:no|[+\-−–]?\d+\s*[UF]{0,2})$/i,
  RoF: /^\d+(?:\s*[x×]\s*\d+)?[!~]?$/i,
  Shots: /^(?:T|\d+)(?:\+\d+)?(?:\s*\(\d+[a-z]?\))?$/i,
} as const;
const EXAMPLE = {
  damage: 'Write damage such as “sw+1 cut” or “2d pi+”. Give each way of attacking its own line.',
  reach: 'Write a reach such as “1”, “C, 1” or “1, 2*”.',
  parry: 'Write a parry such as “0”, “−1”, “0U” or “No”.',
  RoF: 'Write a rate of fire such as “3” or “2×9”.',
  Shots: 'Write shots such as “1(2)”, “15+1(3)” or “T(1)”.',
} as const;
function rangeText(range: RangedRange): string {
  if (range.kind === 'legacy') return `range ${quote(range.notation)}`;
  const st = range.kind === 'st_multiplier';
  const half = st ? range.halfDamageFactor : range.halfDamageYards;
  const max = st ? range.maxFactor : range.maxYards;
  const x = st ? '×' : '';
  return `range ${half === null ? '' : `${x}${half}/`}${x}${max}${
    st && range.strengthSource === 'weapon' ? ' weapon ST' : ''
  }${range.minimumYards == null ? '' : ` min ${range.minimumYards}`}`;
}
function attackText(mode: WeaponMode, quoted: boolean): string {
  const free = (label: string, value: string, bare: boolean) =>
    quoted ? `${label} ${quote(value)}` : bare ? value : `${label} ${value}`;
  const parts: string[] = [];
  // Printed with a real minus sign, though it is stored with a hyphen.
  const minus = (value: string) => (quoted ? value : value.replace(/-(?=\s*\d)/g, MINUS));
  if (mode.damage !== undefined) parts.push(free('damage', minus(mode.damage), true));
  if (mode.reach != null) parts.push(free('reach', mode.reach, false));
  if (mode.parry != null) parts.push(free('parry', minus(mode.parry), false));
  const ranged = mode.ranged;
  if (ranged?.acc != null) parts.push(`Acc ${ranged.acc}`);
  if (ranged?.range != null) parts.push(rangeText(ranged.range));
  if (ranged?.rof != null) parts.push(free('RoF', ranged.rof, false));
  if (ranged?.shots != null) parts.push(free('Shots', ranged.shots, false));
  if (mode.ammoWeight != null) parts.push(`Ammo weight ${formatAmmoWeight(mode.ammoWeight)}`);
  if (mode.stRequired != null) parts.push(`ST ${mode.stRequired}`);
  if (mode.weaponSt != null) parts.push(`weapon ST ${mode.weaponSt}`);
  if (ranged?.bulk != null) parts.push(`Bulk ${plain(ranged.bulk)}`);
  if (ranged?.recoil != null) parts.push(`Rcl ${ranged.recoil}`);
  if (mode.skill != null) parts.push(free('skill', mode.skill, true));
  return `${quoted ? quote(mode.name) : mode.name}: ${parts.join(', ')}`;
}

/** Damage and Parry as the sheet reads them: a hyphen for any minus sign, close to its number. */
export const plainMinus = (text: string) =>
  text.replace(/[−–‐‑]/g, '-').replace(/(?<=^|sw|thr|\d+d)\s*([+-])\s*(?=\d)/gi, '$1');

interface AttackLine {
  name: string;
  damage?: string;
  reach?: string;
  parry?: string;
  skill?: string;
  stRequired?: number;
  weaponSt?: number;
  ammoWeight?: NonNullable<WeaponMode['ammoWeight']>;
  ranged?: NonNullable<WeaponMode['ranged']>;
}
const NUMBERS: readonly {
  readonly name: string;
  readonly label: RegExp;
  readonly set: (
    line: AttackLine,
    ranged: NonNullable<WeaponMode['ranged']>,
    value: number,
  ) => void;
}[] = [
  {
    name: 'Acc',
    label: /Acc\b\s*:?/iy,
    set: (_, ranged, value) => Object.assign(ranged, { acc: value }),
  },
  {
    name: 'Bulk',
    label: /Bulk\b\s*:?/iy,
    set: (_, ranged, value) => Object.assign(ranged, { bulk: value }),
  },
  {
    name: 'Rcl',
    label: /(?:Rcl|Recoil)\b\s*:?/iy,
    set: (_, ranged, value) => Object.assign(ranged, { recoil: value }),
  },
  {
    name: 'weapon ST',
    label: /weapon ST\b\s*:?/iy,
    set: (line, _, value) => Object.assign(line, { weaponSt: value }),
  },
  {
    name: 'ST',
    label: /(?:min(?:imum|\.)?\s+)?ST\b\s*:?/iy,
    set: (line, _, value) => Object.assign(line, { stRequired: value }),
  },
];
function attackLine(reader: Reader): AttackLine {
  reader.space();
  const start = reader.pos;
  const quotedName = reader.take(QUOTED);
  const name = quotedName
    ? (quotedName[1] ?? '').replace(/\\(.)/g, '$1').trim()
    : (reader.take(/[^:"]+(?=:)/y)?.[0] ?? '').trim();
  if (!name || !reader.take(/\s*:/y)) {
    const rest = reader.text.slice(start, reader.end);
    const likely = /^sw/i.test(rest) ? 'Swing' : /^thr/i.test(rest) ? 'Thrust' : null;
    fail(
      start,
      reader.end,
      'Start with the attack’s name, for example “Swing: sw+1 cut”.',
      likely ? [{ label: `Name it ${likely}`, text: `${likely}: ${rest}` }] : [],
    );
  }
  const line: AttackLine = { name };
  const seen = new Set<string>();
  const once = (label: string, at: number) => {
    if (seen.has(label)) fail(at, reader.pos, `This attack already has ${label}.`);
    seen.add(label);
  };
  const ranged: NonNullable<WeaponMode['ranged']> = {};
  while (!reader.done) {
    const at = reader.pos;
    const segment = () => Math.max(reader.match(/[^,"]*/y)?.[0].length ?? 0, 1) + reader.pos;
    const text = (label: keyof typeof BARE) => {
      reader.space();
      const quoted = reader.take(QUOTED);
      once(label, at);
      if (quoted) return (quoted[1] ?? '').replace(/\\(.)/g, '$1');
      // "C, 1" is one reach: a comma belongs to it when another reach follows.
      const taken = reader
        .take(
          label === 'reach'
            ? /[^,;"]+(?:,\s*(?:C|\d+)(?:\s*[-–]\s*\d+)?\*?(?=\s*(?:$|[,;])))*/iy
            : /[^,;"]+/y,
        )?.[0]
        .trim();
      const value = taken && (label === 'damage' || label === 'parry') ? plainMinus(taken) : taken;
      if (!value || !BARE[label].test(value))
        fail(at, Math.max(reader.pos, at + 1), EXAMPLE[label]);
      return value ?? '';
    };
    const range = reader.take(/range\b\s*:?|(?=1\/2\s*D\b|½\s*D\b)/iy);
    const numeric = range ? undefined : NUMBERS.find(({ label }) => reader.match(label));
    if (range) {
      once('range', at);
      reader.space();
      const legacy = reader.take(QUOTED);
      const printed = reader.take(
        new RegExp(
          `(?:1/2|½)\\s*D\\s*:?\\s*([×x]?)(${amount})[,;]?\\s*Max\\s*:?\\s*([×x]?)(${amount})()()(?=\\s*(?:$|[,;]))`,
          'iy',
        ),
      );
      const parsed =
        printed ??
        reader.take(
          new RegExp(
            `(?:([×x]?)(${amount})\\s*/\\s*)?([×x]?)(${amount})(\\s*weapon ST)?(?:\\s*min\\s*(${amount}))?(?=\\s*(?:$|[,;]))`,
            'iy',
          ),
        );
      const number = (value: string | undefined) => Number((value ?? '').replaceAll(',', ''));
      if (legacy)
        ranged.range = { kind: 'legacy', notation: (legacy[1] ?? '').replace(/\\(.)/g, '$1') };
      else if (
        !parsed ||
        (parsed[2] !== undefined && Boolean(parsed[1]) !== Boolean(parsed[3])) ||
        (parsed[5] && !parsed[3])
      )
        fail(at, segment(), 'Write a range as “100/500” yards or “×15/×20” for ST.');
      else {
        const half = parsed[2] === undefined ? null : number(parsed[2]);
        const minimum = parsed[6] ? { minimumYards: number(parsed[6]) } : {};
        ranged.range = parsed[3]
          ? {
              kind: 'st_multiplier',
              halfDamageFactor: half,
              maxFactor: number(parsed[4]),
              strengthSource: parsed[5] ? 'weapon' : 'wielder',
              ...minimum,
            }
          : { kind: 'fixed', halfDamageYards: half, maxYards: number(parsed[4]), ...minimum };
      }
    } else if (numeric) {
      reader.take(numeric.label);
      const found = reader.take(/\s*([−–-]?\d+)(?=\s*(?:$|[,;]))/y);
      if (!found)
        fail(
          at,
          segment(),
          `Write ${numeric.name} as one number. Anything else, such as † for two hands, goes in a note after a full stop.`,
          [...reader.text.slice(reader.pos, segment()).matchAll(/^\s*([−–-]?\d+)/g)].map(
            ([, value]) => ({
              label: `Use ${numeric.name} ${value}`,
              text: `${numeric.name} ${value}`,
            }),
          ),
        );
      once(numeric.name, at);
      numeric.set(line, ranged, integer(found?.[1] ?? ''));
    } else if (reader.match(/\d[\d,]*\s*\/\s*\d/y)) {
      // Insert the label without cutting a comma-grouped distance at its first comma.
      fail(at, at, 'Write “range” before the distances.', [
        { label: 'It is the range', text: 'range ' },
      ]);
    } else if (reader.take(/RoF\b\s*:?/iy)) ranged.rof = text('RoF');
    else if (reader.take(/Shots\b\s*:?/iy)) ranged.shots = text('Shots');
    else if (reader.take(/Ammo\s+weight\b/iy)) {
      const end = reader.pos + (reader.match(/[^,;]*/y)?.[0].length ?? 0);
      const found = reader.take(AMMO_CLAUSE);
      const basis = fold(found?.[2] ?? '');
      const per = AMMO_BASES.find((key) => AMMO_WEIGHT_BASES[key].toLowerCase() === basis);
      if (!found || !per)
        return fail(
          at,
          end,
          'Write “Ammo weight 0.4 lb per full reload” with an amount in pounds and a basis: full reload, projectile, power cell, or pack.',
        );
      const checked = ammoWeight.safeParse({ weightLbs: integer(found[1] ?? ''), per });
      if (!checked.success)
        return fail(at, end, 'Ammo weight must be greater than 0 and at most 1,000,000 lb.');
      once('ammo weight', at);
      line.ammoWeight = checked.data;
    } else if (reader.take(/reach\b\s*:?/iy)) line.reach = text('reach');
    else if (reader.take(/parry\b\s*:?/iy)) line.parry = text('parry');
    else if (reader.take(/damage\b\s*:?/iy) || reader.match(/(?:sw|thr|spec)(?![a-z])|\d/iy))
      line.damage = text('damage');
    else {
      reader.take(/skill\b\s*:?/iy);
      const read = reader.name(reader.names.skills);
      once('skill', at);
      const specialty = reader.match(/\s*\((?![^()]*\b(?:or|and)\b)[^()",;]+\)/iy)?.[0];
      reader.link('skill', read);
      if (specialty) reader.pos += specialty.length;
      line.skill = read.name + (specialty ? ` ${specialty.trim()}` : '');
    }
    if (reader.done) break;
    if (!reader.take(/\s*[,;]/y))
      fail(reader.pos, reader.end, 'Separate the parts of an attack with commas.');
    if (reader.done) fail(at, reader.end, 'Add another part, or remove the comma.');
  }
  if (Object.keys(ranged).length) line.ranged = ranged;
  return line;
}

const SHOWN = [
  'damage',
  'reach',
  'parry',
  'skill',
  'stRequired',
  'weaponSt',
  'ammoWeight',
] as const;
const SHOWN_RANGED = ['acc', 'range', 'rof', 'shots', 'bulk', 'recoil'] as const;
/** Read values over stored ones: a removed value goes, and a stored null stays null. */
function mergeShown(
  stored: Readonly<Record<string, unknown>>,
  read: Readonly<Record<string, unknown>>,
  keys: readonly string[],
): Record<string, unknown> {
  const kept = Object.entries(stored).filter(
    ([key, value]) => !keys.includes(key) || value === null,
  );
  const written = Object.entries(read).filter(
    ([key, value]) => keys.includes(key) && value !== undefined,
  );
  return Object.fromEntries([...kept, ...written]);
}
/** `stored` supplies what an attack line does not show: key, notes, source row, damage rule. */
export function readAttack(
  text: string,
  library: RuleNames,
  stored?: WeaponMode | undefined,
): RuleRead<WeaponMode> {
  const names = withNames(library, stored?.skill ? [stored.skill] : []);
  const reader = new Reader(text, names);
  return run(reader, () => {
    if (stored && writeAttack(stored, names) === text) return stored;
    const line = attackLine(reader);
    const { ranged, ...rest } = stored ?? {};
    const emptyRanged = ranged && !SHOWN_RANGED.some((key) => ranged[key] != null);
    const next = {
      ...mergeShown(rest, { ...line }, SHOWN),
      name: line.name,
      ...(line.ranged || emptyRanged
        ? { ranged: mergeShown({ ...ranged }, { ...line.ranged }, SHOWN_RANGED) }
        : ranged === null
          ? { ranged }
          : {}),
    };
    const checked = weaponMode.safeParse(next);
    if (!checked.success)
      fail(0, reader.end, checked.error.issues[0]?.message ?? 'This attack is not valid.');
    return next as WeaponMode;
  });
}
/** The attack's line without its notes, or null when a line cannot carry its values. */
export function writeAttack(mode: WeaponMode, library: RuleNames): string | null {
  const names = withNames(library, mode.skill ? [mode.skill] : []);
  for (const quoted of [false, true]) {
    const text = attackText(mode, quoted);
    const reader = new Reader(text, names);
    const back = run(reader, () => attackLine(reader));
    if (!back.ok) continue;
    const line = back.value as unknown as Record<string, unknown>;
    const same =
      back.value.name === mode.name &&
      SHOWN.every((key) => {
        const stored = mode[key] ?? undefined;
        const typedSign = (key === 'damage' || key === 'parry') && typeof stored === 'string';
        return sameRule(line[key], typedSign && !quoted ? plainMinus(stored) : stored);
      }) &&
      SHOWN_RANGED.every((key) =>
        sameRule(back.value.ranged?.[key], mode.ranged?.[key] ?? undefined),
      );
    if (same) return text;
  }
  return null;
}
