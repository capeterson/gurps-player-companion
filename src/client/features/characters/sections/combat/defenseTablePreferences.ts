import { tablePreferencesCodec } from '../tablePreferences.ts';

// Older devices may still hold character and equipment IDs until logout.
export const clearAllDefenseTablePreferences = tablePreferencesCodec(
  'gurps:defenseTable:',
  ['custom'],
  'custom',
).clearAll;
