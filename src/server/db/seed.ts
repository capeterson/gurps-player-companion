/**
 * Standard development/test seed: refresh the Sample library and create the
 * populated Lantern Coast campaign once. Repeat runs preserve Lantern play
 * state; all seeding is atomic and serialized against other seed runs.
 *
 * Usage: bun run db:seed
 */

import { readFile } from 'node:fs/promises';
import { and, eq, sql } from 'drizzle-orm';
import type { LibraryGraph } from '../../shared/domain/libraryGraph.ts';
import { parseLibraryYaml } from '../../shared/yaml/library.ts';
import { importSourceReferences } from '../../shared/yaml/sourceReferences.ts';
import { loadConfig } from '../config.ts';
import { upsertLibraryContents } from '../routes/campaignLibraryCrud.ts';
import { provisionPreviewCampaign } from '../services/preview/provision.ts';
import { withAudit } from './auditContext.ts';
import { closeDb, getDb, runInDbTransaction } from './client.ts';
import { campaignLibrarySources, campaignMemberships, campaigns } from './schema.ts';
import { ensureDemoUser } from './seeds/accounts.ts';
import { seedLanternCoast } from './seeds/lanternCoast.ts';

const SAMPLE_CAMPAIGN_NAME = 'Sample';
const SEED_USER_EMAIL = 'seed@example.invalid';
const SEED_USER_DISPLAY_NAME = 'Seed';
async function seedCampaign(db: ReturnType<typeof getDb>, ownerId: string): Promise<string> {
  const existing = await db
    .select()
    .from(campaigns)
    .where(and(eq(campaigns.name, SAMPLE_CAMPAIGN_NAME), eq(campaigns.ownerId, ownerId)));
  const existingCampaign = existing[0];
  if (existingCampaign) return existingCampaign.id;
  const [created] = await db
    .insert(campaigns)
    .values({
      name: SAMPLE_CAMPAIGN_NAME,
      description: 'Bootstrap campaign created by `bun run db:seed`.',
      ownerId,
      pointTarget: 150,
      disadvantageCap: 50,
      quirkCap: 5,
      enforceAttributeCaps: true,
    })
    .returning({ id: campaigns.id });
  if (!created) throw new Error('failed to insert seed campaign');
  await db.insert(campaignMemberships).values({
    campaignId: created.id,
    userId: ownerId,
    role: 'owner',
  });
  return created.id;
}

/** Merge the Sample entries using the same natural keys and field mappings as YAML import. */
async function seedLibrary(actorId: string, campaignId: string): Promise<void> {
  const yamlText = await readFile(
    new URL('../../../bootstrap/sample_library.yaml', import.meta.url),
    'utf8',
  );
  const doc = parseLibraryYaml(yamlText);

  await withAudit(actorId, undefined, async (tx) => {
    const books = await tx
      .select()
      .from(campaignLibrarySources)
      .where(eq(campaignLibrarySources.campaignId, campaignId));
    const live = importSourceReferences(doc.library, books) as LibraryGraph;
    await upsertLibraryContents(tx, campaignId, live, 'merge', undefined);
  });
}

export async function seedDatabase(): Promise<void> {
  await runInDbTransaction(async () => {
    await getDb().execute(
      sql`select pg_advisory_xact_lock(hashtextextended('gpc:standard-seed', 0))`,
    );
    const user = await ensureDemoUser(SEED_USER_EMAIL, SEED_USER_DISPLAY_NAME);
    const campaignId = await withAudit(user.id, undefined, () => seedCampaign(getDb(), user.id));
    await seedLibrary(user.id, campaignId);
    const lantern = await seedLanternCoast(user.id);
    console.log(
      `seeded Sample library; Lantern Coast ${lantern.created ? 'created' : 'already present (preserved)'}`,
    );
    // Last: provisioning enables its write bypass for the rest of this transaction.
    if (loadConfig().previewModeEnabled) {
      const preview = await provisionPreviewCampaign();
      console.log(`guest preview ${preview.rebuilt ? 'provisioned' : 'already current'}`);
    }
  });
}

if (import.meta.main) {
  try {
    await seedDatabase();
  } catch (err) {
    console.error('seed failed', err);
    process.exitCode = 1;
  } finally {
    await closeDb();
  }
}
