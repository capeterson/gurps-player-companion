import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { fireEvent, render, screen, within } from '@testing-library/react';
import { useState } from 'react';
import { beforeEach, expect, it, vi } from 'vitest';
import { Table, TableBody, TableFilterScope, TableHeader, TableRow } from './Table.tsx';

const rows = [
  { name: 'Ash', kind: 'Advantage', points: 5 },
  { name: 'Birch', kind: 'Disadvantage', points: 5 },
  { name: 'Cedar', kind: 'Advantage', points: 10 },
  { name: 'Empty', kind: '', points: null },
];
const firstRow = rows.find((row) => row.name === 'Ash') ?? {
  name: 'Ash',
  kind: 'Advantage',
  points: 5,
};

function Fixture({
  preferenceKey = 'test:traits',
  filterable = true,
  rangePoints = false,
}: {
  preferenceKey?: string;
  filterable?: boolean;
  rangePoints?: boolean;
}) {
  return (
    <Table aria-label="Traits" preferenceKey={preferenceKey} filterable={filterable}>
      <thead>
        <tr>
          <TableHeader column="name" label="Trait" />
          <TableHeader column="kind" label="Type" />
          <TableHeader column="points" label="Points" {...(rangePoints ? { rangeStep: 1 } : {})} />
        </tr>
      </thead>
      {rows.map((row) => (
        <TableBody key={row.name} filterValues={row} aria-label={row.name}>
          <TableRow filterValues={row} aria-label={row.name}>
            <td>{row.name}</td>
            <td>{row.kind}</td>
            <td>{row.points ?? '—'}</td>
            <td>
              <input aria-label={`${row.name} unsaved editor`} defaultValue="draft" />
            </td>
          </TableRow>
        </TableBody>
      ))}
    </Table>
  );
}

/** `label` names the filter dialog; `heading` is the column heading when it differs. */
function openFilter(label: string, heading = label) {
  const header = screen.getByRole('columnheader', { name: new RegExp(heading) });
  fireEvent.contextMenu(header);
  return screen.getByRole('dialog', { name: `Filter ${label}` });
}

function choose(dialog: HTMLElement, value: string) {
  fireEvent.click(within(dialog).getByLabelText(value));
}

beforeEach(() => localStorage.clear());

it('routes every production JSX table through the shared table framework', () => {
  const filesUnder = (directory: string): string[] =>
    readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
      const path = join(directory, entry.name);
      if (entry.isDirectory()) return filesUnder(path);
      return entry.isFile() && path.endsWith('.tsx') && !path.endsWith('.test.tsx') ? [path] : [];
    });
  const rawTables = filesUnder('src/client')
    .filter((path) => path !== 'src/client/components/ui/Table.tsx')
    .filter((path) => /<\s*\/?\s*table\b/.test(readFileSync(path, 'utf8')));
  expect(rawTables).toEqual([]);
});

it('filters by default and leaves an existing sort interaction independent on right-click', () => {
  const sort = vi.fn();
  render(
    <Table aria-label="Traits" preferenceKey="sorted">
      <thead>
        <tr>
          <TableHeader column="name" label="Trait">
            <button type="button" onClick={sort}>
              Sort by Trait
            </button>
          </TableHeader>
        </tr>
      </thead>
      <TableBody filterValues={{ name: 'Ash' }}>
        <TableRow filterValues={{ name: 'Ash' }}>
          <td>Ash</td>
        </TableRow>
      </TableBody>
      <TableBody filterValues={{ name: 'Birch' }}>
        <TableRow filterValues={{ name: 'Birch' }}>
          <td>Birch</td>
        </TableRow>
      </TableBody>
    </Table>,
  );
  const header = screen.getByRole('columnheader');
  fireEvent.click(within(header).getByRole('button', { name: 'Sort by Trait' }));
  expect(sort).toHaveBeenCalledOnce();
  fireEvent.contextMenu(header);
  expect(screen.getByRole('dialog', { name: 'Filter Trait' })).toBeVisible();
  expect(sort).toHaveBeenCalledOnce();
});

