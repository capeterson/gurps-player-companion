import { expect, test } from '@playwright/test';
import { editEntry, entryRow, line, listedEntry, saveEntry } from './library-editor';
import { captureReviewScreenshot } from './review-artifacts';

test('new campaigns show revised sources, entry counts and readable book citations', async ({
  page,
}, testInfo) => {
  await page.goto('/register');
  await page.getByLabel(/email/i).fill(`revised-sources-${Date.now()}@example.com`);
  await page.getByLabel(/display name/i).fill('Sourcebook QA');
  await page.getByLabel(/^password\b/i).fill('CorrectHorseBatteryStaple1');
  await page.getByRole('button', { name: /create account/i }).click();
  await expect(page.getByRole('navigation')).toBeVisible({ timeout: 15_000 });

  await page.goto('/campaigns');
  await page.getByRole('button', { name: '+ New campaign', exact: true }).click();
  await page.getByLabel('Campaign name').fill('Revised sourcebooks QA');
  const created = page.waitForResponse(
    (response) =>
      response.url().endsWith('/api/v1/campaigns') && response.request().method() === 'POST',
  );
  await page.getByRole('button', { name: 'Create', exact: true }).click();
  const response = await created;
  expect(response.status(), await response.text()).toBe(201);
  const { id } = (await response.json()) as { id: string };

  // Old grouping preferences must not hide the revised books.
  await page.evaluate((campaignId) => {
    localStorage.setItem(
      `gpc:fold:${campaignId}:library:sources`,
      JSON.stringify(['Publications', '']),
    );
  }, id);
  await page.goto(`/campaigns/${id}/library?section=sources`);
  const revisedName = 'GURPS Basic Set, Fourth Edition Revised';
  const magicName = 'GURPS Magic';
  await expect(entryRow(page, revisedName)).toBeVisible({ timeout: 20_000 });
  await expect(entryRow(page, magicName)).toBeVisible();
  for (const oldName of ['GURPS Basic Set: Characters', 'GURPS Basic Set: Campaigns']) {
    await expect(entryRow(page, oldName)).toHaveCount(0);
  }
  await expect(page.getByText('Publications', { exact: true })).toHaveCount(0);
  await entryRow(page, revisedName).click();
  const sourceDetails = page.getByRole('article', { name: revisedName, exact: true });
  await expect(sourceDetails).toContainText('B');
  await expect(sourceDetails.getByText('Fourth Edition Revised.', { exact: true })).toBeVisible();
  await expect(sourceDetails).not.toContainText('priority');
  await expect(sourceDetails.locator('.badge')).toHaveCount(0);
  await captureReviewScreenshot(page, {
    path: testInfo.outputPath('revised-basic-set-sourcebook.png'),
    fullPage: true,
  });

  const token = await page.evaluate(
    () => JSON.parse(localStorage.getItem('gpc.tokenPair.v1') ?? '{}').accessToken as string,
  );
  const headers = { Authorization: `Bearer ${token}` };
  const libraryResponse = await page.request.get(`/api/v1/campaigns/${id}/library`, { headers });
  expect(libraryResponse.ok(), await libraryResponse.text()).toBeTruthy();
  const sourcebooks = (await libraryResponse.json()).sources as { id: string; name: string }[];
  const revisedId = sourcebooks.find((book) => book.name === revisedName)?.id;
  const magicId = sourcebooks.find((book) => book.name === magicName)?.id;
  if (!revisedId || !magicId) throw new Error('Expected default sourcebooks');
  const entries = [
    {
      name: 'Library badge QA advantage',
      kind: 'advantage',
      basePoints: 5,
      description: 'Visible advantage description.',
      source: 'B71',
      sourceLocator: '71',
      status: 'complete',
      role: 'definition',
      preferredEdition: true,
    },
    {
      name: 'Library badge QA reference',
      kind: 'disadvantage',
      basePoints: -5,
      description: 'Visible reference description.',
      source: 'B71–72, Appendix: revised addenda',
      sourceLocator: '71–72, Appendix: revised addenda',
      status: 'needs_review',
      role: 'example',
      restricted: true,
    },
  ] as const;
  for (const entry of entries) {
    const saved = await page.request.post(`/api/v1/campaigns/${id}/library/traits`, {
      headers,
      data: { ...entry, sourceId: revisedId },
    });
    expect(saved.status(), await saved.text()).toBe(201);
  }
  await page.goto(`/campaigns/${id}/library?section=sources`);
  for (const width of [320, 639, 640, 641, 1280]) {
    await page.setViewportSize({ width, height: 800 });
    for (const [name, count] of [
      [revisedName, '2 entries'],
      [magicName, '0 entries'],
    ] as const) {
      const row = listedEntry(page, name);
      await expect(row.getByText(count, { exact: true })).toBeVisible();
      const box = await row.boundingBox();
      if (!box) throw new Error('Source row is not visible');
      expect(box.x).toBeGreaterThanOrEqual(0);
      expect(box.x + box.width).toBeLessThanOrEqual(width);
    }
    await expect
      .poll(() => page.evaluate(() => document.documentElement.scrollWidth))
      .toBeLessThanOrEqual(width);
    if ([320, 640, 1280].includes(width)) {
      await captureReviewScreenshot(page, {
        path: testInfo.outputPath(`source-entry-counts-${width}.png`),
        fullPage: true,
      });
    }
  }

  for (const width of [320, 639, 640, 641, 1280]) {
    await page.setViewportSize({ width, height: 800 });
    for (const entry of entries) {
      await page.goto(`/campaigns/${id}/library?section=traits`);
      const row = listedEntry(page, entry.name);
      await expect(row.locator('.badge')).toHaveCount(0);
      await entryRow(page, entry.name).click();
      const details = page.getByRole('article', { name: entry.name, exact: true });
      await expect(details.getByText(entry.description, { exact: true })).toBeVisible();
      const citation = details.getByText(entry.source, { exact: true });
      await expect(citation).toBeVisible();
      await expect(details.locator('.badge')).toHaveCount(0);
      const box = await citation.boundingBox();
      if (!box) throw new Error('Citation is not visible');
      expect(box.x).toBeGreaterThanOrEqual(0);
      expect(box.x + box.width).toBeLessThanOrEqual(width);
      await expect
        .poll(() => page.evaluate(() => document.documentElement.scrollWidth))
        .toBeLessThanOrEqual(width);
      if ([320, 640, 1280].includes(width)) {
        await captureReviewScreenshot(page, {
          path: testInfo.outputPath(`entry-citation-${entry.kind}-${width}.png`),
          fullPage: true,
        });
      }
    }
  }

  // A written citation changes the publication link by UUID, not just its display text.
  await page.goto(`/campaigns/${id}/library?section=traits`);
  const editing = await editEntry(page, entries[0].name);
  await expect(line(editing, 'Source')).toHaveValue('B71');
  await line(editing, 'Source').fill('M71');
  await saveEntry(editing);
  await expect
    .poll(async () => {
      const saved = await page.request.get(`/api/v1/campaigns/${id}/library`, { headers });
      const library = await saved.json();
      return library.traits.find((trait: { name: string }) => trait.name === entries[0].name)
        ?.sourceId;
    })
    .toBe(magicId);
  await page.goto(`/campaigns/${id}/library?section=sources`);
  await expect(listedEntry(page, revisedName).getByText('1 entry', { exact: true })).toBeVisible();
  await expect(listedEntry(page, magicName).getByText('1 entry', { exact: true })).toBeVisible();
});
