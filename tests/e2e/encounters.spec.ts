/**
 * Encounter tracker happy paths against the running Docker stack.
 *
 * The GM flows use the browser UI. This suite exercises timed-effect lifecycle
 * through REST; encounter-effect-dialog-responsive.spec.ts covers the forms.
 */

import { expect, test } from '@playwright/test';
import { expectCharacterNavigationReady, selectCharacterSection } from './character-navigation';

const suffix = () => `${Date.now()}-${Math.floor(Math.random() * 1e6)}`;
const password = 'CorrectHorseBatteryStaple1';

async function register(page: import('@playwright/test').Page, email: string, name: string) {
  await page.goto('/register');
  await page.getByLabel(/email/i).fill(email);
  await page.getByLabel(/display name/i).fill(name);
  await page.getByLabel(/^password\b/i).fill(password);
  await page.getByRole('button', { name: /(create account|sign up|register)/i }).click();
  await expect(page).toHaveURL(/(\/|\/characters)$/, { timeout: 15_000 });
}

async function createCampaign(page: import('@playwright/test').Page, name: string) {
  await page.goto('/campaigns');
  await page.getByRole('button', { name: /new campaign/i }).click();
  await page.getByLabel(/campaign name/i).fill(name);
  await page.getByRole('button', { name: /^create$/i }).click();
  const campaign = page.getByRole('link', { name: new RegExp(name) });
  await expect(campaign).toBeVisible();
  await campaign.click();
  await expect(page).toHaveURL(/\/campaigns\/[a-f0-9-]+$/, { timeout: 10_000 });
  const campaignId = page.url().split('/').at(-1) ?? '';
  // Tracking is experimental and must be explicitly enabled by the owner.
  await expect(page.getByRole('button', { name: /new encounter/i })).toHaveCount(0);
  await page.getByRole('button', { name: /settings/i }).click();
  await page.getByRole('button', { name: 'Rules', exact: true }).click();
  const tracker = page.getByRole('checkbox', { name: /Enable turn tracker/ });
  await expect(tracker).not.toBeChecked();
  await tracker.check();
  await page.getByRole('button', { name: /Save/ }).click();
  const encounters = page
    .getByRole('navigation', { name: 'Campaign sections' })
    .getByRole('link', { name: 'Encounters' });
  await expect(encounters).toBeVisible();
  await encounters.click();
  await expect(page).toHaveURL(new RegExp(`/campaigns/${campaignId}/encounters$`));
  await expect(page.getByRole('button', { name: /new encounter/i })).toBeVisible();
  return campaignId;
}

async function accessToken(page: import('@playwright/test').Page) {
  return page.evaluate(() => {
    const pair = localStorage.getItem('gpc.tokenPair.v1');
    return pair ? (JSON.parse(pair) as { accessToken: string }).accessToken : null;
  });
}

async function api(
  page: import('@playwright/test').Page,
  path: string,
  options: { method: 'GET' | 'POST' | 'PATCH'; data?: unknown },
) {
  const token = await accessToken(page);
  expect(token).not.toBeNull();
  return page.request.fetch(`/api/v1${path}`, {
    ...options,
    headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
  });
}