it('combines selected values as OR within a column and AND across columns', () => {
  render(<Fixture />);
  const type = openFilter('Type');
  choose(type, 'Advantage');
  choose(type, 'Disadvantage');
  fireEvent.keyDown(type, { key: 'Escape' });
  expect(screen.getByRole('row', { name: /Ash/ })).toBeVisible();
  expect(screen.getByRole('row', { name: /Birch/ })).toBeVisible();
  expect(screen.getByRole('row', { name: /Cedar/ })).toBeVisible();
  expect(screen.getByLabelText('Empty unsaved editor').closest('tbody')).toHaveAttribute('hidden');

  const points = openFilter('Points');
  choose(points, '5');
  fireEvent.keyDown(points, { key: 'Escape' });
  expect(screen.getByRole('row', { name: /Ash/ })).toBeVisible();
  expect(screen.getByRole('row', { name: /Birch/ })).toBeVisible();
  expect(screen.getByLabelText('Cedar unsaved editor').closest('tbody')).toHaveAttribute('hidden');
});

it('offers blank and null values and recovers from a zero-row result by clearing filters', () => {
  render(<Fixture />);
  const type = openFilter('Type');
  expect(within(type).getByText('(Blank)')).toBeVisible();
  choose(type, '(Blank)');
  fireEvent.keyDown(type, { key: 'Escape' });
  expect(screen.getByRole('row', { name: /Empty/ })).toBeVisible();
  const points = openFilter('Points');
  expect(within(points).getByLabelText('—')).toBeVisible();
  choose(points, '—');
  fireEvent.keyDown(points, { key: 'Escape' });
  expect(screen.getByRole('row', { name: /Empty/ })).toBeVisible();
  const fivePoints = openFilter('Points');
  fireEvent.click(within(fivePoints).getByRole('button', { name: 'Clear column filter' }));
  choose(fivePoints, '5');
  fireEvent.keyDown(fivePoints, { key: 'Escape' });
  expect(screen.getByText('No rows match the column filters.')).toBeVisible();
  fireEvent.click(screen.getByRole('button', { name: 'Clear all filters' }));
  expect(screen.getByRole('row', { name: /Ash/ })).toBeVisible();
  expect(screen.getByRole('row', { name: /Birch/ })).toBeVisible();
});

it('persists per preference key, reloads saved filters and changes scope when the key changes', () => {
  const view = render(<Fixture />);
  const type = openFilter('Type');
  choose(type, 'Advantage');
  fireEvent.keyDown(type, { key: 'Escape' });
  expect(screen.getByLabelText('Birch unsaved editor').closest('tbody')).toHaveAttribute('hidden');
  view.unmount();
  const reloadedView = render(<Fixture />);
  expect(screen.getByLabelText('Birch unsaved editor').closest('tbody')).toHaveAttribute('hidden');
  expect(localStorage.getItem('gpc:table-filters:v1:test:traits')).toContain('Advantage');
  reloadedView.rerender(<Fixture preferenceKey="test:skills" />);
  expect(screen.getByRole('row', { name: /Birch/ })).toBeVisible();
});

it('keeps filtering disabled when opted out', () => {
  localStorage.setItem('gpc:table-filters:v1:test:traits', JSON.stringify({ kind: ['Advantage'] }));
  render(<Fixture filterable={false} />);
  expect(screen.getByRole('columnheader', { name: 'Trait' })).toHaveTextContent('Trait');
  expect(screen.queryByRole('button', { name: 'Trait' })).not.toBeInTheDocument();
  expect(screen.queryByRole('button', { name: /^Filter/ })).not.toBeInTheDocument();
  fireEvent.contextMenu(screen.getByRole('columnheader', { name: 'Trait' }));
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  expect(screen.getByRole('row', { name: /Birch/ })).toBeVisible();
});

