import { describe, expect, it } from 'bun:test';
import { librarySpellCreate } from '../../schemas/campaignLibrary.ts';
import type { EntryFields } from './contract.ts';
import { readEntry, readEntryDocument, writeEntry, writeEntryDocument } from './entryText.ts';
import { choices, libraryOf } from './lineTests.ts';

const library = libraryOf({});
const read = (cost: string, ...lines: string[]) =>
  readEntryDocument(
    'spells',
    ['Name: Light', 'Difficulty: Hard', `Cost: ${cost}`, ...lines].join('\n'),
    library,
  );

describe('spells', () => {
  it.each([
    ['1 to cast, 1 to maintain', 1, 1],
    ['1; 1 to maintain', 1, 1],
    ['3 energy to cast, same to maintain.', 3, 3],
    ['3 to cast and free to maintain', 3, 0],
    ['2', 2, null],
    ['2. Cannot be maintained.', 2, null],
  ])('reads the cost %s', (text, baseEnergyCost, maintenanceCost) => {
    const result = read(text);
    expect(result).toMatchObject({ ok: true, body: { baseEnergyCost, maintenanceCost } });
  });
  it.each([
    '1 to 3',
    '2/1',
    '1 per yard',
    '2 to cast, half to maintain',
    '120',
    '1 to maintain',
    'varies',
  ])('refuses the cost %s', (text) => {
    expect(read(text).ok).toBe(false);
  });
  it('needs a difficulty spells can have', () => {
    const result = readEntryDocument('spells', 'Name: X\nCost: 1\nDifficulty: Easy', library);
    expect(result.ok).toBe(false);
    const hard = readEntryDocument('spells', 'Name: X\nCost: 1\nDifficulty: vh', library);
    expect(hard).toMatchObject({ ok: true, body: { difficulty: 'VH' } });
  });
  it('refuses a casting time that would not fit', () => {
    expect(read('1', `Time to cast: ${'very '.repeat(10)}long`).ok).toBe(false);
  });
  it('never reads a printed spell back as a different one', () => {
    const { int, pick } = choices(11);
    const text = () =>
      pick<string | null | undefined>([
        '1 second',
        'Cost: 2',
        'a\nb',
        'a\n\nb',
        ' padded ',
        '',
        'x.',
        null,
        undefined,
      ]);
    for (let round = 0; round < 1000; round++) {
      const stored = librarySpellCreate.parse({
        name: 'X',
        difficulty: pick(['H', 'VH']),
        baseEnergyCost: int(0, 99),
        maintenanceCost: pick([null, undefined, 0, int(0, 99)]),
        college: text(),
        castingTime: text(),
        duration: text(),
        prerequisites: text(),
      }) as EntryFields;
      const { text: written, unwritable } = writeEntry('spells', stored, library);
      expect(readEntry('spells', written, library, stored)).toEqual({ ok: true, body: stored });
      const fresh = readEntryDocument(
        'spells',
        writeEntryDocument('spells', stored, library).text,
        library,
      );
      if (!fresh.ok) throw new Error(JSON.stringify(fresh.problems));
      expect(writeEntry('spells', fresh.body, library).text.lines).toEqual(written.lines);
      for (const field of ['castingTime', 'duration', 'college', 'prerequisites'])
        if (!unwritable.includes(field))
          expect(String(fresh.body[field] ?? '')).toBe(String(stored[field] ?? '').trim());
    }
  });
});
