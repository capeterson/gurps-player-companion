/**
 * Tests for useDraftField — covers the four AGENTS.md scenarios:
 *   1. save success: the value sticks
 *   2. save failure: rollback + toast + flash
 *   3. slow save with follow-up edit on a *different* field — second
 *      edit is not clobbered when the first save returns
 *   4. slow save with follow-up edit on the *same* field — queued
 *      commit fires after the in-flight save settles
 */

import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { type ReactNode, useState } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { ToastProvider } from '../lib/toast.tsx';
import { tokenStore } from '../lib/tokenStore.ts';
import { flashBus } from '../sync/flashBus.ts';
import { DRAFT_FIELD_CLASS, useDraftField } from './useDraftField.ts';

function Wrap({ children }: { children: ReactNode }) {
  return <ToastProvider>{children}</ToastProvider>;
}

interface NumericFieldProps {
  name: string;
  initial: number;
  onSave: (v: number) => Promise<unknown>;
  validate?: (v: number) => string | null;
  testId?: string;
}

function NumericField({ name, initial, onSave, validate, testId }: NumericFieldProps) {
  const [serverValue, setServerValue] = useState(initial);
  const wrappedSave = async (v: number) => {
    await onSave(v);
    setServerValue(v);
  };
  const field = useDraftField<number>({
    name,
    serverValue,
    parse: (s) => {
      const n = Number(s);
      if (!Number.isFinite(n) || !Number.isInteger(n))
        throw new Error(`${name} must be an integer`);
      return n;
    },
    format: (v) => String(v),
    onSave: wrappedSave,
    ...(validate ? { validate } : {}),
  });
  return (
    <input
      data-testid={testId ?? `field-${name}`}
      aria-label={name}
      className={DRAFT_FIELD_CLASS}
      {...field.inputProps}
    />
  );
}

