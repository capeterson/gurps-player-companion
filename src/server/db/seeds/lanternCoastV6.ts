import { readFile } from 'node:fs/promises';
import type { SeedCharacter, SeedSharedLogDefinition } from './lanternCoastData.ts';

/** Last compatible release for campaigns using the original skill and trait names. */
export const LEGACY_LANTERN_VERSION = 6;

export interface LanternCoastV6 {
  version: typeof LEGACY_LANTERN_VERSION;
  yaml: string;
  lanternCharacters: SeedCharacter[];
  lanternSharedLogs: SeedSharedLogDefinition[];
}

/** Keep named references, character purchases and prices from the same release. */
export async function readLanternCoastV6(): Promise<LanternCoastV6> {
  const [yaml, data] = await Promise.all([
    readFile(new URL('./lanternCoastV6.yaml', import.meta.url), 'utf8'),
    readFile(new URL('./lanternCoastV6.json', import.meta.url), 'utf8'),
  ]);
  return { ...JSON.parse(data), version: LEGACY_LANTERN_VERSION, yaml };
}
