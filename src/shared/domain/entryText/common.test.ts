import { expect, it } from 'bun:test';
import { citationLine } from './common.ts';
import type { EntryContext } from './contract.ts';

const source = (id: string, abbreviation: string, edition?: string) => ({
  id,
  name: `${abbreviation} ${edition ?? ''}`,
  abbreviation,
  edition,
});
const context = {
  sources: [
    source('old', 'B', 'Fourth Edition'),
    source('new', 'B', 'Fourth Edition Revised'),
    source('ma', 'MA'),
    source('mag', 'M'),
  ],
  names: {},
} as unknown as EntryContext;
const read = (text: string) => citationLine.read(text, context, undefined);

it.each([
  ['MA65-67', 'ma', '65-67'],
  ['M p. 73', 'mag', '73'],
  ['B (Fourth Edition) 223', 'old', '223'],
  ['b (fourth edition revised), pp. 9-10', 'new', '9-10'],
])('reads %s', (text, sourceId, locator) => {
  const found = read(text);
  expect(found.ok && found.value).toMatchObject({ sourceId, locator });
  const again = found.ok ? citationLine.write(found.value, context) : null;
  const back = read(again ?? '');
  expect(back.ok && back.value).toMatchObject({ sourceId, locator });
});
it('never picks between books that share an abbreviation', () => {
  for (const text of ['B223', 'B', 'B (Third Edition) 4']) {
    const found = read(text);
    expect(found.ok).toBe(false);
    expect(!found.ok && found.problem.fixes.map((fix) => fix.label)).toEqual([
      'Fourth Edition',
      'Fourth Edition Revised',
    ]);
  }
});
it('refuses a book that is not defined', () => {
  for (const text of ['X12', 'Magic 12', 'Basic Set p. 3']) expect(read(text).ok).toBe(false);
});
it('tells a book without an edition by its title', () => {
  const books = {
    ...context,
    sources: [source('old', 'B', 'Fourth Edition'), source('plain', 'B')],
  };
  const refused = citationLine.read('B12', books, undefined);
  expect(!refused.ok && refused.problem.fixes.map((fix) => fix.text)).toEqual([
    'B (Fourth Edition) ',
    'B (B) ',
  ]);
  const found = citationLine.read('B (B) 12', books, undefined);
  expect(found.ok && found.value).toMatchObject({ sourceId: 'plain', locator: '12' });
});
