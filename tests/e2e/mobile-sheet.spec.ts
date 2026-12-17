import { type Locator, type Page, expect } from '@playwright/test';
import { test } from './authenticated-fixture';
import { selectCharacterSection } from './character-navigation';
import { ensureThemeMode } from './header-theme';
import { attachReviewScreenshot, reviewArtifactsEnabled } from './review-artifacts';

// One worker account (authenticated fixture) and one page per scenario, across every width.
test.use({ serviceWorkers: 'block' });

const LONG_NAME = 'Seraphina Wolcott-Ashgrove of the Lantern Coast Cartographers Guild';
const UNBROKEN_NAME = 'PneumonoultramicroscopicsilicovolcanoconiosisCartographerOfTheLanternCoast';
const SECONDARY = ['HP', 'Will', 'Per', 'FP', 'Speed', 'Move'] as const;

async function authHeaders(page: Page) {
  const token = await page.evaluate(
    () => JSON.parse(localStorage.getItem('gpc.tokenPair.v1') ?? '{}').accessToken as string,
  );
  return { Authorization: `Bearer ${token}` };
}

async function createCharacter(
  page: Page,
  headers: Record<string, string>,
  name: string,
  data: object,
) {
  const response = await page.request.post('/api/v1/characters', { headers, data: { name } });
  expect(response.ok(), await response.text()).toBeTruthy();
  const character = (await response.json()) as { id: string };
  const patch = await page.request.patch(`/api/v1/characters/${character.id}`, { headers, data });
  expect(patch.ok(), await patch.text()).toBeTruthy();
  // Deliberately extreme stats raise "unusually high" warnings above the cards;
  // dismiss them so the stat geometry, not the warning list, is under test.
  const { warnings } = (await patch.json()) as { warnings?: { code: string }[] };
  for (const { code } of warnings ?? []) {
    const dismiss = await page.request.post(`/api/v1/characters/${character.id}/warnings/dismiss`, {
      headers,
      data: { code, dismissed: true },
    });
    expect(dismiss.ok(), await dismiss.text()).toBeTruthy();
  }
  return character;
}

async function box(locator: Locator) {
  await expect(locator).toBeVisible();
  const bounds = await locator.boundingBox();
  if (!bounds) throw new Error('Visible element has no bounds');
  return bounds;
}

function card(page: Page, title: string) {
  return page
    .getByRole('heading', { name: title, exact: true })
    .locator('xpath=ancestor::section[1]');
}

async function expectNoHorizontalOverflow(page: Page, width: number) {
  await expect
    .poll(() => page.evaluate(() => document.documentElement.scrollWidth))
    .toBeLessThanOrEqual(width);
}

function overlaps(a: Bounds, b: Bounds) {
  return (
    a.x < b.x + b.width - 0.5 &&
    b.x < a.x + a.width - 0.5 &&
    a.y < b.y + b.height - 0.5 &&
    b.y < a.y + a.height - 0.5
  );
}

type Bounds = { x: number; y: number; width: number; height: number };

/**
 * Every value, base input and modifier button stays inside its own stat cell.
 * The label's tooltip trigger keeps its text on the cell edge with a 4px hover
 * margin outside it: that margin must stay in the card body's padding and never
 * reach a neighbouring cell.
 */
async function expectCellsContainControls(page: Page, names: readonly string[]) {
  const cells = await Promise.all(names.map((name) => box(page.locator(`#attribute-${name}`))));
  for (const [index, name] of names.entries()) {
    const cell = page.locator(`#attribute-${name}`);
    const cellBox = cells[index] as Bounds;
    const label = cell.getByRole('button', { name, exact: true });
    const labelBox = await box(label);
    const body = await box(cell.locator('xpath=ancestor::div[contains(@class,"card-body")][1]'));
    expect(labelBox.x, `${name} label starts in its card body`).toBeGreaterThanOrEqual(body.x);
    expect(labelBox.x + labelBox.width, `${name} label ends in its card body`).toBeLessThanOrEqual(
      body.x + body.width,
    );
    expect(labelBox.x + 4, `${name} label text starts on its cell edge`).toBeGreaterThanOrEqual(
      cellBox.x - 1,
    );
    for (const [other, otherBox] of cells.entries()) {
      if (other === index) continue;
      expect(overlaps(labelBox, otherBox), `${name} label clear of ${names[other]}`).toBe(false);
    }
    // The value row (last child); the label's tooltip body is an overlay, not a cell control.
    for (const control of await cell
      .locator(':scope > :last-child')
      .locator('input, button, .num')
      .all()) {
      const controlBox = await box(control);
      expect(controlBox.x, `${name} control starts in its cell`).toBeGreaterThanOrEqual(
        cellBox.x - 1,
      );
      expect(
        controlBox.x + controlBox.width,
        `${name} control ends in its cell`,
      ).toBeLessThanOrEqual(cellBox.x + cellBox.width + 1);
      for (const [other, otherBox] of cells.entries()) {
        if (other === index) continue;
        expect(
          overlaps(await box(control), otherBox),
          `${name} control clear of ${names[other]}`,
        ).toBe(false);
      }
    }
  }
}

