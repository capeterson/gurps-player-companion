import { type Locator, type Page, expect, test } from '@playwright/test';
import { selectCharacterSection } from './character-navigation';
import { ensureThemeMode } from './header-theme';
import { captureReviewScreenshot } from './review-artifacts';

async function create(page: Page, path: string, data: object) {
  const token = await page.evaluate(
    () => JSON.parse(localStorage.getItem('gpc.tokenPair.v1') ?? '{}').accessToken as string,
  );
  const response = await page.request.post(`/api/v1${path}`, {
    data,
    headers: { Authorization: `Bearer ${token}` },
  });
  expect(response.ok(), await response.text()).toBeTruthy();
  return response.json();
}

async function expectTargetLayout(sheet: Locator, width: number) {
  const panel = sheet.locator('.card');
  const map = sheet.getByRole('region', { name: 'Hit location', exact: true });
  const range = sheet.getByRole('region', { name: 'Range' });
  await expect(panel).toBeInViewport({ ratio: 0.99 });
  const [mapBox, rangeBox] = await Promise.all([map.boundingBox(), range.boundingBox()]);
  if (!mapBox || !rangeBox) throw new Error('Missing range or hit location controls');
  if (width >= 768) {
    expect(mapBox.x).toBeGreaterThanOrEqual(rangeBox.x + rangeBox.width);
    expect(mapBox.y).toBeLessThan(rangeBox.y + rangeBox.height);
  } else {
    expect(mapBox.y).toBeGreaterThanOrEqual(rangeBox.y + rangeBox.height);
  }

  const callouts = map.getByRole('button');
  await expect(callouts).toHaveCount(15);
  const collisions = await callouts.evaluateAll((buttons) => {
    const boxes = buttons.map((button) => button.getBoundingClientRect());
    const errors: string[] = [];
    for (const [i, a] of boxes.entries()) {
      if (!a.width || !a.height || a.left < 0 || a.right > window.innerWidth) {
        errors.push(`Out of bounds: ${buttons[i]?.textContent}`);
      }
      for (let j = 0; j < i; j++) {
        const b = boxes[j];
        if (b && a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom) {
          errors.push(`${buttons[i]?.textContent} overlaps ${buttons[j]?.textContent}`);
        }
      }
    }
    return errors;
  });
  expect(collisions).toEqual([]);
}

