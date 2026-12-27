/** What each library category is called, how its list is grouped, and what one row says. */
import { locationLabel } from '../../../shared/constants/hitLocations.ts';
import { SKILL_ATTRIBUTES } from '../../../shared/constants/skills.ts';
import { TRAIT_KINDS } from '../../../shared/constants/traits.ts';
import type { EntryContext } from '../../../shared/domain/entryText/contract.ts';
import { MANEUVER_MOVEMENT_NAMES } from '../../../shared/domain/entryText/maneuvers.ts';
import { ENTRY_LINES } from '../../../shared/domain/entryText/sections.ts';
import { DIFFICULTY_NAMES } from '../../../shared/domain/entryText/skills.ts';
import { formatSigned } from '../../../shared/format/number.ts';
import type { LibrarySectionKey } from '../../../shared/schemas/campaignLibrary.ts';
import { pricingDisplayValue } from './pricingDisplay.ts';
import type { LocalLibrary } from './useLocalLibrary.ts';

export type LibraryRowOf<K extends LibrarySectionKey> = LocalLibrary[K][number];
export type LibraryRow = LibraryRowOf<LibrarySectionKey>;

interface SectionInfo<K extends LibrarySectionKey> {
  readonly label: string;
  readonly noun: string;
  readonly plural: string;
  /** Null lists the category alphabetically without headings. */
  readonly group: ((row: LibraryRowOf<K>) => string) | null;
  /** Known heading order; other headings follow alphabetically. */
  readonly groupOrder?: readonly string[];
  /** The one fact that tells entries of this category apart, beyond the heading. */
  readonly summary?: (row: LibraryRowOf<K>) => string;
  /** The entry's price or size, at the end of its row. */
  readonly value?: (row: LibraryRowOf<K>, context: EntryContext) => string;
  /** Lines that carry over to the next entry with "Add and start another", besides the book. */
  readonly keeps?: readonly string[];
  readonly deleteNote: string;
}

const capital = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);
const kindLabel = (kind: string) => capital(kind.replaceAll('_', ' '));
const count = (amount: number, noun: string) => `${amount} ${noun}${amount === 1 ? '' : 's'}`;
const minus = (text: string) => text.replaceAll('-', '−');

/** A line as it is printed, or null when it is unwritten or cannot be printed. */
export function printedLine(
  section: LibrarySectionKey,
  id: string,
  row: LibraryRow,
  context: EntryContext,
): string | null {
  const line = ENTRY_LINES[section].find((item) => item.id === id);
  const rule = line?.rules(row, context)[0];
  return line && rule !== undefined ? line.write(rule, context) : null;
}

function itemSummary(row: LibraryRowOf<'items'>): string {
  const attacks = (row.weaponData?.modes ?? []).flatMap((mode) =>
    mode.damage ? [minus(mode.damage)] : [],
  );
  if (attacks.length) return attacks.slice(0, 2).join(' · ');
  if (!row.armor) return '';
  const places = row.armor.locations.map((place) => locationLabel(place).toLowerCase());
  const shown =
    places.length > 3
      ? `${places.slice(0, 2).join(', ')} and ${places.length - 2} more`
      : places.join(', ');
  return [`DR ${row.armor.dr}`, shown].filter(Boolean).join(' · ');
}

