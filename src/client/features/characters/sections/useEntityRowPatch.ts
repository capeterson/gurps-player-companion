/**
 * Row-level field patching for character sub-entities (skills, spells,
 * traits, ...). SkillRow/SpellRow/TraitRow each used to hand-roll a
 * verbatim `patchX(field, value)` closure around `enqueueFieldPatch`
 * that bypassed `useCharacterFieldSave` — this hook routes them
 * through it instead, and bundles the matching `flashKey(field)`
 * lookup so callers don't have to repeat `entityClass`/`entityId` at
 * every `useDraftField` call site.
 *
 * `useEntityNameField` / `useEntityPointsField` below are the shared
 * `useDraftField` configs for the name/points inputs that
 * SkillRow/SpellRow/TraitRow all have. Per AGENTS.md, panels keep
 * their own exact validation messages — `useEntityPointsField` takes
 * `parse` as a parameter rather than hard-coding one, so
 * SkillsPanel's "non-negative integer only", SpellsPanel's "positive
 * integer only", and TraitsPanel's unbounded intParser all stay
 * verbatim.
 */

import { type ChangeEvent, useCallback } from 'react';
import type { EntityClass } from '../../../../shared/schemas/sync.ts';
import { type UseDraftFieldReturn, useDraftField } from '../../../hooks/useDraftField.ts';
import { makeFlashKey } from '../../../sync/flashBus.ts';
import { type FieldSaver, useCharacterFieldSave } from './useCharacterPatch.ts';

export interface EntityRowPatch {
  /** Patch one field on this row's entity. Mirrors the old `patchX(field, value)` closures. */
  readonly patch: (field: string, value: unknown) => Promise<void>;
  /** The flash-bus key for a given field on this row's entity. */
  readonly flashKey: (field: string) => string;
  /** Scoped storage reader and transaction-aware no-op handling for drafts. */
  readonly draftOptions: <V>(
    field: string,
    fieldLabel?: string,
  ) => FieldSaver<V> | ProjectedFieldOptions;
}

/**
 * Drafts for a row with nothing to save: a projected row (a race-granted
 * skill) or a read-only viewer's row. They show the given value, never read
 * storage (a sandboxed MCP view has none) and refuse to save.
 */
export interface ProjectedFieldOptions {
  readonly onSave: (value: unknown) => Promise<void>;
  readonly flashKey: string;
}

/**
 * Build a `{ patch, flashKey }` pair scoped to one row entity (a
 * single skill/spell/trait/etc.), backed by `useCharacterFieldSave`
 * instead of a bespoke `enqueueFieldPatch` call.
 */
export function useEntityRowPatch(
  entityClass: EntityClass,
  entityId: string,
  characterId: string,
  entityName: string,
  access: {
    /** False for read-only viewers: drafts never read storage or save. */
    readonly canWrite: boolean;
    /** A projected row with no stored entity to read or patch. */
    readonly projected?: boolean;
  },
): EntityRowPatch {
  const { canWrite, projected = false } = access;
  const fieldSave = useCharacterFieldSave(characterId);

  const patch = useCallback(
    (field: string, value: unknown) =>
      fieldSave(field, { entityClass, entityId, humanName: `${entityName} ${field}` }).onSave(
        value,
      ),
    [fieldSave, entityClass, entityId, entityName],
  );

  const flashKey = useCallback(
    (field: string) => makeFlashKey(entityClass, entityId, field),
    [entityClass, entityId],
  );

  const draftOptions = useCallback(
    <V>(field: string, fieldLabel = field): FieldSaver<V> | ProjectedFieldOptions =>
      canWrite && !projected
        ? fieldSave<V>(field, { entityClass, entityId, humanName: `${entityName} ${fieldLabel}` })
        : {
            onSave: () =>
              Promise.reject(
                new Error(
                  projected
                    ? 'Included in your race; change it through Race'
                    : 'You can only view this character',
                ),
              ),
            flashKey: makeFlashKey(entityClass, entityId, field),
          },
    [fieldSave, entityClass, entityId, entityName, canWrite, projected],
  );

  return { patch, flashKey, draftOptions };
}

