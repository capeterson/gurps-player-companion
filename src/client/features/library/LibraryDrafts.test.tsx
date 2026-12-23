import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { getLocalDb } from '../../db/dexie.ts';
import { readDraftSession } from '../../drafts/draftSession.ts';
import { writeStoredDraft } from '../../drafts/draftStore.ts';
import * as outbox from '../../sync/outbox.ts';
import { libraryDraftScope } from './entryDraft.ts';
import {
  CAMPAIGN,
  FEAR,
  LOCKS,
  NIGHT,
  SWORD,
  choose,
  line,
  openLibrary,
  reload,
  seed,
  type,
  useWideScreen,
} from './libraryTestKit.tsx';

vi.mock('../../lib/api.ts', async (original) => ({
  ...(await original<typeof import('../../lib/api.ts')>()),
  api: vi.fn(),
}));
vi.mock('../../sync/outbox.ts', { spy: true });
vi.mock('../../components/markdown/RichTextEditor.tsx', () => ({
  RichTextEditor: (props: {
    value: string;
    onChange: (s: string) => void;
    'aria-label': string;
  }) => (
    <textarea
      aria-label={props['aria-label']}
      value={props.value}
      onChange={(event) => props.onChange(event.target.value)}
    />
  ),
}));

beforeEach(() => localStorage.clear());
afterEach(() => vi.restoreAllMocks());

const editNight = async () => {
  fireEvent.click(await screen.findByRole('button', { name: 'Edit Night Vision' }));
  return screen.findByRole('article', { name: 'Edit Night Vision' });
};
const save = () => fireEvent.click(screen.getByRole('button', { name: 'Save changes' }));
const stored = () => getLocalDb().campaignLibraryTraits.get(NIGHT);

describe('library working drafts', () => {
  it('keeps half-typed lines through Close and reload, marking the pencil and category', async () => {
    await seed();
    let view = openLibrary();
    await editNight();
    type(await line('Cost'), '5 points + ');
    type(screen.getByLabelText('Description'), 'Half a thought');
    expect(screen.getByText('Unsaved changes')).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: 'Traits' }));
    expect(await screen.findByRole('button', { name: 'Resume draft: Night Vision' })).toBeVisible();

    view = await reload(view, 1);
    expect(await screen.findByRole('button', { name: /^Traits.*unsaved draft/ })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    fireEvent.click(await screen.findByRole('button', { name: 'Resume draft: Night Vision' }));
    expect(await line('Cost')).toHaveValue('5 points + ');
    expect(screen.getByLabelText('Description')).toHaveValue('Half a thought');
    expect(await stored()).toMatchObject({ basePoints: 1 });
    expect(await getLocalDb().outbox.count()).toBe(0);
    view.unmount();
  });

  it('stores what was typed last when another entry, category or the browser takes over', async () => {
    useWideScreen();
    await seed();
    openLibrary();
    await editNight();
    type(await line('Cost'), '7 points');
    fireEvent.click(screen.getByRole('button', { name: 'Edit Fearfulness' }));
    await screen.findByRole('article', { name: 'Edit Fearfulness' });
    expect(await line('Cost')).toHaveValue('\u22122 points');
    type(await line('Cost'), '-3 points');
    fireEvent.click(screen.getByRole('button', { name: /^Skills/ }));
    await screen.findByRole('button', { name: 'Lockpicking' });
    fireEvent.click(screen.getByRole('button', { name: 'Browser back' }));
    expect(await line('Cost')).toHaveValue('-3 points');
    fireEvent.click(await screen.findByRole('button', { name: 'Resume draft: Night Vision' }));
    await screen.findByRole('article', { name: 'Edit Night Vision' });
    expect(await line('Cost')).toHaveValue('7 points');
  });

  it('offers Resume draft instead of Add for an unfinished entry, then discards it by name', async () => {
    await seed();
    const view = openLibrary();
    fireEvent.click(await screen.findByRole('button', { name: 'Add trait' }));
    type(await screen.findByRole('textbox', { name: 'Name' }), 'Half-made Gift');
    fireEvent.click(screen.getByRole('button', { name: 'Traits' }));
    expect(
      await screen.findByRole('button', { name: 'Resume draft: new trait' }),
    ).toHaveTextContent('Resume draft');
    await reload(view, 1);
    fireEvent.click(await screen.findByRole('button', { name: 'Resume draft: new trait' }));
    expect(await screen.findByRole('textbox', { name: 'Name' })).toHaveValue('Half-made Gift');
    await choose('More for Half-made Gift', 'Discard draft');
    const dialog = await screen.findByRole('dialog', { name: 'Discard changes to new trait?' });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Discard changes' }));
    expect(await screen.findByRole('button', { name: 'Add trait' })).toBeVisible();
    expect(await getLocalDb().workingDrafts.count()).toBe(0);
  });

  it('keeps editing when a discard is canceled and restores the saved entry when it is not', async () => {
    await seed();
    openLibrary();
    await editNight();
    type(screen.getByLabelText('Description'), 'Throwaway');
    for (const [answer, value] of [
      ['Keep editing', 'Throwaway'],
      ['Discard changes', '**See** in darkness'],
    ] as const) {
      await choose('More for Night Vision', 'Discard changes');
      const dialog = await screen.findByRole('dialog', {
        name: 'Discard changes to Night Vision?',
      });
      fireEvent.click(within(dialog).getByRole('button', { name: answer }));
      await waitFor(() => expect(screen.getByLabelText('Description')).toHaveValue(value));
    }
    await waitFor(async () => expect(await getLocalDb().workingDrafts.count()).toBe(0));
    expect(await getLocalDb().outbox.count()).toBe(0);
  });

  it('removes a rule by deleting its text, and offers it again', async () => {
    await seed();
    openLibrary('/?section=skills');
    fireEvent.click(await screen.findByRole('button', { name: 'Edit Lockpicking' }));
    const defaults = await line('Defaults');
    defaults.focus();
    type(defaults, '');
    defaults.blur();
    await waitFor(() => expect(screen.queryByRole('combobox', { name: 'Defaults' })).toBeNull());
    fireEvent.focus(screen.getByRole('combobox', { name: 'Write a rule' }));
    expect(screen.getByRole('option', { name: /^Defaults\b/ })).toBeVisible();
    save();
    await waitFor(async () => expect(await getLocalDb().outbox.count()).toBe(1));
    expect(await getLocalDb().campaignLibrarySkills.get(LOCKS)).toMatchObject({ defaults: null });
  });
});

