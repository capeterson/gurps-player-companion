import { expect } from '@playwright/test';
import { parse, stringify } from 'yaml';
import { test } from './authenticated-fixture';
import {
  addEntry,
  chooseAction,
  editEntry,
  line,
  nameField,
  saveEntry,
  writeRule,
} from './library-editor';
import { captureReviewScreenshot } from './review-artifacts';

async function create<T>(page: import('@playwright/test').Page, path: string, body: object) {
  const accessToken = await page.evaluate(
    () => JSON.parse(localStorage.getItem('gpc.tokenPair.v1') ?? '{}').accessToken as string,
  );
  const response = await page.request.post(`/api/v1${path}`, {
    data: body,
    headers: { Authorization: `Bearer ${accessToken}` },
  });
  expect(response.ok(), `${path}: ${response.status()} ${await response.text()}`).toBeTruthy();
  return response.json() as Promise<T>;
}

async function expectInsideViewport(
  locator: import('@playwright/test').Locator,
  width: number,
  height: number,
) {
  // visualViewport and the dialog positioning update asynchronously on resize.
  await expect
    .poll(async () => {
      const box = await locator.boundingBox();
      return (
        box !== null &&
        box.x >= 0 &&
        box.y >= 0 &&
        box.x + box.width <= width &&
        box.y + box.height <= height
      );
    })
    .toBe(true);
  const box = await locator.boundingBox();
  if (box === null) throw new Error('visible control should have a box');
  expect(box.x).toBeGreaterThanOrEqual(0);
  expect(box.y).toBeGreaterThanOrEqual(0);
  expect(box.x + box.width).toBeLessThanOrEqual(width);
  expect(box.y + box.height).toBeLessThanOrEqual(height);
}

