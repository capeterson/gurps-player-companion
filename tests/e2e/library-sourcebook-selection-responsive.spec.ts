import { readFile } from 'node:fs/promises';
import { expect, test } from '@playwright/test';
import {
  addEntry,
  editEntry,
  entryRow,
  expectInViewport,
  line,
  nameField,
  saveEntry,
} from './library-editor';
import { captureReviewScreenshot } from './review-artifacts';

const viewports = [
  { width: 320, height: 568 },
  { width: 375, height: 667 },
  { width: 390, height: 844 },
  { width: 568, height: 320 },
  { width: 639, height: 800 },
  { width: 640, height: 800 },
  { width: 641, height: 800 },
  { width: 768, height: 1024 },
  { width: 1023, height: 768 },
  { width: 1024, height: 768 },
  { width: 1025, height: 768 },
  { width: 1280, height: 800 },
];

test('long sourcebook names wrap and remain selectable for export', async ({ page }, testInfo) => {
  test.setTimeout(90_000);
  const sourceName = 'A'.repeat(160);
  const sourceKey = 'qa-responsive-long-source';
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.goto('/register');
  await page.getByLabel(/email/i).fill(`library-source-selection-${Date.now()}@example.com`);
  await page.getByLabel(/display name/i).fill('Source Selection QA');
  await page.getByLabel(/^password\b/i).fill('CorrectHorseBatteryStaple1');
  await page.getByRole('button', { name: /create account/i }).click();
  await expect(page.getByRole('navigation')).toBeVisible({ timeout: 15_000 });

  const token = await page.evaluate(
    () => JSON.parse(localStorage.getItem('gpc.tokenPair.v1') ?? '{}').accessToken as string,
  );
  const campaignResponse = await page.request.post('/api/v1/campaigns', {
    data: { name: 'Source selection responsive QA' },
    headers: { Authorization: `Bearer ${token}` },
  });
  expect(campaignResponse.status(), await campaignResponse.text()).toBe(201);
  const { id: campaignId } = (await campaignResponse.json()) as { id: string };
  const yaml = JSON.stringify({
    version: 14,
    library: {
      sources: [{ name: sourceName, key: sourceKey, abbreviation: 'LONGBOOK', priority: 10 }],
      traits: [],
      skills: [],
      items: [],
    },
  });
  const importResponse = await page.request.post(`/api/v1/campaigns/${campaignId}/library/import`, {
    data: { yaml, mode: 'merge' },
    headers: { Authorization: `Bearer ${token}` },
  });
  expect(importResponse.ok(), await importResponse.text()).toBeTruthy();

  await page.goto(`/campaigns/${campaignId}/library-transfer`);
  const sourceChoice = page.getByRole('checkbox', {
    name: `LONGBOOK: ${sourceName}`,
    exact: true,
  });
  await expect(sourceChoice).toBeVisible({ timeout: 30_000 });
  const sourceLabel = sourceChoice.locator('xpath=..');
  const sourceText = sourceLabel.locator('span');

  for (const viewport of viewports) {
    await page.setViewportSize(viewport);
    await expect(sourceChoice).toBeVisible();
    await expect(sourceChoice).not.toBeChecked();
    await expect(page.getByRole('button', { name: 'Export YAML' })).toBeVisible();
    const [labelBox, textWidth, pageWidth] = await Promise.all([
      sourceLabel.boundingBox(),
      sourceText.evaluate((element) => ({
        scroll: element.scrollWidth,
        client: element.clientWidth,
      })),
      page.evaluate(() => document.documentElement.scrollWidth),
    ]);
    if (!labelBox) throw new Error('Sourcebook choice has no visible bounding box');
    expect(labelBox.x).toBeGreaterThanOrEqual(0);
    expect(labelBox.x + labelBox.width).toBeLessThanOrEqual(viewport.width);
    expect(textWidth.scroll).toBeLessThanOrEqual(textWidth.client);
    expect(pageWidth).toBeLessThanOrEqual(viewport.width);
    if (viewport.width === 320) {
      expect(labelBox.height).toBeGreaterThan(20);
      await captureReviewScreenshot(page, {
        path: testInfo.outputPath('sourcebook-selection-320x568.png'),
        animations: 'disabled',
        fullPage: true,
      });
    }
  }

  await sourceChoice.check();
  await expect(sourceChoice).toBeChecked();
  const downloadPromise = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Export YAML' }).click();
  const download = await downloadPromise;
  const exportPath = testInfo.outputPath('sourcebook-package.yaml');
  await download.saveAs(exportPath);
  const exported = await readFile(exportPath, 'utf8');
  expect(exported).toContain(sourceName);
  expect(exported).toContain('sourceKeys:');
  expect(exported).toContain('key:');
  expect(exported).not.toContain('sourceId:');
  expect(exported).toContain('kind: sources');

  // A long title must not push the entry header's actions or menu off screen.
  await page.goto(`/campaigns/${campaignId}/library?section=sources`);
  for (const viewport of viewports) {
    await page.setViewportSize(viewport);
    await entryRow(page, sourceName).click();
    const sourceEntry = page.getByRole('article', { name: sourceName, exact: true });
    const trigger = sourceEntry.locator(`summary[aria-label="More for ${sourceName}"]`);
    await trigger.scrollIntoViewIfNeeded();
    await trigger.click();
    await expectInViewport(page, trigger.locator('..').getByRole('list'));
    await captureReviewScreenshot(page, {
      path: testInfo.outputPath(`sourcebook-menu-${viewport.width}x${viewport.height}.png`),
      animations: 'disabled',
    });
    await page.keyboard.press('Escape');
    if (viewport.width < 1024) {
      await sourceEntry.getByRole('button', { name: 'Sources', exact: true }).click();
    }
  }

  // A sourcebook's UUID stays stable when its descriptive metadata changes.
  const newSource = await addEntry(page, 'sourcebook');
  await expect(page.getByLabel('Source key')).toHaveCount(0);
  await captureReviewScreenshot(page, {
    path: testInfo.outputPath('sourcebook-create-form-no-key.png'),
    fullPage: true,
  });
  await nameField(newSource).fill('Mariner Techniques');
  await line(newSource, 'Abbreviation').fill('MT');
  await saveEntry(newSource, 'Add sourcebook');
  await expect(entryRow(page, 'Mariner Techniques')).toBeVisible();

  let initialLibrary: {
    sources: { id: string; name: string; abbreviation: string }[];
  } = { sources: [] };
  await expect
    .poll(async () => {
      const response = await page.request.get(`/api/v1/campaigns/${campaignId}/library`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      if (!response.ok()) return '';
      initialLibrary = (await response.json()) as typeof initialLibrary;
      const created = initialLibrary.sources.some(
        (source) => source.name === 'Mariner Techniques' && source.abbreviation === 'MT',
      );
      const martialArts = initialLibrary.sources.some(
        (source) => source.name === 'GURPS Martial Arts' && source.abbreviation === 'MA',
      );
      return created && martialArts ? 'ready' : '';
    })
    .toBe('ready');
  const createdSource = initialLibrary.sources.find(
    (source) => source.name === 'Mariner Techniques' && source.abbreviation === 'MT',
  );
  const martialArts = initialLibrary.sources.find(
    (source) => source.name === 'GURPS Martial Arts' && source.abbreviation === 'MA',
  );
  expect(createdSource?.id).toMatch(/^[0-9a-f-]{36}$/i);
  expect(martialArts?.id).toMatch(/^[0-9a-f-]{36}$/i);
  if (!createdSource || !martialArts) throw new Error('Expected sourcebooks were not saved');

  const traitResponse = await page.request.post(`/api/v1/campaigns/${campaignId}/library/traits`, {
    data: {
      name: 'Sourcebook UUID link probe',
      key: 'sourcebook-uuid-link-probe',
      kind: 'advantage',
      basePoints: 1,
      sourceId: martialArts.id,
    },
    headers: { Authorization: `Bearer ${token}` },
  });
  expect(traitResponse.status(), await traitResponse.text()).toBe(201);

  await page.goto(`/campaigns/${campaignId}/library?section=traits`);
  const linkedEntry = await editEntry(page, 'Sourcebook UUID link probe');
  await expect(line(linkedEntry, 'Source')).toHaveValue('MA');
  await expect(page.getByLabel('Canonical key', { exact: true })).toHaveCount(0);
  await captureReviewScreenshot(page, {
    path: testInfo.outputPath('sourcebook-line-ma-uuid.png'),
    fullPage: false,
  });
  await linkedEntry.getByRole('button', { name: 'Close', exact: true }).click();

  await page.goto(`/campaigns/${campaignId}/library?section=sources`);
  const bookEntry = await editEntry(page, 'GURPS Martial Arts');
  await expect(page.getByLabel('Source key')).toHaveCount(0);
  await captureReviewScreenshot(page, {
    path: testInfo.outputPath('sourcebook-rename-form-no-key.png'),
    fullPage: true,
  });
  await nameField(bookEntry).fill('GURPS Martial Arts Revised');
  await line(bookEntry, 'Abbreviation').fill('MA2');
  await saveEntry(bookEntry);
  await expect(entryRow(page, 'GURPS Martial Arts Revised')).toBeVisible();

  let renamedLibrary: {
    sources: { id: string; name: string; abbreviation: string }[];
    traits: { name: string; sourceId: string | null }[];
  } = { sources: [], traits: [] };
  await expect
    .poll(async () => {
      const response = await page.request.get(`/api/v1/campaigns/${campaignId}/library`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      if (!response.ok()) return '';
      renamedLibrary = (await response.json()) as typeof renamedLibrary;
      return (
        renamedLibrary.sources.find((source) => source.name === 'GURPS Martial Arts Revised')?.id ??
        ''
      );
    })
    .toBe(martialArts.id);
  expect(
    renamedLibrary.sources.find((source) => source.name === 'GURPS Martial Arts Revised')?.id,
  ).toBe(martialArts.id);
  expect(
    renamedLibrary.traits.find((trait) => trait.name === 'Sourcebook UUID link probe')?.sourceId,
  ).toBe(martialArts.id);

  await page.goto(`/campaigns/${campaignId}/library?section=traits`);
  const renamedEntry = await editEntry(page, 'Sourcebook UUID link probe');
  const citation = line(renamedEntry, 'Source');
  await expect(citation).toHaveValue('MA2');
  await citation.fill('MA2 42');
  await citation.press('Tab');

  for (const viewport of [
    { width: 320, height: 568 },
    { width: 390, height: 844, screenshot: 'mobile' },
    { width: 639, height: 800 },
    { width: 640, height: 800 },
    { width: 641, height: 800 },
    { width: 1023, height: 800 },
    { width: 1024, height: 800 },
    { width: 1025, height: 800 },
    { width: 1280, height: 900, screenshot: 'desktop' },
  ]) {
    await page.setViewportSize({ width: viewport.width, height: viewport.height });
    await expect(citation).toBeVisible();
    await expect(citation).toHaveValue('MA2 42');
    await citation.scrollIntoViewIfNeeded();
    const citationBox = await citation.boundingBox();
    if (!citationBox) throw new Error('Source citation is not measurable');
    expect(citationBox.x).toBeGreaterThanOrEqual(0);
    expect(citationBox.x + citationBox.width).toBeLessThanOrEqual(viewport.width);
    const save = renamedEntry.getByRole('button', { name: 'Save changes', exact: true });
    await save.scrollIntoViewIfNeeded();
    await expectInViewport(page, save);
    if (viewport.width < 1024) {
      const back = renamedEntry.getByRole('button', { name: 'Traits', exact: true });
      await expectInViewport(page, back);
      const [backBox, saveBox] = await Promise.all([back.boundingBox(), save.boundingBox()]);
      if (!backBox || !saveBox) throw new Error('Compact editor header is not measurable');
      expect(backBox.x + backBox.width).toBeLessThanOrEqual(saveBox.x);
    }
    await expect
      .poll(() => page.evaluate(() => document.documentElement.scrollWidth))
      .toBeLessThanOrEqual(viewport.width);
    if (viewport.screenshot) {
      await citation.scrollIntoViewIfNeeded();
      await captureReviewScreenshot(page, {
        path: testInfo.outputPath(`sourcebook-picker-pages-${viewport.screenshot}.png`),
        fullPage: false,
      });
    }
  }
  await saveEntry(renamedEntry);
  await expect
    .poll(async () => {
      const response = await page.request.get(`/api/v1/campaigns/${campaignId}/library`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      expect(response.ok()).toBeTruthy();
      const saved = (await response.json()) as {
        traits: { name: string; sourceId: string; sourceLocator: string }[];
      };
      const trait = saved.traits.find((entry) => entry.name === 'Sourcebook UUID link probe');
      return trait && { sourceId: trait.sourceId, sourceLocator: trait.sourceLocator };
    })
    .toEqual({ sourceId: martialArts.id, sourceLocator: '42' });
});
