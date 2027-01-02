import { type ReactNode, useId, useState } from 'react';
import type { CharacterDetail } from '../../../../shared/schemas/character.ts';
import { Table, TableBody, TableHeader, type TableValues } from '../../../components/ui/Table.tsx';
import type { DraftValues } from '../../../drafts/index.ts';
import { DRAFT_FIELD_CLASS, type UseDraftFieldReturn } from '../../../hooks/useDraftField.ts';
import { useFlashGroup } from '../../../hooks/useFlashGroup.ts';
import { InlineCreation } from './SheetCreationControls.tsx';
import { type UseAddEntityFormReturn, useAddEntityForm } from './useAddEntityForm.ts';
import { useConfirmedEntityDelete } from './useConfirmedEntityDelete.tsx';
import type { EntityEnumFieldReturn } from './useEntityRowPatch.ts';
import type { SheetCreationDraft } from './useSheetCreationDraft.ts';

const collections = {
  language: { title: 'Language', entityClass: 'character_language', columns: 5 },
  technique: { title: 'Technique', entityClass: 'character_technique', columns: 7 },
} as const;

type Collection = keyof typeof collections;

/** Language and technique summaries have a point total and independently expandable rows. */
export function PointEntryTable<T extends DraftValues & { name: string }>({
  collection,
  character,
  canWrite,
  defaults,
  onDiscarded,
  renderForm,
  columns,
  children,
}: {
  collection: Collection;
  character: CharacterDetail;
  canWrite: boolean;
  defaults: T;
  onDiscarded: () => void;
  renderForm: (creation: SheetCreationDraft<T>, submission: UseAddEntityFormReturn) => ReactNode;
  columns: ReactNode;
  children: ReactNode;
}) {
  const { title, entityClass } = collections[collection];
  const rows = character[`${collection}s`];
  const total = rows.reduce((sum, entry) => sum + entry.points, 0);
  const submission = useAddEntityForm({
    entityClass,
    characterId: character.id,
    label: collection,
  });
  return (
    <>
      <InlineCreation
        character={character}
        collection={collection}
        canWrite={canWrite}
        defaults={defaults}
        onDiscarded={onDiscarded}
        className="pb-3"
        header={(toggle) => (
          <header
            className="field-rollback-flash flex flex-wrap items-center justify-between gap-2 pb-3"
            {...submission.flashProps}
          >
            <p className="text-xs text-base-content/60">
              {rows.length} {rows.length === 1 ? collection : `${collection}s`} ·{' '}
              <span className="num">{total}</span> pts
            </p>
            {toggle}
          </header>
        )}
      >
        {(creation) => renderForm(creation, submission)}
      </InlineCreation>
      {rows.length === 0 ? (
        <p className="pb-4 text-sm text-base-content/60">No {collection}s yet.</p>
      ) : (
        <div className="border-t border-base-300">
          <Table
            preferenceKey={`${character.id}:${collection}s`}
            className="table table-sm w-full table-fixed"
            aria-label={`${title}s`}
          >
            <thead>
              <tr>
                <TableHeader column="name" label={title} />
                {columns}
                <TableHeader
                  column="points"
                  label="Points"
                  className="w-14 px-1 text-right sm:w-16"
                />
                {collection === 'technique' && (
                  <TableHeader
                    column="level"
                    label="Level"
                    className="w-12 px-1 text-right sm:w-16"
                  />
                )}
                {/* Reserve space for Done plus the saving indicator, even on a phone. */}
                <th scope="col" className="w-16 px-0.5 sm:w-20 sm:px-1">
                  <span className="sr-only">Actions</span>
                </th>
              </tr>
            </thead>
            {children}
          </Table>
        </div>
      )}
    </>
  );
}

/** Keep every editor mounted while closed and show its save/rollback state on the summary. */
export function PointEntryRow({
  collection,
  characterId,
  entity,
  canWrite,
  filterValues,
  summary,
  nameField,
  pointsField,
  fields,
  children,
  note,
}: {
  collection: Collection;
  characterId: string;
  entity: { id: string; name: string };
  canWrite: boolean;
  filterValues: TableValues;
  summary: ReactNode;
  nameField: UseDraftFieldReturn;
  pointsField: UseDraftFieldReturn;
  fields: readonly (UseDraftFieldReturn | EntityEnumFieldReturn)[];
  children: ReactNode;
  note?: ReactNode;
}) {
  const { entityClass, columns } = collections[collection];
  const deletion = useConfirmedEntityDelete({
    entityClass,
    noun: collection,
    label: entity.name,
    entity,
    characterId,
  });
  const [expanded, setExpanded] = useState(false);
  const editorId = useId();
  const allFields = [nameField, ...fields, pointsField];
  const saving = allFields.some((field) => field.isSaving);
  const summaryFlash = useFlashGroup(
    allFields.map((field) => ('selectProps' in field ? field.selectProps : field.inputProps)),
  );
  return (
    <TableBody filterValues={filterValues} aria-label={entity.name}>
      <tr className="field-rollback-flash" {...summaryFlash}>
        {summary}
        <td className="px-0.5 text-right sm:px-1">
          {canWrite && (
            <button
              type="button"
              className="btn btn-ghost btn-xs min-h-11 px-1 sm:px-2"
              aria-label={`${expanded ? 'Close' : 'Edit'} ${entity.name}`}
              aria-expanded={expanded}
              aria-controls={editorId}
              onClick={() => setExpanded((current) => !current)}
            >
              {expanded ? 'Done' : 'Edit'}
              <span className="inline-flex size-3.5 items-center justify-center">
                {saving && (
                  <span
                    className="loading loading-spinner size-3.5 text-warning"
                    role="status"
                    aria-label={`Saving ${collection}`}
                  />
                )}
              </span>
            </button>
          )}
        </td>
      </tr>
      {canWrite && (
        <tr hidden={!expanded} id={editorId}>
          <td colSpan={columns} className="bg-base-200 p-3 sm:p-4">
            <div className="grid grid-cols-2 items-end gap-3 sm:grid-cols-4">
              <div className="col-span-2 min-w-0">
                <span className="label-eyebrow mb-1 block">Name</span>
                <input
                  aria-label={`${entity.name} name`}
                  className={`${DRAFT_FIELD_CLASS} input input-bordered input-sm w-full min-w-0 font-medium`}
                  {...nameField.inputProps}
                />
              </div>
              {children}
              <div className="min-w-0">
                <span className="label-eyebrow mb-1 block">Points</span>
                <input
                  aria-label={`${entity.name} points`}
                  className={`${DRAFT_FIELD_CLASS} input input-bordered input-sm num w-full min-w-0 text-right`}
                  {...pointsField.inputProps}
                />
              </div>
              <div className="col-span-2 sm:col-span-4">
                <button
                  type="button"
                  className="btn btn-ghost btn-sm text-error"
                  onClick={deletion.request}
                  aria-label={`Delete ${collection} ${entity.name}`}
                >
                  Delete {collection}
                </button>
              </div>
            </div>
            {note}
            {deletion.dialog}
          </td>
        </tr>
      )}
    </TableBody>
  );
}
