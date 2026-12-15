/**
 * Shared presentation for explicit-save working drafts: the dirty accent,
 * status line, resume pencil, named discard confirmation and conflict review.
 */

import { type ReactNode, useState } from 'react';
import { AppIcon } from '../components/ui/AppIcon.tsx';
import { ConfirmDialog } from '../components/ui/ConfirmDialog.tsx';
import { ENTRY_EDIT_BUTTON_CLASS } from '../features/characters/sections/entryRowControls.ts';
import { useToasts } from '../lib/toast.tsx';
import type { DraftValues } from './draftValues.ts';
import type { WorkingDraft } from './useWorkingDraft.ts';

/**
 * Subtle primary edge for a form holding unsaved changes. An inset shadow,
 * so toggling it never moves the form's content.
 */
export function draftAccentClass(dirty: boolean): string {
  return dirty
    ? 'shadow-[inset_3px_0_0_0_color-mix(in_oklab,var(--color-primary)_55%,transparent)]'
    : '';
}

/** Reserved status line: the form does not reflow when it appears. */
export function DraftStatus({
  draft,
  className = '',
}: {
  draft: Pick<WorkingDraft<DraftValues>, 'status'> &
    Partial<Pick<WorkingDraft<DraftValues>, 'storageFailed'>>;
  className?: string;
}) {
  const text =
    draft.status === 'conflict'
      ? 'Changed elsewhere — review before saving'
      : draft.status === 'dirty'
        ? draft.storageFailed
          ? 'Unsaved changes — not stored on this device'
          : 'Unsaved changes'
        : '';
  return (
    <span
      aria-live="polite"
      className={`block min-h-5 text-sm leading-5 ${draft.status === 'conflict' ? 'text-warning' : 'text-base-content/60'} ${className}`}
    >
      {text}
    </span>
  );
}

/** Row pencil; with a stored draft it reads as resuming that draft. */
export function DraftResumeButton({
  hasDraft,
  label,
  onClick,
  expanded,
  size = 16,
  className = ENTRY_EDIT_BUTTON_CLASS,
}: {
  hasDraft: boolean;
  label: string;
  onClick: () => void;
  expanded?: boolean;
  size?: number;
  className?: string;
}) {
  return (
    <button
      type="button"
      className={`relative ${className} ${hasDraft ? 'text-primary' : ''}`}
      onClick={onClick}
      aria-expanded={expanded}
      aria-label={hasDraft ? `Resume draft: ${label}` : `Edit ${label}`}
      title={hasDraft ? 'Resume draft' : undefined}
    >
      <AppIcon name="edit" size={size} />
      {hasDraft && (
        <span
          aria-hidden="true"
          className="absolute top-1 right-1 size-1.5 rounded-full bg-primary"
        />
      )}
    </button>
  );
}

export interface DiscardDraftConfirmation {
  /** Discard at once when nothing differs; otherwise ask first. */
  requestDiscard(): void;
  readonly dialog: ReactNode;
}

/**
 * Named confirmation before throwing away a draft. Cancel, Escape and the
 * backdrop all keep editing. A discard the device could not store keeps the
 * form and draft open and explains why.
 */
export function useDiscardDraftConfirmation(
  draft: Pick<WorkingDraft<DraftValues>, 'dirty' | 'label' | 'discard'>,
  options: { onDiscarded?: (() => void) | undefined } = {},
): DiscardDraftConfirmation {
  const toasts = useToasts();
  const [open, setOpen] = useState(false);
  const [pending, setPending] = useState(false);

  async function discardNow() {
    setPending(true);
    try {
      await draft.discard();
    } catch (error) {
      toasts.push(error instanceof Error ? error.message : `Couldn't discard ${draft.label}`, {
        kind: 'error',
      });
      return;
    } finally {
      setPending(false);
    }
    setOpen(false);
    options.onDiscarded?.();
  }

  return {
    requestDiscard() {
      if (draft.dirty) setOpen(true);
      else void discardNow();
    },
    dialog: (
      <ConfirmDialog
        open={open}
        compact
        title={`Discard changes to ${draft.label}?`}
        confirmLabel="Discard changes"
        cancelLabel="Keep editing"
        tone="error"
        pending={pending}
        pendingLabel="Discarding…"
        onCancel={() => setOpen(false)}
        onConfirm={() => void discardNow()}
      />
    ),
  };
}

function defaultFormat(value: unknown): ReactNode {
  if (value === undefined || value === null || value === '') return <em>Empty</em>;
  if (typeof value === 'string') return value;
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  return JSON.stringify(value);
}

/** Overlapping fields changed since the draft began; each needs a choice. */
export function DraftConflictReview<T extends DraftValues>({
  draft,
  fieldLabels,
  formatValue,
}: {
  draft: Pick<WorkingDraft<T>, 'conflicts' | 'resolveConflict'>;
  fieldLabels: Readonly<Record<string, string>>;
  formatValue?: (field: string, value: unknown) => ReactNode;
}) {
  if (draft.conflicts.length === 0) return null;
  const format = (field: string, value: unknown) =>
    formatValue ? formatValue(field, value) : defaultFormat(value);
  return (
    <section
      aria-label="Changed elsewhere"
      className="rounded-box border border-warning/50 p-3 text-sm [overflow-wrap:anywhere]"
    >
      <h4 className="font-semibold">Changed elsewhere</h4>
      <ul className="mt-2 flex flex-col gap-3">
        {draft.conflicts.map((conflict) => {
          const name = fieldLabels[conflict.key] ?? conflict.key;
          return (
            <li key={conflict.key} className="flex flex-col gap-1">
              <span className="font-medium">{name}</span>
              <div className="grid gap-1 sm:grid-cols-2">
                <div>
                  <span className="text-base-content/60">Your draft</span>
                  <div className="max-h-32 overflow-y-auto whitespace-pre-wrap">
                    {format(conflict.key, conflict.mine)}
                  </div>
                </div>
                <div>
                  <span className="text-base-content/60">Current</span>
                  <div className="max-h-32 overflow-y-auto whitespace-pre-wrap">
                    {format(conflict.key, conflict.theirs)}
                  </div>
                </div>
              </div>
              <div className="flex flex-wrap gap-2">
                <button
                  type="button"
                  className="btn btn-sm btn-primary btn-soft"
                  aria-label={`Keep my ${name}`}
                  onClick={() => draft.resolveConflict(conflict.key, 'mine')}
                >
                  Keep mine
                </button>
                <button
                  type="button"
                  className="btn btn-sm btn-ghost"
                  aria-label={`Use current ${name}`}
                  onClick={() => draft.resolveConflict(conflict.key, 'theirs')}
                >
                  Use current
                </button>
              </div>
            </li>
          );
        })}
      </ul>
    </section>
  );
}
