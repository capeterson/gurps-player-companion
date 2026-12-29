import type { z } from 'zod';
/** One purchase or check row, such as "Broadsword [B208], 4 points or better". */
import { type BuildTarget, buildTarget } from '../../../schemas/buildTemplate.ts';
import type { calculationValue } from '../../../schemas/calculation.ts';
import { canonicalLibraryKey } from '../../libraryIdentity.ts';
import { sameRule } from '../../ruleText.ts';
import { type Breakdown, type Part, amount, explain, what, when } from '../clauses.ts';
import { citationLine } from '../common.ts';
import type { EntryContext, EntryFields } from '../contract.ts';
import { quoted } from '../exactLine.ts';
import { type Piece, joined, numeric } from '../words.ts';
import {
  type Book,
  type Found,
  type Kind,
  type Reference,
  Refused,
  candidates,
  citation,
  entryOf,
  readBook,
  refuse,
  resolve,
  sectionOf,
  unquotedName,
  writtenName,
} from './entries.ts';
import { INTEGER, bare, integer, lastGroup, sign, splitTop, value as word } from './text.ts';

export type Value = number | { min: number; max: number };
export interface Target {
  readonly target: BuildTarget;
  readonly match?: 'exact' | 'at_least' | undefined;
  readonly repeat?: number | undefined;
}
type Trait = Extract<BuildTarget, { kind: 'trait' }>;
type Modifier = NonNullable<Trait['modifiers']>[number];
type Inputs = Record<string, z.infer<typeof calculationValue>>;
type Fluency = Extract<BuildTarget, { kind: 'language' }>['spoken'][number];

const AXIS_NAMES = {
  st: 'ST',
  dx: 'DX',
  iq: 'IQ',
  ht: 'HT',
  hp: 'HP',
  will: 'Will',
  per: 'Per',
  fp: 'FP',
  speedQuarter: 'Basic Speed',
  move: 'Basic Move',
} as const;
type Axis = keyof typeof AXIS_NAMES;
const AXIS_WORDS = new Map<string, Axis>([
  ...Object.entries(AXIS_NAMES).map(([axis, name]) => [name.toLowerCase(), axis as Axis] as const),
  ['speed', 'speedQuarter'],
  ['move', 'move'],
]);
const AXES = [...AXIS_WORDS.keys()].sort((a, b) => b.length - a.length).join('|');
const AMOUNT = String.raw`\d+(?:\.\d+)?`;
const SIGNED = String.raw`[+\-−–]?${AMOUNT}`;
const ADD_ROW = new RegExp(
  String.raw`^([+\-−–]${AMOUNT}(?:\s+to\s+${SIGNED})?)\s+to\s+(${AXES})$`,
  'i',
);
const STAT_ROW = new RegExp(String.raw`^(${AXES})\s+(${SIGNED}(?:\s+to\s+${SIGNED})?)$`, 'i');

const FLUENCY: readonly (readonly [Fluency, string])[] = [
  ['none', 'None'],
  ['broken', 'Broken'],
  ['accented', 'Accented'],
  ['native', 'Native'],
  ['n/a', 'N/A'],
];
const ORIGINS = {
  home: 'home culture',
  same_species: 'culture of the same species',
  other_species: 'culture of another species',
} as const;
const DIFFICULTIES = { E: 'Easy', A: 'Average', H: 'Hard', VH: 'Very Hard' } as const;
const ATTRIBUTES = ['ST', 'DX', 'IQ', 'HT', 'Will', 'Per', 'Other'] as const;
const TRAIT_WORDS = ['advantage', 'disadvantage', 'perk', 'quirk'] as const;

// ------------------------------------------------------------------ values

const rangeText = (given: Value, say: (n: number) => string) =>
  typeof given === 'number' ? say(given) : `${say(given.min)} to ${say(given.max)}`;

/** "3" or "3 to 5", each number read by `one`. */
function readRange(text: string, at: number, one: (part: string, at: number) => number): Value {
  const parts = /^(.+?)(\s+to\s+)(.+)$/i.exec(text);
  if (!parts) return one(text, at);
  const [, low = '', between = '', high = ''] = parts;
  const min = one(low, at);
  const max = one(high, at + low.length + between.length);
  if (min > max)
    refuse('Write the smaller number first.', at, at + text.length, [
      { label: 'Swap them', text: `${high}${between}${low}` },
    ]);
  return { min, max };
}
const whole = (text: string, at: number) => {
  const number = integer(text);
  if (!Number.isInteger(number) || !Number.isSafeInteger(number))
    refuse('Write a whole number.', at, at + text.length);
  return number;
};

// ------------------------------------------------------------------- stats

function readStat(row: string, at: number): BuildTarget | null {
  const add = ADD_ROW.exec(row);
  const stat = add ? null : STAT_ROW.exec(row);
  if (!add && !stat) return null;
  const name = (add ? add[2] : stat?.[1]) as string;
  const axis = AXIS_WORDS.get(name.toLowerCase()) as Axis;
  const amountText = (add ? add[1] : stat?.[2]) as string;
  const basis = add ? 'add' : /^[+\-−–]/.test(amountText) ? 'adjustment' : 'score';
  const offset = at + (add ? 0 : row.length - amountText.length);
  const value = readRange(amountText, offset, (part, partAt) => {
    const number = numeric(part);
    const stored = axis === 'speedQuarter' ? number * 4 : number;
    if (!Number.isInteger(stored))
      refuse(
        axis === 'speedQuarter' ? 'Basic Speed moves in steps of 0.25.' : 'Write a whole number.',
        partAt,
        partAt + part.length,
      );
    return stored;
  });
  return { kind: 'stat', axis, basis, value };
}

