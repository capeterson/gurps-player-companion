import { type Page, expect, test } from '@playwright/test';
import { captureReviewScreenshot } from './review-artifacts';

const suffix = () => `${Date.now()}-${Math.random().toString(36).slice(2)}`;

async function register(page: Page) {
  await page.goto('/register');
  await page.getByLabel(/email/i).fill(`campaign-workspace-responsive-${suffix()}@example.com`);
  await page.getByLabel(/display name/i).fill('Campaign Workspace Responsive QA');
  await page.getByLabel(/^password\b/i).fill('CorrectHorseBatteryStaple1');
  await page.getByRole('button', { name: /create account/i }).click();
  await expect(page.getByRole('navigation', { name: 'Primary navigation' })).toBeVisible({
    timeout: 15_000,
  });
}

async function createCampaign(page: Page) {
  const accessToken = await page.evaluate(
    () => JSON.parse(localStorage.getItem('gpc.tokenPair.v1') ?? '{}').accessToken as string,
  );
  const response = await page.request.post('/api/v1/campaigns', {
    data: {
      name: 'Responsive campaign workspace',
      experimentalTurnTracker: true,
      pointTarget: 250,
    },
    headers: { Authorization: `Bearer ${accessToken}` },
  });
  expect(response.ok(), await response.text()).toBeTruthy();
  return (await response.json()) as { id: string };
}

const VIEWPORTS = [
  { width: 320, height: 568 },
  { width: 375, height: 667 },
  { width: 390, height: 844 },
  { width: 568, height: 320 },
  { width: 639, height: 800 },
  { width: 640, height: 800 },
  { width: 641, height: 800 },
  { width: 767, height: 900 },
  { width: 768, height: 1024 },
  { width: 769, height: 900 },
  { width: 1023, height: 768 },
  { width: 1024, height: 768 },
  { width: 1025, height: 768 },
  { width: 1280, height: 800 },
];

async function settleDialogViewport(
  dialog: import('@playwright/test').Locator,
  modalBox: import('@playwright/test').Locator,
  viewport: { width: number; height: number },
) {
  await expect
    .poll(() =>
      dialog.evaluate((element) => element.style.getPropertyValue('--dialog-viewport-height')),
    )
    .toBe(`${viewport.height}px`);
  await expect
    .poll(() =>
      dialog.evaluate((element) => element.style.getPropertyValue('--dialog-viewport-width')),
    )
    .toBe(`${viewport.width}px`);
  await expect
    .poll(() =>
      modalBox.evaluate((element) => {
        const rect = element.getBoundingClientRect();
        const style = getComputedStyle(element);
        return (
          Math.abs(rect.width - Number.parseFloat(style.width)) < 1 &&
          Math.abs(rect.height - Number.parseFloat(style.height)) < 1
        );
      }),
    )
    .toBe(true);
}

