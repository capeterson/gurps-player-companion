import type { CalculationDefinitionV1 } from '../../../schemas/calculation.ts';
import { evaluateCalculation, fixedCalculation, nodeChildren } from '../../calculation.ts';
import { amount as box, explain, oneClause } from '../clauses.ts';
import { refused, understood } from '../common.ts';
import type { EntryFields, EntryLine } from '../contract.ts';
import { exactLine } from '../exactLine.ts';
import { AMOUNT, amountOf, amountText } from './amounts.ts';

type Priced = 'cost' | 'weightLbs';
const other = (field: Priced): Priced => (field === 'cost' ? 'weightLbs' : 'cost');

/** What a buyer is charged or carries today; null when a formula decides it. */
function amountIn(entry: EntryFields, field: Priced): number | null {
  const calculation = entry.calculation as CalculationDefinitionV1 | null | undefined;
  if (!calculation) return Number(entry[field] ?? 0);
  const output = calculation.outputs.find((item) => item.key === field);
  const node = calculation.nodes.find((item) => item.id === output?.node);
  if (!output || node?.op !== 'constant') return null;
  try {
    const fixed = { ...calculation, inputs: [], tables: [], nodes: [node], outputs: [output] };
    return evaluateCalculation(fixed, {})[field] ?? null;
  } catch {
    // The formula itself fails, so nobody can be charged this amount.
    return null;
  }
}

/** Sets one amount and the formula that charges it, leaving the other amount as it is. */
function withAmount(entry: EntryFields, field: Priced, value: number): EntryFields {
  const calculation = entry.calculation as CalculationDefinitionV1 | null | undefined;
  const kept = amountIn(entry, other(field));
  const fixed = (amounts: Record<Priced, number>) =>
    fixedCalculation({
      cost: { value: amounts.cost, unit: 'currency' },
      weightLbs: { value: amounts.weightLbs, unit: 'pounds' },
    });
  if (kept !== null || !calculation) {
    const amounts = { [field]: value, [other(field)]: kept ?? 0 } as Record<Priced, number>;
    return { ...amounts, calculation: fixed(amounts) };
  }
  // The other amount follows a formula, which stays; only this output becomes a plain number.
  const ids = new Set(calculation.nodes.map((node) => node.id));
  let id: string = field;
  for (let n = 2; ids.has(id); n++) id = `${field}-${n}`;
  const outputs = [
    ...calculation.outputs.filter((output) => output.key !== field),
    ...fixed({ cost: value, weightLbs: value })
      .outputs.filter((output) => output.key === field)
      .map((output) => ({ ...output, node: id })),
  ];
  const replaced = calculation.outputs.find((output) => output.key === field)?.node;
  const used = new Set([
    ...outputs.map((output) => output.node),
    ...calculation.nodes.flatMap(nodeChildren),
  ]);
  return {
    [field]: value,
    calculation: {
      ...calculation,
      nodes: [
        ...calculation.nodes.filter((node) => node.id !== replaced || used.has(node.id)),
        { id, op: 'constant' as const, value },
      ],
      outputs,
    },
  };
}

const COST = new RegExp(`^\\$?\\s*(?=[\\d.])(${AMOUNT})\\s*([KMB]?)$`, 'i');
const THOUSANDS: Readonly<Record<string, string>> = { '': '', K: 'e3', M: 'e6', B: 'e9' };
const MAX_COST = 100_000_000_000;
const costLine = exactLine<number | null>({
  id: 'cost',
  label: 'Cost',
  owns: ['cost', 'calculation'],
  required: '$0',
  examples: [
    { text: '$285', means: 'What one costs.' },
    { text: '$0.50', means: 'Cents are fine.' },
    { text: '$20K', means: 'K is thousands, as books print it.' },
  ],
  marks: oneClause((cost) =>
    cost === null ? null : explain([[box(`$${amountText(cost)}`, 'cost')]]),
  ),
  rules: (entry) => [amountIn(entry, 'cost')],
  forms: (cost) => (cost === null ? [] : [`$${amountText(cost)}`]),
  read: (text) => {
    const typed = text.trim().replace(/(?:\s+each)?\s*\.?$/i, '');
    if (/^free$/i.test(typed)) return understood(0);
    const found = COST.exec(typed);
    if (!found) return refused(text, 'Write one price in dollars, such as “$285” or “$1,250.50”.');
    const cost = Number(
      `${amountOf(found[1] ?? '')}${THOUSANDS[(found[2] ?? '').toUpperCase()] ?? ''}`,
    );
    return cost <= MAX_COST ? understood(cost) : refused(text, 'The highest price is $100B.');
  },
  fields: ([cost], entry) => withAmount(entry, 'cost', cost ?? 0),
});