function writeStat({ axis, basis, value }: Extract<BuildTarget, { kind: 'stat' }>): string {
  const scale = axis === 'speedQuarter' ? 4 : 1;
  const say = (n: number) => (basis === 'score' ? bare(n / scale) : sign(n / scale));
  const amountText = rangeText(value, say);
  return basis === 'add'
    ? `${amountText} to ${AXIS_NAMES[axis]}`
    : `${AXIS_NAMES[axis]} ${amountText}`;
}

// ------------------------------------------------------------------ inputs

const NUMBER_VALUE = new RegExp(String.raw`^${SIGNED}$`);
function readInputs(text: string, at: number): Inputs {
  if (!text.endsWith('}')) refuse('Close the braces.', at, at + text.length);
  const inputs: Inputs = {};
  for (const part of splitTop(text.slice(1, -1), /;/)) {
    if (!part.text) continue;
    const start = at + 1 + part.start;
    const pair = /^("(?:[^"\\]|\\.)*"|[^="]+?)\s*=\s*(.*)$/.exec(part.text);
    if (!pair)
      refuse(
        'Write inputs as name=value, separated by semicolons.',
        start,
        start + part.text.length,
      );
    const [, rawKey = '', raw = ''] = pair;
    const key = unquotedName(rawKey);
    const number = NUMBER_VALUE.test(raw) ? numeric(raw) : null;
    const quotedValue = /^"(?:[^"\\]|\\.)*"$/.test(raw)
      ? raw.slice(1, -1).replace(/\\(.)/g, '$1')
      : null;
    const flag = /^(true|false)$/i.exec(raw);
    if (number === null && quotedValue === null && !flag)
      refuse(
        `Put ${raw || 'the value'} in quotes, or write a number, true or false.`,
        start,
        start + part.text.length,
      );
    if (Object.hasOwn(inputs, key)) refuse(`${key} is set twice.`, start, start + part.text.length);
    inputs[key] = number ?? quotedValue ?? flag?.[1]?.toLowerCase() === 'true';
  }
  return inputs;
}
function writeInputs(inputs: Inputs): string {
  return `{${Object.entries(inputs)
    .map(([key, value]) => {
      const name = /^[\p{L}\p{N} ._-]+$/u.test(key) && key === key.trim() ? key : quoted(key);
      return `${name}=${typeof value === 'string' ? quoted(value) : typeof value === 'number' ? bare(value) : String(value)}`;
    })
    .join('; ')}}`;
}

// --------------------------------------------------------------- modifiers

const ownNames = (entry: EntryFields | null) =>
  ((entry?.availableModifiers as readonly { name: string }[] | undefined) ?? []).map(
    ({ name }) => name,
  );

function readModifier(
  text: string,
  at: number,
  context: EntryContext,
  owner: EntryFields | null,
  filter: boolean,
): Modifier {
  let rest = text;
  let inputs: Inputs | undefined;
  const from = rest.endsWith('}') ? lastGroup(rest, '{') : -1;
  if (from > 0) {
    inputs = readInputs(rest.slice(from), at + from);
    rest = rest.slice(0, from).trimEnd();
  }
  let book: Book | null = null;
  const cite = /\s*\[([^[\]]*)\]$/.exec(rest);
  if (cite) {
    book = readBook(cite[1] as string, at + cite.index + cite[0].indexOf('[') + 1, context);
    rest = rest.slice(0, cite.index);
  }
  let levels: Value | undefined;
  const own = /^own\s+/i.exec(rest);
  if (own) rest = rest.slice(own[0].length);
  const known = (name: string) =>
    candidates('modifier', name, context).length > 0 ||
    ownNames(owner).some((other) => canonicalLibraryKey(other) === canonicalLibraryKey(name));
  const level = /\s+(\d+(?:\s+to\s+\d+)?)$/.exec(rest);
  if (level && !known(unquotedName(rest))) {
    levels = readRange(level[1] as string, at + text.indexOf(level[0]), whole);
    rest = rest.slice(0, level.index);
  }
  const name = unquotedName(rest);
  const nameAt = at + text.indexOf(rest);
  const embedded = ownNames(owner).find(
    (other) => canonicalLibraryKey(other) === canonicalLibraryKey(name),
  );
  const library = candidates('modifier', name, context).length > 0;
  let rule: Modifier['rule'];
  if (own || (embedded && !library)) {
    if (own && !embedded && !filter)
      refuse(
        `This trait has no modifier named ${name}.`,
        nameAt,
        nameAt + rest.length,
        ownNames(owner).map((other) => ({ label: `Use ${other}`, text: writtenName(other) })),
      );
    if (book) refuse('A trait’s own modifier has no book.', at, at + text.length);
    rule = { localKey: embedded ?? name };
  } else {
    if (embedded)
      refuse(
        `Is ${name} this trait’s own modifier or the library’s?`,
        nameAt,
        nameAt + rest.length,
        [{ label: 'This trait’s', text: `own ${writtenName(name)}` }],
      );
    rule = resolve('modifier', { name, start: nameAt, end: nameAt + rest.length }, book, context, {
      start: nameAt,
      end: at + text.length,
      withCite: (chosen) =>
        `${writtenName(name)}${levels ? ` ${rangeText(levels, bare)}` : ''} ${chosen}`,
    }).ref;
  }
  return { rule, ...(inputs ? { inputs } : {}), ...(levels !== undefined ? { levels } : {}) };
}