test('GM runs an NPC encounter through expiry acknowledgement and ending', async ({ page }) => {
  const id = suffix();
  await register(page, `e2e-encounter-gm-${id}@example.com`, 'Encounter GM');
  const campaignId = await createCampaign(page, `Encounter ${id}`);

  await page.getByRole('button', { name: /new encounter/i }).click();
  await expect(page).toHaveURL(/\/encounters\/[a-f0-9-]+$/, { timeout: 10_000 });
  const encounterId = page.url().split('/').at(-1) ?? '';
  await expect(page.getByRole('heading', { name: 'Encounter', exact: true })).toBeVisible();

  const draft = page.getByRole('form', { name: 'Add NPC' });
  await draft.getByLabel('NPC name').fill('Orc scout');
  await draft.getByLabel('Max HP').fill('12');
  await draft.getByText('Additional details').click();
  await draft.getByLabel('NPC conditions').fill('On Fire, Moonmarked');
  await draft.getByText('Additional details').click();
  await draft.getByRole('button', { name: 'Add NPC' }).click();
  const orc = page.locator('article').filter({ hasText: 'Orc scout' });
  await expect(orc).toContainText('HP 12 / 12');

  await page.getByRole('button', { name: 'Next turn' }).click();
  await expect(page.getByText(/Round 1 · Orc scout/)).toBeVisible();
  await orc.getByRole('button', { name: 'On Fire', pressed: true }).click();
  await orc.getByRole('button', { name: 'Grappled' }).click();
  await expect(orc.getByText('Moonmarked', { exact: true })).toBeVisible();
  await orc.getByRole('button', { name: 'HP -1' }).dblclick();
  await expect(orc).toContainText('HP 10 / 12');
  await orc.getByRole('button', { name: 'HP +1' }).click();
  await expect(orc).toContainText('HP 11 / 12');
  await orc.getByRole('button', { name: 'Edit', exact: true }).click();
  const editor = page.getByRole('dialog', { name: 'Edit NPC' });
  await expect(editor.getByLabel('Current HP')).toHaveValue('11');
  await expect(editor.getByLabel('NPC conditions')).toHaveValue('Moonmarked, grappled');
  await editor.getByLabel('Current HP').fill('9');
  await editor.getByRole('button', { name: 'Save NPC' }).click();
  await expect(editor).toBeHidden();
  await expect(orc).toContainText('HP 9 / 12');

  const state = await api(page, `/campaigns/${campaignId}/encounters/${encounterId}`, {
    method: 'GET',
  });
  expect(state.status()).toBe(200);
  const encounter = (await state.json()) as { combatants: { id: string; name: string }[] };
  const orcId = encounter.combatants.find((combatant) => combatant.name === 'Orc scout')?.id;
  if (!orcId) throw new Error('Orc scout was not returned by the encounter API');
  const effect = await api(page, `/campaigns/${campaignId}/encounters/${encounterId}/effects`, {
    method: 'POST',
    data: {
      targetCombatantId: orcId,
      name: 'Stun',
      duration: { unit: 'rounds', amount: 1 },
    },
  });
  expect(effect.status()).toBe(201);
  const createdEffect = (await effect.json()) as { id: string; startedAtRound: number };
  expect(createdEffect.startedAtRound).toBe(1);

  // The direct API setup changed the encounter version, so refresh before
  // submitting the UI's optimistic-concurrency turn advance.
  await page.reload();
  await expect(page.getByText('Stun', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Next turn' }).click();
  await expect(page.getByText(/Round 2 · Orc scout/)).toBeVisible();
  const acknowledgement = await api(
    page,
    `/campaigns/${campaignId}/encounters/${encounterId}/effects/${createdEffect.id}`,
    { method: 'PATCH', data: { expiryAcknowledgedAtRound: 2 } },
  );
  expect(acknowledgement.status()).toBe(200);
  await expect(acknowledgement.json()).resolves.toMatchObject({ expiryAcknowledgedAtRound: 2 });

  await page.getByRole('button', { name: 'End combat' }).click();
  // Ending is confirmed in the app's own dialog, not a native confirm().
  const confirmEnd = page.getByRole('dialog', { name: 'End this combat?' });
  await expect(confirmEnd).toBeVisible();
  await confirmEnd.getByRole('button', { name: 'End combat' }).click();
  await expect(page.getByText('Combat ended', { exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: 'End combat' })).toHaveCount(0);
});

test('player encounter view omits a hidden NPC', async ({ browser }) => {
  const id = suffix();
  const gmContext = await browser.newContext();
  const gm = await gmContext.newPage();
  const playerContext = await browser.newContext();
  const player = await playerContext.newPage();
  const playerEmail = `e2e-encounter-player-${id}@example.com`;

  await register(gm, `e2e-encounter-hidden-gm-${id}@example.com`, 'Hidden NPC GM');
  const campaignId = await createCampaign(gm, `Hidden NPC ${id}`);
  await register(player, playerEmail, 'Encounter Player');

  const addMember = await api(gm, `/campaigns/${campaignId}/members`, {
    method: 'POST',
    data: { email: playerEmail },
  });
  expect(addMember.status()).toBe(200);

  await gm.goto(`/campaigns/${campaignId}/encounters`);
  await gm.getByRole('button', { name: /new encounter/i }).click();
  await expect(gm).toHaveURL(/\/encounters\/[a-f0-9-]+$/, { timeout: 10_000 });
  const encounterId = gm.url().split('/').at(-1) ?? '';
  await gm.getByLabel('NPC name').fill('Visible guard');
  await gm.getByRole('button', { name: 'Add NPC' }).click();
  const draft = gm.getByRole('form', { name: 'Add NPC' });
  await expect(draft.getByLabel('NPC name')).toHaveValue('');
  await draft.getByLabel('NPC name').fill('Hidden assassin');
  await draft.getByLabel('Hidden from players').check();
  await draft.getByRole('button', { name: 'Add NPC' }).click();
  await expect(gm.getByText('Hidden assassin', { exact: true })).toBeVisible();

  await player.goto(`/campaigns/${campaignId}/encounters/${encounterId}`);
  await expect(player.getByText('Player view')).toBeVisible();
  await expect(player.getByText('Visible guard', { exact: true })).toBeVisible();
  await expect(player.getByText('Hidden assassin', { exact: true })).toHaveCount(0);
  await expect(player.getByRole('button', { name: 'Next turn' })).toHaveCount(0);
  await expect(player.getByRole('button', { name: 'Reorder Visible guard' })).toHaveCount(0);
  await expect(player.getByRole('button', { name: 'HP +1' })).toHaveCount(0);
  await expect(player.getByRole('button', { name: 'Stunned' })).toHaveCount(0);

  await gmContext.close();
  await playerContext.close();
});

test('mobile combat preserves an opt-in tracker across disabling', async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 812 });
  const id = suffix();
  await register(page, `e2e-combat-compact-${id}@example.com`, 'Mobile player');
  const campaignId = await createCampaign(page, `Compact combat ${id}`);
  const response = await api(page, '/characters', {
    method: 'POST',
    data: { name: 'Mobile hero', campaignId },
  });
  expect(response.status()).toBe(201);
  const character = (await response.json()) as { id: string };
  await page.goto(`/characters/${character.id}`);
  await selectCharacterSection(page, 'Combat');
  await expect(page.getByRole('button', { name: 'Start tracker' })).toBeVisible();
  await page.getByRole('button', { name: 'Start tracker' }).click();
  await expect(page.getByRole('button', { name: 'Next turn' })).toBeVisible();
  await expect
    .poll(() => page.evaluate(() => document.documentElement.scrollWidth))
    .toBeLessThanOrEqual(375);

  await api(page, `/campaigns/${campaignId}`, {
    method: 'PATCH',
    data: { experimentalTurnTracker: false },
  });
  await page.reload();
  await expectCharacterNavigationReady(page);
  await selectCharacterSection(page, 'Combat');
  await expect(page.getByText('Solo tracker', { exact: true })).toHaveCount(0);

  await api(page, `/campaigns/${campaignId}`, {
    method: 'PATCH',
    data: { experimentalTurnTracker: true },
  });
  await page.reload();
  await selectCharacterSection(page, 'Combat');
  await expect(page.getByRole('button', { name: 'Next turn' })).toBeVisible();
});
