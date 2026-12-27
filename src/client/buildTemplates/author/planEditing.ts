/** Edits to a Plan block that keep its two-space levels, as replacements of a range. */
export interface PlanEdit {
  readonly start: number;
  readonly end: number;
  readonly insert: string;
  /** The selection to leave behind, in the edited text. */
  readonly select: readonly [number, number];
}

const STEP = '  ';
const rowStart = (text: string, at: number) => (at ? text.lastIndexOf('\n', at - 1) + 1 : 0);
const rowEnd = (text: string, at: number) => {
  const next = text.indexOf('\n', at);
  return next < 0 ? text.length : next;
};
const indentOf = (row: string) => row.length - row.trimStart().length;
const opensGroup = (row: string) => row.trimEnd().endsWith(':');
const at = (position: number): readonly [number, number] => [position, position];

/**
 * Enter: the next row keeps this one's level, or goes one deeper under a group.
 * Enter on an empty indented row steps back out of the group.
 */
export function newRow(text: string, caret: number, end = caret): PlanEdit {
  const from = rowStart(text, caret);
  const row = text.slice(from, rowEnd(text, caret));
  const level = Math.min(indentOf(row), caret - from);
  if (end === caret && !row.trim() && level >= STEP.length) {
    const insert = ' '.repeat(level - STEP.length);
    return { start: from, end: from + row.length, insert, select: at(from + insert.length) };
  }
  const deeper = opensGroup(text.slice(from, caret)) ? STEP.length : 0;
  const insert = `\n${' '.repeat(level + deeper)}`;
  return { start: caret, end, insert, select: at(caret + insert.length) };
}

/** Moves every row the selection touches one level in (`by` 1) or out (`by` −1). */
export function shiftRows(text: string, start: number, end: number, by: 1 | -1): PlanEdit {
  const from = rowStart(text, start);
  // A selection ending at the next line's start doesn't include that line.
  const to = rowEnd(text, end > start ? end - 1 : end);
  const rows = text.slice(from, to).split('\n');
  const shifted = rows.map((row) =>
    by > 0 ? STEP + row : row.slice(Math.min(STEP.length, indentOf(row))),
  );
  const insert = shifted.join('\n');
  const first = (shifted[0]?.length ?? 0) - (rows[0]?.length ?? 0);
  const total = insert.length - (to - from);
  return {
    start: from,
    end: to,
    insert,
    select: [Math.max(from, start + first), Math.max(from, end + total)],
  };
}

/** Writes an example on its own rows at the level of the caret's row. */
export function insertRows(text: string, caret: number, rows: readonly string[]): PlanEdit {
  const from = rowStart(text, caret);
  const to = rowEnd(text, caret);
  const row = text.slice(from, to);
  const empty = !row.trim();
  const level = indentOf(row) + (!empty && opensGroup(row) ? STEP.length : 0);
  const indented = rows.map((item) => ' '.repeat(level) + item);
  // A group needs a row under it: start one, ready to be typed.
  const last = rows.at(-1) ?? '';
  if (opensGroup(last)) indented.push(' '.repeat(level + indentOf(last) + STEP.length));
  const block = indented.join('\n');
  const insert = empty ? block : `\n${block}`;
  const start = empty ? from : to;
  return { start, end: to, insert, select: at(start + insert.length) };
}

export const applyEdit = (text: string, { start, end, insert }: PlanEdit) =>
  text.slice(0, start) + insert + text.slice(end);
