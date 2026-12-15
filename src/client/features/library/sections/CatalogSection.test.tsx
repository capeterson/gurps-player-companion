import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { LocalLibraryModifier, LocalLibrarySource } from '../../../db/dexie.ts';
import { ToastProvider } from '../../../lib/toast.tsx';
import { emptyLibrary } from '../useLocalLibrary.ts';
import { CatalogSection } from './CatalogSection.tsx';
import type { LibrarySectionShellProps } from './CrudLibrarySection.tsx';

const mutations = vi.hoisted(() => ({
  create: { isPending: false, error: null, mutate: vi.fn() },
  update: { isPending: false, error: null, mutate: vi.fn() },
  addOpen: true,
  setAddOpen: vi.fn(),
  editId: null as string | null,
  setEditId: vi.fn(),
  deleteId: null as string | null,
  setDeleteId: vi.fn(),
  remove: { isPending: false, error: null, mutate: vi.fn() },
  createAsync: vi.fn(async (_body: unknown) => undefined),
  updateAsync: vi.fn(async (_id: string, _body: unknown) => undefined),
}));

vi.mock('../useLocalLibrary.ts', () => ({
  emptyLibrary: () => ({
    sources: [],
    modifiers: [],
    traits: [],
    skills: [],
    spells: [],
    items: [],
    languages: [],
    techniques: [],
    styles: [],
    enchantments: [],
    activeEffects: [],
  }),
  useLibraryEntryMutations: () => mutations,
}));
// Render only the creation form; saving and closing use the real helpers.
vi.mock('./CrudLibrarySection.tsx', async (original) => ({
  ...(await original<typeof import('./CrudLibrarySection.tsx')>()),
  CrudLibrarySection: ({
    renderForm,
  }: {
    renderForm: (row: LocalLibrarySource | LocalLibraryModifier | null) => ReactNode;
  }) => renderForm(null),
}));

const shell: LibrarySectionShellProps = {
  campaignId: 'campaign-1',
  library: emptyLibrary(),
  words: [],
  active: true,
  isOwner: true,
  expandedId: null,
  onToggleExpanded: vi.fn(),
  jumpSlot: null,
  revealId: null,
  onRevealed: vi.fn(),
};

function renderSources() {
  return render(
    <ToastProvider>
      <CatalogSection {...shell} section="sources" />
    </ToastProvider>,
  );
}

function fillSourcebook() {
  fireEvent.change(screen.getByRole('textbox', { name: 'Publication title' }), {
    target: { value: 'GURPS Basic Set' },
  });
  fireEvent.change(screen.getByRole('textbox', { name: 'Abbreviation' }), {
    target: { value: 'BX' },
  });
}

describe('Catalog source validation', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mutations.createAsync.mockImplementation(async () => undefined);
  });

  it('shows the validation reason and focuses the first missing field', () => {
    renderSources();
    const title = screen.getByRole('textbox', { name: 'Publication title' });

    fireEvent.click(screen.getByRole('button', { name: 'Add sourcebook' }));

    expect(title).toHaveFocus();
    expect(screen.getByRole('alert')).toHaveTextContent(
      'name: Too small: expected string to have >=1 characters',
    );
    expect(screen.getByRole('alert')).toHaveTextContent(
      'abbreviation: Too small: expected string to have >=1 characters',
    );
    expect(mutations.createAsync).not.toHaveBeenCalled();
    expect(mutations.setAddOpen).not.toHaveBeenCalled();
  });

  it('creates a sourcebook without a portable key, then closes the form', async () => {
    renderSources();
    fillSourcebook();
    fireEvent.click(screen.getByRole('button', { name: 'Add sourcebook' }));

    expect(mutations.createAsync).toHaveBeenCalledTimes(1);
    expect(mutations.createAsync).toHaveBeenCalledWith(
      expect.objectContaining({ name: 'GURPS Basic Set', abbreviation: 'BX' }),
    );
    expect(mutations.createAsync.mock.calls.at(-1)?.[0]).not.toHaveProperty('key');
    await waitFor(() => expect(mutations.setAddOpen).toHaveBeenCalledWith(false));
  });

  it('keeps the form and typed values open with the reason when the local save fails', async () => {
    mutations.createAsync.mockRejectedValue(new Error('Duplicate sources edition: BX'));
    renderSources();
    fillSourcebook();
    fireEvent.click(screen.getByRole('button', { name: 'Add sourcebook' }));

    expect(await screen.findByRole('alert')).toHaveTextContent('Duplicate sources edition: BX');
    expect(screen.getByRole('textbox', { name: 'Publication title' })).toHaveValue(
      'GURPS Basic Set',
    );
    expect(screen.getByRole('button', { name: 'Add sourcebook' })).toBeEnabled();
    expect(mutations.setAddOpen).not.toHaveBeenCalled();
  });

  it('closes without saving when Cancel is chosen', () => {
    renderSources();
    fillSourcebook();
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));

    expect(mutations.setAddOpen).toHaveBeenCalledWith(false);
    expect(mutations.createAsync).not.toHaveBeenCalled();
  });
});
