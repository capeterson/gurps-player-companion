import { evaluateCalculation } from '../../../shared/domain/calculation.ts';
import type {
  EntryContext,
  EntryFields,
  EntryLine,
} from '../../../shared/domain/entryText/contract.ts';
import type { RuleLink } from '../../../shared/domain/ruleText.ts';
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

export interface EntryAccess {
  readonly restricted: boolean;
  readonly status: 'complete' | 'needs_review' | 'reference_only';
}
/** Who can see the entry and whether it can be added to a character, as one sentence. */
export function accessSentence({ restricted, status }: EntryAccess): string {
  if (status === 'complete')
    return restricted ? 'Players can’t see this.' : 'Players can see this and add it.';
  const held =
    status === 'needs_review'
      ? 'It is held for review and can’t be added yet.'
      : 'It is for reference and is never added to a character.';
  return `${restricted ? 'Players can’t see this.' : 'Players can see this.'} ${held}`;
}

/**
 * The library names in a line. Reading it over its stored rule would skip the
 * parts that did not change, so it is read as if it were new.
 */
export function linksIn(line: EntryLine, text: string, context: EntryContext): readonly RuleLink[] {
  const read = line.read(text, context, undefined);
  return read.ok ? read.links : [];
}
