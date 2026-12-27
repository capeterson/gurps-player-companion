/** The plan as choices: every line in printed order, each question beside its line. */
import { type ReactNode, useState } from 'react';
import type { EntryContext } from '../../../shared/domain/entryText/contract.ts';
import type {
  BuildAnswersV1,
  BuildNode,
  BuildPlanV1,
  BuildReviewV1,
  BuildTarget,
} from '../../../shared/schemas/buildTemplate.ts';
import type { CharacterDetail } from '../../../shared/schemas/character.ts';
import type { LocalLibrary } from '../../features/library/useLocalLibrary.ts';
import {
  LineControls,
  LineEditor,
  type ReviewIssue,
  type ReviewLine,
  points,
  printedTarget,
} from './LineControls.tsx';
import {
  type Claim,
  type LineAnswer,
  activeLines,
  addPurchase,
  additions,
  changeLine,
  chooseOnly,
  freeAnswerId,
  groupAdjustment,
  lineAnswers,
  planNodes,
  removeAnswer,
  setClaim,
  setGroupAdjustment,
  setPick,
  skipLine,
  toggleOption,
} from './answers.ts';
import { type EditBuffer, lineBuffer } from './workingAnswers.ts';

export const ISSUE_ATTRIBUTE = 'data-build-issue';

interface Shared extends EditBuffer {
  parked: LineAnswer[];
  setParked: (parked: LineAnswer[]) => void;
  nodes: ReadonlyMap<string, BuildNode>;
  root: string;
  answers: BuildAnswersV1;
  lines: readonly ReviewLine[];
  changes: BuildReviewV1['changes'];
  issues: readonly ReviewIssue[];
  library: LocalLibrary;
  context: EntryContext;
  character: CharacterDetail;
  campaignTechLevel: number | null;
  change: (next: BuildAnswersV1) => void;
}

/** Issues that stop a review; the others are for the table to read. */
export const blocking = (issue: ReviewIssue) =>
  issue.kind !== 'gm_review' && issue.kind !== 'warning';

function Problems({ issues }: { issues: readonly ReviewIssue[] }) {
  return issues.filter(blocking).map((issue) => (
    <p
      key={issue.message}
      className="text-sm text-error"
      tabIndex={-1}
      {...{ [ISSUE_ATTRIBUTE]: issue.kind }}
    >
      {issue.message}
    </p>
  ));
}

function status(line: ReviewLine | undefined, check: boolean): ReactNode {
  if (!line || line.targetPoints === null) return null;
  const met = line.matchedPoints === line.targetPoints;
  if (check) return <span className="text-success">Met</span>;
  if (met && line.matchedBy)
    return (
      <span className="text-success">
        {line.matchedBy === 'race' ? 'From race' : 'Already met'}
        {line.targetPoints !== 0 && ` · ${points(line.targetPoints)}`}
      </span>
    );
  return <span className="font-semibold">{points(line.targetPoints)}</span>;
}

