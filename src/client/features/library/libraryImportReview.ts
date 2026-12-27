/**
 * Pure review helpers for YAML imports: the named change list shown before
 * confirmation and the optimistic-concurrency expectation sent with the import.
 */
import { type LibraryGraph, libraryEditionDecisions } from '../../../shared/domain/libraryGraph.ts';
import { canonicalLibraryKey, libraryEntryKey } from '../../../shared/domain/libraryIdentity.ts';
import { inLibraryImportScope, stableJson } from '../../../shared/domain/libraryImportConflicts.ts';
import {
  LIBRARY_IMPORT_CAMPAIGN_SETTINGS,
  type LibraryImportConflict,
  type LibraryImportExpectation,
  type LibrarySectionKey,
  type LibraryYamlDoc,
} from '../../../shared/schemas/campaignLibrary.ts';
import { entryKeys, entrySchema, fieldLabel } from './editorSchema.ts';

type Row = Record<string, unknown> & { id?: string; name?: string; sourceId?: string | null };
type Rows = Partial<Record<LibrarySectionKey, readonly unknown[]>>;

/** Review order; matches the import result summary. */
export const REVIEW_SECTIONS: readonly LibrarySectionKey[] = [
  'sources',
  'modifiers',
  'traits',
  'skills',
  'spells',
  'items',
  'enchantments',
  'activeEffects',
  'races',
  'languages',
  'techniques',
  'maneuvers',
  'styles',
  'buildTemplates',
];

export const LIBRARY_SECTION_LABELS: Record<LibrarySectionKey, string> = {
  sources: 'Sources',
  modifiers: 'Modifiers',
  races: 'Races',
  traits: 'Traits',
  skills: 'Skills',
  spells: 'Spells',
  items: 'Items',
  languages: 'Languages',
  techniques: 'Techniques',
  maneuvers: 'Maneuvers',
  styles: 'Styles',
  enchantments: 'Enchantments',
  activeEffects: 'Active effects',
  buildTemplates: 'Build templates',
};

/** Writable content after schema defaults, independent of key order and transport fields. */
function comparableEntry(section: LibrarySectionKey, row: Record<string, unknown>) {
  const body = Object.fromEntries(
    entryKeys(section)
      .filter((key) => row[key] !== undefined)
      .map((key) => [key, row[key]]),
  );
  const parsed = entrySchema(section).safeParse(body);
  return stableJson(parsed.success ? parsed.data : body);
}

const rowsOf = (library: Rows, section: LibrarySectionKey) =>
  (library[section] ?? []) as readonly Row[];

const identityOf = (section: LibrarySectionKey, row: Row) =>
  section === 'sources' ? String(row.id ?? '') : libraryEntryKey(row as never);

/** Names carry the sourcebook abbreviation so separate editions stay distinguishable. */
function nameOf(row: Row, books: ReadonlyMap<string, string>) {
  const name = String(row.name ?? '') || 'Unnamed entry';
  const book = row.sourceId ? books.get(row.sourceId) : undefined;
  return book ? `${name} (${book})` : name;
}

function bookAbbreviations(...libraries: Rows[]) {
  return new Map(
    libraries.flatMap((library) =>
      rowsOf(library, 'sources').map((book) => [
        String(book.id),
        String(book.abbreviation || book.name),
      ]),
    ),
  );
}

export interface SectionReview {
  section: LibrarySectionKey;
  label: string;
  incoming: number;
  /** `null` in Merge: nothing is removed. */
  removed: string[] | null;
  added: string[];
  changed: string[];
  unchanged: string[];
}

/**
 * Name every entry an import adds, changes, removes or leaves unchanged within
 * its scope. `incoming` is already source-scoped and translated to live source
 * UUIDs; omitted sections are untouched.
 */
export function reviewLibraryImport({
  current,
  incoming,
  mode,
  scopeSourceIds,
}: {
  current: Rows;
  incoming: Rows;
  mode: 'merge' | 'replace';
  scopeSourceIds?: ReadonlySet<string> | undefined;
}): SectionReview[] {
  const books = bookAbbreviations(current, incoming);
  return REVIEW_SECTIONS.flatMap((section): SectionReview[] => {
    const label = LIBRARY_SECTION_LABELS[section];
    const incomingRows = incoming[section] as readonly Row[] | undefined;
    if (!incomingRows) return [];
    const scoped = rowsOf(current, section).filter((row) =>
      inLibraryImportScope(section, row, scopeSourceIds),
    );
    const existing = new Map(scoped.map((row) => [identityOf(section, row), row]));
    const review: SectionReview = {
      section,
      label,
      incoming: incomingRows.length,
      removed: mode === 'replace' ? [] : null,
      added: [],
      changed: [],
      unchanged: [],
    };
    const incomingKeys = new Set<string>();
    for (const row of incomingRows) {
      const key = identityOf(section, row);
      incomingKeys.add(key);
      const match = existing.get(key);
      // The importer keeps an existing GM restriction when a legacy file omits it.
      const effective =
        match?.restricted && row.restricted === undefined ? { ...row, restricted: true } : row;
      const list = !match
        ? review.added
        : comparableEntry(section, effective) === comparableEntry(section, match)
          ? review.unchanged
          : review.changed;
      list.push(nameOf(row, books));
    }
    for (const row of scoped)
      if (!incomingKeys.has(identityOf(section, row))) review.removed?.push(nameOf(row, books));
    return [review];
  });
}

