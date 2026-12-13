/**
 * RollSheet — the dice roller. Math.random is mocked so `roll3d6`
 * produces a deterministic result; the modifier stepper and preset
 * chips are exercised through the effective-target display.
 */

import { fireEvent, render, renderHook, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { RollHistoryPanel } from './RollHistoryPanel.tsx';
import { RollSheet } from './RollSheet.tsx';
import { __resetRollHistoryForTests, useRollHistory } from './rollHistory.ts';
import type { RollRequest } from './rollTypes.ts';

afterEach(() => {
  vi.restoreAllMocks();
  __resetRollHistoryForTests();
});

describe('RollSheet', () => {
  it.each([0.5, 0.99])('offers incoming damage after a failed defense (dice %s)', (random) => {
    vi.spyOn(Math, 'random').mockReturnValue(random);
    const onClose = vi.fn();
    const onIncomingDamage = vi.fn();
    render(
      <RollSheet
        request={{ label: 'Dodge', baseTarget: 9, onIncomingDamage }}
        characterId="char-1"
        onClose={onClose}
      />,
    );
    expect(screen.queryByRole('button', { name: 'Incoming damage…' })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Roll vs 9' }));
    expect(screen.getByText(/^Failure · margin/)).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: 'Incoming damage…' }));
    expect(onClose).toHaveBeenCalledOnce();
    expect(onIncomingDamage).toHaveBeenCalledOnce();
    expect(onClose.mock.invocationCallOrder[0]).toBeLessThan(
      onIncomingDamage.mock.invocationCallOrder[0] ?? 0,
    );
    fireEvent.click(screen.getByLabelText('Increase modifier'));
    expect(screen.queryByRole('button', { name: 'Incoming damage…' })).not.toBeInTheDocument();
  });

  it.each([
    ['successful defense', 0, true],
    ['failed skill check', 0.99, false],
  ] as const)('does not offer incoming damage for a %s', (_label, random, defense) => {
    vi.spyOn(Math, 'random').mockReturnValue(random);
    render(
      <RollSheet
        request={{
          label: defense ? 'Dodge' : 'Broadsword',
          baseTarget: 9,
          ...(defense ? { onIncomingDamage: vi.fn() } : {}),
        }}
        characterId="char-1"
        onClose={() => {}}
      />,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Roll vs 9' }));
    expect(screen.getByText(defense ? /^Success · margin/ : /^Failure · margin/)).toBeVisible();
    expect(screen.queryByRole('button', { name: 'Incoming damage…' })).not.toBeInTheDocument();
  });

  it.each([
    ['very_high', 0.5, 10, 'failure', 'turns this failure into a critical failure'],
    ['very_high', 0.99, 10, 'failure', 'spectacular disaster'],
    ['normal', 0.5, 10, null, null],
    ['very_high', 0, 10, 'success', null],
  ] as const)(
    'resolves and records spell outcomes in %s mana (dice %s)',
    (mana, random, target, crit, notice) => {
      vi.spyOn(Math, 'random').mockReturnValue(random);
      const view = render(
        <RollSheet
          request={{ label: 'Light', baseTarget: target, spellManaLevel: mana }}
          characterId="mage"
          onClose={() => {}}
        />,
      );
      const history = renderHook(() => useRollHistory('mage'));
      fireEvent.click(screen.getByRole('button', { name: 'Roll vs 10' }));
      expect(history.result.current[0]?.crit).toBe(crit);
      expect(history.result.current[0]?.manaDisaster).toBe(notice === 'spectacular disaster');
      if (notice) expect(screen.getByText(new RegExp(notice))).toBeInTheDocument();
      else expect(screen.queryByText(/Very high mana/)).not.toBeInTheDocument();
      const stored = localStorage.getItem('gurps:rollHistory:mage');
      if (!stored) throw new Error('Missing persisted roll');
      view.unmount();
      history.unmount();
      __resetRollHistoryForTests();
      localStorage.setItem('gurps:rollHistory:mage', stored);
      render(<RollHistoryPanel characterId="mage" />);
      expect(Boolean(screen.queryByText('disaster'))).toBe(notice === 'spectacular disaster');
      if (notice === 'spectacular disaster')
        expect(screen.getByText('disaster')).toHaveAttribute(
          'title',
          'Very high mana: critical failure and spectacular disaster',
        );
      else if (crit === 'failure') expect(screen.getByText('crit fail')).toBeInTheDocument();
    },
  );

  it('rolls 3d6 against the effective target and shows total/margin/crit', () => {
    // Math.random() -> 0 for every die => floor(0*6)+1 = 1,1,1 => total 3,
    // which B556 always calls a critical success regardless of skill.
    vi.spyOn(Math, 'random').mockReturnValue(0);
    const request: RollRequest = { label: 'Broadsword', baseTarget: 12 };
    render(<RollSheet request={request} characterId="char-1" onClose={() => {}} />);

    fireEvent.click(screen.getByRole('button', { name: 'Roll vs 12' }));

    expect(screen.getByText('3')).toBeInTheDocument(); // total
    expect(screen.getByText(/margin \+9/)).toBeInTheDocument(); // 12 - 3
    expect(screen.getByText('Critical success')).toBeInTheDocument();
    expect(screen.getByText('vs 12')).toBeInTheDocument(); // rolled-against target
  });

  it('clears the result when the modifier changes after a roll', () => {
    vi.spyOn(Math, 'random').mockReturnValue(0);
    const request: RollRequest = { label: 'Broadsword', baseTarget: 12 };
    render(<RollSheet request={request} characterId="char-1" onClose={() => {}} />);

    fireEvent.click(screen.getByRole('button', { name: 'Roll vs 12' }));
    expect(screen.getByText('vs 12')).toBeInTheDocument();

    fireEvent.click(screen.getByLabelText('Increase modifier'));

    expect(screen.queryByText('vs 12')).not.toBeInTheDocument();
    expect(screen.queryByText('Critical success')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Roll vs 13' })).toBeInTheDocument();
  });

  it('the modifier stepper changes the effective target display', () => {
    const request: RollRequest = { label: 'Dodge', baseTarget: 10 };
    render(<RollSheet request={request} characterId="char-1" onClose={() => {}} />);

    expect(screen.getByLabelText('Effective target 10')).toBeInTheDocument();

    fireEvent.click(screen.getByLabelText('Increase modifier'));
    fireEvent.click(screen.getByLabelText('Increase modifier'));
    expect(screen.getByLabelText('Effective target 12')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Reset' }));
    expect(screen.getByLabelText('Effective target 10')).toBeInTheDocument();
  });

  it('a preset chip applies its modifier, and tapping it again clears it', () => {
    const request: RollRequest = {
      label: 'Broadsword',
      baseTarget: 14,
      presets: [
        { label: 'Torso (0)', mod: 0 },
        { label: 'Skull (−7)', mod: -7 },
      ],
    };
    render(<RollSheet request={request} characterId="char-1" onClose={() => {}} />);

    fireEvent.click(screen.getByText('Skull (−7)'));
    expect(screen.getByLabelText('Effective target 7')).toBeInTheDocument();

    fireEvent.click(screen.getByText('Skull (−7)'));
    expect(screen.getByLabelText('Effective target 14')).toBeInTheDocument();
  });

  it('allows a range-penalty preset deeper than −10 without clamping', () => {
    const request: RollRequest = {
      label: 'Longbow',
      baseTarget: 14,
      presets: [{ label: '150 yd (−11)', mod: -11 }],
    };
    render(<RollSheet request={request} characterId="char-1" onClose={() => {}} />);

    fireEvent.click(screen.getByText('150 yd (−11)'));
    expect(screen.getByLabelText('Effective target 3')).toBeInTheDocument();
  });

  it('combines range, multiple Aim seconds, hit location, and Other without exceeding weapon Max', () => {
    const request: RollRequest = {
      label: 'Guns/Pistol',
      baseTarget: 24,
      attack: {
        ranged: true,
        range: { halfDamageYards: 100, maxYards: 150, minimumYards: null },
        accuracy: 3,
        canTargetVitals: true,
      },
    };
    render(<RollSheet request={request} characterId="char-1" onClose={() => {}} />);
    expect(screen.getByText('Max 150 yd')).toBeVisible();
    expect(screen.getByRole('button', { name: 'Torso +0', pressed: true })).toBeVisible();
    expect(screen.getByRole('button', { name: 'Vitals -3' })).toBeEnabled();
    expect(screen.getByRole('button', { name: 'Eyes -9' })).toBeEnabled();
    expect(screen.getByRole('button', { name: 'Roll vs 24' })).toHaveFocus();
    fireEvent.change(screen.getByLabelText('Distance'), { target: { value: '100' } });
    expect(screen.getByText(/Half damage at this distance/)).toBeVisible();
    fireEvent.click(screen.getByLabelText('Next range band'));
    expect(screen.getByLabelText('Next range band')).toBeDisabled();
    expect(screen.getByLabelText('Distance')).toHaveValue(150);
    expect(screen.getByRole('button', { name: 'Roll vs 13' })).toBeVisible();
    fireEvent.change(screen.getByLabelText('Distance'), { target: { value: '30' } });
    expect(screen.getByRole('button', { name: 'Roll vs 17' })).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: '3+ sec' }));
    expect(screen.getByRole('button', { name: 'Roll vs 22' })).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: 'Skull -7' }));
    expect(screen.getByRole('button', { name: 'Skull -7', pressed: true })).toBeVisible();
    expect(screen.getByRole('button', { name: 'Torso +0', pressed: false })).toBeVisible();
    expect(screen.getByRole('button', { name: 'Roll vs 15' })).toBeVisible();
    fireEvent.click(screen.getByLabelText('Increase modifier'));
    expect(screen.getByRole('button', { name: 'Roll vs 16' })).toBeVisible();
    fireEvent.change(screen.getByLabelText('Distance'), { target: { value: '151' } });
    expect(screen.getByRole('button', { name: 'Enter a valid distance' })).toBeDisabled();
    expect(screen.getByRole('alert')).toHaveTextContent('Beyond maximum range of 150 yd');
  });

  it('respects a partial first and last band without changing an out-of-range remembered distance', () => {
    const request = {
      label: 'Range',
      baseTarget: 16,
      attack: {
        ranged: true,
        range: { minimumYards: 8, maxYards: 24, halfDamageYards: 22 },
        accuracy: 1,
        canTargetVitals: false,
      },
    };
    render(
      <RollSheet request={request} lastDistance={37} characterId="char-1" onClose={() => {}} />,
    );
    const input = screen.getByLabelText('Distance');
    const previous = screen.getByLabelText('Previous range band');
    const next = screen.getByLabelText('Next range band');
    expect(input).toHaveValue(37);
    expect(screen.getByRole('alert')).toHaveTextContent('Beyond maximum range of 24 yd');
    fireEvent.click(previous);
    expect(input).toHaveValue(24);
    fireEvent.change(input, { target: { value: '21.5' } });
    expect(next).toBeDisabled();
    expect(screen.queryByText(/Half damage at this distance/)).toBeNull();
    fireEvent.click(previous);
    expect(input).toHaveValue(20);
    fireEvent.click(next);
    expect(input).toHaveValue(24);
    fireEvent.change(input, { target: { value: '7' } });
    expect(screen.getByRole('alert')).toHaveTextContent('Minimum range is 8 yd');
    fireEvent.click(next);
    expect(input).toHaveValue(8);
    expect(previous).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Roll vs 12' })).toBeEnabled();
  });

  it('keeps an empty draft and computes the penalty even without known limits', () => {
    const request = {
      label: 'Range',
      baseTarget: 16,
      attack: { ranged: true, range: null, accuracy: 1, canTargetVitals: false },
    };
    render(<RollSheet request={request} characterId="char-1" onClose={() => {}} />);
    expect(screen.getByText(/Range limits unknown/)).toBeVisible();
    const input = screen.getByLabelText('Distance');
    fireEvent.change(input, { target: { value: '' } });
    expect(input).toHaveValue(null);
    expect(screen.getByRole('button', { name: 'Enter a valid distance' })).toBeDisabled();
    fireEvent.change(input, { target: { value: '24' } });
    expect(screen.getByText(/24 yd -7 · Aim/)).toBeVisible();
    expect(screen.getByRole('button', { name: 'Roll vs 9' })).toBeEnabled();
    fireEvent.click(screen.getByLabelText('Next range band'));
    expect(input).toHaveValue(50);
  });

  it('blocks the modified attack at -2 and 2, but permits 3 without clamping', () => {
    const request = {
      label: 'Reed Shot',
      baseTarget: 15,
      attack: {
        ranged: true,
        range: { minimumYards: null, maxYards: 154, halfDamageYards: 99 },
        accuracy: 4,
        canTargetVitals: true,
      },
    };
    render(<RollSheet request={request} characterId="char-1" onClose={() => {}} />);
    fireEvent.change(screen.getByLabelText('Distance'), { target: { value: '154' } });
    fireEvent.click(screen.getByRole('button', { name: '1 sec' }));
    fireEvent.click(screen.getByRole('button', { name: 'Eyes -9' }));
    const blocked = screen.getByRole('button', {
      name: 'Skill -2 — minimum 3 to attack',
    });
    expect(blocked).toBeDisabled();
    fireEvent.click(blocked);
    expect(screen.queryByText('vs -2')).toBeNull();
    for (let i = 0; i < 4; i++) fireEvent.click(screen.getByLabelText('Increase modifier'));
    expect(screen.getByRole('button', { name: /Skill 2 —/ })).toBeDisabled();
    fireEvent.click(screen.getByLabelText('Increase modifier'));
    fireEvent.click(screen.getByRole('button', { name: 'Roll vs 3' }));
    expect(screen.getByText('vs 3')).toBeVisible();
  });

  it('rolls torso immediately and retargets melee attacks without losing Other', () => {
    const request: RollRequest = {
      label: 'Staff',
      baseTarget: 14,
      attack: { ranged: false, range: null, accuracy: 0, canTargetVitals: false },
    };
    render(<RollSheet request={request} characterId="char-1" onClose={() => {}} />);
    expect(screen.queryByRole('button', { name: /Choose on map|Hide map/ })).toBeNull();
    expect(screen.queryByRole('slider')).toBeNull();
    expect(screen.getByRole('button', { name: 'Vitals -3' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Eyes -9' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Torso +0', pressed: true })).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: 'Roll vs 14' }));
    expect(screen.getByText('vs 14')).toBeVisible();

    fireEvent.click(screen.getByRole('button', { name: 'Skull -7' }));
    expect(screen.queryByText('vs 14')).toBeNull();
    expect(screen.getByRole('button', { name: 'Roll vs 7' })).toBeEnabled();
    fireEvent.click(screen.getByLabelText('Increase modifier'));
    fireEvent.click(screen.getByRole('button', { name: 'Torso +0' }));
    expect(screen.getByRole('button', { name: 'Roll vs 15' })).toBeEnabled();
  });

  it('keeps sub-yard ST-multiplier Max ranges reachable', () => {
    render(
      <RollSheet
        request={{
          label: 'Tiny dart',
          baseTarget: 12,
          attack: {
            ranged: true,
            range: { halfDamageYards: null, maxYards: 0.5, minimumYards: null },
            accuracy: 0,
            canTargetVitals: false,
          },
        }}
        characterId="char-1"
        onClose={() => {}}
      />,
    );
    expect(screen.getByText('Max 0.5 yd')).toBeVisible();
    expect(screen.getByLabelText('Distance')).toHaveValue(0.5);
    expect(screen.getByRole('button', { name: 'Roll vs 12' })).toBeEnabled();
    expect(screen.getByLabelText('Previous range band')).toBeDisabled();
    expect(screen.getByLabelText('Next range band')).toBeDisabled();
  });

  it('rolls damage dice when the request carries a damage payload', () => {
    // Math.random() -> 0 => every die shows 1; 2d+1 => 1+1+1 = 3.
    vi.spyOn(Math, 'random').mockReturnValue(0);
    const request: RollRequest = {
      label: 'Broadsword damage',
      baseTarget: 0,
      damage: { dice: { dice: 2, adds: 1 }, damageType: 'cut', armorDivisor: null },
    };
    render(<RollSheet request={request} characterId="char-1" onClose={() => {}} />);

    expect(screen.getByLabelText('Damage formula 2d+1 cut')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Roll 2d+1' }));

    expect(screen.getByText('3')).toBeInTheDocument(); // total
    expect(screen.getByText('2d+1 cut')).toBeInTheDocument(); // rolled-with formula
    // No success/failure verdict on a damage roll.
    expect(screen.queryByText(/margin/)).not.toBeInTheDocument();
  });

  it('damage steppers adjust the flat adds and enforce the cut/imp minimum', () => {
    vi.spyOn(Math, 'random').mockReturnValue(0);
    const request: RollRequest = {
      label: 'Dagger damage',
      baseTarget: 0,
      damage: { dice: { dice: 1, adds: -4 }, damageType: 'imp', armorDivisor: null },
    };
    render(<RollSheet request={request} characterId="char-1" onClose={() => {}} />);

    // 1d-4 rolling a 1 => raw -3, floored to the imp minimum of 1 (B378).
    // Both the single die face and the clamped total render "1".
    fireEvent.click(screen.getByRole('button', { name: 'Roll 1d-4' }));
    expect(screen.getAllByText('1')).toHaveLength(2);

    // +1 add: formula becomes 1d-3 and the stale result clears.
    fireEvent.click(screen.getByLabelText('Increase damage adds'));
    expect(screen.getByLabelText('Damage formula 1d-3 imp')).toBeInTheDocument();
    expect(screen.queryByText('1d-4 imp')).not.toBeInTheDocument();
  });
});