test('mixed campaign settings keep their draft and save controls reachable', async ({
  page,
}, testInfo) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  await register(page);
  const campaign = await createCampaign(page);
  await page.goto(`/campaigns/${campaign.id}`);
  const settings = page.getByRole('dialog', { name: 'Responsive campaign workspace' });
  const openSettings = () => page.getByRole('button', { name: 'Settings', exact: true }).click();
  const openRules = async () => {
    await settings.getByRole('button', { name: 'Rules', exact: true }).click();
    await settings.getByText('Revised maneuvers', { exact: true }).click();
  };
  const pointTarget = settings.getByRole('textbox', { name: 'Point target' });
  await openSettings();
  await expect(pointTarget).toHaveValue('250');
  await pointTarget.fill('275');
  await openRules();
  const options = settings.getByRole('group', { name: 'Combat options' });
  const source = options.getByRole('combobox', { name: 'Defensive Attack' });
  await source.selectOption('martial_arts');
  await expect(settings.getByText('Unsaved changes')).toBeVisible();
  await settings.getByRole('button', { name: 'Close settings', exact: true }).click();
  await expect(settings).toBeHidden();
  await openSettings();
  await expect(pointTarget).toHaveValue('275');
  await openRules();
  await expect(source).toHaveValue('martial_arts');

  const modal = settings.locator('.modal-box');
  const body = settings.locator('.campaign-settings-dialog__body');
  const save = settings.getByRole('button', { name: 'Save', exact: true });
  for (const viewport of [
    { width: 320, height: 568 },
    { width: 568, height: 320 },
    { width: 568, height: 499 },
    { width: 568, height: 500 },
    { width: 568, height: 501 },
    { width: 1280, height: 900 },
  ]) {
    await page.setViewportSize(viewport);
    await settleDialogViewport(settings, modal, viewport);
    await source.scrollIntoViewIfNeeded();
    await source.focus();
    await expect(source).toBeFocused();
    const [frame, scroll, field, footer] = await Promise.all([
      modal.boundingBox(),
      body.boundingBox(),
      source.boundingBox(),
      save.boundingBox(),
    ]);
    if (!frame || !scroll || !field || !footer)
      throw new Error('Combat options layout is not rendered');
    expect(frame.x).toBeGreaterThanOrEqual(0);
    expect(frame.y).toBeGreaterThanOrEqual(0);
    expect(frame.x + frame.width).toBeLessThanOrEqual(viewport.width);
    expect(frame.y + frame.height).toBeLessThanOrEqual(viewport.height);
    expect(field.x).toBeGreaterThanOrEqual(scroll.x);
    expect(field.x + field.width).toBeLessThanOrEqual(scroll.x + scroll.width);
    expect(field.y).toBeGreaterThanOrEqual(scroll.y);
    expect(field.y + field.height).toBeLessThanOrEqual(scroll.y + scroll.height);
    expect(scroll.y + scroll.height).toBeLessThanOrEqual(footer.y);
    await expect(save).toBeInViewport({ ratio: 1 });
    await captureReviewScreenshot(settings, {
      path: testInfo.outputPath(`combat-options-${viewport.width}x${viewport.height}.png`),
      animations: 'disabled',
    });
  }
  await save.click();
  await expect(settings).toBeHidden();
  await expect(
    page.getByLabel('Campaign details').getByText('275 points', { exact: true }),
  ).toBeVisible();
  await page.reload();
  await openSettings();
  await expect(pointTarget).toHaveValue('275');
  await expect(settings.getByText('Unsaved changes')).toHaveCount(0);
  await openRules();
  await expect(source).toHaveValue('martial_arts');
});

