import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { useState } from 'react';
import { beforeEach, expect, it, vi } from 'vitest';
import { type LocalLibraryTrait, getLocalDb } from '../../db/dexie.ts';
import { ApiError, api } from '../../lib/api.ts';
import { LibraryTransfer } from './LibraryTransfer.tsx';

vi.mock('../../lib/api.ts', async (original) => ({
  ...(await original<typeof import('../../lib/api.ts')>()),
  api: vi.fn(),
}));

const CAMPAIGN = '0193b3c0-f1f0-7000-8000-00000000ca01';
const OTHER_CAMPAIGN = '0193b3c0-f1f0-7000-8000-00000000ca02';
const NIGHT = '0193b3c0-f1f0-7000-8000-00000000f001';
const FEAR = '0193b3c0-f1f0-7000-8000-00000000f002';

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

async function seed() {
  const db = getLocalDb();
  await db.campaigns.bulkPut([
    {
      id: CAMPAIGN,
      ownerId: 'owner',
      name: 'Test',
      experimentalActiveEffects: false,
      viewerRole: 'owner',
      revision: 1,
    } as never,
    {
      id: OTHER_CAMPAIGN,
      ownerId: 'owner',
      name: 'Zeta',
      experimentalActiveEffects: false,
      viewerRole: 'owner',
      revision: 1,
    } as never,
  ]);
  await db.campaignLibraryTraits.bulkPut([
    trait(NIGHT, {
      name: 'Night Vision',
      description: '**See** in darkness',
      source: 'B71',
    }),
    trait(FEAR, {
      name: 'Fearfulness',
      kind: 'disadvantage',
      basePoints: -2,
      description: 'Easily frightened',
      source: 'B136',
    }),
  ]);
}

beforeEach(() => {
  vi.clearAllMocks();
  try {
    localStorage.clear();
  } catch {}
});

function setup() {
  return render(
    <QueryClientProvider
      client={
        new QueryClient({
          defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
        })
      }
    >
      <LibraryTransfer campaignId={CAMPAIGN} />
    </QueryClientProvider>,
  );
}

it('reviews a Replace YAML file before submitting and permits cancellation', async () => {
  await seed();
  vi.mocked(api).mockResolvedValue({
    mode: 'replace',
    incomplete: 1,
    traits: { created: 0, updated: 0, deleted: 2 },
    skills: { created: 0, updated: 0, deleted: 0 },
    spells: { created: 0, updated: 0, deleted: 0 },
    items: { created: 0, updated: 0, deleted: 0 },
    enchantments: { created: 0, updated: 0, deleted: 0 },
  });
  setup();
  expect(await screen.findByRole('heading', { name: 'Import YAML' })).toBeVisible();
  const file = new File(
    ['version: 11\nlibrary:\n  traits: []\n  skills: []\n  items: []\n'],
    'empty.yaml',
    { type: 'text/yaml' },
  );
  Object.defineProperty(file, 'text', {
    value: async () => 'version: 11\nlibrary:\n  traits: []\n  skills: []\n  items: []\n',
  });
  fireEvent.change(screen.getByLabelText('YAML file'), { target: { files: [file] } });
  await waitFor(() => expect(screen.getByRole('button', { name: 'Review import' })).toBeEnabled());
  expect(screen.getByRole('option', { name: 'Merge — add or update' })).toBeInTheDocument();
  fireEvent.change(screen.getByLabelText('Mode'), { target: { value: 'replace' } });
  fireEvent.click(screen.getByRole('button', { name: 'Review import' }));
  const dialog = await screen.findByRole('dialog', { name: 'Import empty.yaml?' });
  expect(dialog).toHaveTextContent('Traits: 0 in file · 2 to remove');
  expect(dialog).toHaveTextContent('The entire file will be imported');
  expect(dialog).not.toHaveTextContent('edition decision');
  expect(dialog).not.toHaveTextContent('incomplete or reference');
  expect(api).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
  expect(screen.queryByRole('dialog', { name: 'Import empty.yaml?' })).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Review import' }));
  await screen.findByRole('dialog', { name: 'Import empty.yaml?' });
  fireEvent.click(screen.getByRole('button', { name: 'Replace selected scope' }));
  await waitFor(() =>
    expect(api).toHaveBeenCalledWith(
      `/campaigns/${CAMPAIGN}/library/import`,
      expect.objectContaining({
        method: 'POST',
        body: expect.objectContaining({ mode: 'replace' }),
      }),
    ),
  );
  expect(
    await screen.findByText(/1 incomplete\/reference entry blocked from adoption/),
  ).toBeVisible();
});

