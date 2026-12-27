import type { BuildAnswer, BuildNode, BuildTarget } from '../../schemas/buildTemplate.ts';
import { canAdoptLibraryEntry, canonicalLibraryKey as key } from '../libraryIdentity.ts';
import { effectiveSpecializationPolicy } from '../librarySkillSpecializations.ts';
import {
  type Buy,
  type Evaluation,
  type Line,
  Problem,
  requireChoice,
  sameName,
} from './context.ts';
import type { BuildCatalog } from './contract.ts';

type Choice = Exclude<BuildAnswer, { action: 'adjust_group' }>;
const deviation = { skip: 'Skip', adjust: 'Adjust', swap: 'Swap', add: 'Add' };

/** Walk the rooted plan, not the answer list: stale answers in inactive branches
 * are not instructions. Record the span of each group for bottom-up accounting. */
export function assemble(ctx: Evaluation) {
  const { template, answers } = ctx.input;
  const nodes = new Map(template.plan.nodes.map((n) => [n.id, n]));
  const decisions = new Map<string, BuildAnswer[]>();
  for (const answer of answers.decisions) {
    if (!nodes.has(answer.nodeId))
      ctx.issue('unavailable', 'A line has changed. Review your choices.');
    const list = decisions.get(answer.nodeId) ?? [];
    list.push(answer);
    decisions.set(answer.nodeId, list);
  }
  const lenses = new Set<string>();
  const allocations: (() => void)[] = [];
  function visit(id: string, optional: boolean, lens?: string): number {
    const node = nodes.get(id);
    if (!node) throw new Problem('Missing plan line.', 'unavailable');
    const rows = decisions.get(id) ?? [];
    const selected = rows.filter(
      (a): a is Choice => a.action !== 'adjust_group' && a.action !== 'add',
    );
    if (optional && !selected.length) return 0;
    const limit = node.kind === 'buy' ? (node.repeat ?? 1) : 1;
    if (selected.length > limit) {
      ctx.issue('illegal', `Choose this line at most ${limit} times.`, { nodeId: id });
      return 0;
    }
    const adjustments = rows.filter((a) => a.action === 'adjust_group');
    const additions = rows.filter((a) => a.action === 'add');
    if (
      adjustments.length > 1 ||
      (adjustments.length && node.kind !== 'choose' && node.kind !== 'spend')
    )
      ctx.issue('illegal', 'Adjust a single count or point pool.', { nodeId: id });
    if ((node.kind === 'buy' || node.kind === 'check') && additions.length)
      ctx.issue('illegal', 'Add purchases to a group.', { nodeId: id });
    let count = 0;
    for (const decision of selected.length ? selected : [undefined]) {
      const origin = { nodeId: id, ...(decision ? { answerId: decision.id } : {}) };
      if (decision?.action === 'skip') {
        ctx.lines.push({
          ...origin,
          label: node.label ?? id,
          ownedIds: [],
          targetPoints: 0,
          matchedPoints: 0,
          deviation: 'Skip',
        });
        continue;
      }
      if (node.kind === 'check' && decision && decision.action !== 'select') {
        ctx.issue('illegal', 'A Check cannot fund a purchase.', origin);
        continue;
      }
      if (node.kind === 'buy' || node.kind === 'check' || (decision && 'target' in decision)) {
        if (node.kind !== 'check') count++;
        const target =
          decision && 'target' in decision
            ? decision.target
            : 'target' in node
              ? node.target
              : undefined;
        if (target) append(node, target, decision, lens);
        continue;
      }
      const start = ctx.buys.length;
      const activeLens = node.kind === 'lens' ? node.id : lens;
      if (node.kind === 'lens') lenses.add(id);
      const selector = node.kind === 'choose' || node.kind === 'spend';
      let slots = 0;
      for (const child of node.children) slots += visit(child, selector, activeLens);
      for (const addition of additions) {
        if ('target' in addition) append(node, addition.target, addition, activeLens);
        slots++;
      }
      // A package fills one slot only when it contains a purchase.
      if (slots) count++;
      const end = ctx.buys.length;
      const adjustment = adjustments[0];
      if (adjustment) {
        if (
          adjustment.unit !== (node.kind === 'choose' ? 'count' : 'points') ||
          (adjustment.unit === 'count' && (adjustment.value < 0 || adjustment.value > 200))
        )
          ctx.issue('illegal', 'Use a valid count or signed point allocation.', origin);
        ctx.lines.push({
          nodeId: id,
          answerId: adjustment.id,
          label: node.label ?? id,
          ownedIds: [],
          targetPoints: 0,
          matchedPoints: 0,
          deviation: `Adjust ${adjustment.unit} to ${adjustment.value}`,
        });
      }
      if (node.kind === 'choose') {
        const min = adjustment?.value ?? node.min;
        const max = adjustment?.value ?? node.max;
        if (slots < min || slots > max)
          ctx.issue(
            'unanswered',
            `Choose ${min === max ? min : `${min}–${max}`} options; ${slots} selected.`,
            origin,
          );
      }
      if (node.kind === 'spend' || node.kind === 'lens')
        allocations.push(() => {
          const group = ctx.buys.slice(start, end);
          if (group.some((b) => b.line.targetPoints === null)) return;
          const actual = group.reduce(
            (sum, b) => (b.check ? sum : sum + (b.funding ?? b.line.targetPoints ?? 0)),
            0,
          );
          if (node.kind === 'spend') {
            const requested = adjustment?.value ?? node.points;
            if (actual !== requested)
              ctx.issue(
                'unanswered',
                `Allocate ${requested} points; ${actual} selected. Change the picks or adjust the allocation.`,
                origin,
              );
          } else {
            for (const other of node.excludes ?? [])
              if (lenses.has(other))
                ctx.issue(
                  'illegal',
                  `${node.label} excludes ${nodes.get(other)?.label ?? other}.`,
                  origin,
                );
            if (node.printedPoints != null && node.printedPoints !== actual)
              ctx.issue(
                'warning',
                `${node.label} costs ${actual} instead of ${node.printedPoints}.`,
                origin,
              );
          }
        });
    }
    return count;
  }
  function append(node: BuildNode, target: BuildTarget, answer?: Choice, lens?: string) {
    const origin = { nodeId: node.id, ...(answer ? { answerId: answer.id } : {}) };
    const line: Line = {
      ...origin,
      label: node.label ?? node.id,
      targetPoints: null,
      matchedPoints: null,
      ownedIds: [],
    };
    if (answer && answer.action !== 'select') line.deviation = deviation[answer.action];
    const pick = answer && 'pick' in answer ? (answer.pick ?? {}) : {};
    ctx.lines.push(line);
    ctx.buys.push({
      origin,
      line,
      target,
      pick,
      check: node.kind === 'check',
      exact: node.kind === 'buy' && node.match === 'exact',
      ...(lens ? { lens } : {}),
    });
  }
  visit(template.plan.root, false);
  return () => {
    for (const validate of allocations) validate();
  };
}

