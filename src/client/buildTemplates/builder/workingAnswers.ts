/** Only active, parsed answers go into a review. Keep the rest in the device draft. */
import type { BuildAnswersV1, BuildPlanV1 } from '../../../shared/schemas/buildTemplate.ts';
import { EMPTY_BUILD_DRAFT } from '../drafts/draftScope.ts';
import { type LineAnswer, planNodes } from './answers.ts';

export type NumberKind = 'integer' | 'decimal' | 'speed';
interface TextEdit {
  nodeId: string;
  /** null is the group's Add a purchase editor, before it has an answer. */
  answerId: string | null;
  field: string;
  kind: NumberKind | 'line';
  text: string;
}

export const EMPTY_BUILDER = {
  ...EMPTY_BUILD_DRAFT,
  edits: [] as TextEdit[],
  parked: [] as LineAnswer[],
};

export interface EditBuffer {
  edits: TextEdit[];
  setEdits: (edits: TextEdit[]) => void;
}

export interface LineBuffer {
  read(field: string): string | undefined;
  write(field: string, kind: TextEdit['kind'], text: string | undefined): void;
  clearNumbers(): void;
  clear(): void;
}

export function lineBuffer(
  { edits, setEdits }: EditBuffer,
  nodeId: string,
  answerId: string | null,
): LineBuffer {
  const own = (edit: TextEdit) => edit.nodeId === nodeId && edit.answerId === answerId;
  return {
    read(field: string) {
      return edits.find((edit) => own(edit) && edit.field === field)?.text;
    },
    write(field: string, kind: TextEdit['kind'], text: string | undefined) {
      const next = edits.filter((edit) => !own(edit) || edit.field !== field);
      if (text !== undefined) next.push({ nodeId, answerId, field, kind, text });
      if (text !== undefined || next.length !== edits.length) setEdits(next);
    },
    clearNumbers() {
      const next = edits.filter((edit) => !own(edit) || edit.kind === 'line');
      if (next.length !== edits.length) setEdits(next);
    },
    clear() {
      if (edits.some(own)) setEdits(edits.filter((edit) => !own(edit)));
    },
  };
}

/** Basic Speed is displayed in points of Speed, stored in integer quarters. */
export function readNumber(text: string, kind: NumberKind): number | undefined {
  const raw = text.trim().replace(/^−/, '-');
  if (!/^[+-]?(?:\d+|\d*\.\d+)$/.test(raw)) return undefined;
  const n = Number(raw) * (kind === 'speed' ? 4 : 1);
  if (kind === 'decimal') return Number.isFinite(n) ? n : undefined;
  return Number.isSafeInteger(n) ? n : undefined;
}

export function reviewInputs(plan: BuildPlanV1, draft: typeof EMPTY_BUILDER) {
  const { answers, edits } = draft;
  const nodes = planNodes(plan);
  const active = new Set<string>();
  const chosen = new Set<string>();
  const skipped = new Set<string>();
  for (const answer of answers.decisions) {
    if (answer.action === 'skip') skipped.add(answer.nodeId);
    else if (answer.action !== 'add' && answer.action !== 'adjust_group') chosen.add(answer.nodeId);
  }
  function visit(id: string, optional: boolean) {
    const node = nodes.get(id);
    if (!node) return;
    if (optional && !chosen.has(id) && !skipped.has(id)) return;
    active.add(id);
    if (!skipped.has(id) && 'children' in node)
      for (const child of node.children)
        visit(child, node.kind === 'choose' || node.kind === 'spend');
  }
  visit(plan.root, false);
  // Unknown nodes still need the evaluator's stale-choice warning.
  const decisions = answers.decisions.filter(
    (a) =>
      !nodes.has(a.nodeId) ||
      (active.has(a.nodeId) && (!skipped.has(a.nodeId) || a.action === 'skip')),
  );
  const unfinished = edits.some((edit) => {
    if (!active.has(edit.nodeId)) return false;
    if (skipped.has(edit.nodeId))
      return edit.kind === 'line' && nodes.get(edit.nodeId)?.kind === 'buy';
    return edit.kind === 'line' || readNumber(edit.text, edit.kind) === undefined;
  });
  const selected: BuildAnswersV1 =
    decisions.length === answers.decisions.length ? answers : { ...answers, decisions };
  return { selected, unfinished };
}
