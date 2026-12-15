import { useMemo, useState } from 'react';
import { parse as parseYaml, stringify } from 'yaml';
import { z } from 'zod';
import { canonicalLibraryKey } from '../../../shared/domain/libraryIdentity.ts';
import {
  type LibraryImportConflict,
  type LibraryImportExpectation,
  type LibraryYamlDoc,
  libraryYamlDoc,
} from '../../../shared/schemas/campaignLibrary.ts';
import {
  LIBRARY_YAML_VERSION,
  parseLibraryYaml,
  sourceScopedLibrary,
} from '../../../shared/yaml/library.ts';
import {
  exportSourceReferences,
  importSourceReferences,
  previewSourceBooks,
  sourceExportKeys,
} from '../../../shared/yaml/sourceReferences.ts';
import type { LocalCampaign } from '../../db/dexie.ts';
import { newClientId } from '../../sync/outbox.ts';
import { LibraryAuthoringContext } from './LibraryAuthoringContext.tsx';
import { LibraryEntryFields } from './LibraryEntryFields.tsx';
import { type LibraryImportMode, LibraryImportOptions } from './LibraryImportOptions.tsx';
import { SourcebooksContext } from './SourcebooksContext.tsx';
import { StructuredFields } from './StructuredFields.tsx';
import { editorLabel, objectShape, seedSchema, unwrapSchema } from './editorSchema.ts';
import {
  type LibraryEditorSection,
  libraryEditorNouns,
  libraryEditorSchemas,
} from './libraryEditorSchemas.ts';
import {
  type DraftLibrary,
  type DraftRow,
  type PackageSnapshot,
  comparableEntry,
  describeImportConflicts,
  LIBRARY_SECTION_LABELS as labels,
  libraryImportExpectation,
  packageDrift,
  packageEntryBody,
  packageLibraryDraft,
  packageRevisions,
  rebasePackage,
} from './libraryImportReview.ts';
import type { LocalLibrary } from './useLocalLibrary.ts';

type CampaignDraft = Record<string, unknown>;
const SECTIONS = Object.keys(libraryEditorSchemas) as LibraryEditorSection[];
const campaignSchema = z.object(
  Object.fromEntries(
    Object.entries(objectShape(unwrapSchema(libraryYamlDoc.shape.campaign))).filter(
      ([key]) => key !== 'name',
    ),
  ),
);
const CAMPAIGN_KEYS = Object.keys(objectShape(campaignSchema));

/** The campaign settings a package can carry, as currently stored. */
function campaignSettings(campaign: LocalCampaign): CampaignDraft {
  return Object.fromEntries(
    CAMPAIGN_KEYS.filter((key) => campaign[key as keyof LocalCampaign] !== undefined).map((key) => [
      key,
      campaign[key as keyof LocalCampaign],
    ]),
  );
}

function librarySnapshot(library: LocalLibrary, campaign: LocalCampaign): PackageSnapshot {
  return {
    rows: packageLibraryDraft(library),
    revisions: packageRevisions(library),
    campaign: campaignSettings(campaign),
  };
}

/** Schema paths point into the emitted package, which may have a source-filtered row order. */
function packageIssueLabel(doc: LibraryYamlDoc, path: readonly PropertyKey[]): string {
  const [root, section, index, ...fields] = path;
  const fieldLabel = (parts: readonly PropertyKey[]) =>
    parts
      .map((part) => (typeof part === 'number' ? `Entry ${part + 1}` : editorLabel(String(part))))
      .join(' → ');
  if (
    root === 'library' &&
    typeof section === 'string' &&
    SECTIONS.includes(section as LibraryEditorSection)
  ) {
    const category = section as LibraryEditorSection;
    if (typeof index === 'number') {
      const row = doc.library[category]?.[index];
      const name =
        row && 'name' in row && typeof row.name === 'string' && row.name.trim()
          ? row.name
          : `Entry ${index + 1}`;
      return `${labels[category]}: ${name}${fields.length ? ` — ${fieldLabel(fields)}` : ''}`;
    }
    return labels[category];
  }
  if (root === 'campaign')
    return `Campaign settings${path.length > 1 ? ` — ${fieldLabel(path.slice(1))}` : ''}`;
  return fieldLabel(path) || 'Package';
}

export interface PackageReview {
  yaml: string;
  mode: LibraryImportMode;
  sourceKeys: string[] | null;
  applyCampaignSettings: boolean;
  /** Categories left exactly as they are when the package is applied. */
  excludeSections: LibraryEditorSection[];
  /** The library state this package was authored against. */
  expected: LibraryImportExpectation;
}

