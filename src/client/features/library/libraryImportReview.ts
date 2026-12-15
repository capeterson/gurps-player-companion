/**
 * Pure review helpers shared by YAML file imports and staged library packages:
 * the named change list shown before confirmation, the optimistic-concurrency
 * expectation sent with the import, and package rebasing after concurrent edits.
 */
import { type LibraryGraph, libraryEditionDecisions } from '../../../shared/domain/libraryGraph.ts';
import { canonicalLibraryKey, libraryEntryKey } from '../../../shared/domain/libraryIdentity.ts';
import { inLibraryImportScope, stableJson } from '../../../shared/domain/libraryImportConflicts.ts';
import {
  LIBRARY_IMPORT_CAMPAIGN_SETTINGS,
  type LibraryImportConflict,
  type LibraryImportExpectation,
  type LibraryYamlDoc,
} from '../../../shared/schemas/campaignLibrary.ts';
import { editorLabel, objectShape } from './editorSchema.ts';
import { type LibraryEditorSection, libraryEditorSchemas } from './libraryEditorSchemas.ts';

export type DraftRow = Record<string, unknown> & { id: string };
export type DraftLibrary = Record<LibraryEditorSection, DraftRow[]>;
type Row = Record<string, unknown> & { id?: string; name?: string; sourceId?: string | null };
type Rows = Partial<Record<LibraryEditorSection, readonly unknown[]>>;

/** Review order; matches the import result summary. */
export const REVIEW_SECTIONS: readonly LibraryEditorSection[] = [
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
  'styles',
];

export const LIBRARY_SECTION_LABELS: Record<LibraryEditorSection, string> = {
  sources: 'Sources',
  modifiers: 'Modifiers',
  races: 'Races',
  traits: 'Traits',
  skills: 'Skills',
  spells: 'Spells',
  items: 'Items',
  languages: 'Languages',
  techniques: 'Techniques',
  styles: 'Styles',
  enchantments: 'Enchantments',
  activeEffects: 'Active effects',
};

/** Discard row transport fields while preserving every writable definition field. */
export function packageEntryBody(section: LibraryEditorSection, row: Record<string, unknown>) {
  return Object.fromEntries(
    Object.keys(objectShape(libraryEditorSchemas[section]))
      .filter((key) => row[key] !== undefined)
      .map((key) => [key, row[key]]),
  );
}

/** Writable content after schema defaults, independent of key order and transport fields. */
export function comparableEntry(section: LibraryEditorSection, row: Record<string, unknown>) {
  const body = packageEntryBody(section, row);
  const parsed = libraryEditorSchemas[section].safeParse(body);
  return stableJson(parsed.success ? parsed.data : body);
}

const rowsOf = (library: Rows, section: LibraryEditorSection) =>
  (library[section] ?? []) as readonly Row[];

const identityOf = (section: LibraryEditorSection, row: Row) =>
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
  section: LibraryEditorSection;
  label: string;
  excluded: boolean;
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
 * UUIDs; omitted sections are untouched and excluded sections are listed as such.
 */
