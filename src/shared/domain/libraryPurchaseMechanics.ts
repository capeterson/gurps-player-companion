import type { LibrarySkillOut, LibraryTraitOut } from '../schemas/campaignLibrary.ts';
import { libraryMechanics } from '../schemas/libraryMechanics.ts';
import type { SkillPrerequisite } from '../schemas/skill.ts';
import type { ResolvedLibrarySkillSpecialization } from './librarySkillSpecializations.ts';

/** Optimistic copies have no confirmed revision until the server captures the source. */
export function traitPurchaseMechanics(source: LibraryTraitOut, sourceId = source.id) {
  return libraryMechanics.parse({
    sourceId,
    campaignId: source.campaignId,
    sourceRevision: null,
    effects: source.effects ?? null,
  });
}

function gmPermissionLabels(rule: SkillPrerequisite): string[] {
  if (rule.kind === 'gm_permission') return [rule.label];
  if (rule.kind === 'all' || rule.kind === 'any') return rule.children.flatMap(gmPermissionLabels);
  return [];
}

/** A retained grant belongs to the exact campaign, edition and specialty. */
export function purchasePermissions(
  sourceId: string,
  campaignId: string,
  resolved: ResolvedLibrarySkillSpecialization,
  prior: unknown,
  owner: boolean,
) {
  const existing = prior ? libraryMechanics.safeParse(prior).data : undefined;
  const granted = new Set(
    existing?.sourceId === sourceId &&
      existing.campaignId === campaignId &&
      existing.skillRules?.gmPermissionSpecialization === resolved.specialization
      ? existing.skillRules.gmPermissions
      : [],
  );
  if (owner && resolved.prerequisiteRules)
    for (const label of gmPermissionLabels(resolved.prerequisiteRules)) granted.add(label);
  return granted;
}

export function purchaseTechLevelPolicy(source: LibrarySkillOut) {
  return (
    source.techLevelPolicy ??
    (source.techLevel == null
      ? { kind: 'not_applicable' as const }
      : { kind: 'fixed' as const, techLevel: source.techLevel })
  );
}

export function skillPurchaseMechanics(
  source: LibrarySkillOut,
  resolved: ResolvedLibrarySkillSpecialization,
  options?: { isCampaignOwner?: boolean | undefined; prior?: unknown },
) {
  return libraryMechanics.parse({
    sourceId: source.id,
    campaignId: source.campaignId,
    sourceRevision: null,
    effects: source.effects ?? null,
    skillRules: {
      techLevelPolicy: purchaseTechLevelPolicy(source),
      gmPermissionSpecialization: resolved.specialization,
      gmPermissions: [
        ...purchasePermissions(
          source.id,
          source.campaignId,
          resolved,
          options?.prior,
          options?.isCampaignOwner === true,
        ),
      ],
      prerequisites: resolved.prerequisiteRules ?? null,
      defaults: resolved.defaults ?? null,
      groups: source.groups ?? [],
      tags: source.tags ?? [],
      procedures: source.procedures,
    },
  });
}
