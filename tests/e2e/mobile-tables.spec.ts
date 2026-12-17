import { type Locator, type Page, expect } from '@playwright/test';
import { test } from './authenticated-fixture';
import { expectCharacterNavigationReady, selectCharacterSection } from './character-navigation';
import { captureReviewScreenshot } from './review-artifacts';
import { expectHeadingLabelsShareLine, expectSingleLineNamesMeetValues } from './table-alignment';

/**
 * Sheet collection tables on touch screens: heading sort/filter controls, level
 * chips and row actions stay reachable without hover or a keyboard, and no
 * table forces horizontal scrolling. One account and page cover every width.
 */
test.use({
  hasTouch: true,
  isMobile: true,
  viewport: { width: 390, height: 800 },
  serviceWorkers: 'block',
});

// Phones, the sm (640px) and lg (1024px) table breakpoints either side, and
// tablet widths where the pointer is still coarse.
const PORTRAIT = [320, 375, 390, 639, 640, 641, 767, 768, 1023, 1024, 1025];
const LANDSCAPE = [
  { width: 568, height: 320 },
  { width: 844, height: 390 },
];
const LONG = 'Highland'.repeat(20); // Schema-supported 160-character unbroken name.
const SHOT_WIDTHS = new Set([320, 390, 639, 640, 1024]);

type Point = { x: number; y: number };

async function box(locator: Locator) {
  await expect(locator).toBeVisible();
  const rect = await locator.boundingBox();
  if (!rect) throw new Error('Visible element has no bounding box');
  return rect;
}

async function center(locator: Locator) {
  // Keep the element clear of the fixed header and the navigation button.
  await locator.evaluate((element) => element.scrollIntoView({ block: 'center' }));
}

/** The topmost element at each offset from the control's edges is the control itself. */
async function expectHitArea(
  locator: Locator,
  offsets: readonly ('above' | 'below' | 'left' | 'right')[],
  distance = 6,
) {
  await center(locator);
  const rect = await box(locator);
  const middle: Point = { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 };
  for (const side of offsets) {
    const point =
      side === 'above'
        ? { x: middle.x, y: rect.y - distance }
        : side === 'below'
          ? { x: middle.x, y: rect.y + rect.height + distance }
          : side === 'left'
            ? { x: rect.x - distance, y: middle.y }
            : { x: rect.x + rect.width + distance, y: middle.y };
    // Names what took the touch instead, or null when the control did.
    const other = await locator.evaluate((element, { x, y }) => {
      const hit = document.elementFromPoint(x, y);
      const button = hit?.closest('button');
      if (button === element) return null;
      return button?.getAttribute('aria-label') ?? hit?.tagName ?? 'nothing';
    }, point);
    const name = await locator.getAttribute('aria-label');
    expect(other, `${name} receives a touch ${distance}px ${side} its visible edge`).toBeNull();
  }
}

/** Every tap inside the control's visible box reaches the control, never a neighbor's touch area. */
async function expectOwnsBox(locator: Locator) {
  await center(locator);
  const rect = await box(locator);
  const inset = Math.min(2, rect.width / 4, rect.height / 4);
  // Hit testing follows rounded corners, so corner samples sit just inside the
  // curve; edge midpoints keep the 2px inset.
  const radius = await locator.evaluate((element) =>
    Number.parseFloat(getComputedStyle(element).borderTopLeftRadius),
  );
  const corner = Math.min(
    Math.max(inset, radius * (1 - Math.SQRT1_2) + 1),
    rect.width / 4,
    rect.height / 4,
  );
  const xs = [rect.x + corner, rect.x + rect.width - corner];
  const ys = [rect.y + corner, rect.y + rect.height - corner];
  const middle = { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 };
  const points = [
    ...xs.flatMap((x) => ys.map((y) => ({ x, y }))),
    { x: middle.x, y: rect.y + inset },
    { x: middle.x, y: rect.y + rect.height - inset },
    { x: rect.x + inset, y: middle.y },
    { x: rect.x + rect.width - inset, y: middle.y },
    middle,
  ];
  // Each miss names what took the tap, so an overlapping touch area is identifiable.
  const missed = await locator.evaluate(
    (element, samples) =>
      samples.flatMap(({ x, y }) => {
        const hit = document.elementFromPoint(x, y);
        if (hit?.closest('button') === element) return [];
        const owner = hit?.closest('button')?.getAttribute('aria-label') ?? hit?.tagName ?? null;
        return [{ x, y, hit: owner }];
      }),
    points,
  );
  const name = await locator.getAttribute('aria-label');
  expect(missed, `${name} owns every point of its visible box`).toEqual([]);
}