test('printed and YAML editing, import review and armor stay usable at responsive widths', async ({
  page,
}, testInfo) => {
  test.setTimeout(90_000);
  await page.setViewportSize({ width: 1440, height: 1000 });
  const campaign = await create<{ id: string; experimentalActiveEffects?: boolean }>(
    page,
    '/campaigns',
    { name: 'Library UI parity QA', experimentalActiveEffects: false },
  );
  expect(campaign.experimentalActiveEffects ?? false).toBe(false);
  const source = await create<{ id: string }>(page, `/campaigns/${campaign.id}/library/sources`, {
    name: 'Synthetic Visual Rules',
    abbreviation: 'SVR',
    edition: 'Synthetic edition',
    priority: 1,
  });
  await create<{ id: string }>(page, `/campaigns/${campaign.id}/library/traits`, {
    name: 'Night Vision',
    kind: 'advantage',
    basePoints: 2,
    sourceId: source.id,
    tags: ['night vision'],
  });

  await page.goto(`/campaigns/${campaign.id}/library?section=traits`);
  await expect(page.getByRole('button', { name: /^Active Effects/ })).toBeVisible();
  const row = page.getByRole('button', { name: 'Night Vision', exact: true });
  await expect(row).toBeVisible({ timeout: 20_000 });
  const entry = await editEntry(page, 'Night Vision');
  await chooseAction(entry, 'More for Night Vision', 'Edit as YAML');
  const raw = entry.getByRole('textbox', { name: 'Entry as YAML' });
  const rawOriginal = parse(await raw.inputValue()) as Record<string, unknown>;
  expect(rawOriginal).toMatchObject({ name: 'Night Vision', tags: ['night vision'] });
  for (const transportField of ['id', 'campaignId', 'revision', 'createdAt', 'updatedAt']) {
    expect(rawOriginal).not.toHaveProperty(transportField);
  }
  rawOriginal.name = 'Night Vision: Deep Sight';
  rawOriginal.tags = ['night vision, low light', 'observation'];
  await raw.fill(stringify(rawOriginal));
  await entry.getByRole('button', { name: 'Edit as lines', exact: true }).click();
  const name = nameField(entry);
  await expect(name).toHaveValue('Night Vision: Deep Sight');
  await name.fill('Night Vision: Deep Sight (revised)');
  await chooseAction(entry, 'More for Night Vision: Deep Sight (revised)', 'Edit as YAML');
  const rawRoundTrip = parse(await raw.inputValue()) as Record<string, unknown>;
  expect(rawRoundTrip).toMatchObject({
    name: 'Night Vision: Deep Sight (revised)',
    tags: ['night vision, low light', 'observation'],
  });

  for (const width of [390, 639, 640, 641, 1440]) {
    await page.setViewportSize({ width, height: 1000 });
    await expect(name).toHaveValue('Night Vision: Deep Sight (revised)');
    await name.scrollIntoViewIfNeeded();
    await expectInsideViewport(name, width, 1000);
    await raw.scrollIntoViewIfNeeded();
    await expectInsideViewport(raw, width, 1000);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
      width,
    );
    if (width === 390 || width === 640 || width === 1440) {
      await captureReviewScreenshot(page, {
        path: testInfo.outputPath(`library-editor-${width}.png`),
        animations: 'disabled',
      });
    }
  }
  await page.getByRole('button', { name: 'Save changes' }).click();
  await expect(
    page.getByRole('button', { name: 'Night Vision: Deep Sight (revised)', exact: true }),
  ).toBeVisible();

  // Package forms are gone; file import still has its scoped replacement review.
  await page.goto(`/campaigns/${campaign.id}/library-transfer`);
  await page.getByLabel('YAML file').setInputFiles({
    name: `${'long-import-name-'.repeat(8)}.yaml`,
    mimeType: 'text/yaml',
    buffer: Buffer.from(
      'version: 14\nlibrary:\n  sources:\n    - key: synthetic-visual-rules\n      name: Synthetic Visual Rules\n      abbreviation: SVR\n      edition: Synthetic edition\n  traits: []\n',
    ),
  });
  const importSection = page
    .locator('section')
    .filter({ has: page.getByRole('heading', { name: 'Import YAML' }) });
  await importSection.getByRole('checkbox', { name: 'SVR: Synthetic Visual Rules' }).check();
  await importSection.locator('select').selectOption('replace');
  await page.getByRole('button', { name: 'Review import' }).click();
  const replacement = page.getByRole('dialog', { name: /^Import long-import-name/ });
  await expect(replacement).toBeVisible();
  await expect(replacement).toContainText('Other sourcebooks remain unchanged.');
  await expect(replacement).toContainText('Traits: 0 in file · 1 to remove');
  for (const theme of ['daybreak-lens', 'corona-obsidian']) {
    await page.evaluate(
      (value) => document.documentElement.setAttribute('data-theme', value),
      theme,
    );
    for (const [width, height] of [
      [390, 844],
      [640, 360],
      [1440, 900],
    ]) {
      await page.setViewportSize({ width, height });
      const box = replacement.locator('.modal-box');
      await expectInsideViewport(box, width, height);
      await captureReviewScreenshot(page, {
        path: testInfo.outputPath(`library-replace-${theme}-${width}x${height}.png`),
        animations: 'disabled',
      });
      const action = replacement.getByRole('button', { name: 'Replace selected scope' });
      await action.scrollIntoViewIfNeeded();
      await expectInsideViewport(action, width, height);
      await action.focus();
      await expect(action).toBeFocused();
    }
  }
  await page.route('**/api/v1/campaigns/*/library/import', (route) =>
    route.fulfill({
      status: 409,
      contentType: 'application/json',
      body: JSON.stringify({
        error: `Conflict: ${'representative-long-conflict-detail-'.repeat(8)}`,
      }),
    }),
  );
  await replacement.getByRole('button', { name: 'Replace selected scope' }).click();
  await expect(replacement.getByRole('alert')).toContainText('Conflict:');
  await replacement.getByRole('alert').scrollIntoViewIfNeeded();
  await captureReviewScreenshot(page, {
    path: testInfo.outputPath('library-replace-conflict.png'),
    animations: 'disabled',
  });
  await replacement.getByRole('button', { name: 'Cancel' }).click();
  await page.unroute('**/api/v1/campaigns/*/library/import');
  await page.setViewportSize({ width: 1440, height: 1000 });

  await page.goto(`/campaigns/${campaign.id}/library?section=items`);
  const item = await addEntry(page, 'item');
  await nameField(item).fill('Responsive weapon and calculation probe');
  const weight = line(item, 'Weight');
  await weight.fill('');
  await weight.pressSequentially('1.5 lb');
  await expect(weight).toHaveValue('1.5 lb');
  await line(item, 'Cost').fill('$12');
  await writeRule(item, 'DR: 3, 0 against crushing');
  await writeRule(item, 'Covers: torso');
  const coverage = item.getByRole('group', { name: 'Armor coverage' });
  const torso = coverage.getByRole('button', { name: 'Torso', exact: true });
  await expect(torso).toHaveAttribute('aria-pressed', 'true');
  await expect(coverage.getByRole('button', { name: 'Vitals, covered by torso' })).toHaveAttribute(
    'aria-pressed',
    'false',
  );
  await coverage.getByRole('button', { name: 'Right Arm' }).press('Enter');
  await item.getByRole('radio', { name: 'Back only' }).check();
  await expect(line(item, 'Covers')).toHaveValue('torso and right arm, back only');
  // The shared map switches layouts at 360px of available space.
  await page.setViewportSize({ width: 390, height: 1000 });
  const map = coverage;
  const edge = 390 - (await map.evaluate((element) => element.clientWidth)) + 360;
  for (const width of [320, 390, edge - 1, edge, edge + 1, 639, 640, 641, 1440]) {
    await page.setViewportSize({ width, height: 1000 });
    await coverage.scrollIntoViewIfNeeded();
    await expect(coverage.getByRole('button', { name: 'Right Arm' })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    await expect(item.getByRole('radio', { name: 'Back only' })).toBeChecked();
    const callouts = map.getByRole('button');
    await expect(callouts).toHaveCount(15);
    const boxes = await callouts.evaluateAll((elements) =>
      elements.map((element) => element.getBoundingClientRect().toJSON()),
    );
    for (const [index, box] of boxes.entries()) {
      expect(box.width).toBeGreaterThan(0);
      expect(box.height).toBeGreaterThan(0);
      expect(box.left).toBeGreaterThanOrEqual(0);
      expect(box.right).toBeLessThanOrEqual(width);
      for (const other of boxes.slice(index + 1)) {
        expect(
          box.right <= other.left ||
            other.right <= box.left ||
            box.bottom <= other.top ||
            other.bottom <= box.top,
        ).toBe(true);
      }
    }
    if (width === 320 || Math.abs(width - edge) <= 1 || width === 640 || width === 1440) {
      await captureReviewScreenshot(page, {
        path: testInfo.outputPath(`library-armor-${width}.png`),
        animations: 'disabled',
      });
    }
  }
  await writeRule(item, 'Shield: Defense Bonus 1, held in the left hand');
  await writeRule(
    item,
    'Attack: Shot: 1d imp, Acc 3, range 100/150, RoF 1, Shots 1(2), ST 11, Bulk -6',
  );
  const attack = line(item, 'Attack');
  const completeAttack = await attack.inputValue();
  await attack.fill(completeAttack.replace('-6', '-'));
  await expect(attack).toBeFocused();
  await expect(attack).toHaveValue(/Bulk -$/);
  await nameField(item).fill('Responsive weapon and calculation probe renamed');
  await expect(attack).toHaveValue(/Bulk -$/);
  await item.getByRole('button', { name: 'Add item', exact: true }).click();
  await expect(item.getByRole('alert')).toContainText('to fix before saving');
  await expect(attack).toHaveValue(/Bulk -$/);
  await attack.fill(completeAttack);
  await page.setViewportSize({ width: 390, height: 1000 });
  await attack.scrollIntoViewIfNeeded();
  await expectInsideViewport(attack, 390, 1000);
  await captureReviewScreenshot(page, {
    path: testInfo.outputPath('library-weapon-negative-numeric-390.png'),
    animations: 'disabled',
  });
  await saveEntry(item, 'Add item');
  await expect(
    page.getByRole('button', {
      name: 'Responsive weapon and calculation probe renamed',
      exact: true,
    }),
  ).toBeVisible();
  await expect
    .poll(async () => {
      const library = await page.evaluate(async (campaignId) => {
        const token = JSON.parse(localStorage.getItem('gpc.tokenPair.v1') ?? '{}').accessToken;
        const response = await fetch(`/api/v1/campaigns/${campaignId}/library`, {
          headers: { Authorization: `Bearer ${token}` },
        });
        return response.json();
      }, campaign.id);
      return library.items.find(
        (item: { name: string }) => item.name === 'Responsive weapon and calculation probe renamed',
      );
    })
    .toMatchObject({
      cost: 12,
      weightLbs: 1.5,
      weaponData: {
        db: 1,
        wieldedSide: 'left',
        modes: [{ name: 'Shot', stRequired: 11, ranged: { bulk: -6 } }],
      },
      armor: {
        locations: ['torso', 'arm_right'],
        drCrushing: 0,
        frontOnly: false,
        backOnly: true,
      },
    });
});
