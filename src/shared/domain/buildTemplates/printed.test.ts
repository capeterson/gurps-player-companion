import { expect, it } from 'bun:test';
import { type BuildAnswer, libraryBuildTemplateCreate } from '../../schemas/buildTemplate.ts';
import { readEntryDocument, writeEntryDocument } from '../entryText/entryText.ts';
import { libraryOf } from '../entryText/lineTests.ts';
import { Example, entry, ready, select } from './fixtures.ts';

// Start with the owner's document, not a generated tree. Use the printed and
// re-read definition for purchases so a dropped clause affects the ledger.
function printed(f: Example, text: string) {
  const context = libraryOf(f.catalog);
  const read = (doc: string, saved?: Record<string, unknown>) => {
    const result = readEntryDocument('buildTemplates', doc, context, saved);
    if (!result.ok)
      throw new Error(result.problems.map((p) => `${p.documentLine}: ${p.message}`).join('\n'));
    return libraryBuildTemplateCreate.parse(result.body);
  };
  const original = read(text);
  const document = writeEntryDocument('buildTemplates', original, context);
  expect(document.unwritable).toEqual([]);
  expect(writeEntryDocument('buildTemplates', read(document.text), context)).toEqual(document);
  const template = read(document.text, original);
  expect(template).toEqual(original);
  const pick = (label: string, data?: Parameters<typeof select>[1], id?: string) => {
    const node = template.plan.nodes.find((n) => n.label === label);
    if (!node) throw new Error(`Missing option: ${label}`);
    return select(node.id, data, id);
  };
  const open = (label: string, ...keys: string[]) =>
    keys.map((key) => pick(label, { entry: entry(key) }, key));
  const purchase = (...answers: BuildAnswer[]) => ready(f.forTemplate(template, answers));
  return { pick, open, purchase };
}

const investigator = `Name: Investigator
Points: 100
Plan:
  ST 10
  DX 12
  IQ 12
  HT 11
  HP 11
  Per 13
  Spend 15 points on advantages:
    Sense — Quay Sense
    Acuity — +1 to +3 to Per
    Any language, spoken Broken or Accented or Native, written Broken or Accented or Native, up to 7 different
  Spend −30 points on disadvantages:
    Burdens — Any disadvantage, tagged Harbor, up to 3 different
    −1 to ST
  Primary — Choose 2 skills:
    Clues — Any skill, in group Investigation, 4 points, up to 2 different
  Choose 1:
    Third — Any skill, in group Investigation, 4 points
    Trade — Choose 2 skills:
      Extra — Any skill, tagged Auxiliary, 2 points, up to 2 different
  Secondary — Choose 2 skills:
    Support — Any skill, in group Support, 2 points, up to 2 different
  Background — Choose 1 skill:
    Leisure — Any skill, in group Leisure, 2 points`;

it('B259–260 Investigator: exchange one primary choice for two lesser skills', () => {
  const f = new Example();
  f.trait('Quay Sense', 5);
  for (const name of ['watch', 'secret']) f.trait(name, -15, { tags: ['Harbor'] });
  f.language('Reef');
  f.skill('search', 'Per', 'A', 4, 'points', { groups: ['Investigation'] });
  for (const name of ['decode', 'trace'])
    f.skill(name, 'IQ', 'A', 4, 'points', { groups: ['Investigation'] });
  for (const name of ['hide', 'fence', 'parry'])
    f.skill(name, 'DX', 'A', 2, 'points', { groups: ['Support'], tags: ['Auxiliary'] });
  for (const name of ['drift', 'float'])
    f.skill(name, 'HT', 'E', 2, 'points', { groups: ['Leisure'], tags: ['Auxiliary'] });
  const { pick, open, purchase } = printed(f, investigator);
  for (const trade of [true, false]) {
    const { review } = purchase(
      pick('Sense'),
      pick('Acuity', { value: 2 }),
      ...open('Burdens', 'watch', 'secret'),
      ...open('Clues', 'search', 'decode'),
      ...(trade ? [pick('Trade'), ...open('Extra', 'hide', 'drift')] : open('Third', 'trace')),
      ...open('Support', 'fence', 'parry'),
      ...open('Leisure', 'float'),
    );
    expect(review.lines.map((l) => l.targetPoints)).toEqual([
      0,
      40,
      40,
      10,
      2,
      5,
      5,
      10,
      -15,
      -15,
      4,
      4,
      ...(trade ? [2, 2] : [4]),
      2,
      2,
      2,
    ]);
    expect(review.after.total).toBe(100);
  }
});

