import type {
  BuildAnswer,
  BuildChange,
  BuildReviewV1,
  BuildTarget,
} from '../../schemas/buildTemplate.ts';
import { canonicalLibraryKey as key, libraryMetadataValues } from '../libraryIdentity.ts';
import { normalizePricingWrite } from '../libraryPricing.ts';
import { purchaseTechLevelPolicy } from '../libraryPurchaseMechanics.ts';
import { effectiveSpecializationPolicy } from '../librarySkillSpecializations.ts';
import { racialProfile, switchOwnedRaceForm } from '../race.ts';
import { withLegacyModifiers } from '../skillProcedures.ts';
import type { BuildCatalog, BuildEvaluationInput, BuildWrite } from './contract.ts';

export type Line = BuildReviewV1['lines'][number];
type Issue = BuildReviewV1['issues'][number];
export type Origin = Pick<Line, 'nodeId' | 'answerId'>;
export type PickValues = NonNullable<Extract<BuildAnswer, { action: 'select' }>['pick']>;
export interface Buy {
  origin: Origin;
  line: Line;
  target: BuildTarget;
  pick: PickValues;
  check: boolean;
  exact: boolean;
  lens?: string;
  /** Stronger retained purchases do not inflate a pool beyond its requirement. */
  funding?: number;
}

export function canonical(value: unknown): string {
  return JSON.stringify(value, (_, v: unknown) =>
    v && typeof v === 'object' && !Array.isArray(v)
      ? Object.fromEntries(Object.entries(v).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)))
      : v,
  );
}

/** Content, not revision or transport metadata, survives speculative -1 → committed rows.
 * Only strip row metadata, never identically named calculation inputs or plan fields. */
type Dependency = BuildEvaluationInput['template'] | BuildCatalog[keyof BuildCatalog][number];
function content(row: Dependency) {
  // Optimistic library creates carry create-schema values. The corresponding
  // server rows materialize defaults, nulls and legacy pricing declarations.
  const normalized = 'abbreviation' in row ? row : { ...row, ...libraryMetadataValues(row) };
  const data =
    'basePoints' in row
      ? normalizePricingWrite('traits', normalized)
      : 'attribute' in row
        ? {
            ...normalized,
            techLevelPolicy: purchaseTechLevelPolicy(row),
            specializationPolicy: effectiveSpecializationPolicy(
              row.specializationPolicy,
              row.defaultSpecialization,
            ),
            procedures:
              row.procedures ?? withLegacyModifiers(undefined, row.situationalModifiers ?? []),
          }
        : normalized;
  return Object.fromEntries(
    Object.entries(data).filter(
      ([field, value]) => value != null && !['revision', 'createdAt', 'updatedAt'].includes(field),
    ),
  );
}
function ordered<T extends { id: string }>(rows: readonly T[]) {
  return [...rows].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
}

/** A non-cryptographic stale-review hint. The server must re-evaluate and compare
 * the complete review and changes, never authorize a write by fingerprint. */
function fingerprint(value: unknown) {
  const text = canonical(value);
  let a = 0x811c9dc5;
  let b = 5381;
  for (let i = 0; i < text.length; ++i) {
    const unit = text.charCodeAt(i);
    a = Math.imul(a ^ unit, 16777619);
    b = Math.imul(b, 33) ^ unit;
  }
  return `${(a >>> 0).toString(16)}-${(b >>> 0).toString(16)}`;
}

export class Problem extends Error {
  constructor(
    message: string,
    readonly kind: Issue['kind'] = 'illegal',
  ) {
    super(message);
  }
}
export function requireChoice<T>(chosen: T | undefined, label: string): T {
  if (chosen === undefined) throw new Problem(`Choose ${label}.`, 'unanswered');
  return chosen;
}
export function option<T>(list: readonly T[], pick: T | undefined, label: string) {
  const value = requireChoice(pick ?? (list.length === 1 ? list[0] : undefined), label);
  if (!list.includes(value)) throw new Problem(`Choose an allowed ${label}.`);
  return value;
}
export function amount(range: number | { min: number; max: number }, pick?: number) {
  const { min, max } = typeof range === 'number' ? { min: range, max: range } : range;
  const value = requireChoice(
    pick ?? (min === max ? min : undefined),
    `a value from ${min} to ${max}`,
  );
  if (value < min || value > max) throw new Problem(`Choose a value from ${min} to ${max}.`);
  return value;
}

