/**
 * Wires the sync orchestrator into the React tree:
 *   - Starts the orchestrator on mount, stops on unmount.
 *   - Bridges orchestrator-emitted persistent toasts (for sync
 *     rejections) into the in-tree `useToasts` API.  The orchestrator
 *     itself is React-agnostic; this provider is the only place that
 *     knows about the toast context.
 */

import { useQueryClient } from '@tanstack/react-query';
import { type ReactNode, useEffect } from 'react';
import { useNavigate } from 'react-router-dom';
import { getLocalDb } from '../db/dexie.ts';
import { mountEncounterInvalidations } from '../features/encounters/encounterInvalidation.ts';
import { groupGearPath } from '../features/groupGear/groupGearRoute.ts';
import { useToasts } from '../lib/toast.tsx';
import { getSyncOrchestrator, setRejectionNotifier } from './orchestrator.ts';
import { markRejectionDismissed } from './syncLog.ts';
import { rejectionToastText } from './syncLogPresentation.ts';
import { getSyncWsSubscriber } from './wsSubscriber.ts';

export function SyncProvider({ children }: { children: ReactNode }) {
  const toasts = useToasts();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  useEffect(() => mountEncounterInvalidations(queryClient), [queryClient]);
  useEffect(() => {
    const orch = getSyncOrchestrator();
    orch.start();
    getSyncWsSubscriber().start();
    return () => {
      orch.stop();
      getSyncWsSubscriber().stop();
    };
  }, []);
  useEffect(() => {
    setRejectionNotifier((rec) => {
      // Persistent toast naming the field + reason.  The id is the
      // outbox clientOpId so re-emitting the same rejection (e.g. on
      // bootstrap reload) updates the existing toast in place.
      const campaignId = rec.parentId;
      toasts.push(rejectionToastText(rec), {
        kind: 'error',
        persistent: true,
        id: rec.id,
        action:
          rec.takeReview && campaignId && !rec.redacted
            ? {
                label: 'Review',
                onClick: () =>
                  navigate(groupGearPath(campaignId), { state: { reviewGroupGearTake: rec.id } }),
              }
            : undefined,
        // Acknowledgement has to reach Dexie, or the next bootstrap
        // replays this rejection forever (and the pile grows without
        // bound).  The record is kept, just marked read.
        onDismiss: (id) => void markRejectionDismissed(id),
      });
    });
    return () => setRejectionNotifier(null);
  }, [navigate, toasts]);

  // Note: getLocalDb() is referenced to ensure Dexie is opened
  // eagerly so liveQueries elsewhere don't lazily-open later.
  void getLocalDb();

  return <>{children}</>;
}
