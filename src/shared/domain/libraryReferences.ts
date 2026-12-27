import type { BuildPlanV1, BuildTarget } from '../schemas/buildTemplate.ts';
import type { CalculationDefinitionV1, RuleReference } from '../schemas/calculation.ts';
import type { TraitModifier } from '../schemas/trait.ts';
import { referenceKey } from './calculation.ts';
import type { LibraryGraph, LibraryGraphEntry } from './libraryGraph.ts';
import { canonicalLibraryKey, libraryEntryKey } from './libraryIdentity.ts';
import { definitionReference } from './libraryPricing.ts';

/** An entry whose references were rewritten, with only the fields that changed. */
export interface FollowedLibraryEntry {
  readonly section: string;
  readonly entry: LibraryGraphEntry;
  readonly changes: Readonly<Record<string, unknown>>;
}

const PRICED = ['traits', 'items', 'modifiers'] as const satisfies RuleReference['section'][];
const entryKey = (entry: LibraryGraphEntry) => entry.key || canonicalLibraryKey(entry.name);

/** Sections whose definitions a build plan can name exactly. */
const PLANNED = ['traits', 'skills', 'spells', 'languages', 'modifiers'];
const PLAN_SECTION = {
  trait: 'traits',
  culture: 'traits',
  skill: 'skills',
  spell: 'spells',
  language: 'languages',
} as const;

/** The same plan when none of its lines name the moved definition. */
function followPlan(
  plan: BuildPlanV1,
  section: string,
  before: LibraryGraphEntry,
  after: LibraryGraphEntry,
): BuildPlanV1 {
  const oldKey = canonicalLibraryKey(entryKey(before));
  const names = (ref: object) =>
    'key' in ref &&
    canonicalLibraryKey(ref.key as string) === oldKey &&
    ((ref as { sourceId?: string | null }).sourceId ?? '') === (before.sourceId ?? '');
  const moved = <T extends object>(ref: T): T => ({
    ...ref,
    key: entryKey(after),
    sourceId: after.sourceId ?? null,
  });
  const followTarget = (target: BuildTarget): BuildTarget => {
    if (target.kind === 'stat') return target;
    let result: BuildTarget = target;
    const kind =
      target.kind === 'trait'
        ? target.traitKind
        : target.kind === 'culture'
          ? 'cultural_familiarity'
          : undefined;
    if (
      PLAN_SECTION[target.kind] === section &&
      (!kind || kind === before.kind) &&
      names(target.entry)
    )
      result = {
        ...target,
        entry: moved(target.entry),
        ...(target.kind === 'trait' ? { traitKind: after.kind } : {}),
      } as BuildTarget;
    if (section === 'modifiers' && result.kind === 'trait' && result.modifiers) {
      const previous = result.modifiers;
      const modifiers = previous.map((modifier) =>
        names(modifier.rule) ? { ...modifier, rule: moved(modifier.rule) } : modifier,
      );
      if (modifiers.some((modifier, index) => modifier !== previous[index]))
        result = { ...result, modifiers };
    }
    return result;
  };
  const nodes = plan.nodes.map((node) => {
    if (node.kind !== 'buy' && node.kind !== 'check') return node;
    const target = followTarget(node.target);
    return target === node.target ? node : { ...node, target };
  });
  return nodes.some((node, index) => node !== plan.nodes[index]) ? { ...plan, nodes } : plan;
}

/**
 * The entries that refer to a definition by its identity (kind, key and book),
 * rewritten for its new identity. `before` is the definition as `graph` holds
 * it and `after` as it will be saved; `after` itself is returned too when its
 * own rules refer to it.
 *
 * Prices call other definitions, modifiers name the traits they apply to, build
 * plans name exact editions, and lenses name races by key alone. A lens's removed traits and skills name parts
 * of a race, and characters keep their own copies, so neither follows.
 */
