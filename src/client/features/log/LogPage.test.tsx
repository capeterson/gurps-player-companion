import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent, { type UserEvent } from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { type AdventureLogOut, adventureLogUpdate } from '../../../shared/schemas/adventureLog.ts';
import type { CampaignOut } from '../../../shared/schemas/campaign.ts';
import { getLocalDb } from '../../db/dexie.ts';
import { ApiError, api } from '../../lib/api.ts';
import { ToastProvider } from '../../lib/toast.tsx';
import { tokenStore } from '../../lib/tokenStore.ts';
import { LogPage } from '../log/LogPage.tsx';

// Mock the Tiptap-backed editor with a plain textarea so tests stay
// deterministic and don't depend on ProseMirror's happy-dom quirks.
// The real <Markdown> renderer is kept (it works under node/happy-dom)
// so the sanitized body pipeline is exercised end-to-end here.
vi.mock('../../components/markdown/RichTextEditor.tsx', () => ({
  RichTextEditor: ({
    value,
    onChange,
    'aria-label': ariaLabel,
  }: { value: string; onChange: (v: string) => void; 'aria-label'?: string }) => (
    <textarea
      aria-label={ariaLabel}
      data-testid="rich-text-editor"
      value={value}
      onChange={(e) => onChange(e.target.value)}
    />
  ),
}));

const attachmentCharacters = vi.hoisted(() => [
  {
    id: '11111111-1111-4111-8111-111111111111',
    name: 'My wanderer',
    ownerId: 'user-me',
    campaignId: 'another-campaign',
  },
  {
    id: '22222222-2222-4222-8222-222222222222',
    name: 'Someone else',
    ownerId: 'owner-x',
    campaignId: 'c1',
  },
]);
const campaignRoster = vi.hoisted(() => [
  { id: 'roster-mine', name: 'Mine', ownerId: 'user-me', campaignId: 'c1' },
  { id: 'roster-theirs', name: 'Theirs', ownerId: 'owner-x', campaignId: 'c1' },
]);
vi.mock('../characters/useCharacterDetail.ts', () => ({
  useCharactersList: () => attachmentCharacters,
  useCampaignCharactersList: () => campaignRoster,
}));

const mockConfirm = vi.hoisted(() => vi.fn(() => true));
Object.defineProperty(window, 'confirm', { value: mockConfirm, writable: true });

vi.mock('../../lib/api.ts', async (importOriginal) => {
  const orig = await importOriginal<typeof import('../../lib/api.ts')>();
  return { ...orig, api: vi.fn() };
});

const ME_ID = 'user-me';
const OWNER_ID = 'owner-x';
const CAMP_ID = 'c1';

const campaign: CampaignOut = {
  id: CAMP_ID,
  name: 'Test Campaign',
  description: '',
  ownerId: OWNER_ID,
  members: [
    { userId: ME_ID, role: 'member', displayName: 'Me', joinedAt: '2024-01-01T00:00:00.000Z' },
    {
      userId: 'other-author',
      role: 'member',
      displayName: 'Other',
      joinedAt: '2024-01-01T00:00:00.000Z',
    },
  ],
  createdAt: '2024-01-01T00:00:00.000Z',
  updatedAt: '2024-01-01T00:00:00.000Z',
  shareCharacterSheets: false,
} as unknown as CampaignOut;

function makeEntry(over: Partial<AdventureLogOut>): AdventureLogOut {
  return {
    id: 'e1',
    campaignId: CAMP_ID,
    authorId: ME_ID,
    authorDisplayName: 'Me',
    sessionDate: '2024-05-05',
    sessionNumber: null,
    title: 'My entry',
    location: null,
    body: '',
    visibility: 'campaign',
    xpAwards: [],
    createdAt: '2024-05-05T00:00:00.000Z',
    updatedAt: '2024-05-05T00:00:00.000Z',
    ...over,
  } as AdventureLogOut;
}

function renderPage(initialEntry = '/') {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  return render(
    <QueryClientProvider client={queryClient}>
      <ToastProvider>
        <MemoryRouter initialEntries={[initialEntry]}>
          <LogPage campaignId={CAMP_ID} />
        </MemoryRouter>
      </ToastProvider>
    </QueryClientProvider>,
  );
}

/** Editors read their stored draft before showing fields; wait for the real form. */
function entryForm(mode: 'New' | 'Edit') {
  return screen.findByRole('form', { name: `${mode} adventure log entry` });
}

function setupResponses() {
  vi.mocked(api).mockImplementation((async (path: string) => {
    if (path === '/auth/me') return { id: ME_ID };
    if (path === '/campaigns') return [campaign];
    if (path === `/campaigns/${CAMP_ID}`) return campaign;
    if (path === `/campaigns/${CAMP_ID}/log`) {
      return [
        makeEntry({
          id: 'e-mine',
          authorId: ME_ID,
          title: 'My entry',
          sessionNumber: 13,
          location: 'The Hollow Beneath Greymoor',
          body: '## Hello\n\n**bold**',
        }),
        makeEntry({
          id: 'e-other',
          authorId: 'other-author',
          authorDisplayName: 'Other',
          title: 'Not mine',
          body: '<script>alert(1)</script>',
        }),
      ];
    }
    return undefined;
  }) as unknown as typeof api);
}

