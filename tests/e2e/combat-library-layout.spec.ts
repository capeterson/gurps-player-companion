import { type Locator, type Page, expect, test } from '@playwright/test';
import { expectCharacterNavigationReady, selectCharacterSection } from './character-navigation';
import {
  addEntry,
  descriptionField,
  entryRow,
  expectInViewport,
  editor as libraryEditor,
  nameField,
  saveEntry,
  storedEntry,
  writeRule,
} from './library-editor';
import { attachReviewScreenshot } from './review-artifacts';

async function register(page: Page) {
  await page.goto('/register');
  await page
    .getByLabel(/email/i)
    .fill(`compact-library-${Date.now()}-${Math.random().toString(36).slice(2)}@example.com`);
  await page.getByLabel(/display name/i).fill('Layout player');
  await page.getByLabel(/^password\b/i).fill('CorrectHorseBatteryStaple1');
  await page.getByRole('button', { name: /create account/i }).click();
  await expect(page).toHaveURL(/(\/|\/characters)$/, { timeout: 15_000 });
}
async function api(page: Page, path: string, data: object) {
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

type Rect = { x: number; y: number; width: number; height: number };

// One browser round trip reads every rect; the math is asserted in Node.
async function expectVisibleRangeLabelsAligned(panel: Locator, slider: Locator) {
  await expect(slider).toBeVisible();
  // Real Playwright box kept as a cross-check against the in-page rects.
  const sliderBox = await slider.boundingBox();
  expect(sliderBox).not.toBeNull();
  if (!sliderBox) return;

  await expect(async () => {
    const snapshot = await panel.evaluate(
      (root, sliderEl) => {
        const toRect = (r: DOMRect): Rect => ({
          x: r.x,
          y: r.y,
          width: r.width,
          height: r.height,
        });
        const visible = (el: Element) =>
          el.checkVisibility({ opacityProperty: true, visibilityProperty: true });
        const input = sliderEl as HTMLInputElement;
        const labels = [...root.querySelectorAll('[data-range-label]')].map((label) => {
          const value = label.getAttribute('data-range-label');
          const markers = root.querySelectorAll(`[data-range-point="${value}"]`);
          return {
            value: Number(value),
            anchor: label.getAttribute('data-range-anchor'),
            visible: visible(label),
            rect: toRect(label.getBoundingClientRect()),
            markerCount: markers.length,
            markerVisible: markers.length === 1 && visible(markers[0]),
            markerRect: markers.length === 1 ? toRect(markers[0].getBoundingClientRect()) : null,
          };
        });
        return {
          min: Number(input.getAttribute('min')),
          max: Number(input.getAttribute('max')),
          sliderRect: toRect(input.getBoundingClientRect()),
          labels,
        };
      },
      await slider.elementHandle(),
    );

    expect(Number.isFinite(snapshot.min) && Number.isFinite(snapshot.max)).toBe(true);
    expect(snapshot.max).toBeGreaterThan(snapshot.min);
    expect(snapshot.labels.length).toBeGreaterThan(0);
    expect(Math.abs(snapshot.sliderRect.x - sliderBox.x)).toBeLessThanOrEqual(1);
    expect(Math.abs(snapshot.sliderRect.width - sliderBox.width)).toBeLessThanOrEqual(1);

    const thumbRadius = snapshot.sliderRect.height / 2;
    const usableWidth = snapshot.sliderRect.width - 2 * thumbRadius;
    for (const label of snapshot.labels) {
      expect(Number.isFinite(label.value)).toBe(true);
      expect(label.visible).toBe(true);
      expect(label.rect.width).toBeGreaterThan(0);
      expect(label.rect.height).toBeGreaterThan(0);
      expect(label.markerCount).toBe(1);
      expect(label.markerVisible).toBe(true);
      expect(label.anchor).not.toBeNull();
      if (!label.markerRect) continue;

      const percent = (label.value - snapshot.min) / (snapshot.max - snapshot.min);
      const expectedX = snapshot.sliderRect.x + thumbRadius + percent * usableWidth;
      const markerCenter = label.markerRect.x + label.markerRect.width / 2;
      const labelAnchor =
        label.anchor === 'start'
          ? label.rect.x
          : label.anchor === 'end'
            ? label.rect.x + label.rect.width
            : label.rect.x + label.rect.width / 2;
      expect(Math.abs(markerCenter - expectedX)).toBeLessThanOrEqual(1);
      expect(Math.abs(labelAnchor - expectedX)).toBeLessThanOrEqual(1);
    }

    for (let first = 0; first < snapshot.labels.length; first += 1) {
      for (let second = first + 1; second < snapshot.labels.length; second += 1) {
        const a = snapshot.labels[first].rect;
        const b = snapshot.labels[second].rect;
        const overlap =
          a.x < b.x + b.width &&
          b.x < a.x + a.width &&
          a.y < b.y + b.height &&
          b.y < a.y + a.height;
        expect(overlap).toBe(false);
      }
    }
  }).toPass({ timeout: 2000 });
}

async function expectCurrentStatusPoolPanelAt(page: Page, width: number) {
  await page.setViewportSize({ width, height: 568 });
  await page.keyboard.press('Escape');
  await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));

  const bar = page.getByRole('complementary', { name: 'Current Status' });
  await expect(bar).toBeVisible();
  // From 1280px the controls sit directly in the header row, so the landmark
  // has no box of its own; assert the HP control instead.
  const barBox =
    width < 1280
      ? await bar.boundingBox()
      : await bar.getByRole('button', { name: /^Adjust HP,/ }).boundingBox();
  expect(barBox).not.toBeNull();

  for (const pool of ['HP', 'FP'] as const) {
    const trigger = bar.getByRole('button', { name: `Adjust ${pool}` });
    await trigger.click();
    const panel = page.getByRole('group', { name: `${pool} adjustment` });
    await expect(panel).toBeVisible();
    await expect(page.getByRole('group', { name: / adjustment$/ })).toHaveCount(1);
    await expectVisibleRangeLabelsAligned(
      panel,
      panel.getByRole('slider', { name: `Set ${pool}` }),
    );

    const decrease = panel.getByRole('button', {
      name: `Decrease ${pool} by 1`,
    });
    const increase = panel.getByRole('button', {
      name: `Increase ${pool} by 1`,
    });
    await expect(decrease).toBeVisible();
    await expect(increase).toBeVisible();

    const [triggerBox, panelBox, decreaseBox, increaseBox] = await Promise.all([
      trigger.boundingBox(),
      panel.boundingBox(),
      decrease.boundingBox(),
      increase.boundingBox(),
    ]);
    expect(triggerBox).not.toBeNull();
    expect(panelBox).not.toBeNull();
    expect(decreaseBox).not.toBeNull();
    expect(increaseBox).not.toBeNull();
    if (barBox && triggerBox && panelBox && decreaseBox && increaseBox) {
      expect(panelBox.x).toBeGreaterThanOrEqual(0);
      expect(panelBox.x + panelBox.width).toBeLessThanOrEqual(width);
      // From 1280px the pool opens under its trigger at the single header
      // row's bottom edge; it may cover the status strip below the row.
      const panelFloor = width < 1280 ? barBox.y + barBox.height : triggerBox.y + triggerBox.height;
      expect(panelBox.y).toBeGreaterThanOrEqual(panelFloor);
      expect(panelBox.y + panelBox.height).toBeLessThanOrEqual(568);
      if (width < 1280) {
        expect(Math.abs(panelBox.x + panelBox.width / 2 - width / 2)).toBeLessThanOrEqual(1);
      } else {
        // The shared overlay helper shifts an anchored panel when it would
        // cross the viewport's 8px safety margin.
        const expectedX = Math.max(8, Math.min(triggerBox.x, width - 8 - panelBox.width));
        expect(Math.abs(panelBox.x - expectedX)).toBeLessThanOrEqual(1);
        const triggerGap = panelBox.y - (triggerBox.y + triggerBox.height);
        expect(triggerGap).toBeGreaterThanOrEqual(0);
        // 13px reaches the single-row header's bottom edge (mt-[13px]).
        expect(triggerGap).toBeLessThanOrEqual(13);
      }
      for (const buttonBox of [decreaseBox, increaseBox]) {
        expect(buttonBox.width).toBeGreaterThanOrEqual(44);
        expect(buttonBox.height).toBeGreaterThanOrEqual(44);
        expect(buttonBox.x).toBeGreaterThanOrEqual(panelBox.x);
        expect(buttonBox.x + buttonBox.width).toBeLessThanOrEqual(panelBox.x + panelBox.width);
      }
    }
  }
}

