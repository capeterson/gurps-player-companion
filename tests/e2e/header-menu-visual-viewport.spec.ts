import { type Locator, type Page, expect, test } from '@playwright/test';
import { DEFAULT_DARK_THEME, DEFAULT_LIGHT_THEME } from '../../src/shared/schemas/themePreferences';
import { captureReviewScreenshot } from './review-artifacts';

const suffix = () => `${Date.now()}-${Math.floor(Math.random() * 1_000_000)}`;
const password = 'CorrectHorseBatteryStaple1';

test.use({
  viewport: { width: 390, height: 844 },
  isMobile: true,
  hasTouch: true,
  deviceScaleFactor: 2,
});

async function settleViewport(page: Page) {
  await page.evaluate(
    () =>
      new Promise<void>((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
      ),
  );
}

async function expectOverlayInsideVisualViewport(_page: Page, overlay: Locator) {
  await expect(overlay).toBeVisible();
  await expect
    .poll(async () =>
      overlay.evaluate((element) => {
        const rect = element.getBoundingClientRect();
        const visual = window.visualViewport;
        const left = visual?.offsetLeft ?? 0;
        const top = visual?.offsetTop ?? 0;
        const right = left + (visual?.width ?? window.innerWidth);
        const bottom = top + (visual?.height ?? window.innerHeight);
        const inside =
          rect.left >= left + 7.5 &&
          rect.top >= top + 7.5 &&
          rect.right <= right - 7.5 &&
          rect.bottom <= bottom - 7.5;
        return inside
          ? true
          : JSON.stringify({
              rect: { left: rect.left, top: rect.top, right: rect.right, bottom: rect.bottom },
              visual: { left, top, right, bottom, scale: visual?.scale ?? 1 },
              maxHeight: getComputedStyle(element).maxHeight,
              availableHeight: element.style.getPropertyValue(
                '--viewport-overlay-available-height',
              ),
              clientHeight: element.clientHeight,
              scrollHeight: element.scrollHeight,
            });
      }),
    )
    .toBe(true);
}

async function expectReachableAfterScroll(page: Page, control: Locator) {
  await control.scrollIntoViewIfNeeded();
  await settleViewport(page);
  await expect
    .poll(async () =>
      control.evaluate((element) => {
        const rect = element.getBoundingClientRect();
        const visual = window.visualViewport;
        const left = visual?.offsetLeft ?? 0;
        const top = visual?.offsetTop ?? 0;
        const right = left + (visual?.width ?? window.innerWidth);
        const bottom = top + (visual?.height ?? window.innerHeight);
        const hit = document.elementFromPoint(
          rect.left + rect.width / 2,
          rect.top + rect.height / 2,
        );
        const panel = element.closest('.dropdown-content')?.getBoundingClientRect();
        return (
          (panel === undefined ||
            (rect.left >= panel.left &&
              rect.top >= panel.top &&
              rect.right <= panel.right &&
              rect.bottom <= panel.bottom)) &&
          rect.left >= left &&
          rect.top >= top &&
          rect.right <= right &&
          rect.bottom <= bottom &&
          (hit === element || element.contains(hit))
        );
      }),
    )
    .toBe(true);
}

test('account and compact character menus remain touch reachable through resize and pinch zoom', async ({
  page,
}, testInfo) => {
  test.setTimeout(120_000);
  const email = `touch-shell-${suffix()}-${'long-account-address-'.repeat(3)}@example.com`;
  const displayName = 'Touch Shell QA With A Long Display Name';
  const characterName = `${'ResponsiveTouchCharacterNameWithoutSpaces'.repeat(3).slice(0, 112)}`;

  await page.goto('/register');
  await page.getByLabel(/email/i).fill(email);
  await page.getByLabel(/display name/i).fill(displayName);
  await page.getByLabel(/^password\b/i).fill(password);
  await page.getByRole('button', { name: /(create account|sign up|register)/i }).tap();
  await expect(page.getByRole('navigation', { name: 'Primary navigation' })).toBeVisible({
    timeout: 15_000,
  });

  await page.goto('/characters');
  await page.getByLabel(/new character name/i).fill(characterName);
  await page.getByRole('button', { name: /^create$/i }).tap();
  await expect(page).toHaveURL(/\/characters\/[a-f0-9-]+$/i, { timeout: 15_000 });
  const characterUrl = page.url();
  await expect(page.getByLabel(/all changes saved/i).filter({ visible: true })).toBeVisible({
    timeout: 20_000,
  });

  const cdp = await page.context().newCDPSession(page);
  const compactViewports = [
    { width: 320, height: 568 },
    { width: 375, height: 812 },
    { width: 390, height: 844 },
    { width: 479, height: 800 },
    { width: 480, height: 800 },
    { width: 481, height: 800 },
    { width: 568, height: 320 },
    { width: 639, height: 800 },
    { width: 640, height: 800 },
    { width: 641, height: 800 },
    { width: 667, height: 375 },
    { width: 675, height: 700 },
    { width: 736, height: 700 },
    { width: 844, height: 390 },
    { width: 1279, height: 768 },
    { width: 1280, height: 768 },
    { width: 1281, height: 768 },
    { width: 1352, height: 900 },
    { width: 1279, height: 768 },
    { width: 960, height: 868 },
  ];
  const compactNav = page.getByRole('navigation', { name: 'Character and app navigation' });

  for (const viewport of compactViewports) {
    await page.setViewportSize(viewport);
    await cdp.send('Emulation.setPageScaleFactor', { pageScaleFactor: 1 });
    await settleViewport(page);
    // Resizing across the desktop breakpoint swaps the portaled brand link.
    await expect(compactNav).toHaveCount(viewport.width >= 1280 ? 0 : 1);

    const brandLink = page.locator('header.app-header').getByRole('link', { name: 'Sunbolt home' });
    const hpTrigger = page.getByRole('button', { name: /^Adjust HP,/ });
    await expect(brandLink).toHaveCount(1);
    await expect(brandLink).toBeVisible();
    await expect(page.getByRole('navigation', { name: 'Primary navigation' })).toHaveCount(
      viewport.width >= 1280 ? 1 : 0,
    );
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
      viewport.width,
    );
    const brandBounds = await brandLink.boundingBox();
    const hpBounds = await hpTrigger.boundingBox();
    expect(brandBounds).not.toBeNull();
    expect(hpBounds).not.toBeNull();
    expect((brandBounds?.x ?? 0) + (brandBounds?.width ?? 0)).toBeLessThanOrEqual(hpBounds?.x ?? 0);

    if (viewport.width >= 1280) {
      await expect(page.getByRole('navigation', { name: 'Primary navigation' })).toBeVisible();
      await expect(
        page
          .locator('header.app-header button[aria-label^="Switch to "]')
          .filter({ visible: true }),
      ).toHaveCount(0);
      const desktopTrigger = page.locator('header.app-header summary[aria-label="Open user menu"]');
      await desktopTrigger.tap();
      const desktopMenu = page.locator(
        'details.dropdown[open]:has(> summary[aria-label="Open user menu"]) ul.dropdown-content',
      );
      await expect(desktopMenu).toContainText(email);
      await expect(
        desktopMenu.getByRole('button', { name: /^Switch to (Dark|Light) mode$/ }),
      ).toBeVisible();
      await expectOverlayInsideVisualViewport(page, desktopMenu);
      await desktopTrigger.tap();
      continue;
    }

    // Tablet space goes between the resource pair and utilities, rather than
    // pushing the two values hundreds of pixels apart.
    const fpBounds = await page.getByRole('button', { name: /^Adjust FP,/ }).boundingBox();
    expect(fpBounds).not.toBeNull();
    if (hpBounds && fpBounds) {
      expect(fpBounds.x).toBeCloseTo(hpBounds.x + hpBounds.width, 0);
      expect(Math.max(hpBounds.width, fpBounds.width)).toBeLessThanOrEqual(128);
    }
    const wordmark = brandLink.getByText('Sunbolt', { exact: true });
    if (viewport.width >= 640) await expect(wordmark).toBeVisible();
    else await expect(wordmark).toBeHidden();
    const trigger = compactNav.locator('summary');
    await trigger.tap();
    const menu = compactNav.locator('ul.dropdown-content');
    const identity = menu.locator(':scope > li').first();
    await expect(identity).toContainText(displayName);
    await expect(identity).toContainText(email);
    await expect(menu).not.toContainText(characterName);
    await expect(menu.getByRole('button', { name: /^Switch to (Dark|Light) mode$/ })).toBeVisible();
    await expectOverlayInsideVisualViewport(page, menu);
    const menuBounds = await menu.boundingBox();
    const triggerBounds = await trigger.boundingBox();
    // Right-aligned panel: it ends at the hamburger's right edge, give or take
    // the viewport-collision gutter.
    expect((menuBounds?.x ?? 0) + (menuBounds?.width ?? 0)).toBeGreaterThanOrEqual(
      (triggerBounds?.x ?? 0) + (triggerBounds?.width ?? 0) - 8,
    );
    const logout = menu.getByRole('button', { name: 'Sign out', exact: true });
    await expectReachableAfterScroll(page, logout);
    await trigger.tap();

    await expect(trigger).toHaveText('');
    const triggerBox = await trigger.boundingBox();
    expect(triggerBox?.width).toBeGreaterThanOrEqual(44);
    expect(triggerBox?.height).toBeGreaterThanOrEqual(44);
    // The hamburger takes the far right, after sync and the bell.
    expect((triggerBox?.x ?? 0) + (triggerBox?.width ?? 0)).toBeGreaterThanOrEqual(
      viewport.width - 9,
    );
    const notifications = page
      .locator('header.app-header summary[aria-label^="Notifications"]')
      .filter({ visible: true });
    const notificationBounds = await notifications.boundingBox();
    expect((notificationBounds?.x ?? 0) + (notificationBounds?.width ?? 0)).toBeLessThanOrEqual(
      triggerBox?.x ?? 0,
    );
    await expect(
      page.locator('header.app-header button[aria-label^="Switch to "]').filter({ visible: true }),
    ).toHaveCount(0);
    await expectReachableAfterScroll(page, trigger);
    await trigger.tap();

    if (
      viewport.width === 320 ||
      viewport.width === 480 ||
      viewport.width === 640 ||
      (viewport.width === 568 && viewport.height === 320) ||
      (viewport.width === 844 && viewport.height === 390)
    ) {
      await identity.scrollIntoViewIfNeeded();
      await captureReviewScreenshot(page, {
        path: testInfo.outputPath(`compact-menu-${viewport.width}x${viewport.height}.png`),
        animations: 'disabled',
      });
    }
    await trigger.tap();
  }

  await page.setViewportSize({ width: 844, height: 390 });
  await cdp.send('Emulation.setPageScaleFactor', { pageScaleFactor: 1 });
  const compactTrigger = compactNav.locator('summary');
  await compactTrigger.tap();
  const compactMenu = compactNav.locator('ul.dropdown-content');
  for (const scale of [1.25, 1.5]) {
    await cdp.send('Emulation.setPageScaleFactor', { pageScaleFactor: scale });
    await settleViewport(page);
    await expectOverlayInsideVisualViewport(page, compactMenu);
    await expectReachableAfterScroll(
      page,
      compactMenu.getByRole('button', { name: 'Sign out', exact: true }),
    );
    if (scale === 1.5) {
      await captureReviewScreenshot(page, {
        path: testInfo.outputPath('compact-menu-pinch-150.png'),
        animations: 'disabled',
      });
    }
  }
  await cdp.send('Emulation.setPageScaleFactor', { pageScaleFactor: 1 });
  await compactTrigger.tap();

  await page.setViewportSize({ width: 320, height: 568 });
  await compactTrigger.tap();
  for (const scale of [2, 1]) {
    await cdp.send('Emulation.setPageScaleFactor', { pageScaleFactor: scale });
    await settleViewport(page);
    await expect(compactMenu.locator(':scope > li').first()).toContainText(email);
    await expect(compactMenu).not.toContainText(characterName);
    await expectOverlayInsideVisualViewport(page, compactMenu);
    await expectReachableAfterScroll(
      page,
      compactMenu.getByRole('button', { name: 'Sign out', exact: true }),
    );
    await settleViewport(page);
    await captureReviewScreenshot(page, {
      path: testInfo.outputPath(`compact-menu-portrait-scale-${scale}.png`),
      animations: 'disabled',
    });
    if (scale === 2) {
      await compactMenu.getByRole('button', { name: 'Sign out', exact: true }).tap();
      await expect(page).toHaveURL(/\/login$/, { timeout: 15_000 });
      await expect(page.getByRole('button', { name: /^sign in$/i })).toBeVisible();
      await cdp.send('Emulation.setPageScaleFactor', { pageScaleFactor: 1 });
      await page.getByLabel(/email/i).fill(email);
      await page.getByLabel(/^password\b/i).fill(password);
      await page.getByRole('button', { name: /^sign in$/i }).tap();
      await expect(page.getByRole('navigation', { name: 'Primary navigation' })).toBeVisible({
        timeout: 15_000,
      });
      await page.goto(characterUrl);
      await expect(compactTrigger).toBeVisible();
      await compactTrigger.tap();
    }
  }
  await compactTrigger.tap();

  await compactNav.locator('summary').tap();
  const openCompactMenu = compactNav.locator('ul.dropdown-content');
  await expectOverlayInsideVisualViewport(page, openCompactMenu);

  const switchToDark = openCompactMenu.getByRole('button', {
    name: 'Switch to Dark mode',
    exact: true,
  });
  await expect(switchToDark).toContainText('Dark mode');
  await switchToDark.tap();
  await expect(page.locator('html')).toHaveAttribute('data-theme', DEFAULT_DARK_THEME);
  const switchToLight = openCompactMenu.getByRole('button', {
    name: 'Switch to Light mode',
    exact: true,
  });
  await expect(switchToLight).toContainText('Light mode');
  await switchToLight.tap();
  await expect(page.locator('html')).toHaveAttribute('data-theme', DEFAULT_LIGHT_THEME);

  const about = openCompactMenu.getByRole('link', { name: 'About', exact: true });
  await expectReachableAfterScroll(page, about);
  await about.tap();
  await expect(page).toHaveURL(/\/about$/);
  await expect(page.getByRole('heading', { name: 'Sunbolt', exact: true })).toBeVisible();
  await page.goBack();
  await expect(page).toHaveURL(characterUrl);
  await expect(compactNav.locator('summary')).toBeVisible();

  await page.goto('/');
  const accountViewports = [
    { width: 320, height: 568 },
    { width: 390, height: 844 },
    { width: 568, height: 320 },
    { width: 667, height: 375 },
    { width: 844, height: 390 },
    { width: 1279, height: 768 },
    { width: 1280, height: 768 },
    { width: 1281, height: 768 },
  ];
  const userMenuTrigger = page.locator('header.app-header summary[aria-label="Open user menu"]');

  for (const viewport of accountViewports) {
    await page.setViewportSize(viewport);
    await cdp.send('Emulation.setPageScaleFactor', { pageScaleFactor: 1 });
    await settleViewport(page);
    await userMenuTrigger.tap();
    const accountMenu = page.locator(
      'details.dropdown[open]:has(> summary[aria-label="Open user menu"]) ul.dropdown-content',
    );
    await expect(accountMenu).toContainText(email);
    await expectOverlayInsideVisualViewport(page, accountMenu);
    await expectReachableAfterScroll(page, accountMenu.getByRole('button', { name: 'Sign out' }));
    await userMenuTrigger.tap();
  }

  await page.setViewportSize({ width: 844, height: 390 });
  await cdp.send('Emulation.setPageScaleFactor', { pageScaleFactor: 1 });
  await userMenuTrigger.tap();
  const accountMenu = page.locator(
    'details.dropdown[open]:has(> summary[aria-label="Open user menu"]) ul.dropdown-content',
  );
  for (const scale of [1.25, 1.5]) {
    await cdp.send('Emulation.setPageScaleFactor', { pageScaleFactor: scale });
    await settleViewport(page);
    await expect(accountMenu).toContainText(email);
    await expectOverlayInsideVisualViewport(page, accountMenu);
    await expectReachableAfterScroll(page, accountMenu.getByRole('button', { name: 'Sign out' }));
    if (scale === 1.5) {
      await captureReviewScreenshot(page, {
        path: testInfo.outputPath('account-menu-pinch-150.png'),
        animations: 'disabled',
      });
    }
  }

  await cdp.send('Emulation.setPageScaleFactor', { pageScaleFactor: 1 });
  await page.setViewportSize({ width: 320, height: 568 });
  for (const scale of [2, 1, 2]) {
    await cdp.send('Emulation.setPageScaleFactor', { pageScaleFactor: scale });
    await settleViewport(page);
    await expect(accountMenu).toContainText(email);
    await expectOverlayInsideVisualViewport(page, accountMenu);
    await expectReachableAfterScroll(page, accountMenu.getByRole('button', { name: 'Sign out' }));
    await captureReviewScreenshot(page, {
      path: testInfo.outputPath(`account-menu-portrait-scale-${scale}.png`),
      animations: 'disabled',
    });
  }
  await accountMenu.getByRole('button', { name: 'Sign out' }).tap();
  await expect(page).toHaveURL(/\/login$/, { timeout: 15_000 });
  await expect(page.getByRole('button', { name: /^sign in$/i })).toBeVisible();
  await cdp.detach();
});