const POUNDS = '(?:lbs?|pounds?|#)\\.?';
const WEIGHT = new RegExp(`^(?=[\\d.])(${AMOUNT})\\s*(?:${POUNDS})?$`, 'i');
/** "2.6/0.6": a weapon and a load of its ammunition. */
const WITH_AMMO = new RegExp(
  `^(?=[\\d.])(${AMOUNT})\\s*/\\s*(?=[\\d.])${AMOUNT}\\s*(?:${POUNDS})?$`,
  'i',
);
const OUNCES = new RegExp(`^(?=[\\d.])(${AMOUNT})\\s*(?:oz|ounces?)\\.?$`, 'i');
const weightLine = exactLine<number | null>({
  id: 'weight',
  label: 'Weight',
  owns: ['weightLbs'],
  required: '0 lb',
  examples: [
    { text: '13.5 lb', means: 'What one weighs, in pounds.' },
    { text: 'neg.', means: 'Too light to count.' },
  ],
  marks: oneClause((weight) =>
    weight === null ? null : explain([[box(`${amountText(weight)} lb`, 'weight')]]),
  ),
  rules: (entry) => [amountIn(entry, 'weightLbs')],
  forms: (weight) => (weight === null ? [] : [`${amountText(weight)} lb`]),
  read: (text) => {
    const typed = text.trim();
    if (/^neg(?:\.|ligible)?$/i.test(typed)) return understood(0);
    const found = WEIGHT.exec(typed) ?? WEIGHT.exec(typed.replace(/\s*\.$/, ''));
    if (found) {
      const weight = amountOf(found[1] ?? '');
      return weight <= 1_000_000
        ? understood(weight)
        : refused(text, 'The highest weight is 1,000,000 lb.');
    }
    const loaded = WITH_AMMO.exec(typed);
    if (loaded) {
      const alone = `${amountText(amountOf(loaded[1] ?? ''))} lb`;
      return refused(
        text,
        'Write the weight of the weapon alone. Its ammunition is an item of its own.',
        [{ label: `Use ${alone}`, text: alone }],
      );
    }
    const ounces = OUNCES.exec(typed);
    const pounds = ounces ? `${amountText(amountOf(ounces[1] ?? '') / 16)} lb` : '';
    return refused(
      text,
      'Write one weight in pounds, such as “13.5 lb”.',
      ounces ? [{ label: `Use ${pounds}`, text: pounds }] : [],
    );
  },
  fields: ([weight], entry) => withAmount(entry, 'weightLbs', weight ?? 0),
});

const quantityLine = exactLine<number>({
  id: 'quantity',
  label: 'Quantity',
  owns: ['defaultQuantity'],
  examples: [
    { text: '20', means: 'Added twenty at a time, such as arrows. Cost and weight stay per item.' },
  ],
  marks: oneClause((quantity) => explain([[box(amountText(quantity), 'at a time')]])),
  rules: (entry) => {
    const quantity = Number(entry.defaultQuantity ?? 1);
    return quantity === 1 ? [] : [quantity];
  },
  forms: (quantity) => [amountText(quantity)],
  read: (text) => {
    const typed = text.trim().replace(/\s*\.$/, '');
    const quantity = /^(?:\d{1,3}(?:,\d{3})+|\d+)$/.test(typed) ? amountOf(typed) : Number.NaN;
    return quantity <= 1_000_000
      ? understood(quantity)
      : refused(text, 'Write how many are added at once, such as “20”.');
  },
  fields: ([quantity]) => ({ defaultQuantity: quantity ?? 1 }),
});

export const priceLines: readonly EntryLine[] = [costLine, weightLine, quantityLine];
