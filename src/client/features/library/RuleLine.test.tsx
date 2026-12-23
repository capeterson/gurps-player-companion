import { fireEvent, render, screen } from '@testing-library/react';
import { useState } from 'react';
import { MemoryRouter } from 'react-router-dom';
import { describe, expect, it, vi } from 'vitest';
import { ToastProvider } from '../../lib/toast.tsx';
import { CoverageFigure } from './CoverageFigure.tsx';
import { EntryEditor } from './EntryEditor.tsx';
import { suggestNames } from './RuleLine.tsx';
import { emptyLibrary } from './useLocalLibrary.ts';

vi.mock('../../components/markdown/RichTextEditor.tsx', () => ({ RichTextEditor: () => null }));

const names = ['First Aid', 'Physician', 'Physiology', 'Torch Making', 'Broadsword'].map(
  (name) => ({ name }),
);
const suggested = (text: string) => {
  const { start, options } = suggestNames(text, text.length, names);
  return [text.slice(start), options.map(({ name }) => name)];
};

describe('names offered while a line is typed', () => {
  it.each([
    ['First Aid\u221212, Phys', 'Phys', ['Physician', 'Physiology']],
    ['+1 to Broad', 'Broad', ['Broadsword']],
    ['Physician or first a', 'first a', ['First Aid']],
    ['at least an aid', 'aid', ['First Aid']],
  ])('%s', (text, typed, options) => {
    expect(suggested(text)).toEqual([typed, options]);
  });

  it.each(['First Aid', '+1 to', 'Physician or', 'P', 'First Aid, '])(
    'offers nothing after “%s”',
    (text) => {
      expect(suggested(text)[1]).toEqual([]);
    },
  );
});

describe('the Covers line and its figure', () => {
  function Both({ initial }: { initial: string }) {
    const [text, setText] = useState(initial);
    return (
      <ToastProvider>
        <input aria-label="Line" value={text} onChange={(event) => setText(event.target.value)} />
        <CoverageFigure text={text} onChange={setText} />
      </ToastProvider>
    );
  }
  const part = (name: string) => screen.getByRole('button', { name });

  it('change each other', () => {
    render(<Both initial="torso, front only" />);
    const line = screen.getByLabelText('Line');
    expect(part('Torso')).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByRole('radio', { name: 'Front only' })).toBeChecked();
    fireEvent.click(part('Left Arm'));
    fireEvent.click(part('Right Arm'));
    expect(line).toHaveValue('torso and both arms, front only');
    fireEvent.click(part('Torso'));
    fireEvent.click(screen.getByRole('radio', { name: 'Unrestricted' }));
    expect(line).toHaveValue('both arms');
    fireEvent.change(line, { target: { value: 'skull and "tail"' } });
    expect(part('Skull')).toHaveAttribute('aria-pressed', 'true');
    expect(part('Left Arm')).toHaveAttribute('aria-pressed', 'false');
    expect(part('Tail')).toHaveAttribute('aria-pressed', 'true');
    fireEvent.click(part('Tail'));
    expect(line).toHaveValue('skull');
    fireEvent.click(part('Skull'));
    expect(line).toHaveValue('');
  });

  it('keeps showing what was understood while a word is half typed', () => {
    render(<Both initial="torso" />);
    fireEvent.change(screen.getByLabelText('Line'), { target: { value: 'torso and gro' } });
    expect(part('Torso')).toHaveAttribute('aria-pressed', 'true');
    fireEvent.click(part('Neck'));
    expect(screen.getByLabelText('Line')).toHaveValue('neck and torso');
  });

  it('opens with the caret in the line and closes when it moves to another', async () => {
    render(
      <ToastProvider>
        <MemoryRouter>
          <EntryEditor
            section="items"
            entry={{
              id: 'coat',
              name: 'Coat',
              category: 'armor',
              isArmor: true,
              armor: { dr: 2, locations: ['torso'], typedDr: {}, flexible: false },
            }}
            library={emptyLibrary()}
            campaignId={null}
            onSave={vi.fn()}
            onSaved={vi.fn()}
            onClose={vi.fn()}
          />
        </MemoryRouter>
      </ToastProvider>,
    );
    const covers = await screen.findByRole('combobox', { name: 'Covers' });
    expect(screen.queryByRole('button', { name: 'Neck' })).toBeNull();
    fireEvent.focus(covers);
    fireEvent.click(part('Neck'));
    expect(covers).toHaveValue('neck and torso');
    fireEvent.focus(screen.getByRole('combobox', { name: 'DR' }));
    expect(screen.queryByRole('button', { name: 'Neck' })).toBeNull();
  });
});
