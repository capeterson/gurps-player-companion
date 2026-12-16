import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { useRef } from 'react';
import { MemoryRouter, Route, Routes, useNavigate } from 'react-router-dom';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { type CampaignOut, campaignHouseRules } from '../../../shared/schemas/campaign.ts';
import { characterCreate } from '../../../shared/schemas/character.ts';
import { inventoryItemCreate } from '../../../shared/schemas/inventory.ts';
import { sharedGearDetails } from '../../../shared/schemas/sharedGear.ts';
import { getLocalDb } from '../../db/dexie.ts';
import { useRouteFocusAndScroll } from '../../hooks/useRouteFocusAndScroll.ts';
import { ToastProvider } from '../../lib/toast.tsx';
import { tokenStore } from '../../lib/tokenStore.ts';
import { rememberRevokedCampaigns } from '../../sync/syncLog.ts';
import { CampaignGroupGearPage } from '../campaigns/CampaignGroupGearPage.tsx';
import { CharacterSheetPage } from './CharacterSheetPage.tsx';

const campaignId = '0193b3c0-f1f0-7000-8000-00000000a001';
const characterId = '0193b3c0-f1f0-7000-8000-00000000a002';
const dates = { createdAt: '2026-01-01T00:00:00Z', updatedAt: '2026-01-01T00:00:00Z', revision: 1 };
const campaign: CampaignOut = {
  ...dates,
  id: campaignId,
  name: 'Lantern Coast',
  ownerId: 'owner',
  description: null,
  pointTarget: null,
  disadvantageCap: null,
  quirkCap: null,
  manaLevel: 'normal',
  techLevel: null,
  enforceAttributeCaps: true,
  shareCharacterSheets: true,
  allowGmCharacterEditing: true,
  experimentalTurnTracker: false,
  experimentalActiveEffects: false,
  houseRules: campaignHouseRules.parse({ groupGear: true }),
  members: [{ userId: 'viewer', displayName: 'Vee', email: 'v@example.com', role: 'manager' }],
};

beforeEach(async () => {
  tokenStore.write({
    accessToken: `h.${btoa(JSON.stringify({ sub: 'viewer' }))}.s`,
    refreshToken: 'refresh',
    accessTokenExpiresIn: 900,
  });
  vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('Offline')));
  const db = getLocalDb();
  await db.campaigns.put({ ...campaign, viewerRole: 'manager' });
  await db.characters.put({
    ...dates,
    ...characterCreate.parse({ name: 'Rowan' }),
    id: characterId,
    ownerId: 'player',
    campaignId,
    height: null,
    weight: null,
    age: null,
    birthdate: null,
    appearance: null,
    dismissedWarnings: [],
  });
  await db.characterInventory.put({
    ...dates,
    ...inventoryItemCreate.parse({ name: 'Lantern' }),
    id: '0193b3c0-f1f0-7000-8000-00000000a003',
    characterId,
    notes: null,
    parentId: null,
    externalLocation: null,
    worn: true,
    armor: null,
    weaponData: null,
    magicItemData: null,
    powerstoneData: null,
    libraryItemId: null,
  });
  await db.campaignSharedItems.put({
    ...dates,
    id: '0193b3c0-f1f0-7000-8000-00000000a004',
    campaignId,
    name: 'Rope',
    quantity: 1,
    weightLbs: 2,
    cost: 5,
    notes: null,
    details: sharedGearDetails.parse({}),
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
  tokenStore.clear();
  sessionStorage.clear();
});

function Pages() {
  const main = useRef<HTMLElement>(null);
  const navigate = useNavigate();
  useRouteFocusAndScroll(main);
  return (
    <main ref={main}>
      <button type="button" onClick={() => navigate(-1)}>
        Back
      </button>
      <Routes>
        <Route path="/characters/:id" element={<CharacterSheetPage />} />
        <Route path="/campaigns/:id/group-gear" element={<CampaignGroupGearPage />} />
      </Routes>
    </main>
  );
}

function open(path = `/campaigns/${campaignId}/group-gear`) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, staleTime: Number.POSITIVE_INFINITY } },
  });
  client.setQueryData(['auth', 'me'], { id: 'viewer' });
  client.setQueryData(['campaigns'], [campaign]);
  client.setQueryData(['campaigns', campaignId], campaign);
  render(
    <QueryClientProvider client={client}>
      <ToastProvider>
        <MemoryRouter initialEntries={[path]}>
          <Pages />
        </MemoryRouter>
      </ToastProvider>
    </QueryClientProvider>,
  );
  return client;
}

async function inventory() {
  open(`/characters/${characterId}`);
  fireEvent.click(await screen.findByRole('button', { name: 'Open character navigation' }));
  fireEvent.click(screen.getByRole('button', { name: 'Inventory' }));
  return screen.findByRole('link', { name: 'Group gear' });
}

