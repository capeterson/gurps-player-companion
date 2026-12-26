/**
 * Pure edits of the builder's raw answers. An absent answer means unanswered;
 * answers of unchosen branches are kept so choosing them again restores them.
 */
import type {
  BuildAnswer,
  BuildAnswersV1,
  BuildNode,
  BuildPlanV1,
  BuildTarget,
} from '../../../shared/schemas/buildTemplate.ts';

export type LineAnswer = Exclude<BuildAnswer, { action: 'adjust_group' }>;
export type Pick = NonNullable<Extract<BuildAnswer, { action: 'select' }>['pick']>;
export type PickPatch = { [K in keyof Pick]?: Pick[K] | undefined };
export type Claim = 'nativeSpoken' | 'nativeWritten';
export type ClaimValue = BuildAnswersV1['nativeSpoken'];

/** Answers that stand for one occurrence of a line, not an addition or a group change. */
export function lineAnswers(answers: BuildAnswersV1, nodeId: string): LineAnswer[] {
  return answers.decisions.filter(
    (a): a is LineAnswer =>
      a.nodeId === nodeId && a.action !== 'add' && a.action !== 'adjust_group',
  );
}

export type Addition = Extract<BuildAnswer, { target: unknown }>;

export function additions(answers: BuildAnswersV1, nodeId: string) {
  return answers.decisions.filter((a): a is Addition => a.nodeId === nodeId && a.action === 'add');
}

export function groupAdjustment(answers: BuildAnswersV1, nodeId: string) {
  return answers.decisions.find(
    (a): a is Extract<BuildAnswer, { action: 'adjust_group' }> =>
      a.nodeId === nodeId && a.action === 'adjust_group',
  );
}

export function freeAnswerId(answers: BuildAnswersV1, nodeId: string): string {
  const used = new Set(answers.decisions.map((a) => a.id));
  if (!used.has(nodeId)) return nodeId;
  for (let n = 2; ; n++) {
    const id = `${nodeId.slice(0, 150)}~${n}`;
    if (!used.has(id)) return id;
  }
}

function replace(answers: BuildAnswersV1, id: string, next: BuildAnswer | null): BuildAnswersV1 {
  const index = answers.decisions.findIndex((a) => a.id === id);
  const decisions = [...answers.decisions];
  if (index < 0) {
    if (next) decisions.push(next);
  } else if (next) decisions[index] = next;
  else decisions.splice(index, 1);
  return { ...answers, decisions };
}

export function removeAnswer(answers: BuildAnswersV1, id: string): BuildAnswersV1 {
  return replace(answers, id, null);
}

/**
 * Change one line's picks. `keep` retains an empty selection, which is what
 * chooses an option; a fixed line with no picks left needs no answer.
 */
export function setPick(
  answers: BuildAnswersV1,
  nodeId: string,
  answerId: string,
  patch: PickPatch,
  keep = false,
): BuildAnswersV1 {
  const current = answers.decisions.find((a) => a.id === answerId);
  const merged: Record<string, unknown> = {
    ...(current && 'pick' in current ? current.pick : {}),
    ...patch,
  };
  for (const key of Object.keys(merged)) if (merged[key] === undefined) delete merged[key];
  const pick = merged as Pick;
  if (current && current.action !== 'select' && current.action !== 'adjust_group') {
    if (current.action === 'skip') return answers;
    return replace(answers, answerId, { ...current, pick });
  }
  if (!keep && Object.keys(pick).length === 0) return replace(answers, answerId, null);
  return replace(answers, answerId, { id: answerId, nodeId, action: 'select', pick });
}

export function skipLine(
  answers: BuildAnswersV1,
  nodeId: string,
  answerId: string,
): BuildAnswersV1 {
  return replace(answers, answerId, { id: answerId, nodeId, action: 'skip' });
}

/** A different row for this line. The same entry is an adjustment, another one a swap. */
export function changeLine(
  answers: BuildAnswersV1,
  nodeId: string,
  answerId: string,
  target: BuildTarget,
  printed: BuildTarget | undefined,
): BuildAnswersV1 {
  const current = answers.decisions.find((a) => a.id === answerId);
  const action =
    current?.action === 'add' ? 'add' : sameSubject(printed, target) ? 'adjust' : 'swap';
  return replace(answers, answerId, { id: answerId, nodeId, action, target });
}

function sameSubject(a: BuildTarget | undefined, b: BuildTarget): boolean {
  if (!a || a.kind !== b.kind) return false;
  if (a.kind === 'stat') return b.kind === 'stat' && a.axis === b.axis;
  if (b.kind === 'stat') return false;
  return JSON.stringify(a.entry) === JSON.stringify(b.entry);
}

export function addPurchase(
  answers: BuildAnswersV1,
  nodeId: string,
  target: BuildTarget,
): BuildAnswersV1 {
  const id = freeAnswerId(answers, `${nodeId.slice(0, 140)}+add`);
  return { ...answers, decisions: [...answers.decisions, { id, nodeId, action: 'add', target }] };
}

