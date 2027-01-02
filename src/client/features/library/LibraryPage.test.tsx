import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { flushSync } from 'react-dom';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { campaignHouseRules } from '../../../shared/schemas/campaign.ts';
import { getLocalDb } from '../../db/dexie.ts';
import { api } from '../../lib/api.ts';
import { flashBus } from '../../sync/flashBus.ts';
import {
  BASIC,
  CAMPAIGN,
  FEAR,
  LOCKS,
  MARTIAL,
  NIGHT,
  SWORD,
  TRAPS,
  choose,
  item,
  line,
  maneuver,
  openLibrary,
  seed,
  skill,
  trait,
  type,
  useWideScreen,
} from './libraryTestKit.tsx';

vi.mock('../../lib/api.ts', async (original) => ({
  ...(await original<typeof import('../../lib/api.ts')>()),
  api: vi.fn(),
}));
// Browser coverage exercises the real rich text editor.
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

beforeEach(() => {
  vi.clearAllMocks();
  localStorage.clear();
});
afterEach(() => vi.restoreAllMocks());

const row = async (name: string) =>
  (await screen.findByRole('button', { name })).closest('li') as HTMLLIElement;

it('shows one useful fact and the price of each entry, without badges or repeated values', async () => {
  await seed();
  await getLocalDb().campaignLibraryTraits.update(FEAR, {
    status: 'needs_review',
    role: 'example',
    restricted: true,
    preferredEdition: true,
  });
  openLibrary();
  expect(await row('Night Vision')).toHaveTextContent(/^Night Vision1$/);
  expect(await row('Fearfulness')).toHaveTextContent(/^Fearfulness−2$/);
  fireEvent.click(screen.getByRole('button', { name: /^Skills/ }));
  expect(await row('Lockpicking')).toHaveTextContent(/^LockpickingIQ\/Average$/);
});

it('describes an item by its attacks or armor and its cost', async () => {
  await seed();
  await getLocalDb().campaignLibraryItems.bulkPut([
    item(SWORD, {
      name: 'Broadsword',
      category: 'melee weapons',
      cost: 500,
      weaponData: {
        modes: [
          { key: 'swing', name: 'Swing', damage: 'sw+1 cut' },
          { key: 'thrust', name: 'Thrust', damage: 'thr-1 cr' },
        ],
      },
    }),
    item('0193b3c0-f1f0-7000-8000-00000000f016', {
      name: 'Breastplate',
      category: 'armor',
      cost: 1300,
      isArmor: true,
      armor: { dr: 5, locations: ['torso', 'groin'] },
    }),
  ]);
  openLibrary('/?section=items');
  expect(await row('Broadsword')).toHaveTextContent('Broadswordsw+1 cut · thr−1 cr$500');
  expect(await row('Breastplate')).toHaveTextContent('BreastplateDR 5 · torso, groin$1,300');
});

it('tells editions of one name apart by their book', async () => {
  await seed();
  await getLocalDb().campaignLibraryTraits.put(
    trait('0193b3c0-f1f0-7000-8000-00000000f017', {
      name: 'Night Vision',
      sourceId: MARTIAL,
      source: 'MA9',
      sourceLocator: '9',
    }),
  );
  openLibrary();
  const editions = await screen.findAllByRole('button', { name: 'Night Vision' });
  expect(
    editions.map((entry) => within(entry).getByText(/^(B71|MA9)$/).textContent).sort(),
  ).toEqual(['B71', 'MA9']);
});

it('counts the entries of each sourcebook and follows local changes', async () => {
  await seed();
  openLibrary('/?section=sources');
  expect(await row('Basic Set')).toHaveTextContent('Basic SetB1 entry');
  await getLocalDb().campaignLibrarySkills.update(LOCKS, { sourceId: BASIC });
  await waitFor(async () => expect(await row('Basic Set')).toHaveTextContent('2 entries'));
});