type Entry = BuildCatalog['traits' | 'skills' | 'spells' | 'languages'][number];
type Named = Exclude<BuildTarget, { kind: 'stat' }>;

/** Also used by the chooser: only exact editions are purchasable, even when
 * the filter itself allows a number of editions. */
export function eligibleEntries<T extends Entry>(target: Named, rows: readonly T[]) {
  const f = target.entry;
  return rows.filter((row) => {
    if (
      !canAdoptLibraryEntry(row) ||
      (f.sourceId !== undefined && f.sourceId !== (row.sourceId ?? null))
    )
      return false;
    if (target.kind === 'trait' && (!('kind' in row) || row.kind !== target.traitKind))
      return false;
    if (target.kind === 'culture' && (!('kind' in row) || row.kind !== 'cultural_familiarity'))
      return false;
    if (target.kind === 'skill') {
      if (!('attribute' in row)) return false;
      const policy = effectiveSpecializationPolicy(
        row.specializationPolicy,
        row.defaultSpecialization,
      );
      if (
        target.specialty &&
        (policy.kind === 'none' ||
          ('options' in policy &&
            !policy.options.some((s) => sameName(s.name, target.specialty ?? ''))))
      )
        return false;
    }
    if (target.kind === 'language' && !('isSignLanguage' in row)) return false;
    if (target.kind === 'spell' && !('baseEnergyCost' in row)) return false;
    if ('key' in f) return sameName(f.key, row.key || row.name);
    if (f.namePrefix && !key(row.name).startsWith(key(f.namePrefix))) return false;
    if (
      'tag' in f &&
      f.tag &&
      (!('tags' in row) || !row.tags.some((t) => sameName(t, f.tag ?? '')))
    )
      return false;
    if (
      'group' in f &&
      f.group &&
      (!('groups' in row) || !row.groups.some((g) => sameName(g, f.group ?? '')))
    )
      return false;
    if ('attribute' in f && f.attribute && (!('attribute' in row) || row.attribute !== f.attribute))
      return false;
    if (
      'difficulty' in f &&
      f.difficulty &&
      (!('difficulty' in row) || row.difficulty !== f.difficulty)
    )
      return false;
    if (
      'college' in f &&
      f.college &&
      (!('college' in row) || !sameName(row.college ?? '', f.college))
    )
      return false;
    return true;
  });
}
export function resolve<T extends Entry>(
  ctx: Evaluation,
  buy: Buy,
  target: Named,
  rows: readonly T[],
) {
  const ref = requireChoice(
    buy.pick.entry ?? ('key' in target.entry ? target.entry : undefined),
    `a ${target.kind}`,
  );
  const found = eligibleEntries(target, rows).filter(
    (row) => sameName(row.key || row.name, ref.key) && (row.sourceId ?? null) === ref.sourceId,
  );
  const row = found[0];
  if (!row || found.length !== 1)
    throw new Problem(
      `Choose an available ${target.kind} matching this line and edition.`,
      'unavailable',
    );
  ctx.depend(row);
  buy.line.label = row.name;
  return row;
}
