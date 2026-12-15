import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
import { describe, expect, it, vi } from 'vitest';
import {
  SkillReferenceCombobox,
  type SkillReferenceOption,
  skillReferenceOptions,
} from './SkillReferenceCombobox.tsx';

describe('skillReferenceOptions', () => {
  it('prefers campaign definitions over character rows for normalized conflicts', () => {
    expect(
      skillReferenceOptions(
        [{ name: 'guns', specialization: ' pistol ' }],
        [{ name: 'Guns', defaultSpecialization: 'Pistol', specializationPolicy: { kind: 'none' } }],
      ),
    ).toEqual([{ label: 'Guns/Pistol', source: 'campaign' }]);
  });
});

function renderCombobox(
  overrides: Partial<{
    value: string;
    onChange: (value: string) => void;
    onPick: (option: SkillReferenceOption) => void;
  }> = {},
) {
  const onChange = overrides.onChange ?? vi.fn();
  const onPick = overrides.onPick ?? vi.fn();
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={queryClient}>
      <SkillReferenceCombobox
        aria-label="Skill reference"
        value={overrides.value ?? ''}
        onChange={onChange}
        onPick={onPick}
        campaignSkills={[
          {
            name: 'Guns',
            defaultSpecialization: 'Pistol',
            specializationPolicy: {
              kind: 'required_catalog',
              options: [{ name: 'Pistol' }, { name: 'Carbine' }],
            },
          },
        ]}
        characterSkills={[
          { name: 'Stealth', specialization: null },
          { name: 'Guns', specialization: 'Rifle' },
        ]}
      />
    </QueryClientProvider>,
  );
  return { onChange, onPick };
}

describe('SkillReferenceCombobox', () => {
  it('shows campaign and character suggestions together', async () => {
    renderCombobox();
    const input = screen.getByRole('combobox', { name: 'Skill reference' });
    fireEvent.focus(input);
    fireEvent.keyDown(input, { key: 'ArrowDown' });

    expect(await screen.findByText('Guns/Pistol')).toBeVisible();
    expect(screen.getByText('Guns/Rifle')).toBeVisible();
    expect(screen.getByText('Stealth')).toBeVisible();
  });

  it('retains free text through onChange when no suggestion is selected', () => {
    const onChange = vi.fn();
    renderCombobox({ onChange });
    const input = screen.getByRole('combobox', { name: 'Skill reference' });
    fireEvent.change(input, { target: { value: 'Unlisted skill' } });
    expect(onChange).toHaveBeenLastCalledWith('Unlisted skill');
  });

  it('selects the highlighted suggestion from the keyboard', async () => {
    const onPick = vi.fn();
    renderCombobox({ onPick });
    const input = screen.getByRole('combobox', { name: 'Skill reference' });
    fireEvent.focus(input);
    fireEvent.keyDown(input, { key: 'ArrowDown' });
    await screen.findByText('Guns/Pistol');
    fireEvent.keyDown(input, { key: 'ArrowDown' });
    fireEvent.keyDown(input, { key: 'Enter' });

    await waitFor(() => expect(onPick).toHaveBeenCalledOnce());
    expect(onPick).toHaveBeenCalledWith({ label: 'Guns/Pistol', source: 'campaign' });
  });

  it('filters suggestions by the typed text and stays closed when nothing matches', async () => {
    const user = userEvent.setup();
    function Controlled() {
      const [value, setValue] = useState('');
      return (
        <SkillReferenceCombobox
          aria-label="Skill reference"
          value={value}
          onChange={setValue}
          campaignSkills={[]}
          characterSkills={[
            { name: 'Stealth', specialization: null },
            { name: 'Swimming', specialization: null },
          ]}
        />
      );
    }
    render(<Controlled />);
    const input = screen.getByRole('combobox', { name: 'Skill reference' });
    await user.type(input, 'sw');
    const listbox = await screen.findByRole('listbox');
    expect(
      within(listbox)
        .getAllByRole('option')
        .map((o) => o.textContent),
    ).toEqual(['Swimming']);
    await user.type(input, 'zz');
    expect(screen.queryByRole('listbox')).not.toBeInTheDocument();
    expect(input).toHaveValue('swzz');
  });

  it('dismisses with Escape and picks by mouse, keeping focus in the field', async () => {
    const user = userEvent.setup();
    const onPick = vi.fn();
    renderCombobox({ onPick });
    const input = screen.getByRole('combobox', { name: 'Skill reference' });
    await user.click(input);
    await user.keyboard('{ArrowDown}');
    expect(await screen.findByRole('listbox')).toBeVisible();
    await user.keyboard('{Escape}');
    expect(screen.queryByRole('listbox')).not.toBeInTheDocument();

    await user.keyboard('{ArrowDown}');
    await user.click(await screen.findByRole('option', { name: 'Stealth' }));
    expect(onPick).toHaveBeenCalledWith({ label: 'Stealth', source: 'character' });
    expect(screen.queryByRole('listbox')).not.toBeInTheDocument();
  });
});