const SECTIONS: { readonly [K in LibrarySectionKey]: SectionInfo<K> } = {
  sources: {
    label: 'Sources',
    noun: 'sourcebook',
    plural: 'sourcebooks',
    group: null,
    summary: (row) => row.abbreviation,
    deleteNote: 'Existing character costs remain unchanged.',
  },
  modifiers: {
    label: 'Modifiers',
    noun: 'modifier',
    plural: 'modifiers',
    group: (row) => (row.category === 'limitation' ? 'Limitations' : 'Enhancements'),
    keeps: ['category'],
    value: (row) => {
      const cost = pricingDisplayValue(row.calculation, 'modifier', Number.NaN);
      return cost === null || Number.isNaN(cost)
        ? ''
        : `${minus(formatSigned(cost))}${row.costType === 'percent' ? '%' : ''}`;
    },
    deleteNote: 'Existing character costs remain unchanged.',
  },
  races: {
    label: 'Races',
    noun: 'race',
    plural: 'races',
    group: (row) => (row.kind === 'lens' ? 'Lenses' : 'Races'),
    groupOrder: ['Races', 'Lenses'],
    keeps: ['kind'],
    value: (row) => minus(String(row.points)),
    deleteNote: 'Characters keep the race they own and its effects.',
  },
  traits: {
    label: 'Traits',
    noun: 'trait',
    plural: 'traits',
    group: (row) => kindLabel(row.kind),
    groupOrder: TRAIT_KINDS.map(kindLabel),
    keeps: ['kind'],
    value: (row, context) =>
      printedLine('traits', 'cost', row, context)?.replace(/ points?/, '') ?? 'Varies',
    deleteNote: 'Characters that have this trait keep it.',
  },
  skills: {
    label: 'Skills',
    noun: 'skill',
    plural: 'skills',
    group: (row) => (row.attribute === 'Per' ? 'Perception' : row.attribute),
    groupOrder: SKILL_ATTRIBUTES.map((attribute) =>
      attribute === 'Per' ? 'Perception' : attribute,
    ),
    summary: (row) =>
      `${row.attribute}/${DIFFICULTY_NAMES[row.difficulty]}${row.techLevelPolicy?.kind === 'required' ? ' · /TL' : ''}`,
    deleteNote: 'Characters that have this skill keep it.',
  },
  spells: {
    label: 'Spells',
    noun: 'spell',
    plural: 'spells',
    group: (row) => row.college?.trim() || 'No college',
    keeps: ['college'],
    summary: (row) => `IQ/${DIFFICULTY_NAMES[row.difficulty]}`,
    value: (row) => `${row.baseEnergyCost} energy`,
    deleteNote: 'Characters that know this spell keep it.',
  },
  items: {
    label: 'Items',
    noun: 'item',
    plural: 'items',
    group: (row) => capital(row.category.trim() || 'general'),
    keeps: ['category'],
    summary: itemSummary,
    value: (row) => {
      const cost = pricingDisplayValue(row.calculation, 'cost', Number(row.cost));
      return cost === null ? 'Varies' : `$${cost.toLocaleString('en-US')}`;
    },
    deleteNote: 'Characters that have this item keep it.',
  },
  languages: {
    label: 'Languages',
    noun: 'language',
    plural: 'languages',
    group: (row) => (row.isSignLanguage ? 'Sign languages' : 'Spoken languages'),
    groupOrder: ['Spoken languages', 'Sign languages'],
    deleteNote: 'Characters that know this language keep it.',
  },
  techniques: {
    label: 'Techniques',
    noun: 'technique',
    plural: 'techniques',
    group: (row) => row.defaultSkillName,
    summary: (row) => (row.difficulty === 'A' ? 'Average' : 'Hard'),
    deleteNote: 'Characters that have this technique keep it.',
  },
  maneuvers: {
    label: 'Maneuvers',
    noun: 'maneuver',
    plural: 'maneuvers',
    group: () => 'Campaign',
    summary: (row) => {
      const movement = row.mechanics?.movement;
      return movement ? MANEUVER_MOVEMENT_NAMES[movement.allowance] : '';
    },
    deleteNote: 'This maneuver will no longer be available for new declarations.',
  },
  styles: {
    label: 'Styles',
    noun: 'style',
    plural: 'styles',
    group: (row) => row.skills[0] ?? 'No skill',
    summary: (row) =>
      `${count(row.skills.length, 'skill')} · ${count(row.techniques.length, 'technique')}`,
    deleteNote: 'Characters keep the skills and techniques they learned from it.',
  },
  enchantments: {
    label: 'Enchantments',
    noun: 'enchantment',
    plural: 'enchantments',
    group: (row) =>
      ({ weapon: 'Weapons', armor: 'Armor', shield: 'Shields', any: 'Any item' })[
        row.applicability
      ],
    groupOrder: ['Weapons', 'Armor', 'Shields', 'Any item'],
    deleteNote: 'Items that already have this enchantment keep it.',
  },
  activeEffects: {
    label: 'Active Effects',
    noun: 'active effect',
    plural: 'active effects',
    group: (row) => row.tags[0]?.trim() || 'Untagged',
    summary: (row) =>
      row.duration.kind === 'indefinite'
        ? 'Lasts until ended'
        : `${row.duration.amount} ${row.duration.amount === 1 ? row.duration.kind.replace(/s$/, '') : row.duration.kind}`,
    deleteNote: 'Characters already under this effect keep it until it ends.',
  },
  buildTemplates: {
    label: 'Build templates',
    noun: 'build template',
    plural: 'build templates',
    group: (row) => row.tags[0]?.trim() || 'Untagged',
    value: (row) => {
      if (row.printedPoints != null) return minus(String(row.printedPoints));
      const varies = row.plan.nodes.some(({ kind }) => kind === 'choose' || kind === 'spend');
      return varies ? 'Varies' : '';
    },
    deleteNote: 'Characters built from it keep what they bought.',
  },
};

/** The category's facts for rows of any category; the caller pairs a row with its own section. */
export const sectionInfo = (section: LibrarySectionKey) =>
  SECTIONS[section] as unknown as SectionInfo<LibrarySectionKey>;

/** Categories in the order the library lists them. */
export const SECTION_ORDER = Object.keys(SECTIONS) as LibrarySectionKey[];
