import type { BuildTarget } from '../../schemas/buildTemplate.ts';
import { LANGUAGE_MIN_IQ } from '../../schemas/language.ts';
import { type SkillOut, skillCreate } from '../../schemas/skill.ts';
import { spellCreate } from '../../schemas/spell.ts';
import { projectCampaignRulesForEvaluation } from '../campaignRules.ts';
import {
  type CharacterDetailInputSkill,
  type CharacterDetailInputSpell,
  buildCharacterDetail,
} from '../characterDetail.ts';
import { skillDisplayName } from '../defenseCalc.ts';
import { canonicalLibraryKey as key } from '../libraryIdentity.ts';
import { purchaseTechLevelPolicy, skillPurchaseMechanics } from '../libraryPurchaseMechanics.ts';
import {
  effectiveSpecializationPolicy,
  librarySkillCopyNotes,
  resolveLibrarySkillSpecialization,
} from '../librarySkillSpecializations.ts';
import {
  attributeLevelFor,
  pointsForSkillLevel,
  resolveSkillLevelBreakdowns,
  skillOffset,
} from '../skillCalc.ts';
import {
  type Buy,
  type Evaluation,
  Problem,
  amount,
  keep,
  metadata,
  requireChoice,
  sameName,
  settle,
} from './context.ts';
import { resolve } from './plan.ts';

type Training = Extract<BuildTarget, { kind: 'skill' | 'spell' }>;
type Skill = CharacterDetailInputSkill;
type Spell = CharacterDetailInputSpell;
type Study = { buy: Buy; target: Training; value: number; replacement: boolean; name: string } & (
  | { kind: 'skill'; old: Skill | undefined; row: Skill }
  | { kind: 'spell'; old: Spell | undefined; row: Spell }
);

/** A race-only match stays virtual. In particular, don't project effects or
 * prerequisites from a library definition we won't actually purchase. */
function racialSkill(rows: readonly SkillOut[], row: Skill) {
  return rows.find(
    (s) =>
      s.raceGranted &&
      sameName(s.name, row.name) &&
      s.attribute === row.attribute &&
      s.difficulty === row.difficulty &&
      s.techLevel === row.techLevel &&
      sameName(s.specialization ?? '', row.specialization ?? ''),
  );
}

