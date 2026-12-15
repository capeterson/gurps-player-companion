import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { useLayoutEffect } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { buildSpellOut } from '../../../../shared/domain/characterDetail.ts';
import type { CharacterDetail } from '../../../../shared/schemas/character.ts';
import { getLocalDb } from '../../../db/dexie.ts';
import { CastSpellDialog } from './CastSpellDialog.tsx';
import { MagicSection } from './MagicSection.tsx';
import { mockDiceFace } from './mockDiceFace.test-helper.ts';

const push = vi.fn();
vi.mock('../../../lib/toast.tsx', () => ({ useToasts: () => ({ push }) }));
const id = '0193b3c0-f1f0-7000-8000-00000000d043';
function fixture(mage = true, cost = 3, fp = 5, hp = 10) {
  const spell = buildSpellOut(
    {
      id: 'spell',
      characterId: id,
      name: 'Light',
      college: 'Light',
      points: 4,
      baseEnergyCost: cost,
      maintenanceCost: 2,
      castingTime: null,
      duration: null,
      prerequisites: null,
      notes: null,
      librarySpellId: null,
      createdAt: '',
      updatedAt: '',
    },
    10,
    0,
    'very_high',
  );
  const character = {
    id,
    derived: { hp, fp },
    combat: null,
    manaLevel: 'very_high',
    manaLevelKnown: true,
    traits: mage ? [{ name: 'Magery', level: 0 }] : [],
    inventory: [],
  } as unknown as CharacterDetail;
  return { spell, character };
}