test.describe('character sheet phone working area', () => {
  test('gutters, card padding and secondary columns across phone breakpoints', async ({
    page,
  }, testInfo) => {
    test.setTimeout(180_000);
    const headers = await authHeaders(page);
    const character = await createCharacter(page, headers, LONG_NAME, {
      st: 15,
      dx: 17,
      iq: 14,
      ht: 15,
      willMod: 2,
      perMod: 1,
      speedQuarterMod: 2,
      moveMod: 1,
    });
    try {
      await page.setViewportSize({ width: 320, height: 568 });
      await page.goto(`/characters/${character.id}`);
      await selectCharacterSection(page, 'Overview');
      // Park the pointer off the sheet: the navigation click leaves it where a
      // later width places a stat label, whose hover tooltip would cover the cards.
      await page.mouse.move(0, 0);
      const name = page.getByRole('textbox', { name: 'character name', exact: true }).first();
      await expect(name).toHaveValue(LONG_NAME);

      for (const width of [320, 359, 360, 361, 375, 390, 639, 640, 641, 767, 768, 769, 1280]) {
        await page.setViewportSize({ width, height: width === 320 ? 568 : 800 });
        await page.evaluate(() => window.scrollTo(0, 0));
        const gutter = width < 640 ? 12 : 28;
        const inset = width < 640 ? 13 : 21; // card border + card body padding

        const attributes = await box(card(page, 'Attributes'));
        expect(Math.abs(attributes.x - gutter), `sheet gutter at ${width}px`).toBeLessThanOrEqual(
          1,
        );
        for (const title of [
          'Secondary attributes',
          'Status',
          'Points',
          'Encumbrance',
          'Identity',
        ]) {
          const bounds = await box(card(page, title));
          expect(bounds.x, `${title} starts inside ${width}px`).toBeGreaterThanOrEqual(gutter - 1);
          expect(bounds.x + bounds.width, `${title} ends inside ${width}px`).toBeLessThanOrEqual(
            width - gutter + 1,
          );
        }
        const st = await box(page.locator('#attribute-ST'));
        expect(
          Math.abs(st.x - attributes.x - inset),
          `card padding at ${width}px`,
        ).toBeLessThanOrEqual(1);

        // The long name keeps the sheet's content width rather than the viewport edge.
        const nameBox = await box(name);
        expect(nameBox.x).toBeGreaterThanOrEqual(gutter - 1);
        expect(nameBox.x + nameBox.width).toBeLessThanOrEqual(width - gutter + 1);
        if (width === 640) {
          // Tall viewports from 640px keep the 48px display name.
          expect(nameBox.height).toBeGreaterThanOrEqual(55);
        }

        const [hp, will, per, fp] = await Promise.all(
          SECONDARY.slice(0, 4).map((label) => box(page.locator(`#attribute-${label}`))),
        );
        expect(Math.abs(hp.y - will.y)).toBeLessThanOrEqual(1);
        const threeColumns = (width >= 360 && width < 768) || width >= 1024;
        if (threeColumns) {
          expect(
            Math.abs(hp.y - per.y),
            `HP, Will and Per share a row at ${width}px`,
          ).toBeLessThanOrEqual(1);
          expect(fp.y).toBeGreaterThan(hp.y);
        } else {
          expect(per.y, `Per wraps below HP at ${width}px`).toBeGreaterThan(hp.y + 1);
        }
        await expectCellsContainControls(page, ['ST', 'DX', 'IQ', 'HT', ...SECONDARY]);
        await expectNoHorizontalOverflow(page, width);
        if ([320, 360, 640, 768].includes(width)) {
          await attachReviewScreenshot(page, testInfo, `mobile-sheet-overview-${width}`, {
            fullPage: true,
          });
        }
      }

      // Short landscape (< 480px tall, < 1280px wide) uses the 30px name; one
      // pixel taller or wider restores the 48px display name.
      for (const viewport of [
        { width: 800, height: 479, compact: true },
        { width: 800, height: 480, compact: false },
        { width: 800, height: 481, compact: false },
        { width: 1279, height: 400, compact: true },
        { width: 1280, height: 400, compact: false },
        { width: 1281, height: 400, compact: false },
      ]) {
        const label = `${viewport.width}x${viewport.height}`;
        await page.setViewportSize({ width: viewport.width, height: viewport.height });
        await page.evaluate(() => window.scrollTo(0, 0));
        await expect
          .poll(() => name.evaluate((input) => getComputedStyle(input).fontSize), {
            message: `name font size at ${label}`,
          })
          .toBe(viewport.compact ? '30px' : '48px');
        const nameBox = await box(name);
        if (viewport.compact) {
          expect(nameBox.height, `one compact name line at ${label}`).toBeLessThanOrEqual(40);
        } else {
          expect(nameBox.height, `display name at ${label}`).toBeGreaterThanOrEqual(55);
        }
        expect(nameBox.x + nameBox.width, `name ends inside ${label}`).toBeLessThanOrEqual(
          viewport.width,
        );
        await expectNoHorizontalOverflow(page, viewport.width);
        if (label === '800x479' || label === '1279x400') {
          await attachReviewScreenshot(page, testInfo, `mobile-sheet-short-landscape-${label}`);
        }
      }

      if (reviewArtifactsEnabled) {
        // Light and dark review captures through the header menu. Mode is
        // per-device (this context only); restore it for the rest of the scenario.
        const initialMode =
          (await page.locator('html').getAttribute('data-theme')) === 'corona-obsidian'
            ? 'Dark'
            : 'Light';
        for (const mode of ['Light', 'Dark'] as const) {
          await page.setViewportSize({ width: 320, height: 568 });
          await ensureThemeMode(page, mode);
          for (const viewport of [
            { width: 320, height: 568 },
            { width: 568, height: 320 },
          ]) {
            await page.setViewportSize(viewport);
            await page.evaluate(() => window.scrollTo(0, 0));
            await attachReviewScreenshot(
              page,
              testInfo,
              `mobile-sheet-${mode.toLowerCase()}-${viewport.width}x${viewport.height}`,
            );
          }
        }
        await page.setViewportSize({ width: 320, height: 568 });
        await ensureThemeMode(page, initialMode);
      }

      // Unbroken long names stay inside the phone sheet and remain editable.
      await page.setViewportSize({ width: 320, height: 568 });
      await name.fill(UNBROKEN_NAME);
      await name.blur();
      await expect(name).toHaveValue(UNBROKEN_NAME);
      const unbroken = await box(name);
      expect(unbroken.x + unbroken.width).toBeLessThanOrEqual(320 - 12 + 1);
      await expectNoHorizontalOverflow(page, 320);
      await attachReviewScreenshot(page, testInfo, 'mobile-sheet-unbroken-name-320');
    } finally {
      const deletion = await page.request.delete(`/api/v1/characters/${character.id}`, { headers });
      expect(deletion.ok(), await deletion.text()).toBeTruthy();
    }
  });
});

