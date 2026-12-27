import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import {
  type RenderResult,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import { MemoryRouter, useLocation, useNavigate } from 'react-router-dom';
import { vi } from 'vitest';
import { canonicalLibraryKey } from '../../../shared/domain/libraryIdentity.ts';
import type { LibrarySectionKey } from '../../../shared/schemas/campaignLibrary.ts';
import {
  type LocalLibraryItem,
  type LocalLibraryManeuver,
  type LocalLibrarySkill,
  type LocalLibraryTrait,
  getLocalDb,
} from '../../db/dexie.ts';
import { ToastProvider } from '../../lib/toast.tsx';
import { tokenStore } from '../../lib/tokenStore.ts';
import { LibraryPage } from './LibraryPage.tsx';
import { entryKeys, entrySchema } from './editorSchema.ts';

export const CAMPAIGN = '0193b3c0-f1f0-7000-8000-00000000ca11';
export const NIGHT = '0193b3c0-f1f0-7000-8000-00000000f011';
export const FEAR = '0193b3c0-f1f0-7000-8000-00000000f012';
export const LOCKS = '0193b3c0-f1f0-7000-8000-00000000f013';
export const TRAPS = '0193b3c0-f1f0-7000-8000-00000000f014';
export const SWORD = '0193b3c0-f1f0-7000-8000-00000000f015';
export const BASIC = '0193b3c0-f1f0-7000-8000-00000000b001';
export const MARTIAL = '0193b3c0-f1f0-7000-8000-00000000b002';

const ROW = {
  campaignId: CAMPAIGN,
  revision: 3,
  createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-01T00:00:00.000Z',
};
/** A row as the cursor delivers it: null where nothing is recorded. */
function row(section: LibrarySectionKey, id: string, fields: Record<string, unknown>) {
  const { success, data, error } = entrySchema(section).safeParse(fields);
  if (!success) throw error;
  return {
    ...Object.fromEntries(
      entryKeys(section)
        .filter((key) => entrySchema(section).shape[key]?.isNullable())
        .map((key) => [key, null]),
    ),
    status: 'complete',
    role: 'definition',
    preferredEdition: false,
    restricted: false,
    key: canonicalLibraryKey(String(fields.name)),
    ...data,
    ...ROW,
    id,
  };
}
export const trait = (id: string, fields: Record<string, unknown>) =>
  row('traits', id, { kind: 'advantage', ...fields }) as unknown as LocalLibraryTrait;
export const skill = (id: string, fields: Record<string, unknown>) =>
  row('skills', id, {
    attribute: 'IQ',
    difficulty: 'A',
    ...fields,
  }) as unknown as LocalLibrarySkill;
export const item = (id: string, fields: Record<string, unknown>) =>
  row('items', id, fields) as unknown as LocalLibraryItem;
export const maneuver = (id: string, fields: Record<string, unknown>) =>
  row('maneuvers', id, fields) as unknown as LocalLibraryManeuver;

/** A campaign of two traits, two skills, an item and two books, owned by the reader. */
export async function seed({ owner = true }: { owner?: boolean } = {}) {
  tokenStore.write({
    accessToken: `h.${btoa(JSON.stringify({ sub: 'owner' }))}.s`,
    refreshToken: 'refresh',
    accessTokenExpiresIn: 900,
  });
  const db = getLocalDb();
  await db.campaigns.put({
    id: CAMPAIGN,
    ownerId: owner ? 'owner' : 'someone-else',
    name: 'Test',
    experimentalActiveEffects: false,
    viewerRole: owner ? 'owner' : 'member',
    revision: 1,
  } as never);
  await db.campaignLibrarySources.bulkPut(
    [
      { id: BASIC, name: 'Basic Set', abbreviation: 'B' },
      { id: MARTIAL, name: 'Martial Arts', abbreviation: 'MA' },
    ].map((book) => ({ ...ROW, priority: 100, edition: null, notes: null, ...book })) as never,
  );
  await db.campaignLibraryTraits.bulkPut([
    trait(NIGHT, {
      name: 'Night Vision',
      description: '**See** in darkness',
      basePoints: 1,
      sourceId: BASIC,
      sourceLocator: '71',
      source: 'B71',
    }),
    trait(FEAR, {
      name: 'Fearfulness',
      kind: 'disadvantage',
      basePoints: -2,
      description: 'Easily frightened',
    }),
  ]);
  await db.campaignLibrarySkills.bulkPut([
    skill(LOCKS, {
      name: 'Lockpicking',
      description: 'Opens locks',
      defaults: [{ kind: 'skill', name: 'Traps', modifier: -3 }],
    }),
    skill(TRAPS, { name: 'Traps', description: 'Night work with snares' }),
  ]);
  await db.campaignLibraryItems.put(
    item(SWORD, { name: 'Broadsword', category: 'melee weapons', cost: 500, weightLbs: 3 }),
  );
}

function UrlProbe() {
  const location = useLocation();
  const navigate = useNavigate();
  return (
    <>
      <output aria-label="Current URL">{location.search}</output>
      <button type="button" onClick={() => navigate(-1)}>
        Browser back
      </button>
      <button type="button" onClick={() => navigate('/?q=Night')}>
        Link to Night search
      </button>
      <button type="button" onClick={() => navigate(`/?open=${FEAR}`)}>
        Link to Fearfulness
      </button>
    </>
  );
}

export function openLibrary(url = '/') {
  return render(
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
    >
      <ToastProvider>
        <MemoryRouter initialEntries={[url]}>
          <LibraryPage campaignId={CAMPAIGN} />
          <UrlProbe />
        </MemoryRouter>
      </ToastProvider>
    </QueryClientProvider>,
  );
}

/** Unmount as a reload would, once the debounced draft write has landed, and return to `url`. */
export async function reload(view: RenderResult, drafts: number, url = '/') {
  view.unmount();
  await waitFor(async () => {
    if ((await getLocalDb().workingDrafts.count()) !== drafts) throw new Error('not stored yet');
  });
  return openLibrary(url);
}

/** The wide layout, where the entry sits beside its list. */
export function useWideScreen() {
  vi.spyOn(window, 'matchMedia').mockImplementation(
    (media) =>
      ({
        matches: true,
        media,
        addEventListener: () => undefined,
        removeEventListener: () => undefined,
      }) as unknown as MediaQueryList,
  );
}

export const type = (field: HTMLElement, value: string) =>
  fireEvent.change(field, { target: { value } });
export const line = (label: string) => screen.findByRole('combobox', { name: label });
export async function choose(menu: string | RegExp, action: string) {
  const summary = (await screen.findByLabelText(menu)).closest('details') as HTMLDetailsElement;
  summary.open = true;
  fireEvent.click(within(summary).getByRole('button', { name: action }));
}