it('finds a source-linked maneuver and distinguishes rules from guidance in its printed entry', async () => {
  await seed();
  const id = '0193b3c0-f1f0-7000-8000-00000000f020';
  await getLocalDb().campaignLibraryManeuvers.put(
    maneuver(id, {
      name: 'Lantern Guard',
      sourceId: BASIC,
      sourceLocator: '71',
      status: 'reference_only',
      mechanics: { movement: { allowance: 'step' }, defense: { unavailable: ['parry'] } },
      eligibility: 'Carry a lit lantern.',
    }),
  );
  openLibrary('/?section=sources');
  expect(await row('Basic Set')).toHaveTextContent('2 entries');
  fireEvent.click(screen.getByRole('button', { name: /^Maneuvers/ }));
  const entryRow = await row('Lantern Guard');
  expect(entryRow).toHaveTextContent('Lantern GuardStep');
  fireEvent.click(within(entryRow).getByRole('button', { name: 'Lantern Guard' }));
  const entry = await screen.findByRole('article', { name: 'Lantern Guard' });
  expect(within(entry).getByRole('button', { name: 'No Parry' })).toBeVisible();
  expect(within(entry).getByText('Carry a lit lantern.')).toBeVisible();
  expect(within(entry).getByText('Reference only')).toBeVisible();
  expect(within(entry).queryByRole('button', { name: 'Carry a lit lantern.' })).toBeNull();
});

it('opens the read-only Standard catalog by link and only lists enabled optional maneuvers', async () => {
  await seed();
  openLibrary('/?section=maneuvers&open=standard:all_out_defense');
  const standard = await screen.findByRole('article', { name: 'All-Out Defense' });
  expect(within(standard).queryByRole('button', { name: /^Edit/ })).toBeNull();
  expect(within(standard).queryByRole('button', { name: /^More for/ })).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Maneuvers' }));
  const group = await screen.findByRole('region', { name: 'Standard' });
  expect(within(group).getByRole('button', { name: 'All-Out Defense' })).toBeVisible();
  expect(within(group).queryByRole('button', { name: 'Committed Attack' })).toBeNull();
  await getLocalDb().campaigns.update(CAMPAIGN, {
    houseRules: campaignHouseRules.parse({ combatOptions: { committed_attack: 'martial_arts' } }),
  });
  const committed = await within(group).findByRole('button', { name: 'Committed Attack' });
  fireEvent.click(committed);
  const optional = await screen.findByRole('article', { name: 'Committed Attack' });
  expect(within(optional).getByText(/MA99–100/)).toBeVisible();
});

it('opens a name as printed lines and rendered prose, and leads to the rules it names', async () => {
  await seed();
  openLibrary('/?section=skills');
  fireEvent.click(await screen.findByRole('button', { name: 'Lockpicking' }));
  const entry = await screen.findByRole('article', { name: 'Lockpicking' });
  expect(entry).toHaveTextContent('Lockpicking(IQ/Average)');
  expect(entry).toHaveTextContent('Defaults: Traps−3');
  expect(await within(entry).findByText('Opens locks')).toBeVisible();
  // On a narrow screen the entry replaces the list.
  expect(screen.queryByRole('searchbox')).toBeNull();
  fireEvent.click(within(entry).getByRole('button', { name: 'Traps−3' }));
  fireEvent.click(within(entry).getByRole('link', { name: 'Traps' }));
  expect(await screen.findByRole('article', { name: 'Traps' })).toBeVisible();
  fireEvent.click(screen.getByRole('button', { name: 'Browser back' }));
  expect(await screen.findByRole('article', { name: 'Lockpicking' })).toBeVisible();
});

it('returns from an entry to the same search, category and row', async () => {
  await seed();
  openLibrary('/?section=skills');
  type(await screen.findByRole('searchbox'), 'locks');
  await waitFor(() => expect(screen.queryByRole('button', { name: 'Traps' })).toBeNull());
  fireEvent.click(screen.getByRole('button', { name: 'Lockpicking' }));
  await screen.findByRole('article', { name: 'Lockpicking' });
  fireEvent.click(screen.getByRole('button', { name: 'Skills' }));
  expect(await screen.findByRole('searchbox')).toHaveValue('locks');
  await waitFor(() => expect(screen.getByRole('button', { name: 'Lockpicking' })).toHaveFocus());
  expect(screen.queryByRole('button', { name: 'Traps' })).toBeNull();
});