function prepare(ctx: Evaluation, buy: Buy, target: Training): Study | undefined {
  const { catalog } = ctx.input;
  const { pick } = buy;
  const value = amount(target.value, pick.value);
  if (target.unit === 'points' && (value < 1 || value > 1000))
    throw new Problem('Training costs 1 to 1,000 points. A default is not training.');
  if (target.kind === 'spell') {
    const source = resolve(ctx, buy, target, catalog.spells);
    const {
      name,
      college,
      difficulty,
      spellClasses,
      resistedBy,
      baseEnergyCost,
      maintenanceCost,
      castingTime,
      duration,
      prerequisites,
    } = source;
    ctx.claim(buy, 'spell', key(source.key || name));
    const rows = ctx.sheet.spells;
    const linked = (r: Spell) =>
      r.librarySpellId === source.id && (r.difficulty ?? 'H') === difficulty;
    const old = ctx.existing(
      buy,
      rows.filter((r) => r.librarySpellId === source.id || sameName(r.name, name)),
      linked,
    );
    if (prerequisites) ctx.issue('gm_review', `${name}: ${prerequisites}`, buy.origin);
    if (old && !buy.check && pick.resolution === 'keep_mine') return keep(buy, old.points);
    if (buy.check && !old) throw new Problem(`Learn ${name} first.`);
    const replacement = !!old && !linked(old);
    const row: Spell =
      old && !replacement
        ? { ...old }
        : {
            ...metadata(ctx, old?.id ?? ctx.create(buy)),
            name,
            college,
            difficulty,
            spellClasses,
            resistedBy,
            baseEnergyCost,
            maintenanceCost,
            castingTime,
            duration,
            prerequisites,
            points: 1,
            notes: old ? old.notes : source.description,
            librarySpellId: source.id,
          };
    if (!buy.check) {
      if (old) rows[rows.indexOf(old)] = row;
      else rows.push(row);
    }
    return { kind: 'spell', buy, target, value, name, old, row, replacement };
  }
  const source = resolve(ctx, buy, target, catalog.skills);
  const { name, difficulty, attribute } = source;
  const policy = effectiveSpecializationPolicy(
    source.specializationPolicy,
    source.defaultSpecialization,
  );
  if (target.specialty && pick.specialty && !sameName(target.specialty, pick.specialty))
    throw new Problem(`Choose ${target.specialty} or adjust the line.`);
  const specialty =
    target.specialty ??
    pick.specialty ??
    source.defaultSpecialization ??
    (policy.kind === 'required_catalog' && policy.options.length === 1
      ? policy.options[0]?.name
      : null);
  if (!specialty && policy.kind.startsWith('required'))
    throw new Problem(`Choose a specialty for ${name}.`, 'unanswered');
  const resolved = resolveLibrarySkillSpecialization(source, specialty);
  const { specialization } = resolved;
  if (resolved.prerequisites)
    ctx.issue('gm_review', `${name}: ${resolved.prerequisites}`, buy.origin);
  const tl = purchaseTechLevelPolicy(source);
  if (
    pick.techLevel !== undefined &&
    target.techLevel !== undefined &&
    pick.techLevel !== target.techLevel
  )
    throw new Problem(`Choose TL${target.techLevel} or adjust the line.`);
  const requested = target.techLevel ?? pick.techLevel;
  const techLevel =
    tl?.kind === 'fixed'
      ? tl.techLevel
      : tl?.kind === 'required'
        ? requireChoice(requested ?? ctx.sheet.campaign.techLevel ?? undefined, `a TL for ${name}`)
        : null;
  if (requested !== undefined && requested !== techLevel)
    throw new Problem(`Invalid learned TL for ${name}.`);
  if (
    techLevel !== null &&
    ctx.sheet.campaign.techLevel != null &&
    techLevel > ctx.sheet.campaign.techLevel
  )
    ctx.issue('gm_review', `Review eligibility for ${name} at TL${techLevel}.`, buy.origin);
  const display = `${skillDisplayName(name, specialization)}${techLevel == null ? '' : `/TL${techLevel}`}`;
  ctx.claim(buy, 'skill', key(source.key || name), key(specialization ?? ''), techLevel);
  const rows = ctx.sheet.skills;
  const linked = (r: Skill) =>
    r.librarySkillId === source.id && r.attribute === attribute && r.difficulty === difficulty;
  const candidates = rows.filter(
    (r) =>
      (r.librarySkillId === source.id || sameName(r.name, name)) &&
      sameName(r.specialization ?? '', specialization ?? '') &&
      r.techLevel === techLevel,
  );
  const old = ctx.existing(buy, candidates, linked);
  if (old && !buy.check && pick.resolution === 'keep_mine') return keep(buy, old.points);
  const replacement = !!old && !linked(old);
  const mechanics = skillPurchaseMechanics(source, resolved, {
    prior: old?.libraryMechanics,
    isCampaignOwner: ctx.input.isCampaignOwner,
  });
  const row: Skill = {
    ...metadata(ctx, old?.id ?? (buy.check ? `check:${buy.origin.nodeId}` : ctx.create(buy))),
    name,
    specialization,
    techLevel,
    attribute,
    difficulty,
    points: old?.points ?? 1,
    notes: old ? old.notes : librarySkillCopyNotes(source.source, resolved),
    librarySkillId: source.id,
    libraryEffects: source.effects,
    libraryMechanics: mechanics,
    defaults: resolved.defaults ?? null,
  };
  if (old && !replacement) {
    // The character may own explicit defaults or GM permissions. A point
    // increase is not permission to replace these with a fresh copy.
    row.name = old.name;
    row.defaults = old.defaults ?? null;
    row.specialization = old.specialization;
  }
  if (!buy.check) {
    if (!old) rows.push(row);
    else if (replacement) rows[rows.indexOf(old)] = row;
  }
  return { kind: 'skill', buy, target, value, name: display, old, row, replacement };
}

