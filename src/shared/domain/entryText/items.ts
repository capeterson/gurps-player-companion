import { type ItemTechLevel, legalityClass } from '../../schemas/equipmentRatings.ts';
import { formatItemTechLevel, parseItemTechLevel } from '../equipmentRatings.ts';
import { amount, explain, oneClause, what } from './clauses.ts';
import { plainLine, publicationLines, refused, understood } from './common.ts';
import type { EntryLine } from './contract.ts';
import { exactLine } from './exactLine.ts';
import { AMOUNT, amountOf, amountText } from './items/amounts.ts';
import { armorLines } from './items/armor.ts';
import { attackLines } from './items/attacks.ts';
import { magicLines } from './items/magic.ts';
import { priceLines } from './items/price.ts';

const categoryLine = exactLine<string>({
  id: 'category',
  label: 'Category',
  owns: ['category'],
  required: 'general',
  examples: [
    { text: 'weapon', means: 'Listed with the weapons.' },
    { text: 'armor', means: 'Only a heading. The DR line is what makes an item protect.' },
  ],
  marks: { plain: 'A list heading.' },
  rules: (entry) => [String(entry.category ?? '')],
  forms: (category) => (category && !/\n/.test(category) ? [category] : []),
  read: (text) =>
    text.trim().length > 40
      ? refused(text, 'Keep the category to 40 characters.', [], 40)
      : understood(text.trim()),
  fields: ([category]) => ({ category }),
});

interface Container {
  readonly isContainer: boolean;
  /** Pounds of contents that weigh nothing (Hideaway). It is not a limit on what fits. */
  readonly weightless: number;
}
const WEIGHTLESS = new RegExp(
  `^(?:other items\\s*[,;]\\s*(?:and\\s+)?)?(?:the\\s+)?first\\s+(?=[\\d.])(${AMOUNT})\\s*(?:lbs?|pounds?)\\.?\\s+(?:is\\s+|are\\s+)?(?:weightless|weighs? nothing)$`,
  'i',
);
const CAPACITY = new RegExp(
  `^(?:other items\\s*[,;]\\s*)?(?:up to\\s+)?(?=[\\d.])(${AMOUNT})\\s*(?:lbs?|pounds?)?\\.?(?:\\s+of\\s+.*)?$`,
  'i',
);
const holdsLine = exactLine<Container>({
  id: 'container',
  label: 'Holds',
  owns: ['isContainer', 'hideawayCapacityLbs'],
  examples: [
    { text: 'other items', means: 'A pack or pouch. Everything inside keeps its weight.' },
    {
      text: 'other items, the first 20 lb weightless',
      means:
        'Magic: 20 lb of what is inside is not carried weight. More still fits, at full weight.',
    },
  ],
  marks: oneClause(({ weightless }) =>
    explain([
      [
        what('Other items', 'holds'),
        ...(weightless ? [amount(`${amountText(weightless)} lb`, 'weightless')] : []),
      ],
    ]),
  ),
  rules: (entry) => {
    const isContainer = entry.isContainer === true;
    const weightless = Number(entry.hideawayCapacityLbs ?? 0);
    return isContainer || weightless ? [{ isContainer, weightless }] : [];
  },
  forms: ({ isContainer, weightless }) =>
    isContainer
      ? [`other items${weightless ? `, the first ${amountText(weightless)} lb weightless` : ''}`]
      : [],
  read: (text) => {
    const typed = plainLine(text);
    if (/^other items$/i.test(typed)) return understood({ isContainer: true, weightless: 0 });
    const found = WEIGHTLESS.exec(typed);
    if (found) {
      const weightless = amountOf(found[1] ?? '');
      return weightless <= 1_000_000
        ? understood({ isContainer: true, weightless })
        : refused(text, 'The highest weight is 1,000,000 lb.');
    }
    const limit = CAPACITY.exec(typed)?.[1];
    return limit
      ? refused(
          text,
          'How much fits is not tracked. Put the limit in the description, unless magic makes that weight vanish.',
          [
            { label: 'An ordinary container', text: 'other items' },
            {
              label: `Magic: the first ${limit} lb weigh nothing`,
              text: `other items, the first ${limit} lb weightless`,
            },
          ],
        )
      : refused(text, 'Write “other items”.', [
          { label: 'Use “other items”', text: 'other items' },
        ]);
  },
  fields: ([container]) => ({
    isContainer: container?.isContainer ?? false,
    hideawayCapacityLbs: container?.weightless ?? 0,
  }),
});

