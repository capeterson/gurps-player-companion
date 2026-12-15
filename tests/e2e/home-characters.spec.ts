import { expect } from '@playwright/test';
import { test } from './authenticated-fixture';
import { captureReviewScreenshot } from './review-artifacts';

// The signed-in home is the characters listing: a welcome, the creation form
// and recent-first cards, with the Character destination marked current.
const WIDTHS = [320, 639, 640, 1280];

test('signed-in home is the characters listing with recent-first cards', async ({
  page,
}, testInfo) => {
  test.setTimeout(90_000);
  const suffix = `${Date.now()}`;
  const names = [`Older hero ${suffix}`, `Newer hero ${suffix}`];
  for (const name of names) {
    await page.goto('/');
    await page.getByLabel('New character name').fill(name);
    await page.getByRole('button', { name: 'Create', exact: true }).click();
    await expect(page).toHaveURL(/\/characters\/[a-f0-9-]+$/);
  }

  await page.goto('/');
  await expect(page.getByText('Welcome, Responsive QA', { exact: true })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Your characters', level: 1 })).toBeVisible();
  await expect(page.getByLabel('New character name')).toBeVisible();
  // The shared worker account may already own other characters; the two just
  // created must appear newest first.
  const cards = page.getByRole('link', { name: new RegExp(`hero ${suffix}`) });
  await expect(cards).toHaveCount(2);
  await expect(cards.first()).toContainText(names[1] ?? '');
  await expect(cards.last()).toContainText(names[0] ?? '');

  for (const width of WIDTHS) {
    await page.setViewportSize({ width, height: 800 });
    await expect
      .poll(() => page.evaluate(() => document.documentElement.scrollWidth))
      .toBeLessThanOrEqual(width);
    await expect(
      page
        .getByRole('navigation', { name: 'Primary navigation' })
        .getByRole('link', { name: 'Characters', exact: true }),
    ).toHaveAttribute('aria-current', 'page');
    await captureReviewScreenshot(page, {
      path: testInfo.outputPath(`home-characters-${width}.png`),
      fullPage: false,
    });
  }

  // /characters keeps rendering the same listing.
  await page.goto('/characters');
  await expect(page.getByRole('heading', { name: 'Your characters', level: 1 })).toBeVisible();
  await expect(cards).toHaveCount(2);

  // The compact sheet menu offers Characters as the only route to the listing.
  await page.setViewportSize({ width: 390, height: 844 });
  await cards.first().click();
  const compactNav = page.getByRole('navigation', { name: 'Character and app navigation' });
  await compactNav.locator('summary').click();
  const menu = compactNav.locator('ul.dropdown-content');
  await expect(menu.getByRole('link', { name: 'Characters', exact: true })).toBeVisible();
  await expect(menu.getByRole('link', { name: 'Home', exact: true })).toHaveCount(0);
  await menu.getByRole('link', { name: 'Characters', exact: true }).click();
  await expect(page).toHaveURL(/\/characters$/);
});
