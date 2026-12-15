/**
 * Durable creation drafts for the Languages, Techniques and Spells add forms.
 * Each scenario runs against all three panels: raw partial input survives
 * close/reload/navigation, a named discard removes it, an accepted create
 * clears only the submitted snapshot, and a failed create keeps everything.
 */

import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { CharacterDetail } from '../../../../shared/schemas/character.ts';
import { getLocalDb } from '../../../db/dexie.ts';
import { ToastProvider } from '../../../lib/toast.tsx';
import { tokenStore } from '../../../lib/tokenStore.ts';
import { LanguagesPanel } from './LanguagesPanel.tsx';
import { SpellsPanel } from './SpellsPanel.tsx';
import { TechniquesPanel } from './TechniquesPanel.tsx';

const enqueueCreate = vi.hoisted(() => vi.fn());
vi.mock('../../../sync/outbox.ts', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../sync/outbox.ts')>()),
  enqueueCreate,
  enqueueDelete: vi.fn(),
  enqueueFieldPatch: vi.fn(),
  newClientId: () => 'new-entity-id',
}));
vi.mock('./useLibraryFetcher.ts', () => ({
  useLibraryFetcher: () => ({ fetchOptions: async () => [] }),
}));

const CHARACTER_ID = '0193b3c0-f1f0-7000-8000-00000000d001';
const OTHER_CHARACTER_ID = '0193b3c0-f1f0-7000-8000-00000000d002';

function character(id = CHARACTER_ID): CharacterDetail {
  return {
    id,
    campaignId: null,
    derived: { hp: 10, fp: 10 },
    combat: null,
    manaLevel: 'normal',
    manaLevelKnown: true,
    traits: [],
    skills: [],
    effects: [],
    inventory: [],
    languages: [],
    techniques: [],
    spells: [],
  } as unknown as CharacterDetail;
}

interface PanelCase {
  noun: string;
  /** Label of the field holding the entry name. */
  nameLabel: string;
  submitName: string | RegExp;
  /** A field + value valid or invalid; the raw text must survive as typed. */
  rawField: string;
  rawValue: string;
  /** Fields that make the entry submittable besides the name. */
  required: Record<string, string>;
  render(char: CharacterDetail): ReactNode;
}

const PANELS: PanelCase[] = [
  {
    noun: 'language',
    nameLabel: 'Language',
    submitName: 'Add language',
    rawField: 'Points',
    rawValue: '1e',
    required: {},
    render: (char) => <LanguagesPanel character={char} canWrite />,
  },
  {
    noun: 'technique',
    nameLabel: 'Technique',
    submitName: 'Add technique',
    rawField: 'Points',
    rawValue: '2.',
    required: { 'Defaults from': 'Broadsword' },
    render: (char) => <TechniquesPanel character={char} canWrite />,
  },
  {
    noun: 'spell',
    nameLabel: 'Spell',
    submitName: /^Add$/,
    rawField: 'Pts',
    rawValue: '3-',
    required: {},
    render: (char) => <SpellsPanel character={char} canWrite query="" onQueryChange={vi.fn()} />,
  },
];

function signIn(sub: string) {
  tokenStore.write({
    accessToken: `h.${btoa(JSON.stringify({ sub }))}.s`,
    refreshToken: 'refresh',
    accessTokenExpiresIn: 900,
  });
}

function mount(node: ReactNode) {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={queryClient}>
      <ToastProvider>{node}</ToastProvider>
    </QueryClientProvider>,
  );
}

const openName = (p: PanelCase) => new RegExp(`^(\\+ Add ${p.noun}|Resume ${p.noun} draft)$`);
const open = (p: PanelCase) => fireEvent.click(screen.getByRole('button', { name: openName(p) }));
const close = () => fireEvent.click(screen.getByRole('button', { name: 'Close add form' }));
const field = (label: string) => screen.getByLabelText(label) as HTMLInputElement;
const submit = async (p: PanelCase) => {
  const button = screen.getByRole('button', { name: p.submitName });
  await waitFor(() => expect(button).toBeEnabled());
  fireEvent.click(button);
};
const storedRows = () => getLocalDb().workingDrafts.toArray();

beforeEach(() => {
  localStorage.clear();
  enqueueCreate.mockReset().mockResolvedValue(undefined);
  signIn('sheet-draft-user');
});
afterEach(async () => {
  cleanup();
  await getLocalDb().workingDrafts.clear();
});

