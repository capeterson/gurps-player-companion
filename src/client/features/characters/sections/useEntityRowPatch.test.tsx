/**
 * Tests for useEntityRowPatch / useEntityNameField / useEntityPointsField
 * — the shared row-editor plumbing extracted from SkillRow/SpellRow/
 * TraitRow's hand-rolled `patchX(field, value)` closures.  Routes
 * through `useCharacterFieldSave` instead of a bespoke
 * `enqueueFieldPatch` call, so these tests re-verify the AGENTS.md
 * rule 1-3 scenarios end-to-end through the new wiring (crib'd from
 * useDraftField.test.tsx's structure):
 *
 *   1. save success: the value sticks
 *   2. save failure: rollback + toast + flash on the right input
 *   3. slow save on one field does not clobber a parallel edit on a
 *      different field on the same row
 *   4. a same-field follow-up edit queues and fires after the
 *      in-flight save settles
 */

import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { getLocalDb } from '../../../db/dexie.ts';
import { DRAFT_FIELD_CLASS } from '../../../hooks/useDraftField.ts';
import { ToastProvider } from '../../../lib/toast.tsx';
import {
  useEntityNameField,
  useEntityPointsField,
  useEntityRowPatch,
} from './useEntityRowPatch.ts';

const enqueueFieldPatch = vi.hoisted(() => vi.fn());

vi.mock('../../../sync/outbox.ts', () => ({
  enqueueFieldPatch: async (args: {
    entityId: string;
    fieldPath: string;
    attemptedValue: unknown;
  }) => {
    await enqueueFieldPatch(args);
    await getLocalDb().characterSkills.update(args.entityId, {
      [args.fieldPath]: args.attemptedValue,
    });
  },
}));

const CHAR_ID = '0193b3c0-f1f0-7000-8000-00000000e001';
const SKILL_ID = '0193b3c0-f1f0-7000-8000-00000000e002';

function SkillLikeRow({
  name,
  points,
  canWrite = true,
}: {
  name: string;
  points: number;
  canWrite?: boolean;
}) {
  const rowPatch = useEntityRowPatch('character_skill', SKILL_ID, CHAR_ID, name, { canWrite });
  const nameField = useEntityNameField(rowPatch, name);
  const pointsField = useEntityPointsField(rowPatch, name, points, (s) => {
    const n = Number(s);
    if (!Number.isFinite(n) || !Number.isInteger(n) || n < 0) {
      throw new Error('non-negative integer only');
    }
    return n;
  });
  return (
    <>
      <input aria-label={`${name} name`} className={DRAFT_FIELD_CLASS} {...nameField.inputProps} />
      <input
        aria-label={`${name} points`}
        className={DRAFT_FIELD_CLASS}
        {...pointsField.inputProps}
      />
    </>
  );
}

function renderRow(name = 'Broadsword', points = 8) {
  return render(
    <ToastProvider>
      <SkillLikeRow name={name} points={points} />
    </ToastProvider>,
  );
}

