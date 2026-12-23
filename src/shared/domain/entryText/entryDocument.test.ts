import { describe, expect, it } from 'bun:test';
import type { LibrarySectionKey } from '../../schemas/campaignLibrary.ts';
import { LINE_MAX, NAME_MAX, readEntryDocument, splitLabel } from './entryText.ts';
import { libraryOf } from './lineTests.ts';

const library = libraryOf({ skills: [{ name: 'Karate' }, { name: 'First Aid' }] });
const problemsIn = (section: LibrarySectionKey, text: string, stored?: Record<string, unknown>) => {
  const read = readEntryDocument(section, text, library, stored ?? null);
  if (read.ok) return [];
  const rows = text.split('\n');
  return read.problems.map(({ documentLine, start, end, message }) => ({
    line: documentLine,
    words: rows[documentLine - 1]?.slice(start, end) ?? null,
    message,
  }));
};

describe('a document', () => {
  it('splits a row at its first colon', () => {
    expect(splitLabel('  Attack :  Swing: cut ')).toEqual({
      label: 'Attack',
      text: 'Swing: cut',
      at: 12,
    });
    expect(splitLabel('Defaults:')).toEqual({ label: 'Defaults', text: '', at: 9 });
    expect(splitLabel('Defaults IQ−5')).toBeNull();
    expect(splitLabel(': IQ−5')).toBeNull();
  });
  it('accepts a label without its final “s”', () => {
    const read = readEntryDocument('skills', 'name: A\nRATING: IQ/A\nDefault: IQ-5', library);
    expect(read.ok && read.body.defaults).toEqual([
      { kind: 'attribute', attribute: 'IQ', modifier: -5 },
    ]);
  });
  it('points at columns of the whole row', () => {
    expect(problemsIn('skills', 'Name: A\nRating: IQ/A\nDefaults:  IQ-5, Karat-3')).toMatchObject([
      { line: 3, words: 'Karat' },
    ]);
    expect(
      problemsIn('races', 'Name: Elf\nPoints: 5\nTraits: Fur [1]\n    Gives +1 to Karat'),
    ).toMatchObject([
      { line: 0, words: null },
      { line: 4, words: 'Karat' },
    ]);
  });
  it('refuses a second entry instead of keeping its last name', () => {
    expect(problemsIn('skills', 'Name: A\nName: B\nRating: IQ/A')).toMatchObject([
      { line: 2, words: 'Name: B' },
    ]);
    expect(problemsIn('skills', 'Name: A\nRating: IQ/A\n\nName: B\nRating: DX/A')).toMatchObject([
      { line: 4, words: 'Name: B' },
      { line: 5, words: 'Rating: DX/A' },
    ]);
  });
  it('refuses a rule that a blank line would turn into prose', () => {
    const text = 'Name: A\nRating: IQ/A\n\nDefault: IQ-5, Karat-3';
    expect(problemsIn('skills', text)).toMatchObject([{ line: 4 }]);
    // Once stored, or marked as prose, it is prose.
    const stored = {
      name: 'A',
      attribute: 'IQ',
      difficulty: 'A',
      description: 'Default: IQ-5, Karat-3',
    };
    expect(problemsIn('skills', text, stored)).toEqual([]);
    expect(problemsIn('skills', text.replace('Default', '- Default'))).toEqual([]);
    // A spell's varying cost belongs in the description.
    expect(problemsIn('spells', 'Name: A\nDifficulty: Hard\nCost: 1\n\nCost: 1 to 3.')).toEqual([]);
  });
  it('preserves literal Markdown when only a rule changes', () => {
    const description = '    Description: an example  \nnext line\n';
    const result = readEntryDocument('skills', `Name: A\nRating: IQ/H\n\n${description}`, library, {
      name: 'A',
      attribute: 'IQ',
      difficulty: 'A',
      description,
    });
    expect(result.ok && result.body).toMatchObject({ difficulty: 'H', description });
  });
  it('stays quick on a broken attack full of stops, with a large library', () => {
    const crowded = {
      ...library,
      entries: (section: LibrarySectionKey) =>
        section === 'skills'
          ? Array.from({ length: 2000 }, (_, index) => ({ name: `Skill number ${index}` }))
          : library.entries(section),
    };
    const started = performance.now();
    const read = readEntryDocument(
      'items',
      `Name: A\nAttack: Swing: sw+1 cut, ${'. a'.repeat(5000)}`,
      crowded,
    );
    expect(read.ok).toBe(false);
    expect(performance.now() - started).toBeLessThan(3000);
  });

  it('stops reporting after enough problems to work from', () => {
    const read = readEntryDocument('skills', `Name: A\n${'a:\n'.repeat(5000)}`, library);
    expect(read.ok ? 0 : read.problems.length).toBeLessThanOrEqual(21);
  });

  it('refuses names and rows too long to be meant', () => {
    expect(
      problemsIn('skills', `Name: ${'a'.repeat(NAME_MAX + 1)}\nRating: IQ/A`)[0],
    ).toMatchObject({ line: 1, message: 'Keep the name to 160 characters.' });
    expect(
      problemsIn('skills', `Name: A\nRating: IQ/A\nDefaults: ${'a '.repeat(LINE_MAX)}`),
    ).toMatchObject([{ line: 3 }]);
  });
});