it('keeps the list beside the entry on a wide screen', async () => {
  useWideScreen();
  await seed();
  openLibrary();
  fireEvent.click(await screen.findByRole('button', { name: 'Night Vision' }));
  expect(await screen.findByRole('article', { name: 'Night Vision' })).toBeVisible();
  expect(screen.getByRole('button', { name: 'Fearfulness' })).toBeVisible();
  expect(screen.getByRole('button', { name: 'Night Vision' })).toHaveAttribute(
    'aria-current',
    'true',
  );
});

it('searches the open category first and links to matches in the others', async () => {
  await seed();
  openLibrary();
  type(await screen.findByRole('searchbox', { name: 'Search library' }), 'night');
  await waitFor(() => expect(screen.queryByRole('button', { name: 'Fearfulness' })).toBeNull());
  expect(screen.getByText('1 of 2 traits')).toBeVisible();
  expect(screen.queryByRole('button', { name: 'Traps' })).toBeNull();
  fireEvent.click(screen.getByText('Matches in 1 other category'));
  fireEvent.click(screen.getByRole('button', { name: 'Skills (1)' }));
  expect(await screen.findByRole('button', { name: 'Traps' })).toBeVisible();
  expect(screen.getByRole('searchbox')).toHaveValue('night');
  expect(screen.getByRole('button', { name: 'Traits (1)' })).toBeVisible();
});

it('says No matches and clears every filter at once', async () => {
  await seed();
  openLibrary();
  fireEvent.change(await screen.findByRole('combobox', { name: 'Source' }), {
    target: { value: MARTIAL },
  });
  expect(await screen.findByText('No matches')).toBeVisible();
  type(screen.getByRole('searchbox'), 'zzz');
  fireEvent.click(screen.getByRole('button', { name: 'Clear filters' }));
  expect(await screen.findByRole('button', { name: 'Fearfulness' })).toBeVisible();
  expect(screen.getByRole('searchbox')).toHaveValue('');
  expect(screen.getByRole('combobox', { name: 'Source' })).toHaveValue('');
});

it('searches words across description and book, never ids', async () => {
  await seed();
  openLibrary();
  type(await screen.findByRole('searchbox'), 'DARKNESS b71 basic');
  await waitFor(() => expect(screen.queryByRole('button', { name: 'Fearfulness' })).toBeNull());
  expect(screen.getByRole('button', { name: 'Night Vision' })).toBeVisible();
  type(screen.getByRole('searchbox'), '00000000b001');
  expect(await screen.findByText('No matches')).toBeVisible();
});

it('groups traits by kind, remembers folded headings and shows every match while searching', async () => {
  await seed();
  const view = openLibrary();
  await screen.findByRole('button', { name: 'Night Vision' });
  const headings = screen
    .getAllByRole('heading', { level: 3 })
    .map((heading) => heading.textContent);
  expect(headings).toEqual(['Advantage', 'Disadvantage']);
  fireEvent.click(screen.getByRole('button', { name: 'Advantage' }));
  expect(screen.queryByRole('button', { name: 'Night Vision' })).toBeNull();
  view.unmount();
  openLibrary();
  await screen.findByRole('button', { name: 'Fearfulness' });
  expect(screen.queryByRole('button', { name: 'Night Vision' })).toBeNull();
  type(screen.getByRole('searchbox'), 'night');
  expect(await screen.findByRole('button', { name: 'Night Vision' })).toBeVisible();
});

it('opens a linked entry and explains a link to one that is gone', async () => {
  await seed();
  const view = openLibrary(`/?section=skills&open=${TRAPS}`);
  expect(await screen.findByRole('article', { name: 'Traps' })).toBeVisible();
  view.unmount();
  openLibrary('/?section=skills&open=missing');
  expect(await screen.findByText('This skill is not in the library.')).toBeVisible();
});