/**
 * Shared `useDraftField` config for a trimmed text column on a row
 * entity. `useEntityNameField` is the `field: 'name'` case; anything
 * else with the same shape (a technique's `defaultSkillName`) goes
 * through this rather than borrowing the name field's config and
 * overriding `onBlur`, which would bypass the hook's queueing and
 * rollback state machine (AGENTS.md S10).
 */
export function useEntityTextField(
  row: EntityRowPatch,
  label: string,
  field: string,
  serverValue: string,
  validate?: (v: string) => string | null,
): UseDraftFieldReturn {
  return useDraftField<string>({
    name: label,
    serverValue,
    parse: (s) => s.trim(),
    validate,
    ...row.draftOptions<string>(field),
  });
}

/** Shared `useDraftField` config for the "name" input on a row entity. */
export function useEntityNameField(row: EntityRowPatch, entityName: string): UseDraftFieldReturn {
  return useEntityTextField(row, `${entityName} name`, 'name', entityName, (v) =>
    v.length > 0 ? null : 'name cannot be empty',
  );
}

/**
 * Select-driven companion to `useEntityNameField`: a `<select>` bound to
 * an enum column on a row entity (language fluency, technique
 * difficulty).
 *
 * Deliberately a thin wrapper over `useDraftField` rather than a second
 * draft pattern (AGENTS.md S10): the only difference from a text input
 * is that a select commits on *change* instead of on blur, so `onChange`
 * calls `setValue` (which updates the hook's draft ref synchronously)
 * and then `commit()`. Queued same-field commits, per-field server
 * sync, and the toast + flash rollback all come from the hook unchanged.
 */
export interface EntityEnumFieldReturn {
  readonly value: string;
  readonly isSaving: boolean;
  readonly selectProps: {
    readonly value: string;
    readonly onChange: (e: ChangeEvent<HTMLSelectElement>) => void;
    readonly 'data-flashing': 'true' | 'false';
    readonly 'data-flash-parity': '0' | '1';
  };
}

export function useEntityEnumField<V extends string>(
  row: EntityRowPatch,
  label: string,
  field: string,
  serverValue: V,
  allowed: readonly V[],
): EntityEnumFieldReturn {
  const draft = useDraftField<V>({
    name: label,
    serverValue,
    parse: (s) => s as V,
    validate: (v) => (allowed.includes(v) ? null : `unknown ${label}`),
    ...row.draftOptions<V>(field),
  });
  const { setValue, commit } = draft;
  const onChange = useCallback(
    (e: ChangeEvent<HTMLSelectElement>) => {
      setValue(e.target.value);
      commit();
    },
    [setValue, commit],
  );
  return {
    value: draft.value,
    isSaving: draft.isSaving,
    selectProps: {
      value: draft.value,
      onChange,
      'data-flashing': draft.inputProps['data-flashing'],
      'data-flash-parity': draft.inputProps['data-flash-parity'],
    },
  };
}

/**
 * Shared `useDraftField` config for the "points" input on a row
 * entity. `parse` is supplied by the caller so each panel keeps its
 * own exact validation message.
 */
export function useEntityPointsField(
  row: EntityRowPatch,
  entityName: string,
  serverValue: number,
  parse: (s: string) => number,
): UseDraftFieldReturn {
  return useDraftField<number>({
    name: `${entityName} points`,
    serverValue,
    parse,
    ...row.draftOptions<number>('points'),
  });
}

/**
 * Draft-on-blur field for a technique's `defaultModifier` (its default
 * line below the governing skill: 0 or a negative integer down to -99).
 * Same shared-hook shape as `useEntityPointsField` (S10) — no forked
 * draft pattern.
 */
export function useEntityDefaultModifierField(
  row: EntityRowPatch,
  entityName: string,
  serverValue: number,
): UseDraftFieldReturn {
  return useDraftField<number>({
    name: `${entityName} default modifier`,
    serverValue,
    parse: (s: string): number => {
      const t = s.trim();
      if (t.length === 0) return 0;
      const n = Number(t);
      if (!Number.isFinite(n) || !Number.isInteger(n) || n < -99 || n > 0) {
        throw new Error('0 or a negative integer (down to -99)');
      }
      return n;
    },
    ...row.draftOptions<number>('defaultModifier'),
  });
}
