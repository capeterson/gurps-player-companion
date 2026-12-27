import { useEffect, useRef, useState } from 'react';
/**
 * Reactive read hooks backed by Dexie via `useLiveQuery`.
 *
 * These replace the prior `useQuery({ queryFn: () => api(...) })`
 * pattern.  The orchestrator keeps Dexie in sync with the server in
 * the background; the UI reads only from Dexie.  When a row changes
 * (locally via outbox.enqueue, or via /sync/cursor pull), Dexie
 * re-fires the live query and the component re-renders.
 *
 * Derived stats (HP, FP, basic lift, skill levels, encumbrance,
 * warnings) are computed client-side via the shared domain code so
 * they match the server's `/characters/{id}` response byte-for-byte.
 */

import { useLiveQuery } from 'dexie-react-hooks';
import { projectCampaignRulesForEvaluation } from '../../../shared/domain/campaignRules.ts';
import {
  type CalculatedCharacterDetail,
  type CharacterDetailInput,
  buildCharacterDetail,
  sameCalculation,
  situationsOn,
} from '../../../shared/domain/characterDetail.ts';
import { applySwitchRows } from '../../../shared/domain/loadouts.ts';
import type { SituationState } from '../../../shared/domain/situations.ts';
import {
  type SkillLevelBreakdown,
  resolveSkillLevelBreakdowns,
} from '../../../shared/domain/skillCalc.ts';
import type { CharacterListItem } from '../../../shared/schemas/character.ts';
import type { EquipmentSwitch } from '../../../shared/schemas/loadout.ts';
import { getLocalDb } from '../../db/dexie.ts';
import { useExperimentalActiveEffects } from '../../hooks/useExperimentalActiveEffects.ts';
import { readUserIdFromToken } from '../../lib/tokenStore.ts';
import { visibleLocalCombat } from '../../sync/localManeuvers.ts';
import { characterIdsToMinimize } from '../../sync/minimalViewSweep.ts';
import {
  type LibraryEffectOverrides,
  type UnavailableMechanics,
  joinCharacterMechanics,
} from './joinCharacterMechanics.ts';

/**
 * `undefined` while the live query is still mounting; `null` for
 * "character not found in local Dexie".  Callers should distinguish
 * the two to avoid showing a "not found" page during the initial
 * Dexie open.
 */
/** Server-built details are authoritative; local details explicitly flag missing definitions. */
export type EffectAwareCharacterDetail = CalculatedCharacterDetail & {
  unavailableMechanics?: readonly UnavailableMechanics[];
  raceName?: string;
  skillLevelBreakdowns?: Map<string, SkillLevelBreakdown>;
  /** Item skill bonuses and armor DX can unlock a skill's attribute benefits. */
  previewEquipment?: (record: EquipmentSwitch) => CalculatedCharacterDetail;
  /** The same character with other situations on. Nothing is saved. */
  rebuild?: (state: SituationState) => CalculatedCharacterDetail;
};
export type CharacterDetailResult = EffectAwareCharacterDetail | null | undefined;

/** Explicit overrides are for tests; production reads only synced declarations. */
export type UseCharacterDetailOptions = LibraryEffectOverrides & {
  /** Read-only calculation of unsaved skill points; never writes the local row. */
  skillPointPreview?: { skillId: string; points: number };
};