// One test per width keeps each run well inside the default budget.
for (const width of [320, 1280]) {
  test(`Current Status stays available and combat stays compact at ${width}px`, async ({
    page,
  }, testInfo) => {
    test.setTimeout(90_000);
    await page.setViewportSize({ width: 1280, height: 900 });
    await register(page);
    await page.goto('/settings');
    const statusHeaderPreference = page.getByRole('checkbox', { name: 'Show status header' });
    await expect(statusHeaderPreference).not.toBeChecked();
    await statusHeaderPreference.check();

    await page.setViewportSize({ width, height: 900 });
    const character = await api(page, '/characters', {
      name: `Compact hero ${width}`,
      st: 15,
      ht: 15,
    });
    await api(page, `/characters/${character.id}/inventory`, {
      name: 'Deflect vest',
      worn: true,
      equipped: true,
      isArmor: true,
      armor: { locations: ['torso'], dr: 4, db: 2, frontOnly: true },
    });
    await api(page, `/characters/${character.id}/inventory`, {
      name: 'Buckler',
      worn: true,
      equipped: true,
      weaponData: { db: 1, skill: 'Shield', wieldedSide: 'left' },
    });
    await page.goto(`/characters/${character.id}`);
    const attributes = page.getByRole('heading', { name: 'Attributes', exact: true });
    // The sheet opens on Overview; wait for it to render before asserting.
    await expectCharacterNavigationReady(page);
    await expect(attributes).toBeVisible();
    await expect(page.getByRole('region', { name: 'Incoming attack' })).toHaveCount(0);
    await expect(page.getByRole('button', { name: /^Sheet overview/ })).toHaveCount(0);
    const attributesBox = await attributes.boundingBox();
    const identity = page.getByRole('heading', { name: 'Identity', exact: true });
    await expect(identity).toBeVisible();
    const identityBox = await identity.boundingBox();
    expect(attributesBox).not.toBeNull();
    expect(identityBox).not.toBeNull();
    if (attributesBox && identityBox) expect(attributesBox.y).toBeLessThan(identityBox.y);
    const status = page.getByRole('complementary', { name: 'Current Status' });
    await expect(status).toBeVisible();
    await expect(status.getByRole('button', { name: /^Adjust HP,/ })).toBeVisible();
    await expect(status.getByRole('button', { name: /^Adjust FP,/ })).toBeVisible();
    await expect(page.getByRole('group', { name: 'Character description' })).toBeVisible();
    await expect(page.getByText('Description', { exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Edit description', exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Bold', exact: true })).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Notes', exact: true })).toHaveCount(0);
    await page.getByRole('button', { name: 'Edit description', exact: true }).click();
    await page.getByRole('button', { name: 'Edit raw markdown', exact: true }).click();
    await page
      .getByRole('textbox', { name: 'description', exact: true })
      .fill('**Field guide** description');
    await page.getByRole('button', { name: 'Done editing description', exact: true }).click();
    await expect(
      page
        .getByRole('group', { name: 'Character description' })
        .locator('.markdown-body strong')
        .first(),
    ).toHaveText('Field guide');
    await selectCharacterSection(page, 'Combat');
    await expect(page.getByRole('heading', { name: 'Attributes', exact: true })).toHaveCount(0);
    await expect(status).toBeVisible();
    await expect(page.getByRole('group', { name: 'Hit points', exact: true })).toHaveCount(0);
    const incomingAttack = page.getByRole('region', { name: 'Incoming attack' });
    await expect(incomingAttack).toBeVisible();
    const attackFold = page.getByRole('button', { name: 'Incoming attack' });
    await expect(attackFold).toHaveAttribute('aria-expanded', 'true');
    await expect(page.getByRole('list', { name: 'Defenses' })).toBeVisible();
    await attackFold.click();
    await expect(page.getByRole('list', { name: 'Defenses' })).toBeHidden();
    await expect(page.getByLabel('Armor facing')).toBeHidden();
    await attackFold.click();
    await expect(page.getByRole('list', { name: 'Defenses' })).toBeVisible();
    await expect(page.getByLabel('Armor facing')).toBeVisible();
    await expect(page.getByLabel('Armor facing')).toHaveText('Front view');
    await expect(
      incomingAttack.getByRole('combobox', { name: /Hit location|Armor facing/ }),
    ).toHaveCount(0);
    const arm = incomingAttack.getByRole('button', { name: /^Right Arm, DR/ });
    await arm.press('Enter');
    await expect(arm).toHaveAttribute('aria-pressed', 'true');
    await incomingAttack.getByRole('button', { name: /^Torso, DR/ }).press('Space');
    await expect(arm).toHaveAttribute('aria-pressed', 'false');
    await expect(page.getByText('Active defenses', { exact: true })).toBeVisible();
    const defenses = incomingAttack.getByRole('list', { name: 'Defenses' });
    await expect(incomingAttack.getByRole('table')).toHaveCount(0);
    await expect(incomingAttack.getByRole('combobox', { name: 'Armor penetration' })).toBeHidden();
    await defenses.getByText('Basic Speed').click();
    await expect(defenses.getByText(/Base .*DB \+3/)).toBeVisible();
    await defenses.getByText('Basic Speed').click();
    const bonus = incomingAttack.getByText('Defense bonus +3');
    await bonus.click();
    await expect(
      incomingAttack.getByText(/2 armor DB/).getByRole('link', { name: 'Deflect vest' }),
    ).toBeVisible();
    await bonus.click();
    await incomingAttack.getByText('Injury rules').click();
    await expect(incomingAttack.getByText(/Location modifiers replace/)).toBeVisible();
    await incomingAttack.getByText('Injury rules').click();
    await incomingAttack
      .locator('.armor-defenses')
      .evaluate((node) => node.scrollIntoView({ block: 'center' }));
    await attachReviewScreenshot(page, testInfo, `gameplay-defenses-${width}`);
    for (const removedText of [
      'Select a zone or use Hit location. Hatched zones have no DR.',
      'Choose a defense score to roll it, or continue to damage if the attack hits.',
      'Double defense grants a second, different defense after the first fails; it adds no numerical bonus.',
    ]) {
      await expect(page.getByText(removedText, { exact: false })).toHaveCount(0);
    }
    if (width === 320) {
      const figure = incomingAttack.getByRole('group', { name: /^Armor locations/ });
      const gutter = await figure.evaluate((node) => window.innerWidth - node.clientWidth);
      for (const boundaryWidth of [
        320,
        gutter + 359,
        gutter + 360,
        gutter + 361,
        599,
        600,
        601,
        899,
        900,
        901,
        1199,
        1200,
        1201,
      ]) {
        await page.setViewportSize({ width: boundaryWidth, height: 900 });
        if (boundaryWidth <= gutter + 361 || boundaryWidth >= 1199) {
          await attachReviewScreenshot(figure, testInfo, `incoming-map-${boundaryWidth}`);
        }
        const labels = incomingAttack.getByRole('button', { name: /, DR / });
        await expect(labels).toHaveCount(15);
        const boxes = await labels.evaluateAll((nodes) =>
          nodes.map((n) => n.getBoundingClientRect().toJSON()),
        );
        for (const [index, box] of boxes.entries()) {
          expect(box.left).toBeGreaterThanOrEqual(0);
          expect(box.right).toBeLessThanOrEqual(boundaryWidth);
          expect(box.height).toBeGreaterThanOrEqual(44);
          for (const other of boxes.slice(index + 1)) {
            expect(
              box.right <= other.left ||
                other.right <= box.left ||
                box.bottom <= other.top ||
                other.bottom <= box.top,
            ).toBe(true);
          }
        }
        const viewport = defenses.locator('..');
        const score = defenses.getByRole('button', { name: /^Dodge \d+$/ });
        await expect(score).toBeVisible();
        const [viewportBox, scoreBox] = await Promise.all([
          viewport.boundingBox(),
          score.boundingBox(),
        ]);
        expect(viewportBox).not.toBeNull();
        expect(scoreBox).not.toBeNull();
        if (viewportBox && scoreBox) {
          expect(scoreBox.x).toBeGreaterThanOrEqual(viewportBox.x);
          expect(scoreBox.x + scoreBox.width).toBeLessThanOrEqual(
            viewportBox.x + viewportBox.width,
          );
        }
      }
      await page.setViewportSize({ width, height: 900 });
    }
    await incomingAttack.getByRole('button', { name: /^Dodge \d+$/ }).click();
    await expect(incomingAttack.getByText(/Selected defense: Dodge/)).toBeVisible();
    await page.keyboard.press('Escape');
    const frontDodge = Number(
      (
        await incomingAttack.getByRole('button', { name: /^Dodge \d+$/ }).getAttribute('aria-label')
      )?.match(/\d+$/)?.[0],
    );
    await page.getByRole('button', { name: 'Rotate to right view' }).click();
    await page.getByRole('button', { name: 'Rotate to back view' }).click();
    await expect(incomingAttack.getByText(/Selected defense: Dodge/)).toHaveCount(0);
    const backDodge = Number(
      (
        await incomingAttack.getByRole('button', { name: /^Dodge \d+$/ }).getAttribute('aria-label')
      )?.match(/\d+$/)?.[0],
    );
    expect(frontDodge - backDodge).toBe(1);
    await incomingAttack.getByRole('button', { name: /Incoming damage…/ }).click();
    const damageDialog = page.getByRole('dialog', { name: 'Incoming damage' });
    await expect(damageDialog.getByLabel('Incoming attack context')).toContainText(
      'Torso · back · Crushing (cr) · Normal DR',
    );
    await expect(damageDialog.getByLabel('Basic damage')).toBeVisible();
    await expect(damageDialog.getByRole('combobox')).toHaveCount(0);
    await damageDialog.getByRole('button', { name: 'Cancel' }).click();
    await incomingAttack.getByRole('button', { name: /^Dodge \d+$/ }).click();
    const defenseRoll = page.getByRole('dialog', { name: 'Roll Dodge' });
    await expect(defenseRoll.getByRole('button', { name: 'Incoming damage…' })).toHaveCount(0);
    const rollDefense = (face: number) =>
      defenseRoll.getByRole('button', { name: /Roll vs \d+/ }).evaluate((button, face) => {
        const original = crypto.getRandomValues;
        crypto.getRandomValues = (bytes) => {
          if (bytes instanceof Uint8Array && bytes.length === 3) {
            bytes.fill(face - 1);
            return bytes;
          }
          return original.call(crypto, bytes) as typeof bytes;
        };
        try {
          (button as HTMLButtonElement).click();
        } finally {
          crypto.getRandomValues = original;
        }
      }, face);
    await rollDefense(1);
    await expect(defenseRoll.getByText(/^Success · margin/)).toBeVisible();
    await expect(defenseRoll.getByRole('button', { name: 'Incoming damage…' })).toHaveCount(0);
    await defenseRoll.getByText('Close', { exact: true }).click();
    await incomingAttack.getByRole('button', { name: /^Dodge \d+$/ }).click();
    await rollDefense(6);
    await expect(defenseRoll.getByText(/^Failure · margin/)).toBeVisible();
    const failedDefenseDamage = defenseRoll.getByRole('button', { name: 'Incoming damage…' });
    await expect(failedDefenseDamage).toBeVisible();
    for (const visibleControl of [defenseRoll.locator('.card'), failedDefenseDamage]) {
      const box = await visibleControl.boundingBox();
      expect(box).not.toBeNull();
      if (box) {
        expect(box.x).toBeGreaterThanOrEqual(0);
        expect(box.y).toBeGreaterThanOrEqual(0);
        expect(box.x + box.width).toBeLessThanOrEqual(width);
        expect(box.y + box.height).toBeLessThanOrEqual(900);
      }
    }
    await failedDefenseDamage.click();
    await expect(defenseRoll).toHaveCount(0);
    await expect(damageDialog).toBeVisible();
    await expect(damageDialog.getByLabel('Incoming attack context')).toContainText(
      'Torso · back · Crushing (cr) · Normal DR',
    );
    await expect(damageDialog.getByText(`Selected defense: Dodge ${backDodge}.`)).toBeVisible();
    await expect(damageDialog.getByLabel('Basic damage')).toBeVisible();
    await damageDialog.getByRole('button', { name: 'Cancel' }).click();
    await expect(page.getByRole('rowgroup', { name: 'Move' })).toHaveCount(0);
    await expect(page.getByRole('combobox', { name: 'Defense order' })).toHaveCount(0);
    await expect(page.getByText('All locations and DR types', { exact: true })).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Custom effect', exact: true })).toHaveCount(0);
    await page
      .locator('header')
      .first()
      .getByRole('button', { name: 'Change maneuver, current None' })
      .click();
    await page
      .locator('header')
      .first()
      .getByRole('button', { name: 'Attack', exact: true })
      .click();
    await page.getByRole('button', { name: 'Declare', exact: true }).click();
    await expect(
      page
        .locator('header')
        .first()
        .getByRole('button', { name: 'Change maneuver, current Attack (Standard)' }),
    ).toBeVisible();
    await page
      .locator('header')
      .first()
      .getByRole('button', { name: 'Change conditions, current None' })
      .click();
    await page
      .locator('header')
      .first()
      .getByRole('button', { name: 'Stunned', exact: true })
      .click();
    await page.locator('header').first().getByRole('button', { name: 'Done', exact: true }).click();
    await expect(
      page
        .locator('header')
        .first()
        .getByRole('button', { name: 'Change conditions, current Stunned' }),
    ).toBeVisible();
    await expect(
      page.locator('header').first().getByRole('button', { name: 'Sleeping', exact: true }),
    ).toHaveCount(0);
    await page.reload();
    await expect(status).toBeVisible();
    await expect(
      page
        .locator('header')
        .first()
        .getByRole('button', { name: 'Change maneuver, current Attack (Standard)' }),
    ).toBeVisible();
    await selectCharacterSection(page, 'Combat');
    await expect(incomingAttack).toBeVisible();
    await expect(incomingAttack.getByRole('button', { name: /Incoming damage…/ })).toBeVisible();
    await expect
      .poll(() => page.evaluate(() => document.documentElement.scrollWidth))
      .toBeLessThanOrEqual(width);
    if (width === 320) {
      await page.setViewportSize({ width, height: 568 });
      await incomingAttack.scrollIntoViewIfNeeded();
      await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));

      const bar = page.getByRole('complementary', { name: 'Current Status' });
      await expect(bar).toBeVisible();
      await bar.getByRole('button', { name: /^Adjust HP,/ }).click();
      const hpPanel = page.getByRole('group', { name: 'HP adjustment' });
      await expect(hpPanel).toBeVisible();
      const [barBox, hpPanelBox] = await Promise.all([bar.boundingBox(), hpPanel.boundingBox()]);
      expect(barBox).not.toBeNull();
      expect(hpPanelBox).not.toBeNull();
      if (barBox && hpPanelBox) {
        const panelGap = hpPanelBox.y - (barBox.y + barBox.height);
        expect(panelGap).toBeGreaterThanOrEqual(0);
        expect(panelGap).toBeLessThanOrEqual(12);
      }
      const currentHp = hpPanel.getByLabel('Current HP');
      const decreaseHp = hpPanel.getByRole('button', {
        name: 'Decrease HP by 1',
      });
      const decreaseHpBox = await decreaseHp.boundingBox();
      expect(decreaseHpBox?.width).toBeGreaterThanOrEqual(44);
      expect(decreaseHpBox?.height).toBeGreaterThanOrEqual(44);
      const hpBefore = Number(await currentHp.textContent());
      await decreaseHp.click();
      await expect(currentHp).toHaveText(String(hpBefore - 1));
      await hpPanel.getByRole('button', { name: 'Increase HP by 1' }).click();
      await expect(currentHp).toHaveText(String(hpBefore));
      const slider = hpPanel.getByRole('slider', { name: 'Set HP' });
      await expectVisibleRangeLabelsAligned(hpPanel, slider);
      await expect
        .poll(async () => {
          const box = await hpPanel.boundingBox();
          return box
            ? box.x >= 0 && box.x + box.width <= width && box.y + box.height <= 568
            : false;
        })
        .toBe(true);

      await bar.getByRole('button', { name: /^Adjust FP,/ }).click();
      await expect(hpPanel).toHaveCount(0);
      const fpPanel = page.getByRole('group', { name: 'FP adjustment' });
      await expect(fpPanel).toBeVisible();
      const currentFp = fpPanel.getByLabel('Current FP');
      const fpBefore = Number(await currentFp.textContent());
      await fpPanel.getByRole('button', { name: 'Decrease FP by 1' }).click();
      await expect(currentFp).toHaveText(String(fpBefore - 1));
      await fpPanel.getByRole('button', { name: 'Increase FP by 1' }).click();
      await expect(currentFp).toHaveText(String(fpBefore));
      await expectVisibleRangeLabelsAligned(
        fpPanel,
        fpPanel.getByRole('slider', { name: 'Set FP' }),
      );
      await expect
        .poll(async () => {
          const box = await fpPanel.boundingBox();
          return box
            ? box.x >= 0 && box.x + box.width <= width && box.y + box.height <= 568
            : false;
        })
        .toBe(true);

      for (const breakpointWidth of [
        477, 575, 639, 640, 641, 768, 1023, 1024, 1025, 1279, 1280, 1281, 1440,
      ]) {
        await expectCurrentStatusPoolPanelAt(page, breakpointWidth);
      }
    }
  });
}