async function reviewFile(yaml: string, name: string, mode?: 'replace') {
  const file = new File([yaml], name, { type: 'text/yaml' });
  Object.defineProperty(file, 'text', { value: async () => yaml });
  fireEvent.change(screen.getByLabelText('YAML file'), { target: { files: [file] } });
  await waitFor(() => expect(screen.getByRole('button', { name: 'Review import' })).toBeEnabled());
  if (mode) fireEvent.change(screen.getByLabelText('Mode'), { target: { value: mode } });
  fireEvent.click(screen.getByRole('button', { name: 'Review import' }));
  return screen.findByRole('dialog', { name: `Import ${name}?` });
}

it('names what a Replace file adds, changes and removes, and sends the reviewed library state', async () => {
  await seed();
  vi.mocked(api).mockResolvedValue({ mode: 'replace' });
  setup();
  await screen.findByRole('heading', { name: 'Import YAML' });
  const dialog = await reviewFile(
    'version: 14\nlibrary:\n  traits:\n    - name: Night Vision\n      kind: advantage\n      basePoints: 9\n    - name: Brand New\n      kind: advantage\n  skills: []\n  items: []\n',
    'named.yaml',
    'replace',
  );
  const traits = within(within(dialog).getByRole('list', { name: 'Import preview' })).getByText(
    /^Traits:/,
  );
  expect(traits).toHaveTextContent('Traits: 2 in file · 1 to remove');
  expect(traits).toHaveTextContent('Adds: Brand New');
  expect(traits).toHaveTextContent('Changes: Night Vision');
  expect(traits).toHaveTextContent('Removes: Fearfulness');
  fireEvent.click(within(dialog).getByRole('button', { name: 'Replace selected scope' }));
  await waitFor(() => expect(api).toHaveBeenCalled());
  const body = vi.mocked(api).mock.calls[0]?.[1]?.body as {
    expected: { entries: { traits: { id: string; revision: number; name: string }[] } };
  };
  expect(body.expected.entries.traits.map((row) => [row.name, row.revision]).sort()).toEqual([
    ['Fearfulness', 3],
    ['Night Vision', 3],
  ]);
});

it('discards the review and names the entries when the server reports the library changed', async () => {
  await seed();
  vi.mocked(api).mockRejectedValue(
    new ApiError(409, 'changed', {
      error: 'changed',
      conflicts: [
        { section: 'traits', id: NIGHT, name: 'Night Vision', change: 'changed' },
        { section: 'campaign', id: 'pointTarget', name: 'pointTarget', change: 'changed' },
      ],
    }),
  );
  setup();
  await screen.findByRole('heading', { name: 'Import YAML' });
  const dialog = await reviewFile(
    'version: 14\nlibrary:\n  traits: []\n  skills: []\n  items: []\n',
    'late.yaml',
  );
  fireEvent.click(within(dialog).getByRole('button', { name: 'Merge library' }));
  const alert = await screen.findByRole('alert');
  expect(alert).toHaveTextContent('Traits: Night Vision changed');
  expect(alert).toHaveTextContent('Campaign settings: Point Target changed');
  expect(alert).toHaveTextContent('Review it again.');
  await waitFor(() =>
    expect(screen.queryByRole('dialog', { name: 'Import late.yaml?' })).toBeNull(),
  );
});

it('imports only the sourcebook selected from a full YAML file', async () => {
  await seed();
  vi.mocked(api).mockResolvedValue({ mode: 'merge' });
  setup();
  await screen.findByRole('heading', { name: 'Import YAML' });
  const yaml =
    'version: 14\nlibrary:\n  sources:\n    - key: alpha\n      name: Alpha\n      abbreviation: A\n  traits:\n    - name: Alpha Trait\n      kind: advantage\n      sourceKey: alpha\n  skills: []\n  items: []\n';
  const file = new File([yaml], 'books.yaml', { type: 'text/yaml' });
  Object.defineProperty(file, 'text', { value: async () => yaml });
  fireEvent.change(screen.getByLabelText('YAML file'), { target: { files: [file] } });
  const alpha = await screen.findByRole('checkbox', { name: 'A: Alpha' });
  fireEvent.click(alpha);
  expect(alpha).toBeChecked();
  expect(screen.getByRole('checkbox', { name: 'Entire file' })).not.toBeChecked();
  fireEvent.click(screen.getByRole('button', { name: 'Review import' }));
  const dialog = await screen.findByRole('dialog', { name: 'Import books.yaml?' });
  expect(dialog).toHaveTextContent('Selected sourcebooks: alpha');
  fireEvent.click(screen.getByRole('button', { name: 'Merge library' }));
  await waitFor(() =>
    expect(api).toHaveBeenCalledWith(
      `/campaigns/${CAMPAIGN}/library/import`,
      expect.objectContaining({
        body: expect.objectContaining({ sourceKeys: ['alpha'] }),
      }),
    ),
  );
});