describe('very high mana spending', () => {
  it('removes a stale roll before layout effects on a direct known-mana change', () => {
    const props = fixture();
    const client = new QueryClient();
    function AfterCommit({ changed }: { changed: boolean }) {
      useLayoutEffect(() => {
        if (changed)
          expect(screen.queryByRole('button', { name: /Roll vs \d+/ })).not.toBeInTheDocument();
      }, [changed]);
      return null;
    }
    const panel = (changed: boolean) => (
      <QueryClientProvider client={client}>
        <MagicSection
          character={{
            ...props.character,
            spells: [props.spell],
            manaLevel: changed ? 'very_high' : 'normal',
          }}
          canWrite={false}
        />
        <AfterCommit changed={changed} />
      </QueryClientProvider>
    );
    const view = render(panel(false));
    fireEvent.click(screen.getByRole('button', { name: 'Roll Light' }));
    expect(screen.getByRole('button', { name: /Roll vs \d+/ })).toBeInTheDocument();
    view.rerender(panel(true));
    expect(screen.getByRole('button', { name: 'Roll Light' })).toBeInTheDocument();
  });
  it('discards an open roll across an unknown campaign mana transition', () => {
    mockDiceFace(4);
    const props = fixture();
    const client = new QueryClient();
    const panel = (manaLevel: CharacterDetail['manaLevel'], manaLevelKnown = true) => (
      <QueryClientProvider client={client}>
        <MagicSection
          character={{ ...props.character, spells: [props.spell], manaLevel, manaLevelKnown }}
          canWrite={false}
        />
      </QueryClientProvider>
    );
    const view = render(panel('normal'));
    fireEvent.click(screen.getByRole('button', { name: 'Roll Light' }));
    expect(screen.getByRole('button', { name: /Roll vs \d+/ })).toBeInTheDocument();
    view.rerender(panel('normal', false));
    expect(screen.queryByRole('button', { name: /Roll vs \d+/ })).not.toBeInTheDocument();
    view.rerender(panel('very_high'));
    expect(screen.queryByRole('button', { name: /Roll vs \d+/ })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Roll Light' }));
    fireEvent.click(screen.getByRole('button', { name: /Roll vs \d+/ }));
    expect(screen.getByText('Critical failure')).toBeInTheDocument();
  });
  it('holds spell rolls until campaign mana is known, then applies its real failure rule', () => {
    mockDiceFace(4);
    const props = fixture();
    const client = new QueryClient();
    const view = render(
      <QueryClientProvider client={client}>
        <MagicSection
          character={{
            ...props.character,
            spells: [props.spell],
            manaLevel: 'normal',
            manaLevelKnown: false,
          }}
          canWrite={false}
        />
      </QueryClientProvider>,
    );
    expect(screen.queryByRole('button', { name: 'Roll Light' })).not.toBeInTheDocument();
    expect(screen.getByLabelText('Light level')).toHaveAttribute(
      'title',
      'Waiting for campaign mana',
    );
    view.rerender(
      <QueryClientProvider client={client}>
        <MagicSection character={{ ...props.character, spells: [props.spell] }} canWrite={false} />
      </QueryClientProvider>,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Roll Light' }));
    fireEvent.click(screen.getByRole('button', { name: /Roll vs \d+/ }));
    expect(screen.getByText('Critical failure')).toBeInTheDocument();
  });
  it('carries campaign mana from the spell table into the actual roll result', () => {
    mockDiceFace(4);
    const props = fixture();
    render(
      <QueryClientProvider client={new QueryClient()}>
        <MagicSection character={{ ...props.character, spells: [props.spell] }} canWrite={false} />
      </QueryClientProvider>,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Roll Light' }));
    fireEvent.click(screen.getByRole('button', { name: /Roll vs \d+/ }));
    expect(screen.getByText('Critical failure')).toBeInTheDocument();
    expect(screen.getByText(/turns this failure into a critical failure/)).toBeInTheDocument();
  });
  it.each([true, false])(
    'pays FP now and only reminds a mage (%s) about next-turn recovery',
    async (mage) => {
      const props = fixture(mage);
      const close = vi.fn();
      render(<CastSpellDialog {...props} onClose={close} />);
      if (!mage) expect(screen.getByText(/Without Magery/)).toBeInTheDocument();
      fireEvent.click(screen.getByRole('button', { name: 'Pay 3 energy' }));
      await waitFor(() => expect(close).toHaveBeenCalled());
      expect((await getLocalDb().characterCombat.get(id))?.currentFp).toBe(2);
      const message = push.mock.calls.at(-1)?.[0] as string;
      expect(message.includes('next turn')).toBe(mage);
      if (mage) {
        expect(message).toContain('restore 3 FP manually');
        expect(message).toContain('If spent on your turn');
      }
      expect(await getLocalDb().outbox.count()).toBe(1);
    },
  );

  it('blocks insufficient initial energy instead of borrowing a future refund', () => {
    render(<CastSpellDialog {...fixture(true, 20, 2, 3)} onClose={() => {}} />);
    expect(screen.getByRole('button', { name: 'Pay 20 energy' })).toBeDisabled();
    expect(screen.getByText('15 more needed')).toBeInTheDocument();
  });

  it('offers only carried powerstones, following the container root location and quantity', () => {
    const props = fixture(true, 20, 0, 10);
    const stone = (id: string, name: string, overrides: Record<string, unknown> = {}) => ({
      id,
      name,
      characterId: id,
      quantity: 1,
      weightLbs: 0,
      cost: 0,
      notes: null,
      parentId: null,
      externalLocation: null,
      worn: true,
      equipped: false,
      isContainer: false,
      hideawayCapacityLbs: 0,
      weightReductionPercent: 0,
      isArmor: false,
      armor: null,
      weaponData: null,
      powerstoneData: { currentEnergy: 3, maxEnergy: 5 },
      magicItemData: null,
      enchantments: [],
      libraryItemId: null,
      effectiveWeightLbs: 0,
      createdAt: '',
      updatedAt: '',
      ...overrides,
    });
    props.character.manaLevel = 'normal';
    props.character.inventory = [
      stone('carried', 'Carried Ruby'),
      stone('stashed', 'Stashed Ruby', { worn: false }),
      stone('zero', 'Empty Ruby', { quantity: 0 }),
      stone('external', 'Distant Ruby', { externalLocation: 'At home' }),
      stone('nested', 'Nested Ruby', { parentId: 'pack', worn: false }),
      stone('pack', 'Carried pack', { isContainer: true, powerstoneData: null }),
    ] as unknown as CharacterDetail['inventory'];
    const view = render(<CastSpellDialog {...props} onClose={() => {}} />);
    expect(screen.getByText('Carried Ruby (powerstone)')).toBeInTheDocument();
    expect(screen.getByText('Nested Ruby (powerstone)')).toBeInTheDocument();
    expect(screen.queryByText('Stashed Ruby (powerstone)')).not.toBeInTheDocument();
    expect(screen.queryByText('Empty Ruby (powerstone)')).not.toBeInTheDocument();
    expect(screen.queryByText('Distant Ruby (powerstone)')).not.toBeInTheDocument();
    view.rerender(
      <CastSpellDialog
        {...props}
        character={{ ...props.character, manaLevel: 'none' }}
        onClose={() => {}}
      />,
    );
    expect(
      screen.queryByRole('row', { name: /Carried Ruby \(powerstone\)/ }),
    ).not.toBeInTheDocument();
  });

  it('blocks a casting split across multiple powerstones with a rules-based error', async () => {
    const props = fixture(true, 6, 0, 10);
    props.character.manaLevel = 'normal';
    const makeStone = (stoneId: string, name: string) => ({
      id: stoneId,
      characterId: id,
      name,
      quantity: 1,
      weightLbs: 0,
      cost: 0,
      notes: null,
      parentId: null,
      externalLocation: null,
      worn: true,
      equipped: false,
      isContainer: false,
      hideawayCapacityLbs: 0,
      weightReductionPercent: 0,
      isArmor: false,
      armor: null,
      weaponData: null,
      powerstoneData: { currentEnergy: 3, maxEnergy: 3 },
      magicItemData: null,
      enchantments: [],
      libraryItemId: null,
      effectiveWeightLbs: 0,
      createdAt: '',
      updatedAt: '',
    });
    props.character.inventory = [
      makeStone('ruby', 'Ruby'),
      makeStone('opal', 'Opal'),
    ] as unknown as CharacterDetail['inventory'];
    const close = vi.fn();
    render(<CastSpellDialog {...props} onClose={close} />);
    fireEvent.change(screen.getByLabelText('Ruby (powerstone)'), { target: { value: '3' } });
    fireEvent.change(screen.getByLabelText('Opal (powerstone)'), { target: { value: '3' } });
    fireEvent.change(screen.getByLabelText('Hit Points (HP) — risky'), { target: { value: '0' } });
    expect(screen.getByLabelText('Ruby (powerstone)')).toHaveValue(3);
    expect(screen.getByLabelText('Opal (powerstone)')).toHaveValue(3);
    expect(screen.getByText(/you've allocated from 2/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Pay 6 energy' }));
    expect(close).not.toHaveBeenCalled();
    expect(push).toHaveBeenCalledWith('Use only one powerstone per casting (M69).', {
      kind: 'error',
    });
  });

  it.each(['cast', 'maintain'] as const)(
    'groups mixed-resource %s and limits recovery to personal FP',
    async (mode) => {
      const props = fixture(true, 6, 2, 10);
      props.spell.effectiveMaintenanceCost = 6;
      const stone = {
        id: 'stone',
        name: 'Ruby',
        externalLocation: null,
        characterId: id,
        powerstoneData: { currentEnergy: 3, maxEnergy: 3 },
        revision: 1,
      };
      props.character.inventory = [stone] as unknown as CharacterDetail['inventory'];
      await getLocalDb().characterInventory.put(stone as never);
      const close = vi.fn();
      render(<CastSpellDialog {...props} mode={mode} onClose={close} />);
      fireEvent.click(
        screen.getByRole('button', {
          name: mode === 'cast' ? 'Pay 6 energy' : 'Pay 6 energy',
        }),
      );
      await waitFor(() => expect(close).toHaveBeenCalled());
      expect(await getLocalDb().characterCombat.get(id)).toMatchObject({
        currentHp: 9,
        currentFp: 0,
      });
      expect((await getLocalDb().characterInventory.get('stone'))?.powerstoneData).toMatchObject({
        currentEnergy: 0,
      });
      if (mode === 'cast') expect(push.mock.calls.at(-1)?.[0]).toContain('restore 2 FP manually');
      else expect(push.mock.calls.at(-1)?.[0]).not.toContain('restore');
      const ops = await getLocalDb().outbox.toArray();
      expect(ops).toHaveLength(3);
      expect(ops.every((op) => typeof op.batchId === 'string')).toBe(true);
      expect(new Set(ops.map((op) => op.batchId)).size).toBe(1);
    },
  );

  it('charges maintenance without a next-turn recovery reminder', async () => {
    const close = vi.fn();
    render(<CastSpellDialog {...fixture()} mode="maintain" onClose={close} />);
    expect(
      screen.getByText(/FP spent maintaining a spell does not recover next turn/),
    ).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Pay 2 energy' }));
    await waitFor(() => expect(close).toHaveBeenCalled());
    expect((await getLocalDb().characterCombat.get(id))?.currentFp).toBe(3);
    expect(push.mock.calls.at(-1)?.[0]).not.toContain('restore');
  });

  it('does not generate a refund or operation for a zero discounted cost', async () => {
    const props = fixture();
    props.spell.effectiveCost = 0;
    const close = vi.fn();
    render(<CastSpellDialog {...props} onClose={close} />);
    fireEvent.click(screen.getByRole('button', { name: 'Record free cast' }));
    await waitFor(() => expect(close).toHaveBeenCalled());
    expect(await getLocalDb().outbox.count()).toBe(0);
    expect(push.mock.calls.at(-1)?.[0]).toBe('Cast Light (free).');
  });

  it('does not let a free cast spend energy and records it only with a zero allocation', async () => {
    const props = fixture();
    props.spell.effectiveCost = 0;
    const close = vi.fn();
    render(<CastSpellDialog {...props} onClose={close} />);
    const fp = screen.getByRole('spinbutton', { name: 'Fatigue Points (FP)' });
    fireEvent.change(fp, { target: { value: '1' } });
    expect(screen.getByRole('button', { name: 'Record free cast' })).toBeDisabled();
    expect(await getLocalDb().outbox.count()).toBe(0);

    fireEvent.change(fp, { target: { value: '0' } });
    expect(screen.getByRole('button', { name: 'Record free cast' })).toBeEnabled();
    fireEvent.click(screen.getByRole('button', { name: 'Record free cast' }));
    await waitFor(() => expect(close).toHaveBeenCalled());
    expect(await getLocalDb().outbox.count()).toBe(0);
    expect(await getLocalDb().characterCombat.get(id)).toBeUndefined();
    expect(push.mock.calls.at(-1)?.[0]).toBe('Cast Light (free).');
  });

  it('repeated casting before the next turn spends remaining FP without an automatic refund', async () => {
    const props = fixture(true, 3, 5, 0);
    const close = vi.fn();
    const view = render(<CastSpellDialog {...props} onClose={close} />);
    fireEvent.click(screen.getByRole('button', { name: 'Pay 3 energy' }));
    await waitFor(() => expect(close).toHaveBeenCalled());
    const combat = await getLocalDb().characterCombat.get(id);
    view.unmount();
    render(
      <CastSpellDialog
        {...props}
        character={{ ...props.character, combat } as CharacterDetail}
        onClose={close}
      />,
    );
    expect(screen.getByRole('button', { name: 'Pay 3 energy' })).toBeDisabled();
    expect(screen.getByText('1 more needed')).toBeInTheDocument();
    expect(combat?.currentFp).toBe(2);
  });
});
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

describe('powered magic item casting', () => {
  it('pays the item energy from FP without a caster recovery reminder', async () => {
    const { character } = fixture(true, 3, 5, 10);
    const item = {
      id: 'talisman',
      name: 'Sun talisman',
    } as unknown as CharacterDetail['inventory'][number];
    const data = {
      spellName: 'Sunlight',
      spellSkillLevel: 14,
      mode: 'powered' as const,
      energyCost: 2,
    };
    const close = vi.fn();
    render(<CastSpellDialog character={character} itemSource={{ item, data }} onClose={close} />);
    const dialog = screen.getByRole('dialog', { name: 'Cast Sunlight from Sun talisman' });
    expect(dialog).toHaveTextContent('From Sun talisman · skill 14');
    expect(screen.queryByText(/restore .* FP/)).not.toBeInTheDocument();
    expect(screen.queryByText(/Rule of 16/)).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Pay 2 energy' }));
    await waitFor(() => expect(close).toHaveBeenCalled());
    expect((await getLocalDb().characterCombat.get(id))?.currentFp).toBe(3);
    expect(push.mock.calls.at(-1)?.[0]).toBe('Cast Sunlight from Sun talisman for 2 energy.');
  });
});

describe('magic item without a recorded cost', () => {
  it('asks for the energy cost instead of offering a free cast', () => {
    const { character } = fixture(true, 3, 5, 10);
    const item = {
      id: 'ring',
      name: 'Plain ring',
    } as unknown as CharacterDetail['inventory'][number];
    const data = { spellName: 'Sunlight', spellSkillLevel: 14, mode: 'powered' as const };
    render(
      <CastSpellDialog character={character} itemSource={{ item, data }} onClose={() => {}} />,
    );
    expect(screen.getByText(/no recorded cost/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Record free cast' })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Enter energy cost' })).toBeDisabled();
    fireEvent.change(screen.getByRole('spinbutton', { name: 'Energy to spend' }), {
      target: { value: '2' },
    });
    expect(screen.getByRole('button', { name: 'Pay 2 energy' })).toBeEnabled();
  });
});

describe('raw numeric drafts', () => {
  it('keeps a blank or fractional energy draft visible, flags it and blocks payment', () => {
    render(<CastSpellDialog {...fixture()} onClose={() => {}} />);
    const energy = screen.getByRole('spinbutton', { name: 'Energy to spend' });
    fireEvent.change(energy, { target: { value: '' } });
    expect(energy).toHaveValue(null);
    expect(screen.getByRole('alert')).toHaveTextContent('Enter 0 or more energy.');
    expect(screen.getByRole('button', { name: 'Enter energy cost' })).toBeDisabled();
    expect(screen.queryByRole('button', { name: 'Record free cast' })).not.toBeInTheDocument();
    fireEvent.change(energy, { target: { value: '1.5' } });
    expect(energy).toHaveValue(1.5);
    expect(screen.getByRole('alert')).toHaveTextContent('Enter a whole number.');
    fireEvent.change(energy, { target: { value: '1000' } });
    expect(screen.getByRole('alert')).toHaveTextContent('Must be at most 999.');
    fireEvent.change(energy, { target: { value: '0' } });
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Record free cast' })).toBeEnabled();
  });

  it('does not clamp an over-available spend; it shows the limit and blocks Pay', () => {
    render(<CastSpellDialog {...fixture()} onClose={() => {}} />);
    const fp = screen.getByRole('spinbutton', { name: 'Fatigue Points (FP)' });
    fireEvent.change(fp, { target: { value: '99' } });
    expect(fp).toHaveValue(99);
    expect(screen.getByRole('alert')).toHaveTextContent(/Must be at most/);
    expect(screen.getByRole('button', { name: 'Pay 3 energy' })).toBeDisabled();
    fireEvent.change(fp, { target: { value: '' } });
    expect(fp).toHaveValue(null);
    expect(screen.getByRole('alert')).toHaveTextContent('Enter 0 for none.');
    fireEvent.change(fp, { target: { value: '3' } });
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Pay 3 energy' })).toBeEnabled();
  });
});