/** One occurrence of a purchase line with its questions and deviations. */
function Purchase({
  shared,
  node,
  answer,
  answerId,
  printed,
  selectable,
  control,
  remove,
}: {
  shared: Shared;
  node: BuildNode;
  answer: LineAnswer | undefined;
  answerId: string | undefined;
  /** The template's own row; absent for an added purchase. */
  printed: BuildTarget | undefined;
  /** Under a group the group decides whether the line is bought at all. */
  selectable: boolean;
  control?: ReactNode;
  remove?: () => void;
}) {
  const { answers, library, context, change } = shared;
  const check = node.kind === 'check';
  const changed = answer && answer.action !== 'select' && answer.action !== 'skip' ? answer : null;
  const target = changed ? changed.target : printed;
  const skipped = answer?.action === 'skip';
  const active = !selectable || answer !== undefined;
  const line = active
    ? shared.lines.find((l) => l.nodeId === node.id && l.answerId === answerId)
    : undefined;
  const issues = active
    ? shared.issues.filter((i) => i.nodeId === node.id && i.answerId === answerId)
    : [];
  const id = answerId ?? freeAnswerId(answers, node.id);
  const buffer = lineBuffer(shared, node.id, id);
  const [editing, setEditing] = useState(() => buffer.read('line') !== undefined);
  const title = target ? printedTarget(target, context) : (node.label ?? node.id);
  const pick = answer && 'pick' in answer ? (answer.pick ?? {}) : {};
  // A line the evaluator merely restates ("Quay Sense [5]") adds nothing.
  const restated = line?.label.replace(/ \[-?\d+\]$/, '');
  const detail =
    line && restated && !title.startsWith(restated) && restated !== node.id ? line.label : null;
  return (
    <div className="flex flex-col gap-1">
      <div className="flex min-h-11 flex-wrap items-center gap-x-3 gap-y-1">
        {control}
        <div className="min-w-0 flex-1">
          <span className={skipped ? 'text-base-content/60 line-through' : ''}>
            {check && 'Check: '}
            {title}
          </span>
          {active && detail && !skipped && (
            <span className="block text-sm text-base-content/70">{detail}</span>
          )}
          {changed && printed && (
            <span className="block text-sm text-primary">
              {changed.action === 'swap' ? 'Swap' : 'Adjust'} · printed{' '}
              {printedTarget(printed, context)}
            </span>
          )}
          {changed?.action === 'add' && <span className="block text-sm text-primary">Add</span>}
          {skipped && <span className="block text-sm text-primary">Skip</span>}
        </div>
        {active && !skipped && <span className="text-sm">{status(line, check)}</span>}
      </div>
      {active && !skipped && target && (
        <div className={`empty:hidden ${control ? 'ml-9' : ''}`}>
          <LineControls
            target={target}
            pick={pick}
            line={line}
            issues={issues}
            library={library}
            context={context}
            character={shared.character}
            campaignTechLevel={shared.campaignTechLevel}
            check={check}
            changes={shared.changes}
            buffer={buffer}
            onPick={(patch) => {
              if ('entry' in patch) buffer.clearNumbers();
              change(setPick(answers, node.id, id, patch, selectable));
            }}
          />
        </div>
      )}
      <Problems issues={issues} />
      {active && !check && (
        <div className={`flex flex-wrap gap-x-4 text-sm ${control ? 'ml-9' : ''}`}>
          {editing || buffer.read('line') !== undefined ? (
            <LineEditor
              label={`Line for ${title}`}
              initial={title}
              buffer={buffer}
              context={context}
              onCancel={() => setEditing(false)}
              onSave={(next) => {
                buffer.clear();
                change(changeLine(answers, node.id, id, next, printed));
                setEditing(false);
              }}
            />
          ) : (
            <>
              <button
                type="button"
                className="link link-primary min-h-8"
                aria-label={`Change line ${title}`}
                onClick={() => setEditing(true)}
              >
                Change line
              </button>
              {!selectable && !skipped && !changed && (
                <button
                  type="button"
                  className="link link-primary min-h-8"
                  aria-label={`Skip ${title}`}
                  onClick={() => change(skipLine(answers, node.id, id))}
                >
                  Skip
                </button>
              )}
              {(skipped || (changed && changed.action !== 'add')) && (
                <button
                  type="button"
                  className="link link-primary min-h-8"
                  aria-label={`Use the printed line ${title}`}
                  onClick={() => {
                    buffer.clear();
                    change(
                      selectable
                        ? setPick(removeAnswer(answers, id), node.id, id, {}, true)
                        : removeAnswer(answers, id),
                    );
                  }}
                >
                  Use the printed line
                </button>
              )}
              {remove && (
                <button
                  type="button"
                  className="link link-primary min-h-8"
                  onClick={() => {
                    buffer.clear();
                    remove();
                  }}
                >
                  Remove
                </button>
              )}
            </>
          )}
        </div>
      )}
    </div>
  );
}

/** Price of everything chosen under a group. */
function spentUnder(shared: Shared, node: BuildNode): number {
  let total = 0;
  const own = new Set(additions(shared.answers, node.id).map((a) => a.id));
  for (const line of shared.lines)
    if (line.nodeId === node.id && line.answerId && own.has(line.answerId))
      total += line.targetPoints ?? 0;
  if (!('children' in node)) return total;
  for (const childId of node.children) {
    const child = shared.nodes.get(childId);
    if (!child) continue;
    if ('children' in child) total += spentUnder(shared, child);
    else
      for (const line of shared.lines) if (line.nodeId === childId) total += line.targetPoints ?? 0;
  }
  return total;
}

function heading(shared: Shared, node: BuildNode): string {
  if (node.kind === 'lens') return node.label;
  if (node.label) return node.label;
  if (node.kind === 'spend') {
    const value = node.points < 0 ? `−${-node.points}` : String(node.points);
    return `Spend ${value} points`;
  }
  if (node.kind !== 'choose') return 'All of these';
  if (node.children.every((id) => shared.nodes.get(id)?.kind === 'lens')) return 'Optional lenses';
  if (node.min === node.max) return `Choose ${node.min}`;
  return node.min === 0 ? `Choose up to ${node.max}` : `Choose ${node.min} to ${node.max}`;
}