describe('useEntityRowPatch', () => {
  beforeEach(async () => {
    enqueueFieldPatch.mockReset();
    await getLocalDb().characterSkills.put({
      id: SKILL_ID,
      characterId: CHAR_ID,
      name: 'Broadsword',
      points: 8,
      attribute: 'DX',
      difficulty: 'A',
      techLevel: null,
      specialization: null,
      notes: null,
      librarySkillId: null,
      createdAt: '',
      updatedAt: '',
      revision: 1,
    });
  });

  it('enqueues via enqueueFieldPatch with the same shape the old patchX closures used', async () => {
    enqueueFieldPatch.mockResolvedValue(undefined);
    renderRow();
    const input = screen.getByLabelText('Broadsword name') as HTMLInputElement;

    fireEvent.change(input, { target: { value: 'Fencing' } });
    fireEvent.blur(input);

    await waitFor(() =>
      expect(enqueueFieldPatch).toHaveBeenCalledWith(
        expect.objectContaining({
          entityClass: 'character_skill',
          entityId: SKILL_ID,
          fieldPath: 'name',
          attemptedValue: 'Fencing',
          humanName: 'Broadsword name',
          flashKey: `character_skill:${SKILL_ID}:name`,
          characterId: CHAR_ID,
        }),
      ),
    );
    await waitFor(() => expect(input.value).toBe('Fencing'));
  });

  it('read-only rows show each new value without reading storage or saving', async () => {
    // No stored row: a storage-backed field would toast "Couldn't refresh".
    await getLocalDb().characterSkills.delete(SKILL_ID);
    const view = (name: string, points: number) => (
      <ToastProvider>
        <SkillLikeRow name={name} points={points} canWrite={false} />
      </ToastProvider>
    );
    const { rerender } = render(view('Broadsword', 8));
    rerender(view('Shortsword', 12));
    const name = screen.getByLabelText('Shortsword name') as HTMLInputElement;
    await waitFor(() => expect(name.value).toBe('Shortsword'));
    expect((screen.getByLabelText('Shortsword points') as HTMLInputElement).value).toBe('12');

    fireEvent.change(name, { target: { value: 'Fencing' } });
    fireEvent.blur(name);
    await waitFor(() => expect(name.value).toBe('Shortsword'));
    expect(
      screen.getByText(/Couldn't save Shortsword name — You can only view this character/),
    ).toBeInTheDocument();
    expect(screen.queryByText(/Couldn't refresh/)).not.toBeInTheDocument();
    expect(enqueueFieldPatch).not.toHaveBeenCalled();
  });

  it('save failure: rollback to server value, toast, flash', async () => {
    enqueueFieldPatch.mockRejectedValue(new Error('name cannot be empty'));
    renderRow();
    const input = screen.getByLabelText('Broadsword name') as HTMLInputElement;

    fireEvent.change(input, { target: { value: 'Oops' } });
    fireEvent.blur(input);

    await waitFor(() => expect(input.value).toBe('Broadsword'));
    await waitFor(() => expect(input.dataset.flashing).toBe('true'));
    expect(
      screen.getByText(/Couldn't save Broadsword name — name cannot be empty/),
    ).toBeInTheDocument();
  });

  it('a slow save on the name field does not clobber a parallel points edit', async () => {
    let resolveName: (() => void) | null = null;
    enqueueFieldPatch.mockImplementation((args: { fieldPath: string }) => {
      if (args.fieldPath === 'name') {
        return new Promise<void>((res) => {
          resolveName = res;
        });
      }
      return Promise.resolve();
    });

    renderRow();
    const nameInput = screen.getByLabelText('Broadsword name') as HTMLInputElement;
    const pointsInput = screen.getByLabelText('Broadsword points') as HTMLInputElement;

    fireEvent.change(nameInput, { target: { value: 'Fencing' } });
    fireEvent.blur(nameInput);
    await waitFor(() => expect(enqueueFieldPatch).toHaveBeenCalledTimes(1));

    fireEvent.change(pointsInput, { target: { value: '12' } });
    fireEvent.blur(pointsInput);
    await waitFor(() => expect(enqueueFieldPatch).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(pointsInput.value).toBe('12'));

    await act(async () => {
      resolveName?.();
    });
    await waitFor(() => expect(nameInput.value).toBe('Fencing'));
  });

  it('a same-field follow-up edit queues and fires after the in-flight save settles', async () => {
    const calls: unknown[] = [];
    let resolveFirst: (() => void) | null = null;
    enqueueFieldPatch.mockImplementation((args: { fieldPath: string; attemptedValue: unknown }) => {
      if (args.fieldPath !== 'points') return Promise.resolve();
      calls.push(args.attemptedValue);
      if (calls.length === 1) {
        return new Promise<void>((res) => {
          resolveFirst = res;
        });
      }
      return Promise.resolve();
    });

    renderRow();
    const pointsInput = screen.getByLabelText('Broadsword points') as HTMLInputElement;

    fireEvent.change(pointsInput, { target: { value: '10' } });
    fireEvent.blur(pointsInput);
    await waitFor(() => expect(calls).toEqual([10]));

    fireEvent.change(pointsInput, { target: { value: '11' } });
    fireEvent.blur(pointsInput);
    // First save still in flight — the second commit must queue, not fire in parallel.
    expect(calls).toEqual([10]);

    await act(async () => {
      resolveFirst?.();
    });

    await waitFor(() => expect(calls).toEqual([10, 11]));
    await waitFor(() => expect(pointsInput.value).toBe('11'));
  });
});
