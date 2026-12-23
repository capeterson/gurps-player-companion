/**
 * What an enhancement or limitation costs, as a book prints it: "−20%",
 * "−5% per level", "+5 points", "Hearing −10%, Vision −20%". The stored rule is
 * a small calculation; one that says more than this has no text.
 */
import type { CalculationDefinitionV1, CalculationNode } from '../../schemas/calculation.ts';
import { fixedCalculation } from '../calculation.ts';
import { type RuleRead, sameRule } from '../ruleText.ts';
import { type Part, amount as box, when, word } from './clauses.ts';
import type { Misfit } from './contract.ts';
import { type LineReader, readLine } from './effects.ts';
import { quoted } from './exactLine.ts';
import { fold, plain, signed } from './words.ts';

export type CostType = 'percent' | 'flat';
type Unit = 'level' | 'dice' | 'count' | 'divisor';
interface Steps {
  readonly min: number;
  readonly max: number;
  readonly step: number;
  /** Filled in to start with. */
  readonly usual?: number | undefined;
}
export type Cost =
  | { readonly kind: 'fixed'; readonly value: number }
  | ({
      readonly kind: 'each';
      readonly base: number;
      readonly each: number;
      readonly unit: Unit;
    } & Steps)
  | ({ readonly kind: 'range' } & Steps)
  | {
      readonly kind: 'choice';
      readonly options: readonly { readonly label: string; readonly value: number }[];
      readonly usual?: string | undefined;
    };
export interface ModifierCost {
  readonly costType: CostType;
  readonly cost: Cost;
}

const LOWEST = -200;
const HIGHEST = 100_000;
const MOST = 99;
const UNITS = [
  ['level', 'per level'],
  ['dice', 'per die'],
  ['count', 'each'],
  ['divisor', 'per divisor'],
] as const satisfies readonly (readonly [Unit, string])[];

// ----------------------------------------------------------------- printing

const amount = (value: number, costType: CostType) =>
  costType === 'percent'
    ? `${signed(value)}%`
    : `${signed(value)} ${Math.abs(value) === 1 ? 'point' : 'points'}`;