export function reviewLibraryImport({
  current,
  incoming,
  mode,
  scopeSourceIds,
  excludeSections = [],
}: {
  current: Rows;
  incoming: Rows;
  mode: 'merge' | 'replace';
  scopeSourceIds?: ReadonlySet<string> | undefined;
  excludeSections?: readonly LibraryEditorSection[];
}): SectionReview[] {
  const books = bookAbbreviations(current, incoming);
  return REVIEW_SECTIONS.flatMap((section): SectionReview[] => {
    const label = LIBRARY_SECTION_LABELS[section];
    if (excludeSections.includes(section))
      return [
        {
          section,
          label,
          excluded: true,
          incoming: 0,
          removed: null,
          added: [],
          changed: [],
          unchanged: [],
        },
      ];
    const incomingRows = incoming[section] as readonly Row[] | undefined;
    if (!incomingRows) return [];
    const scoped = rowsOf(current, section).filter((row) =>
      inLibraryImportScope(section, row, scopeSourceIds),
    );
    const existing = new Map(scoped.map((row) => [identityOf(section, row), row]));
    const review: SectionReview = {
      section,
      label,
      excluded: false,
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
    const section = decision.section as LibraryEditorSection;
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

/** Campaign settings the import would change; values are shown when they are short. */
export function reviewCampaignSettings(
  incoming: LibraryYamlDoc['campaign'],
  current: Readonly<Record<string, unknown>> | null | undefined,
): SettingReview[] {
  if (!incoming) return [];
  return LIBRARY_IMPORT_CAMPAIGN_SETTINGS.flatMap((key) => {
    const after = incoming[key];
    if (after === undefined || stableJson(after) === stableJson(current?.[key])) return [];
    const before = settingText(current?.[key]);
    const next = settingText(after);
    const shown = before !== null && next !== null;
    return [
      { key, label: editorLabel(key), before: shown ? before : null, after: shown ? next : null },
    ];
  });
}

/**
 * The library state a reviewer confirmed: every reviewed section's entries
 * within the scope. Unsynced local creations have no server revision yet.
 */
export function libraryImportExpectation({
  current,
  revisions,
  sections,
  scopeSourceIds,
  campaign,
  campaignKeys = [],
}: {
  current: Rows;
  /** Defaults to each row's own `revision`. */
  revisions?: ReadonlyMap<string, number>;
  sections: readonly LibraryEditorSection[];
  scopeSourceIds?: ReadonlySet<string> | undefined;
  campaign?: Readonly<Record<string, unknown>> | null | undefined;
  campaignKeys?: readonly string[];
}): LibraryImportExpectation {
  const entries = Object.fromEntries(
    sections.map((section) => [
      section,
      rowsOf(current, section).flatMap((row) => {
        const id = String(row.id ?? '');
        const revision = revisions?.get(id) ?? Number(row.revision ?? -1);
        if (!id || !(revision >= 0) || !inLibraryImportScope(section, row, scopeSourceIds))
          return [];
        return [{ id, revision, name: String(row.name ?? '').slice(0, 200) }];
      }),
    ]),
  );
  const settings = Object.fromEntries(
    campaignKeys
      .filter((key) => campaign?.[key] !== undefined)
      .map((key) => [key, campaign?.[key]]),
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
        ? `Campaign settings: ${editorLabel(conflict.name)} changed`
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

export function packageLibraryDraft(library: Rows): DraftLibrary {
  return Object.fromEntries(
    REVIEW_SECTIONS.map((section) => [
      section,
      rowsOf(library, section).map((row) => ({
        ...packageEntryBody(section, row),
        id: String(row.id),
      })),
    ]),
  ) as DraftLibrary;
}

export function packageRevisions(library: Rows): Map<string, number> {
  return new Map(
    REVIEW_SECTIONS.flatMap((section) =>
      rowsOf(library, section).map((row) => [String(row.id), Number(row.revision ?? -1)]),
    ),
  );
}

export interface PackageSnapshot {
  rows: DraftLibrary;
  revisions: ReadonlyMap<string, number>;
  campaign: Readonly<Record<string, unknown>>;
}

const sameRow = (
  section: LibraryEditorSection,
  before: DraftRow,
  beforeRevisions: ReadonlyMap<string, number>,
  after: DraftRow,
  afterRevisions: ReadonlyMap<string, number>,
) =>
  beforeRevisions.get(before.id) === afterRevisions.get(after.id) &&
  // Raw bodies usually match; the schema-normalized comparison is the slower fallback.
  (stableJson(packageEntryBody(section, before)) === stableJson(packageEntryBody(section, after)) ||
    comparableEntry(section, before) === comparableEntry(section, after));

/**
 * Entries in the given sections (and scope) that changed since the package
 * baseline, including this device's own unsynced edits.
 */
export function packageDrift(
  baseline: PackageSnapshot,
  live: PackageSnapshot,
  sections: readonly LibraryEditorSection[],
  scopeSourceIds: ReadonlySet<string> | undefined,
  campaignKeys: readonly string[] = [],
): LibraryImportConflict[] {
  const drift: LibraryImportConflict[] = [];
  for (const section of sections) {
    const inScope = (row: DraftRow) => inLibraryImportScope(section, row, scopeSourceIds);
    const before = new Map(baseline.rows[section].filter(inScope).map((row) => [row.id, row]));
    const after = new Map(live.rows[section].filter(inScope).map((row) => [row.id, row]));
    for (const [id, row] of after) {
      const old = before.get(id);
      const name = String(row.name ?? '');
      if (!old) drift.push({ section, id, name, change: 'added' });
      else if (!sameRow(section, old, baseline.revisions, row, live.revisions))
        drift.push({ section, id, name, change: 'changed' });
    }
    for (const [id, row] of before)
      if (!after.has(id))
        drift.push({ section, id, name: String(row.name ?? ''), change: 'removed' });
  }
  for (const key of campaignKeys)
    if (stableJson(baseline.campaign[key]) !== stableJson(live.campaign[key]))
      drift.push({ section: 'campaign', id: key, name: key, change: 'changed' });
  return drift;
}

/**
 * Move a package onto the current library. Entries and settings the author
 * left alone take their current value; concurrent additions join the draft and
 * concurrent deletions leave it. Where both sides changed the same entry or
 * setting, the author's draft is kept and reported so Review shows the override.
 */
export function rebasePackage({
  draft,
  campaignDraft,
  baseline,
  live,
}: {
  draft: DraftLibrary;
  campaignDraft: Readonly<Record<string, unknown>>;
  baseline: PackageSnapshot;
  live: PackageSnapshot;
}): {
  draft: DraftLibrary;
  campaignDraft: Record<string, unknown>;
  overridden: LibraryImportConflict[];
} {
  const overridden: LibraryImportConflict[] = [];
  const next = {} as DraftLibrary;
  for (const section of REVIEW_SECTIONS) {
    const before = new Map(baseline.rows[section].map((row) => [row.id, row]));
    const after = new Map(live.rows[section].map((row) => [row.id, row]));
    const drafted = new Set(draft[section].map((row) => row.id));
    const changedLive = (row: DraftRow) => {
      const current = after.get(row.id);
      return !current || !sameRow(section, row, baseline.revisions, current, live.revisions);
    };
    const rows: DraftRow[] = [];
    for (const row of draft[section]) {
      const old = before.get(row.id);
      const current = after.get(row.id);
      if (!old) rows.push(row);
      else if (comparableEntry(section, row) === comparableEntry(section, old)) {
        if (current) rows.push(current);
      } else {
        rows.push(row);
        if (changedLive(old))
          overridden.push({
            section,
            id: row.id,
            name: String(row.name ?? ''),
            change: current ? 'changed' : 'removed',
          });
      }
    }
    for (const old of before.values())
      if (!drafted.has(old.id) && after.has(old.id) && changedLive(old))
        overridden.push({ section, id: old.id, name: String(old.name ?? ''), change: 'changed' });
    const draftKeys = new Set(
      rows.filter((row) => !before.has(row.id)).map((row) => identityOf(section, row)),
    );
    for (const current of after.values()) {
      if (before.has(current.id)) continue;
      if (draftKeys.has(identityOf(section, current)))
        overridden.push({
          section,
          id: current.id,
          name: String(current.name ?? ''),
          change: 'added',
        });
      else rows.push(current);
    }
    next[section] = rows;
  }
  const settings = { ...campaignDraft };
  for (const key of LIBRARY_IMPORT_CAMPAIGN_SETTINGS) {
    const authored = stableJson(campaignDraft[key]) !== stableJson(baseline.campaign[key]);
    const moved = stableJson(live.campaign[key]) !== stableJson(baseline.campaign[key]);
    if (!authored) {
      if (live.campaign[key] === undefined) delete settings[key];
      else settings[key] = live.campaign[key];
    } else if (moved)
      overridden.push({ section: 'campaign', id: key, name: key, change: 'changed' });
  }
  return { draft: next, campaignDraft: settings, overridden };
}