function writeModifier(modifier: Modifier, context: EntryContext): string | null {
  let name: string;
  let cite = '';
  if ('localKey' in modifier.rule) name = `own ${writtenName(modifier.rule.localKey)}`;
  else {
    const entry = entryOf('modifier', modifier.rule, context);
    if (!entry) return null;
    name = writtenName(String(entry.name));
    const written = citeOf('modifier', entry, context);
    if (written === null) return null;
    cite = written;
  }
  return [
    name,
    modifier.levels !== undefined ? rangeText(modifier.levels, bare) : '',
    cite,
    modifier.inputs ? writeInputs(modifier.inputs) : '',
  ]
    .filter(Boolean)
    .join(' ');
}

/** The bracketed book; "[unsourced]" only where another copy would otherwise be meant too. */
function citeOf(kind: Kind, entry: EntryFields, context: EntryContext): string | null {
  const cite = citation(entry, context);
  if (cite !== '') return cite;
  return candidates(kind, String(entry.name), context).length > 1 ? '[unsourced]' : '';
}

// ----------------------------------------------------------------- clauses

interface Said {
  levels?: Value;
  selfControl?: Trait['selfControl'];
  variants?: string[];
  specialty?: string;
  techLevel?: number;
  unit?: 'points' | 'level' | 'relative';
  value?: Value;
  relativeTo?: string;
  origin?: keyof typeof ORIGINS;
  spoken?: Fluency[];
  written?: Fluency[];
  tag?: string;
  namePrefix?: string;
  group?: string;
  college?: string;
  difficulty?: keyof typeof DIFFICULTIES;
  attribute?: (typeof ATTRIBUTES)[number];
  sourceId?: string | null;
  inputs?: Inputs;
  modifiers: { text: string; at: number }[];
}

function fluencies(text: string, at: number): Fluency[] {
  return text.split(/\s+or\s+/i).map((word_) => {
    const found = FLUENCY.find(([, name]) => name.toLowerCase() === word_.trim().toLowerCase());
    if (!found)
      refuse(
        `Write ${joined(
          FLUENCY.map(([, name]) => name),
          'or',
        )}.`,
        at,
        at + text.length,
      );
    return found[0];
  });
}
function selfControlRolls(text: string, at: number): Trait['selfControl'] {
  const rolls = text.split(/\s*(?:or|\/|,)\s*/i).map(Number);
  const known = [6, 9, 12, 15] as const;
  if (rolls.some((roll) => !known.includes(roll as 6)))
    refuse('A self-control roll is 6, 9, 12 or 15.', at, at + text.length);
  return rolls as Trait['selfControl'];
}
const alternatives = (text: string) =>
  splitTop(text, /\s+or\s+/i).map((part) => unquotedName(part.text));

interface Clause {
  readonly text: string;
  readonly from: number;
  readonly said: Said;
  readonly context: EntryContext;
  readonly set: <K extends keyof Said>(key: K, value: Said[K]) => void;
}
/** Each clause by how it begins; the reader gets what follows and where that is. */
type Reader = (rest: string, at: number, found: RegExpExecArray, clause: Clause) => void;

const training = (unit: NonNullable<Said['unit']>, text: string, at: number, { set }: Clause) => {
  set('unit', unit);
  set('value', readRange(text, at, whole));
};
const nameClause =
  (key: 'specialty' | 'tag' | 'namePrefix' | 'group' | 'college'): Reader =>
  (rest, _, __, { set }) =>
    set(key, unquotedName(rest));
const RELATIVE = new RegExp(
  String.raw`^at\s+(ST|DX|IQ|HT|Will|Per|attribute)(?:\s*([+\-−–]\s?\d+(?:\s+to\s+${INTEGER})?))?$`,
  'i',
);

