import { type Locator, type Page, expect, test } from '@playwright/test';
import { selectCharacterSection } from './character-navigation';
import { attachReviewScreenshot } from './review-artifacts';

async function openFixture(page: Page, email: string, name: string) {
  await page.goto('/login');
  await page.getByLabel(/email/i).fill(email);
  await page.getByLabel(/^password\b/i).fill('change-me-please-this-is-a-seed-account');
  await page.getByRole('button', { name: /sign in/i }).click();
  await expect(page.getByRole('navigation')).toBeVisible({ timeout: 15_000 });
  const roster = await page.evaluate(async () => {
    const token = JSON.parse(localStorage.getItem('gpc.tokenPair.v1') ?? '{}').accessToken;
    const response = await fetch('/api/v1/characters', {
      headers: { Authorization: `Bearer ${token}` },
    });
    if (!response.ok) throw new Error(`Roster: ${response.status}`);
    return response.json() as Promise<{ id: string; name: string }[]>;
  });
  const character = roster.find((row) => row.name === name);
  expect(character, `Missing seeded ${name}`).toBeDefined();
  await page.goto(`/characters/${character?.id}`);
  await selectCharacterSection(page, 'Combat');
  const pane = page.getByRole('region', { name: 'Incoming attack' });
  await expect(pane).toBeVisible();
  await pane.getByLabel('Armor facing').scrollIntoViewIfNeeded();
  return pane;
}

async function preview(page: Page, pane: Locator, basic: number, text: string) {
  await pane.getByRole('button', { name: 'Incoming damage…' }).click();
  const dialog = page.getByRole('dialog', { name: 'Incoming damage' });
  await dialog.getByLabel('Basic damage').fill(String(basic));
  await expect(dialog.getByText(text, { exact: true })).toBeVisible();
  await dialog.evaluate(async (node) => {
    await Promise.all(
      node
        .getAnimations({ subtree: true })
        .filter(
          (animation) =>
            animation.effect?.getComputedTiming().iterations !== Number.POSITIVE_INFINITY,
        )
        .map((animation) => animation.finished.catch(() => {})),
    );
  });
  const box = await dialog.locator('.modal-box').boundingBox();
  const viewport = page.viewportSize();
  expect(box).not.toBeNull();
  if (box && viewport) {
    expect(box.x).toBeGreaterThanOrEqual(0);
    expect(box.y).toBeGreaterThanOrEqual(0);
    expect(box.x + box.width).toBeLessThanOrEqual(viewport.width);
    expect(box.y + box.height).toBeLessThanOrEqual(viewport.height);
  }
  return dialog;
}

async function expectExplanation(page: Page, trigger: Locator, text: string) {
  await trigger.click();
  const tip = page.getByRole('tooltip');
  await expect(tip).toBeVisible();
  await expect(tip).toContainText(text);
  expect(
    await tip.evaluate((element) => {
      const rect = element.getBoundingClientRect();
      const box = element.closest('.modal-box')?.getBoundingClientRect();
      return (
        rect.left >= 0 &&
        rect.right <= innerWidth &&
        rect.top >= 0 &&
        rect.bottom <= innerHeight &&
        (!box || (rect.top >= box.top && rect.bottom <= box.bottom))
      );
    }),
  ).toBe(true);
}

test('Kestrel explains unavailable rolls and huge piercing injury', async ({ page }, testInfo) => {
  const pane = await openFixture(page, 'rowan@example.invalid', 'Kestrel Vale');
  await pane.locator('summary').filter({ hasText: 'Unavailable defenses' }).click();
  for (const width of [320, 1380]) {
    await page.setViewportSize({ width, height: 900 });
    for (const item of ['Breakwater buckler', 'Reedglass bow']) {
      const why = pane.getByRole('button', { name: `Why is Parry (${item}) unavailable?` });
      await why.evaluate((node) => node.scrollIntoView({ block: 'center' }));
      await expectExplanation(page, why, `${item} lists Parry as “No”`);
      await attachReviewScreenshot(page, testInfo, `unavailable-${item}-${width}`);
      await page.keyboard.press('Escape');
    }
    await pane.getByRole('combobox', { name: 'Damage type', exact: true }).selectOption('pi++');
    const equation = '10 pi++ − DR 6 → 4 × 2 = 8 injury';
    const dialog = await preview(page, pane, 10, equation);
    await expectExplanation(
      page,
      dialog.getByText(equation),
      'Huge piercing (pi++) multiplies damage that gets through DR by 2',
    );
    await attachReviewScreenshot(page, testInfo, `huge-piercing-${width}`);
    await dialog.getByRole('button', { name: 'Cancel' }).click();
  }
});

