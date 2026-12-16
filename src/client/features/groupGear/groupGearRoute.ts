/** Names the sheet that linked to Group gear, preferred as the Take destination. */
export const GROUP_GEAR_CHARACTER_PARAM = 'character';

/** The campaign's Group gear page, optionally carrying the linking character. */
export function groupGearPath(campaignId: string, characterId?: string): string {
  const path = `/campaigns/${campaignId}/group-gear`;
  return characterId
    ? `${path}?${new URLSearchParams({ [GROUP_GEAR_CHARACTER_PARAM]: characterId })}`
    : path;
}

/** Working-draft kind of the unfinished Add item form, scoped to the campaign. */
export const GROUP_GEAR_CREATION_KIND = 'group_gear.create';