it('gives members the entries without owner controls or notes about what they cannot see', async () => {
  await seed({ owner: false });
  await getLocalDb().campaignLibraryTraits.update(NIGHT, { status: 'reference_only' });
  openLibrary(`/?open=${NIGHT}&edit=1`);
  const entry = await screen.findByRole('article', { name: 'Night Vision' });
  expect(entry).not.toHaveTextContent('reference');
  // The rest of its buttons are the rules it prints, which players may open too.
  expect(
    within(entry)
      .getAllByRole('button')
      .map((button) => button.textContent),
  ).toEqual(['Traits', 'Advantage', '1 point']);
  fireEvent.click(screen.getByRole('button', { name: 'Traits' }));
  expect(await screen.findByRole('button', { name: 'Night Vision' })).toBeVisible();
  expect(screen.queryByRole('button', { name: /^(Edit|Add|Select)/ })).toBeNull();
});

it('adds an entry through the outbox and returns to its row', async () => {
  await seed();
  openLibrary();
  fireEvent.click(await screen.findByRole('button', { name: 'Add trait' }));
  type(await screen.findByRole('textbox', { name: 'Name' }), 'Acute Hearing');
  type(await line('Cost'), '2/level, up to level 4');
  fireEvent.click(screen.getByRole('button', { name: 'Add trait' }));
  await waitFor(() => expect(screen.getByRole('button', { name: 'Acute Hearing' })).toHaveFocus());
  expect(await getLocalDb().outbox.toArray()).toEqual([
    expect.objectContaining({
      entityClass: 'campaign_library_trait',
      command: 'create',
      attemptedValue: expect.objectContaining({
        name: 'Acute Hearing',
        kind: 'advantage',
        pointsPerLevel: 2,
        maxLevel: 4,
      }),
    }),
  ]);
  expect(api).not.toHaveBeenCalled();
});

it('adds another of the same type and book, with the name ready to type', async () => {
  await seed();
  openLibrary();
  fireEvent.click(await screen.findByRole('button', { name: 'Add trait' }));
  type(await screen.findByRole('textbox', { name: 'Name' }), 'Bad Sight');
  type(await line('Type'), 'Disadvantage');
  type(await line('Cost'), '-10 points');
  const write = screen.getByRole('combobox', { name: 'Write a rule' });
  type(write, 'Source: B123');
  fireEvent.keyDown(write, { key: 'Enter' });
  expect(await line('Source')).toHaveValue('B123');
  fireEvent.click(screen.getByRole('button', { name: 'Add and start another' }));
  await waitFor(() => expect(screen.getByRole('textbox', { name: 'Name' })).toHaveValue(''));
  expect(screen.getByRole('textbox', { name: 'Name' })).toHaveFocus();
  expect(await line('Type')).toHaveValue('Disadvantage');
  expect(await line('Source')).toHaveValue('B');
  expect(await line('Cost')).toHaveValue('0 points');
  // Nothing was typed yet, so there is nothing to resume.
  expect(screen.queryByText('Unsaved changes')).toBeNull();
  expect(await getLocalDb().outbox.count()).toBe(1);
});

it('says where a saved entry went when the filters hide it, and shows it on request', async () => {
  await seed();
  openLibrary();
  type(await screen.findByRole('searchbox'), 'night');
  fireEvent.click(await screen.findByRole('button', { name: 'Edit Night Vision' }));
  type(await screen.findByRole('textbox', { name: 'Name' }), 'Dark Sight');
  type(screen.getByLabelText('Description'), 'Sees without light');
  fireEvent.click(screen.getByRole('button', { name: 'Save changes' }));
  expect(
    await screen.findByText(/Dark Sight is saved, but the filters hide it here/),
  ).toBeVisible();
  fireEvent.click(screen.getByRole('button', { name: 'Show it' }));
  await waitFor(() => expect(screen.getByRole('button', { name: 'Dark Sight' })).toHaveFocus());
});