test('Kestrel layered armor produces cutting, crushing and extremity damage previews', async ({
  page,
}, testInfo) => {
  const pane = await openFixture(page, 'rowan@example.invalid', 'Kestrel Vale');
  await pane.locator('summary').filter({ hasText: 'Armor penetration' }).click();
  for (const width of [390, 1280]) {
    await page.setViewportSize({ width, height: 900 });
    await pane.getByRole('button', { name: /^Torso, DR/ }).click();
    await expect(pane.getByLabel('Armor facing')).toHaveText('Front view');
    await pane.getByRole('combobox', { name: 'Damage type', exact: true }).selectOption('cut');
    await pane.getByRole('combobox', { name: 'Armor penetration', exact: true }).selectOption('');
    const layers = pane.getByRole('list', { name: 'Protection layers' });
    await expect(layers.getByRole('link', { name: 'Tidewire coat', exact: true })).toBeVisible();
    await expect(
      layers.getByRole('link', { name: 'Shoalwatch brigandine', exact: true }),
    ).toBeVisible();
    let dialog = await preview(page, pane, 10, '10 cut − DR 8 → 2 × 1.5 = 3 injury');
    await attachReviewScreenshot(page, testInfo, `kestrel-layered-cut-${width}`);
    await dialog.getByRole('button', { name: 'Cancel' }).click();
    await pane.getByRole('combobox', { name: 'Damage type', exact: true }).selectOption('cr');
    dialog = await preview(page, pane, 10, '10 cr − DR 4 → 6 × 1 = 6 injury');
    await dialog.getByRole('button', { name: 'Cancel' }).click();
    await pane.getByRole('button', { name: /^Left Hand, DR/ }).click();
    await pane.getByRole('combobox', { name: 'Damage type', exact: true }).selectOption('imp');
    await pane.getByRole('combobox', { name: 'Armor penetration', exact: true }).selectOption('2');
    dialog = await preview(
      page,
      pane,
      12,
      '12 imp − DR 2/2=1 → 11 × 1 = 11 injury; capped at 5 HP loss',
    );
    await expect(dialog.getByText(/the body part is destroyed/)).toBeVisible();
    await expectExplanation(page, dialog.getByText(/12 imp − DR/), 'Left Hand replaces ×2 with ×1');
    await dialog.getByRole('button', { name: 'Cancel' }).click();
  }
});

test('Bram directional plates feed distinct vitals and torso damage previews', async ({
  page,
}, testInfo) => {
  const pane = await openFixture(page, 'bram@example.invalid', 'Bram Stonebridge');
  const penetration = pane.locator('summary').filter({ hasText: 'Armor penetration' });
  await penetration.click();
  await pane.getByRole('combobox', { name: 'Damage type', exact: true }).selectOption('imp');
  const map = pane.getByRole('group', { name: /^Armor locations/ });
  await map.locator('path[data-location="vitals"]').click();
  await expect(map.getByRole('button', { name: /^Vitals, DR/ })).toHaveAttribute(
    'aria-pressed',
    'true',
  );
  await pane.getByRole('combobox', { name: 'Armor penetration', exact: true }).selectOption('2');
  await penetration.click();
  await expect(penetration).toContainText('Divisor (2)');
  await expect(pane.getByRole('combobox', { name: 'Armor penetration' })).toBeHidden();
  let dialog = await preview(page, pane, 12, '12 imp − DR 10/2=5 → 7 × 3 = 21 injury');
  await attachReviewScreenshot(page, testInfo, 'bram-vitals');
  await dialog.getByRole('button', { name: 'Cancel' }).click();
  const rightArm = map.getByRole('button', { name: /^Right Arm, DR/ });
  await rightArm.click();
  const armOffset = () =>
    map.locator('path[data-location="arm_right"]').evaluate((path) => {
      const box = path.getBoundingClientRect();
      const figure = path.closest('svg')?.getBoundingClientRect();
      if (!figure) throw new Error('Missing anatomy figure');
      return box.x + box.width / 2 - figure.x - figure.width / 2;
    });
  expect(await armOffset()).toBeLessThan(0);
  await penetration.click();
  await pane.getByRole('combobox', { name: 'Armor penetration', exact: true }).selectOption('');
  for (const side of ['Right', 'Back', 'Left', 'Front']) {
    await map.getByRole('button', { name: `Rotate to ${side.toLowerCase()} view` }).click();
    await expect(map.getByText(`${side} view`)).toBeVisible();
    await expect(rightArm).toHaveAttribute('aria-pressed', 'true');
    if (side === 'Back') expect(await armOffset()).toBeGreaterThan(0);
    if (side === 'Front') expect(await armOffset()).toBeLessThan(0);
    await attachReviewScreenshot(map, testInfo, `anatomy-${side}`);
  }
  await map.getByRole('button', { name: /^Torso, DR/ }).click();
  await map.getByRole('button', { name: 'Rotate to right view' }).click();
  await map.getByRole('button', { name: 'Rotate to back view' }).click();
  dialog = await preview(page, pane, 12, '12 imp − DR 8 → 4 × 2 = 8 injury');
  await dialog.getByRole('button', { name: 'Cancel' }).click();
  await map.getByRole('button', { name: 'Rotate to left view' }).click();
  dialog = await preview(page, pane, 12, '12 imp − DR 5 → 7 × 2 = 14 injury');
  await dialog.getByRole('button', { name: 'Cancel' }).click();
});

test('Sable burning protection uses only the winning armor enchantment', async ({
  page,
}, testInfo) => {
  const pane = await openFixture(page, 'sable@example.invalid', 'Sable Fenwick');
  await pane.getByRole('combobox', { name: 'Damage type', exact: true }).selectOption('burn');
  const layers = pane.getByRole('list', { name: 'Protection layers' });
  await expect(layers).toContainText('suppressed');
  const dialog = await preview(page, pane, 10, '10 burn − DR 6 → 4 × 1 = 4 injury');
  await dialog.getByRole('button', { name: 'Cancel' }).click();
  await attachReviewScreenshot(page, testInfo, 'sable-protection-layers');
});
