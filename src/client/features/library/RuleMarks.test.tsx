import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { EntryFields } from '../../../shared/domain/entryText/contract.ts';
import type { LibrarySectionKey } from '../../../shared/schemas/campaignLibrary.ts';
import { getLocalDb } from '../../db/dexie.ts';
import { ToastProvider } from '../../lib/toast.tsx';
import { EntryEditor } from './EntryEditor.tsx';
import { EntryView } from './EntryView.tsx';
import { entrySchema } from './editorSchema.ts';
import type { LibraryRow } from './librarySections.ts';
import { NIGHT, openLibrary, seed } from './libraryTestKit.tsx';
import { useEntryContext } from './useEntryContext.ts';
import { type LocalLibrary, emptyLibrary } from './useLocalLibrary.ts';

vi.mock('../../components/markdown/RichTextEditor.tsx', () => ({ RichTextEditor: () => null }));

const row = (section: LibrarySectionKey, fields: Record<string, unknown>) =>
  ({
    id: String(fields.name),
    revision: 1,
    ...entrySchema(section).parse(fields),
  }) as unknown as LibraryRow;
const library = (rows: Partial<Record<LibrarySectionKey, readonly LibraryRow[]>> = {}) =>
  ({ ...emptyLibrary(), ...rows }) as LocalLibrary;
const SKILLS = {
  skills: ['Karate', 'Broadsword'].map((name) =>
    row('skills', { name, attribute: 'DX', difficulty: 'A' }),
  ),
};

function Reading({
  section,
  entry,
  isOwner = true,
  onEdit = () => undefined,
  shelves = library(SKILLS),
}: {
  section: LibrarySectionKey;
  entry: LibraryRow;
  isOwner?: boolean;
  onEdit?: () => void;
  shelves?: LocalLibrary;
}) {
  return (
    <EntryView
      section={section}
      row={entry}
      context={useEntryContext(shelves)}
      isOwner={isOwner}
      hasDraft={false}
      actions={[]}
      linkTo={({ section: key, name }) =>
        shelves[key].some((item) => item.name === name) ? `?section=${key}` : null
      }
      onEdit={onEdit}
      back={undefined}
    />
  );
}
const show = (element: React.ReactElement) =>
  render(
    <ToastProvider>
      <MemoryRouter>{element}</MemoryRouter>
    </ToastProvider>,
  );
const editor = (
  section: LibrarySectionKey,
  entry: EntryFields | null,
  shelves: LocalLibrary = library(SKILLS),
) => (
  <EntryEditor
    section={section}
    entry={entry}
    library={shelves}
    campaignId={null}
    onSave={vi.fn()}
    onSaved={vi.fn()}
    onClose={vi.fn()}
  />
);
const SWORD = {
  name: 'Sword',
  category: 'weapon',
  weaponData: {
    alternateModes: [],
    modes: [
      {
        key: 'swing',
        name: 'Swing',
        damage: 'sw+1 cut',
        reach: '1',
        parry: '0',
        skill: 'Broadsword',
      },
    ],
  },
};
const PARRY = { name: 'Parrying', kind: 'advantage', basePoints: 5 };
const gives = (text: string) => ({
  ...PARRY,
  effects: text.split(' ').map((target) => ({ target, value: 1, scaling: 'flat' })),
});
/** How each marked phrase of a line is drawn. */
const drawn = (scope: ParentNode) =>
  [...scope.querySelectorAll('[data-clause]')].map((mark) => [
    /library-(rule|wrong|unfinished)/.exec(mark.className)?.[1],
    mark.textContent,
  ]);
const around = (field: HTMLElement) => field.closest('[data-line]') as HTMLElement;
/** What a pressed rule means, if one is open. Menus are groups as well. */
const opened = () =>
  screen.queryAllByRole('group').filter((element) => !(element instanceof HTMLDetailsElement));
const typeIn = (field: HTMLElement, value: string) =>
  fireEvent.change(field, { target: { value } });