it('opens the entry clicked while the search is still being written to the URL', async () => {
  await seed();
  openLibrary();
  const search = await screen.findByRole('searchbox');
  const entry = await screen.findByRole('button', { name: 'Night Vision' });
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  try {
    act(() => {
      fireEvent.click(entry);
      // The router has the new URL, but React has not rendered it yet.
      flushSync(() => type(search, 'night'));
      vi.advanceTimersByTime(300);
    });
  } finally {
    vi.useRealTimers();
  }
  await waitFor(() =>
    expect(screen.getByLabelText('Current URL')).toHaveTextContent(`open=${NIGHT}`),
  );
  expect(screen.getByLabelText('Current URL')).toHaveTextContent('q=night');
});

it('duplicates an entry with its own name and key, leaving the original alone', async () => {
  await seed();
  await getLocalDb().campaignLibraryTraits.update(NIGHT, {
    key: 'night vision',
    preferredEdition: true,
  });
  openLibrary(`/?open=${NIGHT}`);
  await choose('More for Night Vision', 'Duplicate');
  const name = await screen.findByRole('textbox', { name: 'Name' });
  expect(name).toHaveValue('Night Vision copy');
  expect(name).toHaveFocus();
  fireEvent.click(screen.getByRole('button', { name: 'Add trait' }));
  await waitFor(async () => expect(await getLocalDb().outbox.count()).toBe(1));
  const [op] = await getLocalDb().outbox.toArray();
  expect(op?.command).toBe('create');
  expect(op?.entityId).not.toBe(NIGHT);
  expect(op?.attemptedValue).toMatchObject({
    name: 'Night Vision copy',
    sourceId: BASIC,
    preferredEdition: false,
  });
  expect((op?.attemptedValue as { key?: string }).key).toBeUndefined();
});

it('adds another edition once it cites a different book', async () => {
  await seed();
  openLibrary(`/?open=${NIGHT}`);
  await choose('More for Night Vision', 'Add another edition');
  const source = await line('Source');
  expect(source).toHaveFocus();
  type(source, 'B72');
  fireEvent.click(screen.getByRole('button', { name: 'Add trait' }));
  fireEvent.click(
    await screen.findByRole('button', {
      name: /Source: Another trait here is already called Night Vision/,
    }),
  );
  expect(source).toHaveFocus();
  type(source, 'MA12');
  fireEvent.click(screen.getByRole('button', { name: 'Add trait' }));
  await waitFor(async () => expect(await getLocalDb().outbox.count()).toBe(1));
  expect((await getLocalDb().outbox.toArray())[0]?.attemptedValue).toMatchObject({
    name: 'Night Vision',
    key: 'night vision',
    sourceId: MARTIAL,
    sourceLocator: '12',
  });
});

it('asks before a duplicate replaces an unfinished new entry', async () => {
  await seed();
  openLibrary();
  fireEvent.click(await screen.findByRole('button', { name: 'Add trait' }));
  type(await screen.findByRole('textbox', { name: 'Name' }), 'Half-made Gift');
  fireEvent.click(screen.getByRole('button', { name: 'Traits' }));
  await screen.findByRole('button', { name: 'Resume draft: new trait' });
  fireEvent.click(screen.getByRole('button', { name: 'Night Vision' }));
  await choose('More for Night Vision', 'Duplicate');
  const dialog = await screen.findByRole('dialog', { name: 'Discard the unfinished new trait?' });
  fireEvent.click(within(dialog).getByRole('button', { name: 'Discard draft' }));
  expect(await screen.findByRole('textbox', { name: 'Name' })).toHaveValue('Night Vision copy');
});

it('deletes an entry from its menu after naming it', async () => {
  await seed();
  openLibrary(`/?open=${NIGHT}`);
  await choose('More for Night Vision', 'Delete');
  const dialog = await screen.findByRole('dialog', { name: 'Delete Night Vision?' });
  fireEvent.click(within(dialog).getByRole('button', { name: 'Delete' }));
  expect(await screen.findByRole('button', { name: 'Fearfulness' })).toBeVisible();
  await waitFor(() => expect(screen.queryByRole('button', { name: 'Night Vision' })).toBeNull());
  expect(await getLocalDb().outbox.toArray()).toEqual([
    expect.objectContaining({ command: 'delete', entityId: NIGHT }),
  ]);
});