export function useCharacterDetail(
  id: string | undefined,
  options: UseCharacterDetailOptions = {},
): CharacterDetailResult {
  const [clock, setClock] = useState(() => Date.now());
  const calculation = useRef<{
    input: CharacterDetailInput;
    rebuild: (state: SituationState) => CalculatedCharacterDetail;
  } | null>(null);
  const result = useLiveQuery(async () => {
    if (!id) return null;
    const db = getLocalDb();
    const character = await db.characters.get(id);
    if (!character || character.accessRevoked) return null;
    const [traits, skills, spells, languages, techniques, inventory, combat, campaign] =
      await Promise.all([
        db.characterTraits.where({ characterId: id }).sortBy('name'),
        db.characterSkills.where({ characterId: id }).sortBy('name'),
        db.characterSpells.where({ characterId: id }).sortBy('name'),
        db.characterLanguages.where({ characterId: id }).sortBy('name'),
        db.characterTechniques.where({ characterId: id }).sortBy('name'),
        db.characterInventory.where({ characterId: id }).sortBy('name'),
        db.characterCombat.get(id),
        character.campaignId ? db.campaigns.get(character.campaignId) : Promise.resolve(undefined),
      ]);
    const preview = options.skillPointPreview;
    const joined = joinCharacterMechanics(
      character.campaignId,
      traits,
      preview
        ? skills.map((skill) =>
            skill.id === preview.skillId ? { ...skill, points: preview.points } : skill,
          )
        : skills,
      options,
    );
    const input: CharacterDetailInput = {
      now: clock,
      linkWarningItems: true,
      character,
      traits: joined.traits,
      skills: joined.skills,
      spells,
      languages,
      techniques,
      inventory,
      combat: visibleLocalCombat(combat, character, campaign),
      campaign: campaign
        ? {
            experimentalActiveEffects: campaign.experimentalActiveEffects ?? false,
            pointTarget: campaign.pointTarget,
            disadvantageCap: campaign.disadvantageCap,
            quirkCap: campaign.quirkCap,
            manaLevel: campaign.manaLevel ?? 'normal',
            ...(campaign.houseRules === undefined ? {} : { houseRules: campaign.houseRules }),
            techLevel: campaign.techLevel ?? null,
            enforceLegalityClass: campaign.enforceLegalityClass !== false,
          }
        : null,
    };
    const detail = buildCharacterDetail(input);
    // Situation views overlay the live combat row in sheetFor. Neither a hit
    // nor a new declaration invalidates their cached attribute calculations.
    if (!calculation.current || !sameCalculation(calculation.current.input, input))
      calculation.current = { input, rebuild: (state) => buildCharacterDetail(input, state) };
    const hasBenefits = detail.skills.some((skill) => skill.procedures?.benefits.length);
    return {
      ...detail,
      rebuild: calculation.current.rebuild,
      ...(hasBenefits
        ? {
            previewEquipment: (record: EquipmentSwitch) =>
              buildCharacterDetail({ ...input, inventory: applySwitchRows(inventory, record) }),
          }
        : {}),
      ...(preview
        ? {
            skillLevelBreakdowns: resolveSkillLevelBreakdowns(
              detail.skills.map((skill) => ({
                id: skill.id,
                name: skill.name,
                specialization: skill.specialization,
                attribute: skill.attribute,
                difficulty: skill.difficulty,
                techLevel: skill.techLevel,
                ...(skill.defaults === undefined ? {} : { defaults: skill.defaults }),
                points: skill.points + (skill.racialTrainingPoints ?? 0),
                ...(skill.libraryMechanics?.skillRules?.groups
                  ? { groups: skill.libraryMechanics.skillRules.groups }
                  : {}),
                ...(skill.libraryMechanics?.skillRules?.tags
                  ? { tags: skill.libraryMechanics.skillRules.tags }
                  : {}),
              })),
              detail.derived,
              {
                situations: situationsOn(input),
                ...(campaign?.houseRules === undefined
                  ? {}
                  : { campaignRules: projectCampaignRulesForEvaluation(campaign.houseRules) }),
              },
            ),
          }
        : {}),
      ...(character.minimalViewMasked && character.raceName !== undefined
        ? { raceName: character.raceName }
        : {}),
      libraryEffectsKnown: joined.libraryEffectsKnown,
      unavailableMechanics: joined.unavailableMechanics,
    };
  }, [
    id,
    clock,
    options.libraryTraitEffects,
    options.librarySkillEffects,
    options.skillPointPreview?.skillId,
    options.skillPointPreview?.points,
  ]);
  const activeEffectsEnabled = useExperimentalActiveEffects(result?.campaignId);
  const nextExpiry = (activeEffectsEnabled ? result?.activeEffects : [])
    ?.filter((e) => e.state === 'active' && e.expiresAt && Date.parse(e.expiresAt) > clock)
    .map((e) => Date.parse(e.expiresAt as string))
    .sort((a, b) => a - b)[0];
  useEffect(() => {
    const refresh = () => setClock(Date.now());
    const timer =
      nextExpiry === undefined
        ? undefined
        : setTimeout(
            refresh,
            Math.min(2147483647, Math.max(1, nextExpiry - Math.max(Date.now(), clock))),
          );
    document.addEventListener('visibilitychange', refresh);
    return () => {
      if (timer !== undefined) clearTimeout(timer);
      document.removeEventListener('visibilitychange', refresh);
    };
  }, [nextExpiry, clock]);
  return result;
}

