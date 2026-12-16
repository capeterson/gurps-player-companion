import { tablePreferencesCodec } from '../characters/sections/tablePreferences.ts';
import type { GroupGearSort } from './groupGearTree.ts';

/** Device-only Group gear sort, scoped to the campaign. Alphabetical by default. */
export const groupGearTablePreferences = tablePreferencesCodec<GroupGearSort>(
  'gurps:groupGearTable:',
  ['item', 'qty', 'wt', 'value'],
  'item',
);