test('ranged attack sheet combines Aim, bounded range, body map and a reachable Roll action', async ({
  page,
}, testInfo) => {
  test.setTimeout(60_000);
  await page.goto('/register');
  await page.getByLabel(/email/i).fill(`roll-range-${Date.now()}@example.com`);
  await page.getByLabel(/display name/i).fill('Roll sheet player');
  await page.getByLabel(/^password\b/i).fill('CorrectHorseBatteryStaple1');
  await page.getByRole('button', { name: /create account/i }).click();
  await expect(page).toHaveURL(/(\/|\/characters)$/, { timeout: 15_000 });

  const character = await create(page, '/characters', { name: 'Range tester', dx: 12 });
  await create(page, `/characters/${character.id}/skills`, {
    name: 'Pistol',
    attribute: 'DX',
    difficulty: 'E',
    points: 12,
  });
  await create(page, `/characters/${character.id}/inventory`, {
    name: 'Target pistol',
    equipped: true,
    weaponData: {
      skill: 'Pistol',
      damage: '2d pi',
      ranged: {
        acc: 3,
        range: { kind: 'fixed', halfDamageYards: 100, maxYards: 150 },
        rof: '1',
        shots: '9+1(3)',
        bulk: -4,
        recoil: 2,
      },
    },
  });
  await page.goto(`/characters/${character.id}`);
  await selectCharacterSection(page, 'Combat');

  const trigger = page.getByRole('button', { name: /Pistol \d+/ });
  const base = Number(await trigger.getByText(/^\d+$/).innerText());
  const sheet = page.getByRole('dialog', { name: 'Roll Pistol' });
  const roll = sheet.getByRole('button', { name: /Roll vs -?\d+/ });
  const skull = sheet.getByRole('button', { name: 'Skull -7' });
  const torso = sheet.getByRole('button', { name: 'Torso +0' });
  const distance = sheet.getByRole('spinbutton', { name: 'Distance', exact: true });
  const capture = (name: string) =>
    captureReviewScreenshot(page, {
      path: testInfo.outputPath(`roll-sheet-${name}.png`),
      animations: 'disabled',
    });

  // 20px sheet padding per side puts the map's 360px boundary at 400px.
  const widths = [320, 399, 400, 401, 519, 520, 521, 568, 574, 575, 576, 767, 768, 769, 1280];
  for (const width of widths) {
    const height = width === 320 ? 568 : width === 568 ? 320 : 900;
    await test.step(`${width}×${height}`, async () => {
      await page.setViewportSize({ width, height });
      await trigger.click();
      await expect(sheet.getByText('Max 150 yd')).toBeVisible();
      await expect(torso).toHaveAttribute('aria-pressed', 'true');
      await expect(roll).toHaveText(`Roll vs ${base}`);
      await expect(roll).toBeInViewport({ ratio: 0.99 });
      await expect(sheet.getByText(/Base .*Torso \+0/)).toBeInViewport({ ratio: 0.99 });
      await expectTargetLayout(sheet, width);
      await capture(`open-${width}`);

      if (width === 320 || width === 568) {
        await expect(roll).toBeFocused();
        await page.keyboard.press('Enter');
        await expect(sheet.getByText(`vs ${base}`, { exact: true })).toBeVisible();
        const result = sheet.getByText(/^(Success|Failure) · margin/);
        if (height === 320) await result.scrollIntoViewIfNeeded();
        await expect(result).toBeInViewport({ ratio: 0.99 });
        await expect(roll).toBeInViewport({ ratio: 0.99 });
        await capture(`torso-result-${width}`);
      }

      await distance.clear();
      await expect(distance).toHaveValue('');
      await distance.fill('24');
      await expect(sheet.getByText('Over 20 through 30 yd')).toBeVisible();
      await expect(sheet.getByText(/Base .*24 yd -7/)).toBeInViewport({ ratio: 0.99 });
      await sheet.getByRole('button', { name: 'Range penalty -7' }).click();
      const tip = page.getByRole('tooltip').filter({ hasText: 'Speed/Range Table' });
      await expect(tip).toContainText('24 yd uses the 30 yd row (-7)');
      await expect(tip).toBeInViewport({ ratio: 0.99 });
      const box = await tip.boundingBox();
      if (!box) throw new Error('Missing range explanation');
      expect(box.x).toBeGreaterThanOrEqual(0);
      expect(box.y).toBeGreaterThanOrEqual(0);
      expect(box.x + box.width).toBeLessThanOrEqual(width);
      expect(box.y + box.height).toBeLessThanOrEqual(height);
      await capture(`penalty-${width}`);
      await distance.focus();
      await sheet.getByLabel('Next range band').click();
      await expect(distance).toHaveValue('50');
      await sheet.getByLabel('Previous range band').click();
      await expect(distance).toHaveValue('30');
      await sheet.getByRole('button', { name: '3+ sec' }).click();
      await expect(roll).toHaveText(`Roll vs ${base - 2}`);
      if (width === 320 || width === 768) {
        await sheet.getByLabel('Increase modifier').focus();
        await page.keyboard.press('Tab');
        const map = sheet.getByRole('region', { name: 'Hit location', exact: true });
        await expect(map.getByRole('button').first()).toBeFocused();
        await skull.press('Space');
        await expect(skull).toBeFocused();
        await expect(roll).toHaveText(`Roll vs ${base - 9}`);
        await torso.press('Enter');
        await expect(torso).toBeFocused();
        await expect(roll).toHaveText(`Roll vs ${base - 2}`);
      }
      await skull.click();
      await expect(skull).toHaveAttribute('aria-pressed', 'true');
      await expect(torso).toHaveAttribute('aria-pressed', 'false');
      await expect(sheet.getByText(/Base .*Skull -7/)).toBeInViewport({ ratio: 0.99 });
      await expect(roll).toHaveText(`Roll vs ${base - 9}`);
      await expect(roll).toBeInViewport({ ratio: 0.99 });
      await capture(`target-${width}`);

      await distance.fill('151');
      await expect(sheet.getByRole('button', { name: 'Enter a valid distance' })).toBeDisabled();
      await distance.fill('150');
      await expect(sheet.getByText(/Half damage at this distance/)).toBeVisible();
      await expect(roll).toBeEnabled();
      await expect(roll).toHaveText(`Roll vs ${base - 13}`);
      await sheet.getByRole('button', { name: 'Eyes -9' }).click();
      await sheet.getByRole('button', { name: 'None' }).click();
      const blocked = sheet.getByRole('button', {
        name: `Skill ${base - 20} — minimum 3 to attack`,
      });
      await expect(blocked).toBeDisabled();
      await expect(blocked).toBeInViewport({ ratio: 0.99 });
      if (width === 320 || width === 1280) await capture(`blocked-${width}`);
      await page.keyboard.press('Escape');
      await expect(sheet).not.toBeVisible();
      await expect(trigger).toBeFocused();
    });
  }

  await trigger.click();
  await distance.fill('24.5');
  await sheet.getByRole('button', { name: '3+ sec' }).click();
  await sheet.getByLabel('Increase modifier').click();
  await roll.click();
  await distance.fill('45');
  await page.keyboard.press('Escape');
  await trigger.click();
  await expect(distance).toHaveValue('24.5');
  await expect(roll).toHaveText(`Roll vs ${base - 7}`);
  await expect(roll).toBeFocused();
  await page.keyboard.press('Escape');

  await ensureThemeMode(page, 'Dark');
  await page.setViewportSize({ width: 575, height: 900 });
  await page.reload();
  await selectCharacterSection(page, 'Combat');
  await trigger.click();
  await expect(distance).toHaveValue('2');
  await distance.fill('30');
  await sheet.getByRole('button', { name: '3+ sec' }).click();
  await expect(sheet.getByRole('button', { name: '3+ sec' })).toHaveAttribute(
    'aria-pressed',
    'true',
  );
  await capture('open-dark-575');
  await skull.click();
  await expect(roll).toBeInViewport({ ratio: 0.99 });
  await capture('target-dark-575');
  await sheet.getByRole('button', { name: 'Close' }).last().click();

  await page.goto('/settings');
  await page.getByLabel('Light theme').selectOption('daybreak-lens');
  await ensureThemeMode(page, 'Light', 'daybreak-lens');

  const longSkill = 'Pistol with an exceptionally long precision training specialization';
  await create(page, `/characters/${character.id}/skills`, {
    name: longSkill,
    attribute: 'DX',
    difficulty: 'E',
    points: 4,
  });
  await create(page, `/characters/${character.id}/inventory`, {
    name: 'Second target pistol',
    equipped: true,
    weaponData: {
      skill: longSkill,
      damage: '2d pi',
      ranged: { acc: 2, range: { kind: 'fixed', halfDamageYards: 40, maxYards: 80 } },
    },
  });
  await page.setViewportSize({ width: 320, height: 900 });
  await page.goto(`/characters/${character.id}`);
  await selectCharacterSection(page, 'Combat');
  await page.getByRole('button', { name: new RegExp(longSkill) }).click();
  const longSheet = page.getByRole('dialog', { name: `Roll ${longSkill}` });
  await expect(longSheet.getByText('Max 80 yd')).toBeVisible();
  await expectTargetLayout(longSheet, 320);
  await expect(longSheet.getByRole('heading', { name: longSkill })).toBeInViewport({ ratio: 0.99 });
  await expect(longSheet.getByRole('button', { name: /Roll vs/ })).toBeInViewport({ ratio: 0.99 });
  await capture('long-daybreak-320');
  await longSheet.getByRole('button', { name: 'Skull -7' }).click();
  await expect(longSheet.getByRole('button', { name: /Roll vs/ })).toBeInViewport({ ratio: 0.99 });
  await capture('target-daybreak-320');
});