const CLAUSES: readonly (readonly [RegExp, Reader])[] = [
  [/^\{/, (_, __, ___, { set, text, from }) => set('inputs', readInputs(text, from))],
  [/^with\s+no\s+book$/i, (_, __, ___, { set }) => set('sourceId', null)],
  [/^with\s+/i, (rest, at, _, { said }) => void said.modifiers.push({ text: rest, at })],
  [/^levels?\s+/i, (rest, at, _, { set }) => set('levels', readRange(rest, at, whole))],
  [/^self-?control\s+/i, (rest, at, _, { set }) => set('selfControl', selfControlRolls(rest, at))],
  [/^variants?\s+/i, (rest, _, __, { set }) => set('variants', alternatives(rest))],
  [/^specialty\s+/i, nameClause('specialty')],
  [/^TL\s*(?=\d+$)/i, (rest, _, __, { set }) => set('techLevel', Number(rest))],
  [
    /^(\d+(?:\s+to\s+\d+)?)\s+points?$/i,
    (_, __, found, clause) => training('points', found[1] as string, clause.from, clause),
  ],
  [
    /^at\s+(\d+(?:\s+to\s+\d+)?)$/i,
    (_, __, found, clause) => {
      const amountText = found[1] as string;
      training('level', amountText, clause.from + clause.text.length - amountText.length, clause);
    },
  ],
  [
    RELATIVE,
    (_, __, found, clause) => {
      const amountText = found[2] ?? '0';
      clause.set('relativeTo', found[1] as string);
      training(
        'relative',
        amountText,
        clause.from + clause.text.length - amountText.length,
        clause,
      );
    },
  ],
  [/^spoken\s+/i, (rest, at, _, { set }) => set('spoken', fluencies(rest, at))],
  [/^written\s+/i, (rest, at, _, { set }) => set('written', fluencies(rest, at))],
  [/^tagged\s+/i, nameClause('tag')],
  [/^starting\s+/i, nameClause('namePrefix')],
  [/^in\s+group\s+/i, nameClause('group')],
  [/^in\s+college\s+/i, nameClause('college')],
  [
    /^(\S+?)-based$/i,
    (_, __, found, { set, from, text }) => {
      const attribute = ATTRIBUTES.find((name) => name.toLowerCase() === found[1]?.toLowerCase());
      if (!attribute) refuse('Name an attribute, such as DX-based.', from, from + text.length);
      set('attribute', attribute);
    },
  ],
  [
    /^from\s+/i,
    (rest, at, _, { set, context }) => set('sourceId', readBook(rest, at, context).sourceId),
  ],
];

function readClause(said: Said, { text, start }: Piece, at: number, context: EntryContext) {
  const from = at + start;
  const set = <K extends keyof Said>(key: K, value: Said[K]) => {
    if (said[key] !== undefined) refuse('This is written twice.', from, from + text.length);
    said[key] = value;
  };
  const lower = text.toLowerCase();
  const origin = Object.entries(ORIGINS).find(([, words]) => words === lower);
  if (origin) return set('origin', origin[0] as keyof typeof ORIGINS);
  const difficulty = Object.entries(DIFFICULTIES).find(([, name]) => name.toLowerCase() === lower);
  if (difficulty) return set('difficulty', difficulty[0] as keyof typeof DIFFICULTIES);
  for (const [lead, read] of CLAUSES) {
    const found = lead.exec(text);
    if (found)
      return read(text.slice(found[0].length), from + found[0].length, found, {
        text,
        from,
        said,
        context,
        set,
      });
  }
  return refuse(
    'Not understood. Write training such as “4 points” or “at 12”, or a clause such as “tagged …”.',
    from,
    from + text.length,
  );
}

/** Which clauses each kind of target accepts. */
const ALLOWED: Record<Kind, readonly (keyof Said)[]> = {
  trait: ['levels', 'variants', 'selfControl', 'inputs'],
  culture: ['origin'],
  language: ['spoken', 'written'],
  skill: ['specialty', 'techLevel', 'unit', 'value', 'relativeTo'],
  spell: ['unit', 'value', 'relativeTo'],
  modifier: [],
};
const FILTERS: Record<Kind, readonly (keyof Said)[]> = {
  trait: ['tag', 'namePrefix', 'sourceId'],
  culture: ['tag', 'namePrefix', 'sourceId'],
  language: ['namePrefix', 'sourceId'],
  skill: ['tag', 'namePrefix', 'sourceId', 'group', 'attribute', 'difficulty'],
  spell: ['namePrefix', 'sourceId', 'college', 'difficulty'],
  modifier: [],
};
const SAID_NAMES: Partial<Record<keyof Said, string>> = {
  levels: 'a level',
  variants: 'a variant',
  selfControl: 'a self-control roll',
  specialty: 'a specialty',
  techLevel: 'a tech level',
  unit: 'training',
  value: 'training',
  relativeTo: 'training',
  origin: 'a culture origin',
  spoken: 'a spoken fluency',
  written: 'a written fluency',
  inputs: 'inputs',
  tag: 'a tag filter',
  namePrefix: 'a name filter',
  group: 'a group',
  college: 'a college',
  difficulty: 'a difficulty',
  attribute: 'an attribute',
  sourceId: 'a book filter',
};

function only(kind: Kind, said: Said, filter: boolean, row: string, at: number) {
  const allowed = new Set<keyof Said>([...ALLOWED[kind], ...(filter ? FILTERS[kind] : [])]);
  for (const key of Object.keys(said) as (keyof Said)[]) {
    if (key === 'modifiers') {
      if (kind !== 'trait' && said.modifiers.length)
        refuse(`A ${kind} takes no modifiers.`, at, at + row.length);
    } else if (!allowed.has(key))
      refuse(
        `A ${kind} ${filter || !FILTERS[kind].includes(key) ? '' : 'named by name '}takes no ${SAID_NAMES[key]?.replace(/^an? /, '')}.`,
        at,
        at + row.length,
      );
  }
}

// ----------------------------------------------------------------- entries

interface Sugar {
  level?: { text: string; at: number };
  parens: { text: string; at: number }[];
  tl?: number;
}
/** Peels one trailing "3", "(…)" or "/TL3" from a written name. */
function peel(text: string, at: number, sugar: Sugar): string | null {
  const tl = /\s*\/\s*TL\s*(\d+)$/i.exec(text);
  if (tl) {
    sugar.tl = Number(tl[1]);
    return text.slice(0, tl.index);
  }
  if (text.endsWith(')')) {
    const open = lastGroup(text, '(');
    if (open >= 0) {
      sugar.parens.unshift({ text: text.slice(open + 1, -1).trim(), at: at + open + 1 });
      return text.slice(0, open).trimEnd();
    }
  }
  const level = /\s+(\d+(?:\s+to\s+\d+)?)$/.exec(text);
  if (level && !sugar.level) {
    sugar.level = {
      text: level[1] as string,
      at: at + level.index + level[0].indexOf(level[1] as string),
    };
    return text.slice(0, level.index);
  }
  return null;
}

/** The written name with its trailing marks taken off, stopping at a name the library has. */
function splitHead(head: string, at: number, kinds: readonly Kind[], context: EntryContext) {
  const sugar: Sugar = { parens: [] };
  const quote = /^"(?:[^"\\]|\\.)*"/.exec(head);
  if (quote) {
    let rest = head.slice(quote[0].length);
    while (rest.trim()) {
      const next = peel(
        ` ${rest.trimStart()}`,
        at + quote[0].length + (rest.length - rest.trimStart().length) - 1,
        sugar,
      );
      if (next === null)
        refuse('Not understood after the name.', at + quote[0].length, at + head.length);
      rest = next;
    }
    return { name: unquotedName(quote[0]), end: at + quote[0].length, sugar };
  }
  let name = head;
  while (!kinds.some((kind) => candidates(kind, name, context).length)) {
    const next = peel(name, at, sugar);
    if (next === null || !next) break;
    name = next;
  }
  return { name, end: at + name.length, sugar };
}

