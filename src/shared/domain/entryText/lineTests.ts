/** Shared by the tests of single lines: a library to read in, and seeded random choices. */
import { LIBRARY_SECTIONS, type LibrarySectionKey } from '../../schemas/campaignLibrary.ts';
import type { EntryContext, EntryFields } from './contract.ts';

export function libraryOf(
  entries: Partial<Record<LibrarySectionKey, readonly EntryFields[]>>,
  sources: EntryContext['sources'] = [],
): EntryContext {
  return {
    sources,
    names: Object.fromEntries(
      LIBRARY_SECTIONS.map((section) => [
        section,
        (entries[section] ?? []).map((entry) => String(entry.name)),
      ]),
    ) as unknown as EntryContext['names'],
    entries: (section) => entries[section] ?? [],
  };
}

export function choices(seed: number) {
  let state = seed;
  const random = () => {
    state = (Math.imul(state ^ (state >>> 15), 1 | state) + 0x6d2b79f5) | 0;
    return ((state ^ (state >>> 14)) >>> 0) / 4294967296;
  };
  const int = (min: number, max: number) => min + Math.floor(random() * (max - min + 1));
  const pick = <T>(items: readonly T[]) => items[int(0, items.length - 1)] as T;
  const maybe = <T>(make: () => T) => (random() < 0.4 ? make() : undefined);
  const list = <T>(max: number, make: () => T) => Array.from({ length: int(0, max) }, make);
  return { int, pick, maybe, list };
}

// Examples name well-known rules, so they are read in a library that has them.
const known: Partial<Record<LibrarySectionKey, EntryFields[]>> = {
  skills: [
    { name: 'First Aid', attribute: 'IQ', difficulty: 'E' },
    { name: 'Physician', attribute: 'IQ', difficulty: 'H' },
    { name: 'Naturalist', attribute: 'IQ', difficulty: 'H' },
    { name: 'Broadsword', attribute: 'DX', difficulty: 'A' },
    { name: 'Karate', attribute: 'DX', difficulty: 'H' },
    { name: 'Thaumatology', attribute: 'IQ', difficulty: 'VH' },
    { name: 'Shield', attribute: 'DX', difficulty: 'E' },
  ],
  traits: [
    { name: 'Magery', kind: 'advantage' },
    { name: 'Night Vision', kind: 'advantage' },
  ],
  spells: [{ name: 'Fireball' }, { name: 'Light' }],
  items: [{ name: 'Broadsword' }, { name: 'Shortsword' }],
  enchantments: ['Puissance', 'Accuracy'].map((name, index) => ({
    id: `00000000-0000-4000-8000-0000000000e${index}`,
    name,
    source: null,
    revision: 1,
    applicability: 'weapon',
    effects: [],
    levels: [1, 2, 3].map((level) => ({ level, effects: [] })),
    stackingPolicy: { kind: 'stack' },
  })),
  techniques: [
    { name: 'Kicking', defaultSkillName: 'Karate', difficulty: 'H', defaultModifier: -2 },
  ],
  languages: [{ name: 'Latin' }],
  races: [
    {
      name: 'Elf',
      kind: 'race',
      traits: [{ key: 'night-vision', name: 'Night Vision', points: 5 }],
    },
    { name: 'Dwarf', kind: 'race' },
  ],
};
export const exampleLibrary = libraryOf(known, [
  { id: '00000000-0000-4000-8000-0000000000b0', name: 'Basic Set', abbreviation: 'B' },
  { id: '00000000-0000-4000-8000-0000000000a0', name: 'Martial Arts', abbreviation: 'MA' },
]);