test('a campaign maneuver can be authored, declared, and cleared without inheriting a standard name', async ({
  page,
}, testInfo) => {
  test.setTimeout(60_000);
  await page.setViewportSize({ width: 390, height: 840 });
  await register(page);
  const campaign = await api(page, '/campaigns', { name: 'Training hall' });
  await page.goto(`/campaigns/${campaign.id}/library?section=maneuvers`);
  const edit = await addEntry(page, 'maneuver');
  await nameField(edit).fill('All-Out Attack');
  await writeRule(edit, 'Defenses: No Dodge');
  await writeRule(edit, 'Eligibility: Carry a practice lantern.');
  await attachReviewScreenshot(page, testInfo, 'campaign-maneuver-editor');
  await saveEntry(edit, 'Add maneuver');
  await expect
    .poll(
      async () => (await storedEntry(page, campaign.id, 'maneuvers', 'All-Out Attack'))?.mechanics,
    )
    .toEqual({ defense: { unavailable: ['dodge'] } });

  await page.goto('/settings');
  await page.getByRole('checkbox', { name: 'Show status header' }).check();
  const character = await api(page, '/characters', {
    name: 'Practice scout',
    campaignId: campaign.id,
  });
  await api(page, `/characters/${character.id}/skills`, {
    name: 'Broadsword',
    attribute: 'DX',
    difficulty: 'A',
    points: 4,
  });
  await api(page, `/characters/${character.id}/inventory`, {
    name: 'Practice blade',
    worn: true,
    equipped: true,
    weaponData: { damage: 'sw cut', skill: 'Broadsword', parry: '0' },
  });
  await page.goto(`/characters/${character.id}`);
  await expectCharacterNavigationReady(page);
  await selectCharacterSection(page, 'Combat');
  const controls = page.getByRole('complementary', { name: 'Current Status' });
  const trigger = controls.getByRole('button', { name: /^Change maneuver,/ });
  const defenses = page.getByRole('list', { name: 'Defenses' });
  const dodge = defenses.getByRole('button', { name: /^Dodge \d/ });
  const parry = defenses.getByRole('button', { name: /^Parry.*\d/ });
  await expect(dodge).toBeVisible();
  await expect(parry).toBeVisible();
  await trigger.click();
  const panel = page.getByRole('heading', { name: 'Maneuver', exact: true }).locator('xpath=..');
  await expect(panel.getByRole('button', { name: 'All-Out Attack', exact: true })).toBeVisible();
  const campaignChoice = panel.getByRole('button', {
    name: 'All-Out Attack (Campaign)',
    exact: true,
  });
  await campaignChoice.click();
  await expect(panel.getByText('Carry a practice lantern.', { exact: false })).toBeVisible();
  const declare = panel.getByRole('button', { name: 'Declare', exact: true });
  await declare.scrollIntoViewIfNeeded();
  await expectInViewport(page, panel);
  await attachReviewScreenshot(page, testInfo, 'campaign-maneuver-preview');
  await declare.click();
  await expect(trigger).toHaveAccessibleName('Change maneuver, current All-Out Attack (Campaign)');
  await expect(dodge).toHaveCount(0);
  await expect(parry).toBeVisible();
  await parry.click();
  await expect(page.getByRole('dialog')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('button', { name: /^Broadsword \d/ })).toBeVisible();

  await trigger.click();
  await panel.getByRole('button', { name: 'Clear', exact: true }).click();
  await expect(trigger).not.toHaveAccessibleName(/All-Out Attack/);
  const refused = page.getByText(/^Unavailable defenses \(\d+\)$/);
  await refused.click();
  await page.getByRole('button', { name: 'Why is Dodge unavailable?' }).focus();
  await expect(page.getByRole('tooltip').getByText(/No maneuver is tracked/)).toBeVisible();
});

