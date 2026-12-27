import {
  ATTRIBUTE_BASE,
  PRIMARY_COST_PER_LEVEL,
  SECONDARY_COST_PER_LEVEL,
  SPEED_COST_PER_QUARTER,
} from '../../constants/attributes.ts';
import {
  TEMP_AXIS_LABELS,
  TEMP_STAT_AXES,
  type TempStatAxis,
  characterUpdate,
} from '../../schemas/character.ts';
import { findAttributeCapViolation } from '../attributeCaps.ts';
import { type Buy, type Evaluation, Problem, amount, settle } from './context.ts';
import type { BuildWrite } from './contract.ts';

type Axis = TempStatAxis;
type Stats = Required<Extract<BuildWrite, { kind: 'stats' }>['values']>;
const fields = {
  st: 'st',
  dx: 'dx',
  iq: 'iq',
  ht: 'ht',
  hp: 'hpMod',
  will: 'willMod',
  per: 'perMod',
  fp: 'fpMod',
  speedQuarter: 'speedQuarterMod',
  move: 'moveMod',
} as const;
const rates = {
  st: PRIMARY_COST_PER_LEVEL.ST,
  dx: PRIMARY_COST_PER_LEVEL.DX,
  iq: PRIMARY_COST_PER_LEVEL.IQ,
  ht: PRIMARY_COST_PER_LEVEL.HT,
  speedQuarter: SPEED_COST_PER_QUARTER,
  ...SECONDARY_COST_PER_LEVEL,
};
function base(axis: Axis, stats: Stats) {
  switch (axis) {
    case 'hp':
      return stats.st;
    case 'will':
    case 'per':
      return stats.iq;
    case 'fp':
      return stats.ht;
    case 'speedQuarter':
      return stats.dx + stats.ht;
    case 'move':
      return Math.floor((stats.dx + stats.ht + stats.speedQuarterMod) / 4);
    default:
      return ATTRIBUTE_BASE;
  }
}
function display(axis: Axis, value: number) {
  return `${TEMP_AXIS_LABELS[axis]} ${axis === 'speedQuarter' ? value / 4 : value}`;
}

/** Resolve in dependency order. Keep separate ledgers for the absolute plan and
 * the merged sheet: combining ST 10 with ST 9, HP 10 buys no extra HP. */
