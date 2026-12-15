/**
 * Pinning the contract: picking an option calls `onPick` ONLY.
 *
 * This was the regression Codex flagged on PR #22: the original
 * implementation also called `onChange(getOptionLabel(opt))`, which ran
 * in the same React event as the parent's typical "user typed → clear
 * pickedLibraryId" handler. The clear won, every create lost its
 * library FK, and the trait modifier picker disappeared the moment
 * the user picked a library trait.
 */

import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { LibraryAutocomplete, labelLibraryOptionEdition } from './LibraryAutocomplete.tsx';

interface FakeOpt {
  id: string;
  name: string;
}

const ALPHA = { id: 'a', name: 'Alpha' };
const BETA = { id: 'b', name: 'Beta' };

/** Mirrors the panels: a pick sets the parent's name itself. */
function Harness({
  fetchOptions = async () => [ALPHA, BETA],
  onPick = () => {},
  onChange = () => {},
}: {
  fetchOptions?: (query: string) => Promise<FakeOpt[]>;
  onPick?: (opt: FakeOpt) => void;
  onChange?: (value: string) => void;
}) {
  const [value, setValue] = useState('');
  return (
    <LibraryAutocomplete<FakeOpt>
      value={value}
      onChange={(v) => {
        onChange(v);
        setValue(v);
      }}
      onPick={(opt) => {
        onPick(opt);
        setValue(opt.name);
      }}
      fetchOptions={fetchOptions}
      getOptionKey={(o) => o.id}
      renderOption={(o) => o.name}
      debounceMs={0}
      aria-label="Library entry"
    />
  );
}

const input = () => screen.getByRole('combobox', { name: 'Library entry' });