it('pulses the row of an entry whose change the server refused', async () => {
  await seed();
  openLibrary();
  const entry = await row('Night Vision');
  await waitFor(() => {
    flashBus.emit({ key: `campaign_library_trait:${NIGHT}:entry`, reason: 'refused' });
    expect(entry).toHaveAttribute('data-flashing', 'true');
  });
});

// ---------------------------------------------------------------- several at once

async function select(...names: string[]) {
  fireEvent.click(await screen.findByRole('button', { name: /^Select / }));
  for (const name of names)
    fireEvent.click(await screen.findByRole('checkbox', { name: `Select ${name}` }));
}

it('moves the selected entries to another source in one gesture, after naming the results', async () => {
  await seed();
  const clash = '0193b3c0-f1f0-7000-8000-00000000f018';
  await getLocalDb().campaignLibraryTraits.bulkPut([
    trait(clash, {
      name: 'Fearfulness',
      kind: 'disadvantage',
      sourceId: MARTIAL,
      source: 'MA',
      basePoints: -2,
    }),
    trait('0193b3c0-f1f0-7000-8000-00000000f019', { name: 'Luck', source: 'MA50', basePoints: 15 }),
  ]);
  await getLocalDb().campaignLibraryModifiers.put({
    id: '0193b3c0-f1f0-7000-8000-00000000f020',
    campaignId: '0193b3c0-f1f0-7000-8000-00000000ca11',
    name: 'Only at sea',
    category: 'limitation',
    costType: 'percent',
    calculation: null,
    status: 'reference_only',
    tags: [],
    applicability: {
      universal: false,
      traitKinds: [],
      traitTags: [],
      traits: [{ section: 'traits', key: 'night vision', sourceId: BASIC, kind: 'advantage' }],
    },
    revision: 1,
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
  } as never);
  openLibrary();
  await select('Night Vision', 'Luck');
  for (const box of screen.getAllByRole('checkbox', { name: 'Select Fearfulness' }))
    fireEvent.click(box);
  expect(screen.getByText('4 selected')).toBeVisible();
  fireEvent.click(screen.getByRole('button', { name: 'Change source' }));
  fireEvent.change(await screen.findByLabelText('New source'), { target: { value: MARTIAL } });
  const changes = screen.getByRole('list', { name: 'Will change' });
  expect(changes).toHaveTextContent('Night VisionB71 → MA71');
  // The page an older citation names is kept.
  expect(changes).toHaveTextContent('LuckMA50 → MA50');
  expect(screen.getByText('Rules that name them are updated too: Only at sea.')).toBeVisible();
  expect(screen.getByText('Fearfulness: MA already has one by that name.')).toBeVisible();
  expect(screen.getByText('Fearfulness: already in MA.')).toBeVisible();
  fireEvent.click(screen.getByRole('button', { name: 'Change 2 traits' }));

  await waitFor(async () => expect(await getLocalDb().outbox.count()).toBe(2));
  const ops = await getLocalDb().outbox.toArray();
  expect(new Set(ops.map((op) => op.batchId)).size).toBe(1);
  expect(ops[0]?.batchId).toBeTruthy();
  // The server rewrites the modifier; only what was selected is sent.
  expect(ops.every((op) => op.entityClass === 'campaign_library_trait')).toBe(true);
  expect(await getLocalDb().campaignLibraryTraits.get(NIGHT)).toMatchObject({
    sourceId: MARTIAL,
    sourceLocator: '71',
    source: 'MA71',
  });

  // Offline, another entry can still be saved while the move waits.
  fireEvent.click(await screen.findByRole('button', { name: 'Edit Luck' }));
  type(await line('Cost'), '20 points');
  fireEvent.click(screen.getByRole('button', { name: 'Save changes' }));
  await waitFor(async () =>
    expect(
      (await getLocalDb().campaignLibraryTraits.toArray()).find(({ name }) => name === 'Luck')
        ?.basePoints,
    ).toBe(20),
  );
});

