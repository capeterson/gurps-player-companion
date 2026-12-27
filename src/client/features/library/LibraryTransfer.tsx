/**
 * Import and export of a campaign's library as YAML. The import is a
 * server-side bulk upsert or prune, so it stays an online REST call followed
 * by a cursor pull; everything else about the library is local-first.
 */
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useLiveQuery } from 'dexie-react-hooks';
import { useEffect, useMemo, useRef, useState } from 'react';
import {
  type LibraryGraph,
  mergeLibraryGraph,
  validateLibraryGraph,
} from '../../../shared/domain/libraryGraph.ts';
import { canAdoptLibraryEntry } from '../../../shared/domain/libraryIdentity.ts';
import {
  type ImportResult,
  type LibraryImportExpectation,
  type LibrarySectionKey,
  type LibraryYamlDoc,
  libraryImportConflictBody,
} from '../../../shared/schemas/campaignLibrary.ts';
import {
  importSourceReferences,
  previewSourceBooks,
} from '../../../shared/yaml/sourceReferences.ts';
import { ConfirmDialog } from '../../components/ui/ConfirmDialog.tsx';
import { getLocalDb } from '../../db/dexie.ts';
import { ApiError, api, apiFetch } from '../../lib/api.ts';
import { readActiveUser } from '../../sync/activeUser.ts';
import { journalCampaignMutation } from '../../sync/onlineMutationLog.ts';
import { getSyncOrchestrator } from '../../sync/orchestrator.ts';
import {
  type LibraryImportMode,
  LibraryImportOptions,
  SourcebookSelection,
} from './LibraryImportOptions.tsx';
import {
  type EditionReview,
  REVIEW_SECTIONS,
  type SectionReview,
  type SettingReview,
  describeImportConflicts,
  libraryImportExpectation,
  reviewCampaignSettings,
  reviewEditionDecisions,
  reviewLibraryImport,
} from './libraryImportReview.ts';
import { useLocalLibrary } from './useLocalLibrary.ts';

/** Everything a confirmed import sends; captured at review so later control changes cannot alter it. */
interface ImportSnapshot {
  campaignId: string;
  yaml: string;
  mode: 'merge' | 'replace';
  sourceKeys: string[] | null;
  applyCampaignSettings: boolean;
  expected: LibraryImportExpectation;
}

const IMPORT_NAMES_SHOWN = 8;

/** The entries behind a count, so a reviewer sees what a Replace would remove or change. */
function ImportNames({ label, names }: { label: string; names: readonly string[] }) {
  if (names.length === 0) return null;
  const more = names.length - IMPORT_NAMES_SHOWN;
  return (
    <span className="block min-w-0 break-words text-sm opacity-80">
      {label}: {names.slice(0, IMPORT_NAMES_SHOWN).join(', ')}
      {more > 0 && ` and ${more} more`}
    </span>
  );
}

