/**
 * Locked reads for build application. Every library write first updates its
 * campaigns row, so a share lock on that row keeps the template, the catalog
 * and the absence of other definitions stable until the transaction ends.
 * Take it before locking the character (`lockLibraryReferenceScope` does both
 * in that order).
 */
import { eq } from 'drizzle-orm';
import type { BuildCatalog } from '../../../shared/domain/buildTemplates/contract.ts';
import type { LibraryBuildTemplateOut } from '../../../shared/schemas/buildTemplate.ts';
import { requireCampaignMember } from '../../auth/permissions.ts';
import type { AuditTx } from '../../db/auditContext.ts';
import { campaigns } from '../../db/schema.ts';
import { selectVisibleLibrarySection } from '../../routes/campaignLibraryCrud.ts';
import {
  type LibraryEntityConfig,
  type LibraryTable,
  itemEntity,
  languageEntity,
  modifierEntity,
  skillEntity,
  sourceEntity,
  spellEntity,
  traitEntity,
} from '../../routes/campaignLibraryEntities.ts';
import { buildTemplateEntity } from './entity.ts';

export interface LockedBuildLibrary {
  /** Null when deleted, from another campaign, or hidden from this viewer. */
  readonly template: LibraryBuildTemplateOut | null;
  /** Only rows this viewer may use. */
  readonly catalog: BuildCatalog;
  readonly isOwner: boolean;
}

export async function lockBuildLibrary(
  tx: AuditTx,
  userId: string,
  campaignId: string,
  templateId: string,
): Promise<LockedBuildLibrary> {
  await tx
    .select({ id: campaigns.id })
    .from(campaigns) // recycle-bin: requireCampaignMember below hides binned campaigns
    .where(eq(campaigns.id, campaignId))
    .for('share');
  const { campaign } = await requireCampaignMember(campaignId, userId, tx);
  const isOwner = campaign.ownerId === userId;
  async function visible<TTable extends LibraryTable, TCreate, TUpdate, TOut>(
    section: LibraryEntityConfig<TTable, TCreate, TUpdate, TOut>,
  ) {
    const rows = await selectVisibleLibrarySection(tx, section, campaignId, isOwner);
    return rows.map(section.toOut);
  }
  // One transaction is one connection: keep the reads sequential.
  const templates = await selectVisibleLibrarySection(tx, buildTemplateEntity, campaignId, isOwner);
  const template = templates.find((row) => row.id === templateId);
  return {
    template: template ? buildTemplateEntity.toOut(template) : null,
    isOwner,
    catalog: {
      sources: await visible(sourceEntity),
      modifiers: await visible(modifierEntity),
      traits: await visible(traitEntity),
      skills: await visible(skillEntity),
      spells: await visible(spellEntity),
      languages: await visible(languageEntity),
      items: await visible(itemEntity),
    },
  };
}
