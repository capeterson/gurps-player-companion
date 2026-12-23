import { useState } from 'react';
import {
  type RollChip,
  amountContext,
  askedAmounts,
  withNumber,
  withoutNumber,
} from '../../../../shared/domain/rollSituations.ts';
import {
  type SituationState,
  numberKey,
  situationState,
} from '../../../../shared/domain/situations.ts';
import { type RuleContext, evaluateNumber } from '../../../../shared/domain/skillProcedures.ts';
import type { NumericExpression, SkillAction } from '../../../../shared/schemas/skillProcedures.ts';
import { RollChips } from './situations/RollChips.tsx';

export const amountsOf = (action: SkillAction): NumericExpression[] => [
  ...(action.time ? [action.time.amount] : []),
  ...action.costs.map((cost) => cost.amount),
  ...action.outcomes.flatMap((outcome) => (outcome.amount ? [outcome.amount] : [])),
];

/** An action's time, costs and results. Nothing here is spent or applied. */
export function SkillActionDetails({
  action,
  context,
  time,
}: {
  action: SkillAction;
  context: RuleContext;
  /** What the pressed situations say about the time. It has no unit, so it is not worked out. */
  time?: string | undefined;
}) {
  const amount = (expression: NumericExpression) =>
    evaluateNumber(expression, context) ??
    (expression.kind === 'input' ? expression.input.label : '');
  return (
    <div className="mb-3 rounded border border-base-300 p-2 text-sm">
      <p>{action.sourceText}</p>
      {action.time && (
        <p>
          Time: {amount(action.time.amount)} {action.time.unit}
          {time && ` · ${time}`}
        </p>
      )}
      {action.costs.map((cost) => (
        <p key={JSON.stringify(cost)}>
          Cost: {amount(cost.amount)} {cost.resource} {cost.label}
        </p>
      ))}
      {action.contest && (
        <p>
          {action.contest.kind} contest vs {action.contest.opponent}
        </p>
      )}
      {action.outcomes.map((outcome) => (
        <p key={JSON.stringify(outcome)}>
          {outcome.on.replaceAll('_', ' ')}
          {outcome.minimumMargin !== undefined ? `, margin ≥ ${outcome.minimumMargin}` : ''}
          {outcome.maximumMargin !== undefined ? `, margin ≤ ${outcome.maximumMargin}` : ''}:{' '}
          {outcome.text}
          {outcome.amount ? ` (${amount(outcome.amount)})` : ''}
        </p>
      ))}
    </div>
  );
}

/** An action nothing is rolled for. Its numbers can still depend on what the player says. */
export function ProseActionPreview({
  action,
  context,
}: { action: SkillAction; context: RuleContext }) {
  const [state, setState] = useState<SituationState>(situationState);
  const amounts = amountsOf(action);
  const chips = askedAmounts(amounts).map((input): RollChip => {
    const key = numberKey(input.label);
    const number = state.numbers[key];
    return {
      id: `#${key}`,
      label: input.label,
      on: number !== undefined,
      number,
      steps: [],
      press: (from) => (key in from.numbers ? withoutNumber(from, key) : withNumber(from, key, 1)),
    };
  });
  return (
    <details>
      <summary>Procedure details</summary>
      <RollChips
        chips={[...new Map(chips.map((chip) => [chip.id, chip])).values()]}
        onChange={(change) => setState((from) => change(from))}
      />
      <SkillActionDetails action={action} context={amountContext(context, amounts, state)} />
    </details>
  );
}