// Only project a new snapshot when a purchase will actually be written.
// Otherwise an already-met skill could grant new bonuses or GM permissions.
function setPoints(ctx: Evaluation, study: Study, points: number) {
  if (study.kind === 'skill') {
    const { row, old, replacement } = study;
    const { skills } = ctx.sheet;
    if (!old) {
      if (points === 0) skills.splice(skills.indexOf(row), 1);
      else if (row.points === 0) skills.push(row);
    } else if (!replacement) {
      if (points === old.points) skills[skills.indexOf(row)] = old;
      else if (row.points === old.points) skills[skills.indexOf(old)] = row;
    }
  }
  study.row.points = points;
}

function finish(ctx: Evaluation, study: Study, label: string, racial: number) {
  const { row, buy, old, replacement } = study;
  const { id, points } = row;
  const delta = points - (old?.points ?? 0);
  buy.line.label = label.slice(0, 160);
  settle(buy, points + racial, points + racial - delta, racial > 0);
  if (buy.check || (!delta && !replacement)) return;
  if (delta < 0 && buy.pick.resolution !== 'use_template')
    throw new Problem(`Keep your ${study.name} training or reduce it?`, 'unanswered');
  const operation = old ? 'update' : 'create';
  if (study.kind === 'skill')
    ctx.writes.push({ kind: 'skill', id, operation, value: skillCreate.parse(row) });
  else ctx.writes.push({ kind: 'spell', id, operation, value: spellCreate.parse(row) });
  ctx.change(
    buy,
    { kind: study.kind, id },
    old ? `${old.name} [${old.points}]` : null,
    label,
    delta,
    replacement,
  );
}

/** Solve all active purchases together. A default may be supplied by a later
 * line and permanent effects can depend on learned levels. Rebuild only if a
 * proposed price changed; never let default cycles finance one another. */
