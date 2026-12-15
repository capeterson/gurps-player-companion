import { randomUUID } from 'node:crypto';
import { type Page, expect } from '@playwright/test';
import { test } from './authenticated-fixture';
import { expectCharacterNavigationReady, selectCharacterSection } from './character-navigation';

test.use({ serviceWorkers: 'block' });

async function token(page: Page) {
  return page.evaluate(
    () => JSON.parse(localStorage.getItem('gpc.tokenPair.v1') ?? '{}').accessToken as string,
  );
}

async function box(locator: ReturnType<Page['locator']>) {
  const rect = await locator.boundingBox();
  if (!rect) throw new Error('Control is not visible');
  return rect;
}

test('compact inventory and drag controls keep usable hit areas and readable metadata', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto('/');
  const headers = { authorization: `Bearer ${await token(page)}` };
  const created = await page.request.post('/api/v1/characters', {
    headers,
    data: { name: 'Target audit with a very long character name that must wrap safely' },
  });
  expect(created.ok(), await created.text()).toBeTruthy();
  const { id } = (await created.json()) as { id: string };
  const item = await page.request.post(`/api/v1/characters/${id}/inventory`, {
    headers,
    data: { name: 'Pack with an exceptionally long descriptive item name', weightLbs: 3, cost: 12 },
  });
  expect(item.ok(), await item.text()).toBeTruthy();

  await page.goto(`/characters/${id}`);
  await expectCharacterNavigationReady(page);
  await selectCharacterSection(page, 'Inventory');

  const edit = page.getByRole('button', { name: /^Edit Pack with/ });
  await expect(edit).toBeVisible();
  const desktop = await box(edit);
  expect(desktop.width).toBeGreaterThanOrEqual(24);
  expect(desktop.height).toBeGreaterThanOrEqual(24);

  // Meaningful metadata is never below 12px.
  const smallest = await page
    .locator('.inventory-item-detail, .inventory-weight-breakdown, .inventory-cost-breakdown')
    .evaluateAll((nodes) =>
      Math.min(...nodes.map((n) => Number.parseFloat(getComputedStyle(n).fontSize))),
    );
  if (Number.isFinite(smallest)) expect(smallest).toBeGreaterThanOrEqual(12);

  // Containment: the control stays inside the viewport with no page overflow.
  expect(desktop.x + desktop.width).toBeLessThanOrEqual(1280);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(1280);
});

test('compact controls grow to 44px on coarse pointers', async ({ browser, workerAccount }) => {
  const context = await browser.newContext({
    hasTouch: true,
    isMobile: true,
    viewport: { width: 390, height: 800 },
    serviceWorkers: 'block',
  });
  const page = await context.newPage();
  try {
    const login = await page.request.post('/api/v1/auth/login', { data: workerAccount });
    expect(login.status(), await login.text()).toBe(200);
    const tokens = await login.json();
    const headers = { authorization: `Bearer ${tokens.accessToken}` };
    const created = await page.request.post('/api/v1/characters', {
      headers,
      data: { name: 'Coarse target audit' },
    });
    const { id } = (await created.json()) as { id: string };
    await page.request.post(`/api/v1/characters/${id}/inventory`, {
      headers,
      data: { name: 'Lantern' },
    });
    // Match the session snapshot shape the app requires (see authenticated-fixture).
    const snapshot = {
      ...tokens,
      sessionId: randomUUID(),
      version: 0,
      refreshRequestId: randomUUID(),
    };
    await context.addInitScript((pair) => {
      if (!localStorage.getItem('gpc.tokenPair.v1')) {
        localStorage.setItem('gpc.tokenPair.v1', JSON.stringify(pair));
      }
    }, snapshot);
    await page.goto(`/characters/${id}`);
    await expectCharacterNavigationReady(page);
    await selectCharacterSection(page, 'Inventory');
    const edit = page.getByRole('button', { name: 'Edit Lantern' });
    await expect(edit).toBeVisible();
    const checkbox = page.getByRole('checkbox', { name: 'Select Lantern' });
    const target = checkbox.locator('..');
    for (const width of [390, 320, 639, 640, 641]) {
      await page.setViewportSize({ width, height: 800 });
      const rect = await box(edit);
      const selection = await box(target);
      expect(rect.width).toBeGreaterThanOrEqual(44);
      expect(rect.height).toBeGreaterThanOrEqual(44);
      expect(rect.x + rect.width).toBeLessThanOrEqual(width);
      expect(selection.width).toBeGreaterThanOrEqual(44);
      expect(selection.height).toBeGreaterThanOrEqual(44);
      expect(selection.x).toBeGreaterThanOrEqual(0);
      expect(selection.x + selection.width).toBeLessThanOrEqual(rect.x);
    }
    await target.tap({ position: { x: 4, y: 4 } });
    await expect(checkbox).toBeChecked();
  } finally {
    await context.close();
  }
});
