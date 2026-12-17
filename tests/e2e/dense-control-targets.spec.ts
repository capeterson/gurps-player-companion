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

test('attribute modifier buttons keep 44px hit areas beside their values on coarse pointers', async ({
  browser,
  workerAccount,
}) => {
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
    // DX 30 + HT 29 gives Basic Speed 14.75, the widest realistic secondary value.
    const created = await page.request.post('/api/v1/characters', {
      headers,
      data: { name: 'Coarse modifier audit' },
    });
    const { id } = (await created.json()) as { id: string };
    const patch = await page.request.patch(`/api/v1/characters/${id}`, {
      headers,
      data: { dx: 30, ht: 29, willMod: 2, perMod: 1, moveMod: -1 },
    });
    expect(patch.ok(), await patch.text()).toBeTruthy();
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
    await selectCharacterSection(page, 'Overview');
    await expect(page.locator('#attribute-Speed')).toContainText('14.75');
    for (const width of [390, 320]) {
      await page.setViewportSize({ width, height: 800 });
      for (const name of ['ST', 'DX', 'IQ', 'HT', 'HP', 'Will', 'Per', 'FP', 'Speed', 'Move']) {
        const cell = page.locator(`#attribute-${name}`);
        const action = cell.getByRole('button', { name: `Edit ${name} modifiers`, exact: true });
        await action.scrollIntoViewIfNeeded();
        const actionBox = await box(action);
        const valueBox = await box(cell.locator('.num').first());
        // The action stays on its value's line rather than wrapping below it.
        expect(actionBox.y, `${name} action shares its value line at ${width}px`).toBeLessThan(
          valueBox.y + valueBox.height,
        );
        expect(actionBox.x).toBeGreaterThanOrEqual(valueBox.x + valueBox.width);
        // A touch anywhere in the 44px square centred on the glyph reaches it.
        const cx = actionBox.x + actionBox.width / 2;
        const cy = actionBox.y + actionBox.height / 2;
        for (const [dx, dy] of [
          [-21, -21],
          [21, -21],
          [-21, 21],
          [21, 21],
        ]) {
          const hit = await page.evaluate(
            ([x, y]) => document.elementFromPoint(x, y)?.closest('button')?.ariaLabel ?? null,
            [cx + dx, cy + dy],
          );
          expect(hit, `${name} touch target at ${width}px`).toBe(`Edit ${name} modifiers`);
        }
      }
    }
  } finally {
    await context.close();
  }
});
