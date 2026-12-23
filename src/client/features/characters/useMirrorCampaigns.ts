/**
 * Mirrors fetched campaign rows into Dexie.
 *
 * Campaigns are pulled read-only through the sync cursor and refreshed
 * from `/campaigns` for the character picker. Both paths must retain the
 * complete campaign mechanics projection in Dexie: replacing a cursor row
 * with a partial REST mirror makes known settings look unavailable offline.
 *
 * Cover images are outbox-backed. Preserve pending cover intent and ignore
 * responses older than the local cursor revision.
 */

import { useLiveQuery } from 'dexie-react-hooks';
import { useEffect } from 'react';
import type { CampaignOut } from '../../../shared/schemas/campaign.ts';
import { getLocalDb } from '../../db/dexie.ts';
import { readUserIdFromToken } from '../../lib/tokenStore.ts';
import { readRevokedCampaigns } from '../../sync/syncLog.ts';

// The cursor's access set changes even when no campaign revision changes.
// A pending cover edit can keep the row around after access has been lost.
async function readCampaignAccess(viewerId: string | null) {
  const [access, revoked] = await Promise.all([
    viewerId ? getLocalDb().syncMeta.get(`accessible:${viewerId}`) : undefined,
    readRevokedCampaigns(),
  ]);
  const ids = (access?.value as { campaignIds?: string[] } | undefined)?.campaignIds;
  return (id: string) => !revoked.includes(id) && (!ids || ids.includes(id));
}

/** Wait for this account and campaign's access decision before exposing cached data. */
export function useMirroredCampaign(id: string | null, viewerId = readUserIdFromToken()) {
  const snapshot = useLiveQuery(async () => {
    if (!id) return undefined;
    const allowed = await readCampaignAccess(viewerId);
    const accessLost = !allowed(id);
    const campaign = accessLost ? undefined : await getLocalDb().campaigns.get(id);
    return { id, viewerId, campaign, accessLost };
  }, [id, viewerId]);
  return snapshot?.id === id && snapshot.viewerId === viewerId ? snapshot : undefined;
}

export function useMirrorCampaigns(campaigns: CampaignOut[] | undefined): void {
  useEffect(() => {
    if (!campaigns || campaigns.length === 0) return;
    const db = getLocalDb();
    const viewerId = readUserIdFromToken();
    void db.transaction('rw', [db.campaigns, db.outbox, db.syncMeta], async () => {
      if (readUserIdFromToken() !== viewerId) return;
      // Neither a cached query nor a delayed response may undo a cursor prune.
      const allowed = await readCampaignAccess(viewerId);
      const visible = campaigns.filter((campaign) => allowed(campaign.id));
      if (!visible.length) return;
      const pending = await db.outbox
        .where('status')
        .anyOf(['pending', 'in_flight', 'transient_retry'])
        .toArray();
      const stored = await db.campaigns.bulkGet(visible.map((c) => c.id));
      await db.campaigns.bulkPut(
        visible.map((c, index) => {
          const existing = stored[index];
          if (existing && existing.revision > c.revision) return existing;
          const memberRole = c.members?.find((member) => member.userId === viewerId)?.role;
          return {
            ...(stored[index]?.activeEffectDefinitions
              ? { activeEffectDefinitions: stored[index].activeEffectDefinitions }
              : {}),
            coverAssetId: pending.some(
              (op) =>
                op.entityClass === 'campaign' &&
                op.entityId === c.id &&
                op.fieldPath === 'coverAssetId',
            )
              ? (existing?.coverAssetId ?? null)
              : (c.coverAssetId ?? null),
            id: c.id,
            name: c.name,
            description: c.description,
            ownerId: c.ownerId,
            pointTarget: c.pointTarget,
            disadvantageCap: c.disadvantageCap,
            quirkCap: c.quirkCap,
            manaLevel: c.manaLevel,
            houseRules: c.houseRules,
            techLevel: c.techLevel,
            enforceAttributeCaps: c.enforceAttributeCaps,
            enforceLegalityClass:
              (c.enforceLegalityClass ?? existing?.enforceLegalityClass) !== false,
            shareCharacterSheets: c.shareCharacterSheets,
            allowGmCharacterEditing: c.allowGmCharacterEditing,
            skillPrerequisitePolicy: c.skillPrerequisitePolicy ?? 'block',
            experimentalTurnTracker: c.experimentalTurnTracker,
            experimentalActiveEffects: c.experimentalActiveEffects,
            ...(c.ownerId === viewerId
              ? { viewerRole: 'owner' as const }
              : memberRole
                ? { viewerRole: memberRole }
                : {}),
            createdAt: c.createdAt,
            updatedAt: c.updatedAt,
            revision: c.revision,
          };
        }),
      );
    });
  }, [campaigns]);
}
