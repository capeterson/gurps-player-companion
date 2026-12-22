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
  /** Lines with a rule no text can carry. That rule is kept as stored and edited as YAML. */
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
    if (texts.includes(null)) unwritable.push(line.id);
    const written = texts.flatMap((text, from) => (text === null ? [] : [{ text, from }]));
    if (written.length) lines[line.id] = written;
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

  const readings = new Map<EntryLine, readonly unknown[]>();
  for (const line of ENTRY_LINES[section]) {
    const before = stored ? line.rules(stored, context) : [];
    const given = (written.lines[line.id] ?? []).filter((item) => item.text.trim());
    const followed = Boolean(
      stored && line.follows?.some((field) => !sameRule(stored[field], body[field])),
    );
    // A rule no line can carry stays as stored until a line is written in its place.
    if (
      !given.length &&
      !line.repeats &&
      before.some((rule) => line.write(rule, context) === null)
    ) {
      if (followed) Object.assign(body, line.fields(before, body));
      continue;
    }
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
    readings.set(line, rules);
    const all = [...rules];
    // Beside other lines of its kind, a rule no line can carry keeps its place.
    if (line.repeats)
      before.forEach((rule, index) => {
        if (line.write(rule, context) === null) all.splice(Math.min(index, all.length), 0, rule);
      });
    if (rules.length === given.length && (!stored || followed || !sameRule(all, before)))
      Object.assign(
        body,
        all.length || stored ? line.fields(all, body) : (line.absent?.(body) ?? {}),
      );
  }
  if (!problems.length)
    for (const [line, rules] of readings)
      rules.forEach((rule, index) => {
        const given = (written.lines[line.id] ?? []).filter((item) => item.text.trim());
        const text = given[index]?.text ?? '';
        const found = line.check?.(rule, body, text);
        if (found)
          problems.push({
            start: 0,
            end: text.length,
            fixes: [],
            ...(typeof found === 'string' ? { message: found } : found),
            line: line.id,
            label: line.label,
            index,
          });
      });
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

/**
 * The entry as plain text: a line per rule, a blank line, then the description.
 * The second and later rows of one line are indented.
 */
export function writeEntryDocument(
  section: LibrarySectionKey,
  entry: EntryFields,
  context: EntryContext,
): { readonly text: string; readonly unwritable: readonly string[] } {
  const { text, unwritable } = writeEntry(section, entry, context);
  const lines = [`Name: ${text.name}`];
  for (const line of ENTRY_LINES[section])
    for (const item of text.lines[line.id] ?? [])
      lines.push(`${line.label}: ${item.text.replaceAll('\n', '\n  ')}`);
  return {
    text: [...lines, ...(text.description ? ['', text.description] : [])].join('\n'),
    unwritable,
  };
}

export interface DocumentProblem extends EntryProblem {
  /** 1-based row of the document; 0 when a needed line is missing. The range is within that row's text. */
  readonly documentLine: number;
}

/** Pairs written lines with the stored rules they continue, so hidden details survive. */
function pair(
  line: EntryLine,
  texts: readonly string[],
  rules: readonly unknown[],
  context: EntryContext,
): WrittenLine[] {
  const free = new Map(rules.map((rule, index) => [index, rule]));
  const take = (index: number | undefined) => {
    if (index !== undefined) free.delete(index);
    return index;
  };
  const printed = rules.map((rule) => line.write(rule, context));
  // Unchanged lines first, so that a new line cannot claim a rule still written below it.
  const same = texts.map((text) => take([...free.keys()].find((index) => printed[index] === text)));
  return texts.map((text, at) => {
    const next = line.continues?.(text, [...free.values()]);
    const from =
      same[at] ??
      take(
        next === undefined
          ? line.repeats
            ? undefined
            : free.keys().next().value
          : [...free].find(([, rule]) => rule === next)?.[0],
      );
    return from === undefined ? { text } : { text, from };
  });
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
  const labels = new Map(ENTRY_LINES[section].map((line) => [line.label.toLowerCase(), line]));
  const written = new Map<EntryLine, { text: string; row: number }[]>();
  const problems: DocumentProblem[] = [];
  const problem = (row: number, label: string, message: string) =>
    problems.push({
      line: '',
      label,
      index: 0,
      documentLine: row + 1,
      start: 0,
      end: head[row]?.length ?? 0,
      message,
      fixes: [],
    });
  let name = '';
  let nameRow = 0;
  /** The line an indented row continues; null after one that was already refused. */
  let above: { line: EntryLine; item: { text: string }; indent?: string } | null | undefined;
  head.forEach((row, index) => {
    if (!row.trim()) return;
    const indent = /^\s+/.exec(row)?.[0];
    if (indent && index > 0) {
      if (above === null) return;
      if (!above?.line.block) {
        problem(index, '', 'Write this on the line above, or start it at the left margin.');
        above = null;
        return;
      }
      above.indent ??= indent;
      const rest = row.startsWith(above.indent) ? row.slice(above.indent.length) : row.trim();
      above.item.text += `\n${rest.trimEnd()}`;
      return;
    }
    const found = /^\s*([^:]+?)\s*:\s*(.*?)\s*$/.exec(row);
    const label = found?.[1] ?? '';
    const text = found?.[2] ?? '';
    above = undefined;
    if (label.toLowerCase() === 'name') {
      name = text;
      nameRow = index + 1;
      return;
    }
    const line = labels.get(label.toLowerCase());
    if (!line) {
      problem(
        index,
        label,
        `Start this line with one of: Name, ${[...labels.values()].map((item) => item.label).join(', ')}. The description follows a blank line.`,
      );
      above = null;
      return;
    }
    const item = { text, row: index + 1 };
    written.set(line, [...(written.get(line) ?? []), item]);
    above = { line, item };
  });
  const lines = Object.fromEntries(
    [...written].map(([line, items]) => {
      const rules = stored ? line.rules(stored, context) : [];
      return [
        line.id,
        pair(
          line,
          items.map((item) => item.text),
          rules,
          context,
        ),
      ];
    }),
  );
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
    for (const item of read.problems) {
      const line = ENTRY_LINES[section].find((candidate) => candidate.id === item.line);
      // Problems count only the lines that have text.
      const found = line && written.get(line)?.filter(({ text }) => text.trim())[item.index];
      if (!found) {
        problems.push({ ...item, documentLine: item.line === 'name' ? nameRow : 0 });
        continue;
      }
      const from = found.text.lastIndexOf('\n', item.start - 1) + 1;
      const next = found.text.indexOf('\n', from);
      const to = next < 0 ? found.text.length : next;
      problems.push({
        ...item,
        documentLine: found.row + found.text.slice(0, from).split('\n').length - 1,
        start: item.start - from,
        end: Math.min(item.end, to) - from,
      });
    }
  if (problems.length) return { ok: false, problems };
  return read as { ok: true; body: Record<string, unknown> };
}
