import { type ReactNode, createContext, useContext, useMemo, useRef, useState } from 'react';
import { parse, stringify } from 'yaml';
import { withLegacyModifiers } from '../../../shared/domain/skillProcedures.ts';
import type { SituationalModifier } from '../../../shared/schemas/skill.ts';
import {
  exportSourceReferences,
  importSourceReferences,
} from '../../../shared/yaml/sourceReferences.ts';
import type { LocalLibrarySource } from '../../db/dexie.ts';
import {
  DraftConflictReview,
  DraftStatus,
  draftAccentClass,
  useDiscardDraftConfirmation,
} from '../../drafts/DraftUi.tsx';
import type { DraftScope } from '../../drafts/draftStore.ts';
import { type DraftValues, draftValuesEqual } from '../../drafts/draftValues.ts';
import { useWorkingDraft } from '../../drafts/useWorkingDraft.ts';
import { LibraryAdvancedFields } from './LibraryAdvancedFields.tsx';
import { LibraryEntryFields } from './LibraryEntryFields.tsx';
import { SourcebooksContext } from './SourcebooksContext.tsx';
import { editorLabel, objectShape, seedSchema } from './editorSchema.ts';
import {
  type LibraryEditorSection,
  libraryEditorNouns,
  libraryEditorSchemas,
} from './libraryEditorSchemas.ts';
import { libraryFormError } from './libraryFormErrors.ts';

export interface LibraryEntryEditorProps<T> {
  section: LibraryEditorSection;
  initial?: Record<string, unknown> | undefined;
  isPending: boolean;
  error?: string | null | undefined;
  onSubmit: (body: T) => void | Promise<void>;
  onCancel: () => void;
}

/** A complete form's explicit removal must not become an omitted PATCH that keeps old data. */
export function entrySaveBody(
  section: LibraryEditorSection,
  draft: Record<string, unknown>,
  initial?: Record<string, unknown>,
) {
  const body = { ...draft };
  const metadataDefaults: Record<string, unknown> = {
    status: 'complete',
    role: 'definition',
    preferredEdition: false,
    restricted: false,
  };
  if (!initial) return body;
  for (const [key, child] of Object.entries(objectShape(libraryEditorSchemas[section]))) {
    if (initial[key] === undefined || body[key] !== undefined || key === 'key') continue;
    if (child.isNullable()) body[key] = null;
    else if (Object.hasOwn(metadataDefaults, key)) body[key] = metadataDefaults[key];
    else if (section === 'skills' && key === 'techLevelPolicy')
      body[key] =
        body.techLevel == null
          ? { kind: 'not_applicable' }
          : { kind: 'fixed', techLevel: body.techLevel };
    else if (section === 'skills' && key === 'specializationPolicy')
      body[key] = body.defaultSpecialization ? { kind: 'optional_freeform' } : { kind: 'none' };
    else if (section === 'skills' && key === 'procedures')
      body[key] = withLegacyModifiers(
        undefined,
        (body.situationalModifiers ?? []) as SituationalModifier[],
      );
  }
  return body;
}

/**
 * The campaign whose library forms keep durable working drafts. Without it
 * (an embedded form such as a sheet's custom effect) the editor holds its
 * draft in component state only.
 */
export const LibraryEntryDraftContext = createContext<string | null>(null);

/** Draft family for one library section, e.g. `library.active_effects`. */
export function libraryDraftKind(section: string): string {
  return `library.${section.replace(/[A-Z]/g, (letter) => `_${letter.toLowerCase()}`)}`;
}

/** Edit draft for `entityId`, or the section's single creation draft. */
export function libraryDraftScope(
  campaignId: string,
  section: string,
  entityId: string | null,
): DraftScope {
  return {
    campaignId,
    characterId: null,
    kind: libraryDraftKind(section),
    target: entityId ? { entityId } : { creationKey: 'new' },
  };
}

/**
 * Raw YAML text kept with the draft while it is being typed, so unreadable or
 * partially typed YAML survives closing and reloading. Never saved.
 */
const RAW_YAML = '$rawYaml';

type RawParse =
  | { readonly ok: true; readonly value: Record<string, unknown> }
  | { readonly ok: false; readonly error: string };

function parseRawYaml(
  text: string,
  books: readonly LocalLibrarySource[],
  shape: Record<string, unknown>,
): RawParse {
  try {
    const value: unknown = parse(text);
    if (!value || typeof value !== 'object' || Array.isArray(value))
      throw new Error('Enter one library definition.');
    const mapped = importSourceReferences(value as Record<string, unknown>, books) as Record<
      string,
      unknown
    >;
    // Keep incomplete but structurally readable drafts editable through the form.
    const unknownFields = Object.keys(mapped).filter((key) => !(key in shape));
    if (unknownFields.length) throw new Error(`Unknown fields: ${unknownFields.join(', ')}`);
    return { ok: true, value: mapped };
  } catch (cause) {
    return { ok: false, error: libraryFormError(cause) };
  }
}