it('uses singular grammar for one edition decision and one incomplete entry', async () => {
  await seed();
  setup();
  await screen.findByRole('heading', { name: 'Import YAML' });
  const yaml =
    'version: 14\nlibrary:\n  traits:\n    - name: Night Vision\n      kind: advantage\n      status: needs_review\n  skills: []\n  items: []\n';
  const file = new File([yaml], 'one.yaml', { type: 'text/yaml' });
  Object.defineProperty(file, 'text', { value: async () => yaml });
  fireEvent.change(screen.getByLabelText('YAML file'), { target: { files: [file] } });
  await waitFor(() => expect(screen.getByRole('button', { name: 'Review import' })).toBeEnabled());
  fireEvent.click(screen.getByRole('button', { name: 'Review import' }));
  const dialog = await screen.findByRole('dialog', { name: 'Import one.yaml?' });
  expect(dialog).toHaveTextContent('1 edition decision will be applied.');
  expect(dialog).toHaveTextContent(
    '1 incomplete or reference entry cannot be added to characters.',
  );
});

it('uses plural grammar for multiple edition decisions and incomplete entries', async () => {
  await seed();
  setup();
  await screen.findByRole('heading', { name: 'Import YAML' });
  const yaml =
    'version: 14\nlibrary:\n  traits:\n    - name: Night Vision\n      kind: advantage\n      status: needs_review\n    - name: Fearfulness\n      kind: disadvantage\n      status: reference_only\n  skills: []\n  items: []\n';
  const file = new File([yaml], 'many.yaml', { type: 'text/yaml' });
  Object.defineProperty(file, 'text', { value: async () => yaml });
  fireEvent.change(screen.getByLabelText('YAML file'), { target: { files: [file] } });
  await waitFor(() => expect(screen.getByRole('button', { name: 'Review import' })).toBeEnabled());
  fireEvent.click(screen.getByRole('button', { name: 'Review import' }));
  const dialog = await screen.findByRole('dialog', { name: 'Import many.yaml?' });
  expect(dialog).toHaveTextContent('2 edition decisions will be applied.');
  expect(dialog).toHaveTextContent(
    '2 incomplete or reference entries cannot be added to characters.',
  );
});

it('discards a Replace preview when the selected campaign changes', async () => {
  await seed();
  function SwitchCampaign() {
    const [campaignId, setCampaignId] = useState(CAMPAIGN);
    return (
      <>
        <button type="button" onClick={() => setCampaignId(OTHER_CAMPAIGN)}>
          Switch campaign
        </button>
        <LibraryTransfer campaignId={campaignId} />
      </>
    );
  }
  render(
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
    >
      <SwitchCampaign />
    </QueryClientProvider>,
  );
  await screen.findByRole('heading', { name: 'Import YAML' });
  const file = new File(
    ['version: 11\nlibrary:\n  traits: []\n  skills: []\n  items: []\n'],
    'empty.yaml',
  );
  Object.defineProperty(file, 'text', {
    value: async () => 'version: 11\nlibrary:\n  traits: []\n  skills: []\n  items: []\n',
  });
  fireEvent.change(screen.getByLabelText('YAML file'), { target: { files: [file] } });
  await waitFor(() => expect(screen.getByRole('button', { name: 'Review import' })).toBeEnabled());
  fireEvent.change(screen.getByLabelText('Mode'), { target: { value: 'replace' } });
  fireEvent.click(screen.getByRole('button', { name: 'Review import' }));
  await screen.findByRole('dialog', { name: 'Import empty.yaml?' });
  fireEvent.click(screen.getByRole('button', { name: 'Switch campaign' }));
  await waitFor(() =>
    expect(screen.queryByRole('dialog', { name: 'Import empty.yaml?' })).toBeNull(),
  );
  expect(api).not.toHaveBeenCalled();
});