describe('saving a library entry', () => {
  it('saves once, clears the draft and returns to the row', async () => {
    await seed();
    openLibrary();
    await editNight();
    type(await line('Cost'), '4 points');
    const button = screen.getByRole('button', { name: 'Save changes' });
    fireEvent.click(button);
    fireEvent.click(button);
    await waitFor(() => expect(screen.getByRole('button', { name: 'Night Vision' })).toHaveFocus());
    expect(await getLocalDb().outbox.toArray()).toEqual([
      expect.objectContaining({
        entityId: NIGHT,
        command: 'patch',
        attemptedValue: expect.objectContaining({ basePoints: 4, sourceLocator: '71' }),
      }),
    ]);
    await waitFor(async () => expect(await getLocalDb().workingDrafts.count()).toBe(0));
  });

  it('lists every problem on Save, goes to the first, and saves once they are fixed', async () => {
    await seed();
    openLibrary();
    await editNight();
    type(await line('Cost'), 'fifteen');
    type(await line('Source'), 'Q12');
    save();
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('2 things to fix before saving');
    expect(await line('Cost')).toHaveFocus();
    expect(screen.getByRole('button', { name: 'Save changes' })).toBeEnabled();
    fireEvent.click(within(alert).getByRole('button', { name: /^Source: No book here/ }));
    const source = (await line('Source')) as HTMLTextAreaElement;
    expect(source).toHaveFocus();
    expect(source.value.slice(source.selectionStart, source.selectionEnd)).toBe('Q');
    type(source, 'B12');
    expect(screen.getByRole('alert')).toHaveTextContent('One thing to fix before saving');
    type(await line('Cost'), '15 points');
    expect(screen.queryByRole('alert')).toBeNull();
    save();
    await waitFor(async () =>
      expect(await stored()).toMatchObject({ basePoints: 15, source: 'B12' }),
    );
  });

  it('names a taken name, links to it and keeps the draft as typed', async () => {
    await seed();
    openLibrary();
    fireEvent.click(await screen.findByRole('button', { name: 'Add trait' }));
    const name = await screen.findByRole('textbox', { name: 'Name' });
    type(name, 'night  vision');
    type(await line('Type'), 'advantage');
    const write = screen.getByRole('combobox', { name: 'Write a rule' });
    type(write, 'source: b 72');
    fireEvent.keyDown(write, { key: 'Enter' });
    fireEvent.click(screen.getByRole('button', { name: 'Add trait' }));
    const link = await screen.findByRole('button', {
      name: 'Name: Another trait here is already called Night Vision in B71.',
    });
    fireEvent.click(link);
    expect(name).toHaveFocus();
    expect(await line('Type')).toHaveValue('advantage');
    expect(await line('Source')).toHaveValue('b 72');
    expect(await getLocalDb().outbox.count()).toBe(0);
  });

  it('keeps the words and the reason when this device cannot store the change', async () => {
    await seed();
    openLibrary();
    await editNight();
    type(await line('Cost'), '-4 points');
    vi.mocked(outbox.enqueueEntityPatch).mockRejectedValueOnce(new Error('Storage is full'));
    save();
    expect(await screen.findByText('Storage is full')).toBeVisible();
    expect(await line('Cost')).toHaveValue('-4 points');
    expect(screen.getByText('Unsaved changes')).toBeVisible();
    save();
    await waitFor(async () => expect(await stored()).toMatchObject({ basePoints: -4 }));
  });

  it('keeps typing that continues during a slow save, in the same and in another line', async () => {
    await seed();
    openLibrary();
    await editNight();
    type(await line('Cost'), '4 points');
    const slow = Promise.withResolvers<void>();
    const { enqueueEntityPatch } =
      await vi.importActual<typeof import('../../sync/outbox.ts')>('../../sync/outbox.ts');
    vi.mocked(outbox.enqueueEntityPatch).mockImplementationOnce(async (args) => {
      await slow.promise;
      await enqueueEntityPatch(args);
    });
    save();
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Save changes' })).toBeDisabled(),
    );
    type(await line('Cost'), '6 points');
    type(screen.getByLabelText('Description'), 'Typed meanwhile');
    await act(async () => slow.resolve());
    await waitFor(async () => expect(await stored()).toMatchObject({ basePoints: 4 }));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Save changes' })).toBeEnabled());
    expect(await line('Cost')).toHaveValue('6 points');
    expect(screen.getByLabelText('Description')).toHaveValue('Typed meanwhile');
    expect(screen.queryByRole('region', { name: 'Changed elsewhere' })).toBeNull();
    save();
    await waitFor(async () =>
      expect(await stored()).toMatchObject({ basePoints: 6, description: 'Typed meanwhile' }),
    );
  });

  it('turns typing that continues while an entry is added into an edit of it, not a second entry', async () => {
    await seed();
    openLibrary();
    fireEvent.click(await screen.findByRole('button', { name: 'Add trait' }));
    type(await screen.findByRole('textbox', { name: 'Name' }), 'Luck');
    const slow = Promise.withResolvers<void>();
    const { enqueueCreate } =
      await vi.importActual<typeof import('../../sync/outbox.ts')>('../../sync/outbox.ts');
    vi.mocked(outbox.enqueueCreate).mockImplementationOnce(async (args) => {
      await slow.promise;
      await enqueueCreate(args);
    });
    fireEvent.click(screen.getByRole('button', { name: 'Add trait' }));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Add trait' })).toBeDisabled());
    type(screen.getByLabelText('Description'), 'Good fortune');
    await act(async () => slow.resolve());
    await screen.findByRole('article', { name: 'Edit Luck' });
    expect(screen.getByLabelText('Description')).toHaveValue('Good fortune');
    save();
    await waitFor(async () => {
      const luck = (await getLocalDb().campaignLibraryTraits.toArray()).filter(
        ({ name }) => name === 'Luck',
      );
      expect(luck.map(({ description }) => description)).toEqual(['Good fortune']);
    });
  });

  it('merges another line changed elsewhere and asks about the same one', async () => {
    await seed();
    openLibrary();
    await editNight();
    type(screen.getByLabelText('Description'), 'Mine');
    await act(async () => {
      await getLocalDb().campaignLibraryTraits.update(NIGHT, {
        description: 'Theirs',
        name: 'Dark Vision',
      });
    });
    const review = await screen.findByRole('region', { name: 'Changed elsewhere' });
    expect(review).toHaveTextContent('Mine');
    expect(review).toHaveTextContent('Theirs');
    expect(screen.getByRole('textbox', { name: 'Name' })).toHaveValue('Dark Vision');
    save();
    expect(await getLocalDb().outbox.count()).toBe(0);
    fireEvent.click(within(review).getByRole('button', { name: 'Keep my Description' }));
    save();
    await waitFor(async () =>
      expect(await stored()).toMatchObject({ name: 'Dark Vision', description: 'Mine' }),
    );
  });

  it('keeps an attack\u2019s hidden details when its line is kept over a change elsewhere', async () => {
    await seed();
    const modes = [
      { key: 'swing-key', name: 'Swing', damage: 'sw+1 cut', reach: '1' },
      { key: 'thrust-key', name: 'Thrust', damage: 'thr+1 cr', reach: '1' },
    ];
    await getLocalDb().campaignLibraryItems.update(SWORD, { weaponData: { modes } } as never);
    openLibrary('/?section=items');
    fireEvent.click(await screen.findByRole('button', { name: 'Edit Broadsword' }));
    const [, thrust] = await screen.findAllByRole('combobox', { name: 'Attack' });
    if (!thrust) throw new Error('two attacks expected');
    type(thrust, (thrust as HTMLTextAreaElement).value.replace('thr+1', 'thr+2'));
    await act(async () => {
      await getLocalDb().campaignLibraryItems.update(SWORD, {
        weaponData: { modes: modes.slice(1) },
      } as never);
    });
    const review = await screen.findByRole('region', { name: 'Changed elsewhere' });
    fireEvent.click(within(review).getByRole('button', { name: 'Keep my Attack' }));
    save();
    await waitFor(async () => expect(await getLocalDb().outbox.count()).toBe(1));
    const saved = (await getLocalDb().campaignLibraryItems.get(SWORD))?.weaponData?.modes ?? [];
    expect(saved.map(({ key, damage }) => [key, damage])).toContainEqual([
      'thrust-key',
      'thr+2 cr',
    ]);
  });
});

