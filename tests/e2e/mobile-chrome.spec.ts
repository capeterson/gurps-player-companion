import { randomUUID } from 'node:crypto';
import type { Locator, Page } from '@playwright/test';
import { test } from './authenticated-fixture';
import { captureReviewScreenshot } from './review-artifacts';

const { expect } = test;

// A long campaign name with an unspaced run, so truncation and wrapping are exercised.
const CAMPAIGN_NAME =
  'Lantern Coast CartographersCartographersCartographersCartographers of the Unbroken Horizon';

// A long account name, so the labelled account trigger (from 768px) must truncate.
const LONG_DISPLAY_NAME =
  'Responsive QA with an exceptionally long display name for the account menu trigger';

type Viewport = { width: number; height: number };

/**
 * Campaign workspace pages name the campaign and section in-flow, so the sticky app
 * header always stays one row there. Below 1024px, at every height, it drops the
 * repeated `› campaign › section` trail; from 1024px it keeps the trail and the
 * campaign name truncates to fit.
 */
const CASES: { viewport: Viewport; compact: boolean }[] = [
  { viewport: { width: 320, height: 568 }, compact: true },
  { viewport: { width: 375, height: 667 }, compact: true },
  { viewport: { width: 390, height: 844 }, compact: true },
  { viewport: { width: 568, height: 320 }, compact: true },
  { viewport: { width: 639, height: 800 }, compact: true },
  { viewport: { width: 640, height: 800 }, compact: true },
  { viewport: { width: 641, height: 800 }, compact: true },
  { viewport: { width: 767, height: 800 }, compact: true },
  { viewport: { width: 768, height: 800 }, compact: true },
  { viewport: { width: 769, height: 800 }, compact: true },
  { viewport: { width: 844, height: 390 }, compact: true },
  { viewport: { width: 844, height: 501 }, compact: true },
  { viewport: { width: 1023, height: 500 }, compact: true },
  { viewport: { width: 1023, height: 800 }, compact: true },
  { viewport: { width: 1024, height: 800 }, compact: false },
  { viewport: { width: 1024, height: 390 }, compact: false },
  { viewport: { width: 1025, height: 800 }, compact: false },
  { viewport: { width: 1279, height: 800 }, compact: false },
  { viewport: { width: 1280, height: 800 }, compact: false },
];

const SCREENSHOT_WIDTHS = [320, 390, 568, 639, 640, 767, 768, 844, 1023, 1024, 1025, 1280];

async function settle(page: Page) {
  await page.evaluate(() => {
    const { promise, resolve } = Promise.withResolvers<void>();
    requestAnimationFrame(() => requestAnimationFrame(() => resolve()));
    return promise;
  });
}

async function box(locator: Locator, label: string) {
  const value = await locator.boundingBox();
  expect(value, `${label} has a measurable box`).not.toBeNull();
  return value as NonNullable<typeof value>;
}

async function createCampaign(page: Page) {
  const accessToken = await page.evaluate(
    () => JSON.parse(localStorage.getItem('gpc.tokenPair.v1') ?? '{}').accessToken as string,
  );
  const response = await page.request.post('/api/v1/campaigns', {
    data: {
      name: CAMPAIGN_NAME,
      description: 'Storm charts, drowned lighthouses and the guild that maps them.',
      experimentalTurnTracker: true,
      pointTarget: 250,
    },
    headers: { Authorization: `Bearer ${accessToken}` },
  });
  expect(response.ok(), await response.text()).toBeTruthy();
  const created: { id: string } = await response.json();
  return created.id;
}

/** Serves the signed-in account with a long display name, without changing the shared account. */
async function useLongDisplayName(page: Page) {
  await page.route('**/api/v1/auth/me', async (route) => {
    const response = await route.fetch();
    const body = await response.json();
    await route.fulfill({ response, json: { ...body, displayName: LONG_DISPLAY_NAME } });
  });
}

function headerParts(page: Page) {
  const header = page.locator('header.app-header');
  const primary = header.getByRole('navigation', { name: 'Primary navigation' });
  return {
    header,
    brand: header.getByRole('link', { name: 'Sunbolt home' }),
    characters: primary.getByRole('link', { name: 'Characters', exact: true }),
    campaigns: primary.getByRole('link', { name: 'Campaigns', exact: true }),
    campaignCrumb: primary.getByRole('link', { name: CAMPAIGN_NAME }),
    pageCrumb: primary.locator('span[aria-current="page"]'),
  };
}

