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
import { selectLibrarySection } from '../../routes/campaignLibraryCrud.ts';
import {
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
  const visible = <T extends { restricted?: boolean }>(rows: T[]): T[] =>
    isOwner ? rows : rows.filter((row) => !row.restricted);
  // One transaction is one connection: keep the reads sequential.
  const template = visible(await selectLibrarySection(tx, buildTemplateEntity, campaignId)).find(
    (row) => row.id === templateId,
  );
  const sources = await selectLibrarySection(tx, sourceEntity, campaignId);
  const modifiers = await selectLibrarySection(tx, modifierEntity, campaignId);
  const traits = await selectLibrarySection(tx, traitEntity, campaignId);
  const skills = await selectLibrarySection(tx, skillEntity, campaignId);
  const spells = await selectLibrarySection(tx, spellEntity, campaignId);
  const languages = await selectLibrarySection(tx, languageEntity, campaignId);
  const items = await selectLibrarySection(tx, itemEntity, campaignId);
  return {
    template: template ? buildTemplateEntity.toOut(template) : null,
    isOwner,
    catalog: {
      sources: sources.map(sourceEntity.toOut),
      modifiers: visible(modifiers).map(modifierEntity.toOut),
      traits: visible(traits).map(traitEntity.toOut),
      skills: visible(skills).map(skillEntity.toOut),
      spells: visible(spells).map(spellEntity.toOut),
      languages: visible(languages).map(languageEntity.toOut),
      items: visible(items).map(itemEntity.toOut),
    },
  };
}