describe('LibraryAutocomplete', () => {
  it('shows the option label without appending a raw source key and preserves its source when picked', async () => {
    const user = userEvent.setup();
    const option = { id: 'a', name: 'Alpha', sourceKey: 'technical-source-key' };
    const onPick = vi.fn();
    render(<Harness fetchOptions={async () => [option]} onPick={onPick} />);
    await user.type(input(), 'Al');
    const choice = await screen.findByRole('option', { name: 'Alpha' });
    expect(choice).toBeVisible();
    expect(screen.queryByText('technical-source-key')).not.toBeInTheDocument();
    await user.click(choice);
    expect(onPick).toHaveBeenCalledWith(option);
    expect(onPick.mock.calls[0]?.[0]).toBe(option);
  });

  it('fires onPick (only) when the user clicks an option and keeps the list closed afterwards', async () => {
    const user = userEvent.setup();
    const onPick = vi.fn();
    const onChange = vi.fn();
    const fetchOptions = vi.fn(async () => [ALPHA, BETA]);
    render(<Harness fetchOptions={fetchOptions} onPick={onPick} onChange={onChange} />);

    await user.type(input(), 'a');
    expect(onChange).toHaveBeenCalledWith('a');
    onChange.mockClear();

    await user.click(await screen.findByRole('option', { name: 'Alpha' }));

    expect(onPick).toHaveBeenCalledTimes(1);
    expect(onPick).toHaveBeenCalledWith(ALPHA);
    // CRITICAL: onChange must NOT fire from the pick, or callers' clear-on-edit
    // handlers wipe the library FK they just captured in onPick.
    expect(onChange).not.toHaveBeenCalled();
    expect(input()).toHaveValue('Alpha');
    expect(input()).toHaveFocus();
    // The picked name is queried again, but its results do not reopen the list.
    await waitFor(() => expect(fetchOptions).toHaveBeenCalledWith('Alpha'));
    await act(async () => {});
    expect(screen.queryByRole('listbox')).not.toBeInTheDocument();

    // Editing the text again brings suggestions back.
    await user.type(input(), 'x');
    expect(onChange).toHaveBeenLastCalledWith('Alphax');
    expect(await screen.findByRole('option', { name: 'Beta' })).toBeVisible();
  });

  it('highlights options from the keyboard and picks the highlighted one with Enter', async () => {
    const user = userEvent.setup();
    const onPick = vi.fn();
    render(<Harness onPick={onPick} />);
    await user.type(input(), 'a');
    await screen.findByRole('listbox');

    await user.keyboard('{ArrowDown}{ArrowDown}');
    const highlighted = screen.getByRole('option', { name: 'Beta' });
    expect(input()).toHaveAttribute('aria-activedescendant', highlighted.id);
    expect(highlighted).toBeVisible();
    expect(highlighted).toHaveAttribute('data-focused', 'true');

    await user.keyboard('{Enter}');
    expect(onPick).toHaveBeenCalledWith(BETA);
    expect(input()).toHaveValue('Beta');
    await waitFor(() => expect(screen.queryByRole('listbox')).not.toBeInTheDocument());
  });

  it('keeps typed text when Enter is pressed without a highlighted option', async () => {
    const user = userEvent.setup();
    const onPick = vi.fn();
    render(<Harness onPick={onPick} />);
    await user.type(input(), 'Gamma');
    await screen.findByRole('listbox');
    await user.keyboard('{Enter}');
    expect(onPick).not.toHaveBeenCalled();
    expect(input()).toHaveValue('Gamma');
  });

  it('does not open for results that arrive after the field loses focus', async () => {
    const user = userEvent.setup();
    const slow = Promise.withResolvers<FakeOpt[]>();
    render(
      <>
        <Harness fetchOptions={() => slow.promise} />
        <button type="button">Elsewhere</button>
      </>,
    );
    await user.type(input(), 'a');
    await user.click(screen.getByRole('button', { name: 'Elsewhere' }));
    await act(async () => slow.resolve([ALPHA]));
    expect(screen.queryByRole('listbox')).not.toBeInTheDocument();

    // Returning to the field shows the results for its current text.
    await user.click(input());
    expect(await screen.findByRole('option', { name: 'Alpha' })).toBeVisible();
  });

  it('shows earlier results as unavailable until the current query returns', async () => {
    const user = userEvent.setup();
    const onPick = vi.fn();
    const slow = Promise.withResolvers<FakeOpt[]>();
    const fetchOptions = (query: string) =>
      query === 'a' ? Promise.resolve([ALPHA]) : slow.promise;
    render(<Harness fetchOptions={fetchOptions} onPick={onPick} />);

    await user.type(input(), 'a');
    expect(await screen.findByRole('option', { name: 'Alpha' })).not.toHaveAttribute(
      'aria-disabled',
    );
    await user.type(input(), 'l');
    const stale = screen.getByRole('option', { name: 'Alpha' });
    expect(stale).toHaveAttribute('aria-disabled', 'true');
    await user.click(stale);
    await user.click(input());
    await user.keyboard('{ArrowDown}{Enter}');
    expect(onPick).not.toHaveBeenCalled();
    expect(input()).toHaveValue('al');

    await act(async () => slow.resolve([{ id: 'al', name: 'Alchemy' }]));
    await user.keyboard('{ArrowDown}');
    const current = await screen.findByRole('option', { name: 'Alchemy' });
    expect(current).not.toHaveAttribute('aria-disabled');
    await user.keyboard('{Enter}');
    expect(onPick).toHaveBeenCalledWith({ id: 'al', name: 'Alchemy' });
  });

  it('reports a failed lookup instead of looking like no matches', async () => {
    const user = userEvent.setup();
    const fetchOptions = (query: string) =>
      query === 'x' ? Promise.reject(new Error('offline')) : Promise.resolve([]);
    render(<Harness fetchOptions={fetchOptions} />);

    await user.type(input(), 'x');
    expect(await screen.findByText('Couldn’t load library suggestions.')).toBeVisible();
    expect(screen.queryByRole('option', { name: 'Alpha' })).not.toBeInTheDocument();

    // An empty result keeps the field a plain input with no message.
    await user.type(input(), 'y');
    await waitFor(() =>
      expect(screen.queryByText('Couldn’t load library suggestions.')).not.toBeInTheDocument(),
    );
    expect(screen.queryByRole('listbox')).not.toBeInTheDocument();
    expect(input()).toHaveValue('xy');
  });

  it('portals options into the containing sheet dialog and keeps them clickable', async () => {
    const user = userEvent.setup();
    const onPick = vi.fn();
    render(
      <dialog open aria-label="Character sheet">
        <Harness onPick={onPick} />
      </dialog>,
    );

    await user.type(input(), 'a');
    const dialog = screen.getByRole('dialog', { name: 'Character sheet' });
    const listbox = await within(dialog).findByRole('listbox');
    await user.click(within(listbox).getByRole('option', { name: 'Alpha' }));

    expect(onPick).toHaveBeenCalledWith(ALPHA);
    await waitFor(() => expect(within(dialog).queryByRole('listbox')).not.toBeInTheDocument());
  });

  it('lets Escape dismiss open suggestions without cancelling an enclosing modal', async () => {
    const user = userEvent.setup();
    render(
      <dialog open aria-label="Add item">
        <Harness />
      </dialog>,
    );
    await user.type(input(), 'a');
    const dialog = screen.getByRole('dialog', { name: 'Add item' });
    await within(dialog).findByRole('listbox');

    // fireEvent returns false when the handler prevented the default action.
    expect(fireEvent.keyDown(input(), { key: 'Escape' })).toBe(false);
    await waitFor(() => expect(within(dialog).queryByRole('listbox')).not.toBeInTheDocument());
    // With no suggestions open, Escape keeps its normal dialog behavior.
    expect(fireEvent.keyDown(input(), { key: 'Escape' })).toBe(true);
    expect(input()).toHaveValue('a');
  });

  it('closes suggestions when their disclosure is folded', async () => {
    const user = userEvent.setup();
    render(
      <details open>
        <summary>Add trait</summary>
        <Harness />
      </details>,
    );
    await user.type(input(), 'a');
    await screen.findByRole('listbox');
    const details = screen.getByText('Add trait').closest('details') as HTMLDetailsElement;
    await act(async () => {
      details.open = false;
      details.dispatchEvent(new Event('toggle'));
    });
    await waitFor(() => expect(screen.queryByRole('listbox')).not.toBeInTheDocument());
  });

  it('names publications only for same-named options and picks the untouched row', async () => {
    const user = userEvent.setup();
    const onPick = vi.fn();
    const revised = { id: 'nv-b', name: 'Night Vision' };
    const powers = { id: 'nv-p', name: 'Night Vision' };
    const unique = { id: 'ns', name: 'Night Sight' };
    labelLibraryOptionEdition(revised, 'GURPS Basic Set, Fourth Edition Revised');
    labelLibraryOptionEdition(powers, 'GURPS Powers');
    render(<Harness fetchOptions={async () => [revised, powers, unique]} onPick={onPick} />);

    await user.type(input(), 'Night');
    const listbox = await screen.findByRole('listbox');
    expect(
      within(listbox).getByRole('option', {
        name: 'Night Vision',
        description: 'GURPS Basic Set, Fourth Edition Revised',
      }),
    ).toBeVisible();
    expect(screen.getByText('GURPS Basic Set, Fourth Edition Revised')).toBeVisible();
    const sight = within(listbox).getByRole('option', { name: 'Night Sight' });
    expect(sight).toHaveTextContent(/^Night Sight$/);

    await user.click(
      within(listbox).getByRole('option', { name: 'Night Vision', description: 'GURPS Powers' }),
    );
    expect(onPick.mock.calls[0]?.[0]).toBe(powers);
    expect(Object.keys(powers)).toEqual(['id', 'name']);
  });

  it('ignores an earlier query that settles after a later one', async () => {
    const user = userEvent.setup();
    const first = Promise.withResolvers<FakeOpt[]>();
    const second = Promise.withResolvers<FakeOpt[]>();
    const fetchOptions = (query: string) => (query === 'a' ? first.promise : second.promise);
    render(<Harness fetchOptions={fetchOptions} />);

    await user.type(input(), 'al');
    await act(async () => second.resolve([{ id: 'al', name: 'Alchemy' }]));
    await act(async () => first.resolve([ALPHA, BETA]));

    expect(await screen.findByRole('option', { name: 'Alchemy' })).not.toHaveAttribute(
      'aria-disabled',
    );
    expect(screen.queryByRole('option', { name: 'Beta' })).not.toBeInTheDocument();
  });

  it('wraps ArrowUp to the last option and keeps focus in the input', async () => {
    const user = userEvent.setup();
    const onPick = vi.fn();
    render(<Harness onPick={onPick} />);
    await user.type(input(), 'a');
    await screen.findByRole('listbox');
    await user.keyboard('{ArrowUp}');
    expect(input()).toHaveFocus();
    expect(input()).toHaveAttribute('aria-activedescendant');
    await user.keyboard('{Enter}');
    expect(onPick).toHaveBeenCalledWith(BETA);
    expect(input()).toHaveFocus();
  });

  it('scrolls a long list inside its bounded panel and picks a far option by keyboard', async () => {
    const user = userEvent.setup();
    const onPick = vi.fn();
    const many = Array.from({ length: 60 }, (_, i) => ({ id: `o${i}`, name: `Option ${i}` }));
    render(<Harness fetchOptions={async () => many} onPick={onPick} />);
    await user.type(input(), 'o');
    await screen.findByRole('listbox');
    await user.keyboard('{ArrowUp}{Enter}');
    expect(onPick).toHaveBeenCalledWith(many[59]);
  });

  it('reopens suggestions when the user types again after Escape', async () => {
    const user = userEvent.setup();
    render(<Harness />);
    await user.type(input(), 'a');
    await screen.findByRole('listbox');
    await user.keyboard('{Escape}');
    expect(screen.queryByRole('listbox')).not.toBeInTheDocument();
    expect(input()).toHaveFocus();
    await user.type(input(), 'l');
    expect(await screen.findByRole('listbox')).toBeVisible();
  });

  it('stays open and bounded when the page scrolls while the field is focused', async () => {
    const user = userEvent.setup();
    render(<Harness />);
    await user.type(input(), 'a');
    await screen.findByRole('listbox');
    fireEvent.scroll(document);
    fireEvent.scroll(document.body);
    expect(screen.getByRole('listbox')).toBeVisible();
    expect(input()).toHaveFocus();
    await user.keyboard('{Escape}');
    expect(screen.queryByRole('listbox')).not.toBeInTheDocument();
  });
});
