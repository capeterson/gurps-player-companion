import { useEffect, useMemo, useRef, useState } from 'react';
import type { EntryContext } from '../../../shared/domain/entryText/contract.ts';
import type { LibraryGraph } from '../../../shared/domain/libraryGraph.ts';
import type { LibrarySectionKey } from '../../../shared/schemas/campaignLibrary.ts';
import type { EntryAccess } from './entrySummaries.ts';
import { type BulkPlan, planAccess, planDelete, planSource } from './libraryBulk.ts';
import { libraryFormError } from './libraryFormErrors.ts';
import { type LibraryRow, sectionInfo } from './librarySections.ts';
import { type LocalLibrary, deleteLibraryEntries, patchLibraryEntries } from './useLocalLibrary.ts';

export type BulkAction = 'source' | 'access' | 'delete';

const ACCESS_CHOICES: readonly { label: string; wanted: Partial<EntryAccess> }[] = [
  { label: 'Hide from players', wanted: { restricted: true } },
  { label: 'Show to players', wanted: { restricted: false } },
  { label: 'Hold for review', wanted: { status: 'needs_review' } },
  { label: 'Allow adding to characters', wanted: { status: 'complete' } },
  { label: 'Keep for reference only', wanted: { status: 'reference_only' } },
];

/** What a change to the selected entries will do, name by name, before it is made. */
export function BulkReview({
  action,
  section,
  rows,
  library,
  context,
  campaignId,
  onDone,
  onCancel,
}: {
  action: BulkAction;
  section: LibrarySectionKey;
  rows: readonly LibraryRow[];
  library: LocalLibrary;
  context: EntryContext;
  campaignId: string;
  onDone: () => void;
  onCancel: () => void;
}) {
  const { noun, plural, deleteNote } = sectionInfo(section);
  const [choice, setChoice] = useState('');
  const [failure, setFailure] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => heading.current?.focus(), []);

  const count = (amount: number) => `${amount} ${amount === 1 ? noun : plural}`;
  const plan = useMemo((): BulkPlan | null => {
    const graph = library as unknown as LibraryGraph;
    if (action === 'delete') return planDelete(graph, section, rows);
    if (action === 'access') {
      const wanted = ACCESS_CHOICES.find((item) => item.label === choice)?.wanted;
      return wanted ? planAccess(graph, section, rows, wanted, context) : null;
    }
    const book = library.sources.find((source) => source.id === choice);
    return book ? planSource(graph, section, rows, book, context) : null;
  }, [action, choice, section, rows, library, context]);

  async function apply() {
    if (!plan || saving) return;
    setSaving(true);
    setFailure(null);
    try {
      if (action === 'delete') await deleteLibraryEntries(campaignId, section, plan.changes);
      else await patchLibraryEntries(campaignId, section, plan.changes);
      onDone();
    } catch (cause) {
      setFailure(libraryFormError(cause));
      setSaving(false);
    }
  }

  const title =
    action === 'source'
      ? `Change the source of ${count(rows.length)}`
      : action === 'access'
        ? `Change player access to ${count(rows.length)}`
        : `Delete ${count(rows.length)}`;
  return (
    <section aria-label={title} className="card card-border min-w-0 bg-base-100">
      <div className="flex min-w-0 flex-col gap-4 p-4 sm:p-5">
        <h3 ref={heading} tabIndex={-1} className="font-display text-xl font-semibold outline-none">
          {title}
        </h3>
        {action === 'source' && (
          <label className="flex max-w-md flex-col gap-1">
            <span className="font-medium">New source</span>
            <select
              className="select w-full"
              value={choice}
              onChange={(event) => setChoice(event.target.value)}
            >
              <option value="" disabled>
                Choose a sourcebook
              </option>
              {library.sources.map((source) => (
                <option key={source.id} value={source.id}>
                  {source.abbreviation}: {source.name}
                </option>
              ))}
            </select>
          </label>
        )}
        {action === 'access' && (
          <fieldset className="flex flex-col">
            <legend className="sr-only">Player access</legend>
            {ACCESS_CHOICES.map(({ label }) => (
              <label key={label} className="flex min-h-10 items-center gap-2">
                <input
                  type="radio"
                  className="radio radio-sm"
                  name="bulk-access"
                  checked={choice === label}
                  onChange={() => setChoice(label)}
                />
                {label}
              </label>
            ))}
          </fieldset>
        )}
        {plan && plan.changes.length > 0 && (
          <ul
            aria-label={action === 'delete' ? 'Will be deleted' : 'Will change'}
            className="divide-y divide-base-300"
          >
            {plan.changes.map((change) => (
              <li key={change.id} className="py-1.5 [overflow-wrap:anywhere]">
                <b className="font-semibold">{change.name}</b>
                {change.after && (
                  <span className="block text-sm text-base-content/75">
                    {change.before} → {change.after}
                  </span>
                )}
              </li>
            ))}
          </ul>
        )}
        {plan && plan.follows.length > 0 && (
          <p>Rules that name them are updated too: {plan.follows.join(', ')}.</p>
        )}
        {plan && plan.kept.length > 0 && (
          <div>
            <h4 className="font-semibold">Stays as it is</h4>
            <ul className="text-sm">
              {plan.kept.map(({ name, reason }) => (
                <li key={`${name}.${reason}`} className="py-0.5 [overflow-wrap:anywhere]">
                  {name}: {reason}.
                </li>
              ))}
            </ul>
          </div>
        )}
        {action === 'delete' && plan && plan.changes.length > 0 && <p>{deleteNote}</p>}
        {failure && (
          <p role="alert" className="text-error">
            {failure}
          </p>
        )}
        <div className="flex flex-wrap justify-end gap-2">
          <button type="button" className="btn btn-sm" onClick={onCancel} disabled={saving}>
            Cancel
          </button>
          {plan && plan.changes.length > 0 && (
            <button
              type="button"
              className={`btn btn-sm ${action === 'delete' ? 'btn-error' : 'btn-primary'}`}
              onClick={() => void apply()}
              disabled={saving}
            >
              {action === 'delete' ? 'Delete' : 'Change'} {count(plan.changes.length)}
            </button>
          )}
        </div>
      </div>
    </section>
  );
}
