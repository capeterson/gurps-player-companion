import { useLiveQuery } from 'dexie-react-hooks';
import type { CampaignMemberOut } from '../../../shared/schemas/campaign.ts';
import { getLocalDb } from '../../db/dexie.ts';
import { type CampaignSummary, canEditCharacter } from '../characters/useCharacterAccess.ts';

export interface TakeCharacter {
  readonly id: string;
  readonly name: string;
  /** The name, followed by the player's name when another character shares it. */
  readonly label: string;
}

/**
 * Characters in this campaign the viewer may edit, alphabetical: the only
 * possible Take destinations. Campaign membership alone grants nothing here.
 */
export function useTakeCharacters({
  campaignId,
  viewerId,
  campaign,
  members,
}: {
  campaignId: string;
  viewerId: string | null;
  campaign: Pick<CampaignSummary, 'ownerId' | 'viewerRole' | 'allowGmCharacterEditing'>;
  members: readonly CampaignMemberOut[] | undefined;
}): TakeCharacter[] | undefined {
  const rows = useLiveQuery(
    () => getLocalDb().characters.where('campaignId').equals(campaignId).toArray(),
    [campaignId],
  );
  if (!rows) return undefined;
  const editable = rows
    .filter(
      (row) => row.accessRevoked !== true && canEditCharacter(row.ownerId, viewerId, campaign),
    )
    .sort((a, b) =>
      a.name.localeCompare(b.name, undefined, { sensitivity: 'base', numeric: true }),
    );
  const players = new Map(members?.map((member) => [member.userId, member.displayName]));
  return editable.map((row) => {
    const shared = editable.some((other) => other.id !== row.id && other.name === row.name);
    const player = players.get(row.ownerId);
    return {
      id: row.id,
      name: row.name,
      label: shared && player ? `${row.name} (${player})` : row.name,
    };
  });
}