describe('reading a rule', () => {
  it('leads Tab from a rule into its own links, and only then to the next rule', async () => {
    const user = userEvent.setup();
    const surgery = row('skills', {
      name: 'Surgery',
      attribute: 'IQ',
      difficulty: 'VH',
      defaults: [
        { kind: 'skill', name: 'Karate', modifier: -12 },
        { kind: 'skill', name: 'Broadsword', modifier: -5 },
      ],
    });
    show(<Reading section="skills" entry={surgery} />);
    const first = screen.getByRole('button', { name: 'Karate−12' });
    first.focus();
    await user.keyboard('{Enter}');
    await user.tab();
    expect(screen.getByRole('link', { name: 'Karate' })).toHaveFocus();
    expect(opened()).toHaveLength(1);
    await user.tab();
    expect(screen.getByRole('button', { name: 'Broadsword−5' })).toHaveFocus();
    expect(opened()).toEqual([]);
  });
  it('opens its breakdown by pointer or key, and closes it again', async () => {
    const user = userEvent.setup();
    show(<Reading section="items" entry={row('items', SWORD)} />);
    const attack = screen.getByRole('button', { name: /^Swing: sw\+1 cut/ });
    expect(attack).toHaveAttribute('aria-expanded', 'false');
    await user.click(attack);
    const parts = screen.getByRole('group', { name: /^Swing/ });
    expect(parts).toHaveTextContent('skill: Broadsword');
    expect(parts).toHaveTextContent('damage: sw+1 cut');
    expect(parts).toHaveTextContent('parry: 0');
    expect(parts).toHaveTextContent('Shown only: reach 1');
    expect(within(parts).getByRole('link', { name: 'Broadsword' })).toBeVisible();
    await user.click(attack);
    expect(opened()).toEqual([]);
    attack.focus();
    await user.keyboard('{Enter}');
    expect(opened()).toHaveLength(1);
    await user.tab();
    expect(screen.getByRole('link', { name: 'Broadsword' })).toHaveFocus();
    await user.keyboard('{Escape}');
    expect(opened()).toEqual([]);
    expect(attack).toHaveFocus();
    await user.keyboard(' ');
    expect(opened()).toHaveLength(1);
    // Another one takes its place, and pressing elsewhere closes it.
    await user.click(screen.getByRole('button', { name: '$0' }));
    expect(opened()).toHaveLength(1);
    await user.click(screen.getByRole('heading', { name: 'Sword' }));
    expect(opened()).toEqual([]);
  });

  it('gives a formula an outline for everyone and Edit only to the owner when it fails', async () => {
    const user = userEvent.setup();
    const output = {
      key: 'points',
      unit: 'points',
      rounding: 'exact',
      increment: 1,
      min: 0,
      max: 99,
    };
    const formula = (nodes: readonly object[], node: string) => ({
      ...PARRY,
      calculation: {
        version: 1,
        tables: [],
        inputs: [
          {
            key: 'n',
            label: 'Quality',
            kind: 'number',
            unit: 'level',
            min: 0,
            max: 5,
            step: 1,
            default: 2,
          },
        ],
        nodes: [{ id: 'n', op: 'input', key: 'n' }, ...nodes],
        outputs: [{ ...output, node }],
      },
    });
    const good = row('traits', formula([], 'n'));
    const view = show(<Reading section="traits" entry={good} isOwner={false} />);
    await user.click(screen.getByRole('button', { name: /^Custom formula using Quality/ }));
    expect(opened()[0]).toHaveTextContent('asks for: Quality');
    expect(screen.queryByRole('button', { name: 'Edit' })).toBeNull();
    view.unmount();

    const zero = [
      { id: 'zero', op: 'constant', value: 0 },
      { id: 'bad', op: 'divide', left: 'n', right: 'zero' },
    ];
    const broken = { ...good, calculation: formula(zero, 'bad').calculation } as LibraryRow;
    const onEdit = vi.fn();
    show(<Reading section="traits" entry={broken} onEdit={onEdit} />);
    const summary = screen.getByRole('button', { name: /^Custom formula/ });
    expect(summary).toHaveClass('library-wrong');
    await user.click(summary);
    await user.click(within(opened()[0] as HTMLElement).getByRole('button', { name: 'Edit' }));
    expect(onEdit).toHaveBeenCalled();
  });
});

