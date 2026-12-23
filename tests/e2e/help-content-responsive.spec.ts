import { expect, test } from '@playwright/test';
import { captureReviewScreenshot } from './review-artifacts';

const VIEWPORTS = [
  { width: 320, height: 568 },
  { width: 375, height: 667 },
  { width: 568, height: 320 },
  { width: 639, height: 800 },
  { width: 640, height: 800 },
  { width: 641, height: 800 },
  { width: 768, height: 1024 },
  { width: 1024, height: 768 },
  { width: 1280, height: 800 },
];

async function signIn(page: import('@playwright/test').Page) {
  await page.goto('/login');
  await page.getByLabel(/email/i).fill('rowan@example.invalid');
  await page.getByLabel(/^password\b/i).fill('change-me-please-this-is-a-seed-account');
  await page.getByRole('button', { name: /sign in/i }).click();
  await expect(page.getByRole('navigation', { name: 'Primary navigation' })).toBeVisible({
    timeout: 15_000,
  });
}

test('library help and About prose, links, examples, and navigation fit responsive viewports', async ({
  page,
}, testInfo) => {
  test.setTimeout(90_000);
  await signIn(page);

  await page.goto('/help/campaign-library');
  const guideTitle = page.getByRole('heading', { name: 'Building your campaign library' });
  const guideNav = page.getByRole('navigation', { name: 'In this guide' });
  await expect(guideTitle).toBeVisible();
  await expect(guideNav).toBeVisible();
  const linesLink = guideNav.getByRole('link', { name: 'Every line you can write' });
  const linesSection = page.getByRole('region', { name: 'Every line you can write' });
  const linesHeading = linesSection.getByRole('heading', {
    name: 'Every line you can write',
    exact: true,
  });
  await expect(linesHeading).toBeVisible();
  await linesSection
    .locator('summary')
    .filter({ hasText: /^Skills$/ })
    .click();
  const example = linesSection.locator('dt').filter({ hasText: 'IQ/Very Hard' }).first();
  await expect(example).toContainText('IQ/Very Hard');

  for (const viewport of VIEWPORTS) {
    await test.step(`library guide at ${viewport.width}×${viewport.height}`, async () => {
      await page.setViewportSize(viewport);
      await page.evaluate(() => window.scrollTo(0, 0));
      await expect(guideNav).toBeVisible();
      await expect(linesLink).toBeVisible();
      const linkBox = await linesLink.boundingBox();
      expect(linkBox).not.toBeNull();
      if (linkBox) {
        expect(linkBox.x).toBeGreaterThanOrEqual(0);
        expect(linkBox.x + linkBox.width).toBeLessThanOrEqual(viewport.width + 1);
      }
      await guideNav.getByRole('link', { name: 'If something looks wrong' }).click();
      await expect(page).toHaveURL(/#if-something-looks-wrong$/);
      await page.evaluate(() => window.scrollTo(0, 0));
      await linesLink.click();
      await expect(page).toHaveURL(/#every-line-you-can-write$/);
      await example.scrollIntoViewIfNeeded();

      const [documentWidth, exampleMetrics, exampleBox] = await Promise.all([
        page.evaluate(() => document.documentElement.scrollWidth),
        example.evaluate((element) => ({
          clientWidth: element.clientWidth,
          scrollWidth: element.scrollWidth,
        })),
        example.boundingBox(),
      ]);
      expect(documentWidth).toBeLessThanOrEqual(viewport.width);
      expect(exampleBox).not.toBeNull();
      if (exampleBox) {
        expect(exampleBox.x).toBeGreaterThanOrEqual(0);
        expect(exampleBox.x + exampleBox.width).toBeLessThanOrEqual(viewport.width + 1);
      }
      expect(exampleMetrics.scrollWidth).toBeLessThanOrEqual(exampleMetrics.clientWidth + 1);

      if ([320, 568].includes(viewport.width)) {
        await captureReviewScreenshot(page, {
          path: testInfo.outputPath(`library-help-${viewport.width}x${viewport.height}.png`),
          animations: 'disabled',
        });
      }
    });
  }

  await page.goto('/about');
  await expect(page.getByRole('heading', { name: 'Sunbolt', exact: true })).toBeVisible();
  const legal = page.getByRole('heading', { name: 'Legal' }).locator('xpath=..');
  const source = page.getByRole('heading', { name: 'Source' }).locator('xpath=..');
  const policyLink = legal.getByRole('link', { name: 'Steve Jackson Games Online Policy' });
  const sourceLink = source.getByRole('link', {
    name: 'https://github.com/capeterson/gurps-player-companion/',
  });
  await expect(policyLink).toBeVisible();
  await expect(sourceLink).toBeVisible();

  for (const viewport of VIEWPORTS) {
    await test.step(`About at ${viewport.width}×${viewport.height}`, async () => {
      await page.setViewportSize(viewport);
      await expect(page.getByRole('heading', { name: 'Sunbolt', exact: true })).toBeVisible();
      for (const link of [policyLink, sourceLink]) {
        const linkBox = await link.boundingBox();
        expect(linkBox).not.toBeNull();
        if (linkBox) {
          expect(linkBox.x).toBeGreaterThanOrEqual(0);
          expect(linkBox.x + linkBox.width).toBeLessThanOrEqual(viewport.width + 1);
        }
      }
      const [documentWidth, textWidths] = await Promise.all([
        page.evaluate(() => document.documentElement.scrollWidth),
        Promise.all(
          [legal.locator('p'), source.locator('p')].map((paragraph) =>
            paragraph.evaluate((element) => ({
              clientWidth: element.clientWidth,
              scrollWidth: element.scrollWidth,
            })),
          ),
        ),
      ]);
      expect(documentWidth).toBeLessThanOrEqual(viewport.width);
      for (const [label, width] of [
        ['Legal prose', textWidths[0]],
        ['Source prose', textWidths[1]],
      ] as const) {
        expect(width.scrollWidth, `${label} at ${viewport.width}px`).toBeLessThanOrEqual(
          width.clientWidth + 1,
        );
      }
      if ([320, 568].includes(viewport.width)) {
        await source.scrollIntoViewIfNeeded();
        await captureReviewScreenshot(page, {
          path: testInfo.outputPath(`about-${viewport.width}x${viewport.height}.png`),
          animations: 'disabled',
        });
      }
    });
  }
});
