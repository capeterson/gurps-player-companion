import { expect, it } from 'bun:test';
import type { EntryContext } from './contract.ts';
import { readEntryDocument, writeEntryDocument } from './entryText.ts';

const context = { sources: [], names: {}, entries: () => [] } as unknown as EntryContext;
const book = 'Name: Martial Arts\nAbbreviation: MA\nEdition: Fourth Edition\nPriority: 10';

it('reads a sourcebook with its prose as notes', () => {
  const read = readEntryDocument('sources', `${book}\n\nStyles and techniques.`, context);
  expect(read).toEqual({
    ok: true,
    body: {
      name: 'Martial Arts',
      abbreviation: 'MA',
      edition: 'Fourth Edition',
      priority: 10,
      notes: 'Styles and techniques.',
    },
  });
});
it('prints the priority only when it is not the usual one', () => {
  const stored = { name: 'Magic', abbreviation: 'M', priority: 100 };
  expect(writeEntryDocument('sources', stored, context).text).toBe('Name: Magic\nAbbreviation: M');
  const read = readEntryDocument('sources', 'Name: Magic\nAbbreviation: M', context, {
    ...stored,
    priority: 5,
  });
  expect(read.ok && read.body.priority).toBe(100);
});
it.each([
  'Name: Magic',
  `${book.replace('10', 'high')}`,
  book.replace('10', '1.5'),
  book.replace('MA', ''),
])('refuses %j', (text) => {
  expect(readEntryDocument('sources', text, context).ok).toBe(false);
});
it('knows a sign language from any other', () => {
  const read = (rows: string) =>
    readEntryDocument('languages', `Name: Harbor Sign${rows}`, context);
  expect(read('\nType: sign language.')).toMatchObject({
    ok: true,
    body: { isSignLanguage: true },
  });
  expect(read('')).toMatchObject({ ok: true, body: { isSignLanguage: false } });
  expect(read('\nType: spoken').ok).toBe(false);
});
