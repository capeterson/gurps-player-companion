/**
 * What a line's words do: its clauses, each the shortest stretch of text the
 * app applies on its own, and the parts each one was understood as. Only for
 * showing. `read` alone decides what is stored.
 */
import type { LibrarySectionKey } from '../../schemas/campaignLibrary.ts';
import type { RuleNote, RuleRead } from '../ruleText.ts';
import type { EntryContext, EntryFields } from './contract.ts';
import { piece, pieces, plainQuotes } from './words.ts';

// --------------------------------------------------------------- breakdowns

export interface PartLink {
  readonly section: LibrarySectionKey;
  readonly name: string;
  /** The stored definition, when the rule names one; a shared name must not pick another. */
  readonly id?: string | undefined;
}
interface Thing {
  readonly text: string;
  readonly link?: PartLink | undefined;
}
/** Three shapes, always in this order: what, how much, and when or against what. */
export type Part =
  | { readonly is: 'what'; readonly items: readonly Thing[]; readonly caption: string }
  | { readonly is: 'amount'; readonly items: readonly Thing[]; readonly caption: string }
  | { readonly is: 'when'; readonly items: readonly Thing[]; readonly caption: string }
  /** Joins other parts, such as "+". */
  | { readonly is: 'word'; readonly text: string };
export interface Row {
  readonly join?: 'and' | 'or' | undefined;
  /** Either parts, or a group of rows that belong together. */
  readonly parts?: readonly Part[];
  readonly group?: readonly Row[];
}
export interface Breakdown {
  readonly rows: readonly Row[];
  /** Values shown to the player that the app never uses. */
  readonly shown: readonly string[];
}

export const what = (text: string, caption: string, link?: PartLink): Part => ({
  is: 'what',
  items: [{ text, link }],
  caption,
});
export const amount = (text: string | number, caption: string): Part => ({
  is: 'amount',
  items: [{ text: String(text) }],
  caption,
});
export const when = (text: string, caption: string, link?: PartLink): Part => ({
  is: 'when',
  items: [{ text, link }],
  caption,
});
export const word = (text: string): Part => ({ is: 'word', text });
export const explain = (
  rows: readonly (readonly Part[])[],
  shown: readonly string[] = [],
): Breakdown => ({ rows: rows.map((parts) => ({ parts })), shown });

/** The breakdown in words, for a screen reader's announcement. */
export function breakdownText({ rows, shown }: Breakdown): string {
  const say = (row: Row): string =>
    [
      row.join,
      row.group
        ? row.group.map(say).join(' ')
        : row.parts
            ?.map((part) =>
              part.is === 'word'
                ? part.text
                : `${part.caption}: ${part.items.map(({ text }) => text).join(', ')}.`,
            )
            .join(' '),
    ]
      .filter(Boolean)
      .join(' ');
  return [...rows.map(say), ...(shown.length ? [`Shown only: ${shown.join(', ')}.`] : [])].join(
    ' ',
  );
}

// ------------------------------------------------------------------ clauses

export interface Range {
  readonly start: number;
  readonly end: number;
}
/** With neither a problem nor a breakdown, the words are plain text. */
export interface Clause extends Range {
  readonly problem?: RuleNote | undefined;
  readonly breakdown?: Breakdown | null | undefined;
  /** Clauses of the same set are one rule with plain text between them. */
  readonly set?: string | undefined;
}
export interface Written<T> {
  readonly text: string;
  readonly context: EntryContext;
  readonly section: LibrarySectionKey;
  /** The entry the line belongs to, for its name and kind. */
  readonly entry: EntryFields;
  /** The rule this line was printed from. */
  readonly stored: T | undefined;
  /** Reads a part of the line as if it stood alone. */
  readonly read: (text: string) => RuleRead<T>;
  readonly whole: RuleRead<T>;
}
/** Finds a line's clauses. One that cannot be read never hides the others. */
export type Marker<T> = (written: Written<T>) => readonly Clause[];

export const shifted = (note: RuleNote, by: number): RuleNote => ({
  ...note,
  start: note.start + by,
  end: note.end + by,
});
/** A part read with words around it can be refused for those; the mistake is still in the part. */
const inside = (note: RuleNote, { start, end }: Range): RuleNote => ({
  ...note,
  start: Math.max(start, Math.min(note.start, end)),
  end: Math.max(start, Math.min(note.end, end)),
});
export const clauseOf = <T>(
  { start, end }: Range,
  read: RuleRead<T>,
  by: number,
  breakdown: (value: T) => Breakdown | null,
): Clause =>
  read.ok
    ? { start, end, breakdown: breakdown(read.value) }
    : { start, end, problem: inside(shifted(read.problem, by), { start, end }) };

/** The text without outer spaces and its closing full stop. */
export function trimmed(text: string, from = 0): Range {
  const { start, end } = piece(text, from, text.replace(/[\s.]+$/, '').length);
  return { start, end: Math.max(start, end) };
}