describe.each(PANELS)('$noun creation draft', (p) => {
  it('keeps raw partial text through close, reload and a character switch', async () => {
    const first = mount(p.render(character()));
    open(p);
    fireEvent.change(field(p.nameLabel), { target: { value: 'Partial' } });
    fireEvent.change(field(p.rawField), { target: { value: p.rawValue } });
    // Closing only hides: the resume label replaces "+ Add" and nothing is sent.
    close();
    expect(screen.getByRole('button', { name: `Resume ${p.noun} draft` })).toBeVisible();
    expect(enqueueCreate).not.toHaveBeenCalled();
    await waitFor(async () => expect(await storedRows()).toHaveLength(1));
    first.unmount();

    // Reload: a fresh mount resumes the exact typed text, not a parsed value.
    mount(p.render(character()));
    await waitFor(() =>
      expect(screen.getByRole('button', { name: `Resume ${p.noun} draft` })).toBeVisible(),
    );
    open(p);
    expect(field(p.nameLabel)).toHaveValue('Partial');
    expect(field(p.rawField)).toHaveValue(p.rawValue);
    cleanup();

    // Another character is a different draft slot.
    mount(p.render(character(OTHER_CHARACTER_ID)));
    expect(screen.getByRole('button', { name: `+ Add ${p.noun}` })).toBeVisible();
    open(p);
    expect(field(p.nameLabel)).toHaveValue('');
  });

  it('shows dirty status and discards only after a named confirmation', async () => {
    mount(p.render(character()));
    open(p);
    expect(screen.queryByRole('button', { name: 'Discard draft' })).not.toBeInTheDocument();
    fireEvent.change(field(p.nameLabel), { target: { value: 'Abandoned' } });
    expect(screen.getAllByText('Unsaved changes').length).toBeGreaterThan(0);
    fireEvent.click(screen.getByRole('button', { name: 'Discard draft' }));

    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByText(`Discard changes to new ${p.noun} Abandoned?`)).toBeVisible();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Keep editing' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(field(p.nameLabel)).toHaveValue('Abandoned');
    await waitFor(async () => expect(await storedRows()).toHaveLength(1));

    fireEvent.click(screen.getByRole('button', { name: 'Discard draft' }));
    fireEvent.click(
      within(await screen.findByRole('dialog')).getByRole('button', { name: 'Discard changes' }),
    );
    await waitFor(async () => expect(await storedRows()).toHaveLength(0));
    // The form closes and the toggle returns to its plain label.
    expect(screen.getByRole('button', { name: `+ Add ${p.noun}` })).toBeVisible();
    open(p);
    expect(field(p.nameLabel)).toHaveValue('');
  });

  it('clears the draft and its stored row after an accepted create', async () => {
    mount(p.render(character()));
    open(p);
    fireEvent.change(field(p.nameLabel), { target: { value: 'Finished' } });
    for (const [label, value] of Object.entries(p.required)) {
      fireEvent.change(field(label), { target: { value } });
    }
    await waitFor(async () => expect(await storedRows()).toHaveLength(1));
    await submit(p);
    await waitFor(() => expect(enqueueCreate).toHaveBeenCalledOnce());
    await waitFor(() => expect(field(p.nameLabel)).toHaveValue(''));
    await waitFor(async () => expect(await storedRows()).toHaveLength(0));
    expect(screen.queryByText('Unsaved changes')).not.toBeInTheDocument();
    close();
    expect(screen.getByRole('button', { name: `+ Add ${p.noun}` })).toBeVisible();
  });

  it('keeps the draft when the create fails', async () => {
    enqueueCreate.mockRejectedValue(new Error('outbox unavailable'));
    mount(p.render(character()));
    open(p);
    fireEvent.change(field(p.nameLabel), { target: { value: 'Retained' } });
    for (const [label, value] of Object.entries(p.required)) {
      fireEvent.change(field(label), { target: { value } });
    }
    await submit(p);
    await waitFor(() => expect(enqueueCreate).toHaveBeenCalledOnce());
    expect(await screen.findByText(/outbox unavailable/)).toBeVisible();
    expect(field(p.nameLabel)).toHaveValue('Retained');
    await waitFor(async () => expect(await storedRows()).toHaveLength(1));
  });

  it('keeps a field edited while the create is in flight', async () => {
    const pending = Promise.withResolvers<void>();
    enqueueCreate.mockReturnValue(pending.promise);
    mount(p.render(character()));
    open(p);
    fireEvent.change(field(p.nameLabel), { target: { value: 'First' } });
    for (const [label, value] of Object.entries(p.required)) {
      fireEvent.change(field(label), { target: { value } });
    }
    await submit(p);
    await waitFor(() => expect(enqueueCreate).toHaveBeenCalledOnce());
    // The name changed after the snapshot; the untouched fields reset.
    fireEvent.change(field(p.nameLabel), { target: { value: 'Second' } });
    await act(async () => pending.resolve());
    await waitFor(() =>
      expect(screen.queryByRole('button', { name: 'Adding…' })).not.toBeInTheDocument(),
    );
    expect(field(p.nameLabel)).toHaveValue('Second');
    await waitFor(async () => expect(await storedRows()).toHaveLength(1));
  });

  it('does not create or store drafts for a read-only viewer', async () => {
    mount(
      p.noun === 'language' ? (
        <LanguagesPanel character={character()} canWrite={false} />
      ) : p.noun === 'technique' ? (
        <TechniquesPanel character={character()} canWrite={false} />
      ) : (
        <SpellsPanel character={character()} canWrite={false} query="" onQueryChange={vi.fn()} />
      ),
    );
    expect(screen.queryByRole('button', { name: openName(p) })).not.toBeInTheDocument();
    expect(await storedRows()).toHaveLength(0);
  });
});
