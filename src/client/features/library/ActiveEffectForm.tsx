import type { ActiveEffectDefinition } from '../../../shared/schemas/activeEffects.ts';
import { EntryEditor } from './EntryEditor.tsx';
import { emptyLibrary, useLocalLibrary } from './useLocalLibrary.ts';

/** An effect written for one character, with the same lines as a library definition. */
export function ActiveEffectForm({
  campaignId,
  onSave,
  onCancel,
}: {
  campaignId: string | null;
  onSave: (value: ActiveEffectDefinition) => Promise<void>;
  onCancel: () => void;
}) {
  const library = useLocalLibrary(campaignId);
  return (
    <EntryEditor
      section="activeEffects"
      entry={null}
      library={library ?? emptyLibrary()}
      campaignId={null}
      publication={false}
      onSave={async (body) => {
        await onSave(body as ActiveEffectDefinition);
        return '';
      }}
      onSaved={() => {}}
      onClose={onCancel}
    />
  );
}
