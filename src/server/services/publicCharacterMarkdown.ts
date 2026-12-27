import { weaponModes } from '../../shared/domain/weaponModes.ts';
import { renderMarkdown } from '../../shared/markdown/markdownProcessor.ts';
import type { CharacterDetail } from '../../shared/schemas/character.ts';

/** Every Markdown-typed field of a character sheet, once each. */
export function collectMarkdownSources(detail: CharacterDetail): Set<string> {
  const sources = new Set<string>();
  const add = (value: string | null | undefined) => {
    if (value?.trim()) sources.add(value);
  };
  add(detail.appearance);
  const race = detail.race?.snapshot;
  add(race?.description);
  for (const trait of race?.traits ?? []) add(trait.description);
  for (const skill of detail.racialSkills ?? []) add(skill.description);
  for (const trait of detail.traits) {
    add(trait.notes);
    for (const modifier of trait.modifiers) add(modifier.description);
  }
  for (const skill of detail.skills) add(skill.notes);
  for (const technique of detail.techniques) add(technique.notes);
  for (const language of detail.languages) add(language.notes);
  for (const spell of detail.spells) {
    add(spell.notes);
    add(spell.prerequisites);
  }
  for (const item of detail.inventory) {
    add(item.notes);
    add(item.armor?.notes);
    if (item.weaponData) {
      add(item.weaponData.notes);
      for (const mode of weaponModes(item.weaponData)) add(mode.notes);
    }
    add(item.powerstoneData?.notes);
    add(item.magicItemData?.notes);
    for (const enchantment of item.enchantments) add(enchantment.notes);
  }
  return sources;
}

export async function renderMarkdownSources(
  sources: ReadonlySet<string>,
): Promise<Map<string, string>> {
  const rendered = await Promise.all(
    [...sources].map(
      async (source) => [source, await renderMarkdown(source, 'public-share')] as const,
    ),
  );
  return new Map(rendered);
}
