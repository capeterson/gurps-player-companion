/** Naming a library definition, with the book that tells editions apart. */
import { canonicalLibraryKey } from '../../libraryIdentity.ts';
import { type RuleFix, similarNames } from '../../ruleText.ts';
import { citationLine } from '../common.ts';
import { type EntryContext, type EntryFields, entriesNamed } from '../contract.ts';
import { insideQuotes } from '../words.ts';

export type Kind = 'trait' | 'culture' | 'language' | 'skill' | 'spell' | 'modifier';
export interface Reference {
  readonly key: string;
  readonly sourceId: string | null;
}
export interface Found {
  readonly entry: EntryFields;
  readonly ref: Reference;
  readonly name: string;
}
/** A refusal of the part of a row from `start` to `end`. */
export interface Refusal {
  readonly message: string;
  readonly start: number;
  readonly end: number;
  readonly fixes: readonly RuleFix[];
}
export class Refused extends Error {
  constructor(readonly refusal: Refusal) {
    super(refusal.message);
  }
}
export function refuse(
  message: string,
  start: number,
  end: number,
  fixes: readonly RuleFix[] = [],
): never {
  throw new Refused({ message, start, end, fixes });
}

export const sectionOf = (kind: Kind) =>
  kind === 'skill'
    ? 'skills'
    : kind === 'spell'
      ? 'spells'
      : kind === 'language'
        ? 'languages'
        : kind === 'modifier'
          ? 'modifiers'
          : 'traits';

const fits = (kind: Kind, entry: EntryFields) =>
  kind === 'culture'
    ? entry.kind === 'cultural_familiarity'
    : kind === 'trait'
      ? entry.kind !== 'cultural_familiarity' && entry.kind !== 'language'
      : true;

export const refOf = (entry: EntryFields): Reference => ({
  key: canonicalLibraryKey(String(entry.key || entry.name)),
  sourceId: (entry.sourceId as string | null | undefined) ?? null,
});
export const candidates = (kind: Kind, name: string, context: EntryContext) =>
  entriesNamed(context, sectionOf(kind), name).filter((entry) => fits(kind, entry));

/** The one entry a reference points at, or null when none or several do. */
export function entryOf(kind: Kind, ref: Reference, context: EntryContext): EntryFields | null {
  const wanted = canonicalLibraryKey(ref.key);
  const found = context
    .entries(sectionOf(kind))
    .filter(
      (entry) =>
        fits(kind, entry) && refOf(entry).sourceId === ref.sourceId && refOf(entry).key === wanted,
    );
  return found.length === 1 ? (found[0] as EntryFields) : null;
}

/** "[HC8]", "[unsourced]", or nothing for an entry without a book. Null when a book has no name. */
export function citation(entry: EntryFields, context: EntryContext): string | null {
  const sourceId = (entry.sourceId as string | null | undefined) ?? null;
  if (!sourceId) return '';
  const text = citationLine.write(
    { sourceId, locator: (entry.sourceLocator as string | null) || null, source: null },
    context,
  );
  const bookOnly = text ?? citationLine.write({ sourceId, locator: null, source: null }, context);
  return bookOnly && !bookOnly.includes(']') ? `[${bookOnly}]` : null;
}

export interface Book {
  readonly sourceId: string | null;
  readonly locator: string | null;
}
/** Reads what stands between square brackets, or after "from". */
export function readBook(text: string, at: number, context: EntryContext): Book {
  if (/^(?:unsourced|no book)$/i.test(text.trim())) return { sourceId: null, locator: null };
  const read = citationLine.read(text, context, undefined);
  if (!read.ok)
    refuse(
      read.problem.message,
      at + read.problem.start,
      at + read.problem.end,
      read.problem.fixes,
    );
  return read.value as Book;
}

/** The name as written: bare, or quoted when its own marks would cut the row. */
export const writtenName = (name: string, force = false) =>
  force || /[,;:"[\]{}—]|\s--\s|^\s|\s$/.test(name) ? JSON.stringify(name) : name;

export interface NameAt {
  readonly name: string;
  readonly start: number;
  readonly end: number;
}
export const unquotedName = (text: string) => insideQuotes(text) ?? text;

/** Finds the definition a name and book mean; never picks an edition. */
export function resolve(
  kind: Kind,
  at: NameAt,
  book: Book | null,
  context: EntryContext,
  /** The whole written head and how to rewrite it with a citation. */
  head: {
    readonly start: number;
    readonly end: number;
    readonly withCite: (cite: string) => string;
  },
): Found {
  const noun = kind === 'culture' ? 'culture' : kind;
  const named = candidates(kind, at.name, context);
  if (!named.length) {
    const near = similarNames(at.name, context.names[sectionOf(kind)] ?? []);
    refuse(
      `No ${noun} here is named ${at.name}. Add it to the library first.`,
      at.start,
      at.end,
      near.map((name) => ({ label: `Use ${name}`, text: writtenName(name) })),
    );
  }
  let found = named;
  if (book) {
    found = named.filter((entry) => refOf(entry).sourceId === book.sourceId);
    if (!found.length)
      return ambiguous(at.name, named, head, context, 'That book has no such entry.');
    if (book.locator) {
      const paged = found.filter((entry) => entry.sourceLocator === book.locator);
      if (paged.length) found = paged;
      else if (found.every((entry) => entry.sourceLocator))
        return ambiguous(at.name, found, head, context, `It is not on page ${book.locator}.`);
    }
  }
  if (found.length > 1)
    return ambiguous(at.name, found, head, context, 'Which book? Choose an edition.');
  const entry = found[0] as EntryFields;
  return { entry, ref: refOf(entry), name: String(entry.name) };
}

function ambiguous(
  name: string,
  entries: readonly EntryFields[],
  head: {
    readonly start: number;
    readonly end: number;
    readonly withCite: (cite: string) => string;
  },
  context: EntryContext,
  message: string,
): never {
  const fixes = entries.flatMap((entry) => {
    const cite = refOf(entry).sourceId ? citation(entry, context) : '[unsourced]';
    return cite ? [{ label: `${name} ${cite}`, text: head.withCite(cite) }] : [];
  });
  return refuse(message, head.start, head.end, fixes);
}
