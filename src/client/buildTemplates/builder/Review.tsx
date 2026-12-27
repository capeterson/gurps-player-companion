/** What a build costs and changes: before applying, when already met, and after. */
import { Link } from 'react-router-dom';
import {
  PRIMARY_COST_PER_LEVEL,
  SECONDARY_COST_PER_LEVEL,
  SPEED_COST_PER_QUARTER,
} from '../../../shared/constants/attributes.ts';
import type { BuildChange, BuildReviewV1 } from '../../../shared/schemas/buildTemplate.ts';
import { TEMP_AXIS_LABELS } from '../../../shared/schemas/character.ts';
import { sheetAnchorHash } from '../../features/characters/sheetAnchors.ts';
import { type ReviewLine, points, signed } from './LineControls.tsx';
import { blocking } from './PlanChoices.tsx';

export function CostStrip({ review }: { review: BuildReviewV1 | undefined }) {
  const change = review?.after ? review.after.total - review.before.total : null;
  // The figure prices what the player is actually building, so say so once they depart from it.
  const customized = review?.lines.some((line) => line.deviation);
  const cells: [string, string][] = [
    [
      customized ? 'Your build' : 'Plan',
      review?.customizedPoints == null ? '—' : points(review.customizedPoints),
    ],
    ['Already met', review?.matchedPoints == null ? '—' : points(review.matchedPoints)],
    ['Change', change === null ? 'Unknown' : change === 0 ? '0 pts' : `${signed(change)} pts`],
  ];
  return (
    <dl className="grid grid-cols-3 border-b border-base-300 bg-base-200/60">
      {cells.map(([label, value]) => (
        <div key={label} className="min-w-0 border-base-300 px-3 py-3 not-first:border-l sm:px-5">
          <dt className="text-sm text-base-content/70">{label}</dt>
          <dd className="num text-xl font-semibold leading-tight sm:text-2xl">{value}</dd>
        </div>
      ))}
    </dl>
  );
}

function Row({
  title,
  detail,
  value,
  strong = false,
}: {
  title: React.ReactNode;
  detail?: React.ReactNode;
  value?: React.ReactNode;
  strong?: boolean;
}) {
  return (
    <li className={`flex items-baseline gap-3 py-3 ${strong ? 'font-semibold' : ''}`}>
      <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">
        {title}
        {detail && <span className="block text-sm text-base-content/70">{detail}</span>}
      </span>
      {value !== undefined && <span className="num text-right font-semibold">{value}</span>}
    </li>
  );
}

const ANCHOR = { trait: 'trait', skill: 'skill', spell: 'spell' } as const;

function SheetName({
  change,
  characterId,
  text,
}: {
  change: BuildChange;
  characterId: string;
  text: string;
}) {
  const { subject } = change;
  const hash =
    'axis' in subject
      ? null
      : subject.kind === 'language' || change.after === null
        ? null
        : sheetAnchorHash(ANCHOR[subject.kind], subject.id);
  return hash ? (
    <Link className="link link-primary" to={`/characters/${characterId}${hash}`}>
      {text}
    </Link>
  ) : (
    text
  );
}

const RATES = {
  st: PRIMARY_COST_PER_LEVEL.ST,
  dx: PRIMARY_COST_PER_LEVEL.DX,
  iq: PRIMARY_COST_PER_LEVEL.IQ,
  ht: PRIMARY_COST_PER_LEVEL.HT,
  speedQuarter: SPEED_COST_PER_QUARTER,
  ...SECONDARY_COST_PER_LEVEL,
};

/**
 * "DX 10" → "DX 11". A secondary score follows its base, so what is bought can
 * fall while the score holds or rises: then the adjustment is what changes.
 */
function scoreChange(change: BuildChange, axis: keyof typeof TEMP_AXIS_LABELS) {
  const label = TEMP_AXIS_LABELS[axis];
  const value = (text: string | null) => text?.slice(label.length).trim() ?? '';
  const before = value(change.before);
  const after = value(change.after);
  const moved = Number(after) - Number(before);
  const verb = change.delta < 0 ? 'Lower' : 'Raise';
  const detail = `${before} → ${after}`;
  if (Math.sign(moved) === Math.sign(change.delta)) return { verb, subject: label, detail };
  const levels = change.delta / RATES[axis] / (axis === 'speedQuarter' ? 4 : 1);
  return {
    verb,
    subject: `bought ${label}`,
    detail: `${moved ? `Score ${detail}` : `Score stays ${after}`} · adjustment ${signed(levels)}`,
  };
}

