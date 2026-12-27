/**
 * Build receipts are private evidence inside a shared audit trail. The event
 * stays visible to whoever may read the history; the stored command (template
 * name, source, decisions and review) requires edit access and belongs only
 * to the actor and the original campaign's owner. GM reviews can contain
 * restricted choices and prerequisites even when the plan itself is public.
 */
import { sql } from 'drizzle-orm';
import { HTTPException } from 'hono/http-exception';
import { buildReceipt } from '../../../shared/schemas/buildTemplate.ts';
import { loadCharacterOr403, lookupCampaignRole } from '../../auth/permissions.ts';
import { getDb } from '../../db/client.ts';

interface AuditRow {
  readonly entityClass: string;
  readonly characterId: string | null;
  readonly revision: number;
  readonly oldRow: unknown;
  readonly newRow: unknown;
}

async function isEditor(characterId: string, viewerId: string) {
  try {
    return (await loadCharacterOr403(characterId, viewerId)).canWrite;
  } catch (error) {
    if (error instanceof HTTPException) return false;
    throw error;
  }
}

async function mayRead(row: AuditRow, viewerId: string) {
  const snapshot = (row.newRow ?? row.oldRow) as { receipt?: unknown } | null;
  const receipt = buildReceipt.safeParse(snapshot?.receipt);
  if (!receipt.success || !row.characterId || !(await isEditor(row.characterId, viewerId)))
    return false;
  const { campaignId, templateId } = receipt.data.command.review;
  // A transfer can make someone an editor without granting access to the
  // campaign library the player used. Check that original campaign separately.
  const access = await lookupCampaignRole(campaignId, viewerId);
  if (!access?.role) return false;
  if (access.campaign.ownerId === viewerId) return true;
  if (receipt.data.actorId !== viewerId) return false;

  // A former GM must not retain GM decisions by becoming a player or manager.
  // The last campaign snapshot before the application records who owned it
  // under the same campaign lock. Fail closed if either history is missing.
  const result = await getDb().execute<{ open: boolean }>(sql`
    select (
      select owner_user_id <> ${viewerId} from entity_history
        where campaign_id = ${campaignId} and scope = 'campaign'
          and entity_class = 'campaign' and revision < ${row.revision}
        order by revision desc limit 1
    ) and not bool_or(restricted) as open from (
      select restricted from campaign_library_build_templates
        where campaign_id = ${campaignId} and id = ${templateId}
      union all
      select coalesce((new_row->>'restricted')::boolean, false)
          or coalesce((old_row->>'restricted')::boolean, false)
        from entity_history
        where campaign_id = ${campaignId} and scope = 'campaign'
          and entity_class = 'campaign_library_build_template' and entity_id = ${templateId}
    ) as versions`);
  return result.rows[0]?.open === true;
}

function withoutReceipt(snapshot: unknown) {
  if (!snapshot) return null;
  const { receipt: _private, ...rest } = snapshot as Record<string, unknown>;
  return rest;
}

/** Apply to rows before they are summarized or returned with detail. */
export async function redactBuildReceipts<T extends AuditRow>(
  rows: readonly T[],
  viewerId: string,
): Promise<T[]> {
  const result: T[] = [];
  for (const row of rows) {
    result.push(
      row.entityClass !== 'character_build_application' || (await mayRead(row, viewerId))
        ? row
        : { ...row, oldRow: withoutReceipt(row.oldRow), newRow: withoutReceipt(row.newRow) },
    );
  }
  return result;
}