/** A source-scoped package must not silently filter away the author's changes. */
function assertPackageScopeEdits(
  draft: DraftLibrary,
  baseline: DraftLibrary,
  included: ReadonlySet<LibraryEditorSection>,
  sourceIds: readonly string[],
) {
  const selected = new Set(sourceIds);
  for (const category of SECTIONS) {
    if (!included.has(category) && category !== 'sources') continue;
    const oldRows = new Map(baseline[category].map((row) => [row.id, row]));
    const newRows = new Map(draft[category].map((row) => [row.id, row]));
    const inScope = (row: DraftRow) =>
      selected.has(category === 'sources' ? row.id : String(row.sourceId ?? ''));
    for (const id of new Set([...oldRows.keys(), ...newRows.keys()])) {
      const before = oldRows.get(id);
      const after = newRows.get(id);
      if (before && after && comparableEntry(category, before) === comparableEntry(category, after))
        continue;
      if ((!before || inScope(before)) && (!after || inScope(after))) continue;
      const name = String(after?.name ?? before?.name ?? libraryEditorNouns[category]);
      if (after && category !== 'sources' && !after.sourceId)
        throw new Error(
          `“${name}” has no selected sourcebook. Choose a sourcebook for it or choose Entire library before reviewing.`,
        );
      throw new Error(
        `“${name}” has changes outside the selected sourcebooks. Include its sourcebook, choose Entire library, or undo these changes before reviewing.`,
      );
    }
  }
}

/** Kept separate from rendering so category omission and source boundaries are explicit. */
export function buildLibraryPackage({
  draft,
  baseline,
  included,
  campaign,
  selectedSourceIds,
  validate = true,
}: {
  draft: DraftLibrary;
  baseline: DraftLibrary;
  included: ReadonlySet<LibraryEditorSection>;
  campaign?: CampaignDraft;
  selectedSourceIds: readonly string[] | null;
  /** Partial typed drafts remain visible in the raw disclosure before validation. */
  validate?: boolean;
}): LibraryYamlDoc {
  if (validate && selectedSourceIds !== null)
    assertPackageScopeEdits(draft, baseline, included, selectedSourceIds);
  const books = draft.sources as unknown as LocalLibrary['sources'];
  const sourceKeys = sourceExportKeys(books);
  const live = Object.fromEntries(
    SECTIONS.flatMap((section) => {
      // An excluded category is omitted here and named in the import request's
      // `excludeSections`, so its apply-time entries are neither replaced nor
      // pruned (YAML's default empty traits/skills/items included).
      if (!included.has(section) && section !== 'sources') return [];
      return [
        [
          section,
          draft[section].map((row) =>
            section === 'sources'
              ? { ...packageEntryBody(section, row), key: sourceKeys.get(row.id) }
              : packageEntryBody(section, row),
          ),
        ],
      ];
    }),
  );
  // This package edits its current campaign. Keep attachment definitionId and
  // owned snapshots so an unrelated package edit cannot detach a live link.
  // The separate download export still strips campaign-specific attachment IDs.
  const portable = exportSourceReferences(live, books) as LibraryYamlDoc['library'];
  const keys = selectedSourceIds?.map((id) => {
    const key = sourceKeys.get(id);
    if (!key) throw new Error('A selected sourcebook was removed; choose its scope again.');
    return key;
  });
  const doc = {
    version: LIBRARY_YAML_VERSION,
    ...(keys ? { scope: { kind: 'sources', sourceKeys: keys } } : {}),
    ...(!keys && campaign ? { campaign } : {}),
    library: keys ? sourceScopedLibrary(portable, keys) : portable,
  };
  if (validate) libraryYamlDoc.parse(doc);
  return doc as LibraryYamlDoc;
}

