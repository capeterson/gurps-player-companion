/**
 * Delete a whole character: confirm, queue the delete through the outbox, and
 * offer Undo. Deleting moves the character to the recycle bin (restorable for
 * 30 days); Undo restores it. Restoring is an online REST call, so Undo first
 * lets the queued delete reach the server, then restores and pulls the sheet back.
 */

import { type ReactNode, useState } from 'react';
import { ConfirmDialog } from '../../components/ui/ConfirmDialog.tsx';
import { api } from '../../lib/api.ts';
import { connectionStore } from '../../lib/connectionState.ts';
import { useToasts } from '../../lib/toast.tsx';
import { getSyncOrchestrator } from '../../sync/orchestrator.ts';
import { enqueueDelete } from '../../sync/outbox.ts';

/** How long Undo stays offered (paused while the toast is hovered or focused). */
const UNDO_WINDOW_MS = 15_000;

export interface DeleteCharacter {
  /** Open the confirmation dialog. */
  readonly request: () => void;
  readonly dialog: ReactNode;
}

export function useDeleteCharacter(character: { id: string; name: string }): DeleteCharacter {
  const toasts = useToasts();
  const [open, setOpen] = useState(false);

  const undo = async () => {
    try {
      // The delete may still be queued; restore only exists once it landed.
      await getSyncOrchestrator().syncNow();
      await api(`/characters/${character.id}/restore`, { method: 'POST' });
      await getSyncOrchestrator().syncNow();
      toasts.push(`Restored ${character.name}`, { kind: 'success' });
    } catch (err) {
      toasts.push(`Couldn't restore ${character.name} — ${(err as Error).message}`, {
        kind: 'error',
      });
    }
  };

  const remove = async () => {
    try {
      await enqueueDelete({
        entityClass: 'character',
        entityId: character.id,
        humanName: `character "${character.name}"`,
      });
      if (!connectionStore.status.online) {
        // Restore is a server call, so there is nothing to undo until the
        // delete has synced. Explain the path instead of offering a dead button.
        toasts.push(
          `Deleted ${character.name} on this device. Reconnect to finish; once it has synced, restore it from the recycle bin within 30 days.`,
          { kind: 'success', durationMs: UNDO_WINDOW_MS },
        );
        return;
      }
      toasts.push(`Deleted ${character.name}`, {
        kind: 'success',
        // Long enough to find the button; the toast holds while hovered or focused.
        durationMs: UNDO_WINDOW_MS,
        action: { label: 'Undo', onClick: () => void undo() },
      });
    } catch (err) {
      toasts.push(`Couldn't delete ${character.name} — ${(err as Error).message}`, {
        kind: 'error',
      });
    }
  };

  return {
    request: () => setOpen(true),
    dialog: (
      <ConfirmDialog
        open={open}
        title="Delete character?"
        confirmLabel="Delete"
        tone="error"
        onConfirm={() => {
          setOpen(false);
          void remove();
        }}
        onCancel={() => setOpen(false)}
      >
        <p>
          <strong>{character.name}</strong> moves to the recycle bin and is permanently deleted
          after 30 days. Any public share links stop working, even if you restore the character.
        </p>
      </ConfirmDialog>
    ),
  };
}