it('rolls the converted preview and re-resolves situational adds from the original damage', () => {
  vi.spyOn(Math, 'random').mockReturnValue(0);
  const request: RollRequest = {
    label: 'Pride’s Remedy damage',
    baseTarget: 0,
    damage: {
      dice: { dice: 3, adds: 1 },
      unconvertedDice: { dice: 2, adds: 5 },
      damageType: 'cut',
      armorDivisor: '2',
    },
  };
  render(<RollSheet request={request} characterId="char-1" onClose={() => {}} />);
  expect(screen.getByLabelText('Damage formula 3d+1 cut (2)')).toBeVisible();
  fireEvent.click(screen.getByRole('button', { name: 'Roll 3d+1' }));
  expect(screen.getByText('3d+1 cut (2)')).toBeVisible();
  const history = renderHook(() => useRollHistory('char-1'));
  expect(history.result.current[0]).toMatchObject({ dice: [1, 1, 1], total: 4 });
  fireEvent.click(screen.getByLabelText('Increase damage adds'));
  fireEvent.click(screen.getByLabelText('Increase damage adds'));
  // 2d+5 +2 = 2d+7 -> 4d; converting already converted 3d+1 would give 3d+3.
  expect(screen.getByLabelText('Damage formula 4d cut (2)')).toBeVisible();
  fireEvent.click(screen.getByRole('button', { name: 'Roll 4d' }));
  expect(history.result.current[0]).toMatchObject({ dice: [1, 1, 1, 1], total: 4 });
});
