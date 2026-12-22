import { readFile, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import {
  type SkillCatalog,
  SkillsExtension,
  memorySkillFiles,
} from '@modelcontextprotocol/server/ext/skills';

export const SKILL_URI_PREFIX = 'skill://';

/** Parts of a skill folder that serve this repository, not the agent using the skill. */
const UNPUBLISHED = new Set(['agents', 'evals']);

/** Every published file of the repository's gpc-* skills, by path within `root`. */
export async function readSkillFiles(root = 'skills'): Promise<Record<string, Uint8Array>> {
  const files: Record<string, Uint8Array> = {};
  const collect = async (path: string): Promise<void> => {
    for (const entry of await readdir(join(root, path), { withFileTypes: true })) {
      const child = path ? `${path}/${entry.name}` : entry.name;
      if (!path && !entry.name.startsWith('gpc-')) continue;
      if (entry.isDirectory()) {
        if (!UNPUBLISHED.has(entry.name)) await collect(child);
      } else if (entry.isFile() && path) files[child] = await readFile(join(root, child));
    }
  };
  await collect('');
  return files;
}

let catalog: Promise<SkillCatalog> | undefined;

/**
 * The skills served over MCP. Files are read once and answered from memory, so
 * a requested URI is only ever looked up, never turned into a path.
 */
export function loadWorkflowSkills(): Promise<SkillCatalog> {
  catalog ??= readSkillFiles()
    .then((files) =>
      SkillsExtension.load(memorySkillFiles(files), {
        strict: true,
        cacheHint: { ttlMs: 300_000, cacheScope: 'private' },
      }),
    )
    .catch((error: unknown) => {
      catalog = undefined;
      throw error;
    });
  return catalog;
}