function readEntryTarget(
  head: Piece,
  said: Said,
  at: number,
  context: EntryContext,
  row: string,
): BuildTarget {
  const headAt = at + head.start;
  let text = head.text;
  let wanted: Kind | null = null;
  const prefixed = /^(skill|spell)\s+(?=\S)/i.exec(text);
  const kinds: readonly Kind[] =
    said.spoken || said.written
      ? ['language']
      : said.origin
        ? ['culture']
        : said.unit
          ? ['skill', 'spell']
          : ['trait'];
  let prefixLength = 0;
  if (
    prefixed &&
    said.unit &&
    !kinds.some((kind) => candidates(kind, text.replace(/\s*\[[^[\]]*\]$/, ''), context).length)
  ) {
    wanted = prefixed[1]?.toLowerCase() as Kind;
    prefixLength = prefixed[0].length;
    text = text.slice(prefixLength);
  }
  let book: Book | null = null;
  const cite = /\s*\[([^[\]]*)\]$/.exec(text);
  const nameEnd = cite ? cite.index : text.length;
  if (cite)
    book = readBook(
      cite[1] as string,
      headAt + prefixLength + cite.index + cite[0].indexOf('[') + 1,
      context,
    );
  text = text.slice(0, nameEnd).trimEnd();
  const nameAt = headAt + prefixLength;
  const options = wanted ? [wanted] : kinds;
  const { name, end, sugar } = splitHead(text, nameAt, options, context);
  const matching = options.filter((kind) => candidates(kind, name, context).length);
  if (matching.length > 1)
    refuse(
      `Is ${name} the skill or the spell?`,
      nameAt,
      end,
      matching.map((kind) => ({ label: `The ${kind}`, text: `${kind} ${writtenName(name)}` })),
    );
  const kind = matching[0] ?? options[0] ?? 'trait';
  if (!matching.length) {
    const training =
      candidates('skill', name, context).length || candidates('spell', name, context).length;
    if (kind === 'trait' && training)
      refuse(`Say how much training in ${name}, such as “${name}, 4 points”.`, nameAt, end, [
        { label: '1 point', text: `${text}, 1 point` },
      ]);
  }
  // The level, parentheses and tech level written beside the name.
  const inline = { ...said };
  if (sugar.level) {
    if (inline.levels !== undefined)
      refuse('Write the level once.', sugar.level.at, sugar.level.at + sugar.level.text.length);
    inline.levels = readRange(sugar.level.text, sugar.level.at, whole);
  }
  if (sugar.tl !== undefined) inline.techLevel = sugar.tl;
  for (const paren of sugar.parens) {
    const numbers = /^\d+(?:\s*(?:or|,|\/)\s*\d+)*$/i.test(paren.text);
    if (kind === 'trait' && numbers) {
      if (inline.selfControl)
        refuse('Write one self-control list.', paren.at, paren.at + paren.text.length);
      inline.selfControl = selfControlRolls(paren.text, paren.at);
    } else if (kind === 'trait') {
      if (inline.variants)
        refuse('Write the variants in one list.', paren.at, paren.at + paren.text.length);
      inline.variants = alternatives(paren.text);
    } else if (kind === 'skill' && !inline.specialty) inline.specialty = unquotedName(paren.text);
    else
      refuse(
        `A ${kind} takes no “(${paren.text})” here.`,
        paren.at - 1,
        paren.at + paren.text.length + 1,
      );
  }
  only(kind, inline, false, row, at);
  const found: Found = resolve(kind, { name, start: nameAt, end }, book, context, {
    start: nameAt,
    end: nameAt + nameEnd,
    withCite: (chosen) => `${text} ${chosen}`,
  });
  return fromEntry(kind, inline, found, at, context, row);
}

function fromEntry(
  kind: Kind,
  said: Said,
  found: Found,
  at: number,
  context: EntryContext,
  row: string,
): BuildTarget {
  const { entry, ref } = found;
  if (kind === 'culture') return { kind, entry: ref, origin: said.origin as keyof typeof ORIGINS };
  if (kind === 'language') {
    if (!said.spoken || !said.written)
      refuse('Say both spoken and written fluency.', at, at + row.length);
    return { kind, entry: ref, spoken: said.spoken, written: said.written };
  }
  if (kind === 'skill' || kind === 'spell') {
    checkRelative(said, kind, String(entry.attribute ?? (kind === 'spell' ? 'IQ' : '')), at, row);
    const training = { unit: said.unit as 'points', value: said.value as Value };
    if (kind === 'spell') return { kind, entry: ref, ...training };
    return {
      kind,
      entry: ref,
      ...(said.specialty !== undefined ? { specialty: said.specialty } : {}),
      ...(said.techLevel !== undefined ? { techLevel: said.techLevel } : {}),
      ...training,
    };
  }
  const variants = said.variants?.map((name) => {
    const known = (entry.variants as readonly { name: string }[] | undefined) ?? [];
    const match = known.find(
      (item) => canonicalLibraryKey(item.name) === canonicalLibraryKey(name),
    );
    if (!match) {
      const where = row.indexOf(name);
      refuse(
        `${found.name} has no variant ${name}.`,
        at + Math.max(0, where),
        at + (where < 0 ? row.length : where + name.length),
        known.map((item) => ({ label: `Use ${item.name}`, text: item.name })),
      );
    }
    return match.name;
  });
  const modifiers = said.modifiers.map((item) =>
    readModifier(item.text, item.at, context, entry, false),
  );
  return {
    kind: 'trait',
    traitKind: entry.kind as Trait['traitKind'],
    entry: ref,
    ...(said.levels !== undefined ? { levels: said.levels } : {}),
    ...(variants ? { variants } : {}),
    ...(said.selfControl ? { selfControl: said.selfControl } : {}),
    ...(said.inputs ? { inputs: said.inputs } : {}),
    ...(modifiers.length ? { modifiers } : {}),
  };
}