it('gives sortable and plain headings the same visible filter button', () => {
  const sort = vi.fn();
  render(
    <Table aria-label="Traits" preferenceKey="buttons">
      <thead>
        <tr>
          <TableHeader column="name" label="Trait">
            <button type="button" onClick={sort}>
              Sort by Trait
            </button>
          </TableHeader>
          <TableHeader column="kind" label="Type" filterLabel="Trait type" />
          <TableHeader column="points" label="Points" className="text-right" />
        </tr>
      </thead>
      {rows.map((row) => (
        <TableBody key={row.name} filterValues={row}>
          <TableRow filterValues={row} aria-label={row.name}>
            <td>{row.name}</td>
            <td>{row.kind}</td>
            <td>{row.points ?? '—'}</td>
          </TableRow>
        </TableBody>
      ))}
    </Table>,
  );
  // Each heading exposes one named filter button beside its label or sort button.
  const trait = screen.getByRole('columnheader', { name: /^Sort by Trait/ });
  const type = screen.getByRole('columnheader', { name: /^Type/ });
  expect(
    within(trait)
      .getAllByRole('button')
      .map((button) => button.textContent),
  ).toEqual(['Sort by Trait', '']);
  expect(within(type).getAllByRole('button')).toHaveLength(1);
  expect(within(type).getByText('Type')).toBeVisible();

  // Clicking the plain label no longer opens a menu; only the filter button does.
  fireEvent.click(within(type).getByText('Type'));
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  const typeFilter = within(type).getByRole('button', { name: 'Filter Trait type' });
  fireEvent.click(typeFilter);
  const dialog = screen.getByRole('dialog', { name: 'Filter Trait type' });
  choose(dialog, 'Advantage');
  fireEvent.keyDown(dialog, { key: 'Escape' });
  expect(typeFilter).toHaveFocus();
  expect(within(type).getByRole('img', { name: 'Type filtered' })).toBeVisible();
  expect(screen.getByText('Birch')).not.toBeVisible();

  // The sort button still sorts and never opens the filter.
  fireEvent.click(within(trait).getByRole('button', { name: 'Sort by Trait' }));
  expect(sort).toHaveBeenCalledOnce();
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  fireEvent.click(within(trait).getByRole('button', { name: 'Filter Trait' }));
  expect(screen.getByRole('dialog', { name: 'Filter Trait' })).toBeVisible();
  expect(sort).toHaveBeenCalledOnce();
  fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' });
  expect(
    within(screen.getByRole('columnheader', { name: /^Points/ })).getByRole('button', {
      name: 'Filter Points',
    }),
  ).toBeVisible();
});

it('opens a filter with the keyboard and leaves default header behavior available', () => {
  render(<Fixture />);
  const header = screen.getByRole('columnheader', { name: /^Type/ });
  fireEvent.keyDown(header, { key: 'F10', shiftKey: true });
  expect(screen.getByRole('dialog', { name: 'Filter Type' })).toBeVisible();
  fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' });
  fireEvent.click(header, { altKey: true });
  expect(screen.getByRole('dialog', { name: 'Filter Type' })).toBeVisible();
});

it('uses the complete source value set when only a page of rows is mounted', () => {
  render(
    <Table aria-label="Traits" preferenceKey="paged" filterRows={rows}>
      <thead>
        <tr>
          <TableHeader column="kind" label="Type" />
        </tr>
      </thead>
      <TableBody filterValues={firstRow}>
        <TableRow filterValues={firstRow}>
          <td>Ash</td>
        </TableRow>
      </TableBody>
    </Table>,
  );
  const dialog = openFilter('Type');
  expect(within(dialog).getByLabelText('Disadvantage')).toBeInTheDocument();
  expect(within(dialog).getByLabelText('(Blank)')).toBeInTheDocument();
});

it('keeps grouped editors mounted while the summary row is filtered out', () => {
  render(<Fixture />);
  const dialog = openFilter('Type');
  choose(dialog, 'Advantage');
  fireEvent.keyDown(dialog, { key: 'Escape' });
  expect(screen.getByLabelText('Birch unsaved editor')).toBeInTheDocument();
  expect(screen.getByLabelText('Birch unsaved editor')).not.toBeVisible();
});

it('opens nested detail groups automatically while a filter is active', () => {
  function NestedFixture() {
    return (
      <Table aria-label="Nested" preferenceKey="nested">
        <thead>
          <tr>
            <TableHeader column="kind" label="Type" />
          </tr>
        </thead>
        <TableFilterScope>
          {(filtering) => (
            <TableBody filterValues={{ kind: 'Advantage' }}>
              <TableRow>
                <td>
                  <output>{filtering ? 'Details open for filtered rows' : 'Details folded'}</output>
                </td>
              </TableRow>
              <TableRow filterValues={{ kind: 'Advantage' }}>
                <td>Advantage row</td>
              </TableRow>
            </TableBody>
          )}
        </TableFilterScope>
      </Table>
    );
  }
  render(<NestedFixture />);
  expect(screen.getByText('Details folded')).toBeVisible();
  const dialog = openFilter('Type');
  choose(dialog, 'Advantage');
  expect(screen.getByText('Details open for filtered rows')).toBeVisible();
});