export type CharacterHomeListItem = CharacterListItem & {
  /** Resolved from the synced local campaign mirror for offline navigation. */
  campaignName: string | null;
  /** False until the server has accepted a character created on this device. */
  saved: boolean;
};

export type CharacterHomeListResult = CharacterHomeListItem[] | undefined;

export type CharacterRosterListItem = Omit<CharacterHomeListItem, 'saved'> & { minimal: boolean };

export function useCharactersList(): CharacterHomeListResult {
  return useLiveQuery(async () => {
    const db = getLocalDb();
    // Dexie's orderBy uses the index; we want descending updatedAt so
    // the most recently touched character is at the top, matching the
    // server's GET /characters behaviour.
    const [rows, campaigns] = await Promise.all([
      db.characters.orderBy('updatedAt').reverse().toArray(),
      db.campaigns.toArray(),
    ]);
    // Per docs/specs/campaign-content-sharing.md: a character the viewer
    // may only see in minimal form is NOT listed on the "your
    // characters" page — those rows are discoverable from the campaign
    // detail page instead. Evaluate the same local access decision as
    // the privacy sweep so full-share rows and editable manager rows
    // remain visible.
    // The token sub is set at login; if it's missing (logged out /
    // cold boot before the bootstrap gate resolves) we return nothing
    // so the page doesn't briefly flash rows the viewer can't own.
    const myId = readUserIdFromToken();
    if (myId === null) return [];
    const minimalIds = characterIdsToMinimize({ viewerId: myId, characters: rows, campaigns });
    const campaignNames = new Map(campaigns.map((campaign) => [campaign.id, campaign.name]));
    return rows
      .filter((r) => !minimalIds.has(r.id))
      .map<CharacterHomeListItem>((r) => ({
        id: r.id,
        ownerId: r.ownerId,
        campaignId: r.campaignId,
        campaignName: r.campaignId ? (campaignNames.get(r.campaignId) ?? null) : null,
        name: r.name,
        portraitAssetId: r.portraitAssetId ?? null,
        st: r.st,
        dx: r.dx,
        iq: r.iq,
        ht: r.ht,
        updatedAt: r.updatedAt,
        revision: Math.max(0, r.revision),
        saved: r.revision >= 0,
      }));
  }, []);
}

/**
 * Campaign roster for `/campaigns/:id`'s browseable "Characters"
 * section. Returns every character in the campaign Dexie knows about,
 * regardless of the share gate — minimal viewers deep-link to
 * `/characters/:id` which renders CharacterMinimalView for them; full
 * viewers (owner / GM / share=true member) land on the full sheet.
 *
 * Reads Dexie (local-first) so the roster stays available offline.
 * Member-owned characters that the orchestrator hasn't synced down yet
 * simply don't appear until the next cursor pull — same trade-off as
 * `useCharactersList`.
 */
export function useCampaignCharactersList(
  campaignId: string | undefined,
): CharacterRosterListItem[] | undefined {
  return useLiveQuery(async () => {
    if (!campaignId) return [];
    const db = getLocalDb();
    const [rows, campaign] = await Promise.all([
      db.characters.where('campaignId').equals(campaignId).reverse().sortBy('updatedAt'),
      db.campaigns.get(campaignId),
    ]);
    const viewerId = readUserIdFromToken();
    if (!viewerId) return [];
    const minimalIds = characterIdsToMinimize({
      viewerId,
      characters: rows,
      campaigns: campaign ? [campaign] : [],
    });
    return rows.map<CharacterRosterListItem>((r) => ({
      campaignName: campaign?.name ?? null,
      // Hide attributes immediately on a share-gate change, even before
      // the privacy sweep masks cached values. Masked rows awaiting full
      // rehydration must not present their placeholder zeroes as stats.
      minimal:
        !campaign ||
        minimalIds.has(r.id) ||
        r.minimalViewMasked === true ||
        r.accessRevoked === true,
      id: r.id,
      ownerId: r.ownerId,
      campaignId: r.campaignId,
      name: r.name,
      portraitAssetId: r.portraitAssetId ?? null,
      st: r.st,
      dx: r.dx,
      iq: r.iq,
      ht: r.ht,
      updatedAt: r.updatedAt,
      revision: Math.max(0, r.revision),
    }));
  }, [campaignId]);
}