function checkRelative(
  said: Said,
  kind: 'skill' | 'spell',
  attribute: string,
  at: number,
  row: string,
) {
  const named = said.relativeTo;
  if (!named || named.toLowerCase() === 'attribute') return;
  if (!attribute || named.toLowerCase() === attribute.toLowerCase()) return;
  const where = row.toLowerCase().lastIndexOf(`at ${named.toLowerCase()}`);
  refuse(
    `This ${kind} is ${attribute}-based.`,
    at + where,
    at + where + named.length + 3,
    attribute === 'Other'
      ? [{ label: 'at attribute', text: 'at attribute' }]
      : [{ label: `at ${attribute}`, text: `at ${attribute}` }],
  );
}

function readFilter(
  word_: string,
  said: Said,
  at: number,
  context: EntryContext,
  row: string,
): BuildTarget {
  const lower = word_.toLowerCase();
  const kind: Kind = (TRAIT_WORDS as readonly string[]).includes(lower) ? 'trait' : (lower as Kind);
  only(kind, said, true, row, at);
  const book = said.sourceId !== undefined ? { sourceId: said.sourceId } : {};
  const prefix = said.namePrefix !== undefined ? { namePrefix: said.namePrefix } : {};
  const tag = said.tag !== undefined ? { tag: said.tag } : {};
  if (kind === 'culture') {
    if (!said.origin)
      refuse('Say whose culture it is, such as “home culture”.', at, at + row.length);
    return { kind, entry: { ...prefix, ...book, ...tag }, origin: said.origin };
  }
  if (kind === 'language') {
    if (!said.spoken || !said.written)
      refuse('Say both spoken and written fluency.', at, at + row.length);
    return { kind, entry: { ...prefix, ...book }, spoken: said.spoken, written: said.written };
  }
  if (kind === 'skill' || kind === 'spell') {
    if (!said.unit) refuse('Say how much training, such as “4 points”.', at, at + row.length);
    checkRelative(said, kind, kind === 'spell' ? 'IQ' : (said.attribute ?? ''), at, row);
    const training = { unit: said.unit, value: said.value as Value };
    const difficulty = said.difficulty ? { difficulty: said.difficulty } : {};
    if (kind === 'spell') {
      if (said.difficulty && !['H', 'VH'].includes(said.difficulty))
        refuse('A spell is Hard or Very Hard.', at, at + row.length);
      return {
        kind,
        entry: {
          ...prefix,
          ...book,
          ...(said.college !== undefined ? { college: said.college } : {}),
          ...(difficulty as { difficulty?: 'H' | 'VH' }),
        },
        ...training,
      };
    }
    const attribute =
      said.attribute ??
      ATTRIBUTES.find((name) => name.toLowerCase() === said.relativeTo?.toLowerCase());
    return {
      kind,
      entry: {
        ...prefix,
        ...book,
        ...tag,
        ...(said.group !== undefined ? { group: said.group } : {}),
        ...(attribute ? { attribute } : {}),
        ...difficulty,
      },
      ...(said.specialty !== undefined ? { specialty: said.specialty } : {}),
      ...(said.techLevel !== undefined ? { techLevel: said.techLevel } : {}),
      ...training,
    };
  }
  const modifiers = said.modifiers.map((item) =>
    readModifier(item.text, item.at, context, null, true),
  );
  return {
    kind: 'trait',
    traitKind: lower as Trait['traitKind'],
    entry: { ...prefix, ...book, ...tag },
    ...(said.levels !== undefined ? { levels: said.levels } : {}),
    ...(said.variants ? { variants: said.variants } : {}),
    ...(said.selfControl ? { selfControl: said.selfControl } : {}),
    ...(said.inputs ? { inputs: said.inputs } : {}),
    ...(modifiers.length ? { modifiers } : {}),
  };
}

// ------------------------------------------------------------------- rows

const ISSUE_WORDS: Record<string, string> = {
  levels: 'level',
  value: 'amount',
  variants: 'variants',
  selfControl: 'self-control roll',
  specialty: 'specialty',
  techLevel: 'tech level',
  modifiers: 'modifiers',
  inputs: 'inputs',
  entry: 'definition',
};

/** Reads one row body; `at` is where it stands in the whole Plan. Throws `Refused`. */
export function readTarget(row: string, at: number, context: EntryContext): Target {
  let body = row;
  let match: Target['match'];
  const suffix = /\s+(or better|exactly)$/i.exec(body);
  if (suffix) {
    match = suffix[1]?.toLowerCase() === 'exactly' ? 'exact' : 'at_least';
    body = body.slice(0, suffix.index);
  }
  const clauses = splitTop(body, /,/);
  let repeat: number | undefined;
  const rest: Piece[] = [];
  for (const clause of clauses.slice(1)) {
    if (!clause.text) refuse('Remove the extra comma.', at + clause.start, at + clause.start + 1);
    const found = /^up to (\d+) different$/i.exec(clause.text);
    if (!found) rest.push(clause);
    else if (repeat !== undefined)
      refuse('This is written twice.', at + clause.start, at + clause.end);
    else repeat = Number(found[1]);
  }
  const head = clauses[0] as Piece;
  if (!head.text)
    refuse('Write what is bought, such as “DX +1”.', at, at + Math.max(1, row.length));
  let target = rest.length ? null : readStat(head.text, at + head.start);
  if (!target) {
    const said: Said = { modifiers: [] };
    for (const clause of rest) readClause(said, clause, at, context);
    const any = /^any\s+(advantage|disadvantage|perk|quirk|culture|language|skill|spell)$/i.exec(
      head.text,
    );
    target = any
      ? readFilter(any[1] as string, said, at, context, body)
      : readEntryTarget(head, said, at, context, body);
  }
  const checked = buildTarget.safeParse(target);
  if (!checked.success) {
    const issue = checked.error.issues[0];
    const field = ISSUE_WORDS[String(issue?.path[0] ?? '')] ?? String(issue?.path[0] ?? 'row');
    refuse(
      `The ${field} here is not allowed: ${issue?.message ?? 'invalid'}.`,
      at,
      at + row.length,
    );
  }
  return {
    target: checked.data,
    ...(match ? { match } : {}),
    ...(repeat !== undefined ? { repeat } : {}),
  };
}

