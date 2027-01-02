/**
 * Durable working draft for a character-sheet "Add …" form.
 *
 * The form's values live in a device-local working draft scoped to
 * `sheet.create.<collection>` / creation key `new` for this character and
 * campaign, so closing the form, navigating away or reloading resumes the
 * partially typed entry. The draft compares against fixed creation
 * defaults; pass a module-level constant so a later release changing an
 * unrelated default cannot rewrite what the user typed.
 *
 * Submission keeps the panel's existing `useAddEntityForm` path. After an
 * accepted create, `clearSubmitted` resets only the fields whose current
 * value still equals the submitted snapshot (AGENTS.md rule 1); fields edited
 * while the create was pending stay in the draft. A failed or locally
 * rejected create never touches the draft.
 */

import { type ReactNode, useCallback, useEffect, useRef, useState } from 'react';
import { draftValuesEqual } from '../../../drafts/draftValues.ts';
import {
  type DraftValues,
  type WorkingDraft,
  useDiscardDraftConfirmation,
  useWorkingDraft,
} from '../../../drafts/index.ts';

export interface UseSheetCreationDraftOptions<T extends DraftValues & { name: string }> {
  /** Collection noun used in the draft kind, e.g. `language` → `sheet.create.language`. */
  readonly collection: string;
  /** Overrides the `sheet.create.<collection>` kind for campaign-level collections. */
  readonly kind?: string;
  /** Null for a campaign-level collection such as Group gear. */
  readonly characterId: string | null;
  readonly campaignId: string | null;
  /** False for read-only viewers: no draft is read or written. */
  readonly enabled: boolean;
  /** Stable (module-level) creation defaults the draft is compared against. */
  readonly defaults: T;
  /** Human-readable noun when the collection key is not itself a label. */
  readonly noun?: string;
  /** Runs after the user confirmed (or a clean form allowed) discarding. */
  readonly onDiscarded?: () => void;
}

export interface SheetCreationDraft<T extends DraftValues> {
  readonly draft: WorkingDraft<T>;
  /** Current form values; the defaults until the stored draft has loaded. */
  readonly values: T;
  /**
   * The form can be submitted: the stored draft has loaded and been merged
   * with anything typed meanwhile. Typing shows at once, but submitting
   * waits, so an older stored field cannot reappear after the create.
   */
  readonly ready: boolean;
  /** The stored draft, if any, has been read, so resumed values are showing. */
  readonly loaded: boolean;
  setField<K extends keyof T & string>(key: K, value: T[K]): void;
  setValues(patch: Partial<T>): void;
  /**
   * After an accepted create: reset each submitted field whose live value
   * still equals `submitted` back to its default.
   */
  clearSubmitted(submitted: Partial<T>): void;
  requestDiscard(): void;
  readonly discardDialog: ReactNode;
}

export function sheetCreationDraftKind(collection: string): string {
  return `sheet.create.${collection}`;
}

/** The panel's Add toggle: Close while open, Resume while a draft waits. */
export function creationToggleLabel(open: boolean, hasDraft: boolean, noun: string): string {
  if (open) return 'Close add form';
  return hasDraft ? `Resume ${noun} draft` : `+ Add ${noun}`;
}

export function useSheetCreationDraft<T extends DraftValues & { name: string }>({
  collection,
  kind,
  characterId,
  campaignId,
  enabled,
  defaults,
  noun = collection,
  onDiscarded,
}: UseSheetCreationDraftOptions<T>): SheetCreationDraft<T> {
  const describe = ({ name }: T) => `new ${noun} ${name.trim()}`.trimEnd();
  // The label names this scope's entry; after a scope change, until the
  // values are described again, it must not name the previous scope's entry.
  const scopeKey = JSON.stringify([characterId, campaignId, collection]);
  const [named, setNamed] = useState(() => ({ scopeKey, label: describe(defaults) }));
  const label = named.scopeKey === scopeKey ? named.label : describe(defaults);
  const draft = useWorkingDraft<T>({
    scope: enabled
      ? {
          campaignId,
          characterId,
          kind: kind ?? sheetCreationDraftKind(collection),
          target: { creationKey: 'new' },
        }
      : null,
    latest: defaults,
    label,
  });
  const values = draft.values ?? defaults;

  // The label names the entry being typed; follow the values so the
  // discard confirmation and stored indicators name the current entry.
  const nextLabel = describe(values);
  useEffect(() => setNamed({ scopeKey, label: nextLabel }), [scopeKey, nextLabel]);

  // Creation defaults never move, so any conflict is the user's own typing
  // against a default. Keep it.
  const conflictCount = draft.conflicts.length;
  const resolveAll = draft.resolveAllConflicts;
  useEffect(() => {
    if (conflictCount > 0) resolveAll('mine');
  }, [conflictCount, resolveAll]);

  // Live values for the snapshot guard, read after an awaited create.
  const valuesRef = useRef(values);
  valuesRef.current = values;
  const setValues = draft.setValues;
  const clearSubmitted = useCallback(
    (submitted: Partial<T>) => {
      const reset: Partial<T> = {};
      for (const key of Object.keys(submitted) as (keyof T & string)[]) {
        if (draftValuesEqual(valuesRef.current[key], submitted[key])) reset[key] = defaults[key];
      }
      if (Object.keys(reset).length > 0) setValues(reset);
    },
    [defaults, setValues],
  );

  const discard = useDiscardDraftConfirmation(draft, { onDiscarded });

  return {
    draft,
    values,
    ready: draft.status === 'inactive' || (draft.loaded && draft.status !== 'loading'),
    loaded: draft.loaded,
    setField: draft.setField,
    setValues,
    clearSubmitted,
    requestDiscard: discard.requestDiscard,
    discardDialog: discard.dialog,
  };
}