function projection(sheet: BuildEvaluationInput['sheet']) {
  const { character } = sheet;
  const race = character.race?.selection.formKey
    ? switchOwnedRaceForm(character.race, null)
    : character.race;
  return {
    character: {
      ...character,
      race,
      tempEffects: [],
      activeEffects: [],
      activeConditionGroups: [],
    },
    campaign: sheet.campaign,
    inventory: [],
    combat: null,
    now: 0,
    traits: ordered(sheet.traits),
    skills: ordered(sheet.skills),
    spells: ordered(sheet.spells),
    languages: ordered(sheet.languages),
    techniques: ordered(sheet.techniques),
  };
}

export class Evaluation {
  readonly sheet;
  readonly race;
  readonly issues: Issue[] = [];
  readonly lines: Line[] = [];
  readonly changes: BuildChange[] = [];
  readonly writes: BuildWrite[] = [];
  readonly buys: Buy[] = [];
  readonly dependencies = new Map<string, object>();
  private readonly allocated = new Set<string>();
  private readonly ids = new Set<string>();

  constructor(readonly input: BuildEvaluationInput) {
    this.sheet = projection(input.sheet);
    this.race = racialProfile(this.sheet.character.race);
    for (const rows of [
      this.sheet.traits,
      this.sheet.skills,
      this.sheet.languages,
      this.sheet.spells,
    ])
      for (const row of rows) this.ids.add(row.id);
  }

  basis() {
    const { answers, sheet, enforceAttributeCaps } = this.input;
    const { character: c, campaign } = sheet;
    const {
      st,
      dx,
      iq,
      ht,
      hpMod,
      fpMod,
      willMod,
      perMod,
      speedQuarterMod,
      moveMod,
      earnedPoints,
    } = c;
    // Explicit fields avoid leaking server-only or Dexie-local metadata into the comparison.
    const base = (row: { id: string; name: string; points: number; notes: string | null }) => [
      row.id,
      row.name,
      row.points,
      row.notes,
    ];
    const original = {
      st,
      dx,
      iq,
      ht,
      hpMod,
      fpMod,
      willMod,
      perMod,
      speedQuarterMod,
      moveMod,
      earnedPoints,
      race: this.race,
      dismissed: [...c.dismissedWarnings].sort(),
      traits: ordered(sheet.traits).map((t) => [
        base(t),
        t.kind,
        t.level,
        t.libraryTraitId,
        t.variantName,
        t.customEffects ?? [],
        t.disadvantageLimitExempt ?? false,
        t.libraryEffects ?? [],
        t.modifiers ?? [],
        t.pricingResolution,
      ]),
      skills: ordered(sheet.skills).map((s) => [
        base(s),
        s.librarySkillId,
        s.attribute,
        s.difficulty,
        s.specialization,
        s.techLevel,
        s.defaults,
        s.libraryEffects ?? [],
        s.libraryMechanics?.skillRules,
      ]),
      languages: ordered(sheet.languages).map((l) => [
        base(l),
        l.libraryLanguageId,
        l.spokenFluency,
        l.writtenFluency,
      ]),
      spells: ordered(sheet.spells).map((s) => [
        base(s),
        s.librarySpellId,
        s.college,
        s.difficulty ?? 'H',
        s.spellClasses,
        s.resistedBy,
        s.baseEnergyCost,
        s.maintenanceCost,
        s.castingTime,
        s.duration,
        s.prerequisites,
      ]),
      techniques: ordered(sheet.techniques).map((t) => [t.id, t.points]),
    };
    const {
      pointTarget,
      disadvantageCap,
      quirkCap,
      houseRules,
      manaLevel,
      techLevel,
      skillPrerequisitePolicy,
    } = campaign;
    return fingerprint({
      answers,
      original,
      enforceAttributeCaps,
      isCampaignOwner: this.input.isCampaignOwner === true,
      policy: [
        pointTarget,
        disadvantageCap,
        quirkCap,
        houseRules,
        manaLevel,
        techLevel,
        skillPrerequisitePolicy,
      ],
      dependencies: [...this.dependencies.keys()].sort().map((id) => this.dependencies.get(id)),
    });
  }

