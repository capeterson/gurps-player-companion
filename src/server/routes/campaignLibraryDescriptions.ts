import type { LibrarySectionKey } from '../../shared/schemas/campaignLibrary.ts';

/** What each kind of entry is for, and what the server does not do with it. */
const PURPOSE: Readonly<Record<LibrarySectionKey, string>> = {
  sources:
    'A book that entries cite, with its title and usual abbreviation (B for the Basic Set, MA for Martial Arts). Add a book before the entries that cite it; they refer to it by id as sourceId. Several editions may share an abbreviation when their edition differs.',
  modifiers:
    'An enhancement or limitation that traits may buy, with its percentage or point cost and the traits it applies to. A modifier only one trait can have belongs to that trait instead.',
  traits:
    'An advantage, disadvantage, perk, quirk, language or cultural familiarity: its point cost, the bonuses it gives, and its own modifiers and variants. Anything not expressed as an effect is description only and changes no numbers.',
  skills:
    'A skill: attribute and difficulty, specialties, tech level, defaults, prerequisites, bonuses and situational modifiers. defaults null means not recorded; an empty list means the skill has none.',
  spells:
    'A spell: college, class, difficulty, costs, times, prerequisites. Prerequisites are shown to players, not enforced.',
  items:
    'Equipment: price, weight, and what makes it armor, a weapon, a shield, a container or a power item. An item is only what its data says, so a sword without attacks is just gear.',
  languages:
    'A language characters can learn, spoken and written or signed. Players choose comprehension levels on the sheet.',
  techniques:
    'A technique: the skill it defaults to, its default penalty, difficulty and highest level. The skill is matched by name.',
  styles:
    'A martial or magical style: the skills, techniques and perks it teaches. It is a list for players to choose from; nothing is bought automatically.',
  enchantments:
    'An enchantment that items can carry, with the bonuses it gives at each level. Items attach it by id and keep a copy of its rules.',
  activeEffects:
    'A temporary effect that can be put on a character, such as a spell or condition, with its bonuses, duration and stacking. It needs the campaign’s active effects setting to change numbers.',
  races:
    'A racial template or a lens: point cost, attribute changes, traits, skills, variants and other forms. Its traits and skills are written out in the entry; they are not links to library entries.',
  maneuvers:
    'A campaign maneuver with optional choices, bounded movement, attack and defense rules, and ordered procedures for decisions at the table. Citations, eligibility notes and procedure text do not activate rules or change roll numbers.',
  buildTemplates:
    'A build template: a printed plan of the traits, skills and attributes a kind of character buys, with the choices it offers. A player applies it to their own character; nothing is enforced afterwards.',
};
/** Agent-facing descriptions for one kind of entry's create, update and delete operations. */
export function libraryEntryDescriptions(section: LibrarySectionKey, label: string) {
  const book = section === 'sources';
  const typed = section === 'traits' || section === 'races';
  return {
    post: [
      `Add one ${label} to the campaign library (owner only).`,
      PURPOSE[section],
      'For new content and imports use write_library_entries instead: it takes the lines a book prints, checks a whole batch first and reports each problem by line. Use this for a rule those lines cannot say.',
      book
        ? 'Nothing stops a second book with the same title, so look for it first.'
        : `Refused when an entry with the same ${typed ? 'type, ' : ''}name and book exists. The same name under another sourceId is a separate edition.`,
      'Not idempotent by itself: after a lost response, repeat it with the same idempotencyKey.',
    ].join(' '),
    patch: [
      `Change one ${label} (owner only). Only the fields you send change, but a list or nested rule you send replaces the stored one whole, so read the entry first.`,
      book
        ? 'Entries keep citing it; the citation text copied to character sheets does not change.'
        : `To rewrite an entry as printed lines, use write_library_entries with its id. Changing its ${typed ? 'type, ' : ''}key or book makes it a different edition.${section === 'maneuvers' ? '' : ' Prices, modifiers and lenses that refer to it follow.'} Renaming alone does not change its key.`,
      section === 'maneuvers'
        ? 'Already accepted declarations keep their saved rules while the character can still access them.'
        : section === 'traits' || section === 'skills'
          ? 'Copies on characters pick up new rules, but keep the points already paid.'
          : 'Characters keep what they already have.',
    ].join(' '),
    delete: [
      `Delete one ${label} for good (owner only).`,
      book
        ? 'Refused while any entry cites it.'
        : section === 'maneuvers'
          ? 'The deleted definition cannot be chosen again. Already accepted declarations retain their saved rules where the viewer still has access.'
          : 'Refused while another entry’s price or applicability refers to it. Characters keep their copies, no longer linked to the library.',
      'Delete only what the user named. To hide an entry from players, restrict it instead.',
    ].join(' '),
  };
}

export const LIBRARY_READ_DESCRIPTION =
  'The campaign library as structured data (any member). Use read_library_entries to read, review or rewrite entries: it is far shorter. Use this when you need exact stored fields for a library_* tool, or ids for a character’s library links. Always narrow it with section and search, and page with limit and offset; without a section it returns everything. Entries hidden from players are returned only to the campaign owner. status and role decide use: only a complete definition or template can be added to a character.';
export const LIBRARY_SKILL_DESCRIPTION =
  'One library skill by id, shown as a card where the client supports it. Use it to show a single definition to the user; find the id with read_library_entries. A skill hidden from players is reported as not found to everyone but the owner.';
export const LIBRARY_EXPORT_DESCRIPTION =
  'The library as one YAML document (any member), for backup, moving content between campaigns, or rules that printed lines cannot say. To read or edit entries use read_library_entries. Give sourceIds, a JSON array of book ids, to export only those books; the document then has no campaign settings. Books are named by portable keys in the file, never by id. Players get no hidden entries.';
export const LIBRARY_IMPORT_DESCRIPTION =
  'Load a YAML library document, such as one from export_campaign_library, into a campaign (owner only). It is not for writing new content: use write_library_entries for that, which checks first and never replaces an existing entry unasked. Here an entry with the same type, name and book is overwritten. mode merge keeps everything else; mode replace also deletes entries missing from the document, for every kind the document contains (traits, skills and items always count as contained), or only within the chosen books. Use replace, or applyCampaignSettings, only when the user asked for it. The import is all or nothing. Importing the same document again changes nothing further; after a lost response repeat it with the same idempotencyKey.';
