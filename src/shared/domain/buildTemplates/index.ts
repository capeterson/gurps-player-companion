import type { BuildReviewV1 } from '../../schemas/buildTemplate.ts';
import { TEMP_AXIS_LABELS } from '../../schemas/character.ts';
import { computeCapUsage, computePointBreakdown } from '../characterCalc.ts';
import { canAdoptLibraryEntry } from '../libraryIdentity.ts';
import { Evaluation, sameName } from './context.ts';
import type { BuildEvaluationInput, EvaluateBuildTemplate } from './contract.ts';
import { projectLanguage, validateAllowances } from './languages.ts';
import { assemble } from './plan.ts';
import { projectStats } from './stats.ts';
import { projectTraining } from './training.ts';
import { projectTrait } from './traits.ts';

export { buildChildId } from './childId.ts';
export { eligibleEntries } from './plan.ts';

function budget(sheet: BuildEvaluationInput['sheet']) {
  const { character, traits, skills, languages, techniques, spells, campaign } = sheet;
  const attrs = {
    ...character,
    tempEffects: [],
    dodgeMod: 0,
    parryMod: 0,
    blockMod: 0,
    drMod: 0,
    frightCheckMod: 0,
  };
  const target =
    campaign.pointTarget == null ? null : campaign.pointTarget + character.earnedPoints;
  const points = computePointBreakdown(
    attrs,
    traits,
    skills,
    languages,
    techniques,
    spells,
    target,
    character.race?.snapshot?.points ?? 0,
  );
  return {
    total: points.total,
    available: target == null ? null : points.unspent,
    ...computeCapUsage(attrs, traits, languages),
  };
}

function taboos(ctx: Evaluation) {
  for (const declaration of [...ctx.race.features, ...ctx.race.traits.map((t) => t.name)]) {
    if (!/\btaboo\b/i.test(declaration)) continue;
    const named = /^taboo(?: traits?)?\s*(?:\((.+)\)|:\s*(.+))$/i.exec(declaration.trim());
    const rule = named?.[1] ?? named?.[2];
    const conflict =
      rule &&
      ctx.writes.some((w) =>
        w.kind === 'stats'
          ? ctx.changes.some(
              (c) =>
                'axis' in c.subject &&
                [
                  TEMP_AXIS_LABELS[c.subject.axis],
                  `Fixed ${TEMP_AXIS_LABELS[c.subject.axis]}`,
                ].some((label) => sameName(rule, label)),
            )
          : w.operation !== 'delete' && sameName(rule, w.value.name),
      );
    ctx.issue(conflict ? 'illegal' : 'gm_review', `Racial restriction: ${declaration}`);
  }
}

export const evaluateBuildTemplate: EvaluateBuildTemplate = (input) => {
  const ctx = new Evaluation(input);
  const { template, sheet, complete } = input;
  const { character, campaign } = sheet;
  const before = budget(sheet);
  if (!complete)
    ctx.issue('unavailable', 'Load the complete character, campaign and library before reviewing.');
  if (!canAdoptLibraryEntry(template))
    ctx.issue('unavailable', 'This template is not available to build.');
  ctx.attempt({ nodeId: template.plan.root }, () => ctx.depend(template));
  if (!ctx.issues.length) {
    const verifyGroups = assemble(ctx);
    projectStats(ctx);
    for (const check of [false, true]) {
      for (const buy of ctx.buys) {
        if (buy.check !== check) continue;
        const target = buy.target;
        if (target.kind === 'trait' || target.kind === 'culture')
          ctx.attempt(buy.origin, () => projectTrait(ctx, buy, target));
        if (target.kind === 'language')
          ctx.attempt(buy.origin, () => projectLanguage(ctx, buy, target));
      }
    }
    validateAllowances(ctx);
    projectTraining(ctx);
    taboos(ctx);
    verifyGroups();
  }
  const { changes, lines, issues, writes } = ctx;
  const after = budget(ctx.sheet);
  const creationConfirmationRequired = changes.some(
    (c) => c.reduction || c.delta < 0 || c.after === null,
  );
  if (creationConfirmationRequired && character.earnedPoints !== 0)
    ctx.issue(
      'illegal',
      'This character has earned points. Keep or omit each reduction and new negative purchase.',
    );
  const customizedPoints = lines.reduce((sum, l) => sum + (l.targetPoints ?? 0), 0);
  const matchedPoints = lines.reduce((sum, l) => sum + (l.matchedPoints ?? 0), 0);
  const base = ctx.buys.reduce((sum, b) => sum + (b.lens ? 0 : (b.line.targetPoints ?? 0)), 0);
  const known = complete && lines.length > 0 && lines.every((l) => l.targetPoints !== null);
  if (known && template.printedPoints != null && base !== template.printedPoints)
    ctx.issue(
      'warning',
      `The base purchases cost ${base} instead of the printed ${template.printedPoints}.`,
    );
  if (issues.length > 1000) {
    issues.length = 999;
    ctx.issue('illegal', 'Resolve the first issues before reviewing the remaining lines.');
  }
  const common = {
    version: 1 as const,
    campaignId: character.campaignId,
    characterId: character.id,
    templateId: template.id,
    templateRevision: template.revision,
    basis: ctx.basis(),
    earnedPoints: character.earnedPoints,
    printedPoints: template.printedPoints ?? null,
    disadvantageCap: campaign.disadvantageCap,
    quirkCap: campaign.quirkCap,
    lines,
    issues,
    before,
    changes,
  };
  if (issues.some((i) => i.kind !== 'warning' && i.kind !== 'gm_review')) {
    const review: BuildReviewV1 = {
      ...common,
      state: 'blocked',
      customizedPoints: known ? customizedPoints : null,
      matchedPoints: known ? matchedPoints : null,
      after: known ? after : null,
    };
    return { review, writes: [] };
  }
  const settled = { ...common, customizedPoints, matchedPoints, after };
  const [first, ...others] = writes;
  if (!first) return { review: { ...settled, state: 'unchanged' }, writes: [] };
  return {
    review: { ...settled, state: 'ready', creationConfirmationRequired },
    writes: [first, ...others],
  };
};