/** A staged package uses the existing online bulk import and confirmation path. */
export function LibraryPackageEditor({
  campaign,
  library,
  pending = false,
  onReview,
  onCancel,
}: {
  campaign: LocalCampaign;
  library: LocalLibrary;
  pending?: boolean;
  onReview: (review: PackageReview) => void;
  onCancel: () => void;
}) {
  const live = useMemo(() => librarySnapshot(library, campaign), [library, campaign]);
  const [baseline, setBaseline] = useState(live);
  const [draft, setDraft] = useState<DraftLibrary>(() => structuredClone(baseline.rows));
  const [included, setIncluded] = useState(() => new Set(SECTIONS));
  const [section, setSection] = useState<LibraryEditorSection>('traits');
  const [openId, setOpenId] = useState<string | null>(null);
  const [visitedCategories, setVisitedCategories] = useState<ReadonlySet<LibraryEditorSection>>(
    new Set(['traits']),
  );
  const [visitedEntries, setVisitedEntries] = useState<ReadonlySet<string>>(new Set());
  const [editorRevision, setEditorRevision] = useState(0);
  const [mode, setMode] = useState<LibraryImportMode>('merge');
  const [sourceIds, setSourceIds] = useState<string[] | null>(null);
  const [applySettings, setApplySettings] = useState(false);
  const [campaignDraft, setCampaignDraft] = useState<CampaignDraft>(() => ({
    ...baseline.campaign,
  }));
  const [rawDraft, setRawDraft] = useState<string | null>(null);
  const [rawError, setRawError] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [invalidEntries, setInvalidEntries] = useState<ReadonlySet<string>>(new Set());
  /** Concurrent changes the author's draft deliberately replaces after an update. */
  const [overridden, setOverridden] = useState<LibraryImportConflict[]>([]);
  const scopeSourceIds = useMemo(() => (sourceIds ? new Set(sourceIds) : undefined), [sourceIds]);
  const appliesSettings = applySettings && sourceIds === null;
  const reviewedSections = useMemo(
    () => SECTIONS.filter((key) => key === 'sources' || included.has(key)),
    [included],
  );
  // Anything in the package's scope that changed after it was opened, here or
  // on another device, would otherwise be silently replaced by the baseline.
  const drift = useMemo(
    () =>
      packageDrift(
        baseline,
        live,
        reviewedSections,
        scopeSourceIds,
        appliesSettings ? Object.keys(campaignDraft) : [],
      ),
    [baseline, live, reviewedSections, scopeSourceIds, appliesSettings, campaignDraft],
  );
  const generated = useMemo(() => {
    try {
      const doc = buildLibraryPackage({
        draft,
        baseline: baseline.rows,
        included,
        ...(applySettings ? { campaign: campaignDraft } : {}),
        selectedSourceIds: sourceIds,
        validate: false,
      });
      const yaml = stringify(doc, { lineWidth: 100 });
      const validated = libraryYamlDoc.safeParse(doc);
      return {
        yaml,
        error: validated.success
          ? null
          : validated.error.issues
              .map((issue) => `${packageIssueLabel(doc, issue.path)}: ${issue.message}`)
              .join('; '),
      };
    } catch (cause) {
      return { yaml: '', error: cause instanceof Error ? cause.message : 'Invalid package' };
    }
  }, [draft, baseline, included, applySettings, campaignDraft, sourceIds]);
  const sourcebooks = draft.sources as unknown as LocalLibrary['sources'];
  const authoring = useMemo(
    () => ({ campaignId: campaign.id, library: draft as unknown as LocalLibrary }),
    [campaign.id, draft],
  );
  const invalidEntryLabels = SECTIONS.flatMap((section) =>
    draft[section]
      .filter((row) => invalidEntries.has(row.id))
      .map(
        (row) => `${labels[section]}: ${String(row.name || `New ${libraryEditorNouns[section]}`)}`,
      ),
  );
  const includedInvalidEntryLabels = SECTIONS.filter((section) => included.has(section)).flatMap(
    (section) =>
      draft[section]
        .filter((row) => invalidEntries.has(row.id))
        .map(
          (row) =>
            `${labels[section]}: ${String(row.name || `New ${libraryEditorNouns[section]}`)}`,
        ),
  );
  const invalidReviewMessage = includedInvalidEntryLabels.length
    ? `Correct invalid fields before reviewing this package: ${includedInvalidEntryLabels.join('; ')}.`
    : null;
  const validationMessage =
    [invalidReviewMessage, generated.error].filter(Boolean).join(' ') || null;

  function changeDraft(next: DraftLibrary) {
    setDraft(next);
    setRawDraft(null);
    setRawError(null);
    setError(null);
  }

  function readRaw(text: string) {
    setRawDraft(text);
    try {
      const parsed = parseLibraryYaml(text);
      // YAML defaults traits/skills/items to []; only a category actually
      // written in the text is part of the package.
      const written = new Set(
        Object.keys(
          (parseYaml(text) as { library?: Record<string, unknown> } | null)?.library ?? {},
        ),
      );
      const books = previewSourceBooks(parsed.library.sources, sourcebooks);
      const translated = importSourceReferences(parsed.library, books) as Record<
        string,
        Record<string, unknown>[]
      >;
      const importedKeys = new Map(
        (parsed.library.sources ?? []).map((book, index) => [
          canonicalLibraryKey(book.key),
          String(translated.sources?.[index]?.id ?? ''),
        ]),
      );
      const selectedSources = parsed.scope
        ? parsed.scope.sourceKeys.map((key) => {
            const found = importedKeys.get(canonicalLibraryKey(key));
            if (!found) throw new Error(`Unknown package sourcebook: ${key}`);
            return found;
          })
        : null;
      const scopedSourceIds = new Set(selectedSources ?? []);
      const next = structuredClone(baseline.rows);
      const identity = (row: Record<string, unknown>) =>
        JSON.stringify([
          String(row.kind ?? ''),
          canonicalLibraryKey(String(row.key || row.name || '')),
          row.sourceId ?? '',
        ]);
      for (const key of SECTIONS) {
        const rows = translated[key];
        if (!rows || !written.has(key)) continue;
        const incomingRows = rows.map((row) => {
          const previous = [...draft[key], ...baseline.rows[key]].find(
            (entry) => identity(entry) === identity(row),
          );
          return {
            ...row,
            id: typeof row.id === 'string' ? row.id : (previous?.id ?? newClientId()),
          };
        });
        const incomingIds = new Set(incomingRows.map((row) => row.id));
        // Scope omission preserves other books, including their editor identity.
        // Explicit out-of-scope rows remain in the draft for Review to flag edits.
        next[key] = parsed.scope
          ? [
              ...baseline.rows[key].filter(
                (row) =>
                  !incomingIds.has(row.id) &&
                  !scopedSourceIds.has(key === 'sources' ? row.id : String(row.sourceId ?? '')),
              ),
              ...incomingRows,
            ]
          : incomingRows;
      }
      // A readable raw replacement explicitly supersedes the prior editor views.
      // Resolve every reference before committing any part of that replacement.
      setDraft(next);
      setIncluded(new Set(SECTIONS.filter((key) => key === 'sources' || written.has(key))));
      setSourceIds(selectedSources);
      if (parsed.campaign) setCampaignDraft(parsed.campaign);
      setApplySettings(parsed.campaign !== undefined && !parsed.scope);
      setEditorRevision((previous) => previous + 1);
      setInvalidEntries(new Set());
      setError(null);
      setRawError(null);
    } catch (cause) {
      setRawError(cause instanceof Error ? cause.message : 'Invalid YAML');
    }
  }

  /** Rebase onto the current library, keeping the author's own edits. */
  function updateFromLibrary() {
    const rebased = rebasePackage({ draft, campaignDraft, baseline, live });
    setBaseline(live);
    setDraft(rebased.draft);
    setCampaignDraft(rebased.campaignDraft);
    setOverridden(rebased.overridden);
    setRawDraft(null);
    setEditorRevision((previous) => previous + 1);
    setError(null);
  }

  function review() {
    try {
      if (rawError) throw new Error(rawError);
      if (invalidReviewMessage) throw new Error(invalidReviewMessage);
      buildLibraryPackage({
        draft,
        baseline: baseline.rows,
        included,
        ...(applySettings ? { campaign: campaignDraft } : {}),
        selectedSourceIds: sourceIds,
      });
      const yaml = rawDraft ?? generated.yaml;
      if (!yaml) throw new Error(generated.error ?? 'Complete the package first.');
      const parsed = parseLibraryYaml(yaml);
      onReview({
        yaml,
        mode,
        sourceKeys: parsed.scope?.sourceKeys ?? null,
        applyCampaignSettings: appliesSettings,
        excludeSections: SECTIONS.filter((key) => key !== 'sources' && !included.has(key)),
        expected: libraryImportExpectation({
          current: baseline.rows,
          revisions: baseline.revisions,
          sections: reviewedSections,
          scopeSourceIds,
          campaign: baseline.campaign,
          campaignKeys: appliesSettings ? Object.keys(campaignDraft) : [],
        }),
      });
      setError(null);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Could not review package');
    }
  }

  return (
    <section className="min-w-0" aria-label="Library package editor">
      <div className="flex min-w-0 flex-col gap-5">
        <fieldset disabled={pending} className="fieldset min-w-0 space-y-4">
          <fieldset disabled={rawError !== null} className="fieldset min-w-0 space-y-4">
            <LibraryImportOptions
              mode={mode}
              onModeChange={setMode}
              sources={sourcebooks.map((book) => ({ ...book, key: book.id }))}
              selectedSources={sourceIds}
              onSourcesChange={(next) => {
                setSourceIds(next);
                setRawDraft(null);
              }}
              allLabel="Entire library"
              applySettings={applySettings}
              onApplySettingsChange={(next) => {
                setApplySettings(next);
                setRawDraft(null);
              }}
            >
              <StructuredFields
                schema={campaignSchema}
                value={campaignDraft}
                label="Campaign settings"
                onChange={(next) => {
                  setCampaignDraft(next as CampaignDraft);
                  setRawDraft(null);
                }}
              />
            </LibraryImportOptions>
            <fieldset className="fieldset min-w-0">
              <legend className="fieldset-legend">Categories</legend>
              <ul className="grid min-w-0 gap-2 sm:grid-cols-2 lg:grid-cols-3">
                {SECTIONS.map((key) => {
                  const active = section === key;
                  const isIncluded = key === 'sources' || included.has(key);
                  return (
                    <li
                      key={key}
                      className={`flex min-w-0 items-center gap-2 rounded-box border py-1 pr-2 pl-1 ${
                        active ? 'border-primary bg-base-200' : 'border-base-300'
                      }`}
                    >
                      <button
                        type="button"
                        className="btn btn-ghost btn-sm min-w-0 flex-1 justify-between"
                        aria-pressed={active}
                        onClick={() => {
                          setSection(key);
                          setVisitedCategories((previous) => new Set([...previous, key]));
                        }}
                      >
                        <span
                          className={`min-w-0 truncate ${isIncluded ? '' : 'text-base-content/50'}`}
                        >
                          {labels[key]}
                        </span>{' '}
                        <span className="num text-dim">{draft[key].length}</span>
                      </button>
                      {key === 'sources' ? (
                        <span className="shrink-0 text-xs text-base-content/60">
                          Always included
                        </span>
                      ) : (
                        <label className="flex shrink-0 cursor-pointer items-center gap-1 text-xs">
                          <input
                            type="checkbox"
                            className="toggle toggle-xs"
                            aria-label={`Include ${labels[key]}`}
                            checked={included.has(key)}
                            onChange={(event) => {
                              setIncluded((previous) => {
                                const next = new Set(previous);
                                if (event.target.checked) next.add(key);
                                else next.delete(key);
                                return next;
                              });
                              setRawDraft(null);
                            }}
                          />
                          Include
                        </label>
                      )}
                    </li>
                  );
                })}
              </ul>
              <p className="text-sm text-base-content/60">
                Excluded categories keep their current entries.
              </p>
            </fieldset>
            {section !== 'sources' && !included.has(section) && (
              <p className="text-sm text-base-content/70">
                {labels[section]} are not in this package. Include them to edit.
              </p>
            )}
            <SourcebooksContext.Provider value={sourcebooks}>
              {section === 'sources' && (
                <p className="text-sm text-base-content/70">
                  Changing a publication’s title, abbreviation or edition imports a different
                  sourcebook. Use the Sources editor to rename the existing book.
                </p>
              )}
              <LibraryAuthoringContext.Provider value={authoring}>
                {SECTIONS.filter((key) => visitedCategories.has(key)).map((category) => (
                  <div
                    key={category}
                    className="space-y-3"
                    hidden={
                      section !== category || (!included.has(category) && category !== 'sources')
                    }
                  >
                    {draft[category].map((row) => (
                      <div key={row.id} className="rounded-box border border-base-300 p-3">
                        <div className="flex min-w-0 flex-wrap items-center justify-between gap-2">
                          <button
                            type="button"
                            className="btn btn-ghost btn-sm h-auto min-h-8 max-w-full break-words text-left"
                            aria-expanded={openId === row.id}
                            onClick={() => {
                              setOpenId(openId === row.id ? null : row.id);
                              setVisitedEntries((previous) => new Set([...previous, row.id]));
                            }}
                          >
                            {String(row.name || `New ${libraryEditorNouns[category]}`)}
                          </button>
                          <button
                            type="button"
                            className="btn btn-ghost btn-xs"
                            aria-label={`Remove ${String(row.name || libraryEditorNouns[category])} from package`}
                            onClick={() => {
                              changeDraft({
                                ...draft,
                                [category]: draft[category].filter((entry) => entry.id !== row.id),
                              });
                              setInvalidEntries((previous) => {
                                const next = new Set(previous);
                                next.delete(row.id);
                                return next;
                              });
                              setVisitedEntries((previous) => {
                                const next = new Set(previous);
                                next.delete(row.id);
                                return next;
                              });
                              if (openId === row.id) setOpenId(null);
                            }}
                          >
                            Remove
                          </button>
                        </div>
                        {visitedEntries.has(row.id) && (
                          <div hidden={openId !== row.id} className="mt-3 min-w-0">
                            <LibraryEntryFields
                              key={editorRevision}
                              section={category}
                              value={packageEntryBody(category, row)}
                              currentId={row.id}
                              onValidityChange={(valid) =>
                                setInvalidEntries((previous) => {
                                  if (previous.has(row.id) === !valid) return previous;
                                  const next = new Set(previous);
                                  if (valid) next.delete(row.id);
                                  else next.add(row.id);
                                  return next;
                                })
                              }
                              onChange={(next) =>
                                changeDraft({
                                  ...draft,
                                  [category]: draft[category].map((entry) =>
                                    entry.id === row.id ? { ...next, id: row.id } : entry,
                                  ),
                                })
                              }
                            />
                          </div>
                        )}
                      </div>
                    ))}
                    <button
                      type="button"
                      className="btn btn-sm"
                      onClick={() => {
                        const id = newClientId();
                        const row = {
                          ...(seedSchema(libraryEditorSchemas[category]) as Record<
                            string,
                            unknown
                          >),
                          id,
                          ...(category !== 'sources' && sourceIds?.length === 1
                            ? { sourceId: sourceIds[0] }
                            : {}),
                        };
                        changeDraft({ ...draft, [category]: [...draft[category], row] });
                        setVisitedEntries((previous) => new Set([...previous, id]));
                        setOpenId(id);
                      }}
                    >
                      Add {libraryEditorNouns[category]} to package
                    </button>
                  </div>
                ))}
              </LibraryAuthoringContext.Provider>
            </SourcebooksContext.Provider>
            {mode === 'replace' && (
              <p className="text-sm text-warning">
                Removing an entry here removes it from the selected library scope when you apply
                this package.
              </p>
            )}
          </fieldset>
          <details className="min-w-0 text-sm">
            <summary className="cursor-pointer text-base-content/60">Raw YAML</summary>
            <label className="form-control mt-3 min-w-0">
              Package YAML
              <textarea
                className="textarea w-full min-w-0 font-mono text-xs"
                rows={16}
                spellCheck={false}
                readOnly={invalidEntries.size > 0}
                value={rawDraft ?? generated.yaml}
                onChange={(event) => readRaw(event.target.value)}
              />
            </label>
            {invalidEntries.size > 0 && (
              <p className="mt-2 break-words text-sm text-warning">
                Correct invalid fields before editing YAML: {invalidEntryLabels.join('; ')}.
              </p>
            )}
            {rawError && (
              <p role="alert" className="mt-2 break-words text-error">
                {rawError} Correct the YAML to continue editing the package.
              </p>
            )}
          </details>
          {drift.length > 0 && (
            <div role="alert" className="alert alert-warning flex min-w-0 flex-wrap items-center">
              <p className="min-w-0 flex-1 break-words">
                The library changed after this package was opened: {describeImportConflicts(drift)}.
              </p>
              <button
                type="button"
                className="btn btn-sm shrink-0"
                disabled={rawError !== null || invalidEntries.size > 0}
                onClick={updateFromLibrary}
              >
                Update package
              </button>
            </div>
          )}
          {drift.length === 0 && overridden.length > 0 && (
            <p className="break-words text-sm text-warning">
              This package replaces changes made after it was opened:{' '}
              {describeImportConflicts(overridden)}.
            </p>
          )}
          {(error || validationMessage) && (
            <p role="alert" className="break-words text-error">
              {error ?? validationMessage}
            </p>
          )}
          <div className="flex flex-wrap justify-end gap-2">
            <button type="button" className="btn btn-ghost btn-sm" onClick={onCancel}>
              Cancel package
            </button>
            <button
              type="button"
              className="btn btn-primary btn-sm"
              disabled={
                rawError !== null || drift.length > 0 || (!!generated.error && rawDraft === null)
              }
              onClick={review}
            >
              Review package
            </button>
          </div>
        </fieldset>
      </div>
    </section>
  );
}
