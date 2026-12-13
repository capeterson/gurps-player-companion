import type { ReactNode } from 'react';
import { canonicalLibraryKey } from '../../../shared/domain/libraryIdentity.ts';

export type LibraryImportMode = 'merge' | 'replace';

/** Entire-scope or per-sourcebook choice shared by export, file import and packages. */
export function SourcebookSelection({
  sources,
  selected,
  onChange,
  allLabel,
  locked = false,
}: {
  sources: readonly { key: string; name: string; abbreviation: string }[];
  selected: string[] | null;
  onChange: (keys: string[] | null) => void;
  allLabel: string;
  locked?: boolean;
}) {
  return (
    <fieldset className="fieldset">
      <legend className="font-medium">Scope</legend>
      {!locked && (
        <label className="flex items-center gap-2">
          <input
            className="checkbox checkbox-sm"
            type="checkbox"
            checked={selected === null}
            onChange={() => onChange(null)}
          />
          {allLabel}
        </label>
      )}
      {sources.length === 0 && <p className="text-sm text-base-content/60">No sourcebooks.</p>}
      <div className="grid gap-2 sm:grid-cols-2">
        {sources.map((source) => (
          <label key={source.key} className="flex min-w-0 items-start gap-2">
            <input
              className="checkbox checkbox-sm shrink-0"
              type="checkbox"
              disabled={locked}
              checked={
                selected?.some(
                  (key) => canonicalLibraryKey(key) === canonicalLibraryKey(source.key),
                ) ?? false
              }
              onChange={(e) =>
                onChange(
                  e.target.checked
                    ? [...(selected ?? []), source.key]
                    : (selected ?? []).filter(
                        (key) => canonicalLibraryKey(key) !== canonicalLibraryKey(source.key),
                      ),
                )
              }
            />
            <span className="min-w-0 [overflow-wrap:anywhere]">
              {source.abbreviation}: {source.name}
            </span>
          </label>
        ))}
      </div>
    </fieldset>
  );
}

/**
 * The one import configuration (mode, sourcebook scope, campaign settings)
 * used by both a YAML file and a library package before the shared review.
 */
export function LibraryImportOptions({
  mode,
  onModeChange,
  sources,
  selectedSources,
  onSourcesChange,
  allLabel,
  scopeLocked = false,
  applySettings,
  onApplySettingsChange,
  children,
}: {
  mode: LibraryImportMode;
  onModeChange: (mode: LibraryImportMode) => void;
  sources: readonly { key: string; name: string; abbreviation: string }[];
  selectedSources: string[] | null;
  onSourcesChange: (keys: string[] | null) => void;
  allLabel: string;
  scopeLocked?: boolean;
  applySettings: boolean;
  onApplySettingsChange: (apply: boolean) => void;
  /** Editable campaign settings, shown while they are applied. */
  children?: ReactNode;
}) {
  return (
    <div className="grid min-w-0 gap-4">
      <label className="form-control min-w-0 text-sm">
        <span className="label-text">Mode</span>
        <select
          className="select select-sm w-full"
          value={mode}
          onChange={(event) => onModeChange(event.target.value as LibraryImportMode)}
        >
          <option value="merge">Merge — add or update</option>
          <option value="replace">Replace — also remove entries missing from the scope</option>
        </select>
      </label>
      <SourcebookSelection
        sources={sources}
        selected={selectedSources}
        onChange={onSourcesChange}
        allLabel={allLabel}
        locked={scopeLocked}
      />
      {selectedSources !== null ? (
        <p className="text-sm text-base-content/60">
          Entries outside the selected sourcebooks and campaign settings stay unchanged.
        </p>
      ) : (
        <>
          <label className="flex items-center gap-2 text-sm">
            <input
              type="checkbox"
              className="checkbox checkbox-sm"
              checked={applySettings}
              onChange={(event) => onApplySettingsChange(event.target.checked)}
            />
            Apply campaign settings
          </label>
          {applySettings && children}
        </>
      )}
    </div>
  );
}