describe('editing as YAML', () => {
  it('keeps unreadable YAML through a reload, refuses to save it and can drop it', async () => {
    await seed();
    const view = openLibrary();
    await editNight();
    await choose('More for Night Vision', 'Edit as YAML');
    type(await screen.findByLabelText('Entry as YAML'), 'name: [');
    fireEvent.click(screen.getByRole('button', { name: 'Traits' }));
    await reload(view, 1);
    fireEvent.click(await screen.findByRole('button', { name: 'Resume draft: Night Vision' }));
    expect(await screen.findByLabelText('Entry as YAML')).toHaveValue('name: [');
    save();
    expect(await getLocalDb().outbox.count()).toBe(0);
    fireEvent.click(screen.getByRole('button', { name: 'Drop the YAML changes' }));
    expect(await line('Cost')).toHaveValue('1 point');
    expect(screen.queryByText('Unsaved changes')).toBeNull();
  });

  it('carries line edits into YAML and YAML edits back into lines, then saves both', async () => {
    await seed();
    openLibrary();
    await editNight();
    type(await line('Cost'), '3 points');
    await choose('More for Night Vision', 'Edit as YAML');
    const yaml = (await screen.findByLabelText('Entry as YAML')) as HTMLTextAreaElement;
    expect(yaml.value).toContain('basePoints: 3');
    expect(yaml.value).toContain('sourceKey: "b: basic set"');
    type(
      yaml,
      yaml.value
        .replace('**See** in darkness', 'Typed in YAML')
        .concat('tags: [sense]\n')
        .replace('tags: []\n', ''),
    );
    fireEvent.click(screen.getAllByRole('button', { name: 'Edit as lines' }).at(-1) as HTMLElement);
    expect(await line('Tags')).toHaveValue('sense');
    expect(await line('Cost')).toHaveValue('3 points');
    expect(screen.getByLabelText('Description')).toHaveValue('Typed in YAML');
    save();
    await waitFor(async () =>
      expect(await stored()).toMatchObject({
        basePoints: 3,
        description: 'Typed in YAML',
        tags: ['sense'],
        sourceLocator: '71',
      }),
    );
  });

  it('clears a field left out of the YAML instead of keeping its old value', async () => {
    await seed();
    openLibrary();
    await editNight();
    await choose('More for Night Vision', 'Edit as YAML');
    type(
      await screen.findByLabelText('Entry as YAML'),
      'name: Night Vision\nkind: advantage\nbasePoints: 1\n',
    );
    save();
    await waitFor(async () => expect(await getLocalDb().outbox.count()).toBe(1));
    expect(await stored()).toMatchObject({ description: null, sourceId: null, source: null });
  });

  it('shows a price no line can say in words, and keeps it while other lines change', async () => {
    await seed();
    const calculation = {
      version: 1,
      inputs: [
        {
          key: 'quality',
          label: 'Quality',
          kind: 'number',
          unit: 'level',
          min: 0,
          max: 5,
          step: 1,
          default: 2,
        },
      ],
      tables: [],
      nodes: [
        { id: 'q', op: 'input', key: 'quality' },
        { id: 'each', op: 'constant', value: 6 },
        { id: 'total', op: 'multiply', args: ['q', 'each'] },
      ],
      outputs: [
        {
          key: 'points',
          node: 'total',
          unit: 'points',
          rounding: 'exact',
          increment: 1,
          min: 0,
          max: 100,
        },
      ],
    };
    await getLocalDb().campaignLibraryTraits.update(NIGHT, { calculation } as never);
    openLibrary();
    const entry = await editNight();
    expect(entry).toHaveTextContent(
      'Cost: Custom formula using Quality. 12 points at the starting values.',
    );
    expect(screen.queryByRole('combobox', { name: 'Cost' })).toBeNull();
    // Beside the price, besides the entry's menu.
    expect(within(entry).getAllByRole('button', { name: 'Edit as YAML' })).toHaveLength(2);
    type(screen.getByLabelText('Description'), 'Changed');
    save();
    await waitFor(async () => expect(await getLocalDb().outbox.count()).toBe(1));
    expect((await stored())?.calculation).toEqual(calculation);
  });
});