export function projectTraining(ctx: Evaluation) {
  const studies: Study[] = [];
  for (const buy of ctx.buys) {
    const t = buy.target;
    if (buy.check || (t.kind !== 'skill' && t.kind !== 'spell')) continue;
    ctx.attempt(buy.origin, () => {
      const study = prepare(ctx, buy, t);
      if (study) {
        const points = Math.max(t.unit === 'points' ? study.value : 1, study.old?.points ?? 0);
        if (points !== study.row.points) setPoints(ctx, study, points);
        studies.push(study);
      }
    });
  }
  const { sheet } = ctx;
  const rules = sheet.campaign.houseRules;
  const context = {
    ...(rules ? { campaignRules: projectCampaignRulesForEvaluation(rules) } : {}),
    situations: new Set<string>(),
  };
  const needsDefaults = studies.some(
    (s) => s.kind === 'skill' && s.target.unit !== 'points' && s.row.defaults?.length,
  );
  const seen = new Set<string>();
  for (let pass = 0; pass <= studies.length + 3; pass++) {
    const detail = buildCharacterDetail(sheet);
    const skills = new Map(detail.skills.map((s) => [s.id, s]));
    const spells = new Map(detail.spells.map((s) => [s.id, s]));
    // Existing skills and spells have independent primary-key spaces.
    const projectedSkill = (study: Study) => {
      if (study.kind !== 'skill') return undefined;
      return (
        skills.get(study.row.id) ?? (study.old ? undefined : racialSkill(detail.skills, study.row))
      );
    };
    const credits = needsDefaults
      ? resolveSkillLevelBreakdowns(
          detail.skills.map((s) => ({
            ...s,
            defaults: s.defaults ?? null,
            points: s.points + (s.racialTrainingPoints ?? 0),
            ...(s.libraryMechanics?.skillRules
              ? {
                  groups: s.libraryMechanics.skillRules.groups,
                  tags: s.libraryMechanics.skillRules.tags,
                }
              : {}),
          })),
          detail.derived,
          context,
          true,
        )
      : null;
    let changed = false;
    const labels: { study: Study; label: string; racial: number }[] = [];
    for (const study of studies) {
      const { row, buy, value, target } = study;
      const skill = projectedSkill(study);
      const level = study.kind === 'skill' ? skill?.effectiveLevel : spells.get(row.id)?.level;
      const racial = skill?.racialTrainingPoints ?? 0;
      const difficulty = row.difficulty ?? 'H';
      const attribute = skill?.attribute ?? 'IQ';
      const attr = attributeLevelFor(attribute, detail.derived);
      if (level == null) {
        ctx.issue('unavailable', `Cannot determine the level of ${study.name}.`, buy.origin);
        return;
      }
      const relative = level - attr;
      const goal = target.unit === 'relative' ? value + attr : value;
      const bonus = skill
        ? level - (skill.level ?? level)
        : relative - skillOffset(difficulty, row.points);
      const credit = skill ? (credits?.get(skill.id)?.defaultSource?.pointCredit ?? 0) : 0;
      const price =
        target.unit === 'points'
          ? value
          : Math.max(1, pointsForSkillLevel(goal - bonus, attr, difficulty) - credit);
      buy.funding = price;
      const preserve =
        ctx.input.answers.mode === 'combine' ||
        (!buy.exact && buy.pick.resolution !== 'use_template');
      const needed = Math.max(
        preserve && !study.replacement ? (study.old?.points ?? 0) : 0,
        price - racial,
      );
      if (needed > 1000) {
        ctx.issue('illegal', `${study.name} exceeds the training limit.`, buy.origin);
        return;
      }
      if (needed !== row.points) {
        setPoints(ctx, study, needed);
        changed = true;
      }
      const label = `${study.name} (${attribute}/${difficulty}) ${attribute}${relative < 0 ? '' : '+'}${relative} [${needed + racial}]-${level}`;
      labels.push({ study, label, racial });
    }
    if (changed) {
      const signature = studies.map((s) => s.row.points).join(',');
      if (seen.has(signature)) break;
      seen.add(signature);
      continue;
    }
    // The final permanent projection includes IQ effects from traits and
    // training, even those listed after the language in the plan.
    const { nativeSpoken, nativeWritten } = ctx.input.answers;
    if (
      detail.derived.effectiveIq < LANGUAGE_MIN_IQ &&
      (nativeSpoken || nativeWritten || ctx.writes.some((w) => w.kind === 'language'))
    )
      ctx.issue(
        'illegal',
        `Learning a language or claiming a native allowance requires IQ ${LANGUAGE_MIN_IQ}.`,
      );
    for (const { study, label, racial } of labels)
      ctx.attempt(study.buy.origin, () => finish(ctx, study, label, racial));
    for (const skill of skills.values()) {
      if (skill.prerequisiteStatus && skill.prerequisiteStatus !== 'met') {
        const issue = `Review prerequisites for ${skill.name}: ${skill.prerequisiteMessages?.join('; ') ?? skill.prerequisiteStatus}`;
        ctx.issue(
          sheet.campaign.skillPrerequisitePolicy === 'warn' ? 'gm_review' : 'illegal',
          issue,
          studies.find((s) => s.row.id === skill.id)?.buy.origin,
        );
      }
    }
    for (const warning of detail.warnings)
      if (
        [
          'hp.mod_out_of_range',
          'fp.mod_out_of_range',
          'disadvantages.over_cap',
          'quirks.over_cap',
        ].includes(warning.code)
      )
        ctx.issue('warning', warning.message);
    for (const buy of ctx.buys) {
      const target = buy.target;
      if (!buy.check || (target.kind !== 'skill' && target.kind !== 'spell')) continue;
      ctx.attempt(buy.origin, () => {
        const study = prepare(ctx, buy, target);
        if (!study) return;
        const row = study.row;
        const skill = projectedSkill(study);
        const trained = (study.old?.points ?? 0) + (skill?.racialTrainingPoints ?? 0);
        const level = study.kind === 'skill' ? skill?.effectiveLevel : spells.get(row.id)?.level;
        const attr = attributeLevelFor(skill?.attribute ?? 'IQ', detail.derived);
        const actual =
          target.unit === 'points'
            ? trained
            : level == null
              ? null
              : level - (target.unit === 'relative' ? attr : 0);
        if (!trained || actual == null || actual < study.value)
          throw new Problem(`More training in ${study.name} is required.`);
        settle(buy, 0, 0, !!skill?.racialTrainingPoints);
      });
    }
    return;
  }
  ctx.issue(
    'illegal',
    'These training requirements conflict. Specify point costs or choose other skills.',
  );
}
