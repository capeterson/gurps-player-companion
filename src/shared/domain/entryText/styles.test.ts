import { describe, expect, it } from 'bun:test';
import { libraryStyleCreate } from '../../schemas/campaignLibrary.ts';
import type { EntryContext, EntryFields } from './contract.ts';
import { readEntryDocument, writeEntryDocument } from './entryText.ts';

const known: Partial<Record<string, readonly EntryFields[]>> = {
  skills: ['Karate', 'Two-Handed Sword', 'Savoir-Faire'].map((name) => ({ name })),
  traits: [{ name: 'Rapier Wit' }],
  techniques: [
    {
      name: 'Kicking',
      defaultSkillName: 'Karate',
      difficulty: 'H',
      defaultModifier: -2,
      maxLevel: 2,
    },
    { name: 'Feint', defaultSkillName: 'Karate', difficulty: 'H', maxLevel: 4 },
    { name: 'Feint', defaultSkillName: 'Two-Handed Sword', difficulty: 'H', maxLevel: 4 },
  ],
};
const context: EntryContext = {
  sources: [],
  names: new Proxy(
    {},
    { get: (_, section) => (known[String(section)] ?? []).map(({ name }) => String(name)) },
  ) as EntryContext['names'],
  entries: (section) => known[section] ?? [],
};
const read = (rows: string) => readEntryDocument('styles', `Name: Test\n${rows}`, context);
const body = (rows: string) => {
  const result = read(rows);
  if (!result.ok) throw new Error(result.problems[0]?.message);
  return result.body;
};

describe('a style', () => {
  it('reads skills, perks and techniques', () => {
    expect(
      body(
        'Skills: karate; Savoir-Faire (Dojo), "Lost Art".\nPerks: Rapier Wit\nTechniques: Kicking\nTechniques: Low Sweep (Hard): defaults to two-handed sword-4, up to Two-Handed Sword; Snap (A): Karate',
      ),
    ).toMatchObject({
      skills: ['Karate', 'Savoir-Faire (Dojo)', 'Lost Art'],
      perks: ['Rapier Wit'],
      techniques: [
        {
          name: 'Kicking',
          defaultSkillName: 'Karate',
          difficulty: 'H',
          defaultModifier: -2,
          maxLevel: 2,
        },
        {
          name: 'Low Sweep',
          defaultSkillName: 'Two-Handed Sword',
          difficulty: 'H',
          defaultModifier: -4,
          maxLevel: 4,
        },
        { name: 'Snap', defaultSkillName: 'Karate', difficulty: 'A', defaultModifier: 0 },
      ],
    });
  });
  it.each([
    ['Skills: Karat', 'Karate'],
    ['Skills: Karate, karate', ''],
    ['Skills: Karate,', ''],
    ['Techniques: Kickin', 'Kicking'],
    ['Techniques: Feint', 'Feint (Hard): Karate, can be raised to Karate+4'],
    ['Techniques: Sweep: Karate−3', ''],
    ['Techniques: Sweep (Hard): Karate+3', ''],
    ['Techniques: Sweep (Hard): Karat−3', 'Karate'],
    ['Techniques: Sweep (Hard): Karate−3, up to Two-Handed Sword', ''],
    ['Techniques: Sweep (Hard): Karate−3, up to Karate−4', ''],
    ['Techniques: Sweep (Hard): Karate−3, twice', ''],
  ])('refuses %s', (rows, fix) => {
    const result = read(rows);
    expect(result.ok).toBe(false);
    if (fix && !result.ok) expect(result.problems[0]?.fixes.map(({ text }) => text)).toContain(fix);
  });
  it('never reads random techniques back as others', () => {
    let state = 5;
    const pick = <T>(items: readonly T[]) => {
      state = (Math.imul(state, 1103515245) + 12345) >>> 0;
      return items[(state >>> 16) % items.length] as T;
    };
    const names = [
      'Kick',
      'A: b',
      'x; y',
      'Sweep (Hard)',
      '"q"',
      'Karate-2',
      'a, b',
      'Hook and Haft',
    ];
    for (let round = 0; round < 1000; round++) {
      const max = pick([undefined, 0, 4, 20]);
      const entry = libraryStyleCreate.parse({
        name: 'Test',
        skills: [...new Set([pick(names), pick(names)])],
        techniques: [0, 1].map(() => ({
          name: pick(names),
          defaultSkillName: pick([...names, 'Karate', 'Two-Handed Sword']),
          difficulty: pick(['A', 'H']),
          defaultModifier: pick([0, -4, -99]),
          ...(max === undefined ? {} : { maxLevel: max }),
        })),
      }) as EntryFields;
      const { text, unwritable } = writeEntryDocument('styles', entry, context);
      expect({ text, unwritable }).toEqual({ text, unwritable: [] });
      const back = readEntryDocument('styles', text, context);
      expect(back).toMatchObject({
        ok: true,
        body: { skills: entry.skills, techniques: entry.techniques },
      } as never);
    }
  });
});