describe('drafts stored by the previous editor', () => {
  async function storeOld(changes: Record<string, unknown>, base: Record<string, unknown> = {}) {
    const { accountId, sessionId } = readDraftSession();
    await writeStoredDraft({
      accountId: accountId as string,
      sessionId: sessionId as string,
      writerId: 'old-tab',
      scope: libraryDraftScope(CAMPAIGN, 'traits', NIGHT),
      label: 'Night Vision',
      state: { changes, base },
    });
  }
  const resume = async () =>
    fireEvent.click(await screen.findByRole('button', { name: 'Resume draft: Night Vision' }));

  it('continues a complete one as lines, without a false conflict', async () => {
    await seed();
    await storeOld(
      { basePoints: 9, description: 'Old words' },
      { basePoints: 1, description: '**See** in darkness' },
    );
    openLibrary();
    await resume();
    expect(await line('Cost')).toHaveValue('9 points');
    expect(screen.getByLabelText('Description')).toHaveValue('Old words');
    expect(screen.queryByRole('region', { name: 'Changed elsewhere' })).toBeNull();
    save();
    await waitFor(async () =>
      expect(await stored()).toMatchObject({ basePoints: 9, description: 'Old words' }),
    );
  });

  it.each([
    ['a half-typed value', { basePoints: '-' }, 'basePoints: "-"'],
    ['raw YAML', { $rawYaml: 'name: [half' }, 'name: [half'],
  ])('shows %s as YAML, so nothing typed is lost', async (_what, changes, text) => {
    await seed();
    await storeOld(changes);
    openLibrary();
    await resume();
    const yaml = (await screen.findByLabelText('Entry as YAML')) as HTMLTextAreaElement;
    expect(yaml.value).toContain(text);
  });
});

it('adopts a changed search or entry in the URL without a stale search overwriting it', async () => {
  useWideScreen();
  await seed();
  openLibrary();
  const search = await screen.findByRole('searchbox');
  type(search, 'Fear');
  // Navigate before the delayed search write fires.
  fireEvent.click(screen.getByRole('button', { name: 'Link to Night search' }));
  await waitFor(() => expect(search).toHaveValue('Night'));
  await act(() => new Promise((resolve) => setTimeout(resolve, 450)));
  expect(screen.getByLabelText('Current URL')).toHaveTextContent('?q=Night');
  fireEvent.click(screen.getByRole('button', { name: 'Link to Fearfulness' }));
  expect(await screen.findByRole('article', { name: 'Fearfulness' })).toBeVisible();
  expect(search).toHaveValue('');
  expect(screen.getByLabelText('Current URL')).toHaveTextContent(`?open=${FEAR}`);
});
