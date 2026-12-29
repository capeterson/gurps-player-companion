/**
 * Read-only guest preview. Enabled by default; `bun run db:seed` provisions
 * the preview before `test:e2e:built` starts the browser.
 */

import { type Locator, type Page, expect, test } from '@playwright/test';
import { selectCharacterSection } from './character-navigation';
import { captureReviewScreenshot } from './review-artifacts';

const PARTY = [
  'Kestrel Vale',
  'Mira Ashfall',
  'Bram Stonebridge',
  'Iona Reedwake',
  'Sable Fenwick',
  'Orin Bellstrand',
];

/** Every non-GET request a guest page sends must be a preview read. */
function recordWrites(page: Page): string[] {
  const writes: string[] = [];
  page.on('request', (request) => {
    const url = new URL(request.url());
    if (request.method() === 'GET' || !url.pathname.startsWith('/api/')) return;
    const allowed =
      request.method() === 'POST' &&
      ['/api/v1/sync/cursor', '/api/v1/auth/guest'].includes(url.pathname);
    if (!allowed) writes.push(`${request.method()} ${url.pathname}`);
  });
  return writes;
}

async function expectNoGuestWrites(page: Page, writes: string[]) {
  const queued = await page.evaluate(async () => {
    function result<T>(request: IDBRequest<T>) {
      const { promise, resolve, reject } = Promise.withResolvers<T>();
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
      return promise;
    }
    const db = await result(indexedDB.open('gurps-pc-local'));
    try {
      return await result(db.transaction('outbox').objectStore('outbox').count());
    } finally {
      db.close();
    }
  });
  expect(queued).toBe(0);
  expect(writes).toEqual([]);
}

async function expectInsideViewport(page: Page, locator: Locator) {
  const viewport = page.viewportSize();
  const box = await locator.boundingBox();
  expect(box).not.toBeNull();
  if (!box || !viewport) return;
  expect(box.x).toBeGreaterThanOrEqual(0);
  expect(box.x + box.width).toBeLessThanOrEqual(viewport.width);
}

async function startPreview(page: Page) {
  await page.goto('/');
  const tryIt = page.getByRole('link', { name: 'Try without an account' });
  await expect(tryIt).toBeVisible();
  await expect(page.getByRole('link', { name: 'Take a look' })).toHaveCount(0);
  await tryIt.click();
  await expect(page).toHaveURL(/\/campaigns\/[0-9a-f-]{36}$/);
  await expect(page.getByRole('heading', { name: 'The Lantern Coast', level: 1 })).toBeVisible();
}