/** The entry fields of the working values: no raw text, no removed fields. */
function entryOf(values: DraftValues): Record<string, unknown> {
  return Object.fromEntries(
    Object.entries(values).filter(([key, value]) => key !== RAW_YAML && value !== undefined),
  );
}

/** Top-level fields that differ; a removed field becomes `undefined`. */
function entryPatch(previous: Record<string, unknown>, next: Record<string, unknown>) {
  const patch: DraftValues = {};
  for (const key of new Set([...Object.keys(previous), ...Object.keys(next)])) {
    if (key !== RAW_YAML && !draftValuesEqual(previous[key], next[key])) patch[key] = next[key];
  }
  return patch;
}

function formatConflictValue(_field: string, value: unknown): ReactNode {
  if (value === undefined || value === null || value === '') return <em>Empty</em>;
  if (typeof value !== 'object') return String(value);
  return <pre className="text-xs whitespace-pre-wrap">{stringify(value)}</pre>;
}

/**
 * One complete form draft: changing view never reconstructs or drops hidden
 * fields. Inside a campaign library the draft is durable: it survives closing,
 * sibling edits, filters, navigation and reload until saved or discarded.
 */
export function LibraryEntryEditor<T>({
  section,
  initial,
  isPending,
  error,
  onSubmit,
  onCancel,
}: LibraryEntryEditorProps<T>) {
  const schema = libraryEditorSchemas[section];
  const shape = useMemo(() => objectShape(schema), [schema]);
  const noun = libraryEditorNouns[section];
  const form = useRef<HTMLFieldSetElement>(null);
  const books = useContext(SourcebooksContext);
  const draftCampaign = useContext(LibraryEntryDraftContext);
  const entityId = typeof initial?.id === 'string' ? initial.id : null;
  const editing = Boolean(initial);

  // The saved entry (creation: the schema's defaults) the draft is compared with.
  const saved = useMemo(
    () =>
      initial
        ? Object.fromEntries(
            Object.keys(shape)
              .filter((key) => key in initial)
              .map((key) => [key, initial[key]]),
          )
        : (seedSchema(schema) as Record<string, unknown>),
    [initial, schema, shape],
  );
  const scope = useMemo(
    () => (draftCampaign ? libraryDraftScope(draftCampaign, section, entityId) : null),
    [draftCampaign, section, entityId],
  );
  const label =
    editing && typeof initial?.name === 'string' && initial.name ? initial.name : `new ${noun}`;
  const working = useWorkingDraft<DraftValues>({ scope, latest: saved, label });

  // Embedded forms without a campaign library keep their draft in state.
  const [localChanges, setLocalChanges] = useState<DraftValues>({});
  const localValues = useMemo(() => ({ ...saved, ...localChanges }), [saved, localChanges]);
  const durable = scope !== null;
  const values = durable ? working.values : localValues;
  const setValues = (patch: DraftValues) =>
    durable ? working.setValues(patch) : setLocalChanges((old) => ({ ...old, ...patch }));

  const draft = useMemo(() => entryOf(values ?? {}), [values]);
  const raw = typeof values?.[RAW_YAML] === 'string' ? (values[RAW_YAML] as string) : null;
  const rawParse = useMemo(
    () => (raw === null ? null : parseRawYaml(raw, books, shape)),
    [raw, books, shape],
  );
  const rawError = rawParse && !rawParse.ok ? rawParse.error : null;

  const [formError, setFormError] = useState<string | null>(null);
  const [childrenValid, setChildrenValid] = useState(true);
  const [saving, setSaving] = useState(false);
  const submitting = useRef(false);
  const [viewRevision, setViewRevision] = useState(0);
  const discard = useDiscardDraftConfirmation(working, {
    onDiscarded: () => {
      setFormError(null);
      setViewRevision((old) => old + 1);
      // An abandoned creation has nothing left to show.
      if (!editing) onCancel();
    },
  });

  if (!values) {
    // Reading the stored draft takes a moment; reserve the form's place.
    return <div aria-busy="true" className="card min-h-24 border border-primary/30 p-card" />;
  }

  const validation = schema.safeParse(draft);
  function update(next: Record<string, unknown>) {
    setValues({ ...entryPatch(draft, next), [RAW_YAML]: undefined });
    setFormError(null);
  }
  function rawText() {
    try {
      return stringify(exportSourceReferences(draft, books));
    } catch {
      return stringify(draft);
    }
  }
  function editRaw(text: string) {
    const parsed = parseRawYaml(text, books, shape);
    if (!parsed.ok) {
      setValues({ [RAW_YAML]: text });
      return;
    }
    setValues({ ...entryPatch(draft, parsed.value), [RAW_YAML]: text });
    setViewRevision((old) => old + 1);
    setFormError(null);
  }
  async function submit() {
    if (submitting.current || rawError || !childrenValid) return;
    if (durable && working.conflicts.length > 0) return;
    const result = validation.success
      ? schema.safeParse(entrySaveBody(section, draft, initial))
      : validation;
    if (!result.success) {
      setFormError(libraryFormError(result.error));
      const path = result.error.issues[0]?.path.join('.');
      const input = Array.from(
        form.current?.querySelectorAll<HTMLElement>('[data-field-path]') ?? [],
      ).find((element) => element.dataset.fieldPath === path);
      let parent = input?.parentElement;
      while (parent) {
        if (parent.tagName === 'DETAILS') (parent as HTMLDetailsElement).open = true;
        parent = parent.parentElement;
      }
      input?.focus();
      return;
    }
    const body = result.data as T;
    submitting.current = true;
    setSaving(true);
    try {
      if (durable) {
        // The saved entry replaces the typed YAML; edits made while saving stay a draft.
        if (raw !== null) working.setValues({ [RAW_YAML]: undefined });
        await working.commit(async () => {
          await onSubmit(body);
        });
      } else {
        await onSubmit(body);
      }
    } catch (cause) {
      setFormError(libraryFormError(cause));
    } finally {
      submitting.current = false;
      setSaving(false);
    }
  }
  const busy = isPending || saving;
  const conflicted = durable && working.conflicts.length > 0;
  return (
    <>
      <fieldset
        ref={form}
        className={`card min-w-0 space-y-4 border border-primary/30 p-card ${durable ? draftAccentClass(working.dirty) : ''}`}
        disabled={busy}
      >
        {conflicted && (
          <DraftConflictReview
            draft={{
              conflicts: working.conflicts,
              resolveConflict: (key, choice) => {
                working.resolveConflict(key, choice);
                setViewRevision((old) => old + 1);
              },
            }}
            fieldLabels={{
              ...Object.fromEntries(Object.keys(shape).map((key) => [key, editorLabel(key)])),
              [RAW_YAML]: 'Raw YAML',
            }}
            formatValue={formatConflictValue}
          />
        )}
        <fieldset disabled={Boolean(rawError)} className="min-w-0">
          <LibraryEntryFields
            key={viewRevision}
            section={section}
            value={draft}
            currentId={entityId ?? undefined}
            onChange={update}
            onValidityChange={setChildrenValid}
          />
        </fieldset>
        <LibraryAdvancedFields title="Raw YAML" error={rawError} subtle>
          <label className="form-control min-w-0 text-sm">
            Raw YAML
            <textarea
              aria-label="Raw YAML"
              className="textarea min-w-0 w-full font-mono text-xs"
              rows={12}
              spellCheck={false}
              readOnly={!childrenValid}
              value={raw ?? rawText()}
              onChange={(event) => editRaw(event.target.value)}
            />
          </label>
          {!childrenValid && (
            <p className="text-sm text-error">Correct the invalid fields above to edit YAML.</p>
          )}
          {rawError && (
            <>
              <p role="alert" className="text-error break-words">
                {rawError}
              </p>
              <button
                type="button"
                className="btn btn-ghost btn-sm"
                onClick={() => setValues({ [RAW_YAML]: undefined })}
              >
                Use last readable draft
              </button>
            </>
          )}
        </LibraryAdvancedFields>
        {formError && (
          <p role="alert" className="alert alert-error break-words">
            {formError}
          </p>
        )}
        <div className="flex flex-wrap items-center justify-end gap-2">
          {durable && <DraftStatus draft={working} className="mr-auto" />}
          {durable && working.dirty && (
            <button
              type="button"
              className="btn btn-ghost btn-sm"
              onClick={discard.requestDiscard}
              disabled={busy}
            >
              {editing ? 'Discard changes' : 'Discard draft'}
            </button>
          )}
          <button
            type="button"
            className="btn btn-ghost btn-sm"
            onClick={() => void working.closeWhenStored(onCancel)}
            disabled={busy}
          >
            {durable ? 'Close' : 'Cancel'}
          </button>
          <button
            type="button"
            className="btn btn-primary btn-sm"
            onClick={() => void submit()}
            disabled={busy || Boolean(rawError) || !childrenValid || conflicted}
          >
            {busy ? 'Saving…' : editing ? 'Save changes' : `Add ${noun}`}
          </button>
        </div>
        {error && <p className="alert alert-error text-sm">{error}</p>}
        {!validation.success && formError && (
          <p className="text-sm text-base-content/70">
            Correct the indicated fields before saving.
          </p>
        )}
      </fieldset>
      {durable && discard.dialog}
    </>
  );
}
