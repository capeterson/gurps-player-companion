/** Notes printed as the closing sentences of a line: "Swing: sw+1 cut, reach 1. Needs room." */
import type { RuleRead } from '../ruleText.ts';
import { refused } from './common.ts';
import { QUOTED, printable, quoted, unquoted } from './exactLine.ts';

export interface Noted<T> {
  readonly value: T;
  readonly notes: string | null;
}
const NOTES_MAX = 2000;
/** Full stops tried as the end of the rule; each try reads the whole head again. */
const STOPS_MAX = 8;
const WHOLE_QUOTE = new RegExp(`^${QUOTED}$`);

/** The line alone, or followed by its notes; quoted when they read like part of the rule. */
export function notedForms(head: string, notes: string | null | undefined): readonly string[] {
  if (!notes?.trim()) return [head];
  if (!printable(notes)) return [];
  return [`${head}. ${notes}`, `${head}. ${quoted(notes)}`];
}

/**
 * Reads a rule alone, or the shortest one that notes follow. `isRule` finds notes that open like more of the rule, so a
 * full stop typed for a comma is never kept as a note.
 */
export function readNoted<T>(
  text: string,
  readRule: (head: string) => RuleRead<T>,
  isRule: (opening: string) => boolean,
): RuleRead<Noted<T>> {
  const whole = readRule(text);
  if (whole.ok) return { ...whole, value: { value: whole.value, notes: null } };
  let first: RuleRead<T> | undefined;
  let misread: RuleRead<never> | undefined;
  let tried = 0;
  for (const stop of text.matchAll(new RegExp(`${QUOTED}|\\.\\s+(?=\\S)`, 'g'))) {
    if (!stop[0].startsWith('.')) continue;
    tried += 1;
    if (tried > STOPS_MAX) break;
    const head = readRule(text.slice(0, stop.index));
    first ??= head;
    if (!head.ok) continue;
    const start = stop.index + stop[0].length;
    const typed = text.slice(start).trim();
    const literal = WHOLE_QUOTE.test(typed);
    if (!literal && isRule(typed.split(/[,;]|\.(?:\s|$)/)[0] ?? '')) {
      misread ??= refused(
        text,
        'Separate the parts of the rule with commas. Notes come last.',
        [{ label: 'Use a comma', text: ', ' }],
        stop.index,
        start,
      );
      continue;
    }
    const notes = literal ? unquoted(typed.slice(1, -1)) : typed;
    if (notes.length > NOTES_MAX)
      return refused(text, 'Keep notes to 2,000 characters.', [], start + NOTES_MAX);
    return { ...head, value: { value: head.value, notes } };
  }
  return misread ?? (first && !first.ok ? first : whole);
}

/** Notes for the stored rule: what was written, or its own blank value when nothing was. */
export const keptNotes = (
  notes: string | null,
  stored: { readonly notes?: string | null | undefined } | undefined,
): { notes?: string | null } => {
  if (notes !== null) return { notes };
  const blank = stored?.notes;
  return blank === undefined || blank?.trim() ? {} : { notes: blank };
};