test('campaign workspace pages keep a one-row sticky header at every width', async ({
  page,
}, testInfo) => {
  test.setTimeout(240_000);
  await useLongDisplayName(page);
  const campaignId = await createCampaign(page);
  const { header, brand, characters, campaigns, campaignCrumb, pageCrumb } = headerParts(page);
  const userMenu = header.locator('summary[aria-label="Open user menu"]');
  const bell = header.locator('summary[aria-label^="Notifications"]');
  const utilityRow = header.locator('[data-header-row-item]:not([data-header-left])');
  const accountName = userMenu.getByText(LONG_DISPLAY_NAME);
  const sections = page.getByRole('navigation', { name: 'Campaign sections' });
  const campaignHeading = page.getByRole('heading', { level: 1, name: CAMPAIGN_NAME });

  for (const route of [
    { path: `/campaigns/${campaignId}/library`, section: 'Library', crumb: 'Library' },
    { path: `/campaigns/${campaignId}`, section: 'Overview', crumb: 'Overview' },
  ]) {
    // The library shrinks the campaign header to a breadcrumb; other sections keep the title.
    const identity =
      route.section === 'Library'
        ? page
            .getByRole('navigation', { name: 'Breadcrumb' })
            .getByRole('link', { name: CAMPAIGN_NAME })
        : campaignHeading;
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.goto(route.path);
    await expect(identity).toBeVisible({ timeout: 20_000 });

    for (const { viewport, compact } of CASES) {
      const label = `${route.section} ${viewport.width}×${viewport.height}`;
      await test.step(label, async () => {
        await page.setViewportSize(viewport);
        await settle(page);

        // Destinations, brand and utilities stay; the active destination is still Campaigns.
        await expect(brand, label).toBeVisible();
        await expect(characters, label).toBeVisible();
        await expect(campaigns, label).toBeVisible();
        await expect(campaigns.locator('xpath=..'), label).toHaveClass(/header-nav-active/);
        await expect(bell, label).toBeVisible();
        await expect(userMenu, label).toBeVisible();
        await expect(header, label).toHaveCSS('position', 'sticky');

        // The in-flow workspace header carries the identity and current section.
        await expect(identity, label).toBeVisible();
        await expect(sections.getByRole('link', { name: route.section }), label).toHaveAttribute(
          'aria-current',
          'page',
        );

        const headerBox = await box(header, `${label} header`);
        expect(headerBox.y, `${label} header pinned at top`).toBe(0);
        const rowItems = [characters, campaigns];
        if (compact) {
          await expect(campaignCrumb, label).toBeHidden();
          await expect(pageCrumb, label).toBeHidden();
        } else {
          await expect(campaignCrumb, label).toBeVisible();
          await expect(pageCrumb, label).toHaveText(route.crumb);
          await expect(pageCrumb, label).toBeVisible();
          rowItems.push(campaignCrumb, pageCrumb);
        }
        // The labelled account trigger shows the long name truncated from 768px.
        if (viewport.width >= 768) {
          await expect(accountName, label).toBeVisible();
          expect(
            await accountName.evaluate((name) => name.scrollWidth > name.clientWidth),
            `${label} long account name truncates`,
          ).toBe(true);
        } else {
          await expect(accountName, label).toBeHidden();
        }

        // One row: brand, destinations, any trail and every utility trigger share a
        // centre line in order, without overlap, inside the viewport.
        const brandBox = await box(brand, `${label} brand`);
        const centre = brandBox.y + brandBox.height / 2;
        const triggers = utilityRow.locator('summary').filter({ visible: true });
        for (let index = 0; index < (await triggers.count()); index += 1) {
          rowItems.push(triggers.nth(index));
        }
        let previousRight = brandBox.x + brandBox.width;
        for (const item of rowItems) {
          const itemBox = await box(item, `${label} header item`);
          expect(
            Math.abs(itemBox.y + itemBox.height / 2 - centre),
            `${label} same row`,
          ).toBeLessThanOrEqual(3);
          expect(itemBox.x, `${label} no overlap`).toBeGreaterThanOrEqual(previousRight - 0.5);
          previousRight = itemBox.x + itemBox.width;
        }
        expect(previousRight, `${label} row fits`).toBeLessThanOrEqual(viewport.width);
        expect(headerBox.height, `${label} header height`).toBeLessThanOrEqual(
          viewport.width < 640 ? 54 : 64,
        );
        // From 640px the brand keeps its wordmark.
        await expect(brand.getByText('Sunbolt', { exact: true }), label).toBeVisible({
          visible: viewport.width >= 640,
        });

        if (!compact) {
          // The long campaign name truncates but stays a usable link.
          const crumbBox = await box(campaignCrumb, `${label} campaign crumb`);
          expect(crumbBox.width, `${label} campaign crumb usable`).toBeGreaterThanOrEqual(48);
          expect(
            await campaignCrumb.evaluate((crumb) => crumb.scrollWidth > crumb.clientWidth),
            `${label} long campaign name truncates`,
          ).toBe(true);
          await expect(campaignCrumb, label).toHaveAttribute('href', `/campaigns/${campaignId}`);
        }

        if (viewport.width < 640) {
          for (const trigger of [bell, userMenu]) {
            const triggerBox = await box(trigger, `${label} utility`);
            expect(triggerBox.width, `${label} touch width`).toBeGreaterThanOrEqual(44);
            expect(triggerBox.height, `${label} touch height`).toBeGreaterThanOrEqual(44);
          }
        }

        // Content starts below the pinned header and the long name stays inside the page.
        const headingBox = await box(identity, `${label} campaign identity`);
        expect(headingBox.x + headingBox.width, `${label} heading inside`).toBeLessThanOrEqual(
          viewport.width,
        );
        expect(
          await page.evaluate(() => document.documentElement.scrollWidth),
          `${label} no horizontal overflow`,
        ).toBeLessThanOrEqual(viewport.width);

        if (SCREENSHOT_WIDTHS.includes(viewport.width)) {
          await captureReviewScreenshot(page, {
            path: testInfo.outputPath(
              `mobile-chrome-${route.section.toLowerCase()}-${viewport.width}x${viewport.height}.png`,
            ),
            animations: 'disabled',
          });
        }
      });
    }
  }

  // Scrolling a long page keeps the compact header pinned and in one row.
  await page.setViewportSize({ width: 320, height: 568 });
  await page.goto(`/campaigns/${campaignId}/library`);
  await expect(page.getByRole('heading', { level: 1, name: 'Library' })).toBeVisible({
    timeout: 20_000,
  });
  const pinnedHeight = (await box(header, 'header before scroll')).height;
  await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
  await settle(page);
  const scrolled = await box(header, 'header after scroll');
  expect(scrolled.y).toBe(0);
  expect(scrolled.height).toBe(pinnedHeight);
  await captureReviewScreenshot(page, {
    path: testInfo.outputPath('mobile-chrome-library-scrolled-320x568.png'),
    animations: 'disabled',
  });

  // The account menu opens inside the viewport and Escape returns focus to it.
  await page.evaluate(() => window.scrollTo(0, 0));
  await userMenu.click();
  const signOut = page.getByRole('button', { name: 'Sign out' });
  await expect(signOut).toBeVisible();
  const menuBox = await box(header.locator('details[open] > ul.menu'), 'account menu');
  expect(menuBox.x).toBeGreaterThanOrEqual(0);
  expect(menuBox.x + menuBox.width).toBeLessThanOrEqual(320);
  expect(menuBox.y + menuBox.height).toBeLessThanOrEqual(568);
  await page.keyboard.press('Escape');
  await expect(signOut).toBeHidden();
  await expect(userMenu).toBeFocused();
});