test.describe('character sheet on coarse-touch phones', () => {
  test.use({ isMobile: true, hasTouch: true, viewport: { width: 320, height: 568 } });

  test('first stats, last row and focused fields stay clear of the navigation FAB', async ({
    page,
  }, testInfo) => {
    test.setTimeout(150_000);
    const headers = await authHeaders(page);
    const character = await createCharacter(page, headers, LONG_NAME, {
      st: 99,
      dx: 99,
      iq: 99,
      ht: 99,
      hpMod: 50,
      willMod: 50,
      perMod: 50,
      fpMod: 50,
      speedQuarterMod: 50,
      moveMod: 50,
      tempEffects: [{ id: 'manual', name: 'Manual adjustments', mods: { st: 50, will: 50 } }],
    });
    try {
      await page.goto(`/characters/${character.id}`);
      await selectCharacterSection(page, 'Overview');
      const fab = page.getByRole('button', { name: 'Open character navigation', exact: true });
      const name = page.getByRole('textbox', { name: 'character name', exact: true }).first();

      for (const viewport of [
        { width: 320, height: 568 },
        { width: 359, height: 640 },
        { width: 360, height: 640 },
        { width: 361, height: 640 },
        { width: 375, height: 667 },
        { width: 390, height: 844 },
        { width: 568, height: 320 },
        { width: 667, height: 375 },
      ]) {
        const label = `${viewport.width}x${viewport.height}`;
        await page.setViewportSize(viewport);
        await page.evaluate(() => window.scrollTo(0, 0));
        await expect(fab).toBeVisible();

        // The first stats are visible on arrival, including short landscape.
        await expect(
          page.getByRole('heading', { name: 'Attributes', exact: true }),
        ).toBeInViewport();
        if (viewport.height < 480) {
          expect((await box(name)).height, `one compact name line at ${label}`).toBeLessThanOrEqual(
            40,
          );
        }
        if (viewport.height >= 568) {
          await expect(
            page.getByRole('textbox', { name: 'ST base', exact: true }),
          ).toBeInViewport();
        }
        // 44px touch targets and large values (ST 99 +50 temp = 149) still fit
        // their cells, including the first three-column secondary width.
        await expect(page.locator('#attribute-ST')).toContainText('149');
        await expect(page.getByRole('textbox', { name: 'ST base', exact: true })).toHaveValue('99');
        await expect(page.locator('#attribute-ST')).toContainText('+50');
        for (const name of ['ST', 'HP', 'Will', 'Speed']) {
          const button = page.getByRole('button', { name: `Edit ${name} modifiers`, exact: true });
          // The ✦ box is compact; its touch area covers the 44px square around it.
          await button.evaluate((element) => element.scrollIntoView({ block: 'center' }));
          const target = await box(button);
          const cx = target.x + target.width / 2;
          const cy = target.y + target.height / 2;
          for (const [dx, dy] of [
            [-21, -21],
            [21, -21],
            [-21, 21],
            [21, 21],
          ]) {
            const hit = await page.evaluate(
              ([x, y]) => document.elementFromPoint(x, y)?.closest('button')?.ariaLabel ?? null,
              [cx + dx, cy + dy],
            );
            expect(hit, `${name} modifier keeps a 44px touch target at ${label}`).toBe(
              `Edit ${name} modifiers`,
            );
          }
        }
        await expectCellsContainControls(page, ['ST', 'DX', 'IQ', 'HT', ...SECONDARY]);

        // A field focused from off-screen lands above the FAB, not under it.
        const birthdate = page.getByRole('textbox', { name: 'birthdate', exact: true });
        await birthdate.focus();
        await expect(birthdate).toBeFocused();
        const fabBox = await box(fab);
        const field = await box(birthdate);
        expect(
          field.y + field.height <= fabBox.y || field.x + field.width <= fabBox.x,
          `focused field clears the FAB at ${label}`,
        ).toBe(true);
        expect(field.y + field.height).toBeLessThanOrEqual(viewport.height);
        await birthdate.blur();

        // The last row clears the FAB at the end of the sheet and stays tappable.
        await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
        const description = page.getByRole('group', { name: 'Character description' });
        const last = await box(description);
        expect(last.y + last.height, `last row ends above the FAB at ${label}`).toBeLessThanOrEqual(
          (await box(fab)).y,
        );
        await page.getByRole('button', { name: 'Edit description', exact: true }).tap();
        const done = page.getByRole('button', { name: 'Done editing description', exact: true });
        await expect(done).toBeVisible();
        await done.tap();
        await expect(
          page.getByRole('button', { name: 'Edit description', exact: true }),
        ).toBeVisible();

        await expectNoHorizontalOverflow(page, viewport.width);
        await page.evaluate(() => window.scrollTo(0, 0));
        // Full-page captures reset Chromium's mobile emulation (and with it
        // pointer: coarse), so capture the large-value cards as elements.
        await attachReviewScreenshot(page, testInfo, `mobile-sheet-touch-${label}`);
        if (viewport.width >= 359 && viewport.width <= 361) {
          for (const title of ['Attributes', 'Secondary attributes']) {
            await attachReviewScreenshot(
              card(page, title),
              testInfo,
              `mobile-sheet-touch-${title.toLowerCase().replace(' ', '-')}-${label}`,
            );
          }
        }
      }
    } finally {
      const deletion = await page.request.delete(`/api/v1/characters/${character.id}`, { headers });
      expect(deletion.ok(), await deletion.text()).toBeTruthy();
    }
  });
});