function ChangeRow({
  change,
  characterId,
  done,
}: {
  change: BuildChange;
  characterId: string;
  done: boolean;
}) {
  const { subject } = change;
  const value =
    change.delta === 0
      ? '0 pts'
      : `${signed(change.delta)} ${Math.abs(change.delta) === 1 ? 'pt' : 'pts'}`;
  if ('axis' in subject) {
    const score = scoreChange(change, subject.axis);
    const verb = done ? `${score.verb}${score.verb === 'Raise' ? 'd' : 'ed'}` : score.verb;
    return <Row title={`${verb} ${score.subject}`} detail={score.detail} value={value} />;
  }
  if (change.before === null || change.after === null) {
    const added = change.after !== null;
    const verb = added ? (done ? 'Added' : 'Add') : done ? 'Removed' : 'Remove';
    return (
      <Row
        title={
          <>
            {verb}{' '}
            {done && change.after !== null ? (
              <SheetName
                change={change}
                characterId={characterId}
                text={change.after.replace(/ \[-?\d+\]$/, '')}
              />
            ) : (
              (change.after ?? change.before)?.replace(/ \[-?\d+\]$/, '')
            )}
          </>
        }
        value={value}
      />
    );
  }
  return (
    <Row
      title={
        <>
          {done ? 'Changed to ' : 'Change to '}
          <SheetName change={change} characterId={characterId} text={change.after} />
        </>
      }
      detail={`From ${change.before}`}
      value={value}
    />
  );
}

export function ChangeList({
  review,
  characterId,
  done = false,
}: {
  review: BuildReviewV1;
  characterId: string;
  done?: boolean;
}) {
  const { before, after } = review;
  return (
    <ul className="divide-y divide-base-300">
      {review.changes.map((change) => (
        <ChangeRow
          key={`${change.nodeId}:${change.answerId}:${JSON.stringify(change.subject)}`}
          change={change}
          characterId={characterId}
          done={done}
        />
      ))}
      {after && <Row strong title="Sheet total" value={`${before.total} → ${after.total} pts`} />}
    </ul>
  );
}

function matched(lines: readonly ReviewLine[]) {
  return lines.filter(
    (line) =>
      line.matchedBy && line.targetPoints !== null && line.matchedPoints === line.targetPoints,
  );
}

/** Everything about the decision besides the changes themselves. */
export function ReviewDetail({
  review,
  labelOf,
}: {
  review: BuildReviewV1;
  labelOf: (line: ReviewLine) => string;
}) {
  const { before, after, printedPoints, customizedPoints } = review;
  const deviations = review.lines.filter((line) => line.deviation);
  const met = matched(review.lines);
  const table = review.issues.filter((issue) => !blocking(issue));
  const limits: string[] = [];
  if (after) {
    if (before.available !== null)
      limits.push(`Available: ${before.available} → ${after.available}`);
    if (review.disadvantageCap !== null)
      limits.push(
        `Disadvantage limit: ${before.disadvantages} → ${after.disadvantages} of ${Math.abs(review.disadvantageCap)}`,
      );
    if (review.quirkCap !== null && (before.quirks || after.quirks))
      limits.push(`Quirk limit: ${before.quirks} → ${after.quirks} of ${review.quirkCap}`);
  }
  return (
    <>
      {limits.length > 0 && (
        <p className="num flex flex-wrap justify-between gap-x-4 text-sm">
          {limits.map((text) => (
            <span key={text}>{text}</span>
          ))}
        </p>
      )}
      {printedPoints !== null && customizedPoints !== printedPoints && (
        <p className="text-sm text-base-content/70">
          Printed {points(printedPoints)}
          {customizedPoints !== null && ` · your choices ${points(customizedPoints)}`}
        </p>
      )}
      {deviations.length > 0 && (
        <section aria-label="Differences from the plan">
          <h3 className="font-semibold">Differences from the plan</h3>
          <ul className="divide-y divide-base-300">
            {deviations.map((line) => (
              <Row
                key={`${line.nodeId}:${line.answerId}`}
                title={labelOf(line)}
                detail={line.deviation}
              />
            ))}
          </ul>
        </section>
      )}
      {met.length > 0 && (
        <section aria-label="Already on the sheet">
          <h3 className="font-semibold">Already on the sheet</h3>
          <ul className="divide-y divide-base-300">
            {met.map((line) => (
              <Row
                key={`${line.nodeId}:${line.answerId}`}
                title={labelOf(line)}
                value={points(line.targetPoints ?? 0)}
              />
            ))}
          </ul>
        </section>
      )}
      {table.length > 0 && (
        <section aria-label="Check at the table">
          <h3 className="font-semibold">Check at the table</h3>
          <ul className="list-disc pl-5 text-sm">
            {table.map((issue) => (
              <li key={issue.message}>{issue.message}</li>
            ))}
          </ul>
        </section>
      )}
    </>
  );
}

/** The reductions that need the creation confirmation. */
export function reductions(review: BuildReviewV1): string {
  return review.changes
    .filter((c) => c.reduction || c.delta < 0 || c.after === null)
    .map((c) => {
      if ('axis' in c.subject) {
        const score = scoreChange(c, c.subject.axis);
        return `${score.verb}s ${score.subject}: ${score.detail}`;
      }
      return c.before === null
        ? `Adds ${c.after}`
        : c.after === null
          ? `Removes ${c.before}`
          : `${c.before} → ${c.after}`;
    })
    .join(' · ');
}
