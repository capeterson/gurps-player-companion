import { legacyTraitCalculation } from '../calculation.ts';
import { type TraitCostLine, readTraitCost, sameRule, writeTraitCost } from '../ruleText.ts';
import { amount, explain, oneClause, what, when, word } from './clauses.ts';
import { plainLine, publicationLines, refused, ruleTagsLine, understood } from './common.ts';
import { type EntryFields, type EntryLine, entryLine } from './contract.ts';
import { givesLines } from './effects.ts';
import { traitOptionLines } from './traitOptions.ts';
import { plain } from './words.ts';

const KINDS = [
  ['advantage', 'Advantage'],
  ['disadvantage', 'Disadvantage'],
  ['perk', 'Perk'],
  ['quirk', 'Quirk'],
  ['language', 'Language'],
  ['cultural_familiarity', 'Cultural Familiarity'],
] as const;
const kindLine = entryLine<string>({
  id: 'kind',
  label: 'Type',
  owns: ['kind'],
  required: 'Advantage',
  examples: KINDS.map(([, label]) => ({ text: label, means: `Listed among ${label}s.` })),
  marks: oneClause((kind) =>
    explain([[what(KINDS.find(([value]) => value === kind)?.[1] ?? '', 'type')]]),
  ),
  rules: (entry) => [String(entry.kind)],
  write: (kind) => KINDS.find(([value]) => value === kind)?.[1] ?? null,
  read: (text) => {
    const wanted = plainLine(text).toLowerCase();
    const found = KINDS.find(([, label]) => label.toLowerCase() === wanted);
    return found
      ? understood(found[0])
      : refused(text, `Write one of: ${KINDS.map(([, label]) => label).join(', ')}.`);
  },
  fields: ([kind]) => ({ kind }),
});

/** The price a purchase uses; `null` when it is a formula no cost line can say. */
function costOf(entry: EntryFields): TraitCostLine | null {
  const basic = {
    basePoints: Number(entry.basePoints ?? 0),
    pointsPerLevel: (entry.pointsPerLevel as number | null | undefined) ?? null,
    maxLevel: (entry.maxLevel as number | null | undefined) ?? null,
  };
  if (entry.calculation == null) return basic;
  const { nodes, inputs } = entry.calculation as ReturnType<typeof legacyTraitCalculation>;
  const constant = (id: string) => {
    const node = nodes.find((item) => item.id === id);
    return node?.op === 'constant' && typeof node.value === 'number' ? node.value : null;
  };
  const level = inputs.find((input) => input.key === 'level');
  const top = level?.kind === 'number' ? level.max : null;
  const cost = {
    basePoints: constant('points') ?? Number.NaN,
    pointsPerLevel: constant('perLevel'),
    maxLevel: top === 99 && basic.maxLevel === null ? null : top,
  };
  const { basePoints, pointsPerLevel, maxLevel } = cost;
  return sameRule(legacyTraitCalculation(basePoints, pointsPerLevel, maxLevel), entry.calculation)
    ? cost
    : null;
}
const costLine = entryLine<TraitCostLine | null>({
  id: 'cost',
  label: 'Cost',
  owns: ['basePoints', 'pointsPerLevel', 'maxLevel', 'calculation'],
  required: '0 points',
  examples: [
    { text: '15 points', means: 'One fixed cost.' },
    { text: '5 points + 10/level', means: '5 points at level 0, then 10 for each level.' },
    { text: '2/level, up to level 4', means: 'Bought in levels, with a limit.' },
  ],
  marks: oneClause((cost) => {
    if (!cost) return null;
    const { basePoints, pointsPerLevel, maxLevel } = cost;
    return explain([
      [
        ...(basePoints || pointsPerLevel === null ? [amount(plain(basePoints), 'points')] : []),
        ...(basePoints && pointsPerLevel !== null ? [word('+')] : []),
        ...(pointsPerLevel === null ? [] : [amount(plain(pointsPerLevel), 'each level')]),
        ...(maxLevel === null ? [] : [when(`level ${maxLevel}`, 'up to')]),
      ],
    ]);
  }),
  rules: (entry) => [costOf(entry)],
  write: (cost) => (cost ? writeTraitCost(cost) : null),
  read: (text) => readTraitCost(text),
  // The stored formula sets what players pay, so it always follows the written cost.
  fields: ([cost]) =>
    cost
      ? {
          ...cost,
          calculation: legacyTraitCalculation(cost.basePoints, cost.pointsPerLevel, cost.maxLevel),
        }
      : {},
  check: (cost, entry, _text, stored) => {
    if (!cost || (stored && stored.kind === entry.kind && sameRule(costOf(stored), cost)))
      return null;
    const { basePoints, pointsPerLevel } = cost;
    const signs = [basePoints, pointsPerLevel ?? 0].filter(Boolean).map(Math.sign);
    const wrong = entry.kind === 'disadvantage' || entry.kind === 'quirk' ? 1 : -1;
    if (!signs.length || signs.some((sign) => sign !== wrong)) return null;
    if (wrong < 0 && entry.kind !== 'perk') return null;
    const text = writeTraitCost({
      ...cost,
      basePoints: 0 - basePoints,
      pointsPerLevel: pointsPerLevel === null ? null : 0 - pointsPerLevel,
    });
    return {
      message: `A ${entry.kind} ${wrong > 0 ? 'gives points back, so its cost has a minus sign' : 'costs points, so its cost has no minus sign'}.`,
      fixes: [{ label: `Use ${text}`, text }],
    };
  },
});

export const traitLines: readonly EntryLine[] = [
  kindLine,
  costLine,
  ...traitOptionLines,
  ...givesLines,
  ruleTagsLine((tag, context) =>
    context
      .entries('modifiers')
      .flatMap(({ name, applicability }) =>
        (
          applicability as { traitTags?: readonly string[] } | null | undefined
        )?.traitTags?.includes(tag)
          ? [{ text: String(name), link: { section: 'modifiers' as const, name: String(name) } }]
          : [],
      ),
  ),
  ...publicationLines,
];
