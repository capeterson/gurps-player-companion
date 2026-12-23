import { describe, expect, it } from 'bun:test';
import { librarySpellCreate } from '../../schemas/campaignLibrary.ts';
import { MAX_SPELL_RESISTANCE_LENGTH } from '../../schemas/spell.ts';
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
  it('normalizes names and keeps the printed class order separate from college and difficulty', () => {
    const parsed = read('1', 'College: Light', 'Class: information, Area, resisted');
    expect(parsed).toMatchObject({
      ok: true,
      body: {
        college: 'Light',
        difficulty: 'H',
        spellClasses: ['Information', 'Area', 'Resisted'],
      },
    });
    if (!parsed.ok) throw new Error('Expected the printed class list to parse');
    const printed = writeEntryDocument('spells', parsed.body, library);
    expect(printed.text).toContain('College: Light\nClass: Information, Area, Resisted\nCost:');
    expect(readEntryDocument('spells', printed.text, library)).toEqual(parsed);
  });
  it.each(['Area, Query', 'Area,', ', Regular', 'Regular, regular', 'Regular or Blocking'])(
    'refuses a class list rather than taking only the recognized parts: %s',
    (classes) => {
      expect(read('1', `Class: ${classes}`).ok).toBe(false);
    },
  );
  it('omits Class when it is unrecorded and clears it when the written line is removed', () => {
    const stored = librarySpellCreate.parse({ name: 'Light', spellClasses: ['Regular'] });
    const text = writeEntryDocument('spells', stored, library).text;
    const updated = readEntryDocument(
      'spells',
      text.replace('Class: Regular\n', ''),
      library,
      stored,
    );
    expect(updated).toMatchObject({ ok: true, body: { spellClasses: null } });
    if (!updated.ok) throw new Error('Expected the shorter spell to parse');
    expect(writeEntryDocument('spells', updated.body, library).text).not.toContain('Class:');
  });
  it.each([
    'HT',
    'Will or HT, whichever is higher',
    'Subject’s “Sun Ward” when lit; otherwise:  HT−2 (minimum 3).',
    'If resisted, use ‘A: B’; otherwise the GM decides.',
  ])('round-trips an opaque resistance clause: %s', (resistedBy) => {
    const result = read('1', 'Class: Regular, Resisted', `Resisted by: ${resistedBy}`);
    expect(result).toMatchObject({
      ok: true,
      body: { spellClasses: ['Regular', 'Resisted'], resistedBy },
    });
    if (!result.ok) throw new Error('Expected the resistance text to parse');
    const printed = writeEntryDocument('spells', result.body, library);
    expect(printed.text).toContain(`Class: Regular, Resisted\nResisted by: ${resistedBy}\nCost:`);
    expect(readEntryDocument('spells', printed.text, library)).toEqual(result);
  });

  it('does not imply a class or default resistance and clears an omitted line', () => {
    const classOnly = read('1', 'Class: Resisted');
    const resistanceOnly = read('1', 'Resisted by: HT');
    if (!classOnly.ok || !resistanceOnly.ok) throw new Error('Either line should stand alone');
    expect(classOnly.body.spellClasses).toEqual(['Resisted']);
    expect(classOnly.body.resistedBy).toBeUndefined();
    expect(resistanceOnly.body.resistedBy).toBe('HT');
    expect(resistanceOnly.body.spellClasses).toBeUndefined();
    const stored = librarySpellCreate.parse({ name: 'Light', resistedBy: 'HT' });
    const result = readEntryDocument(
      'spells',
      'Name: Light\nDifficulty: Hard\nCost: 1',
      library,
      stored,
    );
    expect(result).toMatchObject({ ok: true, body: { resistedBy: null } });
  });

  it('accepts the exact limit and refuses duplicate, overlong and continued resistance lines', () => {
    const longest = 'x'.repeat(MAX_SPELL_RESISTANCE_LENGTH);
    expect(read('1', `Resisted by: ${longest}`)).toMatchObject({
      ok: true,
      body: { resistedBy: longest },
    });
    expect(read('1', 'Resisted by: HT', 'Resisted by: Will').ok).toBe(false);
    expect(read('1', `Resisted by: ${longest}x`).ok).toBe(false);
    expect(read('1', 'Resisted by: Will', '  or HT').ok).toBe(false);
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
        spellClasses: pick([null, undefined, ['Regular'], ['Information', 'Area', 'Resisted']]),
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
