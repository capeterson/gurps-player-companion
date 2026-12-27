import { randomUUID } from 'node:crypto';
import { writeFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { expect } from '@playwright/test';
import { test } from './authenticated-fixture';
import { captureReviewScreenshot, reviewArtifactsEnabled } from './review-artifacts';

const uuidV4 = /^\/share\/[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;

test('owners can manage independent links to a static signed-out character sheet', async ({
  page,
  browser,
}, testInfo) => {
  test.setTimeout(90_000);
  const name = `Surveyor${'WithoutWordBreaks'.repeat(5)}`;
  const updatedName = 'Updated Surveyor';
  await page.context().grantPermissions(['clipboard-read', 'clipboard-write']);
  const token = await page.evaluate(
    () => JSON.parse(localStorage.getItem('gpc.tokenPair.v1') ?? '{}').accessToken as string,
  );
  const headers = { Authorization: `Bearer ${token}` };
  const created = await page.request.post('/api/v1/characters', {
    headers,
    data: { name, st: 13, appearance: 'Travel-stained cloak' },
  });
  expect(created.status(), await created.text()).toBe(201);
  const { id }: { id: string } = await created.json();
  const skill = await page.request.post(`/api/v1/characters/${id}/skills`, {
    headers,
    data: {
      name: 'Navigation',
      attribute: 'IQ',
      difficulty: 'A',
      points: 2,
      notes: 'Plot a route using the winter constellations.',
    },
  });
  expect(skill.status(), await skill.text()).toBe(201);
  const declaration = await page.request.patch(`/api/v1/characters/${id}/combat`, {
    headers,
    data: {
      maneuverSelection: {
        kind: 'catalog',
        key: 'all_out_attack',
        variant: 'melee_determined',
        declarationId: randomUUID(),
        assignment: 0,
        previousId: null,
      },
    },
  });
  expect(declaration.status(), await declaration.text()).toBe(200);
  const publicManeuver = 'All-Out Attack — Melee Determined';

  const visitor = await browser.newContext({ viewport: { width: 320, height: 600 } });
  try {
    await page.goto(`/characters/${id}`);
    await expect(page.getByLabel('character name').first()).toHaveValue(name);
    await expect(page.getByRole('button', { name: /^Share/ })).toHaveCount(0);
    await page.goto('/characters');
    const trigger = page.getByLabel(`Actions for ${name}`);
    const share = page.getByRole('button', { name: 'Share…' });
    for (const width of [320, 767, 768, 1280]) {
      await page.setViewportSize({ width, height: 650 });
      await trigger.click();
      for (const item of [share, page.getByRole('button', { name: 'Delete…' })]) {
        await expect(item).toBeVisible();
        const box = await item.boundingBox();
        expect(box?.x).toBeGreaterThanOrEqual(0);
        expect((box?.x ?? 0) + (box?.width ?? width)).toBeLessThanOrEqual(width);
      }
      await captureReviewScreenshot(page, {
        path: testInfo.outputPath(`card-menu-${width}.png`),
        animations: 'disabled',
      });
      await page.keyboard.press('Escape');
      await expect(share).toBeHidden();
    }
    await trigger.click();
    await share.click();
    const dialog = page.getByRole('dialog', { name: 'Share character' });
    const createLink = dialog.getByRole('button', { name: 'Create share link' });
    const links = dialog.getByRole('link');
    await expect(dialog.getByText('No share links yet.')).toBeVisible();
    await createLink.click();
    await expect(links).toHaveCount(1);
    const first = (await links.first().getAttribute('href')) ?? '';
    await createLink.click();
    await expect(links).toHaveCount(2);
    const second = (await links.first().getAttribute('href')) ?? '';
    expect(first).not.toEqual(second);
    for (const href of [first, second]) expect(new URL(href).pathname).toMatch(uuidV4);

    for (const width of [320, 639, 640, 641, 1280, 320]) {
      await page.setViewportSize({ width, height: 650 });
      const box = await dialog.locator('.modal-box').boundingBox();
      if (!box) throw new Error('Share dialog is not rendered');
      expect(box.x).toBeGreaterThanOrEqual(0);
      expect(box.y).toBeGreaterThanOrEqual(0);
      expect(box.x + box.width).toBeLessThanOrEqual(width);
      expect(box.y + box.height).toBeLessThanOrEqual(650);
      for (const control of [
        dialog.getByRole('button', { name: 'Close', exact: true }),
        createLink,
        ...(await links.all()),
      ]) {
        await expect(control).toBeVisible();
        const box = await control.boundingBox();
        expect(box?.x).toBeGreaterThanOrEqual(0);
        expect((box?.x ?? 0) + (box?.width ?? width)).toBeLessThanOrEqual(width);
      }
    }
    await captureReviewScreenshot(page, { path: testInfo.outputPath('manage-mobile.png') });
    await dialog.getByRole('button', { name: 'Copy link' }).first().click();
    await expect(dialog.getByRole('status')).toHaveText('Share link copied.');
    expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(second);
    await page.keyboard.press('Escape');
    await expect(dialog).toBeHidden();
    await expect(trigger).toBeFocused();
    await trigger.click();
    await share.click();
    await expect(links).toHaveCount(2);

    const publicPage = await visitor.newPage();
    const unexpectedRequests: string[] = [];
    publicPage.on('request', (request) => {
      if (!['document', 'image'].includes(request.resourceType())) {
        unexpectedRequests.push(request.url());
      }
    });
    publicPage.on('websocket', (socket) => unexpectedRequests.push(socket.url()));
    const response = await publicPage.goto(first);
    expect(response?.status()).toBe(200);
    expect(response?.headers()['cache-control']).toBe('no-store');
    expect(response?.headers()['referrer-policy']).toBe('no-referrer');
    expect(response?.headers()['x-robots-tag']).toContain('noindex');
    await expect(publicPage.locator('script')).toHaveCount(1);
    await expect(publicPage.getByRole('heading', { name })).toBeVisible();
    await expect(publicPage.getByText('Travel-stained cloak')).toBeVisible();
    await expect(publicPage.getByRole('textbox')).toHaveCount(0);
    await expect(publicPage.getByRole('button', { name: 'Share' })).toHaveCount(0);
    const attributes = publicPage.getByRole('heading', { name: 'Attributes', exact: true });
    const combat = publicPage.getByRole('heading', { name: 'Combat', exact: true });
    await expect(publicPage.getByText(publicManeuver, { exact: true })).toBeVisible();
    await expect(publicPage.getByText('No roll', { exact: true })).toBeVisible();
    const sections = publicPage.getByRole('navigation', { name: 'Character sheet sections' });
    const skills = publicPage.getByRole('heading', { name: 'Skills', exact: true });
    const skillEntry = publicPage.getByRole('rowheader', { name: /^Navigation/ });
    const skillNotes = publicPage.getByText('Plot a route using the winter constellations.');
    await expect(sections.getByRole('link', { name: 'Overview' })).toHaveAttribute(
      'aria-current',
      'location',
    );
    await expect(skillEntry).toBeHidden();
    for (const width of [320, 575, 576, 577, 800, 1280]) {
      await publicPage.setViewportSize({ width, height: 650 });
      expect(
        await publicPage.evaluate(() => document.documentElement.scrollWidth),
      ).toBeLessThanOrEqual(width);
      const left = await attributes.boundingBox();
      const right = await combat.boundingBox();
      if (!left || !right) throw new Error('Overview blocks are not rendered');
      if (width >= 1280) {
        expect(right.x).toBeGreaterThan(left.x + 100);
        expect(right.y).toBeCloseTo(left.y, 0);
      } else {
        expect(right.y).toBeGreaterThan(left.y);
        expect(right.x).toBeCloseTo(left.x, 0);
      }
    }
    await captureReviewScreenshot(publicPage, {
      path: testInfo.outputPath('public-desktop.png'),
      fullPage: true,
    });
    await publicPage.emulateMedia({ colorScheme: 'dark' });
    await publicPage.setViewportSize({ width: 320, height: 650 });
    const skillsLink = sections.getByRole('link', { name: 'Skills', exact: true });
    await skillsLink.focus();
    await publicPage.keyboard.press('Enter');
    await expect(publicPage).toHaveURL(`${first}#skills`);
    await expect(skillsLink).toHaveAttribute('aria-current', 'location');
    await expect(skills).toBeFocused();
    await expect(skillEntry).toBeVisible();
    await expect(skillNotes).toBeVisible();
    await expect(attributes).toBeHidden();
    await publicPage.goBack();
    await expect(publicPage).toHaveURL(first);
    await expect(attributes).toBeVisible();
    await publicPage.goForward();
    await expect(publicPage).toHaveURL(`${first}#skills`);
    await expect(skillEntry).toBeVisible();
    await expect(skillNotes).toBeVisible();
    await captureReviewScreenshot(publicPage, {
      path: testInfo.outputPath('public-mobile-dark.png'),
      fullPage: true,
    });

    await publicPage.emulateMedia({ media: 'print' });
    await expect(attributes).toBeVisible();
    await expect(publicPage.getByRole('heading', { name: 'Equipment', exact: true })).toBeVisible();
    await expect(publicPage.getByText(publicManeuver, { exact: true })).toBeVisible();
    await expect(skillNotes).toBeVisible();
    await expect(sections).toBeHidden();
    if (reviewArtifactsEnabled) {
      await publicPage.pdf({ path: testInfo.outputPath('character-sheet.pdf') });
    }
    await publicPage.emulateMedia({ media: 'screen' });
    await expect(attributes).toBeHidden();
    await expect(skillNotes).toBeVisible();
    await expect(publicPage.locator('details')).toHaveCount(0);

    const noScript = await browser.newContext({ javaScriptEnabled: false });
    try {
      const fallback = await noScript.newPage();
      await fallback.goto(first);
      const fallbackSections = fallback.getByRole('navigation', {
        name: 'Character sheet sections',
      });
      await fallbackSections.getByRole('link', { name: 'Skills', exact: true }).click();
      await expect(fallback).toHaveURL(`${first}#skills`);
      await expect(
        fallback.getByRole('heading', { name: 'Attributes', exact: true }),
      ).toBeVisible();
      await expect(fallback.getByRole('rowheader', { name: /^Navigation/ })).toBeVisible();

      const [portableResponse] = await Promise.all([
        fallback.waitForNavigation(),
        fallbackSections.getByRole('link', { name: 'Plain HTML' }).click(),
      ]);
      expect(portableResponse?.status()).toBe(200);
      await expect(fallback).toHaveURL(`${first}?view=html`);
      await expect(fallback.locator('script')).toHaveCount(0);
      const savedPath = testInfo.outputPath('saved-character.html');
      if (!portableResponse) throw new Error('Plain HTML response is missing');
      await writeFile(savedPath, await portableResponse.body());
      await noScript.setOffline(true);
      await fallback.goto(pathToFileURL(savedPath).href);
      await expect(fallback.getByRole('heading', { name })).toBeVisible();
      await expect(fallback.getByText(publicManeuver, { exact: true })).toBeVisible();
      const savedSkill = fallback.getByRole('rowheader', { name: /^Navigation/ });
      const savedNotes = fallback.getByText('Plot a route using the winter constellations.');
      await expect(savedSkill).toBeVisible();
      await expect(savedNotes).toBeVisible();
      await expect(fallback.locator('details')).toHaveCount(0);
      await fallback.emulateMedia({ media: 'print' });
      await expect(savedNotes).toBeVisible();
      if (reviewArtifactsEnabled) {
        await fallback.pdf({ path: testInfo.outputPath('saved-character.pdf') });
      }
      await expect(fallback.getByRole('heading', { name: 'Equipment', exact: true })).toBeVisible();
    } finally {
      await noScript.close();
    }

    const updated = await page.request.patch(`/api/v1/characters/${id}`, {
      headers,
      data: { name: updatedName },
    });
    expect(updated.status(), await updated.text()).toBe(200);
    await expect(publicPage.getByRole('heading', { name })).toBeVisible();
    await publicPage.reload();
    await expect(publicPage.getByRole('heading', { name: updatedName })).toBeVisible();
    await expect(publicPage).toHaveURL(`${first}#skills`);
    await expect(skillsLink).toHaveAttribute('aria-current', 'location');
    await expect(skillEntry).toBeVisible();
    expect(await publicPage.evaluate(() => indexedDB.databases())).toEqual([]);
    expect(await publicPage.evaluate(() => navigator.serviceWorker.getRegistrations())).toEqual([]);
    expect(unexpectedRequests).toEqual([]);

    const firstRow = dialog.getByRole('listitem').filter({ hasText: first });
    await firstRow.getByRole('button', { name: 'Revoke…' }).click();
    const confirm = page.getByRole('dialog', { name: 'Revoke share link?' });
    await expect(confirm.getByRole('button', { name: 'Cancel' })).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(firstRow.getByRole('link')).toBeVisible();
    await firstRow.getByRole('button', { name: 'Revoke…' }).click();
    await confirm.getByRole('button', { name: 'Revoke link' }).click();
    await expect(dialog.getByRole('status')).toHaveText('Share link revoked.');
    await expect(dialog.getByText(/^Revoked /)).toBeVisible();
    await expect(links).toHaveCount(1);
    await expect(links.first()).toHaveAttribute('href', second);
    await expect(publicPage.getByRole('heading', { name: updatedName })).toBeVisible();
    expect((await publicPage.reload())?.status()).toBe(404);
    expect((await publicPage.goto(second))?.status()).toBe(200);
    await expect(publicPage.getByRole('heading', { name: updatedName })).toBeVisible();

    if (process.env.PLAYWRIGHT_BUILT_SERVER === '1') {
      // A browser which previously installed Sunbolt must not get the cached player shell.
      await page.evaluate(async () => {
        await navigator.serviceWorker.ready;
      });
      const installedPage = await page.context().newPage();
      try {
        expect((await installedPage.goto(second))?.status()).toBe(200);
        await expect(installedPage.getByRole('heading', { name: updatedName })).toBeVisible();
        await expect(
          installedPage.getByRole('link', { name: 'Overview', exact: true }),
        ).toHaveAttribute('aria-current', 'location');
        expect((await installedPage.goto(first))?.status()).toBe(404);
      } finally {
        await installedPage.close();
      }
    }
  } finally {
    await visitor.close();
    await page.request.delete(`/api/v1/characters/${id}`, { headers });
  }
});
