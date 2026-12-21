import { expect } from '@playwright/test';
import { test } from './authenticated-fixture';
import { captureReviewScreenshot, reviewArtifactsEnabled } from './review-artifacts';

const WIDTHS = [320, 575, 576, 577, 1280];

test('the public sheet shows Markdown, dense tables and a readable nested inventory', async ({
  page,
  browser,
}, testInfo) => {
  test.setTimeout(120_000);
  const token = await page.evaluate(
    () => JSON.parse(localStorage.getItem('gpc.tokenPair.v1') ?? '{}').accessToken as string,
  );
  const headers = { Authorization: `Bearer ${token}` };
  const post = async (path: string, data: object) => {
    const response = await page.request.post(`/api/v1${path}`, { headers, data });
    expect(response.status(), await response.text()).toBeLessThan(300);
    const body = (await response.json()) as { id?: string; item?: { id: string } };
    return { id: body.item?.id ?? body.id ?? '' };
  };
  const { id } = await post('/characters', {
    name: 'Layout Surveyor',
    appearance: 'A **weathered** traveller.\n\n- scar over the left eye\n- always *humming*',
  });
  await post(`/characters/${id}/skills`, {
    name: 'Navigation',
    attribute: 'IQ',
    difficulty: 'A',
    points: 2,
    notes: 'Plot routes by the **winter** stars.',
  });
  await post(`/characters/${id}/traits`, {
    name: 'Common Sense',
    kind: 'advantage',
    points: 10,
    notes: 'Warned *before* a rash decision.',
  });
  const pack = await post(`/characters/${id}/inventory`, {
    name: 'Backpack',
    worn: true,
    isContainer: true,
    weightLbs: 2,
    cost: 50,
    notes: 'Waxed **canvas** with a brass buckle.',
  });
  let parent = pack.id;
  for (const name of ['Pouch', 'Tin', 'Vial case', 'Cork box', 'Needle tin']) {
    parent = (
      await post(`/characters/${id}/inventory`, {
        name,
        isContainer: true,
        parentId: parent,
        weightLbs: 0.25,
        cost: 3,
      })
    ).id;
  }
  await post(`/characters/${id}/inventory`, {
    name: 'Needle',
    parentId: parent,
    quantity: 12,
    weightLbs: 0.01,
    cost: 1,
  });
  await post(`/characters/${id}/inventory`, {
    name: 'Broadsword',
    equipped: true,
    weightLbs: 3,
    cost: 500,
    notes: 'Fine steel; an inscription runs along the fuller.',
  });
  await post(`/characters/${id}/inventory`, {
    name: 'Tent',
    worn: false,
    externalLocation: 'Saddlebags',
    weightLbs: 5,
    cost: 90,
  });
  const share = await post(`/characters/${id}/shares`, {});
  const url = `/share/${share.id}`;

  const visitor = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  try {
    const view = await visitor.newPage();
    await view.goto(url);

    // Markdown is rendered, not shown as raw text.
    await view.getByRole('link', { name: 'Skills', exact: true }).click();
    await expect(view.locator('.prose strong', { hasText: 'winter' })).toBeVisible();
    await expect(view.getByText('**winter**')).toHaveCount(0);
    await view.getByRole('link', { name: 'Overview', exact: true }).click();
    await expect(view.locator('.prose li', { hasText: 'scar over the left eye' })).toBeVisible();
    await expect(view.getByText('*humming*')).toHaveCount(0);

    // Nested containers read as an ordered table with their contents summarized.
    await view.getByRole('link', { name: 'Equipment', exact: true }).click();
    const onPerson = view.getByRole('table', { name: /^On person/ });
    const names = onPerson.locator('tbody tr.entry > th[scope="row"]');
    await expect(names).toHaveCount(8);
    const order = [
      'Backpack',
      'Pouch',
      'Tin',
      'Vial case',
      'Cork box',
      'Needle tin',
      'Needle',
      'Broadsword',
    ];
    for (const [index, name] of order.entries()) {
      await expect(names.nth(index)).toHaveText(
        new RegExp(`^(?:[├└]─)?\\s*${name}(?:,| ·|\\n|$)`),
        { useInnerText: true },
      );
    }
    await expect(onPerson.getByText('Contents: 6 entries')).toBeVisible();
    await expect(onPerson.getByText('Equipped')).toBeVisible();
    await expect(onPerson.getByText('Inside: Needle tin · Depth 6')).toBeVisible();
    await expect(view.getByRole('table', { name: /^Stashed — Saddlebags/ })).toBeVisible();
    const indents = await names.evaluateAll((cells) =>
      cells.map((cell) => Number.parseFloat(getComputedStyle(cell).paddingInlineStart)),
    );
    expect(indents[1]).toBeGreaterThan(indents[0] ?? 0);
    expect(indents[4]).toBeGreaterThan(indents[1] ?? 0);

    for (const width of WIDTHS) {
      await view.setViewportSize({ width, height: 800 });
      expect(
        await view.evaluate(() => document.documentElement.scrollWidth),
        `no sideways scroll at ${width}px`,
      ).toBeLessThanOrEqual(width);
      const qtyHeader = onPerson.getByRole('columnheader', { name: 'Qty' });
      const compact = names.nth(1).locator('.compact');
      if (width < 576) {
        await expect(qtyHeader).toBeHidden();
        await expect(compact).toBeVisible();
        await expect(compact).toContainText('Qty 1');
      } else {
        await expect(qtyHeader).toBeVisible();
        await expect(compact).toBeHidden();
        // Numbers sit in aligned right-hand columns, across every location table.
        const rights = await view
          .locator('table.inv tbody tr.entry > td:nth-child(2)')
          .evaluateAll((cells) =>
            cells.map((cell) => Math.round(cell.getBoundingClientRect().right)),
          );
        expect(new Set(rights).size).toBe(1);
      }
      for (const cell of await names.all()) {
        const box = await cell.boundingBox();
        expect(box?.x).toBeGreaterThanOrEqual(0);
        expect((box?.x ?? 0) + (box?.width ?? 0)).toBeLessThanOrEqual(width + 1);
      }
      if (width === 320 || width === 1280) {
        await captureReviewScreenshot(view, {
          path: testInfo.outputPath(`equipment-${width}.png`),
          fullPage: true,
        });
      }
    }
    await view.emulateMedia({ colorScheme: 'dark' });
    await view.setViewportSize({ width: 320, height: 800 });
    await captureReviewScreenshot(view, {
      path: testInfo.outputPath('equipment-320-dark.png'),
      fullPage: true,
    });
    await view.emulateMedia({ colorScheme: 'light' });

    // Plain HTML has no folds and no script, and every section is on one page.
    await view.setViewportSize({ width: 1280, height: 800 });
    await view.goto(`${url}?view=html`);
    await expect(view.locator('details, summary')).toHaveCount(0);
    await expect(view.locator('script')).toHaveCount(0);
    for (const heading of [
      'Overview',
      'Traits',
      'Skills',
      'Techniques',
      'Languages',
      'Spells',
      'Equipment',
    ]) {
      await expect(view.getByRole('heading', { name: heading, exact: true })).toBeVisible();
    }
    await expect(view.locator('.prose strong', { hasText: 'canvas' })).toBeVisible();
    await expect(view.locator('.prose strong', { hasText: 'winter' })).toBeVisible();
    await view.emulateMedia({ media: 'print' });
    await expect(view.getByRole('navigation')).toBeHidden();
    await expect(view.getByText('Fine steel; an inscription runs along the fuller.')).toBeVisible();
    await expect(view.getByRole('columnheader', { name: 'Qty' }).first()).toBeVisible();
    if (reviewArtifactsEnabled) await view.pdf({ path: testInfo.outputPath('plain-sheet.pdf') });
  } finally {
    await visitor.close();
    await page.request.delete(`/api/v1/characters/${id}`, { headers });
  }
});
