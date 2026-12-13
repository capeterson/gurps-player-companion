import { type Locator, type Page, expect, test } from '@playwright/test';
import { ensureThemeMode } from './header-theme';
import { captureReviewScreenshot } from './review-artifacts';

const VIEWPORTS = [
  { width: 320, height: 568 },
  { width: 568, height: 320 },
  { width: 375, height: 667 },
  { width: 390, height: 844 },
  { width: 639, height: 800 },
  { width: 640, height: 800 },
  { width: 641, height: 800 },
  { width: 768, height: 1024 },
  { width: 1024, height: 768 },
  { width: 1920, height: 1080 },
];

async function register(page: Page) {
  await page.goto('/register');
  await page.getByLabel(/email/i).fill(`npc-dialog-responsive-${Date.now()}@example.com`);
  await page.getByLabel(/display name/i).fill('NPC dialog responsive QA');
  await page.getByLabel(/^password\b/i).fill('CorrectHorseBatteryStaple1');
  await page.getByRole('button', { name: /create account/i }).click();
  await expect(page.getByRole('navigation')).toBeVisible({ timeout: 15_000 });
}

async function createCampaign(page: Page) {
  const token = await page.evaluate(
    () => JSON.parse(localStorage.getItem('gpc.tokenPair.v1') ?? '{}').accessToken as string,
  );
  const response = await page.request.fetch('/api/v1/campaigns', {
    method: 'POST',
    data: { name: 'Responsive encounter', experimentalTurnTracker: true },
    headers: { Authorization: `Bearer ${token}` },
  });
  expect(response.ok(), await response.text()).toBeTruthy();
  return (await response.json()) as { id: string };
}

async function expectTopmost(target: Locator) {
  await target.scrollIntoViewIfNeeded();
  await expect(target).toBeVisible();
  const hitTarget = await target.evaluate((element) => {
    const box = element.getBoundingClientRect();
    const hit = document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2);
    return hit !== null && (element === hit || element.contains(hit));
  });
  expect(hitTarget).toBe(true);
}

