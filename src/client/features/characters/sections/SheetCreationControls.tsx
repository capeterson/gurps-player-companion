import { type ReactNode, useId, useState } from 'react';
import type { CharacterDetail } from '../../../../shared/schemas/character.ts';
import { DraftStatus, type DraftValues } from '../../../drafts/index.ts';
import {
  type SheetCreationDraft,
  creationToggleLabel,
  useSheetCreationDraft,
} from './useSheetCreationDraft.ts';

/** Closing hides the form without unmounting it. Only a confirmed discard clears its draft. */
export function InlineCreation<T extends DraftValues & { name: string }>({
  character,
  collection,
  canWrite,
  defaults,
  onDiscarded,
  header,
  className,
  children,
}: {
  character: Pick<CharacterDetail, 'id' | 'campaignId'>;
  collection: 'skill' | 'trait' | 'spell' | 'language' | 'technique';
  canWrite: boolean;
  defaults: T;
  onDiscarded?: () => void;
  header: (toggle: ReactNode) => ReactNode;
  className?: string;
  children: (creation: SheetCreationDraft<T>) => ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const id = useId();
  const creation = useSheetCreationDraft({
    collection,
    characterId: character.id,
    campaignId: character.campaignId ?? null,
    enabled: canWrite,
    defaults,
    onDiscarded: () => {
      onDiscarded?.();
      setOpen(false);
    },
  });
  const style =
    collection === 'spell'
      ? 'min-h-11'
      : `${collection === 'trait' ? 'shrink-0 ' : ''}${open ? 'btn-ghost' : 'btn-primary'}`;
  const toggle = canWrite && (
    <button
      type="button"
      className={`btn btn-sm ${style}`}
      aria-expanded={open}
      aria-controls={id}
      onClick={() => setOpen((current) => !current)}
    >
      {creationToggleLabel(open, creation.draft.dirty, collection)}
    </button>
  );
  return (
    <>
      {header(toggle)}
      <div id={id} hidden={!open || !canWrite} className={className}>
        {children(creation)}
      </div>
      {creation.discardDialog}
    </>
  );
}

/** Also used in the inventory and group gear dialogs, which have a separate Close button. */
export function CreationDraftActions<T extends DraftValues>({
  creation,
  statusClassName = '',
}: { creation: SheetCreationDraft<T>; statusClassName?: string }) {
  return (
    <>
      <DraftStatus draft={creation.draft} className={`mr-auto ${statusClassName}`} />
      {creation.draft.dirty && (
        <button type="button" className="btn btn-ghost btn-sm" onClick={creation.requestDiscard}>
          Discard draft
        </button>
      )}
    </>
  );
}

export function AddButton({
  creating,
  ready,
  label = 'Add',
}: { creating: boolean; ready: boolean; label?: string }) {
  return (
    <button type="submit" className="btn btn-sm btn-primary" disabled={creating || !ready}>
      {creating ? 'Adding…' : label}
    </button>
  );
}

/** Leave the status a full line on phones, including before the first edit. */
export function ItemDialogActions<T extends DraftValues>({
  creation,
  submitting,
  onClose,
  className,
}: {
  creation: SheetCreationDraft<T>;
  submitting: boolean;
  onClose: () => void;
  className: string;
}) {
  return (
    <footer className={`modal-action flex-wrap items-center ${className}`}>
      <CreationDraftActions creation={creation} statusClassName="max-sm:basis-full" />
      <button type="button" className="btn btn-sm btn-ghost" onClick={onClose}>
        Close
      </button>
      <button
        type="submit"
        disabled={submitting || !creation.ready}
        className="btn btn-sm btn-primary"
      >
        Add
      </button>
    </footer>
  );
}
