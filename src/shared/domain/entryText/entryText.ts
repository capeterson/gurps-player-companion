import type { z } from 'zod';
import type { LibrarySectionKey } from '../../schemas/campaignLibrary.ts';
import { sameRule } from '../ruleText.ts';
import type {
  EntryContext,
  EntryFields,
  EntryLine,
  EntryProblem,
  EntryRead,
  EntryText,
  WrittenLine,
} from './contract.ts';
import { ENTRY_LINES, ENTRY_SCHEMAS } from './sections.ts';

const shapeOf = (section: LibrarySectionKey): readonly string[] =>
  Object.keys((ENTRY_SCHEMAS[section] as unknown as z.ZodObject).shape);

/** `description`, except for sourcebooks, whose prose is stored as notes. */
export const proseField = (section: LibrarySectionKey) =>
  section === 'sources' ? 'notes' : 'description';

export interface PrintedEntry {
  readonly text: EntryText;
  /** Lines holding a rule no text can carry. They are kept as stored and edited as YAML. */
  readonly unwritable: readonly string[];
}

/** Prints a stored entry; without one, a new entry's required lines. */
export function writeEntry(
  section: LibrarySectionKey,
  entry: EntryFields | null,
  context: EntryContext,
): PrintedEntry {
  const lines: Record<string, WrittenLine[]> = {};
  const unwritable: string[] = [];
  for (const line of ENTRY_LINES[section]) {
    if (!entry) {
      if (line.required !== undefined) lines[line.id] = [{ text: line.required }];
      continue;
    }
    const rules = line.rules(entry, context);
    const texts = rules.map((rule) => line.write(rule, context));
    if (texts.some((text) => text === null)) unwritable.push(line.id);
    else if (texts.length)
      lines[line.id] = texts.map((text, from) => ({ text: text as string, from }));
  }
  return {
    text: {
      name: typeof entry?.name === 'string' ? entry.name : '',
      description: String(entry?.[proseField(section)] ?? ''),
      lines,
    },
    unwritable,
  };
}

/**
 * Reads a whole entry over what is stored. Lines that still say what is stored
 * change nothing, so an entry's hidden details and untouched fields survive;
 * every problem is reported, and nothing is returned until there are none.
 */
export function readEntry(
  section: LibrarySectionKey,
  written: EntryText,
  context: EntryContext,
  stored: EntryFields | null = null,
): EntryRead {
  const problems: EntryProblem[] = [];
  const keys = new Set(shapeOf(section));
  const body: Record<string, unknown> = Object.fromEntries(
    Object.entries(stored ?? {}).filter(([key, value]) => keys.has(key) && value !== undefined),
  );
  const problem = (line: string, label: string, message: string, length: number) =>
    problems.push({ line, label, index: 0, start: 0, end: length, message, fixes: [] });

  const name = written.name.trim();
  if (!name) problem('name', 'Name', 'Enter a name.', 0);
  body.name = name;
  const prose = proseField(section);
  if (written.description !== String(stored?.[prose] ?? ''))
    body[prose] = written.description.trim() ? written.description : null;

  const known = new Set(ENTRY_LINES[section].map((line) => line.id));
  for (const id of Object.keys(written.lines))
    if (!known.has(id)) problem(id, id, `This kind of entry has no “${id}” line.`, 0);

  for (const line of ENTRY_LINES[section]) {
    const before = stored ? line.rules(stored, context) : [];
    const given = (written.lines[line.id] ?? []).filter((item) => item.text.trim());
    // A rule no line can carry stays as stored until a line is written in its place.
    if (!given.length && before.some((rule) => line.write(rule, context) === null)) continue;
    if (!given.length && line.required !== undefined) {
      problem(line.id, line.label, `Write the ${line.label.toLowerCase()}.`, 0);
      continue;
    }
    if (given.length > 1 && !line.repeats) {
      problem(line.id, line.label, `Write one ${line.label} line.`, 0);
      continue;
    }
    const rules: unknown[] = [];
    given.forEach((item, index) => {
      const read = line.read(
        item.text,
        context,
        item.from === undefined ? undefined : before[item.from],
      );
      if (read.ok) rules.push(read.value);
      else problems.push({ ...read.problem, line: line.id, label: line.label, index });
    });
    if (rules.length === given.length && (!stored || !sameRule(rules, before)))
      Object.assign(body, rules.length || stored ? line.fields(rules, body) : {});
  }
  if (problems.length) return { ok: false, problems };

  const checked = ENTRY_SCHEMAS[section].safeParse(body);
  if (checked.success) return { ok: true, body: checked.data as Record<string, unknown> };
  for (const issue of checked.error.issues) {
    const field = String(issue.path[0] ?? '');
    const owner = ENTRY_LINES[section].find((line) => line.owns.includes(field));
    problem(
      owner?.id ?? (field === prose ? 'description' : 'name'),
      owner?.label ?? (field === prose ? 'Description' : 'Name'),
      issue.message,
      0,
    );
  }
  return { ok: false, problems };
}

