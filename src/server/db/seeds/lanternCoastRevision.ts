import { and, eq, max } from 'drizzle-orm';
import { withAudit } from '../auditContext.ts';
import { getDb } from '../client.ts';
import { demoSeedUpdates } from '../schema.ts';

export const LANTERN_SEED_VERSION = 7;
export const LANTERN_SEED_KEY = 'lantern-coast';

/** Original campaigns predate the introduction of completion markers in V2. */
export async function lanternSeedVersion(campaignId: string) {
  const [row] = await getDb()
    .select({ version: max(demoSeedUpdates.version) })
    .from(demoSeedUpdates)
    .where(
      and(eq(demoSeedUpdates.campaignId, campaignId), eq(demoSeedUpdates.seed, LANTERN_SEED_KEY)),
    );
  return row?.version ?? 1;
}

/** Called inside the same transaction as every refreshed content write. */
export async function recordLanternSeedVersion(
  campaignId: string,
  actorId: string,
  version: number,
) {
  await withAudit(actorId, undefined, async (tx) => {
    await tx
      .insert(demoSeedUpdates)
      .values({ campaignId, seed: LANTERN_SEED_KEY, version })
      .onConflictDoNothing();
  });
}
