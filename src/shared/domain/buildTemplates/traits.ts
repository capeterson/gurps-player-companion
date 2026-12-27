import type { BuildTarget } from '../../schemas/buildTemplate.ts';
import type { CalculationInputs, PricingResolution } from '../../schemas/calculation.ts';
import type { LibraryTraitOut } from '../../schemas/campaignLibrary.ts';
import {
  CULTURAL_FAMILIARITY_POINTS,
  type TraitModifier,
  traitCreate,
} from '../../schemas/trait.ts';
import {
  canAdoptLibraryEntry,
  canonicalLibraryKey as key,
  modifierApplies,
} from '../libraryIdentity.ts';
import {
  definitionCalculation,
  definitionReference,
  findPricedDefinition,
  resolveLibraryPricing,
  resolveLocalModifier,
} from '../libraryPricing.ts';
import { traitPurchaseMechanics } from '../libraryPurchaseMechanics.ts';
import { computeLeveledTraitCost } from '../modifierMath.ts';
import { hasMagery } from '../spellCalc.ts';
import {
  type Buy,
  type Evaluation,
  Problem,
  amount,
  canonical,
  keep,
  metadata,
  option,
  sameName,
  settle,
} from './context.ts';
import { resolve } from './plan.ts';

type Trait = Extract<BuildTarget, { kind: 'trait' }>;
type Culture = Extract<BuildTarget, { kind: 'culture' }>;

function inputs(fixed: CalculationInputs = {}, selected: CalculationInputs = {}) {
  for (const [k, v] of Object.entries(fixed))
    if (Object.hasOwn(selected, k) && selected[k] !== v)
      throw new Problem(`The plan fixes ${k} at ${v}. Use Adjust to change it.`);
  return { ...selected, ...fixed };
}
function bind(ctx: Evaluation, resolved: PricingResolution) {
  for (const dependency of resolved.dependencies) {
    const entry = findPricedDefinition(ctx.input.catalog, dependency.reference);
    const row = ctx.input.catalog[dependency.reference.section].find((r) => r.id === entry?.id);
    if (!row) throw new Problem('A pricing dependency is unavailable.', 'unavailable');
    ctx.depend(row);
  }
}
function modifiersFor(ctx: Evaluation, buy: Buy, t: Trait, source: LibraryTraitOut) {
  const { catalog } = ctx.input;
  const selected = buy.pick.modifiers;
  const required = t.modifiers ?? [];
  const chosen = selected ?? required;
  const result: TraitModifier[] = [];
  const identities = new Set<string>();
  const groups = new Set<string>();
  for (const fixed of required)
    if (!chosen.some((m) => canonical(m.rule) === canonical(fixed.rule)))
      throw new Problem('A required modifier is missing.');
  for (const pick of chosen) {
    const { rule } = pick;
    const fixed = required.find((m) => canonical(m.rule) === canonical(rule));
    const values = inputs(fixed?.inputs, pick.inputs);
    const levels = fixed?.levels ?? pick.levels;
    if (levels !== undefined) {
      const level = amount(levels, typeof pick.levels === 'number' ? pick.levels : undefined);
      if (values.level !== undefined && values.level !== level)
        throw new Problem('Conflicting modifier levels.');
      values.level = level;
    }
    const local = 'localKey' in rule;
    const candidates = local
      ? source.availableModifiers.filter((m) => sameName(m.name, rule.localKey))
      : catalog.modifiers.filter(
          (m) => sameName(m.key || m.name, rule.key) && (m.sourceId ?? null) === rule.sourceId,
        );
    const def = candidates[0];
    if (!def || candidates.length !== 1)
      throw new Problem('Choose an available modifier.', 'unavailable');
    if ('applicability' in def) {
      if (!canAdoptLibraryEntry(def) || !modifierApplies(def, source))
        throw new Problem(`${def.name} cannot modify ${source.name}.`);
      ctx.depend(def);
      if (def.applicability.advisory)
        ctx.issue('gm_review', def.applicability.advisory, buy.origin);
    }
    const resolution = local
      ? resolveLocalModifier(catalog, source, def.name, values)
      : resolveLibraryPricing(catalog, definitionReference('modifiers', def), values);
    bind(ctx, resolution);
    const identity = `${resolution.definitionId}:${resolution.localModifier ?? ''}`;
    if (identities.has(identity) || (def.group && groups.has(def.group)))
      throw new Problem(`Duplicate or mutually exclusive modifier: ${def.name}.`);
    identities.add(identity);
    if (def.group) groups.add(def.group);
    const costValue = resolution.outputs.modifier;
    if (costValue === undefined) throw new Problem(`No price for ${def.name}.`, 'unavailable');
    result.push({
      name: def.name,
      category: def.category,
      costType: def.costType,
      costValue,
      pricingResolution: resolution,
      ...(def.description ? { description: def.description } : {}),
      ...(def.group ? { group: def.group } : {}),
    });
  }
  return result;
}