// ------------------------------------------------------------------ write

const bookClause = (sourceId: string | null | undefined, context: EntryContext) => {
  if (sourceId === undefined) return [];
  if (sourceId === null) return ['with no book'];
  const text = citationLine.write({ sourceId, locator: null, source: null }, context);
  return [text ? `from ${text}` : null];
};
const clause = <T>(value: T | undefined, say: (value: T) => string) =>
  value === undefined ? [] : [say(value)];
const trainingText = (unit: 'points' | 'level' | 'relative', given: Value, attribute: string) => {
  if (unit === 'points') {
    const singular = given === 1;
    return `${rangeText(given, bare)} point${singular ? '' : 's'}`;
  }
  return unit === 'level'
    ? `at ${rangeText(given, bare)}`
    : `at ${attribute}${rangeText(given, sign)}`;
};
const fluencyText = (levels: readonly Fluency[]) =>
  levels.map((level) => FLUENCY.find(([key]) => key === level)?.[1]).join(' or ');
const rollsText = (rolls: readonly number[]) => rolls.join(' or ');
const variantsText = (variants: readonly string[]) => variants.map(word).join(' or ');

/** Every way to print a target, best first. */
function forms(target: BuildTarget, context: EntryContext): (string | null)[] {
  if (target.kind === 'stat') return [writeStat(target)];
  const modifierClauses =
    target.kind === 'trait'
      ? (target.modifiers ?? []).map((item) => {
          const text = writeModifier(item, context);
          return text === null ? null : `with ${text}`;
        })
      : [];
  const inputClauses = target.kind === 'trait' && target.inputs ? [writeInputs(target.inputs)] : [];
  const spoken =
    target.kind === 'language'
      ? [`spoken ${fluencyText(target.spoken)}`, `written ${fluencyText(target.written)}`]
      : [];
  const origin = target.kind === 'culture' ? [ORIGINS[target.origin]] : [];
  const join = (head: string, clauses: readonly (string | null)[]) =>
    clauses.includes(null) ? null : [head, ...clauses].join(', ');

  if (!('key' in target.entry)) {
    const filter = target.entry as Record<string, unknown>;
    const word_ = target.kind === 'trait' ? target.traitKind : target.kind;
    const attribute =
      target.kind === 'spell' ? 'IQ' : ((filter.attribute as string | undefined) ?? 'attribute');
    return [
      join(`Any ${word_}`, [
        ...clause(filter.tag as string | undefined, (tag) => `tagged ${word(tag)}`),
        ...clause(filter.namePrefix as string | undefined, (prefix) => `starting ${word(prefix)}`),
        ...clause(filter.group as string | undefined, (group) => `in group ${word(group)}`),
        ...clause(filter.college as string | undefined, (college) => `in college ${word(college)}`),
        ...(target.kind === 'skill' && target.unit === 'relative' && attribute !== 'Other'
          ? []
          : clause(filter.attribute as string | undefined, (name) => `${name}-based`)),
        ...clause(
          filter.difficulty as keyof typeof DIFFICULTIES | undefined,
          (key) => DIFFICULTIES[key],
        ),
        ...bookClause(filter.sourceId as string | null | undefined, context),
        ...(target.kind === 'trait'
          ? [
              ...clause(
                target.levels,
                (levels) =>
                  `level${typeof levels === 'number' ? '' : 's'} ${rangeText(levels, bare)}`,
              ),
              ...clause(target.variants, (items) => `variant ${variantsText(items)}`),
              ...clause(target.selfControl, (rolls) => `self-control ${rollsText(rolls)}`),
            ]
          : []),
        ...(target.kind === 'skill'
          ? [
              ...clause(target.specialty, (specialty) => `specialty ${word(specialty)}`),
              ...clause(target.techLevel, (level) => `TL${level}`),
            ]
          : []),
        ...(target.kind === 'skill' || target.kind === 'spell'
          ? [
              trainingText(
                target.unit,
                target.value,
                attribute === 'Other' ? 'attribute' : attribute,
              ),
            ]
          : []),
        ...spoken,
        ...origin,
        ...modifierClauses,
        ...inputClauses,
      ]),
    ];
  }

  const ref = target.entry as Reference;
  const kind: Kind = target.kind;
  const entry = entryOf(kind, ref, context);
  if (!entry || (target.kind === 'trait' && entry.kind !== target.traitKind)) return [null];
  const name = String(entry.name);
  const cite = citeOf(kind, entry, context);
  if (cite === null) return [null];
  const attribute =
    kind === 'spell'
      ? 'IQ'
      : entry.attribute === 'Other'
        ? 'attribute'
        : String(entry.attribute ?? 'attribute');
  const other: Kind = kind === 'skill' ? 'spell' : 'skill';
  const prefix =
    (kind === 'skill' || kind === 'spell') && candidates(other, name, context).length
      ? `${kind} `
      : '';
  const training =
    target.kind === 'skill' || target.kind === 'spell'
      ? [trainingText(target.unit, target.value, attribute)]
      : [];
  const tail = [...training, ...spoken, ...origin, ...modifierClauses, ...inputClauses];
  const level = target.kind === 'trait' ? target.levels : undefined;
  const variants = target.kind === 'trait' ? target.variants : undefined;
  const rolls = target.kind === 'trait' ? target.selfControl : undefined;
  const specialty = target.kind === 'skill' ? target.specialty : undefined;
  const tl = target.kind === 'skill' ? target.techLevel : undefined;
  const inline = (written: string) =>
    [
      `${prefix}${written}`,
      level !== undefined ? ` ${rangeText(level, bare)}` : '',
      variants ? ` (${variantsText(variants)})` : '',
      rolls ? ` (${rollsText(rolls)})` : '',
      specialty !== undefined ? ` (${word(specialty)})` : '',
      tl !== undefined ? `/TL${tl}` : '',
      cite ? ` ${cite}` : '',
    ].join('');
  const spelled = (written: string) =>
    join(`${prefix}${written}${cite ? ` ${cite}` : ''}`, [
      ...clause(
        level,
        (value) => `level${typeof value === 'number' ? '' : 's'} ${rangeText(value, bare)}`,
      ),
      ...clause(variants, (items) => `variant ${variantsText(items)}`),
      ...clause(rolls, (items) => `self-control ${rollsText(items)}`),
      ...clause(specialty, (value) => `specialty ${word(value)}`),
      ...clause(tl, (value) => `TL${value}`),
      ...tail,
    ]);
  const written = [writtenName(name), writtenName(name, true)];
  return [...written.map((item) => join(inline(item), tail)), ...written.map(spelled)];
}

