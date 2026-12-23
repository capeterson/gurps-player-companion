import { sameRule } from '../ruleText.ts';
import { type Marker, amount, explain, oneClause } from './clauses.ts';
import { LEAVE_OUT, refused, saysNothing, understood } from './common.ts';
import {
  type EntryContext,
  type EntryLine,
  type EntryLineOf,
  type Plain,
  entryLine,
} from './contract.ts';

const fold = (text: string) => text.trim().replace(/\s+/g, ' ').toLowerCase();
export const sameName = (a: string, b: string) => fold(a) === fold(b);
export const quoted = (text: string) => `"${text.replace(/[\\"]/g, '\\$&')}"`;
export const unquoted = (text: string) => text.replace(/\\(.)/g, '$1');
export const QUOTED = '"(?:[^"\\\\]|\\\\.)*"';

/** The rule without its unrecorded parts, which older data stores as null. */
export function recorded(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(recorded);
  if (!value || typeof value !== 'object') return value;
  return Object.fromEntries(
    Object.entries(value)
      .filter(([, item]) => item !== null && item !== undefined)
      .map(([key, item]) => [key, recorded(item)]),
  );
}

/** Whether a document can carry the text: no blank rows, and no spaces a row would lose. */
export const printable = (text: string) => !/\r|\n\s*\n|\n\s*$|[^\S\n]\n|^[^\n]*\n\s/.test(text);

interface ExactLine<T> extends Omit<EntryLineOf<T>, 'write'> {
  /** Ways to print the rule, best first. The first that reads back unchanged is used. */
  readonly forms: (rule: T, context: EntryContext) => readonly string[];
  /** What the text says of a rule, for comparing. Leaves out what a line does not show. */
  readonly shown?: (rule: T) => unknown;
  /** Reads the printed form over the rule itself, when a new line would be held to more. */
  readonly overStored?: boolean;
}
/**
 * A line that is printed only in a form that reads back as the same rule, and
 * hands back the stored rule itself while its text is unchanged.
 */
export function exactLine<T>({
  forms,
  shown = (rule) => rule,
  overStored = false,
  ...line
}: ExactLine<T>): EntryLine {
  const write = (rule: T, context: EntryContext): string | null =>
    forms(rule, context).find((text) => {
      const back = line.read(text, context, overStored ? rule : undefined);
      return back.ok && sameRule(recorded(shown(back.value)), recorded(shown(rule)));
    }) ?? null;
  return entryLine<T>({
    ...line,
    write,
    read: (text, context, stored) =>
      stored !== undefined && write(stored, context) === text
        ? understood(stored)
        : line.read(text, context, stored),
  });
}

/** A short passage kept as written, such as a casting time. */
export const proseLine = (options: {
  id: string;
  label: string;
  field: string;
  max: number;
  /** The text is a name others match, so "none" would be one. */
  isName?: true;
  examples: EntryLine['examples'];
  marks: Marker<string> | Plain;
}): EntryLine =>
  exactLine<string>({
    id: options.id,
    label: options.label,
    owns: [options.field],
    block: true,
    examples: options.examples,
    marks: options.marks,
    rules: (entry) => {
      const text = entry[options.field];
      return typeof text === 'string' && text.trim() ? [text] : [];
    },
    forms: (text) => (printable(text.trim()) ? [text.trim()] : []),
    shown: (text) => text.trim(),
    read: (text) =>
      options.isName && saysNothing(text) ? refused(text, LEAVE_OUT) : readProse(text, options.max),
    fields: ([text]) => ({ [options.field]: text ?? null }),
  });
export const readProse = (text: string, max: number) =>
  text.trim().length > max
    ? refused(text, `Keep this to ${max.toLocaleString('en-US')} characters.`, [], max)
    : understood(text.trim());

/** One word chosen from a short list, by its name or its stored code. */
export const choiceLine = <T extends string>(options: {
  id: string;
  label: string;
  field: string;
  required: string;
  choices: readonly (readonly [T, string])[];
  examples: EntryLine['examples'];
  /** What the choice settles, in a word. */
  caption: string;
}): EntryLine =>
  exactLine<T>({
    id: options.id,
    label: options.label,
    owns: [options.field],
    required: options.required,
    examples: options.examples,
    marks: oneClause((value) =>
      explain([
        [amount(options.choices.find(([choice]) => choice === value)?.[1] ?? '', options.caption)],
      ]),
    ),
    rules: (entry) => [entry[options.field] as T],
    forms: (value) =>
      options.choices.filter(([choice]) => choice === value).map(([, words]) => words),
    read: (text) => {
      const typed = text.replace(/[\s.]+$/, '');
      const found = options.choices.find(
        ([value, words]) => sameName(value, typed) || sameName(words, typed),
      );
      return found
        ? understood(found[0])
        : refused(text, `Write ${options.choices.map(([, words]) => `“${words}”`).join(' or ')}.`);
    },
    fields: ([value]) => ({ [options.field]: value }),
  });