test('library search and markdown toolbar retain drafts and render formatted descriptions', async ({
  page,
}) => {
  await page.setViewportSize({ width: 375, height: 900 });
  await register(page);
  const campaign = await api(page, '/campaigns', { name: 'Markdown campaign' });
  await api(page, `/campaigns/${campaign.id}/library/traits`, {
    name: 'Night Vision',
    kind: 'advantage',
    basePoints: 1,
    description: '**Darkness** vision',
    source: 'B71',
  });
  await api(page, `/campaigns/${campaign.id}/library/traits`, {
    name: 'Fearfulness',
    kind: 'disadvantage',
    basePoints: -2,
  });
  await page.addInitScript(() => {
    Object.defineProperty(Crypto.prototype, 'randomUUID', {
      configurable: true,
      value: undefined,
    });
  });
  await page.goto(`/campaigns/${campaign.id}/library?section=traits`);
  const search = page.getByRole('searchbox', { name: 'Search library' });
  await search.fill('darkness B71');
  await expect(page.getByText('Night Vision', { exact: true })).toBeVisible();
  await expect(page.getByText('Fearfulness', { exact: true })).toHaveCount(0);
  // Only the opened entry renders the description's Markdown.
  await expect(page.locator('.markdown-body')).toHaveCount(0);
  await page.getByRole('button', { name: 'Night Vision', exact: true }).click();
  await expect(page.locator('.markdown-body strong')).toHaveText('Darkness');
  await page
    .getByRole('article', { name: 'Night Vision', exact: true })
    .getByRole('button', { name: 'Edit Night Vision', exact: true })
    .click();
  await descriptionField(libraryEditor(page, 'Edit Night Vision')).click();
  await expect(page.getByRole('button', { name: 'Bold', exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Edit raw markdown' }).click();
  const entry = libraryEditor(page, 'Edit Night Vision');
  await descriptionField(entry).fill('**Updated** description\n\n- First item\n- Second item');
  await entry.getByRole('button', { name: 'Traits', exact: true }).click();
  await search.fill('Fearfulness');
  const categories = page.getByRole('navigation', { name: 'Categories' });
  await categories.getByRole('button', { name: /^Skills \d/ }).click();
  await categories.getByRole('button', { name: /^Traits.*unsaved draft/ }).click();
  await search.fill('Night Vision');
  await page.getByRole('button', { name: 'Resume draft: Night Vision', exact: true }).click();
  await expect(entry.locator('[contenteditable] strong')).toHaveText('Updated');
  await descriptionField(entry).click();
  await entry.getByRole('button', { name: 'Edit raw markdown', exact: true }).click();
  await expect(descriptionField(entry)).toHaveValue(/Updated/);
  await entry.getByRole('button', { name: 'Back to rich text' }).click();
  await expect(entry.locator('[contenteditable] strong')).toHaveText('Updated');
  await saveEntry(entry);
  await expect
    .poll(async () => (await storedEntry(page, campaign.id, 'traits', 'Night Vision'))?.description)
    .toBe('**Updated** description\n\n- First item\n- Second item');
  await page.getByRole('button', { name: 'Clear filters', exact: true }).click();
  await entryRow(page, 'Night Vision').click();
  const readEntry = page.getByRole('article', { name: 'Night Vision', exact: true });
  await expect(readEntry.locator('.markdown-body strong')).toHaveText('Updated');
  await expect(readEntry.locator('.markdown-body li')).toHaveCount(2);
  await readEntry.getByRole('button', { name: 'Traits', exact: true }).click();
  const titleBox = await entryRow(page, 'Fearfulness').boundingBox();
  expect(titleBox?.height).toBeLessThan(80);
  for (const category of ['Skills', 'Spells']) {
    await categories.getByRole('button', { name: new RegExp(`^${category} \\d`) }).click();
    const addition = await addEntry(page, category === 'Skills' ? 'skill' : 'spell');
    await descriptionField(addition).click();
    await expect(addition.getByRole('button', { name: 'Bold', exact: true })).toBeVisible();
    await addition.getByRole('button', { name: category, exact: true }).click();
  }
  await expect
    .poll(() => page.evaluate(() => document.documentElement.scrollWidth))
    .toBeLessThanOrEqual(375);
});

test('Protection before penetration links active trait DR to its highlighted trait row', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  await register(page);
  const campaign = await api(page, '/campaigns', { name: 'Innate DR source links' });
  const definition = await api(page, `/campaigns/${campaign.id}/library/traits`, {
    name: 'Iron Skin',
    kind: 'advantage',
    basePoints: 1,
    effects: [{ target: 'dr', value: 3, scaling: 'flat' }],
  });
  const character = await api(page, '/characters', {
    name: 'Ironclad scout',
    campaignId: campaign.id,
  });
  const { trait } = await api(page, `/characters/${character.id}/traits`, {
    name: 'Iron Skin',
    kind: 'advantage',
    points: 1,
    libraryTraitId: definition.id,
  });
  await page.goto(`/characters/${character.id}`);
  await selectCharacterSection(page, 'Combat');

  const sources = page.getByRole('list', { name: 'Protection layers' });
  const sourceLink = sources.getByRole('link', { name: 'Iron Skin', exact: true });
  await expect(sourceLink).toHaveAttribute('href', `/characters/${character.id}#trait-${trait.id}`);
  await sourceLink.click();

  await expect(page).toHaveURL(new RegExp(`#trait-${trait.id}$`));
  const row = page.locator(`#trait-${trait.id}`);
  const traitBody = row.locator('xpath=..');
  await expect(row).toBeVisible();
  await expect(row).toHaveAttribute('aria-current', 'true');
  const edit = traitBody.getByRole('button', { name: 'Edit Iron Skin' });
  await expect(edit).toBeVisible();
  await expect(traitBody.getByRole('heading', { name: 'Edit Iron Skin' })).toHaveCount(0);
  await edit.click();
  await expect(traitBody.getByRole('heading', { name: 'Edit Iron Skin' })).toHaveCount(0);
  await expect(traitBody.getByLabel('Iron Skin name', { exact: true })).toBeVisible();
});