test.describe('campaign section tabs on a touch screen', () => {
  test.use({ hasTouch: true, isMobile: true });

  test('form one sideways strip that keeps the current tab in view through rotation', async ({
    page,
  }) => {
    test.setTimeout(120_000);
    const campaignId = await createCampaign(page);
    const sections = page.getByRole('navigation', { name: 'Campaign sections' });
    const tabs = sections.getByRole('link');
    const settings = page
      .locator('[data-campaign-workspace-header]')
      .getByRole('button', { name: 'Settings' });

    async function expectStrip(label: string, current: string, width: number) {
      await settle(page);
      const strip = await box(sections, `${label} strip`);
      const count = await tabs.count();
      expect(count, `${label} owner sees every section`).toBe(6);
      // One row: every tab shares the first tab's line and the strip is one tab tall.
      const first = await box(tabs.first(), `${label} first tab`);
      for (let index = 0; index < count; index += 1) {
        const tabBox = await box(tabs.nth(index), `${label} tab ${index}`);
        expect(tabBox.y, `${label} tab ${index} same row`).toBeCloseTo(first.y, 0);
        expect(tabBox.height, `${label} tab ${index} touch height`).toBeGreaterThanOrEqual(44);
      }
      expect(strip.height, `${label} strip is one row`).toBeLessThan(first.height * 1.5);
      const tab = sections.getByRole('link', { name: current });
      await expect(tab, label).toHaveAttribute('aria-current', 'page');
      const tabBox = await box(tab, `${label} current tab`);
      expect(tabBox.x, `${label} starts in strip`).toBeGreaterThanOrEqual(strip.x - 0.5);
      expect(tabBox.x + tabBox.width, `${label} ends in strip`).toBeLessThanOrEqual(
        strip.x + strip.width + 0.5,
      );
      const settingsBox = await box(settings, `${label} settings`);
      expect(settingsBox.height, `${label} settings touch height`).toBeGreaterThanOrEqual(44);
      // Revealing the tab never moves the page itself.
      expect(await page.evaluate(() => window.scrollY), `${label} page stays at top`).toBe(0);
      expect(
        await page.evaluate(() => document.documentElement.scrollWidth),
        `${label} no horizontal overflow`,
      ).toBeLessThanOrEqual(width);
    }

    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(`/campaigns/${campaignId}/gm`);
    await expect(sections.getByRole('link', { name: 'GM dashboard' })).toHaveAttribute(
      'aria-current',
      'page',
      { timeout: 20_000 },
    );
    expect(await page.evaluate(() => matchMedia('(pointer: coarse)').matches)).toBe(true);

    // Route changes, then rotation and the supported widths on the same page.
    for (const section of [
      { path: 'gm', name: 'GM dashboard' },
      { path: 'encounters', name: 'Encounters' },
      { path: 'log', name: 'Adventure log' },
    ]) {
      await page.goto(`/campaigns/${campaignId}/${section.path}`);
      await expect(sections.getByRole('link', { name: section.name })).toHaveAttribute(
        'aria-current',
        'page',
        { timeout: 20_000 },
      );
      await expectStrip(`${section.name} 390×844`, section.name, 390);
    }
    await page.goto(`/campaigns/${campaignId}/gm`);
    await expect(sections.getByRole('link', { name: 'GM dashboard' })).toHaveAttribute(
      'aria-current',
      'page',
      { timeout: 20_000 },
    );
    for (const viewport of [
      { width: 390, height: 844 },
      { width: 844, height: 390 },
      { width: 390, height: 844 },
      { width: 320, height: 568 },
      { width: 568, height: 320 },
      { width: 639, height: 800 },
      { width: 640, height: 800 },
      { width: 1023, height: 500 },
      { width: 1024, height: 500 },
      { width: 320, height: 568 },
    ]) {
      await page.setViewportSize(viewport);
      await expectStrip(`GM ${viewport.width}×${viewport.height}`, 'GM dashboard', viewport.width);
    }

    // The user's own sideways scroll is left alone while the strip keeps its size.
    await sections.evaluate((strip) => {
      strip.scrollLeft = 0;
    });
    await settle(page);
    await settle(page);
    expect(await sections.evaluate((strip) => strip.scrollLeft)).toBe(0);

    // Keyboard focus walks the strip and the last tab ends fully inside it.
    await tabs.first().focus();
    const count = await tabs.count();
    for (let index = 1; index < count; index += 1) await page.keyboard.press('Tab');
    const last = tabs.last();
    await expect(last).toBeFocused();
    await settle(page);
    const strip = await box(sections, 'strip at end');
    const lastBox = await box(last, 'last tab');
    expect(lastBox.x).toBeGreaterThanOrEqual(strip.x - 0.5);
    expect(lastBox.x + lastBox.width).toBeLessThanOrEqual(strip.x + strip.width + 0.5);
  });
});

test('the header keeps the campaign trail while no workspace header names the campaign', async ({
  page,
}) => {
  await page.setViewportSize({ width: 320, height: 568 });
  await page.goto(`/campaigns/${randomUUID()}/library`);
  const primary = page.locator('header.app-header').getByRole('navigation', {
    name: 'Primary navigation',
  });
  await expect(page.locator('[data-campaign-workspace-header]')).toHaveCount(0);
  const pageCrumb = primary.locator('span[aria-current="page"]');
  await expect(pageCrumb).toHaveText('Library', { timeout: 20_000 });
  for (const viewport of [
    { width: 320, height: 568 },
    { width: 640, height: 800 },
    { width: 768, height: 800 },
    { width: 1023, height: 800 },
  ]) {
    await page.setViewportSize(viewport);
    await settle(page);
    const label = `${viewport.width}×${viewport.height}`;
    await expect(pageCrumb, label).toBeVisible();
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth),
      `${label} no horizontal overflow`,
    ).toBeLessThanOrEqual(viewport.width);
  }
});