export function followLibraryIdentity(
  graph: LibraryGraph,
  section: string,
  before: LibraryGraphEntry,
  after: LibraryGraphEntry,
): FollowedLibraryEntry[] {
  if (libraryEntryKey(before) === libraryEntryKey(after)) return [];
  const current = (name: string): readonly LibraryGraphEntry[] =>
    (graph[name] ?? []).map((entry) =>
      name === section && entry.id === before.id ? after : entry,
    );
  const followed: FollowedLibraryEntry[] = [];
  const keep = (
    name: string,
    entry: LibraryGraphEntry,
    changes: Readonly<Record<string, unknown>>,
  ) => {
    const changed = Object.fromEntries(
      Object.entries(changes).filter(
        ([key, value]) => value !== (entry as unknown as Record<string, unknown>)[key],
      ),
    );
    if (Object.keys(changed).length)
      followed.push({ section: name, entry: { ...entry, ...changed }, changes: changed });
  };

  if (section === 'races') {
    const old = canonicalLibraryKey(entryKey(before));
    const next = entryKey(after);
    // Another edition may still carry the old key; lenses then keep fitting that one.
    if (
      old === canonicalLibraryKey(next) ||
      before.kind === 'lens' ||
      current('races').some(
        (race) => race.kind !== 'lens' && canonicalLibraryKey(entryKey(race)) === old,
      )
    )
      return [];
    for (const race of current('races')) {
      const { compatibleRaceKeys: keys } = race as { compatibleRaceKeys?: readonly string[] };
      if (keys?.some((key) => canonicalLibraryKey(key) === old))
        keep('races', race, {
          compatibleRaceKeys: keys.map((key) => (canonicalLibraryKey(key) === old ? next : key)),
        });
    }
    return followed;
  }

  if (PLANNED.includes(section))
    for (const entry of current('buildTemplates')) {
      const { plan } = entry as LibraryGraphEntry & { plan: BuildPlanV1 };
      keep('buildTemplates', entry, { plan: followPlan(plan, section, before, after) });
    }

  const target = PRICED.find((name) => name === section);
  if (!target) return followed;
  const old = definitionReference(target, before);
  const next = definitionReference(target, after);
  // A reference may leave the trait type out; it then stays out.
  const follow = (ref: RuleReference): RuleReference =>
    referenceKey(ref) !== referenceKey(ref.kind ? old : { ...old, kind: undefined })
      ? ref
      : {
          ...ref,
          key: next.key,
          sourceId: next.sourceId,
          ...(ref.kind ? { kind: next.kind } : {}),
        };
  /** The same list when nothing in it moved, so that unchanged entries are recognized. */
  const mapped = <T>(list: readonly T[], change: (item: T) => T): readonly T[] => {
    const result = list.map(change);
    return result.some((item, index) => item !== list[index]) ? result : list;
  };
  const followRule = <T extends CalculationDefinitionV1 | null | undefined>(rule: T): T => {
    if (!rule) return rule;
    const nodes = mapped(rule.nodes, (node) => {
      if (node.op !== 'call') return node;
      const reference = follow(node.reference);
      return reference === node.reference ? node : { ...node, reference };
    });
    return nodes === rule.nodes ? rule : { ...rule, nodes };
  };

  for (const name of PRICED)
    for (const entry of current(name)) {
      const { applicability } = entry;
      const traits =
        typeof applicability === 'object' ? mapped(applicability.traits, follow) : undefined;
      keep(name, entry, {
        calculation: followRule(entry.calculation),
        ...(entry.availableModifiers
          ? {
              availableModifiers: mapped<TraitModifier>(entry.availableModifiers, (modifier) => {
                const calculation = followRule(modifier.calculation);
                return calculation === modifier.calculation
                  ? modifier
                  : { ...modifier, calculation };
              }),
            }
          : {}),
        ...(typeof applicability === 'object' && traits !== applicability.traits
          ? { applicability: { ...applicability, traits } }
          : {}),
      });
    }
  return followed;
}
