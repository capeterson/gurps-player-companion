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

export const itemLines: readonly EntryLine[] = [
  categoryLine,
  ...priceLines,
  ...attackLines,
  ...armorLines,
  lightenedLine,
  holdsLine,
  ...magicLines,
  ...publicationLines,
];