/** What an unchosen option contains. */
function summary(shared: Shared, node: BuildNode): string {
  if ('target' in node) return printedTarget(node.target, shared.context);
  return node.children
    .map((id) => {
      const child = shared.nodes.get(id);
      return child ? summary(shared, child) : '';
    })
    .join(' · ');
}

function Option({
  shared,
  group,
  childId,
  radio,
  name,
}: {
  shared: Shared;
  group: Extract<BuildNode, { children: string[] }>;
  childId: string;
  radio: boolean;
  name: string;
}) {
  const { answers, change } = shared;
  const node = shared.nodes.get(childId);
  if (!node) return null;
  const chosen = lineAnswers(answers, childId);
  const repeat = node.kind === 'buy' ? (node.repeat ?? 1) : 1;
  const label =
    'target' in node ? printedTarget(node.target, shared.context) : heading(shared, node);
  function select(checked: boolean) {
    const next = radio
      ? chooseOnly(answers, group.children, childId)
      : toggleOption(answers, childId, checked);
    // Deselecting a branch isn't an instruction to erase its open picks.
    const parked = shared.parked.filter((a) => a.nodeId !== childId);
    for (const id of radio ? group.children : [childId]) {
      if (id === childId && checked) continue;
      const previous = lineAnswers(answers, id);
      if (
        previous.length > 1 ||
        previous.some((a) => a.action !== 'select' || Object.keys(a.pick ?? {}).length > 0)
      )
        parked.push(...previous);
    }
    const restored = shared.parked.filter((a) => a.nodeId === childId);
    if (restored.length) {
      const selected = lineAnswers(next, childId)[0];
      if (selected) next.decisions.splice(next.decisions.indexOf(selected), 1, ...restored);
    }
    if (restored.length || parked.length !== shared.parked.length) shared.setParked(parked);
    change(next);
  }
  const input = (
    <input
      type={radio ? 'radio' : 'checkbox'}
      className={radio ? 'radio radio-primary shrink-0' : 'checkbox checkbox-primary shrink-0'}
      name={radio ? name : undefined}
      aria-label={label}
      checked={chosen.length > 0}
      onChange={(event) => select(event.target.checked)}
    />
  );
  if ('target' in node) {
    return (
      <div className="flex flex-col gap-1 py-1">
        <Purchase
          key={chosen[0]?.id ?? 'unchosen'}
          shared={shared}
          node={node}
          answer={chosen[0]}
          answerId={chosen[0]?.id}
          printed={node.target}
          selectable
          control={input}
        />
        {chosen.slice(1).map((answer) => (
          <div key={answer.id} className="ml-9">
            <Purchase
              shared={shared}
              node={node}
              answer={answer}
              answerId={answer.id}
              printed={node.target}
              selectable
              remove={() => change(removeAnswer(answers, answer.id))}
            />
          </div>
        ))}
        {chosen.length > 0 && chosen.length < repeat && (
          <button
            type="button"
            className="link link-primary ml-9 min-h-8 self-start text-sm"
            onClick={() => change(toggleOption(answers, childId, true))}
          >
            Add another pick
          </button>
        )}
      </div>
    );
  }
  const issues = shared.issues.filter(
    (i) => i.nodeId === childId && (!i.answerId || chosen.some((a) => a.id === i.answerId)),
  );
  return (
    <div className="py-1">
      {/* biome-ignore lint/a11y/noLabelWithoutControl: `input` is the control */}
      <label className="flex min-h-11 items-center gap-3">
        {input}
        <span className="min-w-0 flex-1">
          <span className="font-semibold">{label}</span>
          {chosen.length === 0 && (
            <span className="block text-sm text-base-content/70">{summary(shared, node)}</span>
          )}
        </span>
        {chosen.length > 0 && (
          <span className="text-sm font-semibold">{points(spentUnder(shared, node))}</span>
        )}
        {chosen.length === 0 && node.kind === 'lens' && node.printedPoints !== undefined && (
          <span className="text-sm">{points(node.printedPoints)}</span>
        )}
      </label>
      {chosen.length > 0 && (
        <div className="ml-3 border-l-2 border-base-300 pl-4">
          <Problems issues={issues} />
          {node.kind === 'choose' || node.kind === 'spend' ? (
            <Group shared={shared} node={node} nested />
          ) : (
            <Children shared={shared} node={node} />
          )}
        </div>
      )}
    </div>
  );
}

