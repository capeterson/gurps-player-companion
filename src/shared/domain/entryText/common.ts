/** Lines every category shares, and small helpers for writing new ones. */
import { type RuleFix, type RuleRead, similarNames } from '../ruleText.ts';
import { type EntryContext, type EntryLine, entryLine } from './contract.ts';

export const understood = <T>(value: T): RuleRead<T> => ({ ok: true, value, links: [] });
/** Refuses a whole line, or the part of it from `start` to `end`. */
export const refused = (
  text: string,
  message: string,
  fixes: readonly RuleFix[] = [],
  start = 0,
  end = text.length,
): RuleRead<never> => ({ ok: false, problem: { start, end, message, fixes } });

/** Text as typed, with a book's typographic dashes made plain and a final full stop dropped. */
export const plainLine = (text: string) =>
  text
    .trim()
    .replace(/[−–‐‑]/g, '-')
    .replace(/\s+/g, ' ')
    .replace(/\s*\.$/, '');

// ---------------------------------------------------------------- citation

interface Citation {
  readonly sourceId: string | null;
  readonly locator: string | null;
  /** The readable citation copied to sheets: built from book and page, or older free text. */
  readonly source: string | null;
}
function citationText({ sourceId, locator, source }: Citation, context: EntryContext) {
  if (!sourceId) return locator ? null : source;
  const book = context.sources.find((item) => item.id === sourceId);
  if (!book) return null;
  if (!locator) return book.abbreviation;
  return /^\d/.test(locator) && !/\d$/.test(book.abbreviation)
    ? `${book.abbreviation}${locator}`
    : `${book.abbreviation} ${locator}`;
}
export const citationLine: EntryLine = entryLine<Citation>({
  id: 'source',
  label: 'Source',
  owns: ['sourceId', 'sourceLocator', 'source'],
  examples: [
    { text: 'B223', means: 'Page 223 of the book abbreviated B.' },
    { text: 'MA65-67', means: 'A range of pages.' },
  ],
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
    const typed = text.trim();
    if (stored && citationText(stored, context) === typed) return understood(stored);
    const books = [...context.sources].sort(
      (a, b) => b.abbreviation.length - a.abbreviation.length,
    );
    for (const book of books) {
      const rest = typed.slice(book.abbreviation.length);
      if (
        typed.toLowerCase().startsWith(book.abbreviation.toLowerCase()) &&
        /^(?:$|[\s:,\d]|[-–]\s*\d|pp?\.?\s*\d)/i.test(rest)
      ) {
        const locator =
          rest.replace(/^[\s:,]*(?:[-–]\s*(?=\d)|pp?\.\s*|pp?\s*(?=\d))?/i, '').trim() || null;
        const citation = { sourceId: book.id, locator, source: null };
        // Sheets show at most 40 characters of a citation; a longer one is the book alone.
        const built = citationText(citation, context) ?? '';
        return understood({ ...citation, source: built.length > 40 ? book.abbreviation : built });
      }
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
  suggests?: EntryLine['suggests'];
}): EntryLine =>
  entryLine<readonly string[]>({
    id: options.id,
    label: options.label,
    owns: [options.field],
    examples: options.examples,
    ...(options.suggests ? { suggests: options.suggests } : {}),
    rules: (entry) => {
      const list = (entry[options.field] as readonly string[] | undefined) ?? [];
      return list.length ? [list] : [];
    },
    write: (list) =>
      list.some((item) => /[,;"\n]/.test(item) || item !== item.trim()) ? null : list.join(', '),
    read: (text) => {
      const list = text
        .trim()
        .replace(/\s*\.$/, '')
        .split(/\s*[,;]\s*/);
      if (list.some((item) => !item)) return refused(text, 'Remove the extra comma.');
      return understood(list);
    },
    fields: ([list]) => ({ [options.field]: list ? [...list] : [] }),
  });
export const tagsLine = listLine({
  id: 'tags',
  label: 'Tags',
  field: 'tags',
  examples: [{ text: 'exotic, mental', means: 'Words that rules and searches can match.' }],
});

/** Closes every category except sourcebooks. */
export const publicationLines: readonly EntryLine[] = [citationLine, editionLine, accessLine];