async function expectEveryVisibleOwnsBox(locator: Locator) {
  const count = await locator.count();
  for (let index = 0; index < count; index += 1) {
    const control = locator.nth(index);
    if (await control.isVisible()) await expectOwnsBox(control);
  }
}

/**
 * A heading's sort button and funnel each own their visible box. When the funnel
 * wraps under the sort button, the sort button keeps the touch area above it,
 * the funnel the one below, and a tap between them still reaches one of them.
 */
async function expectHeadingTargets(table: Locator, label: string) {
  const sort = table.getByRole('button', { name: `Sort by ${label}`, exact: true });
  const filter = table.getByRole('button', { name: `Filter ${label}`, exact: true });
  await expectOwnsBox(sort);
  await expectOwnsBox(filter);
  const sortBox = await box(sort);
  const filterBox = await box(filter);
  if (filterBox.y >= sortBox.y + sortBox.height - 0.5) {
    await expectHitArea(sort, ['above']);
    await expectHitArea(filter, ['below']);
    const between = {
      x: filterBox.x + filterBox.width / 2,
      y: (sortBox.y + sortBox.height + filterBox.y) / 2,
    };
    const reached = await filter.evaluate((element, { x, y }) => {
      const hit = document.elementFromPoint(x, y)?.closest('button');
      return hit === element || hit?.getAttribute('aria-label')?.startsWith('Sort by ') === true;
    }, between);
    expect(reached, `the gap between Sort by ${label} and its funnel is tappable`).toBe(true);
  } else {
    await expectHitArea(sort, ['above', 'below']);
    await expectHitArea(filter, ['above', 'below']);
  }
}

async function expectTarget(locator: Locator, width = 44) {
  const rect = await box(locator);
  expect(rect.width, 'target width').toBeGreaterThanOrEqual(width - 0.5);
  expect(rect.height, 'target height').toBeGreaterThanOrEqual(43.5);
}

async function expectWithin(inner: Locator, outer: Locator) {
  const child = await box(inner);
  const parent = await box(outer);
  expect(child.x).toBeGreaterThanOrEqual(parent.x - 0.5);
  expect(child.x + child.width).toBeLessThanOrEqual(parent.x + parent.width + 0.5);
}

