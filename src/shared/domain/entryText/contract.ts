/**
 * A library entry as the lines a book prints. One registry of lines per
 * category serves the library editor, the guide's examples and agents over
 * MCP, so all three accept and refuse exactly the same writing.
 */
import type { LibrarySectionKey } from '../../schemas/campaignLibrary.ts';
import { canonicalLibraryKey } from '../libraryIdentity.ts';
import type { RuleFix, RuleNote, RuleRead } from '../ruleText.ts';
import type { Marker } from './clauses.ts';

export interface EntrySource {
  readonly id: string;
  readonly name: string;
  readonly abbreviation: string;
  readonly edition?: string | null | undefined;
}
/** What a line may refer to. Names come from the campaign library being written in. */
export interface EntryContext {
  readonly names: Readonly<Record<LibrarySectionKey, readonly string[]>>;
  readonly sources: readonly EntrySource[];
  /** Library authoring in a campaign that has turned off equipment ratings. */
  readonly enforceLegalityClass?: boolean;
  /**
   * The stored entries of a category, for lines that need more than a name.
   * Pass only rows the reader may see.
   */
  readonly entries: (section: LibrarySectionKey) => readonly EntryFields[];
}

/** An entry's create/update body, or a stored row, keyed by schema field. */
export type EntryFields = Readonly<Record<string, unknown>>;

export function entryLineEnabled(id: string, context: EntryContext): boolean {
  return id !== 'legalityClass' || context.enforceLegalityClass !== false;
}

/**
 * The entries with this name. Several may share it, one per edition: ask which
 * is meant, never take the first.
 */
export function entriesNamed(
  context: EntryContext,
  section: LibrarySectionKey,
  name: string,
): readonly EntryFields[] {
  const wanted = canonicalLibraryKey(name);
  return context
    .entries(section)
    .filter((entry) => canonicalLibraryKey(String(entry.name)) === wanted);
}

export interface EntryExample {
  readonly text: string;
  /** What the example says, in a short sentence for someone new to the wording. */
  readonly means: string;
}

/** A contradiction with another line, narrowed to the words that cause it. */
export interface Misfit {
  readonly message: string;
  readonly start?: number;
  readonly end?: number;
  readonly fixes?: readonly RuleFix[];
  /** Another line is still to be written, which is no mistake before Save. */
  readonly missing?: true;
}

/** Why a line is plain text; `listed` separates items that are each checked on their own. */
export interface Plain {
  readonly plain: string;
  readonly listed?: RegExp;
}

/**
 * One kind of line. `T` is the stored rule behind a single printed line.
 *
 * - `rules` finds the stored rules; no rules means the line is not written.
 * - `write` prints one rule, or returns null when no line can carry it exactly.
 * - `read` understands or refuses the text. `stored` is the rule this line was
 *   printed from and supplies whatever the text does not show.
 * - `fields` turns every rule of this kind back into schema fields; an empty
 *   list clears them. It is called only when the rules changed, or when a field
 *   named in `follows` did.
 */
export interface EntryLineOf<T> {
  readonly id: string;
  /** Printed before the text, and the label agents write: "Defaults". */
  readonly label: string;
  /** Schema fields this line owns. Every field of a category has exactly one owner. */
  readonly owns: readonly string[];
  /** Always present, with this text in a new entry: the entry is meaningless without it. */
  readonly required?: string;
  /** Several lines of this kind may be written, such as one per attack. */
  readonly repeats?: boolean;
  /**
   * The text may run over several rows, joined with "\n". A document indents
   * every row after the first.
   */
  readonly block?: boolean;
  /** Categories whose names are offered while typing. */
  readonly suggests?: readonly LibrarySectionKey[];
  readonly examples: readonly EntryExample[];
  /**
   * How the text divides into the clauses the app acts on, or why nothing in it
   * changes a character.
   */
  readonly marks: Marker<T> | Plain;
  readonly rules: (entry: EntryFields, context: EntryContext) => readonly T[];
  readonly write: (rule: T, context: EntryContext) => string | null;
  readonly read: (text: string, context: EntryContext, stored: T | undefined) => RuleRead<T>;
  readonly fields: (rules: readonly T[], entry: EntryFields) => EntryFields;
  /** Fields of earlier lines this rule builds on, as a variant builds on its race. */
  readonly follows?: readonly string[];
  /** Fields a new entry needs when this line is not written and the schema has no default. */
  readonly absent?: (entry: EntryFields) => EntryFields;
  /**
   * Why this rule contradicts the finished entry's other lines, or null when it
   * fits. Anything an untouched stored entry can contain fits; `stored` tells
   * an old oddity from a new one.
   */
  readonly check?: (
    rule: T,
    entry: EntryFields,
    text: string,
    stored: EntryFields | null,
  ) => string | Misfit | null;
  /** Finds the stored rule a rewritten line continues, such as the attack of the same name. */
  readonly continues?: (text: string, rules: readonly T[]) => T | undefined;
}
/** A line whose rule type is private to it. Build one with `entryLine`. */
export type EntryLine = EntryLineOf<unknown>;
export const entryLine = <T>(line: EntryLineOf<T>): EntryLine => line as unknown as EntryLine;

export interface WrittenLine {
  readonly text: string;
  /** Index of the stored rule this line was printed from; absent for a new line. */
  readonly from?: number | undefined;
}
/** Everything a person or agent writes for one entry. */
export interface EntryText {
  readonly name: string;
  readonly description: string;
  /** Line id to its written lines. A missing or empty list is an unwritten line. */
  readonly lines: Readonly<Record<string, readonly WrittenLine[]>>;
}
export interface EntryProblem extends RuleNote {
  /** `name`, `description`, or a line id. */
  readonly line: string;
  readonly label: string;
  readonly index: number;
  readonly missing?: true;
}
export type EntryRead =
  | { readonly ok: true; readonly body: Record<string, unknown> }
  | { readonly ok: false; readonly problems: readonly EntryProblem[] };