// Flat adjustments keep the normal purchase's calculation and modifier snapshots
// reproducible, including on explicit recalculation outside the template editor.
function adjustment(name: string, costValue: number): TraitModifier {
  return {
    name,
    costType: 'flat',
    costValue,
    category: costValue < 0 ? 'limitation' : 'enhancement',
  };
}
function resolvePrice(ctx: Evaluation, source: LibraryTraitOut, values: CalculationInputs) {
  const pricingResolution = resolveLibraryPricing(
    ctx.input.catalog,
    definitionReference('traits', source),
    values,
  );
  bind(ctx, pricingResolution);
  const basePoints = pricingResolution.outputs.points;
  if (basePoints === undefined) throw new Problem(`No price for ${source.name}.`, 'unavailable');
  return { pricingResolution, basePoints };
}
function price(ctx: Evaluation, buy: Buy, target: Trait | Culture, source: LibraryTraitOut) {
  if (target.kind === 'culture')
    return {
      level: null,
      variantName: null,
      modifiers: [] as TraitModifier[],
      pricingResolution: null,
      points: CULTURAL_FAMILIARITY_POINTS[target.origin],
    };
  const pick = buy.pick;
  const variantName = target.variants
    ? option(target.variants, pick.variant, 'variant')
    : (pick.variant ?? null);
  const variant = source.variants.find((v) => v.name === variantName);
  if (variantName && !variant) throw new Problem(`Unknown ${source.name} variant.`, 'unavailable');
  const values = inputs(target.inputs, pick.inputs);
  const level = target.levels === undefined ? pick.value : amount(target.levels, pick.value);
  if (level !== undefined) {
    if (values.level !== undefined && values.level !== level)
      throw new Problem('Conflicting trait levels.');
    values.level = level;
  }
  const rule = definitionCalculation('traits', source);
  if (values.level !== undefined && !rule?.inputs.some((i) => i.key === 'level'))
    throw new Problem(`${source.name} has no levels.`);
  const { pricingResolution, basePoints } = resolvePrice(ctx, source, values);
  const effective = pricingResolution.inputs.level ?? null;
  if (
    effective !== null &&
    (typeof effective !== 'number' || (source.maxLevel != null && effective > source.maxLevel))
  )
    throw new Problem(`Invalid ${source.name} level.`);
  const modifiers = modifiersFor(ctx, buy, target, source);
  const cost = {
    basePoints,
    modifiers,
    ...(variant ? { variant } : {}),
    limitationCapPercent: ctx.sheet.campaign.houseRules?.limitationCapPercent,
  };
  const full = computeLeveledTraitCost(cost);
  let points = full.total;
  if (
    hasMagery([{ name: source.name, level: effective }]) &&
    modifiers.some((m) => m.category === 'limitation')
  ) {
    // A custom calculation, not the legacy basePoints column, sets the
    // price of Magery 0. Limitations cannot discount that part, even flat ones.
    const protectedBase =
      effective == null || effective === 0
        ? basePoints
        : resolvePrice(ctx, source, { ...values, level: 0 }).basePoints;
    const base = computeLeveledTraitCost({
      ...cost,
      basePoints: protectedBase,
      modifiers: modifiers.filter((m) => m.category !== 'limitation'),
    });
    const levels = full.variantAdjusted - base.variantAdjusted;
    const limited =
      base.total +
      Math.max(
        0,
        computeLeveledTraitCost({
          basePoints: levels,
          modifiers: modifiers.filter(
            (m) => m.costType === 'percent' || m.category === 'limitation',
          ),
          limitationCapPercent: cost.limitationCapPercent,
        }).total,
      );
    if (limited !== points) modifiers.push(adjustment('Magery 0 (B66)', limited - points));
    points = limited;
  }
  if (target.selfControl || pick.selfControl !== undefined) {
    if (target.traitKind !== 'disadvantage' || !target.selfControl)
      throw new Problem('Choose self-control only on a starred disadvantage.');
    const roll = option(target.selfControl, pick.selfControl, 'self-control number');
    const adjusted = Math.trunc(points * { 6: 2, 9: 1.5, 12: 1, 15: 0.5 }[roll]);
    modifiers.push(adjustment(`Self-control (${roll})`, adjusted - points));
    points = adjusted;
  }
  return { level: effective, points, variantName, modifiers, pricingResolution };
}

