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
    const equipment = view.locator('#equipment');
    const onPerson = view.getByRole('table', { name: /^On person/ });
    const names = onPerson.locator('tbody .item-name');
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
    await expect(names).toHaveText(order);
    const row = (name: string) =>
      equipment.locator('tbody.item').filter({
        has: view.locator('.item-name', { hasText: new RegExp(`^${name}$`) }),
      });
    await expect(row('Backpack').locator('.count')).toHaveText('6 items');
    await expect(row('Broadsword').getByText('✓ Equipped')).toBeVisible();
    await expect(onPerson.getByText('✓ Equipped')).toHaveCount(1);
    await expect(view.getByRole('table', { name: /^Stashed — Saddlebags/ })).toBeVisible();
    // The equipped list stands in for the filter only where there is no filter.
    await expect(view.getByRole('heading', { name: 'Equipped (1)' })).toBeHidden();
    const indents = await onPerson
      .locator('tbody tr.entry > th')
      .evaluateAll((cells) =>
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
      const compact = row('Pouch').locator('.compact');
      // Sort headings stay reachable at every width.
      for (const column of ['Item', 'Qty', 'Wt (lb)', 'Cost ($)']) {
        await expect(onPerson.getByRole('button', { name: column })).toBeVisible();
      }
      // Past the narrow indent limit the row also names its container.
      const inside = await row('Needle').locator('.inside').boundingBox();
      const tableWidth = (await onPerson.boundingBox())?.width ?? 0;
      if (width < 576) {
        await expect(compact).toBeVisible();
        await expect(compact).toContainText('Qty 1');
        expect(inside?.width).toBeGreaterThan(1);
        for (const cell of await onPerson.locator('tbody tr.entry > th').all()) {
          const box = await cell.boundingBox();
          expect(box?.width, `name cell uses the row at ${width}px`).toBeGreaterThan(
            tableWidth - 2,
          );
        }
      } else {
        await expect(compact).toBeHidden();
        expect(inside?.width).toBeLessThanOrEqual(1);
        // Numbers sit in aligned right-hand columns, across every location table.
        const rights = await view
          .locator('table.inv tbody tr.entry > td:nth-child(2)')
          .evaluateAll((cells) =>
            cells.map((cell) => Math.round(cell.getBoundingClientRect().right)),
          );
        expect(new Set(rights).size).toBe(1);
      }
      for (const cell of await onPerson.locator('tbody tr.entry > th').all()) {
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

    await view.setViewportSize({ width: 1280, height: 800 });
    const visible = equipment.locator('tbody.item:visible .item-name');
    const filter = view.getByRole('searchbox', { name: 'Filter inventory' });
    const all = [...order, 'Tent'];
    await expect(visible).toHaveText(all);

    // Search keeps the containers that say where a match is.
    await filter.fill('needle');
    await expect(visible).toHaveText(order.slice(0, 7));
    await expect(equipment.locator('output')).toHaveText('2 of 9 items match');
    await expect(view.getByRole('table', { name: /^Stashed — Saddlebags/ })).toBeHidden();
    await filter.fill('nothing like this');
    await expect(view.getByText('No matching items.')).toBeVisible();
    // Paper gets every item, whatever is filtered on screen.
    await view.emulateMedia({ media: 'print' });
    await expect(visible).toHaveText(all);
    await view.emulateMedia({ media: 'screen' });
    await view.getByRole('button', { name: 'Clear filters' }).click();
    await expect(visible).toHaveText(all);

    await view.getByRole('checkbox', { name: 'Equipped only' }).check();
    await expect(visible).toHaveText(['Broadsword']);
    await view.getByRole('checkbox', { name: 'Equipped only' }).uncheck();

    await view.getByRole('combobox', { name: 'Type' }).selectOption('Container');
    await expect(visible).toHaveText(order.slice(0, 6));
    await view.getByRole('combobox', { name: 'Type' }).selectOption('');

    // Folding a container hides everything inside it, by keyboard too.
    const fold = view.getByRole('button', { name: 'Contents of Pouch' });
    await view.setViewportSize({ width: 1280, height: 420 });
    await fold.focus();
    const top = (await fold.boundingBox())?.y ?? 0;
    await view.keyboard.press('Enter');
    await expect(fold).toHaveAttribute('aria-expanded', 'false');
    // The reader keeps both focus and place.
    await expect(fold).toBeFocused();
    expect(Math.abs(((await fold.boundingBox())?.y ?? 0) - top)).toBeLessThanOrEqual(1);
    await view.setViewportSize({ width: 1280, height: 800 });
    await expect(visible).toHaveText(['Backpack', 'Pouch', 'Broadsword', 'Tent']);
    // A search reaches into folded containers; clearing it folds them again.
    await filter.fill('cork');
    await expect(visible).toHaveText(order.slice(0, 5));
    await filter.fill('');
    await expect(visible).toHaveText(['Backpack', 'Pouch', 'Broadsword', 'Tent']);
    await view.getByRole('button', { name: 'Expand containers' }).click();
    await expect(visible).toHaveText(all);
    await view.getByRole('button', { name: 'Collapse containers' }).click();
    await expect(visible).toHaveText(['Backpack', 'Broadsword', 'Tent']);
    await view.getByRole('button', { name: 'Expand containers' }).click();

    const stash = view.getByRole('button', { name: 'Stashed — Saddlebags' });
    await stash.click();
    await expect(visible).toHaveText(order);
    await stash.click();

    // Sorting moves a container together with its contents.
    const cost = onPerson.getByRole('button', { name: 'Cost ($)' });
    await cost.click();
    await cost.click();
    await expect(names).toHaveText(['Broadsword', ...order.slice(0, 7)]);
    await onPerson.getByRole('button', { name: 'Item' }).click();
    await expect(names).toHaveText(order);

    await view.getByRole('checkbox', { name: 'Group by type' }).check();
    await expect(onPerson.locator('.type-head')).toHaveText([
      'Container · 6 items',
      'Other · 2 items',
    ]);
    await expect(view.getByRole('button', { name: 'Collapse containers' })).toBeDisabled();
    const containers = onPerson.getByRole('button', { name: 'Container · 6 items' });
    await containers.click();
    await expect(containers).toBeFocused();
    await expect(onPerson.locator('tbody.item:visible .item-name')).toHaveText([
      'Broadsword',
      'Needle',
    ]);
    await containers.click();
    await expect(names).toHaveText([
      'Backpack',
      'Cork box',
      'Needle tin',
      'Pouch',
      'Tin',
      'Vial case',
      'Broadsword',
      'Needle',
    ]);
    expect((await row('Needle').locator('.inside').boundingBox())?.width).toBeGreaterThan(1);
    await view.getByRole('checkbox', { name: 'Group by type' }).uncheck();
    await expect(names).toHaveText(order);

    // A link to an item opens whatever hides it and goes to its row.
    const anchor = await row('Needle').getAttribute('id');
    await view.getByRole('button', { name: 'Collapse containers' }).click();
    await filter.fill('broad');
    await view.evaluate((hash) => {
      location.hash = hash;
    }, `#${anchor}`);
    await expect(filter).toHaveValue('');
    await expect(row('Needle').locator('th')).toBeFocused();
    await expect(row('Needle')).toBeInViewport();

    // A copy taken while narrowed, without the script, still shows every item.
    await filter.fill('needle');
    const saved = (await view.content()).replace(/<script[\s\S]*?<\/script>/, '');
    const copy = await visitor.newPage();
    await copy.setContent(saved);
    await expect(copy.locator('tbody.item:visible .item-name')).toHaveCount(all.length);
    await copy.close();
    await filter.fill('');

    // Plain HTML has no folds and no script, and every section is on one page.
    await view.setViewportSize({ width: 1280, height: 800 });
    await view.goto(`${url}?view=html`);
    await expect(view.locator('details, summary')).toHaveCount(0);
    await expect(view.locator('script, button, input, select')).toHaveCount(0);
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
    // Without controls, the equipped list links straight to each item.
    await expect(view.getByRole('heading', { name: 'Equipped (1)' })).toBeVisible();
    await view.getByRole('link', { name: 'Broadsword' }).click();
    await expect(view.locator('tbody.item:target .item-name')).toHaveText('Broadsword');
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
