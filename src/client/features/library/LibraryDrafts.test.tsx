import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import {
  type RenderResult,
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import { MemoryRouter, useLocation, useNavigate } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { type LocalLibraryTrait, getLocalDb } from '../../db/dexie.ts';
import { ToastProvider } from '../../lib/toast.tsx';
import { tokenStore } from '../../lib/tokenStore.ts';
import { LibraryPage } from './LibraryPage.tsx';

vi.mock('../../lib/api.ts', async (original) => ({
  ...(await original<typeof import('../../lib/api.ts')>()),
  api: vi.fn(),
}));
vi.mock('./EffectsEditor.tsx', () => ({ EffectsEditor: () => null, effectPreview: () => '' }));
vi.mock('../../components/markdown/RichTextEditor.tsx', () => ({
  RichTextEditor: (props: {
    value: string;
    onChange: (s: string) => void;
    'aria-label': string;
  }) => (
    <textarea
      aria-label={props['aria-label']}
      value={props.value}
      onChange={(e) => props.onChange(e.target.value)}
    />
  ),
}));

const CAMPAIGN = '0193b3c0-f1f0-7000-8000-00000000ca11';
const NIGHT = '0193b3c0-f1f0-7000-8000-00000000f011';
const FEAR = '0193b3c0-f1f0-7000-8000-00000000f012';

function trait(id: string, overrides: Partial<LocalLibraryTrait>): LocalLibraryTrait {
  return {
    id,
    campaignId: CAMPAIGN,
    name: 'Trait',
    kind: 'advantage',
    basePoints: 1,
    pointsPerLevel: null,
    maxLevel: null,
    description: null,
    source: null,
    availableModifiers: [],
    variants: [],
    effects: [],
    tags: [],
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    revision: 3,
    ...overrides,
  } as LocalLibraryTrait;
}

function signIn(sub: string) {
  tokenStore.write({
    accessToken: `h.${btoa(JSON.stringify({ sub }))}.s`,
    refreshToken: 'refresh',
    accessTokenExpiresIn: 900,
  });
}

async function seed() {
  const db = getLocalDb();
  await db.campaigns.put({
    id: CAMPAIGN,
    ownerId: 'owner',
    name: 'Drafts',
    experimentalActiveEffects: false,
    viewerRole: 'owner',
    revision: 1,
  } as never);
  await db.campaignLibraryTraits.bulkPut([
    trait(NIGHT, { name: 'Night Vision', description: 'See in darkness', source: 'B71' }),
    trait(FEAR, {
      name: 'Fearfulness',
      kind: 'disadvantage',
      basePoints: -2,
      description: 'Easily frightened',
    }),
  ]);
}

function UrlProbe() {
  const location = useLocation();
  const navigate = useNavigate();
  return (
    <>
      <output aria-label="Current URL">{location.search}</output>
      <button type="button" onClick={() => navigate('/?q=Night')}>
        Link to Night search
      </button>
      <button type="button" onClick={() => navigate(`/?open=${FEAR}`)}>
        Link to Fearfulness
      </button>
    </>
  );
}

function setup(initialEntry = '/') {
  return render(
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
    >
      <ToastProvider>
        <MemoryRouter initialEntries={[initialEntry]}>
          <LibraryPage campaignId={CAMPAIGN} />
          <UrlProbe />
        </MemoryRouter>
      </ToastProvider>
    </QueryClientProvider>,
  );
}

/** Unmount as a reload would, once the debounced draft write has landed. */
async function reload(view: RenderResult, expectedDrafts: number) {
  view.unmount();
  await waitFor(async () => expect(await getLocalDb().workingDrafts.count()).toBe(expectedDrafts));
  return setup();
}

function sleep(ms: number) {
  return act(() => {
    const { promise, resolve } = Promise.withResolvers<void>();
    setTimeout(resolve, ms);
    return promise;
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  localStorage.clear();
  signIn('owner');
});

describe('library working drafts', () => {
  it('keeps an incomplete edit through Close and reload, marking the pencil and section', async () => {
    await seed();
    let view = setup();
    fireEvent.click(await screen.findByRole('button', { name: 'Edit Night Vision' }));
    // The stored draft is read before the form appears.
    fireEvent.change(await screen.findByLabelText('Description'), {
      target: { value: 'Half a thought' },
    });
    const points = screen.getAllByLabelText('Base points')[0];
    if (!points) throw new Error('no Base points field');
    fireEvent.change(points, { target: { value: '-' } });
    expect(screen.getByText('Unsaved changes')).toBeVisible();

    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    expect(screen.queryByLabelText('Description')).toBeNull();
    expect(await screen.findByRole('button', { name: 'Resume draft: Night Vision' })).toBeVisible();
    // Saved summaries keep the committed value.
    expect(screen.getByText('See in darkness')).toBeVisible();

    view = await reload(view, 1);
    expect(await screen.findByRole('button', { name: /^Traits 2.*unsaved draft/ })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    fireEvent.click(await screen.findByRole('button', { name: 'Resume draft: Night Vision' }));
    expect(await screen.findByLabelText('Description')).toHaveValue('Half a thought');
    expect(screen.getAllByLabelText('Base points')[0]).toHaveValue('-');
    expect(await getLocalDb().outbox.count()).toBe(0);
    view.unmount();
  });

  it('keeps an edit draft while a sibling entry is edited', async () => {
    await seed();
    setup();
    fireEvent.click(await screen.findByRole('button', { name: 'Edit Night Vision' }));
    fireEvent.change(await screen.findByLabelText('Description'), {
      target: { value: 'Still mine' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Edit Fearfulness' }));
    expect(await screen.findByLabelText('Description')).toHaveValue('Easily frightened');
    fireEvent.click(await screen.findByRole('button', { name: 'Resume draft: Night Vision' }));
    expect(await screen.findByLabelText('Description')).toHaveValue('Still mine');
  });

  it('retains unreadable raw YAML across reload and blocks saving until repaired', async () => {
    await seed();
    let view = setup();
    fireEvent.click(await screen.findByRole('button', { name: 'Edit Night Vision' }));
    fireEvent.change(await screen.findByLabelText('Raw YAML'), { target: { value: 'name: [' } });
    expect(screen.getByRole('button', { name: 'Save changes' })).toBeDisabled();
    fireEvent.click(screen.getByRole('button', { name: 'Close' }));

    view = await reload(view, 1);
    fireEvent.click(await screen.findByRole('button', { name: 'Resume draft: Night Vision' }));
    expect(await screen.findByLabelText('Raw YAML')).toHaveValue('name: [');
    expect(screen.getByRole('button', { name: 'Save changes' })).toBeDisabled();
    fireEvent.click(screen.getByRole('button', { name: 'Use last readable draft' }));
    expect(screen.getByRole('button', { name: 'Save changes' })).toBeEnabled();
    view.unmount();
  });

  it('applies readable raw YAML to the fields, keeps it through reload and saves it', async () => {
    await seed();
    let view = setup();
    fireEvent.click(await screen.findByRole('button', { name: 'Edit Night Vision' }));
    const raw = await screen.findByLabelText('Raw YAML');
    if (!(raw instanceof HTMLTextAreaElement)) throw new Error('Raw YAML is not a text area');
    const typed = raw.value.replace('See in darkness', 'Typed in YAML');
    expect(typed).toContain('Typed in YAML');
    fireEvent.change(raw, { target: { value: typed } });
    expect(screen.getByLabelText('Description')).toHaveValue('Typed in YAML');
    expect(screen.getByRole('button', { name: 'Save changes' })).toBeEnabled();
    fireEvent.click(screen.getByRole('button', { name: 'Close' }));

    view = await reload(view, 1);
    fireEvent.click(await screen.findByRole('button', { name: 'Resume draft: Night Vision' }));
    expect(await screen.findByLabelText('Raw YAML')).toHaveValue(typed);
    expect(screen.getByLabelText('Description')).toHaveValue('Typed in YAML');
    fireEvent.click(screen.getByRole('button', { name: 'Save changes' }));
    await waitFor(() => expect(screen.queryByLabelText('Raw YAML')).toBeNull());
    const db = getLocalDb();
    expect(await db.outbox.toArray()).toEqual([
      expect.objectContaining({
        entityId: NIGHT,
        command: 'patch',
        attemptedValue: expect.objectContaining({ description: 'Typed in YAML' }),
      }),
    ]);
    await waitFor(async () => expect(await db.workingDrafts.count()).toBe(0));
    view.unmount();
  });

  it('confirms a named discard, keeps editing on cancel and restores the saved entry', async () => {
    await seed();
    setup();
    fireEvent.click(await screen.findByRole('button', { name: 'Edit Night Vision' }));
    fireEvent.change(await screen.findByLabelText('Description'), {
      target: { value: 'Throwaway' },
    });

    fireEvent.click(screen.getByRole('button', { name: 'Discard changes' }));
    let dialog = await screen.findByRole('dialog', { name: 'Discard changes to Night Vision?' });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Keep editing' }));
    expect(screen.getByLabelText('Description')).toHaveValue('Throwaway');

    fireEvent.click(screen.getByRole('button', { name: 'Discard changes' }));
    dialog = await screen.findByRole('dialog', { name: 'Discard changes to Night Vision?' });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Discard changes' }));
    await waitFor(() =>
      expect(screen.getByLabelText('Description')).toHaveValue('See in darkness'),
    );
    await waitFor(async () => expect(await getLocalDb().workingDrafts.count()).toBe(0));
    expect(screen.queryByText('Unsaved changes')).toBeNull();
    expect(await getLocalDb().outbox.count()).toBe(0);
  });

  it('offers Resume draft instead of Add for an unfinished creation, then discards it', async () => {
    await seed();
    let view = setup();
    fireEvent.click(await screen.findByRole('button', { name: '+ Add trait' }));
    fireEvent.change(await screen.findByRole('textbox', { name: 'Name' }), {
      target: { value: 'Half-made Gift' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    const resume = await screen.findByRole('button', { name: 'Resume draft: new trait' });
    expect(resume).toHaveTextContent('Resume draft');
    expect(screen.queryByRole('button', { name: '+ Add trait' })).toBeNull();

    view = await reload(view, 1);
    fireEvent.click(await screen.findByRole('button', { name: 'Resume draft: new trait' }));
    expect(await screen.findByRole('textbox', { name: 'Name' })).toHaveValue('Half-made Gift');
    fireEvent.click(screen.getByRole('button', { name: 'Discard draft' }));
    const dialog = await screen.findByRole('dialog', { name: 'Discard changes to new trait?' });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Discard changes' }));
    expect(await screen.findByRole('button', { name: '+ Add trait' })).toBeVisible();
    expect(screen.queryByRole('textbox', { name: 'Name' })).toBeNull();
    expect(await getLocalDb().workingDrafts.count()).toBe(0);
    view.unmount();
  });

  it('saves the draft once, clears it and closes the editor', async () => {
    await seed();
    setup();
    fireEvent.click(await screen.findByRole('button', { name: 'Edit Night Vision' }));
    fireEvent.change(await screen.findByLabelText('Description'), {
      target: { value: 'Saved text' },
    });
    const save = screen.getByRole('button', { name: 'Save changes' });
    fireEvent.click(save);
    fireEvent.click(save);
    await waitFor(() => expect(screen.queryByLabelText('Description')).toBeNull());
    const db = getLocalDb();
    expect(await db.outbox.toArray()).toEqual([
      expect.objectContaining({
        entityId: NIGHT,
        command: 'patch',
        attemptedValue: expect.objectContaining({ description: 'Saved text' }),
      }),
    ]);
    await waitFor(async () => expect(await db.workingDrafts.count()).toBe(0));
    expect(await screen.findByRole('button', { name: 'Edit Night Vision' })).toBeVisible();
  });

  it('keeps a failed save as a draft with the reason', async () => {
    await seed();
    setup();
    fireEvent.click(await screen.findByRole('button', { name: 'Edit Fearfulness' }));
    fireEvent.change(await screen.findByRole('textbox', { name: 'Name' }), {
      target: { value: 'Night Vision' },
    });
    fireEvent.change(screen.getByLabelText('Kind'), { target: { value: 'advantage' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save changes' }));
    expect(await screen.findByText('Duplicate traits edition: Night Vision')).toBeVisible();
    expect(screen.getByRole('textbox', { name: 'Name' })).toHaveValue('Night Vision');
    expect(screen.getByText('Unsaved changes')).toBeVisible();
    expect(await getLocalDb().outbox.count()).toBe(0);
  });

  it('reviews an overlapping change before saving and merges an untouched field', async () => {
    await seed();
    setup();
    fireEvent.click(await screen.findByRole('button', { name: 'Edit Night Vision' }));
    fireEvent.change(await screen.findByLabelText('Description'), { target: { value: 'Mine' } });
    await getLocalDb().campaignLibraryTraits.update(NIGHT, {
      description: 'Theirs',
      name: 'Dark Vision',
    });

    const review = await screen.findByRole('region', { name: 'Changed elsewhere' });
    expect(review).toHaveTextContent('Mine');
    expect(review).toHaveTextContent('Theirs');
    expect(screen.getByRole('textbox', { name: 'Name' })).toHaveValue('Dark Vision');
    expect(screen.getByRole('button', { name: 'Save changes' })).toBeDisabled();

    fireEvent.click(within(review).getByRole('button', { name: 'Keep my Description' }));
    expect(screen.queryByRole('region', { name: 'Changed elsewhere' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Save changes' }));
    await waitFor(() => expect(screen.queryByLabelText('Description')).toBeNull());
    expect(await getLocalDb().campaignLibraryTraits.get(NIGHT)).toMatchObject({
      name: 'Dark Vision',
      description: 'Mine',
    });
  });

  it('adopts same-page URL search and open changes without a stale search overwrite', async () => {
    await seed();
    setup();
    const search = await screen.findByRole('searchbox');
    fireEvent.change(search, { target: { value: 'Fear' } });
    // Navigate before the debounced search write fires.
    fireEvent.click(screen.getByRole('button', { name: 'Link to Night search' }));
    await waitFor(() => expect(search).toHaveValue('Night'));
    await sleep(450);
    expect(screen.getByLabelText('Current URL')).toHaveTextContent('?q=Night');
    expect(search).toHaveValue('Night');

    fireEvent.click(screen.getByRole('button', { name: 'Link to Fearfulness' }));
    await waitFor(() => expect(search).toHaveValue(''));
    expect(await screen.findByRole('button', { name: 'Fearfulness' })).toHaveAttribute(
      'aria-expanded',
      'true',
    );
    await sleep(450);
    expect(screen.getByLabelText('Current URL')).toHaveTextContent(`?open=${FEAR}`);
  });
});
