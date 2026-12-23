import { describe, expect, it } from 'bun:test';
import { libraryTechniqueCreate } from '../../schemas/campaignLibrary.ts';
import type { EntryFields } from './contract.ts';
import { readEntry, readEntryDocument, writeEntry, writeEntryDocument } from './entryText.ts';
import { choices, libraryOf } from './lineTests.ts';

const library = libraryOf({
  skills: ['Karate', 'Judo', 'Axe/Mace', 'Savoir-Faire', 'Two-Handed Sword'].map((name) => ({
    name,
  })),
});
const read = (...lines: string[]) =>
  readEntryDocument('techniques', ['Name: X', 'Difficulty: Hard', ...lines].join('\n'), library);
const edited = (stored: EntryFields, from: string, to: string) =>
  readEntryDocument(
    'techniques',
    writeEntryDocument('techniques', stored, library).text.replace(from, to),
    library,
    stored,
  );
const kicking = libraryTechniqueCreate.parse({
  name: 'Kicking',
  difficulty: 'H',
  defaultSkillName: 'Karate',
  defaultModifier: -2,
  maxLevel: 2,
}) as EntryFields;

describe('techniques', () => {
  it('stores the limit as improvement over the default', () => {
    const result = read('Defaults: Karate-2', 'Cannot exceed: Karate');
    expect(result).toMatchObject({
      ok: true,
      body: { defaultSkillName: 'Karate', defaultModifier: -2, maxLevel: 2 },
    });
    expect(writeEntry('techniques', kicking, library).text.lines).toMatchObject({
      defaults: [{ text: 'Karate−2' }],
      limit: [{ text: 'Karate' }],
    });
  });
  it.each([
    ['Karate - 4', 'karate + 4', 'Karate', -4, 8],
    ['Axe/Mace–3', 'Axe/Mace−1.', 'Axe/Mace', -3, 2],
    ['Savoir-Faire (Dojo)-1', 'Savoir-Faire (Dojo)', 'Savoir-Faire/Dojo', -1, 1],
    ['Two-Handed Sword', 'Two-Handed Sword+20', 'Two-Handed Sword', 0, 20],
  ])('reads %s up to %s', (start, limit, defaultSkillName, defaultModifier, maxLevel) => {
    expect(read(`Defaults: ${start}`, `Cannot exceed: ${limit}`)).toMatchObject({
      ok: true,
      body: { defaultSkillName, defaultModifier, maxLevel },
    });
  });
  it('has no limit when none is written', () => {
    expect(edited(kicking, 'Cannot exceed: Karate', '')).toMatchObject({
      ok: true,
      body: { maxLevel: null },
    });
  });
  it('keeps the printed limit when only the default changes', () => {
    expect(edited(kicking, 'Karate−2', 'Karate−3')).toMatchObject({
      ok: true,
      body: { defaultModifier: -3, maxLevel: 3 },
    });
  });
  it('refuses a limit measured from another skill', () => {
    expect(edited(kicking, 'Karate−2', 'Judo−2')).toMatchObject({
      ok: false,
      problems: [{ label: 'Cannot exceed', fixes: [{ text: 'Judo' }] }],
    });
  });
  it.each([
    ['Defaults: Karate+1'],
    ['Defaults: DX-2'],
    ['Defaults: Karate-2 or Judo-2'],
    ['Defaults: Savoir-Faire (any)'],
    ['Defaults: Karat-2'],
    ['Defaults: None'],
    ['Defaults: Karate-2', 'Cannot exceed: Karate-3'],
    ['Defaults: Karate-2', 'Cannot exceed: Karate+19'],
    ['Defaults: Karate-2', 'Cannot exceed: 4'],
    ['Cannot exceed: Karate'],
  ])('refuses %s %s', (...lines) => {
    expect(read(...(lines as string[])).ok).toBe(false);
  });
  it('never reads a printed technique back as a different one', () => {
    const { int, pick } = choices(5);
    let writable = 0;
    for (let round = 0; round < 1500; round++) {
      const stored = libraryTechniqueCreate.parse({
        name: 'X',
        difficulty: pick(['A', 'H']),
        defaultSkillName: pick([
          'Karate',
          'Axe/Mace',
          'Savoir-Faire (Dojo)',
          'Savoir-Faire/Dojo',
          'Unknown',
          'None',
          'DX',
          'A or B',
          'Karate-2',
          'Quote " it',
          'Foo (a, b)',
          'x/',
          '(y)',
          'Dr. No.',
        ]),
        defaultModifier: -int(0, 99),
        maxLevel: pick([null, undefined, int(0, 20)]),
      }) as EntryFields;
      const { text, unwritable } = writeEntry('techniques', stored, library);
      expect(readEntry('techniques', text, library, stored)).toEqual({ ok: true, body: stored });
      if (unwritable.length) continue;
      writable++;
      const respaced = Object.fromEntries(
        Object.entries(text.lines).map(([id, lines]) => [
          id,
          lines.map((line) => ({ ...line, text: `${line.text} ` })),
        ]),
      );
      const again = readEntry('techniques', { ...text, lines: respaced }, library, stored);
      expect(again).toEqual({ ok: true, body: stored });
    }
    expect(writable).toBeGreaterThan(900);
  });
});
