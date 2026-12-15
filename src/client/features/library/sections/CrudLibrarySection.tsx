import { type Dispatch, type ReactNode, type SetStateAction, useCallback } from 'react';
import { LibraryAuthoringContext } from '../LibraryAuthoringContext.tsx';
import { LibraryEntryDraftContext } from '../LibraryEntryEditor.tsx';
import {
  LibraryDeleteDialog,
  type LibraryListRow,
  LibrarySection,
  type LibrarySectionConfig,
} from '../LibrarySection.tsx';
import { SourcebooksContext } from '../SourcebooksContext.tsx';
import type { LibraryMutationState, LocalLibrary } from '../useLocalLibrary.ts';

/** Props every section receives from the page shell. */
export interface LibrarySectionShellProps {
  readonly campaignId: string;
  readonly library: LocalLibrary;
  readonly words: readonly string[];
  readonly sourceFilter?: string;
  readonly active: boolean;
  readonly isOwner: boolean;
  readonly expandedId: string | null;
  readonly onToggleExpanded: (id: string) => void;
  readonly jumpSlot: HTMLElement | null;
  readonly revealId: string | null;
  readonly onRevealed: () => void;
}

/** The slice of `useLibraryEntryMutations` the shared list needs. */
export interface LibraryCrudControls {
  readonly addOpen: boolean;
  readonly setAddOpen: (open: boolean) => void;
  readonly editId: string | null;
  readonly setEditId: (id: string | null) => void;
  readonly deleteId: string | null;
  readonly setDeleteId: (id: string | null) => void;
  readonly remove: LibraryMutationState & { mutate: (id: string) => void };
}

/** The slice of `useLibraryEntryMutations` an entry form saves and closes through. */
export interface LibraryEntrySaver<Body> {
  readonly createAsync: (body: Body) => Promise<void>;
  readonly updateAsync: (id: string, body: Body) => Promise<void>;
  readonly setAddOpen: (open: boolean) => void;
  readonly setEditId: Dispatch<SetStateAction<string | null>>;
}

/**
 * Save one form's entry locally, then close that form. A failure rejects, so
 * the form stays open with its draft and the reason.
 */
export function saveLibraryEntry<Body>(
  crud: LibraryEntrySaver<Body>,
  row: { readonly id: string } | null,
): (body: Body) => Promise<void> {
  return async (body) => {
    if (row) {
      await crud.updateAsync(row.id, body);
      crud.setEditId((current) => (current === row.id ? null : current));
    } else {
      await crud.createAsync(body);
      crud.setAddOpen(false);
    }
  };
}

/** Hide a form; its working draft stays for later. */
export function closeLibraryForm<Body>(
  crud: LibraryEntrySaver<Body>,
  row: { readonly id: string } | null,
): void {
  if (row) crud.setEditId((current) => (current === row.id ? null : current));
  else crud.setAddOpen(false);
}

/** One section: the generic list plus its owner-only delete confirmation. */
export function CrudLibrarySection<R extends LibraryListRow>({
  shell,
  config,
  entries,
  crud,
  renderForm,
}: {
  shell: LibrarySectionShellProps;
  config: LibrarySectionConfig<R>;
  entries: readonly R[];
  crud: LibraryCrudControls;
  renderForm: (row: R | null) => ReactNode;
}) {
  const { setEditId, setAddOpen, setDeleteId } = crud;
  const onEdit = useCallback(
    (id: string) => {
      setEditId(id);
      setAddOpen(false);
    },
    [setEditId, setAddOpen],
  );
  const onAdd = useCallback(() => {
    setAddOpen(true);
    setEditId(null);
  }, [setAddOpen, setEditId]);
  const doomed = entries.find((entry) => entry.id === crud.deleteId);
  return (
    <SourcebooksContext.Provider value={shell.library.sources}>
      <LibraryAuthoringContext.Provider
        value={{ campaignId: shell.campaignId, library: shell.library }}
      >
        <LibraryEntryDraftContext.Provider value={shell.campaignId}>
          <LibrarySection
            config={config}
            campaignId={shell.campaignId}
            entries={
              shell.sourceFilter
                ? // The entry being edited stays mounted, as it does under search.
                  entries.filter(
                    (row) => row.sourceId === shell.sourceFilter || row.id === crud.editId,
                  )
                : entries
            }
            words={shell.words}
            active={shell.active}
            isOwner={shell.isOwner}
            expandedId={shell.expandedId}
            onToggleExpanded={shell.onToggleExpanded}
            editId={crud.editId}
            onEdit={onEdit}
            addOpen={crud.addOpen}
            onAdd={onAdd}
            renderForm={renderForm}
            onDeleteRequest={setDeleteId}
            jumpSlot={shell.jumpSlot}
            revealId={shell.revealId}
            onRevealed={shell.onRevealed}
          />
        </LibraryEntryDraftContext.Provider>
        <LibraryDeleteDialog
          open={!!crud.deleteId}
          title={config.deleteTitle}
          name={doomed?.name}
          note={config.deleteNote}
          pending={crud.remove.isPending}
          error={crud.remove.error}
          onConfirm={() => {
            if (crud.deleteId && !crud.remove.isPending) crud.remove.mutate(crud.deleteId);
          }}
          onCancel={() => setDeleteId(null)}
        />
      </LibraryAuthoringContext.Provider>
    </SourcebooksContext.Provider>
  );
}