it('restores the Inventory tab and scroll position on Back from Group gear', async () => {
  vi.stubGlobal('scrollTo', (_x: number, y: number) => vi.stubGlobal('scrollY', y));
  const link = await inventory();
  vi.stubGlobal('scrollY', 420);
  fireEvent.scroll(window);
  fireEvent.click(link);
  expect(await screen.findByRole('button', { name: 'Take Rope' })).toBeVisible();
  expect(window.scrollY).toBe(0);
  fireEvent.click(screen.getByRole('button', { name: 'Back' }));
  expect(await screen.findByRole('heading', { name: 'Inventory' })).toBeVisible();
  expect(window.scrollY).toBe(420);
});

it('applies newer campaign permissions and settings over the cached workspace', async () => {
  open();
  expect(await screen.findByRole('button', { name: 'Take Rope' })).toBeVisible();
  await getLocalDb().campaigns.update(campaignId, { revision: 2, viewerRole: 'member' });
  await waitFor(() => expect(screen.queryByRole('button', { name: 'Take Rope' })).toBeNull());
  expect(screen.queryByRole('button', { name: 'Settings' })).toBeNull();
  expect(screen.getByRole('button', { name: 'Add item' })).toBeVisible();
  await getLocalDb().campaigns.update(campaignId, {
    revision: 3,
    houseRules: campaignHouseRules.parse({ groupGear: false }),
  });
  expect(await screen.findByText('Group gear is turned off for this campaign.')).toBeVisible();
  expect(screen.queryByRole('button', { name: 'Add item' })).toBeNull();
  expect(screen.queryByRole('link', { name: 'Group gear' })).toBeNull();
});

it('keeps cached gear on a transient failure but drops it when Retry is denied', async () => {
  const client = open();
  expect(await screen.findByRole('button', { name: 'Take Rope' })).toBeVisible();
  vi.mocked(fetch)
    .mockResolvedValueOnce(new Response(null, { status: 503 }))
    .mockResolvedValueOnce(new Response(null, { status: 403 }));
  await client.invalidateQueries({ queryKey: ['campaigns', campaignId], exact: true });
  const retry = await screen.findByRole('button', { name: 'Retry' });
  expect(screen.getByRole('button', { name: 'Rope' })).toBeVisible();
  fireEvent.click(retry);
  expect(await screen.findByText('You no longer have access to this campaign.')).toBeVisible();
  expect(screen.queryByRole('button', { name: 'Rope' })).toBeNull();
  expect(screen.queryByRole('button', { name: 'Add item' })).toBeNull();
});

it.each(['access set', 'ledger'])('hides gear after revocation via the %s', async (signal) => {
  open();
  expect(await screen.findByRole('button', { name: 'Take Rope' })).toBeVisible();
  if (signal === 'access set') {
    await getLocalDb().syncMeta.put({ key: 'accessible:viewer', value: { campaignIds: [] } });
  } else {
    await rememberRevokedCampaigns([campaignId]);
  }
  expect(await screen.findByText('You no longer have access to this campaign.')).toBeVisible();
  expect(screen.queryByRole('button', { name: 'Add item' })).toBeNull();
  expect(screen.queryByRole('button', { name: 'Rope' })).toBeNull();
});

it('closes Give when the sheet is retained only for an unsettled edit', async () => {
  await openGive();
  await getLocalDb().characters.update(characterId, { accessRevoked: true });
  expect(await screen.findByText('You no longer have access to this character.')).toBeVisible();
  expect(screen.queryByRole('dialog', { name: 'Give to group gear' })).toBeNull();
});

async function openGive() {
  await inventory();
  fireEvent.click(screen.getByRole('checkbox', { name: 'Select Lantern' }));
  fireEvent.click(screen.getByRole('button', { name: 'Move to ▾' }));
  fireEvent.click(screen.getByRole('button', { name: /^Group gear…/ }));
  expect(screen.getByRole('dialog', { name: 'Give to group gear' })).toBeVisible();
}

it.each([
  { change: { allowGmCharacterEditing: false }, reason: 'You can no longer edit this character.' },
  {
    change: { houseRules: campaignHouseRules.parse({ groupGear: false }) },
    reason: 'Group gear is turned off for this campaign.',
  },
])('closes Give when access changes: $reason', async ({ change, reason }) => {
  await openGive();
  await getLocalDb().campaigns.update(campaignId, { revision: 2, ...change });
  expect(await screen.findByText(`Give to group gear closed. ${reason}`)).toBeVisible();
  expect(screen.queryByRole('dialog', { name: 'Give to group gear' })).toBeNull();
  expect(screen.queryByRole('button', { name: /^Group gear…/ })).toBeNull();
});
