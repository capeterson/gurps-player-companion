/**
 * Sign-out steps shared by the player app and the admin app. Nothing here
 * imports the sync orchestrator, so the admin bundle can use it without
 * pulling in or starting player sync; the player app runs its own fenced
 * `orchestrator.purge()` for the Dexie wipe.
 */
import { clearAllTableFilters } from '../components/ui/Table.tsx';
import { ALL_STORE_NAMES, getLocalDb } from '../db/dexie.ts';
import { clearAllAttackTablePreferences } from '../features/characters/sections/combat/attackTablePreferences.ts';
import { clearAllDefenseTablePreferences } from '../features/characters/sections/combat/defenseTablePreferences.ts';
import { clearAllInventoryTablePreferences } from '../features/characters/sections/inventoryTablePreferences.ts';
import { clearAllRollHistory } from '../features/characters/sections/rollHistory.ts';
import { clearAllSkillTablePreferences } from '../features/characters/sections/skillTablePreferences.ts';
import { clearAllSpellTablePreferences } from '../features/characters/sections/spellTablePreferences.ts';
import { clearAllTraitTablePreferences } from '../features/characters/sections/traitTablePreferences.ts';
import { groupGearTablePreferences } from '../features/groupGear/groupGearPreferences.ts';
import { clearAllLibraryTablePreferences } from '../features/library/libraryTablePreferences.ts';
import { clearActiveUser } from '../sync/activeUser.ts';
import { api } from './api.ts';
import { connectionStore } from './connectionState.ts';
import { tokenStore } from './tokenStore.ts';

/** Best-effort server-side revoke so the refresh token cannot be reused. */
export function revokeRefreshToken(): void {
  const tokens = tokenStore.read();
  if (!tokens || tokens.guest) return;
  api('/auth/logout', {
    method: 'POST',
    body: { refreshToken: tokens.refreshToken },
    authenticated: false,
  }).catch(() => {});
}

/** Browser-local state that names the previous user's characters and scenes. */
export function clearLocalUserPreferences(): void {
  clearAllRollHistory();
  clearAllAttackTablePreferences();
  clearAllDefenseTablePreferences();
  clearAllInventoryTablePreferences();
  clearAllSkillTablePreferences();
  clearAllSpellTablePreferences();
  clearAllTraitTablePreferences();
  clearAllLibraryTablePreferences();
  groupGearTablePreferences.clearAll();
  clearAllTableFilters();
}

/**
 * Wipe the local mirror where no sync loop is running (the admin app). The
 * player app must use `getSyncOrchestrator().purge()` instead, which fences
 * in-flight sync work first.
 */
export async function clearLocalStoresWithoutSync(): Promise<void> {
  clearActiveUser();
  connectionStore.reset();
  const db = getLocalDb();
  const stores = ALL_STORE_NAMES.map((name) => db[name]);
  await db.transaction('rw', stores, async () => {
    for (const store of stores) await store.clear();
  });
}
