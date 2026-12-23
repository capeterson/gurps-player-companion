import { findSpellDuration } from '../effectDuration.ts';
import { amount, explain, oneClause } from './clauses.ts';
import { plainLine, publicationLines, refused, understood } from './common.ts';
import type { EntryLine } from './contract.ts';
import { choiceLine, exactLine, proseLine } from './exactLine.ts';

interface CastingCost {
  readonly cast: number;
  /** Null when the spell cannot be maintained; 0 when that is free. */
  readonly maintain: number | null;
}
const COST =
  /^(\d+)(?:\s+(?:energy|fp|points?))?(?:\s+to\s+cast)?(?:(?:\s*[.,;]\s*(?:and\s+)?|\s+and\s+)(?:(\d+)|(?:the\s+)?(same)|(free))(?:\s+(?:energy|fp|points?))?\s+to\s+maintain|\s*[.,;]\s*(?:it\s+)?(?:cannot|can\u2019t|can't)\s+be\s+maintained)?$/i;
const costLine = exactLine<CastingCost>({
  id: 'cost',
  label: 'Cost',
  owns: ['baseEnergyCost', 'maintenanceCost'],
  required: '1 to cast',
  examples: [
    { text: '1 to cast, 1 to maintain', means: 'Pay 1 more energy to renew it when it runs out.' },
    { text: '3 to cast', means: 'It cannot be maintained.' },
    { text: '4 to cast, 0 to maintain', means: 'It is kept going for free.' },
  ],
  marks: oneClause(({ cast, maintain }) =>
    explain([
      [amount(cast, 'to cast'), ...(maintain === null ? [] : [amount(maintain, 'to maintain')])],
    ]),
  ),
  rules: (entry) => [
    {
      cast: Number(entry.baseEnergyCost ?? 1),
      maintain: (entry.maintenanceCost as number | null | undefined) ?? null,
    },
  ],
  forms: ({ cast, maintain }) => [
    `${cast} to cast${maintain === null ? '' : `, ${maintain} to maintain`}`,
  ],
  read: (text) => {
    const typed = COST.exec(plainLine(text));
    if (!typed)
      return refused(
        text,
        'Write one number for each, such as “1 to cast, 1 to maintain”. A cost that varies belongs in the description.',
      );
    const cast = Number(typed[1]);
    const maintain = typed[2] ? Number(typed[2]) : typed[3] ? cast : typed[4] ? 0 : null;
    return cast <= 99 && (maintain ?? 0) <= 99
      ? understood({ cast, maintain })
      : refused(text, 'The highest cost is 99 energy.');
  },
  fields: ([cost]) => ({
    baseEnergyCost: cost?.cast ?? 1,
    maintenanceCost: cost?.maintain ?? null,
  }),
});

export const spellLines: readonly EntryLine[] = [
  choiceLine({
    id: 'difficulty',
    label: 'Difficulty',
    field: 'difficulty',
    required: 'Hard',
    choices: [
      ['H', 'Hard'],
      ['VH', 'Very Hard'],
    ],
    examples: [
      { text: 'Hard', means: 'Learned as an IQ/Hard skill, like most spells.' },
      { text: 'Very Hard', means: 'Learned as an IQ/Very Hard skill.' },
    ],
    caption: 'difficulty',
  }),
  proseLine({
    id: 'college',
    label: 'College',
    field: 'college',
    max: 80,
    examples: [{ text: 'Light & Darkness', means: 'The group of magic it belongs to.' }],
    marks: { plain: 'Listed and searched. No rule reads a college.' },
  }),
  costLine,
  proseLine({
    id: 'castingTime',
    label: 'Time to cast',
    field: 'castingTime',
    max: 40,
    examples: [{ text: '2 seconds', means: 'How long the caster concentrates.' }],
    marks: { plain: 'Shown to the caster. Nothing counts it.' },
  }),
  proseLine({
    id: 'duration',
    label: 'Duration',
    field: 'duration',
    max: 40,
    examples: [{ text: '1 minute', means: 'How long it lasts before it must be maintained.' }],
    // The encounter tracker fills in the first time it finds, and nothing else.
    marks: ({ text }) => {
      const found = findSpellDuration(text);
      if (!found) return [];
      const { start, end } = found;
      return [{ start, end, breakdown: explain([[amount(text.slice(start, end), 'lasts')]]) }];
    },
  }),
  proseLine({
    id: 'prerequisites',
    label: 'Prerequisites',
    field: 'prerequisites',
    max: 2000,
    examples: [
      {
        text: 'Magery 1 and Create Fire',
        means: 'For the reader. The app does not check who learns the spell.',
      },
    ],
    marks: { plain: 'Nothing checks who learns a spell.' },
  }),
  ...publicationLines,
];