export interface EditionReview {
  label: string;
  name: string;
  decision: 'update_edition' | 'create_separate_edition';
}

/** The server's edition decisions, named for the reviewer. */
export function reviewEditionDecisions(current: LibraryGraph, incoming: LibraryGraph) {
  const books = bookAbbreviations(current as Rows, incoming as Rows);
  return libraryEditionDecisions(current, incoming).map((decision): EditionReview => {
    const section = decision.section as LibrarySectionKey;
    const row = rowsOf(incoming as Rows, section).find(
      (candidate) =>
        (candidate.sourceId ?? null) === decision.sourceId &&
        String(candidate.key || canonicalLibraryKey(String(candidate.name ?? ''))) === decision.key,
    ) ?? { name: decision.key, sourceId: decision.sourceId };
    return {
      label: LIBRARY_SECTION_LABELS[section] ?? section,
      name: nameOf(row, books),
      decision: decision.decision,
    };
  });
}

export interface SettingReview {
  key: string;
  label: string;
  before: string | null;
  after: string | null;
}

function settingText(value: unknown): string | null {
  if (value === undefined || value === null || value === '') return 'None';
  if (typeof value === 'boolean') return value ? 'On' : 'Off';
  if (typeof value === 'number') return String(value);
  if (typeof value === 'string') return value.length <= 60 ? value : null;
  return null;
}

function campaignSetting(
  campaign: Readonly<Record<string, unknown>> | null | undefined,
  key: string,
): unknown {
  if (!campaign) return undefined;
  return key === 'enforceLegalityClass' ? campaign[key] !== false : campaign[key];
}

/** Campaign settings the import would change; values are shown when they are short. */
export function reviewCampaignSettings(
  incoming: LibraryYamlDoc['campaign'],
  current: Readonly<Record<string, unknown>> | null | undefined,
): SettingReview[] {
  if (!incoming) return [];
  return LIBRARY_IMPORT_CAMPAIGN_SETTINGS.flatMap((key) => {
    const after = incoming[key];
    const value = campaignSetting(current, key);
    if (after === undefined || stableJson(after) === stableJson(value)) return [];
    const before = settingText(value);
    const next = settingText(after);
    const shown = before !== null && next !== null;
    return [
      { key, label: fieldLabel(key), before: shown ? before : null, after: shown ? next : null },
    ];
  });
}

/**
 * The library state a reviewer confirmed: every reviewed section's entries
 * within the scope. Unsynced local creations have no server revision yet.
 */
export function libraryImportExpectation({
  current,
  sections,
  scopeSourceIds,
  campaign,
  campaignKeys = [],
}: {
  current: Rows;
  sections: readonly LibrarySectionKey[];
  scopeSourceIds?: ReadonlySet<string> | undefined;
  campaign?: Readonly<Record<string, unknown>> | null | undefined;
  campaignKeys?: readonly string[];
}): LibraryImportExpectation {
  const entries = Object.fromEntries(
    sections.map((section) => [
      section,
      rowsOf(current, section).flatMap((row) => {
        const id = String(row.id ?? '');
        const revision = Number(row.revision ?? -1);
        if (!id || !(revision >= 0) || !inLibraryImportScope(section, row, scopeSourceIds))
          return [];
        return [{ id, revision, name: String(row.name ?? '').slice(0, 200) }];
      }),
    ]),
  );
  const settings = Object.fromEntries(
    campaignKeys.flatMap((key) => {
      const value = campaignSetting(campaign, key);
      return value === undefined ? [] : [[key, value]];
    }),
  );
  return {
    entries,
    ...(campaignKeys.length && campaign ? { campaign: settings } : {}),
  };
}

export function describeImportConflicts(conflicts: readonly LibraryImportConflict[], limit = 12) {
  const shown = conflicts
    .slice(0, limit)
    .map((conflict) =>
      conflict.section === 'campaign'
        ? `Campaign settings: ${fieldLabel(conflict.name)} changed`
        : `${LIBRARY_SECTION_LABELS[conflict.section]}: ${conflict.name} ${
            conflict.change === 'added'
              ? 'added'
              : conflict.change === 'removed'
                ? 'removed'
                : 'changed'
          }`,
    )
    .join('; ');
  return conflicts.length > limit ? `${shown}; ${conflicts.length - limit} more` : shown;
}