function Children({
  shared,
  node,
}: {
  shared: Shared;
  node: Extract<BuildNode, { children: string[] }>;
}) {
  const { answers } = shared;
  return (
    <div className="divide-y divide-base-300">
      {node.children.map((id) => {
        const child = shared.nodes.get(id);
        if (!child) return null;
        if ('target' in child) {
          const answer = lineAnswers(answers, id)[0];
          return (
            <div key={id} className="py-2">
              <Purchase
                shared={shared}
                node={child}
                answer={answer}
                answerId={answer?.id}
                printed={child.target}
                selectable={false}
              />
            </div>
          );
        }
        return <Group key={id} shared={shared} node={child} />;
      })}
      {(node.kind === 'spend' || shared.root === node.id) && <Added shared={shared} node={node} />}
    </div>
  );
}

/** Purchases the player added to a group, and the control that adds one. */
function Added({
  shared,
  node,
}: {
  shared: Shared;
  node: Extract<BuildNode, { children: string[] }>;
}) {
  const { answers, context, change } = shared;
  const buffer = lineBuffer(shared, node.id, null);
  const [adding, setAdding] = useState(() => buffer.read('line') !== undefined);
  return (
    <div className="py-2">
      {additions(answers, node.id).map((answer) => (
        <Purchase
          key={answer.id}
          shared={shared}
          node={node}
          answer={answer}
          answerId={answer.id}
          printed={undefined}
          selectable={false}
          remove={() => change(removeAnswer(answers, answer.id))}
        />
      ))}
      {adding || buffer.read('line') !== undefined ? (
        <LineEditor
          label={`Add to ${heading(shared, node)}`}
          initial=""
          buffer={buffer}
          context={context}
          onCancel={() => setAdding(false)}
          onSave={(target) => {
            buffer.clear();
            change(addPurchase(answers, node.id, target));
            setAdding(false);
          }}
        />
      ) : (
        <button
          type="button"
          className="link link-primary min-h-8 text-sm"
          onClick={() => setAdding(true)}
        >
          Add a purchase
        </button>
      )}
    </div>
  );
}

function Group({
  shared,
  node,
  nested = false,
}: {
  shared: Shared;
  node: Extract<BuildNode, { children: string[] }>;
  nested?: boolean;
}) {
  const { answers, change } = shared;
  const title = heading(shared, node);
  // A chosen option is left out by clearing it; any other group is skipped here.
  const skipped = nested
    ? undefined
    : lineAnswers(answers, node.id).find((a) => a.action === 'skip');
  if (skipped) {
    return (
      <fieldset className="min-w-0 py-3">
        <legend className="font-semibold text-base-content/60 line-through">{title}</legend>
        <p className="text-sm text-primary">
          Skip{' '}
          <button
            type="button"
            className="link link-primary min-h-8"
            aria-label={`Use the printed group ${title}`}
            onClick={() => change(removeAnswer(answers, skipped.id))}
          >
            Use the printed group
          </button>
        </p>
      </fieldset>
    );
  }
  // An optional group is left out by choosing nothing.
  const skip = !nested && !(node.kind === 'choose' && node.min === 0) && (
    <button
      type="button"
      className="link link-primary block min-h-8 text-sm"
      aria-label={`Skip ${title}`}
      onClick={() => change(skipLine(answers, node.id, freeAnswerId(answers, node.id)))}
    >
      Skip this group
    </button>
  );
  if (node.kind !== 'choose' && node.kind !== 'spend') {
    return (
      <fieldset className="min-w-0 py-3">
        <legend className="font-semibold">{title}</legend>
        <Children shared={shared} node={node} />
        {skip}
      </fieldset>
    );
  }
  const adjustment = groupAdjustment(answers, node.id);
  const issues = shared.issues.filter(
    (i) => i.nodeId === node.id && (!i.answerId || i.answerId === adjustment?.id),
  );
  const only = node.kind === 'choose' ? shared.nodes.get(node.children[0] ?? '') : undefined;
  const radio =
    node.kind === 'choose' &&
    node.min === 1 &&
    node.max === 1 &&
    !adjustment &&
    !(node.children.length === 1 && only?.kind === 'buy' && only.repeat);
  const spent = node.kind === 'spend' ? spentUnder(shared, node) : 0;
  const wanted = node.kind === 'spend' ? (adjustment?.value ?? node.points) : 0;
  // The evaluator states what was selected; offer to make that the plan.
  const selected = issues
    .map((i) => /(?:; |\s)(-?\d+) selected\b/.exec(i.message)?.[1])
    .find((v) => v !== undefined);
  const unit = node.kind === 'choose' ? 'count' : 'points';
  return (
    <fieldset className={`min-w-0 ${nested ? '' : 'py-3'}`}>
      <legend className="font-semibold">{title}</legend>
      {node.children.map((childId) => (
        <Option
          key={childId}
          shared={shared}
          group={node}
          childId={childId}
          radio={radio}
          name={`${node.id}-option`}
        />
      ))}
      {node.kind === 'spend' && (
        <p className={`text-sm ${spent === wanted ? 'text-success' : ''}`}>
          {spent < 0 ? `−${-spent}` : spent} of {wanted < 0 ? `−${-wanted}` : wanted} points
        </p>
      )}
      <Problems issues={issues} />
      {adjustment ? (
        <p className="text-sm text-primary">
          Adjust · {adjustment.value} {adjustment.unit === 'count' ? 'choices' : 'points'}{' '}
          <button
            type="button"
            className="link link-primary min-h-8"
            onClick={() => change(setGroupAdjustment(answers, node.id, unit, null))}
          >
            Use the printed amount
          </button>
        </p>
      ) : (
        selected !== undefined && (
          <button
            type="button"
            className="link link-primary min-h-8 text-sm"
            onClick={() => change(setGroupAdjustment(answers, node.id, unit, Number(selected)))}
          >
            Adjust the plan to {selected.replace('-', '−')}{' '}
            {unit === 'count' ? 'choices' : 'points'}
          </button>
        )
      )}
      {(node.kind === 'spend' || additions(answers, node.id).length > 0) && (
        <Added shared={shared} node={node} />
      )}
      {skip}
    </fieldset>
  );
}