describe('writing a rule', () => {
  it('is unfinished while it is typed and judged once the caret leaves it', () => {
    show(editor('traits', gives('parry')));
    const field = screen.getByRole('combobox', { name: 'Gives' });
    const line = around(field);
    expect(drawn(line)).toEqual([['rule', '+1 to Parry']]);
    fireEvent.focus(field);
    typeIn(field, '+1 to Par');
    expect(drawn(line)).toEqual([['unfinished', '+1 to Par']]);
    expect(field).not.toHaveAttribute('aria-describedby');
    typeIn(field, '+1 to Parry');
    expect(drawn(line)).toEqual([['rule', '+1 to Parry']]);
    typeIn(field, '+1 to Par');
    fireEvent.blur(field);
    expect(drawn(line)).toEqual([['wrong', '+1 to Par']]);
    expect(field).toHaveAccessibleDescription('Not in this library');
  });

  it('marks and explains each wrong clause, and a correction changes only its words', () => {
    show(editor('traits', gives('parry')));
    const field = screen.getByRole('combobox', { name: 'Gives' }) as HTMLTextAreaElement;
    typeIn(field, '+1 to Parry; +2 to Karata; +1 to Dodge; +1 to Broadswort');
    expect(drawn(around(field))).toEqual([
      ['rule', '+1 to Parry'],
      ['wrong', '+2 to Karata'],
      ['rule', '+1 to Dodge'],
      ['wrong', '+1 to Broadswort'],
    ]);
    expect(field).toHaveAccessibleDescription(
      'Karata: Not in this library Broadswort: Not in this library',
    );
    expect(around(field).querySelectorAll('.library-fault')).toHaveLength(2);
    fireEvent.click(screen.getByRole('button', { name: 'Karate' }));
    expect(field).toHaveValue('+1 to Parry; +2 to Karate; +1 to Dodge; +1 to Broadswort');
    fireEvent.click(screen.getByRole('button', { name: '“Broadswort”' }));
    expect(field).toHaveValue('+1 to Parry; +2 to Karate; +1 to Dodge; +1 to "Broadswort"');
    expect(drawn(around(field)).map(([look]) => look)).toEqual(['rule', 'rule', 'rule', 'rule']);
  });

  it('opens what the rule at the caret means with Alt and Down, and typing closes it', () => {
    show(editor('items', SWORD));
    const field = screen.getByRole('combobox', { name: 'Attack' }) as HTMLTextAreaElement;
    field.focus();
    field.setSelectionRange(10, 10);
    fireEvent.select(field);
    fireEvent.keyDown(field, { key: 'ArrowDown' });
    expect(opened()).toEqual([]);
    fireEvent.keyDown(field, { key: 'ArrowDown', altKey: true });
    expect(screen.getByRole('group', { name: /^Swing/ })).toHaveTextContent('damage: sw+1 cut');
    // Said once, politely, for someone who cannot see it open.
    expect(
      screen.getByText('skill: Broadsword. damage: sw+1 cut. parry: 0. Shown only: reach 1.'),
    ).toHaveAttribute('aria-live', 'polite');
    expect(field).toHaveFocus();
    fireEvent.keyDown(field, { key: 'Escape' });
    expect(opened()).toEqual([]);
    fireEvent.keyDown(field, { key: 'ArrowDown', altKey: true });
    typeIn(field, `${field.value}.`);
    expect(opened()).toEqual([]);
  });

  it('offers names or explains a rule, never both', () => {
    show(editor('traits', gives('parry')));
    const field = screen.getByRole('combobox', { name: 'Gives' }) as HTMLTextAreaElement;
    field.focus();
    typeIn(field, '+1 to Parry; +1 to Kar');
    expect(screen.getByRole('listbox')).toBeVisible();
    fireEvent.keyDown(field, { key: 'ArrowDown', altKey: true });
    expect(opened()).toEqual([]);
    fireEvent.keyDown(field, { key: 'Escape' });
    expect(screen.queryByRole('listbox')).toBeNull();
    expect(field).toHaveValue('+1 to Parry; +1 to Kar');
  });

  it('marks a contradiction with another line as soon as the line is left', () => {
    show(
      editor('traits', {
        ...PARRY,
        availableModifiers: [
          { name: 'Slow', category: 'limitation', costType: 'percent', costValue: -10 },
        ],
      }),
    );
    const field = screen.getByRole('combobox', { name: 'Limitation' });
    fireEvent.focus(field);
    typeIn(field, 'Slow, +5 points');
    expect(drawn(around(field))).toEqual([['rule', 'Slow, +5 points']]);
    fireEvent.blur(field);
    expect(drawn(around(field))).toEqual([['wrong', 'Slow, +5 points']]);
    expect(field).toHaveAccessibleDescription(/lowers the cost/);
    fireEvent.click(screen.getByRole('button', { name: '−5 points' }));
    expect(drawn(around(field))).toEqual([['rule', 'Slow, −5 points']]);
  });

  it('does not hurry a new entry whose other lines are still to be written', () => {
    show(editor('modifiers', null));
    const field = screen.getByRole('combobox', { name: 'Type' });
    fireEvent.focus(field);
    fireEvent.blur(field);
    expect(field).not.toHaveAccessibleDescription();
    typeIn(screen.getByRole('textbox', { name: 'Name' }), 'Slow');
    fireEvent.click(screen.getByRole('button', { name: 'Add modifier' }));
    expect(field).toHaveAccessibleDescription(/Add a Cost line/);
  });

  it('marks an emptied line that every entry needs, once it is left', () => {
    show(editor('traits', PARRY));
    const field = screen.getByRole('combobox', { name: 'Cost' });
    fireEvent.focus(field);
    typeIn(field, '');
    expect(field).not.toHaveAccessibleDescription();
    fireEvent.blur(field);
    expect(field).toHaveAccessibleDescription(/Write the cost/);
  });

  it('marks words no rule has taken only after focus leaves them', () => {
    show(editor('traits', PARRY));
    const field = screen.getByRole('combobox', { name: 'Write a rule' });
    fireEvent.focus(field);
    typeIn(field, 'something');
    expect(field).toHaveAttribute('aria-invalid', 'false');
    fireEvent.blur(field);
    expect(field).toHaveAttribute('aria-invalid', 'true');
  });

  it('outlines what a variant takes over from its race, headed by the race', async () => {
    const user = userEvent.setup();
    const elf = {
      kind: 'race',
      name: 'Elf',
      points: 10,
      attributeModifiers: { ht: 1 },
      traits: [],
      skills: [],
      features: [],
      effects: [],
      forms: [],
      variants: [
        {
          key: 'high',
          name: 'High Elf',
          points: 20,
          attributeModifiers: { ht: 1, iq: 1 },
          traits: [],
          skills: [],
          features: [],
          effects: [],
        },
      ],
    };
    show(editor('races', elf));
    typeIn(screen.getByRole('combobox', { name: 'Attributes' }), 'HT +2');
    await user.click(screen.getByRole('button', { name: 'HT +2' }));
    const parts = screen.getByRole('group', { name: 'HT +2' });
    expect(parts).toHaveTextContent('attribute: HT');
    expect(parts).toHaveTextContent('from: Elf');
    expect(screen.getByRole('button', { name: 'Keep HT +1 for High Elf' })).toBeVisible();
  });
});