const lightenedLine = exactLine<number>({
  id: 'lightened',
  label: 'Lightened',
  owns: ['weightReductionPercent'],
  examples: [{ text: '25%', means: 'Magic: armor or a shield weighs 25% less while in use.' }],
  marks: oneClause((percent) =>
    explain([[what('Weight', 'item'), amount(`${percent}%`, 'lighter')]]),
  ),
  rules: (entry) => {
    const percent = Number(entry.weightReductionPercent ?? 0);
    return percent ? [percent] : [];
  },
  forms: (percent) => [`${percent}%`],
  read: (text) => {
    const typed = /^(?:by\s+)?(\d{1,3})\s*%$/i.exec(plainLine(text));
    return typed && Number(typed[1]) <= 100
      ? understood(Number(typed[1]))
      : refused(text, 'Write a percentage from 0 to 100, such as “25%”.');
  },
  fields: ([percent]) => ({ weightReductionPercent: percent ?? 0 }),
});

const techLevelLine = exactLine<ItemTechLevel>({
  id: 'techLevel',
  label: 'Tech level',
  owns: ['techLevel'],
  examples: [
    { text: '3', means: 'One tech level.' },
    { text: '8–10', means: 'A range of tech levels.' },
  ],
  marks: { plain: 'Printed for reference. Does not limit equipment availability.' },
  rules: (entry) => (entry.techLevel == null ? [] : [entry.techLevel as ItemTechLevel]),
  forms: (value) => [formatItemTechLevel(value)],
  read: (text) => {
    try {
      const value = parseItemTechLevel(text);
      return value ? understood(value) : refused(text, 'Write a level or remove the line.');
    } catch (error) {
      if (!(error instanceof Error)) throw error;
      return refused(text, error.message);
    }
  },
  fields: ([value]) => ({ techLevel: value ?? null }),
});

const superscienceLine = exactLine<true>({
  id: 'superscience',
  label: 'Superscience',
  owns: ['superscience'],
  examples: [{ text: 'Yes', means: 'The source marks this item as superscience.' }],
  marks: { plain: 'Printed for reference. Independent of the item’s tech level.' },
  rules: (entry) => (entry.superscience === true ? [true] : []),
  forms: () => ['Yes'],
  read: (text) =>
    /^(?:yes|\^)$/i.test(text.trim())
      ? understood(true)
      : refused(text, 'Write “Yes” for superscience, or leave out this line.'),
  fields: ([value]) => ({ superscience: value ?? false }),
});

const legalityClassLine = exactLine<number>({
  id: 'legalityClass',
  label: 'Legality class',
  owns: ['legalityClass'],
  examples: [{ text: '3', means: 'The equipment’s rating, not a local verdict.' }],
  marks: { plain: 'Printed for reference. Does not determine what is legal.' },
  rules: (entry) => (typeof entry.legalityClass === 'number' ? [entry.legalityClass] : []),
  forms: (rating) => [String(rating)],
  read: (text) => {
    const written = /^(?:LC\s*)?([0-4])$/i.exec(text.trim());
    const rating = legalityClass.safeParse(written ? Number(written[1]) : null);
    return rating.success
      ? understood(rating.data)
      : refused(text, 'Write a legality class from 0 to 4, such as “3”.');
  },
  fields: ([value]) => ({ legalityClass: value ?? null }),
});

export const itemLines: readonly EntryLine[] = [
  categoryLine,
  ...priceLines,
  ...attackLines,
  ...armorLines,
  lightenedLine,
  holdsLine,
  ...magicLines,
  techLevelLine,
  superscienceLine,
  legalityClassLine,
  ...publicationLines,
];
