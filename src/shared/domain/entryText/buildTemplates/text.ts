/** Splitting and quoting for the rows of a Plan. */
import { quoted } from '../exactLine.ts';
import { MINUS, type Piece, numeric, piece } from '../words.ts';

/** Positions of `separator` outside double quotes and any kind of bracket. */
export function splitTop(text: string, separator: RegExp): readonly Piece[] {
  const sticky = new RegExp(separator.source, `${separator.flags.replace(/[gy]/g, '')}y`);
  const parts: Piece[] = [];
  let depth = 0;
  let from = 0;
  for (let at = 0; at < text.length; ) {
    const char = text[at] as string;
    if (char === '"') {
      const close = /"(?:[^"\\]|\\.)*(?:"|$)/y;
      close.lastIndex = at;
      at += close.exec(text)?.[0].length ?? 1;
      continue;
    }
    if (depth === 0) {
      sticky.lastIndex = at;
      const match = sticky.exec(text);
      if (match?.[0]) {
        parts.push(piece(text, from, at));
        at += match[0].length;
        from = at;
        continue;
      }
    }
    if (char === '(' || char === '[' || char === '{') depth++;
    else if ((char === ')' || char === ']' || char === '}') && depth > 0) depth--;
    at++;
  }
  parts.push(piece(text, from, text.length));
  return parts;
}

/** Where the last bracket opened outside quotes and other brackets, or −1. */
export function lastGroup(text: string, bracket: '(' | '{'): number {
  let depth = 0;
  let found = -1;
  for (let at = 0; at < text.length; at++) {
    const char = text[at];
    if (char === '"') {
      const close = /"(?:[^"\\]|\\.)*(?:"|$)/y;
      close.lastIndex = at;
      at += (close.exec(text)?.[0].length ?? 1) - 1;
    } else if (char === '(' || char === '[' || char === '{') {
      if (depth === 0 && char === bracket) found = at;
      depth++;
    } else if (depth > 0 && (char === ')' || char === ']' || char === '}')) depth--;
  }
  return found;
}

const AWKWARD = /[,;:"(){}[\]—=]|^\s|\s$|\s(?:or|and|to)\s|(?:or better|exactly)$|\s--\s/i;
/** A value in a clause, quoted when a separator or keyword inside it would cut it. */
export const value = (text: string) => (!text || AWKWARD.test(text) ? quoted(text) : text);

export const sign = (n: number) => (n < 0 ? `${MINUS}${-n}` : `+${n}`);
export const bare = (n: number) => (n < 0 ? `${MINUS}${-n}` : String(n));
/** A written integer with any kind of minus sign. */
export const INTEGER = String.raw`[+\-−–]?\d+`;
export const integer = (text: string) => numeric(text);
