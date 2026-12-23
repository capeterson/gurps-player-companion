import type { LibrarySectionKey } from '../../schemas/campaignLibrary.ts';
import { type Clause, byClause, cutAt, withProblem } from './clauses.ts';
import type { EntryContext, EntryFields, EntryLine } from './contract.ts';
import { unreadable } from './entryText.ts';

/** Where a line is being marked. */
export interface MarkPlace {
  readonly context: EntryContext;
  readonly section: LibrarySectionKey;
  readonly entry: EntryFields;
}

/**
 * The clauses of a line that the app acts on or could not understand, in order.
 * Everything between them is plain text. A line has a problem here exactly when
 * `read` refuses it.
 */
export function markLine(
  line: EntryLine,
  text: string,
  { context, section, entry }: MarkPlace,
  stored?: unknown,
): readonly Clause[] {
  if (!text.trim()) return [];
  const costly = unreadable(text);
  if (costly) return withProblem(text, [], costly);
  const read = (part: string) => line.read(part, context, stored);
  const whole = read(text);
  const { marks } = line;
  const written = { text, context, section, entry, stored, read, whole };
  let found: readonly Clause[] = [];
  if (typeof marks === 'function') found = marks(written);
  else if (!whole.ok && marks.listed) {
    const { listed } = marks;
    found = byClause(
      () => cutAt(text, listed),
      () => null,
    )(written);
  }
  const clauses =
    whole.ok || found.some(({ problem }) => problem)
      ? found
      : withProblem(text, found, whole.problem);
  return clauses.filter(({ problem, breakdown }) => problem || breakdown);
}