function signature(mods: unknown[] | null) {
  return canonical(
    ((mods as TraitModifier[] | null) ?? []).map((m) => [
      m.name,
      m.costType,
      m.costValue,
      m.pricingResolution?.definitionId,
      m.pricingResolution?.inputs,
    ]),
  );
}
function describe(t: {
  name: string;
  level?: number | null | undefined;
  variantName?: string | null | undefined;
  modifiers: unknown[] | null;
  points: number;
}) {
  return [
    t.name,
    t.level,
    t.variantName,
    ...(t.modifiers ?? []).map((m) => (m as TraitModifier).name),
    `[${t.points}]`,
  ]
    .filter((v) => v != null)
    .join(' ');
}

export function projectTrait(ctx: Evaluation, buy: Buy, target: Trait | Culture) {
  const source = resolve(ctx, buy, target, ctx.input.catalog.traits);
  const { name, kind } = source;
  ctx.claim(buy, 'trait', key(source.key || name));
  const purchase = price(ctx, buy, target, source);
  const rows = ctx.sheet.traits;
  const candidates = rows.filter(
    (r) =>
      r.libraryTraitId === source.id ||
      sameName(r.name, name) ||
      ctx.input.catalog.traits.some(
        (d) => d.id === r.libraryTraitId && sameName(d.key || d.name, source.key || name),
      ),
  );
  const racial = ctx.race.traits.filter((t) => sameName(t.name, name));
  const negative = (k: string) => k === 'disadvantage' || k === 'quirk';
  if ([...candidates, ...racial].some((r) => negative(r.kind) !== negative(kind)))
    throw new Problem(`${name} conflicts with an opposing trait. Skip or swap this purchase.`);
  const inherited = racial[0];
  let raceCredit = 0;
  if (inherited) {
    const ordinary =
      inherited.level == null
        ? (purchase.pricingResolution?.outputs.points ?? source.basePoints)
        : resolvePrice(ctx, source, {
            ...purchase.pricingResolution?.inputs,
            level: inherited.level,
          }).basePoints;
    if (
      racial.length > 1 ||
      inherited.kind !== kind ||
      inherited.points !== ordinary ||
      canonical(inherited.effects) !== canonical(source.effects) ||
      purchase.variantName ||
      purchase.modifiers.length ||
      (inherited.level == null) !== (purchase.level == null)
    )
      throw new Problem(`Review the incompatible racial ${name} before adding this purchase.`);
    if (inherited.level == null || inherited.level >= (purchase.level ?? 0)) {
      if (buy.exact && inherited.level !== purchase.level)
        throw new Problem(`Cannot lower racial ${name}.`);
      settle(buy, purchase.points, purchase.points, true);
      return;
    }
    raceCredit = inherited.points;
    purchase.points -= raceCredit;
    if (hasMagery([{ name, level: inherited.level }])) {
      // The sheet takes the highest Magery level, not the sum.
      purchase.modifiers.push(adjustment('Racial credit', -raceCredit));
    } else {
      purchase.level = (purchase.level ?? 0) - inherited.level;
      const gap = resolvePrice(ctx, source, {
        ...purchase.pricingResolution?.inputs,
        level: purchase.level,
      });
      purchase.pricingResolution = gap.pricingResolution;
      const difference = purchase.points - gap.basePoints;
      if (difference) purchase.modifiers.push(adjustment('Racial base', difference));
    }
  }
  const row = ctx.existing(
    buy,
    candidates,
    (r) => r.libraryTraitId === source.id && r.kind === kind,
  );
  const { level, points, variantName, modifiers } = purchase;
  buy.line.label = describe({ name, ...purchase }).slice(0, 160);
  const targetPoints = points + raceCredit;
  if (row && buy.pick.resolution === 'keep_mine' && !buy.check)
    return keep(buy, row.points + raceCredit, !!inherited);
  const compatible =
    row &&
    row.libraryTraitId === source.id &&
    row.kind === kind &&
    (row.level === null) === (level === null) &&
    (row.variantName ?? null) === variantName &&
    signature(row.modifiers) === signature(modifiers) &&
    (!row.pricingResolution ||
      canonical({ ...row.pricingResolution.inputs, level: null }) ===
        canonical({ ...purchase.pricingResolution?.inputs, level: null }));
  const stronger = row && row.level !== null && level !== null && row.level > level;
  const combine = ctx.input.answers.mode === 'combine';
  if (
    row &&
    compatible &&
    (row.level === level ||
      (stronger &&
        (combine || (!negative(kind) && !buy.exact && buy.pick.resolution !== 'use_template'))))
  ) {
    if (
      target.kind === 'culture' &&
      target.origin === 'home' &&
      row.points !== 0 &&
      !buy.pick.resolution
    )
      throw new Problem(`Review the saved price for ${name}.`, 'unanswered');
    if (row.points === points || buy.pick.resolution !== 'use_template' || stronger) {
      if (points !== row.points) buy.line.deviation = `Keep ${describe(row)}`.slice(0, 1000);
      if (stronger) buy.funding = targetPoints;
      settle(buy, row.points + raceCredit, row.points + raceCredit, !!inherited);
      return;
    }
  }
  if (buy.check) throw new Problem(`${name} is required.`);
  if (
    row &&
    (!compatible || stronger || (negative(kind) && !combine)) &&
    buy.pick.resolution !== 'use_template'
  )
    throw new Problem(
      `Keep ${describe(row)} or use ${describe({ name, ...purchase })}?`,
      'unanswered',
    );
  if (target.kind === 'culture' && target.origin === 'home') {
    const home = ctx.input.answers.homeCulture;
    if (
      (home &&
        ('answerId' in home ? home.answerId !== buy.origin.answerId : home.ownedId !== row?.id)) ||
      rows.some((r) => r.kind === kind && r.id !== row?.id && r.points === 0) ||
      ctx.race.traits.some((r) => r.kind === kind && !r.points)
    )
      throw new Problem('Only one home culture is free. Choose a paid familiarity.');
  }
  const value = traitCreate.parse({
    ...purchase,
    kind,
    name: row && compatible ? row.name : name,
    libraryTraitId: source.id,
    notes: row ? row.notes : source.description,
    customEffects: row?.customEffects ?? [],
    disadvantageLimitExempt: row?.disadvantageLimitExempt ?? false,
  });
  const id = row?.id ?? ctx.create(buy);
  const delta = points - (row?.points ?? 0);
  settle(buy, targetPoints, targetPoints - delta, !!inherited);
  ctx.change(
    buy,
    { kind: 'trait', id },
    row ? describe(row) : null,
    describe(value),
    delta,
    !!row && (!compatible || !!stronger || (points < 0 && points !== row.points)),
  );
  ctx.writes.push({ kind: 'trait', id, operation: row ? 'update' : 'create', value });
  const next = {
    ...metadata(ctx, id),
    ...value,
    level,
    variantName,
    notes: value.notes ?? null,
    libraryTraitId: source.id,
    libraryEffects: source.effects,
    libraryMechanics: traitPurchaseMechanics(source),
  };
  if (row) rows[rows.indexOf(row)] = next;
  else rows.push(next);
}