// -------------------------------------------------- the entry as one document

/** The entry as plain text: a line per rule, a blank line, then the description. */
export function writeEntryDocument(
  section: LibrarySectionKey,
  entry: EntryFields,
  context: EntryContext,
): { readonly text: string; readonly unwritable: readonly string[] } {
  const { text, unwritable } = writeEntry(section, entry, context);
  const lines = [`Name: ${text.name}`];
  for (const line of ENTRY_LINES[section])
    for (const item of text.lines[line.id] ?? []) lines.push(`${line.label}: ${item.text}`);
  return {
    text: [...lines, ...(text.description ? ['', text.description] : [])].join('\n'),
    unwritable,
  };
}

export interface DocumentProblem extends EntryProblem {
  /** 1-based line of the document; 0 when a needed line is missing. */
  readonly documentLine: number;
}

/** Pairs a rewritten line with the stored rule it continues, so its hidden details survive. */
function pair(
  line: EntryLine,
  text: string,
  rules: readonly unknown[],
  used: Set<number>,
  context: EntryContext,
): number | undefined {
  const free = rules.map((_, index) => index).filter((index) => !used.has(index));
  const same = free.find((index) => line.write(rules[index], context) === text);
  const next = line.continues?.(
    text,
    free.map((index) => rules[index]),
  );
  const found =
    same ??
    (next === undefined ? undefined : free.find((index) => rules[index] === next)) ??
    (line.repeats ? undefined : free[0]);
  if (found !== undefined) used.add(found);
  return found;
}

/** Reads the document form. Labels are matched without regard to case. */
export function readEntryDocument(
  section: LibrarySectionKey,
  document: string,
  context: EntryContext,
  stored: EntryFields | null = null,
):
  | { readonly ok: true; readonly body: Record<string, unknown> }
  | { readonly ok: false; readonly problems: readonly DocumentProblem[] } {
  const rows = document.replace(/\r\n?/g, '\n').split('\n');
  const blank = rows.findIndex((row, index) => index > 0 && !row.trim());
  const head = blank < 0 ? rows : rows.slice(0, blank);
  const lines: Record<string, WrittenLine[]> = {};
  const at = new Map<string, number>();
  const problems: DocumentProblem[] = [];
  const used = new Map<string, Set<number>>();
  const labels = new Map(ENTRY_LINES[section].map((line) => [line.label.toLowerCase(), line]));
  let name = '';
  head.forEach((row, index) => {
    if (!row.trim()) return;
    const found = /^\s*([^:]+?)\s*:\s*(.*?)\s*$/.exec(row);
    const label = found?.[1] ?? '';
    const text = found?.[2] ?? '';
    if (label.toLowerCase() === 'name') {
      name = text;
      at.set('name', index + 1);
      return;
    }
    const line = labels.get(label.toLowerCase());
    if (!line) {
      problems.push({
        line: '',
        label,
        index: 0,
        documentLine: index + 1,
        start: 0,
        end: row.length,
        message: `Start this line with one of: Name, ${[...labels.values()].map((item) => item.label).join(', ')}. The description follows a blank line.`,
        fixes: [],
      });
      return;
    }
    const written = lines[line.id] ?? [];
    lines[line.id] = written;
    at.set(`${line.id}.${written.length}`, index + 1);
    const taken = used.get(line.id) ?? new Set<number>();
    used.set(line.id, taken);
    const from = stored ? pair(line, text, line.rules(stored, context), taken, context) : undefined;
    written.push(from === undefined ? { text } : { text, from });
  });
  const read = readEntry(
    section,
    {
      name,
      description:
        blank < 0
          ? ''
          : rows
              .slice(blank + 1)
              .join('\n')
              .trim(),
      lines,
    },
    context,
    stored,
  );
  if (!read.ok)
    for (const item of read.problems)
      problems.push({
        ...item,
        documentLine: at.get(item.line === 'name' ? 'name' : `${item.line}.${item.index}`) ?? 0,
      });
  if (problems.length) return { ok: false, problems };
  return read as { ok: true; body: Record<string, unknown> };
}