describe('LogPage', () => {
  beforeEach(async () => {
    vi.clearAllMocks();
    mockConfirm.mockReturnValue(true);
    // Drafts are stored per signed-in account, so each test starts clean.
    tokenStore.write({
      accessToken: `h.${btoa(JSON.stringify({ sub: ME_ID }))}.s`,
      refreshToken: 'refresh',
      accessTokenExpiresIn: 900,
    });
    await getLocalDb().workingDrafts.clear();
  });

  it.each<[number | null, number[], string]>([
    [null, [3, 3], '3 points gained'],
    [null, [3, 5], 'Point awards: 8 points total'],
    [0, [0, 0], '0 points gained'],
    [1, [1, 1], '1 point gained'],
    [1000, [1000, 1000], '1000 points gained'],
    [null, [-2, 3], 'Point awards: 1 point total'],
    [null, [-1000, 1000], 'Point awards: 0 points total'],
  ])('shows award amounts (%s, %s) and saved recipient names', async (points, amounts, label) => {
    setupResponses();
    const base = vi.mocked(api).getMockImplementation();
    vi.mocked(api).mockImplementation((async (path: string) => {
      if (path === `/campaigns/${CAMP_ID}/log`)
        return [
          makeEntry({
            pointsGained: points,
            xpAwards: amounts.map((amount, i) => ({
              characterId: attachmentCharacters[i]?.id ?? '',
              amount,
            })),
          }),
        ];
      return base?.(path);
    }) as typeof api);
    renderPage();
    const user = userEvent.setup();
    expect(await screen.findByText(new RegExp(label))).toBeVisible();
    const count = screen.getByRole('button', { name: 'Characters awarded points for My entry' });
    expect(count).toHaveTextContent('2 characters');
    await user.click(count);
    const tooltip = await screen.findByRole('tooltip');
    expect(tooltip).toHaveTextContent(`My wanderer · ${amounts[0]} point`);
    expect(tooltip).toHaveTextContent(`Someone else · ${amounts[1]} point`);
    await user.keyboard('{Escape}');
    expect(screen.queryByRole('tooltip')).not.toBeInTheDocument();
  });

  it('counts a repeated historical recipient once and shows their combined award', async () => {
    setupResponses();
    const base = vi.mocked(api).getMockImplementation();
    vi.mocked(api).mockImplementation((async (path: string) => {
      if (path === `/campaigns/${CAMP_ID}/log`)
        return [
          makeEntry({
            xpAwards: [
              { characterId: attachmentCharacters[0]?.id ?? '', amount: 3 },
              { characterId: attachmentCharacters[0]?.id ?? '', amount: 3 },
            ],
          }),
        ];
      return base?.(path);
    }) as typeof api);
    renderPage();
    const user = userEvent.setup();
    expect(await screen.findByText(/6 points gained/)).toBeVisible();
    const trigger = screen.getByRole('button', { name: 'Characters awarded points for My entry' });
    expect(trigger).toHaveTextContent('1 character');
    await user.click(trigger);
    expect(await screen.findByRole('tooltip')).toHaveTextContent('My wanderer · 6 points');
  });

  it('names the attached character in the private badge and preserves unavailable recipients', async () => {
    setupResponses();
    const base = vi.mocked(api).getMockImplementation();
    vi.mocked(api).mockImplementation((async (path: string) => {
      if (path === `/campaigns/${CAMP_ID}/log`)
        return [
          makeEntry({
            visibility: 'private',
            characterId: attachmentCharacters[0]?.id,
            xpAwards: [{ characterId: 'deleted-character', amount: 4 }],
          }),
        ];
      return base?.(path);
    }) as typeof api);
    renderPage();
    const user = userEvent.setup();
    expect(await screen.findByText('private · My wanderer')).toBeVisible();
    await user.hover(
      screen.getByRole('button', { name: 'Characters awarded points for My entry' }),
    );
    expect(await screen.findByRole('tooltip')).toHaveTextContent(
      'Character unavailable · 4 points',
    );
  });

  it('replaces an older card with its editor in place and keeps the draft on a failed save', async () => {
    setupResponses();
    const base = vi.mocked(api).getMockImplementation();
    let saved = false;
    vi.mocked(api).mockImplementation((async (path: string, options?: { method?: string }) => {
      if (options?.method === 'PATCH') {
        if (!saved) throw new ApiError(422, 'Title rejected');
        return makeEntry({ id: 'older', title: 'Revised older entry' });
      }
      if (path === `/campaigns/${CAMP_ID}/log`)
        return [
          makeEntry({ id: 'newer', title: 'Newer entry' }),
          makeEntry({ id: 'older', title: saved ? 'Revised older entry' : 'Older entry' }),
        ];
      return base?.(path);
    }) as typeof api);
    renderPage();
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: 'Edit Older entry' }));
    await entryForm('Edit');
    const articles = screen.getAllByRole('article');
    expect(
      within(articles[0] as HTMLElement).getByRole('heading', { name: 'Newer entry' }),
    ).toBeVisible();
    const form = within(articles[1] as HTMLElement).getByRole('form', {
      name: 'Edit adventure log entry',
    });
    expect(screen.queryByRole('heading', { name: 'Older entry' })).not.toBeInTheDocument();
    await user.clear(within(form).getByLabelText('Title'));
    await user.type(within(form).getByLabelText('Title'), 'Revised older entry');
    await user.click(within(form).getByRole('button', { name: 'Save changes' }));
    expect(await within(form).findByText('Title rejected')).toBeVisible();
    expect(within(form).getByLabelText('Title')).toHaveValue('Revised older entry');
    saved = true;
    await user.click(within(form).getByRole('button', { name: 'Save changes' }));
    expect(await screen.findByRole('heading', { name: 'Revised older entry' })).toBeVisible();
    expect(screen.queryByRole('form')).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Edit Revised older entry' }));
    await user.click(within(await entryForm('Edit')).getByRole('button', { name: 'Close' }));
    expect(screen.getByRole('heading', { name: 'Revised older entry' })).toBeVisible();
  });

  it('defaults to Campaign, offers only owned characters, and saves a private attachment', async () => {
    setupResponses();
    const base = vi.mocked(api).getMockImplementation();
    vi.mocked(api).mockImplementation((async (
      path: string,
      options?: { method?: string; body?: unknown },
    ) => {
      if (options?.method === 'POST')
        return makeEntry({
          title: 'Secret',
          characterId: attachmentCharacters[0]?.id,
          visibility: 'private',
        });
      return base?.(path);
    }) as typeof api);
    renderPage();
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: '+ New entry' }));
    await entryForm('New');
    const attachment = screen.getByRole('combobox', { name: 'Visible to' });
    expect(attachment).toHaveValue('');
    expect(screen.getByRole('option', { name: 'Campaign members' })).toBeInTheDocument();
    expect(screen.getByRole('option', { name: 'Only me — My wanderer' })).toBeInTheDocument();
    expect(
      screen.queryByRole('option', { name: 'Only me — Someone else' }),
    ).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'About log attachments' })).not.toBeInTheDocument();
    expect(screen.getByLabelText('Title')).toHaveAttribute('placeholder', "The Smuggler's Bargain");
    await user.selectOptions(attachment, attachmentCharacters[0]?.id ?? '');
    await user.type(screen.getByLabelText('Title'), 'Secret');
    await user.click(screen.getByRole('button', { name: 'Save entry' }));
    expect(api).toHaveBeenCalledWith(
      `/campaigns/${CAMP_ID}/log`,
      expect.objectContaining({
        method: 'POST',
        body: expect.objectContaining({
          characterId: attachmentCharacters[0]?.id,
          visibility: 'private',
        }),
      }),
    );
  });

  it('preserves a legacy private attachment during ordinary edits', async () => {
    setupResponses();
    const base = vi.mocked(api).getMockImplementation();
    vi.mocked(api).mockImplementation((async (path: string, options?: { method?: string }) => {
      if (path === `/campaigns/${CAMP_ID}/log` && !options?.method)
        return [makeEntry({ visibility: 'private', characterId: null })];
      if (options?.method === 'PATCH')
        return makeEntry({ visibility: 'private', characterId: null });
      return base?.(path);
    }) as typeof api);
    renderPage();
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: 'Edit My entry' }));
    await entryForm('Edit');
    expect(screen.getByRole('combobox', { name: 'Visible to' })).toHaveValue('legacy-private');
    expect(screen.getByRole('option', { name: 'Only me' })).toBeInTheDocument();
    await user.type(screen.getByLabelText('Title'), ' revised');
    await user.click(screen.getByRole('button', { name: 'Save changes' }));
    expect(api).toHaveBeenCalledWith(
      `/campaigns/${CAMP_ID}/log/e1`,
      expect.objectContaining({
        method: 'PATCH',
        body: expect.objectContaining({ characterId: undefined, visibility: undefined }),
      }),
    );
  });

  it('renders the layout and markdown-rendered entry bodies (no raw HTML execution)', async () => {
    setupResponses();
    renderPage();
    await waitFor(() => {
      expect(screen.getByText('My entry')).toBeInTheDocument();
    });
    // Filter chips present and aligned.
    expect(screen.getByText(/All/)).toBeInTheDocument();
    expect(screen.getByText(/Shared/)).toBeInTheDocument();
    expect(screen.getByText(/Private/)).toBeInTheDocument();
    // My entry body is rendered as markdown -> an <h2> appears.
    const markdownBlocks = document.querySelectorAll('.markdown-body');
    expect(markdownBlocks.length).toBeGreaterThanOrEqual(2);
    const mine = markdownBlocks.item(0);
    const other = markdownBlocks.item(1);
    expect(mine?.innerHTML).toContain('<h2>Hello</h2>');
    // The other author's <script> is escaped, never a live element.
    expect(other?.innerHTML).not.toMatch(/<script/i);
    expect(other?.innerHTML).toContain('alert(1)');
  });

  it('shows Edit/Delete only for entries the viewer can modify (author or owner)', async () => {
    setupResponses();
    renderPage();
    await waitFor(() => {
      expect(screen.getByText('My entry')).toBeInTheDocument();
    });
    // Mine (author): editable.
    expect(screen.getByLabelText('Edit My entry')).toBeInTheDocument();
    expect(screen.getByLabelText('Delete My entry')).toBeInTheDocument();
    // Not mine and not owner: no controls.
    expect(screen.queryByLabelText('Edit Not mine')).not.toBeInTheDocument();
    expect(screen.queryByLabelText('Delete Not mine')).not.toBeInTheDocument();
  });

  it('creates an entry via POST and invalidates the list', async () => {
    setupResponses();
    const user = userEvent.setup();
    renderPage();
    await waitFor(() => expect(screen.getByText('My entry')).toBeInTheDocument());

    await user.click(screen.getByRole('button', { name: '+ New entry' }));
    await entryForm('New');
    await user.type(screen.getByLabelText('Title'), 'Session 14');
    await user.type(screen.getByTestId('rich-text-editor'), 'A _new_ log line.');
    await user.click(screen.getByRole('button', { name: 'Save entry' }));

    await waitFor(() => {
      const call = vi
        .mocked(api)
        .mock.calls.find((c) => c[0] === `/campaigns/${CAMP_ID}/log` && c[1]?.method === 'POST');
      expect(call).toBeDefined();
      expect(call?.[1]?.body).toMatchObject({ title: 'Session 14', body: 'A _new_ log line.' });
    });
  });

  it('renders session number and location metadata on entries that carry them', async () => {
    setupResponses();
    renderPage();
    await waitFor(() => expect(screen.getByText('My entry')).toBeInTheDocument());

    // The seeded entry (session 13, The Hollow Beneath Greymoor) renders
    // both; the other entry renders neither.
    expect(screen.getByText('· Session 13')).toBeInTheDocument();
    expect(screen.getByText('The Hollow Beneath Greymoor')).toBeInTheDocument();
    expect(screen.queryByText(/Session 14/)).not.toBeInTheDocument();
  });

  it('suggests the next session number and keeps it editable on create', async () => {
    setupResponses();
    const user = userEvent.setup();
    renderPage();
    await waitFor(() => expect(screen.getByText('My entry')).toBeInTheDocument());

    await user.click(screen.getByRole('button', { name: '+ New entry' }));
    await entryForm('New');
    const sessionNumber = screen.getByLabelText('Session number') as HTMLInputElement;
    expect(sessionNumber.value).toBe('14');
    await user.type(screen.getByLabelText('Title'), 'Session 14');
    await user.clear(sessionNumber);
    await user.type(sessionNumber, '21');
    await user.type(screen.getByLabelText('Location'), 'Tal Cabal');
    await user.click(screen.getByRole('button', { name: 'Save entry' }));

    await waitFor(() => {
      const call = vi
        .mocked(api)
        .mock.calls.find((c) => c[0] === `/campaigns/${CAMP_ID}/log` && c[1]?.method === 'POST');
      expect(call).toBeDefined();
      expect(call?.[1]?.body).toMatchObject({ sessionNumber: 21, location: 'Tal Cabal' });
    });
  });

  it('suggests session zero when no numbered log has been posted', async () => {
    const unnumbered = makeEntry({ id: 'e-unnumbered', sessionNumber: null });
    vi.mocked(api).mockImplementation((async (path: string) => {
      if (path === '/auth/me') return { id: ME_ID };
      if (path === '/campaigns') return [campaign];
      if (path === `/campaigns/${CAMP_ID}`) return campaign;
      if (path === `/campaigns/${CAMP_ID}/log`) return [unnumbered];
      return undefined;
    }) as unknown as typeof api);
    const user = userEvent.setup();
    renderPage();
    await waitFor(() => expect(screen.getByText('My entry')).toBeInTheDocument());

    await user.click(screen.getByRole('button', { name: '+ New entry' }));
    await entryForm('New');

    expect((screen.getByLabelText('Session number') as HTMLInputElement).value).toBe('0');
  });

  it('edit prefills session number and location, and PATCH carries them through', async () => {
    setupResponses();
    const user = userEvent.setup();
    renderPage();
    await waitFor(() => expect(screen.getByText('My entry')).toBeInTheDocument());

    await user.click(screen.getByLabelText('Edit My entry'));
    await entryForm('Edit');
    expect((screen.getByLabelText('Session number') as HTMLInputElement).value).toBe('13');
    expect((screen.getByLabelText('Location') as HTMLInputElement).value).toBe(
      'The Hollow Beneath Greymoor',
    );

    const locationInput = screen.getByLabelText('Location') as HTMLInputElement;
    await user.clear(locationInput);
    await user.type(locationInput, 'Tal Cabal');
    await user.click(screen.getByRole('button', { name: 'Save changes' }));

    await waitFor(() => {
      const call = vi
        .mocked(api)
        .mock.calls.find(
          (c) => c[0] === `/campaigns/${CAMP_ID}/log/e-mine` && c[1]?.method === 'PATCH',
        );
      expect(call).toBeDefined();
      expect(call?.[1]?.body).toMatchObject({
        sessionNumber: 13,
        location: 'Tal Cabal',
      });
    });
  });

  it('clearing location and session number sends explicit nulls on PATCH', async () => {
    setupResponses();
    const user = userEvent.setup();
    renderPage();
    await waitFor(() => expect(screen.getByText('My entry')).toBeInTheDocument());

    await user.click(screen.getByLabelText('Edit My entry'));
    await entryForm('Edit');
    await user.clear(screen.getByLabelText('Session number'));
    await user.clear(screen.getByLabelText('Location'));
    await user.click(screen.getByRole('button', { name: 'Save changes' }));

    await waitFor(() => {
      const call = vi
        .mocked(api)
        .mock.calls.find(
          (c) => c[0] === `/campaigns/${CAMP_ID}/log/e-mine` && c[1]?.method === 'PATCH',
        );
      expect(call).toBeDefined();
      expect(call?.[1]?.body).toMatchObject({ sessionNumber: null, location: null });
    });
  });

  it('edits an entry via PATCH prefilled with its content', async () => {
    setupResponses();
    const user = userEvent.setup();
    renderPage();
    await waitFor(() => expect(screen.getByText('My entry')).toBeInTheDocument());

    await user.click(screen.getByLabelText('Edit My entry'));
    await entryForm('Edit');
    // The title field is prefilled with the entry's title.
    const titleInput = screen.getByLabelText('Title') as HTMLInputElement;
    expect(titleInput.value).toBe('My entry');
    expect(screen.getByLabelText('Body')).toBe(screen.getByTestId('rich-text-editor'));
    await user.clear(titleInput);
    await user.type(titleInput, 'My entry (rev)');

    await user.click(screen.getByRole('button', { name: 'Save changes' }));

    await waitFor(() => {
      const call = vi
        .mocked(api)
        .mock.calls.find(
          (c) => c[0] === `/campaigns/${CAMP_ID}/log/e-mine` && c[1]?.method === 'PATCH',
        );
      expect(call).toBeDefined();
      expect(call?.[1]?.body).toMatchObject({ title: 'My entry (rev)' });
    });
  });

  it('deletes an entry via DELETE after confirmation', async () => {
    setupResponses();
    const user = userEvent.setup();
    renderPage();
    await waitFor(() => expect(screen.getByText('My entry')).toBeInTheDocument());

    await user.click(screen.getByLabelText('Delete My entry'));
    expect(screen.getByRole('dialog', { name: 'Delete My entry?' })).toBeInTheDocument();
    expect(mockConfirm).not.toHaveBeenCalled();
    await user.click(screen.getByRole('button', { name: 'Delete entry' }));

    await waitFor(() => {
      const call = vi
        .mocked(api)
        .mock.calls.find(
          (c) => c[0] === `/campaigns/${CAMP_ID}/log/e-mine` && c[1]?.method === 'DELETE',
        );
      expect(call).toBeDefined();
    });
  });

  it('shows a save error toast when create fails', async () => {
    setupResponses();
    const user = userEvent.setup();
    renderPage();
    await waitFor(() => expect(screen.getByText('My entry')).toBeInTheDocument());

    vi.mocked(api).mockImplementationOnce(async () => {
      throw new ApiError(422, 'Validation error');
    });
    await user.click(screen.getByRole('button', { name: '+ New entry' }));
    await entryForm('New');
    await user.type(screen.getByLabelText('Title'), 'Bad');
    await user.type(screen.getByTestId('rich-text-editor'), 'x');
    await user.click(screen.getByRole('button', { name: 'Save entry' }));

    await waitFor(() => {
      expect(screen.getByText('Validation error')).toBeInTheDocument();
    });
  });

  it('renders an h2 heading without a campaign eyebrow', async () => {
    setupResponses();
    renderPage();
    // The campaign workspace header already shows the campaign name.
    await waitFor(() => {
      const headings = screen.getAllByText('Adventure Log');
      expect(headings.some((h) => h.tagName === 'H2')).toBe(true);
    });
    expect(screen.queryByText(/Campaign ·/)).not.toBeInTheDocument();
    expect(screen.queryByRole('combobox', { name: 'Select campaign' })).not.toBeInTheDocument();
  });

  it('hides all row Edit/Delete controls while an editor draft is open', async () => {
    setupResponses();
    const user = userEvent.setup();
    renderPage();
    await waitFor(() => expect(screen.getByText('My entry')).toBeInTheDocument());

    // Before opening any editor, the modifiable rows show their actions.
    expect(screen.getByLabelText('Edit My entry')).toBeInTheDocument();
    expect(screen.getByLabelText('Delete My entry')).toBeInTheDocument();

    // Opening the create form immediately hides EVERY row's edit/delete
    // actions — otherwise clicking Edit here would silently replace the
    // in-progress draft.
    await user.click(screen.getByRole('button', { name: '+ New entry' }));
    await entryForm('New');
    expect(screen.queryByLabelText('Edit My entry')).not.toBeInTheDocument();
    expect(screen.queryByLabelText('Delete My entry')).not.toBeInTheDocument();

    // Closing the create form restores them.
    await user.click(screen.getByRole('button', { name: 'Close' }));
    expect(screen.getByLabelText('Edit My entry')).toBeInTheDocument();
    expect(screen.getByLabelText('Delete My entry')).toBeInTheDocument();
  });

  /**
   * A server-like slow create: the POST waits for the returned resolver, then
   * the created entry appears in later list reads and accepts PATCHes.
   */
  function setupSlowCreate() {
    setupResponses();
    const listEntries = vi.mocked(api).getMockImplementation();
    const post = Promise.withResolvers<void>();
    let created: AdventureLogOut | null = null;
    vi.mocked(api).mockImplementation((async (
      path: string,
      options?: { method?: string; body?: unknown },
    ) => {
      if (path === `/campaigns/${CAMP_ID}/log` && options?.method === 'POST') {
        await post.promise;
        created = makeEntry({ id: 'e-new', authorId: ME_ID, title: 'First title' });
        return created;
      }
      if (path === `/campaigns/${CAMP_ID}/log/e-new` && options?.method === 'PATCH' && created) {
        const patch = adventureLogUpdate.parse(JSON.parse(JSON.stringify(options.body)));
        created = { ...created, title: patch.title ?? created.title };
        return created;
      }
      const result = await listEntries?.(path);
      if (path === `/campaigns/${CAMP_ID}/log` && created && Array.isArray(result)) {
        return [created, ...result];
      }
      return result;
    }) as unknown as typeof api);
    return post;
  }

  /** Adventure-log writes only; a save's follow-up sync cursor pull is not a log write. */
  function logWrites() {
    return vi
      .mocked(api)
      .mock.calls.filter(
        ([path, options]) =>
          path.startsWith(`/campaigns/${CAMP_ID}/log`) && (options?.method ?? 'GET') !== 'GET',
      );
  }

  /** Save a new entry slowly and keep typing into its title while the POST is in flight. */
  async function typeDuringSlowCreate(user: UserEvent) {
    await user.click(screen.getByRole('button', { name: '+ New entry' }));
    const titleInput = within(await entryForm('New')).getByLabelText('Title') as HTMLInputElement;
    await user.type(titleInput, 'First title');
    await user.type(screen.getByTestId('rich-text-editor'), 'first body');
    await user.click(screen.getByRole('button', { name: 'Save entry' }));
    // The save is in flight; the editor stayed open. This newer title must
    // not be wiped when the earlier save later settles.
    await user.type(titleInput, ' (rev)');
    expect(screen.getByRole('button', { name: 'Saving…' })).toBeDisabled();
    expect(titleInput).toHaveValue('First title (rev)');
  }

  it.each([
    ['All', 'All'],
    ['Private', 'All'],
    ['Shared', 'Shared'],
  ])(
    'continues newer typing as an edit when an earlier create save settles later (%s filter)',
    async (startFilter, endFilter) => {
      const post = setupSlowCreate();
      const user = userEvent.setup();
      renderPage();
      await waitFor(() => expect(screen.getByText('My entry')).toBeInTheDocument());
      await user.click(screen.getByRole('button', { name: new RegExp(`^${startFilter}`) }));
      await typeDuringSlowCreate(user);

      // Let the slow save resolve. The entry now exists, so the newer typing
      // continues as an edit of it; saving again must not create a duplicate.
      post.resolve();

      // The edit form appears only with the newer typing applied, never the
      // created title alone.
      const form = await entryForm('Edit');
      expect(within(form).getByLabelText('Title')).toHaveValue('First title (rev)');
      expect(screen.queryByRole('button', { name: 'Save entry' })).not.toBeInTheDocument();
      // A filter that would hide the new entry yields to All while it is edited.
      expect(screen.getByRole('button', { name: new RegExp(`^${endFilter}`) })).toHaveClass('on');

      await user.click(within(form).getByRole('button', { name: 'Save changes' }));
      await waitFor(() =>
        expect(
          screen.queryByRole('form', { name: 'Edit adventure log entry' }),
        ).not.toBeInTheDocument(),
      );
      expect(screen.getByRole('heading', { name: 'First title (rev)' })).toBeInTheDocument();
      const writes = logWrites();
      expect(writes.map(([path, options]) => `${options?.method} ${path}`)).toEqual([
        `POST /campaigns/${CAMP_ID}/log`,
        `PATCH /campaigns/${CAMP_ID}/log/e-new`,
      ]);
      expect(writes[1]?.[1]?.body).toMatchObject({ title: 'First title (rev)' });
    },
  );

  it('keeps typing from a slow create as an edit draft of the new entry after leaving and returning', async () => {
    const post = setupSlowCreate();
    const user = userEvent.setup();
    const first = renderPage();
    await screen.findByText('My entry');
    await typeDuringSlowCreate(user);
    post.resolve();
    expect(within(await entryForm('Edit')).getByLabelText('Title')).toHaveValue(
      'First title (rev)',
    );
    first.unmount();

    renderPage();
    // The newer typing belongs to the created entry, not to a second new entry.
    const resume = await screen.findByRole('button', { name: 'Resume draft: First title' });
    expect(screen.getByRole('button', { name: '+ New entry' })).toBeEnabled();
    expect(screen.queryByRole('button', { name: 'Resume draft' })).not.toBeInTheDocument();
    await user.click(resume);
    const form = await entryForm('Edit');
    expect(within(form).getByLabelText('Title')).toHaveValue('First title (rev)');

    await user.click(within(form).getByRole('button', { name: 'Save changes' }));
    expect(await screen.findByRole('heading', { name: 'First title (rev)' })).toBeVisible();
    const writes = logWrites();
    expect(writes.map(([path, options]) => `${options?.method} ${path}`)).toEqual([
      `POST /campaigns/${CAMP_ID}/log`,
      `PATCH /campaigns/${CAMP_ID}/log/e-new`,
    ]);
    expect(writes[1]?.[1]?.body).toMatchObject({ title: 'First title (rev)' });
  });

  it.each([
    [3, 3],
    [3, 4],
  ])(
    'preserves legacy duplicate awards while saving text edits (%s and %s points)',
    async (first, second) => {
      const recipientId = '0193b3c0-f1f0-7000-8000-00000000c002';
      let entry = makeEntry({
        title: 'Legacy session',
        body: 'Original notes',
        pointsGained: null,
        xpAwards: [
          { characterId: recipientId, amount: first },
          { characterId: recipientId, amount: second },
        ],
      });
      vi.mocked(api).mockImplementation((async (
        path: string,
        options?: { method?: string; body?: unknown },
      ) => {
        if (path === '/auth/me') return { id: ME_ID };
        if (path === '/campaigns') return [campaign];
        if (path === `/campaigns/${CAMP_ID}`) return campaign;
        if (path === `/campaigns/${CAMP_ID}/log`) return [entry];
        if (path === `/campaigns/${CAMP_ID}/log/e1` && options?.method === 'PATCH') {
          const wireBody = JSON.parse(JSON.stringify(options.body));
          const patch = adventureLogUpdate.parse(wireBody);
          // The mock applies the validated text-only request, preserving the
          // historical rows just as the shared route handler does.
          entry = { ...entry, body: patch.body ?? entry.body };
          return entry;
        }
        return undefined;
      }) as unknown as typeof api);
      const user = userEvent.setup();
      renderPage();
      await screen.findByText('Legacy session');
      await user.click(screen.getByLabelText('Edit Legacy session'));
      await entryForm('Edit');
      expect(screen.getByText('Applies to 1 selected character')).toBeInTheDocument();
      await user.clear(screen.getByTestId('rich-text-editor'));
      await user.type(screen.getByTestId('rich-text-editor'), 'Revised notes');
      await user.click(screen.getByRole('button', { name: 'Save changes' }));
      await screen.findByText('Revised notes');
      expect(screen.queryByRole('button', { name: 'Save changes' })).not.toBeInTheDocument();
      const saved = vi
        .mocked(api)
        .mock.calls.find(
          (call) => call[0] === `/campaigns/${CAMP_ID}/log/e1` && call[1]?.method === 'PATCH',
        );
      expect(saved).toBeDefined();
      const wireBody = JSON.parse(JSON.stringify(saved?.[1]?.body));
      expect(wireBody).toMatchObject({ body: 'Revised notes' });
      expect(wireBody).not.toHaveProperty('xpAwards');
      expect(wireBody).not.toHaveProperty('awardCharacterIds');
      expect(wireBody).not.toHaveProperty('pointsGained');
      expect(entry.xpAwards).toEqual([
        { characterId: recipientId, amount: first },
        { characterId: recipientId, amount: second },
      ]);
    },
  );

  describe('durable drafts', () => {
    it('resumes an unsaved new entry after leaving and returning', async () => {
      setupResponses();
      const user = userEvent.setup();
      const first = renderPage();
      await user.click(await screen.findByRole('button', { name: '+ New entry' }));
      await entryForm('New');
      await user.type(screen.getByLabelText('Title'), 'Half written');
      expect(screen.getByText('Unsaved changes')).toBeVisible();
      first.unmount();

      renderPage();
      await user.click(await screen.findByRole('button', { name: 'Resume draft' }));
      expect(within(await entryForm('New')).getByLabelText('Title')).toHaveValue('Half written');
      expect(screen.queryByRole('button', { name: '+ New entry' })).not.toBeInTheDocument();
    });

    it('marks the row pencil as a draft and resumes the edit', async () => {
      setupResponses();
      const user = userEvent.setup();
      const first = renderPage();
      await user.click(await screen.findByRole('button', { name: 'Edit My entry' }));
      await entryForm('Edit');
      await user.type(screen.getByLabelText('Title'), ' revised');
      first.unmount();

      renderPage();
      await user.click(await screen.findByRole('button', { name: 'Resume draft: My entry' }));
      expect(within(await entryForm('Edit')).getByLabelText('Title')).toHaveValue(
        'My entry revised',
      );
      expect(screen.getByRole('button', { name: 'Save changes' })).toBeEnabled();
    });

    it('asks before discarding changes, and Keep editing retains them', async () => {
      setupResponses();
      const user = userEvent.setup();
      renderPage();
      await user.click(await screen.findByRole('button', { name: 'Edit My entry' }));
      await entryForm('Edit');
      await user.type(screen.getByLabelText('Title'), '!');
      await user.click(screen.getByRole('button', { name: 'Discard changes' }));
      const dialog = await screen.findByRole('dialog', {
        name: 'Discard changes to My entry?',
      });
      await user.click(within(dialog).getByRole('button', { name: 'Keep editing' }));
      expect(screen.getByLabelText('Title')).toHaveValue('My entry!');

      await user.click(screen.getByRole('button', { name: 'Discard changes' }));
      await user.click(
        within(
          await screen.findByRole('dialog', { name: 'Discard changes to My entry?' }),
        ).getByRole('button', { name: 'Discard changes' }),
      );
      await waitFor(() => expect(screen.queryByRole('form')).not.toBeInTheDocument());
      expect(screen.getByRole('button', { name: 'Edit My entry' })).toBeInTheDocument();
    });

    it('offers no discard when nothing changed', async () => {
      setupResponses();
      const user = userEvent.setup();
      renderPage();
      await user.click(await screen.findByRole('button', { name: 'Edit My entry' }));
      await entryForm('Edit');
      expect(screen.queryByRole('button', { name: 'Discard changes' })).not.toBeInTheDocument();
      await user.type(screen.getByLabelText('Title'), 'x');
      await user.type(screen.getByLabelText('Title'), '{Backspace}');
      expect(screen.queryByRole('button', { name: 'Discard changes' })).not.toBeInTheDocument();
    });

    it('requires a choice when the entry changed elsewhere under a draft', async () => {
      let serverTitle = 'My entry';
      vi.mocked(api).mockImplementation((async (path: string) => {
        if (path === '/auth/me') return { id: ME_ID };
        if (path === `/campaigns/${CAMP_ID}`) return campaign;
        if (path === `/campaigns/${CAMP_ID}/log`)
          return [makeEntry({ id: 'e-mine', title: serverTitle })];
        return undefined;
      }) as unknown as typeof api);
      const user = userEvent.setup();
      const first = renderPage();
      await user.click(await screen.findByRole('button', { name: 'Edit My entry' }));
      await entryForm('Edit');
      await user.type(screen.getByLabelText('Title'), ' mine');
      first.unmount();

      serverTitle = 'Edited by GM';
      renderPage();
      await user.click(await screen.findByRole('button', { name: 'Resume draft: Edited by GM' }));
      const review = await screen.findByRole('region', { name: 'Changed elsewhere' });
      expect(review).toHaveTextContent('My entry mine');
      expect(review).toHaveTextContent('Edited by GM');
      expect(screen.getByRole('button', { name: 'Save changes' })).toBeDisabled();
      await user.click(within(review).getByRole('button', { name: 'Use current Title' }));
      expect(screen.getByLabelText('Title')).toHaveValue('Edited by GM');
      expect(screen.queryByRole('region', { name: 'Changed elsewhere' })).not.toBeInTheDocument();
    });

    it('snapshots the viewer’s own characters as point recipients for a new entry', async () => {
      setupResponses();
      const user = userEvent.setup();
      renderPage();
      await user.click(await screen.findByRole('button', { name: '+ New entry' }));
      await entryForm('New');
      expect(screen.getByText('Applies to 1 selected character')).toBeVisible();
      await user.type(screen.getByLabelText('Title'), 'Awards');
      await user.click(screen.getByRole('button', { name: 'Save entry' }));
      await waitFor(() => {
        const call = vi
          .mocked(api)
          .mock.calls.find((c) => c[0] === `/campaigns/${CAMP_ID}/log` && c[1]?.method === 'POST');
        expect(call?.[1]?.body).toMatchObject({ awardCharacterIds: ['roster-mine'] });
      });
    });

    it('reveals and focuses the entry named by a notification link', async () => {
      setupResponses();
      renderPage('/#entry-e-other');
      const article = (await screen.findByRole('heading', { name: 'Not mine' })).closest('article');
      await waitFor(() => expect(article).toHaveFocus());
      expect(article).toHaveAttribute('id', 'entry-e-other');
    });

    it('says so when a linked entry is not available to the viewer', async () => {
      setupResponses();
      renderPage('/#entry-hidden-entry');
      expect(
        await screen.findByText('The linked adventure log entry is no longer available to you.'),
      ).toBeVisible();
    });

    it('offers to discard an edit whose entry no longer exists', async () => {
      setupResponses();
      const user = userEvent.setup();
      const first = renderPage();
      await user.click(await screen.findByRole('button', { name: 'Edit My entry' }));
      await entryForm('Edit');
      await user.type(screen.getByLabelText('Title'), ' unsaved');
      first.unmount();

      vi.mocked(api).mockImplementation((async (path: string) => {
        if (path === '/auth/me') return { id: ME_ID };
        if (path === `/campaigns/${CAMP_ID}`) return campaign;
        if (path === `/campaigns/${CAMP_ID}/log`) return [];
        return undefined;
      }) as unknown as typeof api);
      renderPage();
      expect(await screen.findByText(/Unsaved changes to “My entry” can’t be saved/)).toBeVisible();
    });
  });
});