/** Which language uses the free native tongue (B23). */
function Allowances({ shared, plan }: { shared: Shared; plan: BuildPlanV1 }) {
  const { answers, character, context, change } = shared;
  const planned = activeLines(plan, answers)
    .filter((l) => l.target.kind === 'language')
    .map((l) => {
      const line = shared.lines.find(
        (r) => r.nodeId === l.nodeId && r.answerId === (l.answered ? l.answerId : undefined),
      );
      return {
        value: `answer:${l.answerId}`,
        label: line && line.label !== l.nodeId ? line.label : printedTarget(l.target, context),
      };
    });
  // A claim on the sheet stays visible so it can be withdrawn.
  if (!planned.length && !answers.nativeSpoken && !answers.nativeWritten) return null;
  return (
    <fieldset className="flex flex-wrap gap-2 py-3">
      <legend className="font-semibold">Native language</legend>
      {(
        [
          ['nativeSpoken', 'Spoken'],
          ['nativeWritten', 'Written'],
        ] as const satisfies readonly (readonly [Claim, string])[]
      ).map(([claim, label]) => {
        const current = answers[claim];
        const value = !current
          ? ''
          : 'ownedId' in current
            ? `owned:${current.ownedId}`
            : `answer:${current.answerId}`;
        return (
          <label key={claim} className="flex min-w-0 max-w-full flex-col gap-0.5 text-sm">
            <span className="text-base-content/70">{label}</span>
            <select
              className="select select-sm w-auto max-w-full"
              value={value}
              onChange={(event) => {
                const next = event.target.value;
                if (!next) return change(setClaim(answers, claim, undefined));
                change(
                  setClaim(
                    answers,
                    claim,
                    next.startsWith('owned:')
                      ? { ownedId: next.slice(6) }
                      : { answerId: next.slice(7) },
                  ),
                );
              }}
            >
              <option value="">Not claimed</option>
              {planned.map((p) => (
                <option key={p.value} value={p.value}>
                  {p.label}
                </option>
              ))}
              {character.languages.map((l) => (
                <option key={l.id} value={`owned:${l.id}`}>
                  {l.name} (on sheet)
                </option>
              ))}
            </select>
          </label>
        );
      })}
    </fieldset>
  );
}

export function PlanChoices({
  plan,
  ...rest
}: { plan: BuildPlanV1 } & Omit<Shared, 'nodes' | 'root'>) {
  const shared: Shared = { ...rest, root: plan.root, nodes: planNodes(plan) };
  const root = shared.nodes.get(plan.root);
  if (!root || !('children' in root)) return null;
  return (
    <>
      <Children shared={shared} node={root} />
      <Allowances shared={shared} plan={plan} />
      <Problems issues={shared.issues.filter((i) => !i.nodeId || i.nodeId === plan.root)} />
    </>
  );
}