test('campaign workspace pages and settings stay within supported form factors', async ({
  page,
}, testInfo) => {
  test.setTimeout(120_000);
  await page.setViewportSize({ width: 1280, height: 900 });
  await register(page);
  const campaign = await createCampaign(page);
  const routes = [
    { path: `/campaigns/${campaign.id}`, heading: 'Characters' },
    { path: `/campaigns/${campaign.id}/log`, heading: 'Adventure Log' },
    { path: `/campaigns/${campaign.id}/library?section=traits`, heading: 'Library' },
    { path: `/campaigns/${campaign.id}/library-transfer`, heading: 'Import & export' },
    { path: `/campaigns/${campaign.id}/encounters`, heading: 'Encounters' },
    { path: `/campaigns/${campaign.id}/gm`, heading: 'GM dashboard' },
    { path: `/campaigns/${campaign.id}/history`, heading: 'History' },
  ];

  for (const route of routes) {
    await page.goto(route.path);
    const heading = page.getByRole('heading', { name: route.heading, exact: true });
    await expect(heading).toBeVisible({ timeout: 20_000 });
    await expect(page.getByRole('navigation', { name: 'Campaign sections' })).toBeVisible();

    for (const viewport of VIEWPORTS) {
      await test.step(`${route.heading} at ${viewport.width}×${viewport.height}`, async () => {
        await page.setViewportSize(viewport);
        await expect(heading).toBeVisible();
        await expect
          .poll(() => page.evaluate(() => document.documentElement.scrollWidth))
          .toBeLessThanOrEqual(viewport.width);

        if ([320, 568, 1280].includes(viewport.width)) {
          await captureReviewScreenshot(page, {
            path: testInfo.outputPath(
              `campaign-${route.heading.toLowerCase().replaceAll(' ', '-')}-${viewport.width}x${viewport.height}.png`,
            ),
            animations: 'disabled',
          });
        }
      });
    }
  }

  // One rules summary: the header badges; no duplicate Overview stat block.
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.goto(`/campaigns/${campaign.id}`);
  const sections = page.getByRole('navigation', { name: 'Campaign sections' });
  const details = page.getByLabel('Campaign details');
  await expect(details.getByText('Owner', { exact: true })).toBeVisible();
  await expect(details.getByText('250 points', { exact: true })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Overview', exact: true })).toHaveCount(0);
  await expect(page.getByText('Point target', { exact: true })).toHaveCount(0);
  await expect(sections.getByRole('link', { name: 'Import & export' })).toHaveCount(0);

  // Library transfer lives inside Library and keeps Library current.
  await sections.getByRole('link', { name: 'Library', exact: true }).click();
  const libraryMenu = page.getByLabel('Library menu', { exact: true });
  const transferAction = page.getByRole('link', { name: 'Import & export', exact: true });
  for (const width of [320, 639, 640, 641, 1280]) {
    await page.setViewportSize({ width, height: 800 });
    await libraryMenu.click();
    await expect(transferAction).toBeVisible();
    const box = await transferAction.boundingBox();
    expect(box).not.toBeNull();
    if (box) {
      expect(box.x).toBeGreaterThanOrEqual(0);
      expect(box.x + box.width).toBeLessThanOrEqual(width + 1);
    }
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
      width,
    );
    await captureReviewScreenshot(page, {
      path: testInfo.outputPath(`campaign-library-transfer-action-${width}.png`),
      animations: 'disabled',
    });
    await page.keyboard.press('Escape');
    await expect(transferAction).toBeHidden();
  }
  await page.setViewportSize({ width: 1280, height: 900 });
  await libraryMenu.click();
  await transferAction.click();
  await expect(page).toHaveURL(new RegExp(`/campaigns/${campaign.id}/library-transfer$`));
  await expect(page.getByRole('heading', { name: 'Import & export', exact: true })).toBeVisible();
  await expect(sections.getByRole('link', { name: 'Library', exact: true })).toHaveAttribute(
    'aria-current',
    'page',
  );

  await page.goto(`/campaigns/${campaign.id}`);
  await page.getByRole('button', { name: 'Settings' }).click();
  const dialog = page.getByRole('dialog', { name: 'Responsive campaign workspace' });
  const modalBox = dialog.locator('.modal-box');
  const dialogBody = dialog.locator('.modal-box > div.min-h-0');
  await expect(dialog).toBeVisible();

  for (const viewport of VIEWPORTS) {
    await test.step(`campaign settings at ${viewport.width}×${viewport.height}`, async () => {
      await page.setViewportSize(viewport);
      await settleDialogViewport(dialog, modalBox, viewport);
      const box = await modalBox.boundingBox();
      expect(box).not.toBeNull();
      if (!box) return;
      expect(box.x).toBeGreaterThanOrEqual(0);
      expect(box.y).toBeGreaterThanOrEqual(0);
      expect(box.x + box.width).toBeLessThanOrEqual(viewport.width);
      expect(box.y + box.height).toBeLessThanOrEqual(viewport.height);
      await expect(dialog.getByRole('navigation', { name: 'Settings sections' })).toBeVisible();
      const cancel = dialog.getByRole('button', { name: 'Cancel', exact: true });
      const save = dialog.getByRole('button', { name: 'Save', exact: true });
      await expect(cancel).toBeVisible();
      await expect(save).toBeVisible();
      for (const action of [cancel, save]) {
        const actionBox = await action.boundingBox();
        expect(actionBox).not.toBeNull();
        if (!actionBox) return;
        expect(actionBox.y).toBeGreaterThanOrEqual(0);
        expect(actionBox.y + actionBox.height).toBeLessThanOrEqual(viewport.height);
      }
      if (viewport.height <= 768) {
        const bodyScroll = await dialogBody.evaluate((element) => ({
          clientHeight: element.clientHeight,
          scrollHeight: element.scrollHeight,
        }));
        expect(bodyScroll.scrollHeight).toBeGreaterThan(bodyScroll.clientHeight);
      }

      if ([320, 568, 768, 1023, 1024, 1025, 1280].includes(viewport.width)) {
        await captureReviewScreenshot(page, {
          path: testInfo.outputPath(`campaign-settings-${viewport.width}x${viewport.height}.png`),
          animations: 'disabled',
        });
      }
    });
  }

  await dialog.getByRole('button', { name: 'Rules', exact: true }).click();
  await expect(dialog.getByLabel('House rule set')).toBeVisible();
  await dialog.getByLabel('House rule set').selectOption('custom');
  await dialog.locator('summary', { hasText: 'General' }).click();
  const limitationCap = dialog.getByRole('textbox', { name: 'Limitation cap' });
  const layeringLimits = dialog.getByRole('checkbox', { name: /Enforce armor layering limits/ });
  const layeringDx = dialog.getByRole('checkbox', { name: /Layered armor reduces DX/ });
  for (const viewport of [
    { width: 320, height: 640 },
    { width: 767, height: 900 },
    { width: 768, height: 900 },
    { width: 769, height: 900 },
    { width: 1280, height: 800 },
  ]) {
    await test.step(`house-rule controls at ${viewport.width}×${viewport.height}`, async () => {
      await page.setViewportSize(viewport);
      await settleDialogViewport(dialog, modalBox, viewport);
      const dialogBox = await modalBox.boundingBox();
      expect(dialogBox).not.toBeNull();
      if (!dialogBox) return;
      for (const control of [layeringLimits, layeringDx, limitationCap]) {
        await control.scrollIntoViewIfNeeded();
        await expect(control).toBeVisible();
        const box = await control.boundingBox();
        expect(box).not.toBeNull();
        if (!box) return;
        expect(box.x).toBeGreaterThanOrEqual(dialogBox.x);
        expect(box.x + box.width).toBeLessThanOrEqual(dialogBox.x + dialogBox.width);
      }
      await expect(layeringLimits).toBeChecked();
      await expect(layeringDx).toBeChecked();
      await expect(limitationCap).toHaveValue('80');
      const unit = limitationCap.locator('xpath=following-sibling::*[1]');
      await expect(unit).toHaveText('%');
      const unitBox = await unit.boundingBox();
      expect(unitBox).not.toBeNull();
      if (!unitBox) return;
      expect(unitBox.x + unitBox.width).toBeLessThanOrEqual(dialogBox.x + dialogBox.width);
      await expect(dialog.getByText(/The published rule is 80% \(B110\)/)).toBeVisible();
      if ([320, 768, 1280].includes(viewport.width)) {
        await captureReviewScreenshot(page, {
          path: testInfo.outputPath(
            `campaign-house-rules-${viewport.width}x${viewport.height}.png`,
          ),
          animations: 'disabled',
        });
      }
    });
  }
  await dialog.getByRole('button', { name: 'Members', exact: true }).click();
  await expect(dialog.getByRole('button', { name: 'Invite', exact: true })).toBeVisible();
  await dialog.getByRole('button', { name: 'Cancel', exact: true }).click();
  await expect(dialog).toBeHidden();
});