export function LibraryTransfer({ campaignId }: { campaignId: string }) {
  const qc = useQueryClient();
  // Campaign rows are synced read-only, so the owner check works offline too.
  const campaigns = useLiveQuery(() => getLocalDb().campaigns.toArray(), []);
  const currentCampaignId = useRef(campaignId);
  currentCampaignId.current = campaignId;
  const currentCampaign = useMemo(
    () => campaigns?.find((c) => c.id === campaignId) ?? null,
    [campaigns, campaignId],
  );
  const isOwner =
    currentCampaign !== null &&
    (currentCampaign.viewerRole === 'owner' || currentCampaign.ownerId === readActiveUser());
  const localLibrary = useLocalLibrary(campaignId);
  const [importMode, setImportMode] = useState<LibraryImportMode>('merge');
  const [applyCampaignSettings, setApplyCampaignSettings] = useState(false);
  const [fileCandidate, setFileCandidate] = useState<{
    yaml: string;
    fileName: string;
    doc: LibraryYamlDoc;
  } | null>(null);
  const [selectedImportKeys, setSelectedImportKeys] = useState<string[] | null>(null);
  const [selectedExportIds, setSelectedExportIds] = useState<string[] | null>(null);
  const [importError, setImportError] = useState<string | null>(null);
  const [importMessage, setImportMessage] = useState<string | null>(null);
  const [exportError, setExportError] = useState<string | null>(null);
  const [pendingImport, setPendingImport] = useState<
    | (ImportSnapshot & {
        fileName: string;
        sections: SectionReview[];
        blocked: number;
        editionDecisions: EditionReview[];
        settings: SettingReview[];
      })
    | null
  >(null);

  useEffect(() => {
    setPendingImport((current) => (current?.campaignId === campaignId ? current : null));
  }, [campaignId]);

  const importMutation = useMutation({
    mutationFn: (snap: ImportSnapshot) => {
      const body = {
        yaml: snap.yaml,
        mode: snap.mode,
        ...(snap.sourceKeys ? { sourceKeys: snap.sourceKeys } : {}),
        applyCampaignSettings: snap.applyCampaignSettings,
        expected: snap.expected,
      };
      return journalCampaignMutation(
        {
          entityId: snap.campaignId,
          command: 'patch',
          method: 'POST',
          path: `/campaigns/${snap.campaignId}/library/import`,
          body,
          source: 'Library import',
          humanName: 'library imported',
          before: { name: campaigns?.find((c) => c.id === snap.campaignId)?.name },
        },
        () =>
          api<ImportResult>(`/campaigns/${snap.campaignId}/library/import`, {
            method: 'POST',
            body,
          }),
      );
    },
    onSuccess: (result) => {
      setPendingImport(null);
      setImportError(null);
      setImportMessage(formatImportResult(result));
      // The import is a server-side bulk write; pull its rows (and any
      // applied campaign settings) into Dexie right away.
      void getSyncOrchestrator().triggerCursorPull();
      if (result.campaignSettingsApplied) {
        qc.invalidateQueries({ queryKey: ['campaigns'] });
      }
    },
    onError: (err) => {
      setImportMessage(null);
      const conflict =
        err instanceof ApiError ? libraryImportConflictBody.safeParse(err.body) : null;
      if (conflict?.success) {
        // The reviewed preview no longer describes what would be applied. Pull
        // the newer rows so the file can be reviewed again.
        setPendingImport(null);
        setImportError(
          `The library changed after this import was reviewed: ${describeImportConflicts(
            conflict.data.conflicts,
          )}. Review it again.`,
        );
        void getSyncOrchestrator().triggerCursorPull();
        return;
      }
      setImportError(err instanceof ApiError ? err.message : 'Import failed');
    },
  });

  async function onFileSelected(file: File) {
    const selectedCampaignId = campaignId;
    if (!selectedCampaignId) return;
    setFileCandidate(null);
    setPendingImport(null);
    if (file.size > 20 * 1024 * 1024) {
      setImportError('YAML payload is larger than 20 MB');
      return;
    }
    try {
      const yaml = await file.text();
      // Loaded on demand: the YAML parser is only needed for an import.
      const { parseLibraryYaml } = await import('../../../shared/yaml/library.ts');
      if (selectedCampaignId !== currentCampaignId.current) return;
      const parsed = parseLibraryYaml(yaml);
      setFileCandidate({ yaml, fileName: file.name, doc: parsed });
      setSelectedImportKeys(parsed.scope?.sourceKeys ?? null);
      setPendingImport(null);
      setImportError(null);
      setImportMessage(null);
    } catch (error) {
      setFileCandidate(null);
      setPendingImport(null);
      setImportError(error instanceof Error ? error.message : 'Could not read YAML file');
    }
  }

  async function prepareImport() {
    if (!fileCandidate || !campaignId) return;
    try {
      const { sourceScopedLibrary } = await import('../../../shared/yaml/library.ts');
      const { yaml, fileName, doc: parsed } = fileCandidate;
      const sourceKeys = parsed.scope?.sourceKeys ?? selectedImportKeys;
      const portableIncoming: Partial<LibraryYamlDoc['library']> = sourceKeys
        ? sourceScopedLibrary(parsed.library, sourceKeys)
        : parsed.library;
      if (!localLibrary)
        throw new Error('Wait for the current library before validating an import');
      const incoming = importSourceReferences(
        portableIncoming,
        previewSourceBooks(portableIncoming.sources, localLibrary.sources),
      ) as LibraryGraph;
      const scopedIds = sourceKeys
        ? (incoming.sources ?? []).map((source) => source.id as string)
        : undefined;
      const applySettings = !sourceKeys && applyCampaignSettings;
      validateLibraryGraph(mergeLibraryGraph(localLibrary, incoming, importMode, scopedIds));
      const blocked = Object.values(incoming)
        .flat()
        .filter((entry) => entry != null && !canAdoptLibraryEntry(entry)).length;
      const scopeSourceIds = scopedIds && new Set(scopedIds);
      const campaignBlock = applySettings ? parsed.campaign : undefined;
      const campaignKeys = Object.keys(campaignBlock ?? {}).filter((key) => key !== 'name');
      setImportError(null);
      setImportMessage(null);
      setPendingImport({
        campaignId,
        fileName,
        yaml,
        sourceKeys,
        mode: importMode,
        applyCampaignSettings: applySettings,
        // Changes newer than the library shown in this review are refused.
        expected: libraryImportExpectation({
          current: localLibrary,
          sections: REVIEW_SECTIONS.filter((section) => incoming[section] !== undefined),
          scopeSourceIds,
          campaign: currentCampaign as Record<string, unknown> | null,
          campaignKeys,
        }),
        sections: reviewLibraryImport({
          current: localLibrary,
          incoming,
          mode: importMode,
          scopeSourceIds,
        }),
        blocked,
        editionDecisions: reviewEditionDecisions(localLibrary, incoming),
        settings: reviewCampaignSettings(
          campaignBlock,
          currentCampaign as Record<string, unknown> | null,
        ),
      });
    } catch (error) {
      setPendingImport(null);
      setImportError(error instanceof Error ? error.message : 'Could not read YAML file');
    }
  }

  function downloadExport() {
    if (!campaignId) return;
    setExportError(null);
    // Route through `apiFetch` so the export inherits the shared
    // refresh-on-401 retry; a raw `fetch` would 401 the first time
    // after the 15-minute access-token TTL expires.  An anchor-click
    // download would also drop the Authorization header, so we still
    // need to pull the bytes via fetch and synthesize a blob URL.
    void (async () => {
      try {
        const query = selectedExportIds?.length
          ? `?sourceIds=${encodeURIComponent(JSON.stringify(selectedExportIds))}`
          : '';
        const res = await apiFetch(`/campaigns/${campaignId}/library/export${query}`);
        if (!res.ok) {
          setExportError(`Export failed: HTTP ${res.status}`);
          return;
        }
        const blob = await res.blob();
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = `${slugify(currentCampaign?.name ?? 'library')}-${selectedExportIds ? 'sourcebooks' : 'library'}.yaml`;
        document.body.appendChild(a);
        a.click();
        a.remove();
        URL.revokeObjectURL(url);
      } catch (err) {
        setExportError(err instanceof Error ? err.message : 'Export failed');
      }
    })();
  }

  return (
    <div className="mx-auto max-w-5xl space-y-6">
      <header>
        <h2 className="font-display text-2xl font-semibold">Import &amp; export</h2>
      </header>
      <section className="card card-border bg-base-100">
        <div className="card-body gap-4">
          <h3 className="card-title">Export YAML</h3>
          <SourcebookSelection
            sources={(localLibrary?.sources ?? []).map((source) => ({ ...source, key: source.id }))}
            selected={selectedExportIds}
            onChange={setSelectedExportIds}
            allLabel="Entire library"
          />
          {selectedExportIds !== null && (
            <p className="text-sm text-base-content/60">
              Entries without a sourcebook are excluded from this export.
            </p>
          )}
          {exportError && (
            <p role="alert" className="alert alert-error">
              {exportError}
            </p>
          )}
          <div className="card-actions justify-end">
            <button
              className="btn btn-sm"
              type="button"
              disabled={
                !campaignId || (selectedExportIds !== null && selectedExportIds.length === 0)
              }
              onClick={downloadExport}
            >
              Export YAML
            </button>
          </div>
        </div>
      </section>
      {isOwner && (
        <section className="card card-border bg-base-100">
          <div className="card-body min-w-0 gap-4">
            <h3 className="card-title">Import YAML</h3>
            <div className="flex min-w-0 flex-wrap items-end gap-3">
              <label className="form-control min-w-0 flex-1">
                <span className="label-text">YAML file</span>
                <input
                  type="file"
                  className="file-input file-input-sm w-full"
                  accept=".yaml,.yml,text/yaml,application/yaml,text/plain"
                  disabled={importMutation.isPending}
                  onChange={(e) => {
                    const file = e.target.files?.[0];
                    if (file) void onFileSelected(file);
                    e.target.value = '';
                  }}
                />
              </label>
            </div>
            {fileCandidate && (
              <>
                <p className="min-w-0 text-sm [overflow-wrap:anywhere]">
                  Selected: {fileCandidate.fileName}
                </p>
                <LibraryImportOptions
                  mode={importMode}
                  onModeChange={setImportMode}
                  sources={fileCandidate.doc.library.sources ?? []}
                  selectedSources={selectedImportKeys}
                  onSourcesChange={setSelectedImportKeys}
                  allLabel="Entire file"
                  scopeLocked={!!fileCandidate.doc.scope}
                  applySettings={applyCampaignSettings}
                  onApplySettingsChange={setApplyCampaignSettings}
                />
                <div className="card-actions justify-end">
                  <button
                    className="btn btn-sm"
                    type="button"
                    disabled={
                      importMutation.isPending ||
                      (selectedImportKeys !== null && selectedImportKeys.length === 0)
                    }
                    onClick={() => void prepareImport()}
                  >
                    Review import
                  </button>
                </div>
              </>
            )}
            {importError && (
              <p role="alert" className="alert alert-error">
                {importError}
              </p>
            )}
            {importMessage && <output className="alert alert-success">{importMessage}</output>}
          </div>
        </section>
      )}
      <ConfirmDialog
        open={pendingImport !== null}
        compact
        title={`Import ${pendingImport?.fileName ?? 'YAML'}?`}
        confirmLabel={
          pendingImport?.mode === 'replace' ? 'Replace selected scope' : 'Merge library'
        }
        tone={pendingImport?.mode === 'replace' ? 'error' : 'primary'}
        pending={importMutation.isPending}
        pendingLabel="Importing…"
        onCancel={() => setPendingImport(null)}
        onConfirm={() => {
          if (!pendingImport || pendingImport.campaignId !== campaignId || importMutation.isPending)
            return;
          importMutation.mutate({
            campaignId: pendingImport.campaignId,
            yaml: pendingImport.yaml,
            mode: pendingImport.mode,
            sourceKeys: pendingImport.sourceKeys,
            applyCampaignSettings: pendingImport.applyCampaignSettings,
            expected: pendingImport.expected,
          });
        }}
      >
        <p>
          {pendingImport?.sourceKeys
            ? `Selected sourcebooks: ${pendingImport.sourceKeys.join(', ')}. Other sourcebooks remain unchanged.`
            : 'The entire file will be imported.'}
        </p>
        <ul className="mt-2 space-y-1" aria-label="Import preview">
          {pendingImport?.sections.map((review) => (
            <li key={review.section} className="min-w-0 break-words">
              {review.label}: {review.incoming} in file
              {review.removed?.length ? ` · ${review.removed.length} to remove` : null}
              <ImportNames label="Adds" names={review.added} />
              <ImportNames label="Changes" names={review.changed} />
              <ImportNames label="Removes" names={review.removed ?? []} />
            </li>
          ))}
        </ul>
        {pendingImport?.settings.length ? (
          <ul className="mt-2 space-y-1" aria-label="Campaign settings">
            {pendingImport.settings.map((setting) => (
              <li key={setting.key} className="min-w-0 break-words">
                {setting.label}
                {setting.before !== null && setting.after !== null
                  ? `: ${setting.before} → ${setting.after}`
                  : ' changes'}
              </li>
            ))}
          </ul>
        ) : null}
        {pendingImport?.blocked ? (
          <p>
            {pendingImport.blocked} incomplete or reference{' '}
            {pendingImport.blocked === 1 ? 'entry cannot' : 'entries cannot'} be added to
            characters.
          </p>
        ) : null}
        {pendingImport?.editionDecisions.length ? (
          <p>
            {pendingImport.editionDecisions.length} edition{' '}
            {pendingImport.editionDecisions.length === 1 ? 'decision' : 'decisions'} will be
            applied.
          </p>
        ) : null}
        {pendingImport?.editionDecisions.length ? (
          <ul className="space-y-1" aria-label="Edition decisions">
            {pendingImport.editionDecisions.map((decision) => (
              <li key={`${decision.label}:${decision.name}`} className="min-w-0 break-words">
                {decision.label}: {decision.name} —{' '}
                {decision.decision === 'update_edition'
                  ? 'updates the existing edition'
                  : 'adds a separate edition'}
              </li>
            ))}
          </ul>
        ) : null}
        {importError && (
          <p role="alert" className="alert alert-error mt-2">
            {importError}
          </p>
        )}
      </ConfirmDialog>
    </div>
  );
}

function formatImportResult(r: ImportResult): string {
  const totals = (label: LibrarySectionKey) => {
    const s = r[label] ?? { created: 0, updated: 0, deleted: 0 };
    return `${label}: +${s.created} · ~${s.updated} · −${s.deleted}`;
  };
  const blockedNote = r.incomplete
    ? `; ${r.incomplete} incomplete/reference ${r.incomplete === 1 ? 'entry' : 'entries'} blocked from adoption`
    : '';
  const settingsNote = r.campaignSettingsApplied ? '; campaign settings applied' : '';
  return `Imported in ${r.mode} mode — ${totals('races')}, ${totals('traits')}, ${totals('skills')}, ${totals('spells')}, ${totals('items')}, ${totals('languages')}, ${totals('techniques')}, ${totals('maneuvers')}, ${totals('styles')}, ${totals('enchantments')}, ${totals('sources')}, ${totals('modifiers')}, ${totals('buildTemplates')}${settingsNote}${blockedNote}`;
}

function slugify(name: string): string {
  return (
    name
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 60) || 'library'
  );
}