export function setGroupAdjustment(
  answers: BuildAnswersV1,
  nodeId: string,
  unit: 'count' | 'points',
  value: number | null,
): BuildAnswersV1 {
  const current = groupAdjustment(answers, nodeId);
  if (value === null) return current ? replace(answers, current.id, null) : answers;
  const id = current?.id ?? freeAnswerId(answers, `${nodeId.slice(0, 140)}=adjust`);
  return replace(answers, id, { id, nodeId, action: 'adjust_group', unit, value });
}

/** Choose one option of a single-pick group, dropping the other options' selections. */
export function chooseOnly(
  answers: BuildAnswersV1,
  siblings: readonly string[],
  nodeId: string,
): BuildAnswersV1 {
  const others = new Set(siblings.filter((id) => id !== nodeId));
  const decisions = answers.decisions.filter(
    (a) => a.action === 'add' || a.action === 'adjust_group' || !others.has(a.nodeId),
  );
  if (decisions.some((a) => a.nodeId === nodeId && a.action !== 'add')) {
    return { ...answers, decisions };
  }
  const id = freeAnswerId({ ...answers, decisions }, nodeId);
  return { ...answers, decisions: [...decisions, { id, nodeId, action: 'select', pick: {} }] };
}

/** Select or clear an option of a multiple-pick group. */
export function toggleOption(
  answers: BuildAnswersV1,
  nodeId: string,
  chosen: boolean,
): BuildAnswersV1 {
  if (chosen) {
    const id = freeAnswerId(answers, nodeId);
    return {
      ...answers,
      decisions: [...answers.decisions, { id, nodeId, action: 'select', pick: {} }],
    };
  }
  const ids = new Set(lineAnswers(answers, nodeId).map((a) => a.id));
  return { ...answers, decisions: answers.decisions.filter((a) => !ids.has(a.id)) };
}

export function setClaim(answers: BuildAnswersV1, claim: Claim, value: ClaimValue): BuildAnswersV1 {
  const next = { ...answers };
  if (value) next[claim] = value;
  else delete next[claim];
  return next;
}

/** Drop answers to lines the template no longer has. */
export function withoutOutdated(answers: BuildAnswersV1, plan: BuildPlanV1): BuildAnswersV1 {
  const known = new Set(plan.nodes.map((n) => n.id));
  return { ...answers, decisions: answers.decisions.filter((a) => known.has(a.nodeId)) };
}

export function planNodes(plan: BuildPlanV1): ReadonlyMap<string, BuildNode> {
  return new Map(plan.nodes.map((n) => [n.id, n]));
}

/** One purchase the plan currently asks for: chosen, fixed or added. */
export interface ActiveLine {
  readonly nodeId: string;
  /** The stored answer, or the id one would take. */
  readonly answerId: string;
  readonly answered: boolean;
  readonly target: BuildTarget;
}

/** The purchases in branches that are chosen and not skipped, in printed order. */
export function activeLines(plan: BuildPlanV1, answers: BuildAnswersV1): ActiveLine[] {
  const nodes = planNodes(plan);
  const found: ActiveLine[] = [];
  function visit(nodeId: string, optional: boolean) {
    const node = nodes.get(nodeId);
    if (!node) return;
    const chosen = lineAnswers(answers, nodeId);
    if (optional && !chosen.length) return;
    for (const answer of chosen.length ? chosen : [undefined]) {
      if (answer?.action === 'skip') continue;
      const changed = answer && 'target' in answer ? answer.target : undefined;
      const target = changed ?? ('target' in node ? node.target : undefined);
      if (target) {
        if (node.kind !== 'check')
          found.push({
            nodeId,
            answerId: answer?.id ?? nodeId,
            answered: answer !== undefined,
            target,
          });
        continue;
      }
      if (!('children' in node)) continue;
      const selector = node.kind === 'choose' || node.kind === 'spend';
      for (const child of node.children) visit(child, selector);
      for (const added of additions(answers, nodeId))
        found.push({ nodeId, answerId: added.id, answered: true, target: added.target });
    }
  }
  visit(plan.root, false);
  return found;
}

/** A native-language claim ends with the purchase it names. */
export function withLiveClaims(plan: BuildPlanV1, answers: BuildAnswersV1): BuildAnswersV1 {
  let next = answers;
  for (const claim of ['nativeSpoken', 'nativeWritten'] as const) {
    const value = next[claim];
    if (!value || !('answerId' in value)) continue;
    const line = activeLines(plan, next).find(
      (l) => l.answerId === value.answerId && l.target.kind === 'language',
    );
    if (!line) next = setClaim(next, claim, undefined);
    // The claim names an answer, so the line keeps one.
    else if (!line.answered) next = setPick(next, line.nodeId, line.answerId, {}, true);
  }
  return next;
}