it('changes who sees the selected entries and leaves the rest', async () => {
  await seed();
  openLibrary();
  await select('Night Vision', 'Fearfulness');
  fireEvent.click(screen.getByRole('button', { name: 'Player access' }));
  fireEvent.click(await screen.findByRole('radio', { name: 'Hide from players' }));
  fireEvent.click(screen.getByRole('button', { name: 'Change 2 traits' }));
  await waitFor(async () => expect(await getLocalDb().outbox.count()).toBe(2));
  expect(await getLocalDb().campaignLibraryTraits.get(FEAR)).toMatchObject({
    restricted: true,
    status: 'complete',
    basePoints: -2,
  });
});

it('drops a selected entry that a search hides, and deletes the others together', async () => {
  await seed();
  await getLocalDb().campaignLibrarySkills.put(
    skill('0193b3c0-f1f0-7000-8000-00000000f021', { name: 'Traps (old)' }),
  );
  openLibrary('/?section=skills');
  await select('Lockpicking', 'Traps', 'Traps (old)');
  type(screen.getByRole('searchbox'), 'traps');
  expect(await screen.findByText('2 selected')).toBeVisible();
  fireEvent.click(screen.getByRole('button', { name: 'Delete' }));
  const doomed = await screen.findByRole('list', { name: 'Will be deleted' });
  expect(
    within(doomed)
      .getAllByRole('listitem')
      .map((entry) => entry.textContent),
  ).toEqual(['Traps', 'Traps (old)']);
  fireEvent.click(screen.getByRole('button', { name: 'Delete 2 skills' }));
  await waitFor(async () => expect(await getLocalDb().outbox.count()).toBe(2));
  expect(await getLocalDb().campaignLibrarySkills.toArray()).toEqual([
    expect.objectContaining({ id: LOCKS }),
  ]);
});

it('leaves a bulk review for the new entry when Add is pressed', async () => {
  useWideScreen();
  await seed();
  openLibrary('/?section=skills');
  await select('Traps');
  fireEvent.click(screen.getByRole('button', { name: 'Delete' }));
  await screen.findByRole('list', { name: 'Will be deleted' });
  fireEvent.click(screen.getByRole('button', { name: 'Add skill' }));
  expect(await screen.findByRole('article', { name: 'New skill' })).toBeVisible();
  expect(screen.queryByRole('list', { name: 'Will be deleted' })).toBeNull();
});

it('follows an enchantment to the definition the item holds, not the first of its name', async () => {
  await seed();
  const held = '0193b3c0-f1f0-7000-8000-00000000f032';
  const db = getLocalDb();
  await db.campaignLibraryEnchantments.bulkPut(
    [
      ['0193b3c0-f1f0-7000-8000-00000000f031', BASIC],
      [held, MARTIAL],
    ].map(
      ([id, sourceId]) =>
        ({
          id,
          campaignId: '0193b3c0-f1f0-7000-8000-00000000ca11',
          name: 'Deflect',
          sourceId,
          levels: [],
          effects: [],
          tags: [],
          status: 'complete',
          revision: 1,
          createdAt: '2026-01-01T00:00:00.000Z',
          updatedAt: '2026-01-01T00:00:00.000Z',
        }) as never,
    ),
  );
  await db.campaignLibraryItems.update(SWORD, {
    enchantments: [{ spellName: 'Deflect', spellLevel: 15, definitionId: held }],
  } as never);
  openLibrary(`/?section=items&open=${SWORD}`);
  fireEvent.click(await screen.findByRole('button', { name: /Deflect/ }));
  expect(screen.getByRole('link', { name: 'Deflect' })).toHaveAttribute(
    'href',
    expect.stringContaining(held),
  );
});