const mage = `Name: Mage
Points: 100
Plan:
  ST 9
  DX 11
  IQ 13
  HT 11
  HP 10
  Per 10
  FP 13
  Tongue — Any language, spoken Accented, written Accented
  Harbor Magery 2
  Choose 1 advantage:
    Memory — Tide Memory
    +1 to Will
  Spend −30 points:
    Oath — Wharf Oath
    Sight — Hazy Vision, with own Spectacles
    Secret — Hidden Debt
  Choose 2 spells:
    Main — Any spell, in college Mist, 4 points, up to 2 different
  Choose 10 spells:
    Other — Any spell, 1 point, up to 10 different
  Choose 2 skills:
    Studies — Any skill, tagged Academic, 2 points, up to 2 different
  Choose 1 skill:
    Sidearm — Reef Knife, at DX
    Coral Staff, at DX-1`;

it('B260 Mage: limited disadvantage, language and two plus ten spells; B66–67 aspected Magery', () => {
  const f = new Example();
  f.language('reef');
  f.trait('Harbor Magery', 5, {
    pointsPerLevel: 10,
    availableModifiers: [
      { name: 'Dark-Aspected', costType: 'percent', category: 'limitation', costValue: -50 },
    ],
  });
  f.trait('Tide Memory', 5);
  f.trait('Wharf Oath', -15);
  f.trait('Hazy Vision', -25, {
    availableModifiers: [
      { name: 'Spectacles', costType: 'percent', category: 'limitation', costValue: -60 },
    ],
  });
  f.trait('Hidden Debt', -5);
  const spells = Array.from({ length: 12 }, (_, i) => `mist${i}`);
  spells.forEach((name, i) => f.spell(name, i % 2 ? 'VH' : 'H'));
  f.skill('study', 'IQ', 'A', 2, 'points', { tags: ['Academic'] });
  f.skill('trance', 'Will', 'H', 2, 'points', { tags: ['Academic'] });
  f.skill('Reef Knife', 'DX', 'E', 1);
  f.skill('Coral Staff', 'DX', 'A', 1);
  // B260 explicitly permits higher levels and aspect limitations. At -50%
  // on levels only, Magery 4 costs the same as unmodified Magery 2.
  for (const line of ['Harbor Magery 2', 'Harbor Magery 4, with own Dark-Aspected']) {
    const { pick, open, purchase } = printed(f, mage.replace('Harbor Magery 2', line));
    const { review } = purchase(
      ...open('Tongue', 'reef'),
      pick('Memory'),
      pick('Oath'),
      pick('Sight'),
      pick('Secret'),
      ...open('Main', ...spells.slice(0, 2)),
      ...open('Other', ...spells.slice(2)),
      ...open('Studies', 'study', 'trance'),
      pick('Sidearm'),
    );
    expect(review.lines.map((l) => l.targetPoints)).toEqual([
      -10, 20, 60, 10, 2, -15, 6, 4, 25, 5, -15, -10, -5, 4, 4, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 2, 2,
      1,
    ]);
    expect(review.after.total).toBe(100);
    expect(review.lines[13]?.label).toContain(line.endsWith('2') ? 'IQ+2 [4]-15' : 'IQ+4 [4]-17');
  }
});

const soldier = `Name: Soldier of Fortune
Points: 100
Plan:
  ST 11
  DX 13
  IQ 11
  HT 11
  Spend 20 points:
    Strong — +1 to ST
    Hardy — +1 to HT
    Tough — +1 to +4 to HP
    Ward — Tide Ward 1 to 10
  Spend −35 points:
    Burdens — Any disadvantage, up to 3 different
  Primary — Choose 2 skills:
    Weapons — Any skill, in group Arms, 4 points, up to 2 different
  Secondary — Choose 1 skill:
    Guard — Harbor Shield, at DX+1
    Sand Knife, at DX+1
  Choose 1 skill:
    Travel — Any skill, in group Travel, 2 points
  Field Aid, at IQ
  Background — Choose 2 skills:
    Other — Any skill, tagged Outdoor, 1 point, up to 2 different`;

