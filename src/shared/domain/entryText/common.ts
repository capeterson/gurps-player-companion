/** Lines every category shares, and small helpers for writing new ones. */
import { type RuleFix, type RuleRead, similarNames } from '../ruleText.ts';
import { type Marker, type Part, byClause, cutAt, explain, what } from './clauses.ts';
import {
  type EntryContext,
  type EntryLine,
  type EntrySource,
  type Plain,
  entryLine,
} from './contract.ts';

export const understood = <T>(value: T): RuleRead<T> => ({ ok: true, value, links: [] });
/** Refuses a whole line, or the part of it from `start` to `end`. */
export const refused = (
  text: string,
  message: string,
  fixes: readonly RuleFix[] = [],
  start = 0,
  end = text.length,
  brief?: string,
): RuleRead<never> => ({
  ok: false,
  problem: { start, end, message, fixes, ...(brief ? { brief } : {}) },
});
/** Refuses the separator around an empty item: the one after it, or the one it ends the list with. */
export function extraSeparator(
  text: string,
  { start }: { readonly start: number },
  called = 'comma',
): RuleRead<never> {
  const next = start + text.slice(start).search(/\S|$/);
  const before = text.slice(0, start).search(/[,;][^,;]*$/);
  const at = /[,;]/.test(text[next] ?? '') ? next : Math.max(0, before);
  return refused(text, `Remove the extra ${called}.`, [], at, Math.min(at + 1, text.length));
}

/** Text as typed, with a book's typographic dashes made plain and a final full stop dropped. */
export const plainLine = (text: string) =>
  text
    .trim()
    .replace(/[−–‐‑]/g, '-')
    .replace(/\s+/g, ' ')
    .replace(/\s*\.$/, '');

/** "None" and the like, which mean an unwritten line and never a name of that kind. */
export const saysNothing = (text: string) =>
  /^(?:none|nothing|no|n\/?a|not applicable|[-—]+)$/i.test(plainLine(text));
export const LEAVE_OUT = 'Leave this line out when there is nothing to write.';

// ---------------------------------------------------------------- citation