test('a guest reads the Lantern Coast party without any way to change it', async ({ page }) => {
  const writes = recordWrites(page);
  await startPreview(page);

  const banner = page.getByRole('complementary', { name: 'Preview' });
  await expect(banner).toContainText('Read-only preview.');
  for (const name of PARTY) await expect(page.getByRole('link', { name })).toBeVisible();

  // Guests have no notifications, settings or personal create actions.
  await expect(page.getByRole('button', { name: /notifications/i })).toHaveCount(0);
  await page.getByLabel('Open user menu').click();
  await expect(page.getByRole('link', { name: 'Settings' })).toHaveCount(0);
  await expect(page.getByRole('button', { name: /^Switch to (Dark|Light) mode$/ })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Exit preview' }).first()).toBeVisible();
  await page.keyboard.press('Escape');

  await page.getByRole('link', { name: 'Mira Ashfall' }).click();
  await expect(page.getByRole('heading', { name: 'Mira Ashfall', level: 1 }).first()).toBeVisible();
  await expect(page.getByText('read-only', { exact: true }).first()).toBeVisible();
  await expect(
    page.locator('main').locator('input:not([disabled]):not([readonly]), textarea:not([disabled])'),
  ).toHaveCount(0);

  await selectCharacterSection(page, 'Traits');
  const traits = page.getByRole('table', { name: 'Traits' });
  const curiosity = traits.getByRole('button', { name: 'View Curiosity', exact: true });
  await curiosity.click();
  await expect(curiosity).toHaveAttribute('aria-expanded', 'true');
  await expect(traits.getByRole('button', { name: /^Edit |^Reorder |Delete trait/ })).toHaveCount(
    0,
  );
  await expect(page.getByRole('button', { name: '+ Add trait' })).toHaveCount(0);
  await banner.getByRole('link', { name: 'Back to the party' }).click();

  const mira = page.getByRole('article').filter({ hasText: 'Mira Ashfall' });
  await mira.getByRole('link', { name: 'Thaumatology', exact: true }).click();
  await expect(page).toHaveURL(/\/characters\/[0-9a-f-]{36}#skill-/);
  const skills = page.getByRole('table', { name: 'Skills' });
  await expect(skills.getByRole('rowgroup', { name: 'Thaumatology' })).toBeVisible();
  await page.getByRole('searchbox', { name: 'Search skills' }).fill('Research');
  await expect(skills.getByRole('rowgroup', { name: 'Research' })).toBeVisible();
  await expect(skills.getByRole('button', { name: /^Edit |^Reorder |Delete skill/ })).toHaveCount(
    0,
  );
  await expect(page.getByRole('button', { name: '+ Add skill' })).toHaveCount(0);

  await page.goto('/characters');
  await expect(page.getByRole('heading', { name: 'Characters', exact: true })).toBeVisible();
  await expect(page.getByLabel('New character name')).toHaveCount(0);
  await page.goto('/campaigns');
  await expect(page.getByRole('link', { name: 'The Lantern Coast' }).first()).toBeVisible();
  await expect(page.getByRole('button', { name: '+ New campaign' })).toHaveCount(0);
  await page.getByRole('link', { name: 'The Lantern Coast' }).first().click();
  await expect(page).toHaveURL(/\/campaigns\/[0-9a-f-]{36}$/);
  const sections = page.getByRole('navigation', { name: 'Campaign sections' });
  await sections.getByRole('link', { name: 'Adventure log' }).click();
  await page.getByRole('button', { name: /Shared/ }).click();
  await expect(page.getByRole('heading', { name: 'The beacon at Greyhaven' })).toBeVisible();
  await expect(page.getByRole('button', { name: '+ New entry' })).toHaveCount(0);
  await expect(page.getByRole('button', { name: /^Edit |^Delete / })).toHaveCount(0);

  await sections.getByRole('link', { name: 'Encounters' }).click();
  await page.getByRole('link', { name: /The tide-gate ambush/ }).click();
  await expect(page.getByRole('heading', { name: 'The tide-gate ambush' })).toBeVisible();
  await expect(page.getByText('Player view', { exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: /^(Next|End combat|Add NPC)$/ })).toHaveCount(0);

  await sections.getByRole('link', { name: 'Library' }).click();
  await page.getByRole('searchbox', { name: 'Search library' }).fill('Combat Reflexes');
  await page.getByRole('button', { name: 'Combat Reflexes', exact: true }).click();
  await expect(page.getByRole('article', { name: 'Combat Reflexes' })).toBeVisible();
  await expect(page.getByRole('button', { name: /^(Add trait|Edit|Delete)$/ })).toHaveCount(0);

  // Settings and the personal dashboard lead back to the preview campaign.
  await page.goto('/settings');
  await expect(page).toHaveURL(/\/campaigns\/[0-9a-f-]{36}$/);
  await page.goto('/');
  await expect(page).toHaveURL(/\/campaigns\/[0-9a-f-]{36}$/);

  // Old bookmarks from a replaced preview cannot strand the guest.
  const current = page.url();
  for (const collection of ['campaigns', 'characters']) {
    await page.goto(`/${collection}/0193b3c0-f1f0-7000-8000-00000000dead`);
    await expect(page).toHaveURL(current);
    await expect(page.getByRole('link', { name: 'Mira Ashfall' })).toBeVisible();
  }
  await expectNoGuestWrites(page, writes);
});

test('a guest sees sample loadouts without equip or edit actions', async ({ page }) => {
  const writes = recordWrites(page);
  await startPreview(page);
  await page.getByRole('link', { name: 'Kestrel Vale' }).click();
  await expect(page.getByRole('heading', { name: 'Kestrel Vale', level: 1 }).first()).toBeVisible();
  await selectCharacterSection(page, 'Inventory');
  // The seed equips its current set, so the active loadout is an exact match.
  const loadouts = page.getByRole('button', { name: 'Loadouts: Field kit ▾' });
  await expect(loadouts.getByText('Field kit')).toHaveClass(/font-semibold/);
  await loadouts.click();
  const menu = page.getByRole('menu', { name: 'Loadouts' });
  const rows = menu.getByRole('listitem');
  await expect(rows).toContainText(['Field kit', 'Shore patrol', 'Travel']);
  await expect(rows.first().getByText('Active', { exact: true })).toBeVisible();
  for (const name of ['Field kit', 'Shore patrol', 'Travel']) {
    const row = rows.filter({ hasText: name });
    await expect(row).toContainText(/\d lb/);
    await expect(row).toContainText(/Move \d/);
    await expect(row).toContainText(/Dodge \d/);
  }
  await expect(menu.getByRole('menuitem')).toHaveCount(0);
  await expect(menu.getByRole('button', { name: /^Reorder/ })).toHaveCount(0);
  await expectInsideViewport(page, menu);
  const bounds = await menu.boundingBox();
  expect(bounds?.y).toBeGreaterThanOrEqual(0);
  expect((bounds?.y ?? 0) + (bounds?.height ?? 0)).toBeLessThanOrEqual(
    page.viewportSize()?.height ?? 0,
  );
  await expectNoGuestWrites(page, writes);
});

test('the read-only banner fits and its actions leave the preview', async ({ page }) => {
  await startPreview(page);
  const banner = page.getByRole('complementary', { name: 'Preview' });
  for (const width of [390, 639, 640, 641, 1280]) {
    await page.setViewportSize({ width, height: 844 });
    await expect(banner).toBeVisible();
    for (const name of ['Create your account', 'Exit preview']) {
      const button = banner.getByRole('button', { name });
      await expect(button).toBeVisible();
      await expectInsideViewport(page, button);
    }
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
      width,
    );
    await captureReviewScreenshot(page, { path: `test-results/guest-preview-banner-${width}.png` });
  }

  await banner.getByRole('button', { name: 'Exit preview' }).click();
  await expect(page).toHaveURL('/');
  await expect(page.getByRole('link', { name: 'Try without an account' })).toBeVisible();
  expect(await page.evaluate(() => localStorage.getItem('gpc.tokenPair.v1'))).toBeNull();

  await page.getByRole('link', { name: 'Try without an account' }).click();
  await expect(page).toHaveURL(/\/campaigns\/[0-9a-f-]{36}$/);
  await page
    .getByRole('complementary', { name: 'Preview' })
    .getByRole('button', { name: 'Create your account' })
    .click();
  await expect(page).toHaveURL('/register');
  expect(await page.evaluate(() => localStorage.getItem('gpc.tokenPair.v1'))).toBeNull();
});