async function expectNoHorizontalScroll(page: Page, table: Locator) {
  await expect
    .poll(() => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
    .toBe(true);
  const rect = await box(table);
  const width = page.viewportSize()?.width ?? 0;
  expect(rect.x).toBeGreaterThanOrEqual(-0.5);
  expect(rect.x + rect.width).toBeLessThanOrEqual(width + 0.5);
}

/** Creates fixtures through the API as the fixture's signed-in worker account. */
function creator(page: Page) {
  return async (path: string, data: object) => {
    const accessToken = await page.evaluate(
      () => JSON.parse(localStorage.getItem('gpc.tokenPair.v1') ?? '{}').accessToken as string,
    );
    const response = await page.request.post(`/api/v1${path}`, {
      headers: { authorization: `Bearer ${accessToken}` },
      data,
    });
    expect(response.ok(), await response.text()).toBeTruthy();
    return response.json();
  };
}

test('collection tables keep touch-sized sort, filter, roll and edit targets without horizontal scrolling', async ({
  page,
}) => {
  test.setTimeout(300_000);
  const create = creator(page);
  const character = await create('/characters', {
    name: 'Coarse table audit with a deliberately long character name',
  });
  const path = `/characters/${character.id}`;
  await create(`${path}/skills`, {
    name: 'Broadsword',
    attribute: 'DX',
    difficulty: 'A',
    points: 4,
  });
  await create(`${path}/skills`, { name: LONG, attribute: 'IQ', difficulty: 'H', points: 12 });
  await create(`${path}/traits`, {
    kind: 'perk',
    name: LONG,
    points: 1,
    modifiers: [],
    customEffects: [],
  });
  await create(`${path}/languages`, {
    name: LONG,
    spokenFluency: 'accented',
    writtenFluency: 'broken',
    points: 3,
  });
  await create(`${path}/techniques`, {
    name: 'Highland defense',
    defaultSkillName: 'Broadsword',
    difficulty: 'H',
    defaultModifier: -4,
    points: 3,
  });
  await create(`${path}/inventory`, { name: LONG, worn: true, weightLbs: 1, cost: 10 });
  await create(`${path}/inventory`, { name: 'Lantern', worn: true, weightLbs: 2, cost: 20 });
  await page.goto(path);
  await expectCharacterNavigationReady(page);

  const skills = page.getByRole('table', { name: 'Skills', exact: true });
  const languages = page.getByRole('table', { name: 'Languages', exact: true });
  const techniques = page.getByRole('table', { name: 'Techniques', exact: true });
  const traits = page.getByRole('table', { name: 'Traits', exact: true });
  const inventory = page.getByRole('table', { name: 'Carried inventory', exact: true });

  for (const width of PORTRAIT) {
    await page.setViewportSize({ width, height: 800 });

    await selectCharacterSection(page, 'Skills');
    await expectNoHorizontalScroll(page, skills);
    await expectNoHorizontalScroll(page, languages);
    await expectNoHorizontalScroll(page, techniques);
    for (const table of [skills, languages, techniques]) {
      await expectHeadingLabelsShareLine(table);
    }
    // A one-line name centers on its 44px pencil and level chip, not above them.
    const singleLineSkills = await expectSingleLineNamesMeetValues(skills);
    if (width >= 640) expect(singleLineSkills, 'one-line skill rows').toBeGreaterThan(0);
    // Heading controls take touches in the heading padding around them.
    await expectHeadingTargets(skills, 'Skill');
    const skillFilter = skills.getByRole('button', { name: 'Filter Skill', exact: true });
    // Sideways it reaches into the wider touch gap, not the sort button.
    await expectHitArea(skillFilter, ['left', 'right'], 4);
    // Narrow numeric headings wrap the funnel under the sort button.
    await expectHeadingTargets(skills, 'Points');
    await expectHeadingTargets(skills, 'Level');
    await expectEveryVisibleOwnsBox(skills.locator('thead button'));
    if (SHOT_WIDTHS.has(width)) {
      // A tap just inside the sort button's lower edge sorts; one just inside
      // the funnel's upper edge filters. Neither touch area takes the other's.
      const levelSort = skills.getByRole('button', { name: 'Sort by Level', exact: true });
      const levelHeading = levelSort.locator('xpath=ancestor::th[1]');
      const before = await levelHeading.getAttribute('aria-sort');
      await center(levelSort);
      const sortBox = await box(levelSort);
      await page.touchscreen.tap(sortBox.x + sortBox.width / 2, sortBox.y + sortBox.height - 2);
      await expect(levelHeading).not.toHaveAttribute('aria-sort', before ?? 'none');
      await expect(page.getByRole('dialog')).toHaveCount(0);
      const levelFilter = skills.getByRole('button', { name: 'Filter Level', exact: true });
      await center(levelFilter);
      const filterBox = await box(levelFilter);
      const sorted = await levelHeading.getAttribute('aria-sort');
      await page.touchscreen.tap(filterBox.x + filterBox.width / 2, filterBox.y + 2);
      const dialog = page.getByRole('dialog', { name: 'Filter Level', exact: true });
      await expect(dialog).toBeVisible();
      await expect(levelHeading).toHaveAttribute('aria-sort', sorted ?? 'none');
      await dialog.getByRole('button', { name: 'Close filter', exact: true }).tap();
      await expect(dialog).toBeHidden();
    }
    // A level chip rolls from a 44px-tall touch area that stays in its own
    // cell, so neighboring rows' chips keep every point of their own box.
    const roll = skills.getByRole('button', { name: 'Roll Broadsword', exact: true });
    await expectHitArea(roll, ['above', 'below']);
    await expectWithin(roll, skills);
    await expectOwnsBox(roll);
    await expectOwnsBox(skills.getByRole('button', { name: `Roll ${LONG}`, exact: true }));
    // The pencil keeps 44px on a coarse pointer above the phone breakpoint too.
    const pencil = skills.getByRole('button', { name: `Edit ${LONG}`, exact: true });
    await expectTarget(pencil);
    await expectWithin(pencil, skills);
    await expectOwnsBox(pencil);

    // Edit and Done fit their action column instead of spilling past the table.
    const languageEdit = languages.getByRole('button', { name: `Edit ${LONG}`, exact: true });
    await center(languageEdit);
    await expectWithin(languageEdit, languages);
    await languageEdit.tap();
    const languageDone = languages.getByRole('button', { name: `Close ${LONG}`, exact: true });
    await expect(languageDone).toHaveText(/Done/);
    await expectWithin(languageDone, languages);
    await expectNoHorizontalScroll(page, languages);
    await languageDone.tap();
    const techniqueEdit = techniques.getByRole('button', {
      name: 'Edit Highland defense',
      exact: true,
    });
    await center(techniqueEdit);
    await expectWithin(techniqueEdit, techniques);
    await techniqueEdit.tap();
    const techniqueDone = techniques.getByRole('button', {
      name: 'Close Highland defense',
      exact: true,
    });
    await expectWithin(techniqueDone, techniques);
    const techniqueRoll = techniques.getByRole('button', {
      name: 'Roll Highland defense',
      exact: true,
    });
    await expectHitArea(techniqueRoll, ['above', 'below']);
    // The roll's touch area ends at its cell edge, clear of the Done button.
    await expectOwnsBox(techniqueRoll);
    await expectOwnsBox(techniqueDone);
    await techniqueDone.tap();
    if (SHOT_WIDTHS.has(width)) {
      // A viewport capture: a full-page one resizes the emulated mobile viewport.
      await center(languages);
      await captureReviewScreenshot(page, {
        path: `test-results/mobile-tables-skills-${width}.png`,
      });
    }

    await selectCharacterSection(page, 'Traits');
    await expectNoHorizontalScroll(page, traits);
    await expectHeadingLabelsShareLine(traits);
    await expectHitArea(traits.getByRole('button', { name: 'Filter Trait', exact: true }), [
      'above',
      'below',
    ]);
    await expectTarget(traits.getByRole('button', { name: `Edit ${LONG}`, exact: true }));

    await selectCharacterSection(page, 'Inventory');
    await expectNoHorizontalScroll(page, inventory);
    await expectHeadingLabelsShareLine(inventory);
    // Compact headings have no padding: a funnel's side touch area must not
    // reach the previous heading's sort button.
    for (const label of ['Qty', 'Wt', 'Cost']) await expectHeadingTargets(inventory, label);
    await expectEveryVisibleOwnsBox(inventory.locator('thead button'));
    const weightFilter = inventory.getByRole('button', { name: 'Filter Wt', exact: true });
    // The touch area never covers the first item row.
    const heading = await box(inventory.locator('thead'));
    const filterBox = await box(weightFilter);
    expect(filterBox.y + filterBox.height + 8).toBeLessThanOrEqual(
      heading.y + heading.height + 0.5,
    );
    if (SHOT_WIDTHS.has(width)) {
      await captureReviewScreenshot(page, {
        path: `test-results/mobile-tables-inventory-${width}.png`,
      });
    }
  }

  for (const viewport of LANDSCAPE) {
    await page.setViewportSize(viewport);
    await selectCharacterSection(page, 'Skills');
    await expectNoHorizontalScroll(page, skills);
    await expectNoHorizontalScroll(page, techniques);
    await expectWithin(
      techniques.getByRole('button', { name: 'Edit Highland defense', exact: true }),
      techniques,
    );
    await center(skills);
    await captureReviewScreenshot(page, {
      path: `test-results/mobile-tables-landscape-${viewport.width}x${viewport.height}.png`,
    });
    await selectCharacterSection(page, 'Inventory');
    await expectNoHorizontalScroll(page, inventory);
  }
});

test('a column filter opens, applies and clears by touch without raising the keyboard', async ({
  page,
}) => {
  const create = creator(page);
  const character = await create('/characters', { name: 'Touch filter audit' });
  const path = `/characters/${character.id}`;
  await create(`${path}/skills`, {
    name: 'Broadsword',
    attribute: 'DX',
    difficulty: 'A',
    points: 4,
  });
  await create(`${path}/skills`, { name: LONG, attribute: 'IQ', difficulty: 'H', points: 12 });
  await page.goto(path);
  await selectCharacterSection(page, 'Skills');
  const skills = page.getByRole('table', { name: 'Skills', exact: true });
  const longRow = skills.getByRole('rowgroup', { name: LONG, exact: true });

  for (const width of [320, 390, 640]) {
    await page.setViewportSize({ width, height: 800 });
    const trigger = skills.getByRole('button', { name: 'Filter Skill', exact: true });
    await center(trigger);
    // Tap just above the 20px funnel, inside its touch area.
    const rect = await box(trigger);
    await page.touchscreen.tap(rect.x + rect.width / 2, rect.y - 6);
    const dialog = page.getByRole('dialog', { name: 'Filter Skill', exact: true });
    await expect(dialog).toBeVisible();
    // The dialog takes focus so no on-screen keyboard covers the values.
    await expect(dialog).toBeFocused();
    await expect(dialog.getByRole('searchbox', { name: 'Search Skill values' })).not.toBeFocused();
    const dialogBox = await box(dialog);
    expect(dialogBox.x).toBeGreaterThanOrEqual(-0.5);
    expect(dialogBox.x + dialogBox.width).toBeLessThanOrEqual(width + 0.5);
    expect(dialogBox.y + dialogBox.height).toBeLessThanOrEqual(800.5);
    const close = dialog.getByRole('button', { name: 'Close filter', exact: true });
    await expectTarget(close);
    await expectTarget(dialog.getByRole('button', { name: 'Clear column filter', exact: true }), 0);
    const option = dialog.getByRole('checkbox', { name: 'Broadsword', exact: true });
    const optionRow = option.locator('xpath=ancestor::label[1]');
    await expectTarget(optionRow, 0);
    if (width === 320) {
      await captureReviewScreenshot(page, { path: 'test-results/mobile-tables-filter-320.png' });
    }
    await optionRow.tap();
    await expect(option).toBeChecked();
    await expect(longRow).toBeHidden();
    await close.tap();
    await expect(dialog).toBeHidden();
    const chip = page.getByRole('button', {
      name: 'Remove filter Skill: Broadsword',
      exact: true,
    });
    await expectTarget(chip, 0);
    await chip.tap();
    await expect(chip).toBeHidden();
    await expect(longRow).toBeVisible();
  }
});