/** The row for a target, or null when no row reads back as exactly it. */
export function writeTarget(
  { target, match, repeat }: Target,
  context: EntryContext,
): string | null {
  const suffix = match ? (match === 'exact' ? ' exactly' : ' or better') : '';
  const again = repeat === undefined ? '' : `, up to ${repeat} different`;
  for (const form of forms(target, context)) {
    if (form === null) continue;
    const row = `${form}${again}${suffix}`;
    try {
      const back = readTarget(row, 0, context);
      if (sameRule(back.target, target) && back.match === match && back.repeat === repeat)
        return row;
    } catch (error) {
      if (!(error instanceof Refused)) throw error;
    }
  }
  return null;
}

// -------------------------------------------------------------- breakdown

export function targetBreakdown(
  { target, match, repeat }: Target,
  context: EntryContext,
  check = false,
): Breakdown {
  const rows: Part[][] = [];
  const main: Part[] = check ? [what('Check', 'spends nothing')] : [];
  if (target.kind === 'stat') {
    const scale = target.axis === 'speedQuarter' ? 4 : 1;
    const say = (n: number) => (target.basis === 'score' ? bare(n / scale) : sign(n / scale));
    main.push(
      what(AXIS_NAMES[target.axis], 'stat'),
      amount(
        rangeText(target.value, say),
        target.basis === 'score' ? 'score' : target.basis === 'add' ? 'added' : 'from base',
      ),
    );
  } else {
    if ('key' in target.entry) {
      const entry = entryOf(target.kind, target.entry as Reference, context);
      const name = String(entry?.name ?? (target.entry as Reference).key);
      const section = sectionOf(target.kind);
      const cite = entry && citeOf(target.kind, entry, context);
      const label = cite ? `${name} ${cite}` : name;
      main.push(
        what(label, target.kind === 'trait' ? target.traitKind : target.kind, {
          section,
          name,
          id: entry?.id as string | undefined,
        }),
      );
    } else {
      const filter = target.entry as Record<string, string | null | undefined>;
      const limits = (
        [
          ['tag', 'tagged'],
          ['namePrefix', 'starting'],
          ['group', 'in group'],
          ['college', 'in college'],
          ['attribute', 'based on'],
          ['difficulty', 'difficulty'],
        ] as const
      ).flatMap(([key, words]) => (filter[key] ? [`${words} ${filter[key]}`] : []));
      main.push(
        what(`Any ${target.kind === 'trait' ? target.traitKind : target.kind}`, 'open pick'),
      );
      if (limits.length) main.push(when(limits.join(', '), 'from'));
    }
    if (target.kind === 'trait') {
      if (target.levels !== undefined) main.push(amount(rangeText(target.levels, bare), 'level'));
      if (target.variants) main.push(amount(target.variants.join(' or '), 'variant'));
      if (target.selfControl) main.push(amount(rollsText(target.selfControl), 'self-control'));
      for (const item of target.modifiers ?? [])
        main.push(when(writeModifier(item, context) ?? 'modifier', 'with'));
    } else if (target.kind === 'culture') main.push(when(ORIGINS[target.origin], 'as'));
    else if (target.kind === 'language')
      main.push(
        amount(fluencyText(target.spoken), 'spoken'),
        amount(fluencyText(target.written), 'written'),
      );
    else {
      if (target.kind === 'skill' && target.specialty !== undefined)
        main.push(when(target.specialty, 'specialty'));
      const attribute = target.kind === 'spell' ? 'IQ' : 'attribute';
      main.push(amount(trainingText(target.unit, target.value, attribute), 'training'));
    }
  }
  if (match) main.push(when(match === 'exact' ? 'exactly' : 'or better', 'match'));
  rows.push(main);
  if (repeat !== undefined) rows.push([amount(repeat, 'different picks')]);
  return explain(rows);
}