const SEPARATES = /[,;:]|\s(?:and|or)\s/i;
const awkward = new WeakMap<readonly string[], readonly string[]>();
/** Hides separators inside names the library has, position for position. */
export function shielded(text: string, ...lists: readonly (readonly string[])[]): string {
  let shown = text;
  for (const names of lists) {
    let odd = awkward.get(names);
    if (!odd) {
      odd = names.filter((name) => SEPARATES.test(name)).map((name) => name.toLowerCase());
      awkward.set(names, odd);
    }
    if (!odd.length) continue;
    const lower = shown.toLowerCase();
    // A few letters change length in lower case, and would move every position.
    if (lower.length !== shown.length) continue;
    for (const name of odd)
      for (let at = lower.indexOf(name); at >= 0; at = lower.indexOf(name, at + name.length))
        shown = shown.slice(0, at) + 'x'.repeat(name.length) + shown.slice(at + name.length);
  }
  return shown;
}

/** The clauses between separators that stand outside quotes, brackets and known names. */
export function cutAt(text: string, separator: RegExp, lead?: RegExp): readonly Range[] {
  const plain = plainQuotes(text);
  const from = lead?.exec(plain)?.[0].length ?? 0;
  const { start, end } = trimmed(plain, from);
  return pieces(plain.slice(start, end), separator)
    .filter((item) => item.text)
    .map((item) => ({ start: item.start + start, end: item.end + start }));
}

/** Text with more mistakes than this is something else pasted in, and reading on helps no one. */
export const MOST_PROBLEMS = 50;
/** Reads each clause alone, so that one mistake leaves the others standing. */
export const byClause =
  <T>(
    cut: (written: Written<T>) => Iterable<Range>,
    breakdown: (value: T, written: Written<T>) => Breakdown | null,
  ): Marker<T> =>
  (written) => {
    const clauses: Clause[] = [];
    let problems = 0;
    for (const range of cut(written)) {
      const clause = clauseOf(
        range,
        written.read(written.text.slice(range.start, range.end)),
        range.start,
        (value) => breakdown(value, written),
      );
      clauses.push(clause);
      if (clause.problem && ++problems === MOST_PROBLEMS) break;
    }
    // What the whole line means wins over a part that only makes sense beside the others.
    return written.whole.ok && clauses.some(({ problem }) => problem)
      ? [{ ...trimmed(written.text), breakdown: breakdown(written.whole.value, written) }]
      : clauses;
  };
/** The whole text is one clause. */
export const oneClause = <T>(
  breakdown: (value: T, written: Written<T>) => Breakdown | null,
  lead?: RegExp,
): Marker<T> => byClause(({ text }) => [trimmed(text, lead?.exec(text)?.[0].length)], breakdown);

/**
 * One clause that notes may follow after a full stop. `notesOf` says which
 * notes were read; the clause ends where they begin.
 */
export const beforeNotes = <T>(
  notesOf: (value: T) => string | null | undefined,
  breakdown: (value: T, written: Written<T>) => Breakdown | null,
): Marker<T> =>
  byClause(({ text, whole }) => {
    const { start, end } = trimmed(text);
    const stops = [...text.matchAll(/"(?:[^"\\]|\\.)*"|\.\s+(?=\S)/g)].filter(([found]) =>
      found.startsWith('.'),
    );
    if (whole.ok) {
      const notes = notesOf(whole.value)?.trim();
      if (!notes) return [{ start, end }];
      const at = stops.find((stop) => {
        const rest = text.slice(stop.index + stop[0].length).trim();
        return rest === notes || rest.startsWith('"');
      });
      return [{ start, end: at?.index ?? end }];
    }
    // The rule has the mistake, and a sentence after it is still a note.
    const at = stops.find((stop) => stop.index >= whole.problem.end);
    return [{ start, end: at?.index ?? end }];
  }, breakdown);

/** Puts a problem on the clauses it is about, or on the words themselves. */
export function withProblem(
  text: string,
  clauses: readonly Clause[],
  problem: RuleNote,
): readonly Clause[] {
  const touches = ({ start, end }: Range) =>
    problem.start === problem.end
      ? start <= problem.start && problem.start <= end
      : start < problem.end && problem.start < end;
  const about = clauses.filter(touches);
  let { start, end } = problem;
  if (!about.length) {
    const around = pieces(plainQuotes(text), /[,;\n]/).find(
      (item) => item.text && item.start <= start && end <= item.end,
    );
    if (around) ({ start, end } = around);
  }
  const from = Math.min(start, ...about.map((item) => item.start));
  const to = Math.min(text.length, Math.max(end, ...about.map((item) => item.end)));
  const inner = piece(text, from, to);
  return [
    ...clauses.filter((item) => !about.includes(item)),
    { start: inner.start, end: Math.max(inner.end, inner.start), problem },
  ].sort((a, b) => a.start - b.start);
}