interface Citation {
  readonly sourceId: string | null;
  readonly locator: string | null;
  /** The readable citation copied to sheets: built from book and page, or older free text. */
  readonly source: string | null;
}
/** The words that tell a book from others with its abbreviation: its edition, else its title. */
function telling(book: EntrySource, alike: readonly EntrySource[]): string | null {
  const same = (a: string, b: string | null | undefined) =>
    a.trim().toLowerCase() === b?.trim().toLowerCase();
  for (const words of [book.edition, book.name])
    if (
      words?.trim() &&
      !/[()]/.test(words) &&
      alike.filter((item) => same(words, item.edition) || same(words, item.name)).length === 1
    )
      return words.trim();
  return null;
}
/** "B", or "B (Fourth Edition Revised)" where several books here share the abbreviation. */
export function bookLabel(book: EntrySource, context: EntryContext): string | null {
  const alike = context.sources.filter(
    (item) => item.abbreviation.toLowerCase() === book.abbreviation.toLowerCase(),
  );
  if (alike.length === 1) return book.abbreviation;
  const words = telling(book, alike);
  return words ? `${book.abbreviation} (${words})` : null;
}
function citationText({ sourceId, locator, source }: Citation, context: EntryContext) {
  if (!sourceId) return locator ? null : source;
  const book = context.sources.find((item) => item.id === sourceId);
  const label = book ? bookLabel(book, context) : null;
  if (!label || !locator) return label;
  return /^\d/.test(locator) && !/[\d)]$/.test(label)
    ? `${label}${locator}`
    : `${label} ${locator}`;
}
export const citationLine: EntryLine = entryLine<Citation>({
  id: 'source',
  label: 'Source',
  owns: ['sourceId', 'sourceLocator', 'source'],
  examples: [
    { text: 'B223', means: 'Page 223 of the book abbreviated B.' },
    { text: 'MA65-67', means: 'A range of pages.' },
  ],
  marks: { plain: 'A citation. It tells editions apart but changes no number.' },
  rules: (entry) => {
    const citation = {
      sourceId: (entry.sourceId as string | null | undefined) ?? null,
      locator: (entry.sourceLocator as string | null | undefined) || null,
      source: (entry.source as string | null | undefined) || null,
    };
    return citation.sourceId || citation.locator || citation.source ? [citation] : [];
  },
  write: citationText,
  read: (text, context, stored) => {
    if (stored && citationText(stored, context) === text.trim()) return understood(stored);
    // Books also print "p. B208".
    const typed = text.trim().replace(/^pp?\.\s*(?=\p{L})/iu, '');
    const matches = context.sources.flatMap((book) =>
      [book.abbreviation, book.name].flatMap((title) => {
        const rest = typed.slice(title.length);
        return typed.toLowerCase().startsWith(title.toLowerCase()) &&
          /^(?:$|[\s:,\d(]|[-–]\s*\d|pp?\.?\s*\d)/i.test(rest)
          ? [{ book, rest, length: title.length }]
          : [];
      }),
    );
    const longest = Math.max(...matches.map(({ length }) => length));
    const named = matches.filter(
      ({ length, book }, index) =>
        length === longest &&
        matches.findIndex((other) => other.book === book && other.length === length) === index,
    );
    const edition = /^\s*\(([^()]+)\)/.exec(named[0]?.rest ?? '');
    const words = edition?.[1]?.trim().toLowerCase();
    const chosen = words
      ? named.filter(({ book }) =>
          [book.edition, book.name].some((item) => item?.trim().toLowerCase() === words),
        )
      : named;
    const only = chosen.length === 1 ? chosen[0] : undefined;
    if (only) {
      const locator =
        only.rest
          .slice(edition?.[0].length ?? 0)
          .replace(/^[\s:,]*(?:[-–]\s*(?=\d)|pp?\.\s*|pp?\s*(?=\d))?/i, '')
          .trim() || null;
      const citation = { sourceId: only.book.id, locator, source: null };
      // Sheets show at most 40 characters of a citation; a longer one is the book alone.
      const built = `${only.book.abbreviation}${/^\d/.test(locator ?? '') ? '' : ' '}${locator ?? ''}`;
      return understood({
        ...citation,
        source: (built.length > 40 ? only.book.abbreviation : built).trim(),
      });
    }
    if (named.length) {
      const length = longest + (edition?.[0].length ?? 0);
      return refused(
        text,
        `Several books here are abbreviated ${typed.slice(0, longest)}. Say which edition.`,
        named.flatMap(({ book }) => {
          const label = bookLabel(book, context);
          return label ? [{ label: book.edition || book.name, text: `${label} ` }] : [];
        }),
        text.indexOf(typed),
        text.indexOf(typed) + length,
      );
    }
    const word = /^[^\s\d]+/.exec(typed)?.[0] ?? typed;
    const abbreviations = context.sources.map((source) => source.abbreviation);
    return refused(
      text,
      `No book here is abbreviated ${word}. Add it under Sources first.`,
      similarNames(word, abbreviations).map((name) => ({ label: `Use ${name}`, text: name })),
      text.indexOf(word),
      text.indexOf(word) + word.length,
    );
  },
  fields: ([citation]) => ({
    sourceId: citation?.sourceId ?? null,
    sourceLocator: citation?.locator ?? null,
    source: citation?.source ?? null,
  }),
});

/** Marks the default version of a definition that several books print. */
export const editionLine: EntryLine = entryLine<true>({
  id: 'edition',
  label: 'Edition',
  owns: ['preferredEdition'],
  examples: [{ text: 'preferred', means: 'Offered first when several books define this.' }],
  marks: { plain: 'Only picks which book’s copy is offered first.' },
  rules: (entry) => (entry.preferredEdition === true ? [true] : []),
  write: () => 'preferred',
  read: (text) =>
    /^preferred$/i.test(plainLine(text)) ? understood(true) : refused(text, 'Write “preferred”.'),
  fields: (rules) => ({ preferredEdition: rules.length > 0 }),
});

// ------------------------------------------------------------------ access

interface Access {
  readonly restricted: boolean;
  readonly status: 'complete' | 'needs_review' | 'reference_only';
}
const ACCESS_WORDS = [
  ['hidden from players', { restricted: true }],
  ['needs review', { status: 'needs_review' }],
  ['reference only', { status: 'reference_only' }],
] as const;
/** Unwritten means players can see the entry and add it to characters. */
export const accessLine: EntryLine = entryLine<Access>({
  id: 'access',
  label: 'Access',
  owns: ['restricted', 'status', 'role'],
  examples: [
    { text: 'hidden from players', means: 'Only the campaign owner sees it.' },
    { text: 'needs review', means: 'Players can read it, but nobody can add it yet.' },
    { text: 'reference only', means: 'For reading. It is never added to a character.' },
  ],
  marks: { plain: 'Set from a labelled button, not printed as a phrase.' },
  rules: (entry) => {
    const status =
      entry.role === 'example' || entry.role === 'reference'
        ? 'reference_only'
        : ((entry.status as Access['status'] | undefined) ?? 'complete');
    const restricted = entry.restricted === true;
    return restricted || status !== 'complete' ? [{ restricted, status }] : [];
  },
  write: ({ restricted, status }) =>
    ACCESS_WORDS.filter(([, part]) => ('restricted' in part ? restricted : part.status === status))
      .map(([words]) => words)
      .join(', '),
  read: (text) => {
    const access = { restricted: false, status: 'complete' as Access['status'] };
    for (const part of plainLine(text)
      .toLowerCase()
      .split(/\s*[,;]\s*|\s+and\s+/)) {
      const found = ACCESS_WORDS.find(([words]) => words === part);
      if (!found || ('status' in found[1] && access.status !== 'complete'))
        return refused(
          text,
          'Write “hidden from players”, and either “needs review” or “reference only”.',
        );
      Object.assign(access, found[1]);
    }
    return understood(access);
  },
  fields: ([access], entry) => {
    const status = access?.status ?? 'complete';
    const adoptable = entry.role === 'definition' || entry.role === 'template';
    return {
      restricted: access?.restricted ?? false,
      status,
      // An example or reference role stays with a reference; anything else needs a usable role.
      role: status === 'reference_only' || adoptable ? (entry.role ?? 'definition') : 'definition',
    };
  },
});

// ------------------------------------------------------------- word lists

/** A comma-separated list of names or tags stored as an array of strings. */
export const listLine = (options: {
  id: string;
  label: string;
  field: string;
  examples: EntryLine['examples'];
  marks: Marker<readonly string[]> | Plain;
  suggests?: EntryLine['suggests'];
}): EntryLine =>
  entryLine<readonly string[]>({
    id: options.id,
    label: options.label,
    owns: [options.field],
    examples: options.examples,
    marks: options.marks,
    ...(options.suggests ? { suggests: options.suggests } : {}),
    rules: (entry) => {
      const list = (entry[options.field] as readonly string[] | undefined) ?? [];
      return list.length ? [list] : [];
    },
    write: (list) =>
      list.some((item) => /[,;"\n]/.test(item) || item !== item.trim()) ||
      saysNothing(list.join(', '))
        ? null
        : list.join(', '),
    read: (text) => {
      const list = text
        .trim()
        .replace(/\s*\.$/, '')
        .split(/\s*[,;]\s*/);
      if (saysNothing(text)) return refused(text, LEAVE_OUT);
      if (list.some((item) => !item)) return refused(text, 'Remove the extra comma.');
      return understood(list);
    },
    fields: ([list]) => ({ [options.field]: list ? [...list] : [] }),
  });
/** Each listed word, and the entries here whose rules name it. */
export const markListed = (
  caption: string,
  namedBy: (listed: string, context: EntryContext) => Extract<Part, { is: 'what' }>['items'],
): Marker<readonly string[]> =>
  byClause(
    ({ text }) => cutAt(text, /[,;]/),
    (list, { context }) =>
      explain(
        list.map((item) => {
          const users = namedBy(item, context);
          return [
            what(item, caption),
            ...(users.length ? [{ is: 'what' as const, items: users, caption: 'used by' }] : []),
          ];
        }),
      ),
  );
const tags = {
  id: 'tags',
  label: 'Tags',
  field: 'tags',
  examples: [{ text: 'exotic, mental', means: 'Words that rules and searches can match.' }],
};
export const tagsLine = listLine({
  ...tags,
  marks: { plain: 'Searched and used as headings. No rule names a tag of this category.' },
});
/** Tags of a trait or skill, which modifiers and defaults can name. */
export const ruleTagsLine = (namedBy: Parameters<typeof markListed>[1]): EntryLine =>
  listLine({ ...tags, marks: markListed('tag', namedBy) });

/** Closes every category except sourcebooks. */
export const publicationLines: readonly EntryLine[] = [citationLine, editionLine, accessLine];
