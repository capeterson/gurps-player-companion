/** Small readers and writers for lists of names, amounts and notes on one row. */
import { QUOTED, quoted, unquoted } from './exactLine.ts';

export const MINUS = '−';
export const signed = (value: number) => (value < 0 ? `${MINUS}${-value}` : `+${value}`);
export const plain = (value: number) => (value < 0 ? `${MINUS}${-value}` : String(value));
/** A number written with any kind of minus sign. */
export const numeric = (text: string) => Number(text.replace(/[−–‐‑]/g, '-').replace(/\s/g, ''));
export const fold = (text: string) => text.trim().replace(/\s+/g, ' ').toLowerCase();
const WHOLE_QUOTE = new RegExp(`^\\s*${QUOTED}\\s*$`);
/** The words inside one pair of double quotes, or null when the text is not exactly that. */
export const insideQuotes = (text: string): string | null =>
  WHOLE_QUOTE.test(text) ? unquoted(text.trim().slice(1, -1)).trim() || null : null;
/** Typographic double quotes made plain, position for position. */
export const plainQuotes = (text: string) => text.replace(/[“”„]/g, '"');

export interface Piece {
  readonly text: string;
  readonly start: number;
  readonly end: number;
}
export function piece(text: string, start: number, end: number): Piece {
  const raw = text.slice(start, end);
  const from = start + raw.length - raw.trimStart().length;
  const inner = raw.trim();
  return { text: inner, start: from, end: from + inner.length };
}
/**
 * Positions of a sticky pattern outside double quotes, parentheses and square
 * brackets. An opened quotation mark that is never closed hides the rest.
 */
export function topMatches(text: string, pattern: RegExp): readonly RegExpExecArray[] {
  const found: RegExpExecArray[] = [];
  const sticky = new RegExp(pattern.source, `${pattern.flags.replace(/[gy]/g, '')}y`);
  let depth = 0;
  for (let at = 0; at < text.length; ) {
    if (text[at] === '"') {
      const close = /"(?:[^"\\]|\\.)*(?:"|$)/y;
      close.lastIndex = at;
      at += close.exec(text)?.[0].length ?? 1;
      continue;
    }
    if (depth === 0) {
      sticky.lastIndex = at;
      const match = sticky.exec(text);
      if (match?.[0]) {
        found.push(match);
        at += match[0].length;
        continue;
      }
    }
    if (text[at] === '(' || text[at] === '[') depth++;
    if ((text[at] === ')' || text[at] === ']') && depth > 0) depth--;
    at++;
  }
  return found;
}
/** The parts between separators, trimmed. An empty part is an extra separator. */
export function pieces(text: string, separator: RegExp): readonly Piece[] {
  const parts: Piece[] = [];
  let from = 0;
  for (const match of topMatches(text, separator)) {
    parts.push(piece(text, from, match.index));
    from = match.index + match[0].length;
  }
  return [...parts, piece(text, from, text.length)];
}
export const joined = (parts: readonly string[], word: 'or' | 'and') =>
  parts.length < 3
    ? parts.join(` ${word} `)
    : `${parts.slice(0, -1).join(', ')}, ${word} ${parts.at(-1)}`;

/** Prose on one row. The paragraph mark stands for each line break inside it. */
export const onOneRow = (text: string): string | null =>
  text.includes('¶') || /^[^\S\n]|[^\S\n]$|\r/.test(text) || !text.trim()
    ? null
    : text.replace(/\n+/g, (breaks) => ` ${'¶'.repeat(breaks.length)} `).trim();
export const fromOneRow = (text: string) =>
  text
    .trim()
    .replace(/ ?(¶+) ?/g, (_, marks: string) => '\n'.repeat(marks.length))
    .replace(/^\n+$/, '');

export interface NameList {
  readonly known: (name: string) => string | undefined;
  readonly print: (name: string) => string;
}
/** Library names print bare; any other name is quoted, which also accepts it on reading. */
export function nameList(names: readonly string[]): NameList {
  const byFold = new Map(names.map((name) => [fold(name), name]));
  const known = (name: string) => {
    const whole = byFold.get(fold(name));
    if (whole) return whole;
    // "Savoir-Faire (Dojo)" is the library's Savoir-Faire with a specialty.
    const specialty = /^(.+?)\s*(\([^()]+\))$/.exec(name.trim());
    const base = specialty && byFold.get(fold(specialty[1] ?? ''));
    return base ? `${base} ${specialty[2]}` : undefined;
  };
  return {
    known,
    print: (name) =>
      known(name) === name && !/[",;:]|\s(?:and|or)\s/i.test(name) ? name : quoted(name),
  };
}
