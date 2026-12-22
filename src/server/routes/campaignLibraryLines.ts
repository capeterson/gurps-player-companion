import type { EntryContext, EntryLine } from '../../shared/domain/entryText/contract.ts';
import { ENTRY_LINES } from '../../shared/domain/entryText/sections.ts';
import { LIBRARY_SECTIONS, type LibrarySectionKey } from '../../shared/schemas/campaignLibrary.ts';
import type { LibraryLineReference } from '../../shared/schemas/libraryEntryText.ts';

const FORMAT = [
  'Start with “Name: …”. Write one rule per line as “Label: text”, using only the labels listed for that kind of entry.',
  'A few lines run over several rows. Indent every row after the first by two spaces, as their examples do.',
  'After a blank line, everything is the description (for a book, its notes).',
  'Leave out a line when the entry has no such rule. Never write an empty line, “n/a” or “unknown”.',
  'Lines marked required must be present. Lines marked repeats may be written several times, once per rule.',
  'Names must match an entry in this library or in the same batch. Put double quotes around a name to keep one that is not there.',
  'Anything that is not understood completely is refused with its place in the text; nothing is guessed.',
];

const EXAMPLE_NAMES: Partial<Record<LibrarySectionKey, readonly string[]>> = {
  skills: ['First Aid', 'Physician', 'Naturalist', 'Broadsword', 'Karate', 'Shield'],
  traits: ['Magery'],
  spells: ['Fireball', 'Light'],
  items: ['Broadsword', 'Shortsword'],
  enchantments: ['Puissance', 'Accuracy'],
};
/** A small library for explaining refusals; only its names matter. */
const EXAMPLE_LIBRARY: EntryContext = {
  sources: [
    { id: '00000000-0000-4000-8000-0000000000b0', name: 'Basic Set', abbreviation: 'B' },
    { id: '00000000-0000-4000-8000-0000000000a0', name: 'Martial Arts', abbreviation: 'MA' },
  ],
  names: Object.fromEntries(
    LIBRARY_SECTIONS.map((section) => [section, EXAMPLE_NAMES[section] ?? []]),
  ) as unknown as EntryContext['names'],
  entries: (section) => (EXAMPLE_NAMES[section] ?? []).map((name) => ({ name })),
};

/**
 * Mistakes agents make when copying from a book, by line id, or by category and
 * line id where categories differ. The reader itself supplies each reason.
 */
export const COMMON_MISTAKES: Readonly<Record<string, readonly string[]>> = {
  rating: ['Mental/Hard', 'IQ-based, Average'],
  techLevel: ['varies'],
  specialties: ['Arctic, Desert, Jungle', 'see description'],
  specialtyDefaults: ['Perception−5'],
  'skills.defaults': ['Frist Aid−12', 'similar skills at −4', 'unknown'],
  'skills.prerequisites': ['Magery 0 recommended', 'none'],
  'traits.kind': ['Mental Advantage', 'Feature'],
  'traits.cost': ['varies', '15 points per level or 25 points'],
  'modifiers.cost': ['varies', '−20'],
  'spells.cost': ['varies', '1 to 3'],
  'items.cost': ['varies', '$100 to $200'],
  'items.attacks': ['sw+1 cut'],
  'items.covers': ['everything'],
  gives: ['a bonus to some rolls', '+2 to reactions from sailors, usually'],
  source: ['GURPS Basic Set, page 223', 'ZZ12'],
  edition: ['4th'],
  access: ['GM only', 'incomplete'],
};

function describeLine(
  section: LibrarySectionKey,
  line: EntryLine,
): LibraryLineReference['sections'][number]['lines'][number] {
  return {
    label: line.label,
    required: line.required !== undefined,
    repeats: line.repeats === true,
    names: [...(line.suggests ?? [])],
    examples: line.examples.map(({ text, means }) => ({
      text: text.replaceAll('\n', '\n  '),
      means,
    })),
    refused: (COMMON_MISTAKES[`${section}.${line.id}`] ?? COMMON_MISTAKES[line.id] ?? []).flatMap(
      (text) => {
        const read = line.read(text, EXAMPLE_LIBRARY, undefined);
        return read.ok ? [] : [{ text, because: read.problem.message }];
      },
    ),
  };
}

/** Every line an entry may have, straight from the registry the reader itself uses. */
export function libraryLineReferenceFor(
  sections: readonly LibrarySectionKey[] = LIBRARY_SECTIONS,
): LibraryLineReference {
  return {
    format: FORMAT,
    sections: sections.map((section) => ({
      section,
      // A line without examples only keeps older data readable; it is not offered.
      lines: ENTRY_LINES[section]
        .filter((line) => line.examples.length)
        .map((line) => describeLine(section, line)),
    })),
  };
}
