import { describe, expect, it } from 'bun:test';
import { readFileSync } from 'node:fs';
import { LIBRARY_SECTIONS } from '../../schemas/campaignLibrary.ts';
import { parseLibraryYaml } from '../../yaml/library.ts';
import { importSourceReferences } from '../../yaml/sourceReferences.ts';
import { sameRule } from '../ruleText.ts';
import type { EntryContext, EntryFields } from './contract.ts';
import {
  proseField,
  readEntry,
  readEntryDocument,
  writeEntry,
  writeEntryDocument,
} from './entryText.ts';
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
  return { file, library, context: { names, sources } as EntryContext };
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

describe('examples', () => {
  const context = libraries[0]?.context as EntryContext;
  // Examples name well-known rules, so they are read in a library that has them.
  const everything: EntryContext = {
    sources: [
      { id: '00000000-0000-4000-8000-0000000000b0', name: 'Basic Set', abbreviation: 'B' },
      { id: '00000000-0000-4000-8000-0000000000a0', name: 'Martial Arts', abbreviation: 'MA' },
    ],
    names: {
      ...context.names,
      skills: [
        'First Aid',
        'Physician',
        'Naturalist',
        'Broadsword',
        'Karate',
        'Thaumatology',
        'Shield',
      ],
      traits: ['Magery'],
      spells: ['Fireball', 'Light'],
      items: ['Broadsword', 'Shortsword'],
      enchantments: ['Puissance', 'Accuracy'],
      techniques: ['Kicking'],
      languages: ['Latin'],
      races: ['Elf', 'Dwarf'],
    },
  };
  for (const section of LIBRARY_SECTIONS)
    for (const line of ENTRY_LINES[section])
      for (const example of line.examples)
        it(`${section} ${line.label}: ${example.text}`, () => {
          const read = line.read(example.text, everything, undefined);
          if (!read.ok) throw new Error(read.problem.message);
          const again = line.write(read.value, everything);
          const back = line.read(again ?? '', everything, undefined);
          expect(back.ok && sameRule(back.value, read.value)).toBe(true);
        });
});
