/**
 * Build receipts are private evidence inside a shared audit trail. The event
 * stays visible to whoever may read the history; the stored command (template
 * name, source, decisions and review) only reaches the character's editors, and
 * for a GM-only template only the campaign owner.
 */
import { sql } from 'drizzle-orm';
import { HTTPException } from 'hono/http-exception';
import { buildReceipt } from '../../../shared/schemas/buildTemplate.ts';
import { loadCharacterOr403 } from '../../auth/permissions.ts';
import { getDb } from '../../db/client.ts';

interface AuditRow {
  readonly entityClass: string;
  readonly characterId: string | null;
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

/** Restricted now or ever, so deleting or publishing a template reveals nothing.
 * Without any record of the template, only the campaign owner may read. */
async function isTemplateOpenTo(viewerId: string, campaignId: string, templateId: string) {
  const result = await getDb().execute<{ open: boolean }>(sql`
    select exists (
        -- recycle-bin: includes binned: only identifies the owner for redaction
        select 1 from campaigns where id = ${campaignId} and owner_id = ${viewerId}
      ) or coalesce((
        select not bool_or(restricted) from (
          select restricted from campaign_library_build_templates where id = ${templateId}
          union all
          select coalesce((new_row->>'restricted')::boolean, false)
              or coalesce((old_row->>'restricted')::boolean, false)
            from entity_history
            where entity_class = 'campaign_library_build_template' and entity_id = ${templateId}
        ) as versions
      ), false) as open`);
  return result.rows[0]?.open === true;
}

async function mayRead(row: AuditRow, viewerId: string) {
  const snapshot = (row.newRow ?? row.oldRow) as { receipt?: unknown } | null;
  const receipt = buildReceipt.safeParse(snapshot?.receipt);
  if (!receipt.success || !row.characterId) return false;
  const { campaignId, templateId } = receipt.data.command.review;
  return (
    (await isEditor(row.characterId, viewerId)) &&
    (await isTemplateOpenTo(viewerId, campaignId, templateId))
  );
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
