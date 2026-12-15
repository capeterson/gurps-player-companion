import { fireEvent, render, screen } from '@testing-library/react';
import { useState } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { ToastProvider } from '../../lib/toast.tsx';
import { ArmorFacetEditor } from './ArmorFacetEditor.tsx';
import { ItemForm } from './ItemForm.tsx';

function renderForm(isPending = false) {
  const onSubmit = vi.fn();
  render(
    <ItemForm definitions={[]} isPending={isPending} onCancel={vi.fn()} onSubmit={onSubmit} />,
    { wrapper: ToastProvider },
  );
  return { onSubmit };
}

describe('ItemForm advanced facets', () => {
  it('keeps optional equipment facets folded for an ordinary item', () => {
    renderForm();
    const facets = screen.getByText('Equipment facets', { selector: 'summary' }).closest('details');
    expect(facets).not.toHaveAttribute('open');
    expect(screen.queryByLabelText('Damage resistance (DR)')).not.toBeInTheDocument();
    expect(screen.getByLabelText('Weapon or shield')).not.toBeVisible();
  });

  it('edits armor and weapon facets visually while retaining imported fields on save', () => {
    const { onSubmit } = renderForm();
    const imported = `name: Layered cuirass
isArmor: true
armor:
  dr: 2
  locations: [torso]
  typedDr: { cut: 4 }
  frontOnly: true
  drCrushing: 5
  db: 2
weaponData:
  modes:
    - key: cut
      name: Cut
      damage: sw+1 cut
`;
    fireEvent.change(screen.getByLabelText('Raw YAML'), { target: { value: imported } });
    fireEvent.click(screen.getByText('Equipment facets', { selector: 'summary' }));
    fireEvent.change(screen.getByLabelText('Damage resistance (DR)'), {
      target: { value: '3' },
    });
    const torso = screen.getByRole('button', { name: 'Torso' });
    expect(torso).toHaveAttribute('aria-pressed', 'true');
    const inherited = screen.getByRole('button', { name: 'Vitals, covered by torso' });
    expect(inherited).toHaveAttribute('aria-pressed', 'false');
    fireEvent.click(inherited);
    fireEvent.click(torso);
    expect(screen.getByRole('button', { name: 'Vitals' })).toHaveAttribute('aria-pressed', 'true');
    fireEvent.click(torso);
    fireEvent.click(screen.getByRole('button', { name: 'Vitals' }));
    expect(screen.getByRole('button', { name: 'Vitals, covered by torso' })).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: 'Left Arm' }));
    expect(torso).toHaveAttribute('aria-pressed', 'true');
    fireEvent.change(screen.getByLabelText('damage'), { target: { value: 'sw+2 cut' } });
    fireEvent.click(screen.getByRole('button', { name: 'Add item' }));

    expect(onSubmit).toHaveBeenCalledWith(
      expect.objectContaining({
        name: 'Layered cuirass',
        isArmor: true,
        armor: expect.objectContaining({
          dr: 3,
          locations: ['torso', 'arm_left'],
          typedDr: { cut: 4 },
          frontOnly: true,
          drCrushing: 5,
          db: 2,
        }),
        weaponData: expect.objectContaining({
          modes: [expect.objectContaining({ key: 'cut', damage: 'sw+2 cut' })],
        }),
      }),
    );
  });

  it('disables the entire item draft while an atomic save is pending', () => {
    renderForm(true);
    expect(screen.getByLabelText('Name')).toBeDisabled();
    expect(screen.getByText('Saving…').closest('button')).toBeDisabled();
  });

  it('blocks imported conflicting armor facing flags and submits after raw repair', () => {
    const { onSubmit } = renderForm();
    const raw = screen.getByLabelText('Raw YAML');
    fireEvent.change(raw, {
      target: {
        value:
          'name: Facing test armor\nisArmor: true\narmor: { dr: 2, locations: [torso], frontOnly: true, backOnly: true }',
      },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Add item' }));
    expect(screen.getByRole('alert')).toBeVisible();
    expect(onSubmit).not.toHaveBeenCalled();

    fireEvent.change(raw, {
      target: {
        value:
          'name: Facing test armor\nisArmor: true\narmor: { dr: 2, locations: [torso], frontOnly: true, backOnly: false }',
      },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Add item' }));
    expect(onSubmit).toHaveBeenCalledWith(
      expect.objectContaining({
        isArmor: true,
        armor: expect.objectContaining({ frontOnly: true, backOnly: false }),
      }),
    );
  });
});

describe('ArmorFacetEditor typed facets', () => {
  it('switches between visual armor fields and complete typed fields without losing edits', () => {
    function Harness() {
      const [text, setText] = useState('dr: 4\nlocations: [torso]');
      return <ArmorFacetEditor text={text} onChange={setText} />;
    }
    render(<Harness />, { wrapper: ToastProvider });
    fireEvent.click(screen.getByRole('button', { name: 'All armor fields' }));
    fireEvent.change(screen.getByLabelText('Dr'), { target: { value: '6' } });
    fireEvent.click(screen.getByRole('radio', { name: 'Front only' }));
    fireEvent.click(screen.getByRole('button', { name: 'Visual armor fields' }));
    expect(screen.getByLabelText('Damage resistance (DR)')).toHaveValue(6);
    expect(screen.getByRole('radio', { name: 'Front only' })).toBeChecked();
  });

  it('offers armor overrides, custom coverage, and exclusive facing controls', () => {
    render(
      <ArmorFacetEditor
        text={
          'dr: 2\nlocations: [torso]\ntypedDr:\n  cut: 4\ndrCrushing: 3\ndb: 1\nfrontOnly: true'
        }
        onChange={vi.fn()}
      />,
      { wrapper: ToastProvider },
    );
    expect(screen.getByLabelText('Defense Bonus')).toHaveValue(1);
    expect(screen.getByRole('radio', { name: 'Front only' })).toBeChecked();
    const overrides = screen.getByText('Damage-type DR overrides').closest('summary');
    if (!overrides) throw new Error('Missing damage-type disclosure');
    expect(overrides).toHaveTextContent('Crushing 3, Cutting 4');
    expect(screen.getByLabelText('Crushing DR override')).not.toBeVisible();
    fireEvent.click(overrides);
    expect(screen.getByLabelText('Crushing DR override')).toHaveValue(3);
    expect(screen.getByLabelText('Cutting DR')).toHaveValue(4);
    fireEvent.change(screen.getByLabelText('Crushing DR override'), { target: { value: '0' } });
    fireEvent.click(overrides);
    expect(overrides).toHaveTextContent('Crushing 0, Cutting 4');

    fireEvent.change(screen.getByLabelText('Custom armor location'), {
      target: { value: 'Left vambrace rim' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Add location' }));
    expect(screen.getByRole('button', { name: 'Remove location Left vambrace rim' })).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: 'Remove location Left vambrace rim' }));
    fireEvent.click(screen.getByRole('radio', { name: 'Back only' }));
    expect(screen.getByRole('radio', { name: 'Front only' })).not.toBeChecked();
    expect(screen.getByRole('radio', { name: 'Back only' })).toBeChecked();
    fireEvent.click(screen.getByRole('radio', { name: 'Unrestricted' }));
    expect(screen.getByRole('radio', { name: 'Back only' })).not.toBeChecked();
    expect(screen.getByRole('radio', { name: 'Unrestricted' })).toBeChecked();
  });

  it('announces and repairs imported conflicting armor facing flags', () => {
    const { onSubmit } = renderForm();
    fireEvent.change(screen.getByLabelText('Raw YAML'), {
      target: {
        value:
          'name: Coat\nisArmor: true\narmor: { dr: 3, locations: [torso], frontOnly: true, backOnly: true }',
      },
    });
    expect(screen.getByRole('alert')).toHaveTextContent('Front only and Back only conflict');
    expect(screen.queryByRole('radio', { checked: true })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Add item' })).toBeDisabled();
    fireEvent.click(screen.getByRole('radio', { name: 'Back only' }));
    expect(screen.getByRole('radio', { name: 'Back only' })).toBeChecked();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Add item' }));
    expect(onSubmit).toHaveBeenCalledWith(
      expect.objectContaining({
        armor: expect.objectContaining({
          dr: 3,
          locations: ['torso'],
          frontOnly: false,
          backOnly: true,
        }),
      }),
    );
  });

  it('uses distinct descriptions for base DR errors in simultaneous drafts', () => {
    render(
      <>
        <ArmorFacetEditor text="dr: 0" onChange={vi.fn()} />
        <ArmorFacetEditor text="dr: 0" onChange={vi.fn()} />
      </>,
      { wrapper: ToastProvider },
    );
    for (const field of screen.getAllByLabelText('Damage resistance (DR)')) {
      fireEvent.change(field, { target: { value: '-1' } });
    }
    const fields = screen.getAllByLabelText('Damage resistance (DR)');
    expect(fields[0]).toHaveAttribute('aria-describedby');
    expect(fields[1]).toHaveAttribute('aria-describedby');
    expect(fields[0]?.getAttribute('aria-describedby')).not.toBe(
      fields[1]?.getAttribute('aria-describedby'),
    );
  });
});
