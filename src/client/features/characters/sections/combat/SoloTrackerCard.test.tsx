import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { getLocalDb, resetLocalDb } from '../../../../db/dexie.ts';
import { ToastProvider } from '../../../../lib/toast.tsx';
import { SoloTrackerCard } from './SoloTrackerCard.tsx';

afterEach(async () => {
  await resetLocalDb();
});

describe('SoloTrackerCard', () => {
  it('creates an isolated device-only tracker keyed by the displayed character', async () => {
    render(
      <ToastProvider>
        <SoloTrackerCard characterId="character-a" canWrite={true} />
      </ToastProvider>,
    );

    fireEvent.click(await screen.findByRole('button', { name: 'Start tracker' }));

    await waitFor(async () => {
      expect(await getLocalDb().soloEncounters.get('character-a')).toMatchObject({
        characterId: 'character-a',
        round: 1,
        combatants: [],
      });
    });
    expect(await getLocalDb().soloEncounters.get('character-b')).toBeUndefined();
  });

  it('adds template and manual effects locally without creating outbox work', async () => {
    render(
      <ToastProvider>
        <SoloTrackerCard characterId="character-a" canWrite={true} />
      </ToastProvider>,
    );
    fireEvent.click(await screen.findByRole('button', { name: 'Start tracker' }));

    fireEvent.change(await screen.findByLabelText('Effect template'), {
      target: { value: 'shock' },
    });
    expect(await screen.findByLabelText('Effect name')).toHaveValue('Shock');
    fireEvent.click(screen.getByRole('button', { name: 'Add effect' }));

    await waitFor(async () => {
      expect((await getLocalDb().soloEncounters.get('character-a'))?.effects).toMatchObject([
        { name: 'Shock', duration: { unit: 'rounds', amount: 1 }, startedAtRound: 1 },
      ]);
    });
    expect(await getLocalDb().outbox.count()).toBe(0);

    fireEvent.change(screen.getByLabelText('Effect name'), { target: { value: 'Smoke cloud' } });
    fireEvent.change(screen.getByLabelText('Effect duration'), { target: { value: 'minutes' } });
    fireEvent.change(screen.getByLabelText('Duration amount'), { target: { value: '2' } });
    fireEvent.change(screen.getByLabelText('Maintenance FP/min'), { target: { value: '1' } });
    fireEvent.click(screen.getByRole('button', { name: 'Add effect' }));

    await waitFor(async () => {
      expect((await getLocalDb().soloEncounters.get('character-a'))?.effects).toMatchObject([
        { name: 'Shock' },
        { name: 'Smoke cloud', duration: { unit: 'minutes', amount: 2 }, maintenanceCost: 1 },
      ]);
    });
    expect(await getLocalDb().outbox.count()).toBe(0);
  });

  it('keeps the draft and prevents a duplicate add while the local write is pending', async () => {
    render(
      <ToastProvider>
        <SoloTrackerCard characterId="character-a" canWrite={true} />
      </ToastProvider>,
    );
    fireEvent.click(await screen.findByRole('button', { name: 'Start tracker' }));
    await screen.findByLabelText('Solo combatant name');
    const db = getLocalDb();
    const originalPut = db.soloEncounters.put.bind(db.soloEncounters);
    let release: (() => void) | undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const put = vi
      .spyOn(db.soloEncounters, 'put')
      .mockImplementationOnce(
        (row) => gate.then(() => originalPut(row)) as ReturnType<typeof originalPut>,
      );
    fireEvent.change(screen.getByLabelText('Solo combatant name'), { target: { value: 'Scout' } });
    fireEvent.click(screen.getByRole('button', { name: 'Add' }));
    expect(screen.getByLabelText('Solo combatant name')).toHaveValue('Scout');
    expect(screen.getByRole('button', { name: 'Adding…' })).toBeDisabled();
    fireEvent.click(screen.getByRole('button', { name: 'Adding…' }));
    release?.();
    await waitFor(async () => {
      expect((await db.soloEncounters.get('character-a'))?.combatants).toHaveLength(1);
    });
    put.mockRestore();
  });

  it('prompts for expired and overdue maintenance effects, then acknowledges and removes them locally', async () => {
    await getLocalDb().soloEncounters.put({
      characterId: 'character-a',
      round: 61,
      activeCombatantId: null,
      combatants: [],
      effects: [
        {
          id: 'expired',
          name: 'Shock',
          duration: { unit: 'rounds', amount: 1 },
          startedAtRound: 1,
          maintenanceCost: 2,
          lastMaintainedRound: 1,
        },
      ],
      updatedAt: new Date().toISOString(),
    });
    render(
      <ToastProvider>
        <SoloTrackerCard characterId="character-a" canWrite={true} />
      </ToastProvider>,
    );

    expect(
      await screen.findByText('Expired: resolve or acknowledge this effect.'),
    ).toBeInTheDocument();
    expect(screen.getByText('Maintenance due (2 FP).')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Maintain' }));
    fireEvent.click(screen.getByRole('button', { name: 'Acknowledge expiry' }));

    await waitFor(async () => {
      expect((await getLocalDb().soloEncounters.get('character-a'))?.effects[0]).toMatchObject({
        lastMaintainedRound: 61,
        expiryAcknowledgedAtRound: 61,
      });
    });
    fireEvent.click(screen.getByRole('button', { name: 'Remove Shock' }));
    await waitFor(async () =>
      expect((await getLocalDb().soloEncounters.get('character-a'))?.effects).toEqual([]),
    );
    expect(await getLocalDb().outbox.count()).toBe(0);

    fireEvent.click(await screen.findByRole('button', { name: 'Undo' }));
    await waitFor(async () =>
      expect((await getLocalDb().soloEncounters.get('character-a'))?.effects).toEqual([
        expect.objectContaining({
          id: 'expired',
          name: 'Shock',
          maintenanceCost: 2,
          lastMaintainedRound: 61,
          expiryAcknowledgedAtRound: 61,
        }),
      ]),
    );
  });

  it('explains invalid effect and combatant drafts, keeps them, and distinguishes 0 from blank', async () => {
    render(
      <ToastProvider>
        <SoloTrackerCard characterId="character-a" canWrite={true} />
      </ToastProvider>,
    );
    fireEvent.click(await screen.findByRole('button', { name: 'Start tracker' }));

    fireEvent.click(await screen.findByRole('button', { name: 'Add' }));
    expect(screen.getByRole('alert')).toHaveTextContent('Enter a combatant name.');
    expect(screen.getByLabelText('Solo combatant name')).toHaveFocus();

    fireEvent.click(screen.getByRole('button', { name: 'Add effect' }));
    expect(screen.getByText('Enter an effect name.')).toBeInTheDocument();
    expect(screen.getByLabelText('Effect name')).toHaveFocus();

    fireEvent.change(screen.getByLabelText('Effect name'), { target: { value: 'Haste' } });
    fireEvent.change(screen.getByLabelText('Duration amount'), { target: { value: '0' } });
    fireEvent.click(screen.getByRole('button', { name: 'Add effect' }));
    expect(screen.getByText('Must be at least 1.')).toBeInTheDocument();
    expect(screen.getByLabelText('Duration amount')).toHaveFocus();
    expect(screen.getByLabelText('Duration amount')).toHaveValue(0);

    fireEvent.change(screen.getByLabelText('Duration amount'), { target: { value: '' } });
    expect(screen.getByText('Enter a duration of 1 or more.')).toBeInTheDocument();

    fireEvent.change(screen.getByLabelText('Duration amount'), { target: { value: '3' } });
    fireEvent.change(screen.getByLabelText('Maintenance FP/min'), { target: { value: '1.5' } });
    fireEvent.click(screen.getByRole('button', { name: 'Add effect' }));
    expect(screen.getByText('Enter a whole number.')).toBeInTheDocument();
    expect(screen.getByLabelText('Maintenance FP/min')).toHaveFocus();
    expect((await getLocalDb().soloEncounters.get('character-a'))?.effects).toEqual([]);

    fireEvent.change(screen.getByLabelText('Maintenance FP/min'), { target: { value: '0' } });
    fireEvent.click(screen.getByRole('button', { name: 'Add effect' }));
    await waitFor(async () =>
      expect((await getLocalDb().soloEncounters.get('character-a'))?.effects).toMatchObject([
        { name: 'Haste', duration: { unit: 'rounds', amount: 3 }, maintenanceCost: 0 },
      ]),
    );

    fireEvent.change(screen.getByLabelText('Effect name'), { target: { value: 'Blur' } });
    fireEvent.click(screen.getByRole('button', { name: 'Add effect' }));
    await waitFor(async () =>
      expect((await getLocalDb().soloEncounters.get('character-a'))?.effects[1]).not.toHaveProperty(
        'maintenanceCost',
      ),
    );
  });
});
