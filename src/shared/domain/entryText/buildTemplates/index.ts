/** The lines of a build template, in the order an entry prints them. */
import type { BuildPlanV1 } from '../../../schemas/buildTemplate.ts';
import { publicationLines, refused, tagsLine, understood } from '../common.ts';
import { type EntryLine, entryLine } from '../contract.ts';
import { exactLine } from '../exactLine.ts';
import { numeric, plain } from '../words.ts';
import type { ReadBuildPlan, WriteBuildPlan } from './contract.ts';
import { markPlan, planTree, readPlan, writePlan } from './plan.ts';

export { markPlan, readPlan, writePlan };

export const pointsLine: EntryLine = entryLine<number>({
  id: 'points',
  label: 'Points',
  owns: ['printedPoints'],
  examples: [
    { text: '100', means: 'The price the book prints for the plan as written.' },
    { text: '−25', means: 'A plan that is worth less than nothing.' },
  ],
  marks: { plain: 'The printed price. The app charges for what is bought.' },
  rules: (entry) => (typeof entry.printedPoints === 'number' ? [entry.printedPoints] : []),
  write: plain,
  read: (text) => {
    const found = /^([+\-−–]?\d+)(?:\s*(?:points?|pts?))?\s*\.?$/i.exec(text.trim());
    const points = found ? numeric(found[1] as string) : Number.NaN;
    return Number.isSafeInteger(points)
      ? understood(points)
      : refused(text, 'Write a whole number of points, such as “100”.');
  },
  fields: ([points]) => ({ printedPoints: points ?? null }),
});

const read: ReadBuildPlan = (text, context, stored) => readPlan(text, context, stored);
const write: WriteBuildPlan = (plan, context) => writePlan(plan, context);

export const planLine: EntryLine = exactLine<BuildPlanV1>({
  id: 'plan',
  label: 'Plan',
  owns: ['plan'],
  required: '',
  block: true,
  suggests: ['traits', 'skills', 'spells', 'languages', 'modifiers'],
  examples: [
    {
      text: 'DX +1 or better\nChoose 1:\n  First Aid, 4 points\n  Broadsword, at DX+1',
      means: 'Buy one level of DX, then pick one of two skills.',
    },
    {
      text: 'Spend −20 points:\n  −1 to ST\n  −1 to HT\n  −1 to DX',
      means: 'Spend a pool on lowered attributes.',
    },
    {
      text: 'IQ 13\nPer 10\nCheck: Magery 1',
      means: 'Scores to reach, and something the finished character must have.',
    },
    {
      text: 'Choose up to 1 lens:\n  Lens Veteran, −10 points:\n    ST −1',
      means: 'An optional package of changes.',
    },
  ],
  marks: ({ text, context }) => markPlan(text, context),
  rules: (entry) => (entry.plan ? [entry.plan as BuildPlanV1] : []),
  forms: (plan, context) => {
    const text = write(plan, context);
    return text === null ? [] : [text];
  },
  shown: planTree,
  overStored: true,
  read,
  fields: ([plan]) => ({ plan: plan ?? null }),
});

export const buildTemplateLines: readonly EntryLine[] = [
  pointsLine,
  planLine,
  tagsLine,
  ...publicationLines,
];