it.each<[LibrarySectionKey, Record<string, unknown>]>([
  ['items', SWORD],
  ['traits', gives('dodge parry')],
  [
    'skills',
    {
      name: 'Judo',
      attribute: 'DX',
      difficulty: 'H',
      defaults: [{ kind: 'skill', name: 'Karate', modifier: -3 }],
    },
  ],
])('draws the same marks in %s whether they are read or edited', (section, fields) => {
  const entry = row(section, fields);
  const read = show(<Reading section={section} entry={entry} />);
  const reading = drawn(read.container);
  read.unmount();
  const edit = show(editor(section, entry as unknown as EntryFields));
  expect(reading.length).toBeGreaterThan(1);
  expect(drawn(edit.container)).toEqual(reading);
});

describe('names inside a rule', () => {
  beforeEach(async () => seed());
  it('stores the draft before one is followed from the editor', async () => {
    const user = userEvent.setup();
    openLibrary(`/?open=${NIGHT}&edit=1`);
    const write = await screen.findByRole('combobox', { name: 'Write a rule' });
    typeIn(write, 'Gives: +1 to Traps');
    fireEvent.keyDown(write, { key: 'Enter' });
    const field = await screen.findByRole('combobox', { name: 'Gives' });
    fireEvent.keyDown(field, { key: 'ArrowDown', altKey: true });
    await user.click(await screen.findByRole('link', { name: 'Traps' }));
    expect(await screen.findByRole('article', { name: 'Traps' })).toBeVisible();
    await waitFor(async () => expect(await getLocalDb().workingDrafts.count()).toBe(1));
    fireEvent.click(screen.getByRole('button', { name: 'Browser back' }));
    expect(await screen.findByRole('combobox', { name: 'Gives' })).toHaveValue('+1 to Traps');
  });
});

it('takes Tab from a rule into the phone strip and back, keeping it open', async () => {
  const user = userEvent.setup();
  show(
    <EntryEditor
      section="items"
      entry={row('items', SWORD)}
      library={library(SKILLS)}
      campaignId={null}
      back={{ label: 'Items', onBack: vi.fn() }}
      links={{ to: () => '?section=skills' }}
      onSave={vi.fn()}
      onSaved={vi.fn()}
      onClose={vi.fn()}
    />,
  );
  const field = screen.getByRole('combobox', { name: /Swing|Attack/ });
  await user.click(field);
  // The caret sits on a skill name, so its suggestions are open first.
  await user.keyboard('{Escape}{Alt>}{ArrowDown}{/Alt}');
  await user.tab();
  const link = screen.getByRole('link', { name: 'Broadsword' });
  expect(link).toHaveFocus();
  expect(link.closest('[data-keyboard-strip]')).not.toBeNull();
  await user.keyboard('{Escape}');
  expect(field).toHaveFocus();
  expect(screen.queryByRole('link', { name: 'Broadsword' })).toBeNull();
});