const PLAIN_LABEL = /^(?!usually\b)[\p{L}\p{N}][^",;:\\]*$/iu;
export function costForms({ costType, cost }: ModifierCost): readonly string[] {
  if (cost.kind === 'fixed') return [amount(cost.value, costType)];
  if (cost.kind === 'choice')
    return [false, true].map((quote) => {
      const name = (label: string) => (quote || !PLAIN_LABEL.test(label) ? quoted(label) : label);
      return [
        ...cost.options.map(({ label, value }) => `${name(label)} ${amount(value, costType)}`),
        ...(cost.usual === undefined ? [] : [`usually ${name(cost.usual)}`]),
      ].join(', ');
    });
  const range = cost.kind === 'range';
  const parts = [
    range
      ? `${amount(cost.min, costType)} to ${amount(cost.max, costType)}`
      : `${cost.base ? `${amount(cost.base, costType)} plus ` : ''}${amount(cost.each, costType)} ${
          UNITS.find(([unit]) => unit === cost.unit)?.[1]
        }`,
  ];
  if (!range && cost.min !== 1) parts.push(`from ${plain(cost.min)} to ${plain(cost.max)}`);
  else if (!range && cost.max !== MOST)
    parts.push(`up to ${cost.unit === 'level' ? 'level ' : ''}${cost.max}`);
  if (cost.step !== 1)
    parts.push(`in steps of ${cost.step}${range && costType === 'percent' ? '%' : ''}`);
  if (cost.usual !== undefined)
    parts.push(`usually ${range ? amount(cost.usual, costType) : plain(cost.usual)}`);
  return [parts.join(', ')];
}

const EACH: Readonly<Record<Unit, string>> = {
  level: 'each level',
  dice: 'each die',
  count: 'each',
  divisor: 'each divisor',
};
/** What a modifier costs, one row for each choice the player has. */
export function costParts({ costType, cost }: ModifierCost): readonly (readonly Part[])[] {
  const price = (value: number, caption = 'cost') =>
    box(costType === 'percent' ? `${signed(value)}%` : signed(value), caption);
  const flat = costType === 'flat' ? 'points' : 'cost';
  if (cost.kind === 'fixed') return [[price(cost.value, flat)]];
  if (cost.kind === 'choice')
    return cost.options.map(({ label, value }) => [
      {
        is: 'what',
        items: [{ text: label }],
        caption: label === cost.usual ? 'usual choice' : 'choice',
      },
      price(value, flat),
    ]);
  const steps = cost.step === 1 ? [] : [when(`steps of ${cost.step}`, 'in')];
  if (cost.kind === 'range')
    return [
      [
        box(`${amount(cost.min, costType)} to ${amount(cost.max, costType)}`, 'cost'),
        ...steps,
        ...(cost.usual === undefined ? [] : [when(amount(cost.usual, costType), 'usually')]),
      ],
    ];
  return [
    [
      ...(cost.base ? [price(cost.base, flat), word('+')] : []),
      price(cost.each, EACH[cost.unit]),
      ...(cost.min === 1 && cost.max === MOST
        ? []
        : [
            when(
              `${plain(cost.min)} to ${plain(cost.max)}`,
              cost.unit === 'level' ? 'levels' : 'range',
            ),
          ]),
      ...steps,
      ...(cost.usual === undefined ? [] : [when(plain(cost.usual), 'usually')]),
    ],
  ];
}

// ------------------------------------------------------------------ reading

const AMOUNT = /([+\-−–]?)\s*(\d+(?:\.\d+)?)\s*(%|percent\b|points?\b|pts?\b)/iy;
const NUMBER = /[−–-]?\d+(?:\.\d+)?/y;
const LABEL = /[^",;:“”]+?(?=\s*[+\-−–]\s*\d+(?:\.\d+)?\s*(?:%|percent\b|points?\b|pts?\b))/iy;
const HELP =
  'Write a cost such as “−20%”, “−5% per level”, “+5 points” or “Hearing −10%, Vision −20%”.';
const number = (text: string) => Number(text.replace(/[−–]/g, '-'));

function readAmount(reader: LineReader): { value: number; costType: CostType } {
  reader.space();
  const start = reader.pos;
  const found = reader.take(AMOUNT);
  if (!found) {
    const bare = reader.peek(/[+\-−–]\s*\d+(?:\.\d+)?(?![\d%])/y);
    if (bare)
      reader.fail('Say whether this is a percentage or points.', start, start + bare[0].length, [
        { label: `${bare[0]}%`, text: `${bare[0]}%` },
        { label: `${bare[0]} points`, text: `${bare[0]} points` },
      ]);
    return reader.fail(HELP, start);
  }
  const size = Number(found[2]);
  const costType = /^%|^percent/i.test(found[3] ?? '') ? 'percent' : 'flat';
  if (!found[1] && size !== 0)
    reader.fail('Does this add to the cost or lower it?', start, reader.pos, [
      { label: 'Lower it', text: amount(-size, costType) },
      { label: 'Add to it', text: amount(size, costType) },
    ]);
  const value = size !== 0 && found[1] !== '+' ? -size : size;
  if (value < LOWEST || value > HIGHEST)
    reader.fail('A modifier runs from −200 to +100000.', start, reader.pos);
  return { value, costType };
}
function same(reader: LineReader, first: CostType, next: CostType, start: number) {
  if (first !== next) reader.fail('Use only percentages, or only points.', start, reader.pos);
}
function readChoice(reader: LineReader): ModifierCost {
  const options: { label: string; value: number }[] = [];
  let costType: CostType | undefined;
  let usual: string | undefined;
  const label = () => {
    const kept = reader.quoted();
    return (kept ?? reader.take(LABEL)?.[0] ?? '').trim().replace(/\s+/g, ' ');
  };
  for (;;) {
    reader.space();
    const start = reader.pos;
    if (options.length && reader.take(/usually\b/iy)) {
      const named = reader.quoted() ?? reader.take(/[^",;:“”]+/y)?.[0].trim() ?? '';
      usual = options.find((option) => fold(option.label) === fold(named))?.label;
      if (usual === undefined) reader.fail(`${named || 'This'} is not one of the choices.`, start);
      break;
    }
    const name = label();
    if (!name)
      reader.fail(
        options.length ? 'Write each choice with its cost, such as “Vision −20%”.' : HELP,
        start,
      );
    const from = reader.pos;
    const read = readAmount(reader);
    if (options.some((option) => fold(option.label) === fold(name)))
      reader.fail(`${name} is listed twice.`, start, from);
    same(reader, costType ?? read.costType, read.costType, from);
    costType = read.costType;
    options.push({ label: name, value: read.value });
    if (reader.done) break;
    const at = reader.pos;
    if (!reader.take(/[,;]\s*(?:or\b)?|or\b/iy))
      reader.fail('Separate the choices with commas.', at);
    if (reader.done) reader.fail('Add another choice, or remove the separator.', at);
  }
  if (!reader.done) reader.fail('This isn’t part of the cost.');
  return {
    costType: costType ?? 'percent',
    cost: { kind: 'choice', options, ...(usual === undefined ? {} : { usual }) },
  };
}
function readModifierCost(reader: LineReader): ModifierCost {
  if (reader.done) reader.fail(HELP);
  if (!reader.peek(/[+\-−–]?\s*\d+(?:\.\d+)?\s*(?:%|percent\b|points?\b|pts?\b|$)|[+\-−–]\s*\d/iy))
    return readChoice(reader);
  const first = readAmount(reader);
  const { costType } = first;
  if (reader.done) return { costType, cost: { kind: 'fixed', value: first.value } };
  let min = 1;
  let max = MOST;
  let step = 1;
  let usual: number | undefined;
  let head: { kind: 'range' } | { kind: 'each'; base: number; each: number; unit: Unit };
  const start = reader.pos;
  if (reader.take(/to\b/iy)) {
    const last = readAmount(reader);
    same(reader, costType, last.costType, start);
    head = { kind: 'range' };
    min = Math.min(first.value, last.value);
    max = Math.max(first.value, last.value);
  } else {
    let base = 0;
    let each = first.value;
    if (reader.take(/plus\b|and\b/iy)) {
      const next = readAmount(reader);
      same(reader, costType, next.costType, start);
      base = first.value;
      each = next.value;
    }
    const per = reader.take(/(?:per\s+|\/\s*)(level|die|divisor)\b|each\b/iy);
    if (!per) reader.fail('Say what this is for, such as “per level”, “per die” or “each”.', start);
    const word = per?.[1]?.toLowerCase();
    if (each === 0) reader.fail('This costs the same at every level. Write only one amount.', 0);
    head = {
      kind: 'each',
      base,
      each,
      unit: word === undefined ? 'count' : word === 'die' ? 'dice' : (word as Unit),
    };
  }
  const seen = new Set<string>();
  while (!reader.done) {
    const at = reader.pos;
    reader.take(/[,(]/y);
    const once = (part: string) => {
      if (seen.has(part)) reader.fail('This is already written.', at, reader.pos);
      seen.add(part);
    };
    const value = () => {
      const found = reader.take(NUMBER);
      return found ? number(found[0]) : reader.fail('Write a number here.', reader.pos);
    };
    if (head.kind === 'each' && reader.take(/(?:up to|max(?:imum)?)\s+(?:level\s+)?/iy)) {
      once('range');
      max = value();
      reader.take(/(?:levels?|dice)\b/iy);
    } else if (head.kind === 'each' && reader.take(/(?:from\s+)?(?:levels?\s+)?(?=[−–-]?\d)/iy)) {
      once('range');
      min = value();
      if (!reader.take(/to\b|[-–]/iy)) reader.fail('Write a range such as “from 0 to 5”.', at);
      max = value();
    } else if (reader.take(/in\s+steps\s+of\b/iy)) {
      once('step');
      step = value();
      reader.take(costType === 'percent' ? /%/y : /points?\b/iy);
    } else if (reader.take(/usually\b/iy)) {
      once('usual');
      if (head.kind === 'range') {
        const read = readAmount(reader);
        same(reader, costType, read.costType, at);
        usual = read.value;
      } else usual = value();
    } else reader.fail('This isn’t part of the cost.', at);
    reader.take(/\)/y);
  }
  if (min > max) reader.fail('The range runs from the lower number to the higher.', start);
  if (step <= 0) reader.fail('Steps must be larger than 0.', start);
  const whole = (value: number) => Math.abs(value - Math.round(value)) < 1e-9;
  if (usual !== undefined && (usual < min || usual > max || !whole((usual - min) / step)))
    reader.fail('The usual choice must be one of the steps in the range.', start);
  return {
    costType,
    cost: { ...head, min, max, step, ...(usual === undefined ? {} : { usual }) },
  };
}
/** Why a cost contradicts its kind: a limitation never adds to the cost, nor an enhancement lowers it. */
export function wrongSign(
  shown: ModifierCost | null,
  category: 'enhancement' | 'limitation',
  text: string,
): Misfit | null {
  if (!shown) return null;
  const { cost, costType } = shown;
  const values =
    cost.kind === 'fixed'
      ? [cost.value]
      : cost.kind === 'choice'
        ? cost.options.map(({ value }) => value)
        : cost.kind === 'range'
          ? [cost.min, cost.max]
          : [cost.base + cost.each * cost.min, cost.base + cost.each * cost.max];
  const wrong = category === 'limitation' ? 1 : -1;
  // Mixed choices are their author's business; a cost with only the other sign is a slip.
  if (!values.some(Boolean) || values.some((value) => value * wrong < 0)) return null;
  const fixed = cost.kind === 'fixed' ? amount(-cost.value, costType) : null;
  const printed = fixed && AMOUNT_IN.exec(text);
  return {
    message:
      category === 'limitation'
        ? 'A limitation lowers the cost, so write a minus sign. What raises it is an enhancement.'
        : 'An enhancement raises the cost, so write a plus sign. What lowers it is a limitation.',
    ...(fixed && printed
      ? {
          start: printed.index,
          end: printed.index + printed[0].length,
          fixes: [{ label: `Use ${fixed}`, text: fixed }],
        }
      : {}),
  };
}
const AMOUNT_IN = /(?<![^\s,;])[+\-−–]\s*\d+(?:\.\d+)?\s*(?:%|percent\b|points?\b|pts?\b)/i;

export const readCost = (text: string): RuleRead<ModifierCost> => readLine(text, readModifierCost);

// ------------------------------------------------------------- calculations

const decimals = (value: number) => {
  const [mantissa = '', exponent = '0'] = String(value).split('e');
  return Math.max(0, (mantissa.split('.')[1]?.length ?? 0) - Number(exponent));
};
const optionKey = (label: string, used: readonly unknown[]) => {
  const slug =
    fold(label)
      .replace(/[^\p{L}\p{N}]+/gu, '-')
      .replace(/^-+|-+$/g, '') || 'option';
  for (let n = 1; ; n++)
    if (!used.includes(n === 1 ? slug : `${slug}-${n}`)) return n === 1 ? slug : `${slug}-${n}`;
};
/** The calculation behind a cost. `stored` keeps its own when it already says the same. */
export function calculationOf(
  { costType, cost }: ModifierCost,
  stored?: CalculationDefinitionV1 | null | undefined,
): CalculationDefinitionV1 {
  if (stored && sameRule(costOf(stored), { costType, cost })) return stored;
  const unit = costType === 'percent' ? 'percentage' : 'points';
  const rule = fixedCalculation({
    modifier: {
      value: cost.kind === 'fixed' ? cost.value : cost.kind === 'each' ? cost.each : 0,
      unit,
    },
  });
  if (cost.kind === 'fixed') return rule;
  const output = rule.outputs[0];
  if (cost.kind === 'choice') {
    const before = stored?.inputs[0];
    const values: (string | number | boolean)[] = [];
    for (const { label } of cost.options) {
      const kept =
        before?.kind === 'choice'
          ? before.options.find((option) => fold(option.label) === fold(label))?.value
          : undefined;
      values.push(kept !== undefined && !values.includes(kept) ? kept : optionKey(label, values));
    }
    const usual = cost.options.findIndex((option) => option.label === cost.usual);
    rule.inputs = [
      {
        key: 'option',
        label: 'Option',
        kind: 'choice',
        options: cost.options.map(({ label }, index) => ({ label, value: values[index] ?? '' })),
        ...(usual < 0 ? {} : { default: values[usual] }),
      },
    ];
    rule.tables = [
      {
        key: 'options',
        rows: cost.options.map(({ value }, index) => ({ key: values[index] ?? '', value })),
      },
    ];
    rule.nodes = [
      { id: 'option', op: 'input', key: 'option' },
      { id: 'modifier', op: 'lookup', table: 'options', key: 'option' },
    ];
    if (output)
      output.increment = Math.min(0.01, ...cost.options.map(({ value }) => 10 ** -decimals(value)));
    return rule;
  }
  const range = cost.kind === 'range';
  const { min, max, step } = cost;
  const key = range ? 'value' : cost.unit;
  rule.inputs = [
    {
      key,
      kind: 'number',
      label: `${key[0]?.toUpperCase()}${key.slice(1)}`,
      unit: range ? unit : cost.unit,
      min,
      max,
      step,
      ...(cost.usual === undefined ? {} : { default: cost.usual }),
    },
  ];
  if (range) rule.nodes = [{ id: 'modifier', op: 'input', key }];
  else {
    rule.nodes.push(
      { id: 'units', op: 'input', key },
      { id: 'total', op: 'multiply', args: ['modifier', 'units'] },
    );
    if (cost.base)
      rule.nodes.push(
        { id: 'base', op: 'constant', value: cost.base },
        { id: 'sum', op: 'add', args: ['base', 'total'] },
      );
    if (output) output.node = cost.base ? 'sum' : 'total';
  }
  const digits = Math.max(decimals(min), decimals(step));
  if (output)
    output.increment = Math.min(
      0.01,
      10 ** -(range ? digits : Math.max(digits + decimals(cost.each), decimals(cost.base))),
    );
  return rule;
}

interface Linear {
  readonly base: number;
  readonly each: number;
}
const exact = (value: number) => Number(value.toPrecision(12));
/** `base + each × input`, when that is all these nodes compute. */
function linear(nodes: ReadonlyMap<string, CalculationNode>, id: string, depth = 0): Linear | null {
  const node = nodes.get(id);
  if (!node || depth > 32) return null;
  if (node.op === 'constant')
    return typeof node.value === 'number' ? { base: node.value, each: 0 } : null;
  if (node.op === 'input') return { base: 0, each: 1 };
  if (node.op !== 'add' && node.op !== 'multiply') return null;
  let total: Linear | null = null;
  for (const arg of node.args) {
    const next = linear(nodes, arg, depth + 1);
    if (!next) return null;
    if (!total) total = next;
    else if (node.op === 'add')
      total = { base: exact(total.base + next.base), each: exact(total.each + next.each) };
    else if (total.each && next.each) return null;
    else
      total = {
        base: exact(total.base * next.base),
        each: exact(total.base * next.each + total.each * next.base),
      };
  }
  return total;
}
/** The printed cost of a stored calculation, or null when it says more than a line can. */
export function costOf(rule: CalculationDefinitionV1): ModifierCost | null {
  const output = rule.outputs[0];
  const input = rule.inputs[0];
  if (
    !output ||
    rule.outputs.length > 1 ||
    rule.inputs.length > 1 ||
    output.key !== 'modifier' ||
    (output.unit !== 'percentage' && output.unit !== 'points')
  )
    return null;
  const costType = output.unit === 'percentage' ? 'percent' : 'flat';
  /** Whether the output passes these amounts through unrounded and unblocked. */
  const passes = (ends: readonly number[], amounts: readonly number[]) =>
    ends.every((end) => {
      const reached = Math.min(HIGHEST, Math.max(LOWEST, end));
      return output.min <= reached && output.max >= reached;
    }) &&
    amounts.every((value) => {
      const times = value / output.increment;
      return Math.abs(times - Math.round(times)) < 1e-6;
    });
  const nodes = new Map(rule.nodes.map((node) => [node.id, node]));
  const node = nodes.get(output.node);
  if (node?.op === 'lookup') {
    const table = rule.tables[0];
    const source = nodes.get(node.key);
    if (
      input?.kind !== 'choice' ||
      rule.tables.length > 1 ||
      table?.key !== node.table ||
      source?.op !== 'input' ||
      source.key !== input.key ||
      table.rows.length !== input.options.length
    )
      return null;
    const options = input.options.map(({ label, value }) => ({
      label,
      value: table.rows.find((row) => row.key === value)?.value ?? Number.NaN,
    }));
    const values = options.map(({ value }) => value);
    const usual = input.options.find((option) => option.value === input.default)?.label;
    if (values.some(Number.isNaN) || !passes(values, values)) return null;
    return {
      costType,
      cost: { kind: 'choice', options, ...(usual === undefined ? {} : { usual }) },
    };
  }
  const found = linear(nodes, output.node);
  if (!found || rule.tables.length) return null;
  const { base, each } = found;
  if (!input)
    return each === 0 && passes([base], [base])
      ? { costType, cost: { kind: 'fixed', value: base } }
      : null;
  if (input.kind !== 'number' || each === 0) return null;
  const { min, max, step } = input;
  if (!passes([base + each * min, base + each * max], [base + each * min, each * step]))
    return null;
  const steps = {
    min,
    max,
    step,
    ...(input.default === undefined ? {} : { usual: input.default }),
  };
  const unit = UNITS.find(([value]) => value === input.unit)?.[0];
  if (unit) return { costType, cost: { kind: 'each', base, each, unit, ...steps } };
  return input.unit === output.unit && base === 0 && each === 1
    ? { costType, cost: { kind: 'range', ...steps } }
    : null;
}