export function projectStats(ctx: Evaluation) {
  const old = ctx.input.sheet.character;
  const projected = ctx.sheet.character;
  const plan: Stats = { ...old };
  const values: Partial<Stats> = {};
  const combine = ctx.input.answers.mode === 'combine';
  for (const axis of TEMP_STAT_AXES) {
    const terms: { buy: Buy; basis: 'score' | 'adjustment' | 'add'; value: number }[] = [];
    const checks: { buy: Buy; score: number }[] = [];
    const field = fields[axis];
    const zero = field === axis ? ATTRIBUTE_BASE : 0;
    const before = old[field] - zero;
    const oldScore = base(axis, old) + before;
    const plannedBase = base(axis, plan);
    const finalBase = base(axis, projected);
    for (const buy of ctx.buys) {
      const t = buy.target;
      if (t.kind !== 'stat' || t.axis !== axis) continue;
      ctx.attempt(buy.origin, () => {
        const value = amount(t.value, buy.pick.value);
        // Primary scores max at 99; even Basic Speed (quarters) cannot
        // exceed DX 99 + HT 99 + the largest permitted adjustment, 50.
        if (Math.abs(value) > 248) throw new Problem('This score is outside the sheet range.');
        buy.line.label = display(axis, t.basis === 'score' ? value : plannedBase + value);
        if (buy.check) checks.push({ buy, score: t.basis === 'score' ? value : finalBase + value });
        else {
          if (t.basis === 'add') ctx.claim(buy, 'increment', axis, buy.origin.nodeId);
          else ctx.claim(buy, 'stat', axis);
          terms.push({ buy, basis: t.basis, value });
        }
      });
    }
    const fixed = terms.find((t) => t.basis !== 'add');
    const first = fixed ?? terms[0];
    if (first) {
      const additions = terms.reduce((sum, t) => sum + (t.basis === 'add' ? t.value : 0), 0);
      const initial = fixed?.basis === 'score' ? fixed.value - plannedBase : (fixed?.value ?? 0);
      const offset = initial + additions;
      plan[field] = zero + offset;
      const desired = (fixed?.basis === 'score' ? plannedBase : finalBase) + offset;
      const keep = terms.some((t) => t.buy.pick.resolution === 'keep_mine');
      const use = terms.some((t) => t.buy.pick.resolution === 'use_template');
      if (keep && use)
        ctx.issue('illegal', 'Choose one resolution for this score.', first.buy.origin);
      // Combining compares absolute pre-application scores. In a build, keeping
      // a secondary leaves its purchase alone, so it follows the new base.
      const kept = combine ? oldScore : finalBase + before;
      const higher = kept > desired && (combine || (!use && !terms.some((t) => t.buy.exact)));
      // A default 10 is not evidence of a paid purchase. Zero-cost scores are
      // requirements when combining; on a new build use the printed target.
      const retain = keep || (higher && (combine || before !== 0));
      if (!retain && !combine && !use && before !== 0 && kept > desired)
        ctx.issue(
          'unanswered',
          `Keep ${display(axis, kept)} or use ${display(axis, desired)}?`,
          first.buy.origin,
        );
      const result = retain ? kept : desired;
      const next = result - finalBase;
      const delta = (next - before) * rates[axis];
      projected[field] = zero + next;
      if (projected[field] !== old[field]) {
        values[field] = projected[field];
        ctx.change(
          first.buy,
          { axis },
          display(axis, oldScore),
          display(axis, result),
          delta,
          result < oldScore,
        );
      }
      // Split an already-paid score across the base and its increments.
      // On reapplication each signed increment must itself show as met.
      let unpaid = delta;
      const ordered = fixed ? [fixed, ...terms.filter((t) => t !== fixed)] : terms;
      for (let i = ordered.length - 1; i >= 0; i--) {
        const t = ordered[i];
        if (!t) continue;
        let levels = t.basis === 'add' ? t.value : initial;
        t.buy.funding = levels * rates[axis];
        // A retained primary can also change the price of an absolute
        // secondary that we do buy. Only the pool uses the original price.
        if (t === first) levels += next - offset;
        const price = levels * rates[axis];
        const charge =
          i === 0
            ? unpaid
            : Math.sign(price) === Math.sign(unpaid)
              ? Math.sign(price) * Math.min(Math.abs(unpaid), Math.abs(price))
              : 0;
        unpaid -= charge;
        const match = price - charge;
        t.buy.line.label =
          t.basis === 'add'
            ? `${t.value > 0 ? '+' : ''}${axis === 'speedQuarter' ? t.value / 4 : t.value} to ${TEMP_AXIS_LABELS[axis]} → ${display(axis, result)}`
            : display(axis, result);
        if (match || oldScore === result) t.buy.line.matchedBy = 'sheet';
        if (retain && kept !== desired)
          t.buy.line.deviation = `Keep ${display(axis, kept)} instead of ${desired}`;
        settle(t.buy, price, match);
      }
    }
    const score = finalBase + projected[field] - zero;
    for (const { buy, score: required } of checks) {
      if (score < required)
        ctx.issue('illegal', `${display(axis, required)} is required.`, buy.origin);
      else {
        buy.line.matchedBy = 'sheet';
        settle(buy, 0, 0);
      }
    }
    if (score < 1) ctx.issue('illegal', `${TEMP_AXIS_LABELS[axis]} must be positive.`);
  }
  const parsed = characterUpdate.safeParse(values);
  if (!parsed.success)
    for (const error of parsed.error.issues)
      ctx.issue('illegal', `${error.path.join('.')}: ${error.message}`);
  if (ctx.input.enforceAttributeCaps) {
    const violation = findAttributeCapViolation(projected);
    if (violation) ctx.issue('illegal', violation.message);
  }
  if (Object.keys(values).length) ctx.writes.push({ kind: 'stats', values });
}