test('one inline NPC draft expands in place and editing stays above the sticky header', async ({
  page,
}, testInfo) => {
  test.setTimeout(90_000);
  await page.setViewportSize({ width: 1280, height: 800 });
  await register(page);
  const campaign = await createCampaign(page);
  await page.goto(`/campaigns/${campaign.id}/encounters`);
  await expect(page.getByRole('heading', { name: 'Encounters' })).toBeVisible();
  await page.getByRole('button', { name: 'New encounter' }).click();
  await expect(page).toHaveURL(/\/campaigns\/[^/]+\/encounters\/[^/]+$/);
  const draft = page.getByRole('form', { name: 'Add NPC' });
  const visibility = draft.getByLabel('Hidden from players');
  const disclosure = draft.getByText('Additional details');
  const add = draft.getByRole('button', { name: 'Add NPC' });
  await draft.getByLabel('NPC name').fill('Responsive NPC');
  await draft.getByLabel('Max HP').fill('27');
  await visibility.check();
  await disclosure.click();
  await draft.getByLabel('Basic Speed').fill('5.75');
  await draft.getByLabel('NPC notes').fill('Guard the north gate');
  await disclosure.click();

  for (const viewport of VIEWPORTS) {
    await page.setViewportSize(viewport);
    for (const expanded of [false, true]) {
      if (expanded) await disclosure.click();
      await expect(visibility).toBeChecked();
      await expect(add).toBeVisible();
      if (expanded) await expect(draft.getByLabel('NPC notes')).toHaveValue('Guard the north gate');
      else await expect(draft.getByLabel('NPC notes')).toBeHidden();
      const bounds = await draft.evaluate((element) => {
        const { left, right } = element.getBoundingClientRect();
        const fields = [...element.querySelectorAll('input,textarea,button,summary')]
          .filter((node) => node.checkVisibility())
          .map((node) => node.getBoundingClientRect());
        return {
          contained: fields.every((box) => box.left >= left - 1 && box.right <= right + 1),
          overlap: fields.some((a, i) =>
            fields
              .slice(i + 1)
              .some(
                (b) => a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top,
              ),
          ),
        };
      });
      expect(bounds).toEqual({ contained: true, overlap: false });
      if ([320, 640, 1024].includes(viewport.width)) {
        await captureReviewScreenshot(page, {
          path: testInfo.outputPath(
            `npc-draft-${viewport.width}-${expanded ? 'open' : 'closed'}.png`,
          ),
          animations: 'disabled',
          fullPage: true,
        });
      }
      if (expanded) await disclosure.click();
    }
  }
  await add.click();
  const npc = page.getByRole('article').filter({ hasText: 'Responsive NPC' });
  await expect(npc).toContainText('HP 27 / 27');
  await expect(visibility).not.toBeChecked();
  await ensureThemeMode(page, 'Dark');
  await npc.getByRole('button', { name: 'Edit', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Edit NPC' });
  const modalBox = dialog.locator('.modal-box');
  const title = dialog.getByRole('heading', { name: 'Edit NPC' });
  const name = dialog.getByRole('textbox', { name: 'NPC name' });
  const basicSpeed = dialog.getByRole('spinbutton', { name: 'Basic Speed' });
  const cancel = dialog.getByRole('button', { name: 'Cancel' });
  await expect(dialog).toBeVisible();
  await expect(name).toHaveValue('Responsive NPC');
  await expect(basicSpeed).toHaveValue('5.75');
  await expect(dialog.getByLabel('Hidden from players')).toBeChecked();
  await expect(dialog.getByLabel('NPC notes')).toHaveValue('Guard the north gate');

  for (const viewport of VIEWPORTS) {
    await test.step(`${viewport.width}×${viewport.height}`, async () => {
      await page.setViewportSize(viewport);
      await expect(dialog).toBeVisible();
      await modalBox.evaluate((element) => {
        element.scrollTop = 0;
      });
      await expect(title).toBeVisible();
      await expect(name).toBeVisible();
      await expect(basicSpeed).toBeVisible();
      await expectTopmost(title);
      await expectTopmost(name);
      await expectTopmost(basicSpeed);
      if ([320, 568, 640, 768, 1024, 1920].includes(viewport.width)) {
        await captureReviewScreenshot(page, {
          path: testInfo.outputPath(`npc-dialog-${viewport.width}x${viewport.height}.png`),
          animations: 'disabled',
        });
      }
      const box = await modalBox.boundingBox();
      expect(box).not.toBeNull();
      if (!box) return;
      expect(box.x).toBeGreaterThanOrEqual(0);
      expect(box.y).toBeGreaterThanOrEqual(0);
      expect(box.x + box.width).toBeLessThanOrEqual(viewport.width);
      expect(box.y + box.height).toBeLessThanOrEqual(viewport.height);
      await expect
        .poll(() => page.evaluate(() => document.documentElement.scrollWidth))
        .toBeLessThanOrEqual(viewport.width);

      await cancel.scrollIntoViewIfNeeded();
      await expect(cancel).toBeVisible();
      await expectTopmost(cancel);
      await expect
        .poll(
          async () => {
            const cancelBox = await cancel.boundingBox();
            return (
              cancelBox !== null &&
              cancelBox.x >= 0 &&
              cancelBox.y >= 0 &&
              cancelBox.x + cancelBox.width <= viewport.width &&
              cancelBox.y + cancelBox.height <= viewport.height
            );
          },
          { message: `Cancel remains fully reachable at ${viewport.width}×${viewport.height}` },
        )
        .toBe(true);
    });
  }

  await page.setViewportSize({ width: 320, height: 568 });
  await page.keyboard.press('Escape');
  await expect(dialog).toBeHidden();
  await npc.getByRole('button', { name: 'Edit', exact: true }).click();
  await expect(title).toBeVisible();
  await cancel.click();
  await expect(dialog).toBeHidden();
});