describe('useDraftField', () => {
  it('save success: value sticks on commit', async () => {
    const onSave = vi.fn().mockResolvedValue(undefined);
    render(
      <Wrap>
        <NumericField name="ST" initial={10} onSave={onSave} />
      </Wrap>,
    );
    const input = screen.getByLabelText('ST') as HTMLInputElement;
    fireEvent.change(input, { target: { value: '12' } });
    fireEvent.blur(input);

    await waitFor(() => expect(onSave).toHaveBeenCalledWith(12));
    await waitFor(() => expect(input.value).toBe('12'));
    expect(input.dataset.flashing).toBe('false');
  });

  it('save failure: rollback to server value, toast, flash', async () => {
    const onSave = vi.fn().mockRejectedValue(new Error('ST must be >= 1'));
    render(
      <Wrap>
        <NumericField name="ST" initial={10} onSave={onSave} />
      </Wrap>,
    );
    const input = screen.getByLabelText('ST') as HTMLInputElement;
    fireEvent.change(input, { target: { value: '0' } });
    fireEvent.blur(input);

    await waitFor(() => expect(onSave).toHaveBeenCalledWith(0));
    // Rolls back to the server value (10).
    await waitFor(() => expect(input.value).toBe('10'));
    // Flash attribute is set.
    await waitFor(() => expect(input.dataset.flashing).toBe('true'));
    // Toast surfaces both the field name and the underlying reason.
    expect(screen.getByText(/Couldn't save ST — ST must be >= 1/)).toBeInTheDocument();
  });

  it('client-side validation: rolls back without calling onSave', async () => {
    const onSave = vi.fn().mockResolvedValue(undefined);
    render(
      <Wrap>
        <NumericField
          name="ST"
          initial={10}
          onSave={onSave}
          validate={(v) => (v >= 1 ? null : 'ST must be >= 1')}
        />
      </Wrap>,
    );
    const input = screen.getByLabelText('ST') as HTMLInputElement;
    fireEvent.change(input, { target: { value: '0' } });
    fireEvent.blur(input);

    await waitFor(() => expect(input.value).toBe('10'));
    expect(onSave).not.toHaveBeenCalled();
    expect(screen.getByText(/Couldn't save ST — ST must be >= 1/)).toBeInTheDocument();
  });

  it('slow save on field A does not clobber a later edit on field B', async () => {
    let resolveA: (() => void) | null = null;
    const onSaveA = vi.fn().mockImplementation(
      () =>
        new Promise<void>((res) => {
          resolveA = res;
        }),
    );
    const onSaveB = vi.fn().mockResolvedValue(undefined);

    render(
      <Wrap>
        <NumericField name="ST" initial={10} onSave={onSaveA} testId="ST" />
        <NumericField name="DX" initial={10} onSave={onSaveB} testId="DX" />
      </Wrap>,
    );
    const inputA = screen.getByTestId('ST') as HTMLInputElement;
    const inputB = screen.getByTestId('DX') as HTMLInputElement;

    // Kick off slow save on ST.
    fireEvent.change(inputA, { target: { value: '12' } });
    fireEvent.blur(inputA);
    await waitFor(() => expect(onSaveA).toHaveBeenCalledWith(12));

    // While ST is still saving, edit DX.
    fireEvent.change(inputB, { target: { value: '14' } });
    fireEvent.blur(inputB);
    await waitFor(() => expect(onSaveB).toHaveBeenCalledWith(14));

    // Now release ST.
    await act(async () => {
      resolveA?.();
    });

    // Both values stuck.
    await waitFor(() => {
      expect(inputA.value).toBe('12');
      expect(inputB.value).toBe('14');
    });
  });

  it('same-field follow-up edit queues and fires after the in-flight save settles', async () => {
    const calls: number[] = [];
    let resolveFirst: (() => void) | null = null;
    const onSave = vi.fn().mockImplementation((v: number) => {
      calls.push(v);
      if (calls.length === 1) {
        return new Promise<void>((res) => {
          resolveFirst = res;
        });
      }
      return Promise.resolve();
    });

    render(
      <Wrap>
        <NumericField name="ST" initial={10} onSave={onSave} />
      </Wrap>,
    );
    const input = screen.getByLabelText('ST') as HTMLInputElement;

    // First commit: 12 (slow).
    fireEvent.change(input, { target: { value: '12' } });
    fireEvent.blur(input);
    await waitFor(() => expect(onSave).toHaveBeenCalledTimes(1));
    expect(calls).toEqual([12]);

    // Second commit on same field: 13 (queued).
    fireEvent.change(input, { target: { value: '13' } });
    fireEvent.blur(input);
    // Save 1 still in flight — only one call so far.
    expect(onSave).toHaveBeenCalledTimes(1);

    // Release the first save — queued save fires.
    await act(async () => {
      resolveFirst?.();
    });

    await waitFor(() => expect(onSave).toHaveBeenCalledTimes(2));
    expect(calls).toEqual([12, 13]);
    await waitFor(() => expect(input.value).toBe('13'));
  });

  it('queued same-field edit fires even when the in-flight save fails', async () => {
    // AGENTS.md: queued same-field edits "fire when the in-flight save
    // settles" — settle is success OR failure.  Dropping the queue on
    // failure would silently lose the user's freshest intent.
    const calls: number[] = [];
    let rejectFirst: ((err: Error) => void) | null = null;
    const onSave = vi.fn().mockImplementation((v: number) => {
      calls.push(v);
      if (calls.length === 1) {
        return new Promise<void>((_res, rej) => {
          rejectFirst = rej;
        });
      }
      return Promise.resolve();
    });

    render(
      <Wrap>
        <NumericField name="ST" initial={10} onSave={onSave} />
      </Wrap>,
    );
    const input = screen.getByLabelText('ST') as HTMLInputElement;

    fireEvent.change(input, { target: { value: '12' } });
    fireEvent.blur(input);
    await waitFor(() => expect(onSave).toHaveBeenCalledTimes(1));

    // Queue a follow-up while save 1 is still pending.
    fireEvent.change(input, { target: { value: '13' } });
    fireEvent.blur(input);
    expect(onSave).toHaveBeenCalledTimes(1);

    // First save rejects — queued save MUST still fire.
    await act(async () => {
      rejectFirst?.(new Error('server hated 12'));
    });

    await waitFor(() => expect(onSave).toHaveBeenCalledTimes(2));
    expect(calls).toEqual([12, 13]);
    // Failure surfaces a toast for save 1's rejection.
    expect(screen.getByText(/Couldn't save ST — server hated 12/)).toBeInTheDocument();
    // Final input value reflects the queued (and successful) save.
    await waitFor(() => expect(input.value).toBe('13'));
  });

  it('re-edit back to prior value after a save is not silently dropped', async () => {
    // Regression for the stale-serverValue race: in production the
    // `serverValue` prop comes from a TanStack Query cache that only
    // updates after the post-save refetch lands.  If the user saves
    // 12 and immediately edits back to 10 before that refetch
    // returns, comparing against the still-10 prop would short-circuit
    // the no-op branch and silently drop the edit.  The hook tracks
    // its own "last committed" value to avoid that.
    const calls: number[] = [];
    const onSave = vi.fn().mockImplementation((v: number) => {
      calls.push(v);
      return Promise.resolve();
    });

    function DelayedSyncField() {
      // Note: serverValue is NOT bumped on save.  Simulates a cache
      // whose refetch hasn't completed yet.
      const [serverValue] = useState(10);
      const field = useDraftField<number>({
        name: 'ST',
        serverValue,
        parse: (s) => {
          const n = Number(s);
          if (!Number.isFinite(n) || !Number.isInteger(n)) throw new Error('integer only');
          return n;
        },
        format: (v) => String(v),
        onSave,
      });
      return <input aria-label="ST" className={DRAFT_FIELD_CLASS} {...field.inputProps} />;
    }

    render(
      <Wrap>
        <DelayedSyncField />
      </Wrap>,
    );
    const input = screen.getByLabelText('ST') as HTMLInputElement;

    // First save: 10 -> 12.
    fireEvent.change(input, { target: { value: '12' } });
    fireEvent.blur(input);
    await waitFor(() => expect(calls).toEqual([12]));

    // serverValue prop is STILL 10 (refetch hasn't landed).  User
    // edits back to 10.  Without the lastCommittedRef, this would
    // see parsed=10 === serverValue=10 and short-circuit.  With the
    // ref, it sees parsed=10 !== lastCommitted=12 and saves.
    fireEvent.change(input, { target: { value: '10' } });
    fireEvent.blur(input);
    await waitFor(() => expect(calls).toEqual([12, 10]));
    expect(input.value).toBe('10');
  });

  it('failed save rolls back to last committed value, not the stale prop', async () => {
    // Regression for the rollback-target race: if a save succeeds and
    // a later save on the same field fails before the post-save
    // refetch lands, we must roll back to the value we just durably
    // saved — not to the still-stale `serverValue` prop, which would
    // erase the prior successful save.
    const calls: number[] = [];
    const onSave = vi.fn().mockImplementation((v: number) => {
      calls.push(v);
      // Accept 12, reject 13.
      if (v === 13) return Promise.reject(new Error('server hated 13'));
      return Promise.resolve();
    });

    function StaticServerField() {
      // serverValue intentionally stays at 10 — simulates a refetch
      // that hasn't returned by the time the user tries 13.
      const [serverValue] = useState(10);
      const field = useDraftField<number>({
        name: 'ST',
        serverValue,
        parse: (s) => {
          const n = Number(s);
          if (!Number.isFinite(n) || !Number.isInteger(n)) throw new Error('integer only');
          return n;
        },
        format: (v) => String(v),
        onSave,
      });
      return <input aria-label="ST" className={DRAFT_FIELD_CLASS} {...field.inputProps} />;
    }

    render(
      <Wrap>
        <StaticServerField />
      </Wrap>,
    );
    const input = screen.getByLabelText('ST') as HTMLInputElement;

    // Save 1: 10 -> 12 succeeds.
    fireEvent.change(input, { target: { value: '12' } });
    fireEvent.blur(input);
    await waitFor(() => expect(calls).toEqual([12]));
    await waitFor(() => expect(input.value).toBe('12'));

    // Save 2: 12 -> 13 fails.  Rollback target should be 12 (the
    // last committed value), NOT 10 (the still-stale prop).
    fireEvent.change(input, { target: { value: '13' } });
    fireEvent.blur(input);
    await waitFor(() => expect(calls).toEqual([12, 13]));
    await waitFor(() => expect(input.value).toBe('12'));
    expect(screen.getByText(/Couldn't save ST — server hated 13/)).toBeInTheDocument();
  });

  it('queued save failing after a successful save rolls back to the successful value, not the pre-save value', async () => {
    // Regression: when an in-flight save succeeds and a queued
    // same-field save then fails, the rollback target must be the
    // value we just durably saved — not the value committed BEFORE
    // that save.  Otherwise the durable save gets visually erased
    // even though the server still has it.
    const calls: number[] = [];
    let resolveFirst: (() => void) | null = null;
    const onSave = vi.fn().mockImplementation((v: number) => {
      calls.push(v);
      if (calls.length === 1) {
        return new Promise<void>((res) => {
          resolveFirst = res;
        });
      }
      // The queued save (13) gets rejected.
      return Promise.reject(new Error(`server hated ${v}`));
    });

    function StaticServerField() {
      const [serverValue] = useState(10);
      const field = useDraftField<number>({
        name: 'ST',
        serverValue,
        parse: (s) => {
          const n = Number(s);
          if (!Number.isFinite(n) || !Number.isInteger(n)) throw new Error('integer only');
          return n;
        },
        format: (v) => String(v),
        onSave,
      });
      return <input aria-label="ST" className={DRAFT_FIELD_CLASS} {...field.inputProps} />;
    }

    render(
      <Wrap>
        <StaticServerField />
      </Wrap>,
    );
    const input = screen.getByLabelText('ST') as HTMLInputElement;

    // First save (slow): 10 -> 12.
    fireEvent.change(input, { target: { value: '12' } });
    fireEvent.blur(input);
    await waitFor(() => expect(onSave).toHaveBeenCalledTimes(1));

    // Queue 13 while 12 is still in flight.
    fireEvent.change(input, { target: { value: '13' } });
    fireEvent.blur(input);
    expect(onSave).toHaveBeenCalledTimes(1);

    // Release the first save (12 succeeds), queued 13 fires next and
    // is rejected.
    await act(async () => {
      resolveFirst?.();
    });

    await waitFor(() => expect(onSave).toHaveBeenCalledTimes(2));
    expect(calls).toEqual([12, 13]);
    // Rollback target MUST be 12 (the durably saved value), NOT 10
    // (the pre-save committed value).
    await waitFor(() => expect(input.value).toBe('12'));
    expect(screen.getByText(/Couldn't save ST — server hated 13/)).toBeInTheDocument();
  });

  it('serializes nullable saves: null in flight does not bypass the queue', async () => {
    // Regression: when V can be null (nullable fields like player name),
    // setting `inflightRef.current = null` to mean "saving null" used to
    // collide with `=== null` meaning "no save in flight", letting a
    // second commit slip through as a parallel PATCH.  The wrapper
    // sentinel keeps the in-flight flag distinct from the value.
    const calls: Array<string | null> = [];
    let resolveFirst: (() => void) | null = null;
    const onSave = vi.fn().mockImplementation((v: string | null) => {
      calls.push(v);
      if (calls.length === 1) {
        return new Promise<void>((res) => {
          resolveFirst = res;
        });
      }
      return Promise.resolve();
    });

    function NullableField() {
      const [serverValue, setServerValue] = useState<string | null>('Alice');
      const wrappedSave = async (v: string | null) => {
        await onSave(v);
        setServerValue(v);
      };
      const field = useDraftField<string | null>({
        name: 'player',
        serverValue,
        parse: (s) => (s.trim().length === 0 ? null : s.trim()),
        format: (v) => v ?? '',
        onSave: wrappedSave,
      });
      return <input aria-label="player" className={DRAFT_FIELD_CLASS} {...field.inputProps} />;
    }

    render(
      <Wrap>
        <NullableField />
      </Wrap>,
    );
    const input = screen.getByLabelText('player') as HTMLInputElement;

    // First commit: clear the field — saves null (slow).
    fireEvent.change(input, { target: { value: '' } });
    fireEvent.blur(input);
    await waitFor(() => expect(onSave).toHaveBeenCalledTimes(1));
    expect(calls).toEqual([null]);

    // Second commit on same field while the null save is still pending.
    // With a buggy null-as-sentinel the second commit would bypass the
    // queue and fire a parallel PATCH; with the wrapper sentinel it
    // stays queued.
    fireEvent.change(input, { target: { value: 'Bob' } });
    fireEvent.blur(input);
    expect(onSave).toHaveBeenCalledTimes(1);

    await act(async () => {
      resolveFirst?.();
    });

    await waitFor(() => expect(onSave).toHaveBeenCalledTimes(2));
    expect(calls).toEqual([null, 'Bob']);
    await waitFor(() => expect(input.value).toBe('Bob'));
  });

  it('reads the durable rollback value when the server prop still has the optimistic value', async () => {
    function ReconciledField() {
      const field = useDraftField<number>({
        name: 'ST',
        serverValue: 12,
        parse: Number,
        format: String,
        onSave: vi.fn().mockResolvedValue(undefined),
        flashKey: 'character:test:st',
        readRollbackValue: async () => 10,
      });
      return <input aria-label="ST" className={DRAFT_FIELD_CLASS} {...field.inputProps} />;
    }

    render(
      <Wrap>
        <ReconciledField />
      </Wrap>,
    );
    const input = screen.getByLabelText('ST') as HTMLInputElement;
    expect(input.value).toBe('12');

    act(() => flashBus.emit({ key: 'character:test:st', reason: 'rejected' }));

    await waitFor(() => expect(input.value).toBe('10'));
    expect(input.dataset.flashing).toBe('true');
  });

  it('does not let a delayed rollback read overwrite a later same-field commit or another field edit', async () => {
    let resolveRollbackRead: ((value: number) => void) | null = null;
    const callsA: number[] = [];
    const callsB: number[] = [];

    function ReconciledFields() {
      const [serverA, setServerA] = useState(10);
      const fieldA = useDraftField<number>({
        name: 'ST',
        serverValue: serverA,
        parse: Number,
        format: String,
        onSave: async (value) => {
          callsA.push(value);
          setServerA(value);
        },
        flashKey: 'character:test:st',
        readRollbackValue: () =>
          new Promise<number>((resolve) => {
            resolveRollbackRead = resolve;
          }),
      });
      const fieldB = useDraftField<number>({
        name: 'DX',
        serverValue: 10,
        parse: Number,
        format: String,
        onSave: async (value) => {
          callsB.push(value);
        },
      });
      return (
        <>
          <input aria-label="ST" className={DRAFT_FIELD_CLASS} {...fieldA.inputProps} />
          <input aria-label="DX" className={DRAFT_FIELD_CLASS} {...fieldB.inputProps} />
        </>
      );
    }

    render(
      <Wrap>
        <ReconciledFields />
      </Wrap>,
    );
    const inputA = screen.getByLabelText('ST') as HTMLInputElement;
    const inputB = screen.getByLabelText('DX') as HTMLInputElement;

    fireEvent.change(inputA, { target: { value: '12' } });
    fireEvent.blur(inputA);
    await waitFor(() => expect(callsA).toEqual([12]));

    act(() => flashBus.emit({ key: 'character:test:st', reason: 'rejected' }));
    await waitFor(() => expect(resolveRollbackRead).not.toBeNull());

    fireEvent.change(inputA, { target: { value: '15' } });
    fireEvent.blur(inputA);
    fireEvent.change(inputB, { target: { value: '14' } });
    fireEvent.blur(inputB);
    await waitFor(() => {
      expect(callsA).toEqual([12, 15]);
      expect(callsB).toEqual([14]);
    });

    await act(async () => {
      resolveRollbackRead?.(10);
    });

    expect(inputA.value).toBe('15');
    expect(inputB.value).toBe('14');
  });
  it('retains a newer unblurred edit when an older save fails', async () => {
    let reject!: (error: Error) => void;
    const onSave = vi
      .fn()
      .mockImplementationOnce(
        () =>
          new Promise<void>((_, fail) => {
            reject = fail;
          }),
      )
      .mockResolvedValue(undefined);
    render(
      <Wrap>
        <NumericField name="ST" initial={10} onSave={onSave} />
      </Wrap>,
    );
    const input = screen.getByLabelText('ST');
    fireEvent.change(input, { target: { value: '12' } });
    fireEvent.blur(input);
    fireEvent.change(input, { target: { value: '14' } });
    await act(async () => reject(new Error('Rejected 12')));
    expect(input).toHaveValue('14');
    expect(input).toHaveAttribute('data-flashing', 'true');
    expect(screen.getByText("Couldn't save ST — Rejected 12")).toBeVisible();
    fireEvent.blur(input);
    await waitFor(() => expect(onSave.mock.calls).toEqual([[12], [14]]));
    expect(input).toHaveValue('14');
  });

  it('does not replace newer typing with an older queued value after failure', async () => {
    let reject!: (error: Error) => void;
    let finish!: () => void;
    const onSave = vi
      .fn()
      .mockImplementationOnce(
        () =>
          new Promise<void>((_, fail) => {
            reject = fail;
          }),
      )
      .mockImplementationOnce(
        () =>
          new Promise<void>((resolve) => {
            finish = resolve;
          }),
      )
      .mockResolvedValue(undefined);
    render(
      <Wrap>
        <NumericField name="ST" initial={10} onSave={onSave} />
      </Wrap>,
    );
    const input = screen.getByLabelText('ST');
    for (const value of ['12', '13']) {
      fireEvent.change(input, { target: { value } });
      fireEvent.blur(input);
    }
    fireEvent.change(input, { target: { value: '14' } });
    await act(async () => reject(new Error('Rejected 12')));
    await waitFor(() => expect(onSave.mock.calls).toEqual([[12], [13]]));
    expect(input).toHaveValue('14');
    await act(async () => finish());
    expect(input).toHaveValue('14');
    fireEvent.blur(input);
    await waitFor(() => expect(onSave.mock.calls).toEqual([[12], [13], [14]]));
  });

  it('advances durable knowledge while retaining a dirty draft', async () => {
    const onSave = vi.fn().mockResolvedValue(undefined);
    function Field({ value }: { value: string }) {
      const field = useDraftField({ name: 'Name', serverValue: value, onSave });
      return <input aria-label="Name" {...field.inputProps} />;
    }
    const view = render(
      <Wrap>
        <Field value="A" />
      </Wrap>,
    );
    const input = screen.getByLabelText('Name');
    fireEvent.change(input, { target: { value: 'B' } });
    view.rerender(
      <Wrap>
        <Field value="C" />
      </Wrap>,
    );
    expect(input).toHaveValue('B');
    fireEvent.change(input, { target: { value: 'A' } });
    fireEvent.blur(input);
    await waitFor(() => expect(onSave).toHaveBeenCalledWith('A'));
    expect(input).toHaveValue('A');
  });

  it('refreshes the rejected baseline even while newer raw text is protected', async () => {
    let stored = 'A';
    const onSave = vi.fn(async (value: string) => {
      stored = value;
    });
    function Field() {
      const field = useDraftField({
        name: 'Name',
        serverValue: 'A',
        onSave,
        flashKey: 'character:test:name',
        readRollbackValue: async () => stored,
      });
      return <input aria-label="Name" {...field.inputProps} />;
    }
    render(
      <Wrap>
        <Field />
      </Wrap>,
    );
    const input = screen.getByLabelText('Name');
    fireEvent.change(input, { target: { value: 'Rejected' } });
    fireEvent.blur(input);
    await waitFor(() => expect(stored).toBe('Rejected'));
    fireEvent.change(input, { target: { value: 'Newer' } });
    stored = 'A';
    await act(async () => flashBus.emit({ key: 'character:test:name', reason: 'rejected' }));
    expect(input).toHaveValue('Newer');
    // Recommitting the same rejected value must not be mistaken for a no-op.
    fireEvent.change(input, { target: { value: 'Rejected' } });
    fireEvent.blur(input);
    await waitFor(() => expect(onSave.mock.calls).toEqual([['Rejected'], ['Rejected']]));
    expect(stored).toBe('Rejected');
  });

  it('retains retryable text when the rollback reader fails', async () => {
    let failRead = false;
    let stored = 10;
    const read = vi.fn(async () => {
      if (failRead) throw new Error('Storage unavailable');
      return stored;
    });
    const save = vi.fn(async (value: number) => {
      stored = value;
    });
    function Field() {
      const field = useDraftField({
        name: 'ST',
        serverValue: 10,
        parse: Number,
        onSave: save,
        persistOnCommit: true,
        flashKey: 'character:test:st',
        readRollbackValue: read,
      });
      return <input aria-label="ST" {...field.inputProps} />;
    }
    render(
      <Wrap>
        <Field />
      </Wrap>,
    );
    const input = screen.getByLabelText('ST');
    await waitFor(() => expect(read).toHaveBeenCalledTimes(1));
    fireEvent.change(input, { target: { value: '12' } });
    fireEvent.blur(input);
    await waitFor(() => expect(read).toHaveBeenCalledTimes(2));
    failRead = true;
    stored = 10;
    await act(async () => flashBus.emit({ key: 'character:test:st', reason: 'rejected' }));
    expect(input).toHaveValue('12');
    expect(screen.getByText("Couldn't refresh ST — Storage unavailable")).toBeVisible();
    failRead = false;
    fireEvent.blur(input);
    await waitFor(() => expect(save.mock.calls).toEqual([[12], [12]]));
    expect(stored).toBe(12);
  });

  it('does not apply a delayed read after the originating field changes', async () => {
    let finish!: (value: string) => void;
    const saveA = vi.fn().mockResolvedValue(undefined);
    const saveB = vi.fn().mockResolvedValue(undefined);
    function Field({ id }: { id: string }) {
      const field = useDraftField({
        name: 'Name',
        serverValue: id,
        onSave: id === 'A' ? saveA : saveB,
        persistOnCommit: true,
        flashKey: 'character:shared:activeEffects',
        scopeKey: `character:shared:activeEffects:${id}:notes`,
        readRollbackValue:
          id === 'A'
            ? () =>
                new Promise<string>((resolve) => {
                  finish = resolve;
                })
            : async () => 'B',
      });
      return <input aria-label="Name" {...field.inputProps} />;
    }
    const view = render(
      <Wrap>
        <Field id="A" />
      </Wrap>,
    );
    view.rerender(
      <Wrap>
        <Field id="B" />
      </Wrap>,
    );
    await act(async () => finish('Old A'));
    const input = screen.getByLabelText('Name');
    expect(input).toHaveValue('B');
    fireEvent.change(input, { target: { value: 'New B' } });
    fireEvent.blur(input);
    await waitFor(() => expect(saveB).toHaveBeenCalledWith('New B'));
    expect(saveA).not.toHaveBeenCalled();
  });
  it('reconciles a rejection that arrives before the local enqueue resolves', async () => {
    let stored = 10;
    let finish!: () => void;
    function Field() {
      const field = useDraftField({
        name: 'ST',
        serverValue: 10,
        parse: Number,
        flashKey: 'character:fast:st',
        persistOnCommit: true,
        readRollbackValue: async () => stored,
        onSave: async (value) => {
          stored = value;
          await new Promise<void>((resolve) => {
            finish = resolve;
          });
        },
      });
      return <input aria-label="ST" {...field.inputProps} />;
    }
    render(
      <Wrap>
        <Field />
      </Wrap>,
    );
    const input = screen.getByLabelText('ST');
    fireEvent.change(input, { target: { value: '12' } });
    fireEvent.blur(input);
    await act(async () => {
      stored = 10;
      flashBus.emit({ key: 'character:fast:st', reason: 'rejected' });
      finish();
    });
    await waitFor(() => expect(input).toHaveValue('10'));
    expect(input).toHaveAttribute('data-flashing', 'true');
    fireEvent.change(input, { target: { value: '12' } });
    fireEvent.blur(input);
    expect(stored).toBe(12);
    await act(async () => finish());
    await waitFor(() => expect(input).toHaveValue('12'));
  });

  it('drains a committed follow-up after unmount', async () => {
    let finish!: () => void;
    const save = vi
      .fn()
      .mockImplementationOnce(
        () =>
          new Promise<void>((resolve) => {
            finish = resolve;
          }),
      )
      .mockResolvedValue(undefined);
    const view = render(
      <Wrap>
        <NumericField name="ST" initial={10} onSave={save} />
      </Wrap>,
    );
    const input = screen.getByLabelText('ST');
    fireEvent.change(input, { target: { value: '12' } });
    fireEvent.blur(input);
    fireEvent.change(input, { target: { value: '14' } });
    fireEvent.blur(input);
    view.unmount();
    await act(async () => finish());
    await waitFor(() => expect(save.mock.calls).toEqual([[12], [14]]));
  });

  it('drains the original entity queue independently after a field switches', async () => {
    let finish!: () => void;
    const saveA = vi
      .fn()
      .mockImplementationOnce(
        () =>
          new Promise<void>((resolve) => {
            finish = resolve;
          }),
      )
      .mockResolvedValue(undefined);
    const saveB = vi.fn().mockResolvedValue(undefined);
    function Field({ id }: { id: string }) {
      const field = useDraftField({
        name: 'Name',
        serverValue: id,
        flashKey: 'character:shared:activeEffects',
        scopeKey: `character:shared:activeEffects:${id}:notes`,
        onSave: id === 'A' ? saveA : saveB,
      });
      return <input aria-label="Name" {...field.inputProps} />;
    }
    const view = render(
      <Wrap>
        <Field id="A" />
      </Wrap>,
    );
    const input = screen.getByLabelText('Name');
    fireEvent.change(input, { target: { value: 'A1' } });
    fireEvent.blur(input);
    fireEvent.change(input, { target: { value: 'A2' } });
    fireEvent.blur(input);
    view.rerender(
      <Wrap>
        <Field id="B" />
      </Wrap>,
    );
    fireEvent.change(input, { target: { value: 'B1' } });
    fireEvent.blur(input);
    await waitFor(() => expect(saveB).toHaveBeenCalledWith('B1'));
    await act(async () => finish());
    await waitFor(() => expect(saveA.mock.calls).toEqual([['A1'], ['A2']]));
    expect(saveB.mock.calls).toEqual([['B1']]);
    expect(input).toHaveValue('B1');
  });
  it('accepts new edits after session replacement with unchanged field props', async () => {
    const tokens = { accessToken: 'access', refreshToken: 'refresh', accessTokenExpiresIn: 60 };
    tokenStore.write(tokens);
    let finish!: () => void;
    const save = vi
      .fn()
      .mockImplementationOnce(
        () =>
          new Promise<void>((resolve) => {
            finish = resolve;
          }),
      )
      .mockResolvedValue(undefined);
    function Field() {
      const field = useDraftField({
        name: 'Name',
        serverValue: 'A',
        flashKey: 'character:test:name',
        onSave: save,
      });
      return <input aria-label="Name" {...field.inputProps} />;
    }
    const view = render(
      <Wrap>
        <Field />
      </Wrap>,
    );
    const input = screen.getByLabelText('Name');
    fireEvent.change(input, { target: { value: 'old 1' } });
    fireEvent.blur(input);
    fireEvent.change(input, { target: { value: 'old 2' } });
    fireEvent.blur(input);
    act(() => tokenStore.write(tokens));
    await waitFor(() => expect(input).toHaveValue('A'));
    fireEvent.change(input, { target: { value: 'new' } });
    fireEvent.blur(input);
    await waitFor(() => expect(save.mock.calls).toEqual([['old 1'], ['new']]));
    await act(async () => finish());
    expect(save.mock.calls).toEqual([['old 1'], ['new']]);
    expect(input).toHaveValue('new');
    view.unmount();
    tokenStore.clear();
  });
});

describe('useDraftField Escape', () => {
  function TextField({ onSave }: { onSave: (v: string) => Promise<unknown> }) {
    const field = useDraftField<string>({ name: 'Name', serverValue: 'Saved', onSave });
    return <input aria-label="Name" className={DRAFT_FIELD_CLASS} {...field.inputProps} />;
  }

  /** Escape keydowns that reached the document (where dialogs and menus listen). */
  function watchEscapes() {
    const seen = vi.fn();
    const listener = (event: KeyboardEvent) => seen(event.key);
    document.addEventListener('keydown', listener);
    return { seen, stop: () => document.removeEventListener('keydown', listener) };
  }

  it('cancels an uncommitted edit without saving it on blur', async () => {
    const onSave = vi.fn().mockResolvedValue(undefined);
    const escapes = watchEscapes();
    render(
      <Wrap>
        <TextField onSave={onSave} />
      </Wrap>,
    );
    const input = screen.getByLabelText('Name') as HTMLInputElement;
    fireEvent.change(input, { target: { value: 'Typo' } });
    fireEvent.keyDown(input, { key: 'Escape' });
    expect(input.value).toBe('Saved');
    // The cancel consumed Escape, so an enclosing dialog stays open.
    expect(escapes.seen).not.toHaveBeenCalled();
    escapes.stop();
    fireEvent.blur(input);
    await act(async () => {});
    expect(onSave).not.toHaveBeenCalled();
  });

  it('lets Escape through when there is nothing to cancel', () => {
    const escapes = watchEscapes();
    render(
      <Wrap>
        <TextField onSave={vi.fn()} />
      </Wrap>,
    );
    fireEvent.keyDown(screen.getByLabelText('Name'), { key: 'Escape' });
    expect(escapes.seen).toHaveBeenCalledWith('Escape');
    escapes.stop();
  });

  it('never cancels a commit that is still saving; only text typed after it', async () => {
    let release!: () => void;
    const onSave = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          release = resolve;
        }),
    );
    render(
      <Wrap>
        <TextField onSave={onSave} />
      </Wrap>,
    );
    const input = screen.getByLabelText('Name') as HTMLInputElement;
    fireEvent.change(input, { target: { value: 'Committed' } });
    fireEvent.blur(input);
    expect(onSave).toHaveBeenCalledWith('Committed');
    fireEvent.change(input, { target: { value: 'Committed, then more' } });
    fireEvent.keyDown(input, { key: 'Escape' });
    expect(input.value).toBe('Committed');
    await act(async () => release());
    fireEvent.blur(input);
    await act(async () => {});
    expect(onSave).toHaveBeenCalledTimes(1);
    expect(input.value).toBe('Committed');
  });

  it('rolls back to the saved value when the commit it returned to fails', async () => {
    let reject!: (error: Error) => void;
    const onSave = vi.fn(
      () =>
        new Promise<void>((_, fail) => {
          reject = fail;
        }),
    );
    render(
      <Wrap>
        <TextField onSave={onSave} />
      </Wrap>,
    );
    const input = screen.getByLabelText('Name') as HTMLInputElement;
    fireEvent.change(input, { target: { value: 'Taken' } });
    fireEvent.blur(input);
    fireEvent.change(input, { target: { value: 'Taken again' } });
    fireEvent.keyDown(input, { key: 'Escape' });
    await act(async () => reject(new Error('name is taken')));
    await waitFor(() => expect(input.value).toBe('Saved'));
    expect(await screen.findByText(/Couldn't save Name — name is taken/)).toBeInTheDocument();
  });
});