it('ignores malformed stored preferences and remains usable when storage reads or writes fail', () => {
  localStorage.setItem('gpc:table-filters:v1:test:traits', '{broken');
  const view = render(<Fixture />);
  expect(screen.getByRole('row', { name: /Ash/ })).toBeVisible();
  view.unmount();
  const getItem = vi.spyOn(localStorage, 'getItem').mockImplementation(() => {
    throw new Error('blocked');
  });
  const setItem = vi.spyOn(localStorage, 'setItem').mockImplementation(() => {
    throw new Error('blocked');
  });
  render(<Fixture preferenceKey="blocked" />);
  const dialog = openFilter('Type');
  choose(dialog, 'Advantage');
  fireEvent.keyDown(dialog, { key: 'Escape' });
  expect(screen.getByLabelText('Birch unsaved editor').closest('tbody')).toHaveAttribute('hidden');
  expect(screen.getByText(/could not remember table filters/i)).toBeVisible();
  getItem.mockRestore();
  setItem.mockRestore();
});

it('filters a numeric column by an open-ended range and persists the bounds', () => {
  const view = render(<Fixture rangePoints />);
  const points = openFilter('Points');
  const minimum = within(points).getByRole('slider', { name: 'Minimum Points' });
  const maximum = within(points).getByRole('slider', { name: 'Maximum Points' });
  expect(minimum).toHaveAttribute('min', '0');
  expect(maximum).toHaveAttribute('max', '10');
  expect(within(points).queryByRole('checkbox')).not.toBeInTheDocument();

  fireEvent.change(minimum, { target: { value: '6' } });
  expect(screen.getByRole('row', { name: /Cedar/ })).toBeVisible();
  expect(screen.getByLabelText('Ash unsaved editor').closest('tbody')).toHaveAttribute('hidden');
  // A blank value is not a number, so it never matches a range.
  expect(screen.getByLabelText('Empty unsaved editor').closest('tbody')).toHaveAttribute('hidden');
  expect(
    within(screen.getByRole('columnheader', { name: /^Points/ })).getByRole('img', {
      name: 'Points filtered',
    }),
  ).toBeVisible();
  // The maximum thumb rests at the top, so that end stays open.
  expect(JSON.parse(localStorage.getItem('gpc:table-filters:v1:test:traits') ?? '{}')).toEqual({
    points: { min: 6, max: null },
  });

  fireEvent.change(minimum, { target: { value: '0' } });
  fireEvent.change(maximum, { target: { value: '5' } });
  expect(screen.getByRole('row', { name: /Ash/ })).toBeVisible();
  expect(screen.getByLabelText('Cedar unsaved editor').closest('tbody')).toHaveAttribute('hidden');
  fireEvent.keyDown(points, { key: 'Escape' });
  view.unmount();

  render(<Fixture rangePoints />);
  expect(screen.getByRole('row', { name: /Birch/ })).toBeVisible();
  expect(screen.getByLabelText('Cedar unsaved editor').closest('tbody')).toHaveAttribute('hidden');
  const reopened = openFilter('Points');
  expect(within(reopened).getByText('0 to 5')).toBeVisible();
  fireEvent.click(within(reopened).getByRole('button', { name: 'Clear column filter' }));
  expect(screen.getByRole('row', { name: /Cedar/ })).toBeVisible();
});

it('ignores a stored range filter with no bounds', () => {
  localStorage.setItem(
    'gpc:table-filters:v1:test:traits',
    JSON.stringify({ points: { min: null, max: null }, kind: { min: 'x' } }),
  );
  render(<Fixture rangePoints />);
  expect(screen.queryByText(/column filters? active/)).not.toBeInTheDocument();
  expect(screen.getByRole('row', { name: /Empty/ })).toBeVisible();
});

