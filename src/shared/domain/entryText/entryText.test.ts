import { describe, expect, it } from 'bun:test';
import { readFileSync } from 'node:fs';
import type { z } from 'zod';
import { LIBRARY_SECTIONS, type LibrarySectionKey } from '../../schemas/campaignLibrary.ts';
import { parseLibraryYaml } from '../../yaml/library.ts';
import { importSourceReferences } from '../../yaml/sourceReferences.ts';
import { sameRule } from '../ruleText.ts';
import { breakdownText } from './clauses.ts';
import type { EntryContext, EntryFields } from './contract.ts';
import {
  proseField,
  readEntry,
  readEntryDocument,
  writeEntry,
  writeEntryDocument,
} from './entryText.ts';
import { exampleLibrary } from './lineTests.ts';
import { markLine } from './markLine.ts';
import { ENTRY_LINES, ENTRY_SCHEMAS, UNPRINTED_FIELDS } from './sections.ts';

const libraries = ['lantern_coast', 'sample_library'].map((file) => {
  const doc = parseLibraryYaml(
    readFileSync(new URL(`../../../../bootstrap/${file}.yaml`, import.meta.url), 'utf8'),
  );
  // Some bundled entries cite a book by abbreviation without defining it.
  const cited = JSON.stringify(doc.library).matchAll(/"source":"([A-Z]+)-?\d/g);
  const defined = doc.library.sources ?? [];
  const missing = [...new Set([...cited].map(([, abbreviation]) => abbreviation ?? ''))]
    .filter((abbreviation) => !defined.some((source) => source.abbreviation === abbreviation))
    .map((abbreviation) => ({ key: abbreviation, name: abbreviation, abbreviation }));
  const sources = [...defined, ...missing].map((source, index) => ({
    ...source,
    id: `00000000-0000-4000-8000-${String(index).padStart(12, '0')}`,
  }));
  const library = importSourceReferences(doc.library, sources as never) as unknown as Record<
    string,
    EntryFields[]
  >;
  const names = Object.fromEntries(
    LIBRARY_SECTIONS.map((section) => [
      section,
      (library[section] ?? []).map((entry) => String(entry.name)),
    ]),
  ) as unknown as EntryContext['names'];
  const context: EntryContext = {
    names,
    sources,
    entries: (section) => library[section] ?? [],
  };
  return { file, library, context };
});

describe('every category', () => {
  for (const section of LIBRARY_SECTIONS)
    it(`${section}: each field is owned by exactly one line`, () => {
      const owned = ENTRY_LINES[section].flatMap((line) => line.owns);
      const shape = (ENTRY_SCHEMAS[section] as unknown as { shape: object }).shape;
      const unprinted: string[] = [...UNPRINTED_FIELDS, 'name', proseField(section)];
      const expected = Object.keys(shape).filter((key) => !unprinted.includes(key));
      expect([...owned].sort()).toEqual(expected.sort());
      const ids = ENTRY_LINES[section].map((line) => line.id);
      const labels = ENTRY_LINES[section].map((line) => line.label.toLowerCase());
      expect(new Set(ids).size).toBe(ids.length);
      expect(new Set(labels).size).toBe(labels.length);
    });
});

for (const { file, library, context } of libraries)
  describe(`${file} entries`, () => {
    for (const section of LIBRARY_SECTIONS)
      it(`${section}: print, change nothing when untouched, and read back alone`, () => {
        const schema = ENTRY_SCHEMAS[section];
        for (const raw of library[section] ?? []) {
          const entry = schema.parse(
            Object.fromEntries(
              Object.entries(raw).filter(([key]) =>
                Object.hasOwn((schema as unknown as { shape: object }).shape, key),
              ),
            ),
          ) as EntryFields;
          const printed = writeEntry(section, entry, context);
          expect({ name: entry.name, unwritable: printed.unwritable }).toEqual({
            name: entry.name,
            unwritable: [],
          });
          const kept = readEntry(section, printed.text, context, entry);
          expect({ name: entry.name, kept }).toEqual({
            name: entry.name,
            kept: { ok: true, body: entry as Record<string, unknown> },
          });
          // Marked the same whether it is being read or was just written.
          for (const line of ENTRY_LINES[section])
            for (const rule of line.rules(entry, context)) {
              const words = line.write(rule, context) ?? '';
              const place = { context, section, entry };
              const clauses = markLine(line, words, place, rule);
              expect({ words, clauses: markLine(line, words, place) }).toEqual({ words, clauses });
              for (const { start, end, problem, breakdown } of clauses) {
                expect({ words, problem }).toEqual({ words, problem: undefined });
                const said = breakdown ? breakdownText(breakdown).replaceAll(',', '') : '';
                // Every number of a rule is in its breakdown.
                const numbers = words
                  .slice(start, end)
                  .replaceAll(',', '')
                  .match(/\d+(?:\.\d+)?/g);
                expect({
                  words,
                  said,
                  missing:
                    line.id === 'action' ? [] : (numbers ?? []).filter((n) => !said.includes(n)),
                }).toEqual({ words, said, missing: [] });
              }
            }
          // Read as new writing: every rule the lines show must mean the same.
          const { text } = writeEntryDocument(section, entry, context);
          const fresh = readEntryDocument(section, text, context);
          if (!fresh.ok) throw new Error(`${text}\n${JSON.stringify(fresh.problems, null, 1)}`);
          for (const line of ENTRY_LINES[section]) {
            // "B-43" is the same citation as "B43".
            const before = line
              .rules(entry, context)
              .map((rule) => line.write(rule, context)?.replace(/^([A-Z]+)-(?=\d)/, '$1') ?? null);
            const after = line.rules(fresh.body, context).map((rule) => line.write(rule, context));
            expect({ text, id: line.id, after }).toEqual({ text, id: line.id, after: before });
          }
        }
      });
  });

for (const { file, library, context } of libraries)
  describe(`${file} isolated edits`, () => {
    for (const section of LIBRARY_SECTIONS)
      it(`${section}: changing one line preserves every unrelated field`, () => {
        for (const raw of library[section] ?? []) {
          const schema = ENTRY_SCHEMAS[section];
          const shape = (schema as unknown as z.ZodObject).shape;
          const entry = schema.parse(
            Object.fromEntries(Object.entries(raw).filter(([key]) => Object.hasOwn(shape, key))),
          ) as EntryFields;
          const { text } = writeEntry(section, entry, context);
          const mutations = [
            {
              label: 'name',
              lineId: 'name',
              fields: ['name'],
              written: { ...text, name: `${text.name} edited` },
            },
            {
              label: 'description',
              lineId: 'description',
              fields: [proseField(section)],
              written: { ...text, description: `${text.description}\nEdited description.` },
            },
            ...ENTRY_LINES[section].flatMap((line) => {
              const given = text.lines[line.id] ?? [];
              const example = line.examples.find(
                ({ text: alternative }) => alternative !== given[0]?.text,
              );
              return [
                ...(given.length && example
                  ? [
                      {
                        label: `edit ${line.id}`,
                        lineId: line.id,
                        fields: [...line.owns, ...Object.keys(line.fields([], entry))],
                        written: {
                          ...text,
                          lines: {
                            ...text.lines,
                            [line.id]: [{ ...given[0], text: example.text }, ...given.slice(1)],
                          },
                        },
                      },
                    ]
                  : []),
                ...(!line.required && given.length
                  ? [
                      {
                        label: `delete ${line.id}`,
                        lineId: line.id,
                        fields: [...line.owns, ...Object.keys(line.fields([], entry))],
                        written: { ...text, lines: { ...text.lines, [line.id]: [] } },
                      },
                    ]
                  : []),
                ...(given.length > 1
                  ? [
                      {
                        label: `reorder ${line.id}`,
                        lineId: line.id,
                        fields: [...line.owns, ...Object.keys(line.fields([], entry))],
                        written: {
                          ...text,
                          lines: { ...text.lines, [line.id]: [...given].reverse() },
                        },
                      },
                    ]
                  : []),
              ];
            }),
          ];
          for (const { label, lineId, fields, written } of mutations) {
            const changed = new Set(fields);
            // Variants deliberately inherit edits to their base profile.
            for (const line of ENTRY_LINES[section])
              if (line.follows?.some((field) => changed.has(field)))
                for (const field of line.owns) changed.add(field);
            const read = readEntry(section, written, context, entry);
            // Deleting a required rule or breaking a cross-field constraint
            // may refuse the edit; it must never return a corrupted entry.
            if (!read.ok) continue;
            for (const line of ENTRY_LINES[section]) {
              if (line.id === lineId || line.follows?.some((field) => changed.has(field))) continue;
              // A rename changes wording derived from the entry's own name,
              // not stored rules (variant headers and stacking groups).
              const before = line.rules(entry, context);
              const after = line.rules({ ...read.body, name: entry.name }, context);
              expect({
                name: entry.name,
                label,
                unrelated: line.id,
                // Racial differences carry a hidden snapshot of the entire
                // base profile, including fields this line does not describe.
                rules: section === 'races' ? after.map((rule) => line.write(rule, context)) : after,
              }).toEqual({
                name: entry.name,
                label,
                unrelated: line.id,
                rules:
                  section === 'races' ? before.map((rule) => line.write(rule, context)) : before,
              });
            }
            expect({
              name: entry.name,
              label,
              body: Object.fromEntries(
                Object.entries(read.body).filter(
                  ([field, value]) => value !== undefined && !changed.has(field),
                ),
              ),
            }).toEqual({
              name: entry.name,
              label,
              body: Object.fromEntries(
                Object.entries(entry).filter(
                  ([field, value]) => value !== undefined && !changed.has(field),
                ),
              ),
            });
          }
        }
      });
  });

describe('examples', () => {
  for (const section of LIBRARY_SECTIONS)
    for (const line of ENTRY_LINES[section])
      for (const example of line.examples)
        it(`${section} ${line.label}: ${example.text}`, () => {
          const read = line.read(example.text, exampleLibrary, undefined);
          if (!read.ok) throw new Error(read.problem.message);
          const again = line.write(read.value, exampleLibrary);
          const back = line.read(again ?? '', exampleLibrary, undefined);
          expect(back.ok && sameRule(back.value, read.value)).toBe(true);
        });
});
