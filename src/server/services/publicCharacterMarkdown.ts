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

/**
 * The shared sanitizing pipeline escapes raw HTML and neutralizes unsafe link
 * protocols. The public page additionally cannot load remote images (its CSP
 * forbids them, and a shared sheet must not ping third-party servers when a
 * stranger opens it), so images become their alt text. Tables get a wrapper so
 * a wide one scrolls inside itself instead of widening the page.
 */
export function publicMarkdownHtml(html: string): string {
  return html
    .replace(/<img\b[^>]*?\balt="([^"]*)"[^>]*>/g, '$1')
    .replace(/<img\b[^>]*>/g, '')
    .replace(/<table>/g, '<div class="prose-table"><table>')
    .replace(/<\/table>/g, '</table></div>');
}

export async function renderMarkdownSources(
  sources: ReadonlySet<string>,
): Promise<Map<string, string>> {
  const rendered = await Promise.all(
    [...sources].map(
      async (source) => [source, publicMarkdownHtml(await renderMarkdown(source))] as const,
    ),
  );
  return new Map(rendered);
}