function SearchFixture({ search = '' }: { search?: string }) {
  const searched = rows.filter((row) => row.name.toLowerCase().includes(search));
  const [count, setCount] = useState<number | null>(null);
  return (
    <>
      <output aria-label="owner count">{count}</output>
      <Table
        aria-label="Traits"
        preferenceKey="test:search"
        filterRows={rows}
        searchRows={searched}
        onMatchCountChange={setCount}
      >
        <thead>
          <tr>
            <TableHeader column="name" label="Trait" />
            <TableHeader column="kind" label="Type" filterLabel="Trait type" />
            <TableHeader column="points" label="Points" rangeStep={1} />
          </tr>
        </thead>
        {searched.map((row) => (
          <TableBody key={row.name} filterValues={row}>
            <TableRow filterValues={row} aria-label={row.name}>
              <td>{row.name}</td>
            </TableRow>
          </TableBody>
        ))}
      </Table>
    </>
  );
}

it('names each active filter, removes one at a time and keeps Clear all filters', () => {
  render(<Fixture rangePoints />);
  const type = openFilter('Type');
  choose(type, 'Advantage');
  choose(type, 'Disadvantage');
  fireEvent.keyDown(type, { key: 'Escape' });
  const points = openFilter('Points');
  fireEvent.change(within(points).getByLabelText('Minimum Points'), { target: { value: '6' } });
  fireEvent.keyDown(points, { key: 'Escape' });
  expect(screen.getByText('Type: Advantage, Disadvantage')).toBeVisible();
  expect(screen.getByText('Points: ≥ 6')).toBeVisible();
  expect(screen.getByText('1 of 4 shown')).toBeVisible();
  fireEvent.click(screen.getByRole('button', { name: 'Remove filter Points: ≥ 6' }));
  expect(screen.queryByText('Points: ≥ 6')).not.toBeInTheDocument();
  expect(screen.getByText('3 of 4 shown')).toBeVisible();
  fireEvent.click(screen.getByRole('button', { name: 'Clear all filters' }));
  expect(screen.queryByRole('group', { name: 'Active filters' })).not.toBeInTheDocument();
});

it('counts search and column filters together while options come from every source row', () => {
  const view = render(<SearchFixture search="a" />);
  const type = openFilter('Trait type', 'Type');
  // Birch is outside the search but its type is still offered.
  expect(within(type).getByLabelText('Disadvantage')).toBeVisible();
  choose(type, 'Disadvantage');
  fireEvent.keyDown(type, { key: 'Escape' });
  expect(screen.getByLabelText('owner count')).toHaveTextContent('0');
  expect(screen.getByText('No rows match the search and column filters.')).toBeVisible();
  view.rerender(<SearchFixture search="" />);
  expect(screen.getByLabelText('owner count')).toHaveTextContent('1');
  expect(screen.queryByText('No rows match the search and column filters.')).toBeNull();
  // The owner shows the count, so the table does not repeat it.
  expect(screen.queryByText(/shown$/)).not.toBeInTheDocument();
});

it('keeps the on-screen keyboard closed when a coarse pointer opens a filter', () => {
  const coarse = vi.fn((query: string) => ({ matches: query === '(pointer: coarse)' }));
  vi.stubGlobal('matchMedia', coarse);
  try {
    render(<Fixture />);
    const dialog = openFilter('Type');
    // The dialog, not its search box, takes focus so values stay visible.
    expect(dialog).toHaveFocus();
    expect(within(dialog).getByRole('searchbox', { name: 'Search Type values' })).not.toHaveFocus();
    // Tab and Shift+Tab still enter the trapped controls from the dialog itself.
    fireEvent.keyDown(dialog, { key: 'Tab' });
    expect(within(dialog).getByRole('button', { name: 'Close filter' })).toHaveFocus();
    dialog.focus();
    fireEvent.keyDown(dialog, { key: 'Tab', shiftKey: true });
    expect(within(dialog).getByLabelText('Disadvantage')).toHaveFocus();
    // A tap selects a value without the keyboard, and Escape still closes.
    choose(dialog, 'Advantage');
    expect(screen.getByText('Birch')).not.toBeVisible();
    fireEvent.keyDown(dialog, { key: 'Escape' });
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  } finally {
    vi.unstubAllGlobals();
  }
});

it('focuses the value search when a fine pointer opens a filter', () => {
  vi.stubGlobal('matchMedia', () => ({ matches: false }));
  try {
    render(<Fixture />);
    const dialog = openFilter('Type');
    expect(within(dialog).getByRole('searchbox', { name: 'Search Type values' })).toHaveFocus();
  } finally {
    vi.unstubAllGlobals();
  }
});
