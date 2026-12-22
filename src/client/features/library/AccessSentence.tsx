import { accessLine } from '../../../shared/domain/entryText/common.ts';
import type { EntryContext, WrittenLine } from '../../../shared/domain/entryText/contract.ts';
import { type EntryAccess, accessSentence } from './entrySummaries.ts';

const OPEN: EntryAccess = { restricted: false, status: 'complete' };

/** The entry's Access line as a sentence with the choices that change it. */
export function AccessSentence({
  line,
  context,
  onChange,
}: {
  line: WrittenLine | undefined;
  context: EntryContext;
  onChange: (text: string) => void;
}) {
  const read = line?.text.trim() ? accessLine.read(line.text, context, undefined) : null;
  const access = read?.ok ? (read.value as EntryAccess) : OPEN;
  const change = (next: Partial<EntryAccess>) =>
    onChange(accessLine.write({ ...access, ...next }, context) ?? '');
  const { restricted, status } = access;
  return (
    <div
      data-entry-field="access"
      className="flex flex-wrap items-center gap-2 border-t border-base-300 px-2 pt-3"
    >
      <p className="min-w-48 flex-1" aria-live="polite">
        {accessSentence(access)}
      </p>
      <button
        type="button"
        className="btn btn-sm"
        onClick={() => change({ restricted: !restricted })}
      >
        {restricted ? 'Show to players' : 'Hide from players'}
      </button>
      <button
        type="button"
        className="btn btn-sm"
        onClick={() => change({ status: status === 'complete' ? 'needs_review' : 'complete' })}
      >
        {status === 'complete' ? 'Hold for review' : 'Allow adding it'}
      </button>
      <button
        type="button"
        className="btn btn-sm"
        onClick={() =>
          change({ status: status === 'reference_only' ? 'needs_review' : 'reference_only' })
        }
      >
        {status === 'reference_only' ? 'Hold for review' : 'Keep as reference'}
      </button>
    </div>
  );
}
