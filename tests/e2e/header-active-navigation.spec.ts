import { type Locator, type Page, expect, test } from '@playwright/test';
import { ensureThemeMode } from './header-theme';
import { captureReviewScreenshot } from './review-artifacts';

// The current destination is marked without a fill so the Sunbolt spell stays
// visible behind the header navigation: a rim from 640px, an underline below it.
const WIDTHS = [320, 375, 639, 640, 641, 1024, 1365];

async function settle(page: Page) {
  await page.evaluate(
    () =>
      new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))),
  );
}

async function box(locator: Locator) {
  const value = await locator.boundingBox();
  expect(value, 'element has a measurable box').not.toBeNull();
  return value as NonNullable<typeof value>;
}

/** Fill, rim and underline of the active navigation group, as painted. */
function indicator(group: Locator) {
  return group.evaluate((element) => {
    const style = getComputedStyle(element);
    const after = getComputedStyle(element, '::after');
    return {
      background: style.backgroundColor,
      rim: style.boxShadow,
      underline: after.content === 'none' ? null : { bottom: after.bottom, height: after.height },
    };
  });
}

test('active header destination shows the spell through an unfilled rim or underline', async ({
  page,
}) => {
  test.setTimeout(90_000);
  await page.setViewportSize({ width: 1365, height: 800 });
  await page.goto('/register');
  await page.getByLabel(/email/i).fill(`header-active-${Date.now()}@example.com`);
  await page.getByLabel(/display name/i).fill('Header Active');
  await page.getByLabel(/^password\b/i).fill('CorrectHorseBatteryStaple1');
  await page.getByRole('button', { name: /create account/i }).click();
  await expect(page.getByRole('navigation', { name: 'Primary navigation' })).toBeVisible({
    timeout: 15_000,
  });
  await page.goto('/characters');

  const header = page.locator('header.app-header');
  const navigation = header.getByRole('navigation', { name: 'Primary navigation' });
  const character = navigation.getByRole('link', { name: 'Characters', exact: true });
  const campaign = navigation.getByRole('link', { name: 'Campaigns', exact: true });
  const group = character.locator('xpath=..');

  for (const mode of ['Light', 'Dark'] as const) {
    await page.setViewportSize({ width: 1365, height: 800 });
    await ensureThemeMode(page, mode);
    for (const width of WIDTHS) {
      await page.setViewportSize({ width, height: 800 });
      await settle(page);
      const label = `${mode} ${width}px`;
      await expect(character, label).toBeVisible();
      await expect(campaign, label).toBeVisible();
      expect(await page.evaluate(() => document.documentElement.scrollWidth), label).toBe(width);

      // Wait out the group's transition after a breakpoint change.
      await expect
        .poll(async () => (await indicator(group)).rim === 'none', { message: label })
        .toBe(width < 640);
      const painted = await indicator(group);
      expect(painted.background, `${label} active group has no fill`).toBe('rgba(0, 0, 0, 0)');
      const groupBox = await box(group);
      const characterBox = await box(character);
      const campaignBox = await box(campaign);
      expect(characterBox.x + characterBox.width, `${label} Campaign follows`).toBeLessThanOrEqual(
        campaignBox.x,
      );
      if (width < 640) {
        expect(painted.underline, `${label} underline`).not.toBeNull();
        const textBottom = await character.evaluate((element) => {
          const range = document.createRange();
          range.selectNodeContents(element);
          return range.getBoundingClientRect().bottom;
        });
        const underlineTop =
          groupBox.y +
          groupBox.height -
          Number.parseFloat(painted.underline?.bottom ?? '0') -
          Number.parseFloat(painted.underline?.height ?? '0');
        expect(underlineTop, `${label} underline sits below the label`).toBeGreaterThan(textBottom);
        expect(underlineTop, `${label} underline stays inside the header`).toBeLessThan(
          (await box(header)).height,
        );
      } else {
        expect(painted.underline, `${label} no underline beside the rim`).toBeNull();
        expect(painted.rim, `${label} rim`).toMatch(/inset/);
      }
      await captureReviewScreenshot(header, {
        path: test.info().outputPath(`header-active-${mode}-${width}.png`),
      });
    }
  }

  await page.setViewportSize({ width: 1365, height: 800 });
  await settle(page);
  await campaign.hover();
  await expect(campaign, 'hover tints the inactive destination').not.toHaveCSS(
    'background-color',
    'rgba(0, 0, 0, 0)',
  );
  await page.mouse.move(0, 400);
  await character.focus();
  await page.keyboard.press('Shift+Tab');
  await page.keyboard.press('Tab');
  await expect(character).toBeFocused();
  await expect(character, 'keyboard focus is outlined').toHaveCSS('outline-style', 'solid');
  await expect(character).toHaveCSS('outline-width', '2px');
});