it('B260 Soldier of Fortune: signed pools and two separate secondary choices', () => {
  const f = new Example();
  f.trait('Tide Ward', 0, { pointsPerLevel: 2, maxLevel: 10 });
  f.trait('storm', -15);
  f.trait('tide', -10);
  f.trait('debt', -10);
  for (const name of ['sabre', 'lance'])
    f.skill(name, 'DX', 'A', 4, 'points', { groups: ['Arms'] });
  f.skill('Harbor Shield', 'DX', 'E', 2);
  f.skill('Sand Knife', 'DX', 'E', 2);
  f.skill('march', 'HT', 'A', 2, 'points', { groups: ['Travel'] });
  f.skill('Field Aid', 'IQ', 'E', 1);
  for (const name of ['dive', 'swim']) f.skill(name, 'HT', 'E', 1, 'points', { tags: ['Outdoor'] });
  const { pick, open, purchase } = printed(f, soldier);
  for (const boost of ['Strong', 'Hardy']) {
    const { review } = purchase(
      pick(boost),
      pick('Tough', { value: 4 }),
      pick('Ward', { value: 1 }),
      ...open('Burdens', 'storm', 'tide', 'debt'),
      ...open('Weapons', 'sabre', 'lance'),
      pick('Guard'),
      ...open('Travel', 'march'),
      ...open('Other', 'dive', 'swim'),
    );
    expect(review.lines.map((l) => l.targetPoints)).toEqual([
      10, 60, 20, 10, 10, 8, 2, -15, -10, -10, 4, 4, 2, 2, 1, 1, 1,
    ]);
    expect(review.after.total).toBe(100);
  }
});

const warrior = `Name: Warrior
Points: 101
Plan:
  ST 12
  DX 12
  IQ 10
  HT 12
  Forge (Blades), at IQ-1
  Guard, at DX+2
  Choose 2 skills:
    Weapons — Any skill, in group Arms, Average, at DX+2, up to 2 different
  Choose up to 2 lenses:
    Lens Heroic, −9 points:
      +1 to IQ
      Plain Speech (6)
      Harbor Vow
      Command, at IQ
      Strategy, at IQ
    Lens Knight, +3 points:
      Income
      Rank 2
      Port Code
      Service
      Banners, at IQ-1
      Mount (Pony), at DX`;

const heroicKnight = `Name: Heroic Knight
Points: 95
Plan:
  ST 12
  DX 12
  IQ 11
  HT 12
  Rank 2
  Income
  Port Code
  Service
  Plain Speech (6)
  Harbor Vow
  Sabre, at DX+2
  Lance, at DX+2
  Mount (Pony), at DX
  Guard, at DX+2
  Command, at IQ
  Strategy, at IQ
  Forge (Blades), at IQ-1
  Banners, at IQ-1`;

it('B449 Warrior: filtered weapons and two separately priced lenses', () => {
  const f = new Example();
  const specializationPolicy = { kind: 'required_freeform' } as const;
  f.skill('Forge', 'IQ', 'A', 1, 'points', { specializationPolicy });
  f.skill('Guard', 'DX', 'E', 4);
  for (const name of ['sabre', 'lance'])
    f.skill(name, 'DX', 'A', 8, 'points', { groups: ['Arms'] });
  f.trait('Plain Speech', -10);
  f.trait('Harbor Vow', -15);
  f.skill('Command', 'IQ', 'A', 2);
  f.skill('Strategy', 'IQ', 'H', 4);
  f.trait('Income', 10);
  f.trait('Rank', 0, { pointsPerLevel: 5 });
  f.trait('Port Code', -15);
  f.trait('Service', -5);
  f.skill('Banners', 'IQ', 'A', 1);
  f.skill('Mount', 'DX', 'A', 2, 'points', { specializationPolicy });
  const { pick, open, purchase } = printed(f, warrior);
  const weapons = open('Weapons', 'sabre', 'lance');
  expect(purchase(...weapons).review.after.total).toBe(101);
  expect(purchase(...weapons, pick('Heroic')).review.after.total).toBe(92);
  expect(purchase(...weapons, pick('Knight')).review.after.total).toBe(104);
  const { review, writes } = purchase(...weapons, pick('Heroic'), pick('Knight'));
  expect(review.lines.map((l) => l.targetPoints)).toEqual([
    20, 40, 0, 20, 1, 4, 8, 8, 20, -20, -15, 2, 4, 10, 10, -15, -5, 1, 2,
  ]);
  expect(review.after.total).toBe(95);
  const direct = printed(f, heroicKnight).purchase();
  expect(direct.review.after.total).toBe(95);
  // Different authored rows generate different IDs. Compare actual purchases.
  const purchases = (changes: typeof writes) =>
    changes.map((w) => {
      if (w.kind === 'stats') return w.values;
      if (w.operation !== 'create') throw new Error('Expected a fresh purchase');
      return w.value;
    });
  const combined = purchases(writes);
  expect(combined).toHaveLength(direct.writes.length);
  for (const value of purchases(direct.writes)) expect(combined).toContainEqual(value);
});
