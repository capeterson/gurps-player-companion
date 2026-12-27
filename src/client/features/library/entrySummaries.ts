import { evaluateCalculation } from '../../../shared/domain/calculation.ts';
import { type Clause, amount, explain, what } from '../../../shared/domain/entryText/clauses.ts';
import type { EntryFields, EntryLine } from '../../../shared/domain/entryText/contract.ts';
import type { CalculationDefinitionV1 } from '../../../shared/schemas/calculation.ts';

const list = (names: readonly string[]) =>
  names.length < 2 ? (names[0] ?? '') : `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`;

/** Says in words what a rule does that no line can print. */
export function unwritableSummary(line: EntryLine, entry: EntryFields, stored?: unknown): string {
  // One of several, such as an attack, is known by its name.
  const name = (stored as { name?: unknown } | null | undefined)?.name;
  const rule = entry.calculation as CalculationDefinitionV1 | null | undefined;
  if (!rule || !line.owns.includes('calculation'))
    return `${typeof name === 'string' && name ? `${name} has` : 'This rule has'} details that a line cannot show.`;
  const using = rule.inputs.length ? ` using ${list(rule.inputs.map((input) => input.label))}` : '';
  let start = '';
  try {
    const { points, cost, modifier } = evaluateCalculation(rule, {});
    start =
      points !== undefined
        ? ` ${points} points`
        : cost !== undefined
          ? ` $${cost}`
          : modifier !== undefined
            ? ` ${modifier}`
            : '';
  } catch {
    // Without starting values there is no single price to name.
  }
  return `Custom formula${using}.${start && `${start}${rule.inputs.length ? ' at the starting values' : ''}.`}`;
}

/** Whether a formula gives any price at all, trying its smallest choices where it has no start. */
function computes(rule: CalculationDefinitionV1): boolean {
  // Rules it calls are not at hand here, so nothing is said about them.
  if (rule.nodes.some(({ op }) => op === 'call')) return true;
  const inputs = Object.fromEntries(
    rule.inputs.map((input) => [
      input.key,
      input.default ??
        (input.kind === 'number'
          ? input.min
          : input.kind === 'choice'
            ? input.options[0]?.value
            : false),
    ]),
  );
  try {
    evaluateCalculation(rule, inputs as Parameters<typeof evaluateCalculation>[1]);
    return true;
  } catch {
    return false;
  }
}
/** The mark on such a summary: what can be read of the stored rule, or that it cannot be used. */
export function unwritableMark(
  line: EntryLine,
  entry: EntryFields,
  stored: unknown,
  summary: string,
): readonly Clause[] {
  if (typeof line.marks !== 'function') return [];
  const whole = { start: 0, end: summary.length };
  const rule = entry.calculation as CalculationDefinitionV1 | null | undefined;
  if (!rule || !line.owns.includes('calculation')) {
    const { name, label } = (stored ?? {}) as { name?: unknown; label?: unknown };
    const title = [name, label].find((item) => typeof item === 'string' && item);
    const kind = line.label.toLowerCase();
    return [{ ...whole, breakdown: explain([[what(String(title ?? line.label), kind)]]) }];
  }
  if (!computes(rule))
    return [
      { ...whole, problem: { ...whole, message: 'This formula can’t be worked out.', fixes: [] } },
    ];
  const start = /\. (.+?)(?: at the starting values)?\.$/.exec(summary)?.[1];
  const asks = rule.inputs.map(({ label }) => ({ text: label }));
  return [
    {
      ...whole,
      breakdown: explain([
        [
          ...(asks.length ? [{ is: 'what' as const, items: asks, caption: 'asks for' }] : []),
          ...(start ? [amount(start, 'to start')] : []),
          ...(asks.length || start ? [] : [what('Formula', 'cost')]),
        ],
      ]),
    },
  ];
}

export interface EntryAccess {
  readonly restricted: boolean;
  readonly status: 'complete' | 'needs_review' | 'reference_only';
}
/** Who can see the entry and whether it can be added to a character, in a few words. */
export function accessLabel({ restricted, status }: EntryAccess, declaration = false): string {
  const use =
    status === 'complete'
      ? declaration
        ? 'Players can declare'
        : 'Players can add'
      : status === 'needs_review'
        ? 'Needs review'
        : 'Reference only';
  if (!restricted) return use;
  return status === 'complete' ? 'Hidden' : `Hidden · ${use}`;
}