  depend(row: Dependency) {
    if (
      row.campaignId !== this.input.sheet.character.campaignId ||
      ('restricted' in row && row.restricted && !this.input.isCampaignOwner)
    )
      throw new Problem('This campaign entry is unavailable.', 'unavailable');
    if ('sourceId' in row && row.sourceId && !this.dependencies.has(row.sourceId)) {
      const source = this.input.catalog.sources.find((s) => s.id === row.sourceId);
      if (!source) throw new Problem('The selected source edition is unavailable.', 'unavailable');
      this.depend(source);
    }
    this.dependencies.set(row.id, content(row));
  }

  issue(kind: Issue['kind'], message: string, origin?: Origin) {
    this.issues.push({ ...origin, kind, message: message.slice(0, 2000) });
  }
  attempt(origin: Origin, fn: () => void) {
    try {
      fn();
    } catch (error) {
      if (!(error instanceof Error)) throw error;
      const kind =
        error instanceof Problem
          ? error.kind
          : error.message.startsWith('Choose ')
            ? 'unanswered'
            : 'illegal';
      this.issue(kind, error.message, origin);
    }
  }
  claim(buy: Buy, ...parts: (string | number | null)[]) {
    if (buy.check) return;
    const identity = JSON.stringify(parts);
    if (this.allocated.has(identity))
      throw new Problem(
        'This purchase is already allocated. Choose a different purchase or use Check.',
      );
    this.allocated.add(identity);
  }
  private claimOwned(buy: Buy, id: string) {
    const table = buy.target.kind === 'culture' ? 'trait' : buy.target.kind;
    this.claim(buy, 'owned', table, id);
  }
  create(buy: Buy) {
    const id = this.input.createId(buy.origin.nodeId, buy.origin.answerId);
    if (this.ids.has(id)) throw new Problem('The reserved purchase ID is already in use.');
    this.ids.add(id);
    this.claimOwned(buy, id);
    return id;
  }
  existing<T extends { id: string; name: string }>(
    buy: Buy,
    candidates: T[],
    same: (row: T) => boolean,
  ) {
    const { pick, line } = buy;
    line.ownedIds = candidates.map((r) => r.id).slice(0, 200);
    const row = pick.ownedId ? candidates.find((r) => r.id === pick.ownedId) : candidates[0];
    if (pick.ownedId && !row) throw new Problem('The selected sheet purchase no longer matches.');
    if (!pick.ownedId && candidates.length > 1)
      throw new Problem('Choose which sheet purchase to use.', 'unanswered');
    if (row) {
      if (!same(row) && (!pick.resolution || buy.check))
        throw new Problem(
          `${row.name} has a different definition. Choose Keep mine or Use template value.`,
          'unanswered',
        );
      this.claimOwned(buy, row.id);
      line.matchedBy = 'sheet';
    } else if (pick.resolution === 'keep_mine')
      throw new Problem('There is no matching purchase to keep.');
    return row;
  }
  change(
    buy: Buy,
    subject: BuildChange['subject'],
    before: string | null,
    after: string,
    delta: number,
    reduction = false,
  ) {
    this.changes.push({
      ...buy.origin,
      subject,
      before: before?.slice(0, 1000) ?? null,
      after: after.slice(0, 1000),
      delta,
      reduction: reduction || delta < 0,
    });
  }
}

export function metadata(ctx: Evaluation, id: string) {
  const { character } = ctx.sheet;
  return {
    id,
    characterId: character.id,
    createdAt: character.createdAt,
    updatedAt: character.updatedAt,
  };
}
export function sameName(a: string, b: string) {
  return key(a) === key(b);
}
export function settle(buy: Buy, points: number, matched: number, race = false) {
  const { line } = buy;
  if (!Number.isSafeInteger(points) || !Number.isSafeInteger(matched))
    throw new Problem('Invalid point cost.');
  line.targetPoints = buy.check ? 0 : points;
  line.matchedPoints = buy.check ? 0 : matched;
  if (race) line.matchedBy = line.matchedBy ? 'both' : 'race';
}
export function keep(buy: Buy, points: number, race = false): undefined {
  buy.line.deviation = 'Keep mine';
  settle(buy, points, points, race);
}
