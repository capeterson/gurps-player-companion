import { type Page, expect, test } from '@playwright/test';
import { Pool } from 'pg';
import { selectCharacterSection } from './character-navigation';
import { attachReviewScreenshot, captureReviewScreenshot } from './review-artifacts';

const responsiveViewports = [
  { width: 320, height: 568 },
  { width: 375, height: 812 },
  { width: 568, height: 320 },
  { width: 639, height: 800 },
  { width: 640, height: 800 },
  { width: 641, height: 800 },
  { width: 768, height: 1024 },
  { width: 1024, height: 768 },
  { width: 1440, height: 900 },
];

async function register(
  page: Page,
  email = `overview-${Date.now()}-${Math.random().toString(36).slice(2)}@example.com`,
  displayName = 'Overview QA',
) {
  await page.goto('/register');
  await page.getByLabel(/email/i).fill(email);
  await page.getByLabel(/display name/i).fill(displayName);
  await page.getByLabel(/^password\b/i).fill('CorrectHorseBatteryStaple1');
  await page.getByRole('button', { name: /create account/i }).click();
  await expect(page.getByRole('navigation')).toBeVisible({ timeout: 15_000 });
  return page.evaluate(
    () => JSON.parse(localStorage.getItem('gpc.tokenPair.v1') ?? '{}').accessToken as string,
  );
}

test('identity name remains readable and editable across narrow sheet widths', async ({
  page,
  browser,
}, testInfo) => {
  test.skip(
    !process.env.ADMIN_E2E_DATABASE_URL,
    'Set ADMIN_E2E_DATABASE_URL to this worktree test database so generated accounts can be removed',
  );
  test.setTimeout(120_000);
  await page.setViewportSize({ width: 1280, height: 800 });
  const runId = `${Date.now()}-${Math.random().toString(36).slice(2)}`;
  const ownerEmail = `overview-${runId}@example.com`;
  const viewerEmail = `overview-viewer-${runId}@example.com`;
  const campaignName = `Long name layout campaign ${runId}`;
  const pool = new Pool({
    connectionString: process.env.ADMIN_E2E_DATABASE_URL ?? '',
    connectionTimeoutMillis: 5_000,
  });
  let campaignId: string | undefined;
  let viewerContext: Awaited<ReturnType<typeof browser.newContext>> | undefined;
  try {
    const ownerToken = await register(page, ownerEmail);
    async function create(path: string, data: object, token = ownerToken) {
      const response = await page.request.post(`/api/v1${path}`, {
        data,
        headers: { Authorization: `Bearer ${token}` },
      });
      expect(response.ok(), await response.text()).toBeTruthy();
      return response.json();
    }

    const campaign = await create('/campaigns', {
      name: campaignName,
      shareCharacterSheets: false,
    });
    campaignId = campaign.id;
    const characterName = 'Responsive Surveyor';
    const character = await create('/characters', {
      name: characterName,
      campaignId: campaign.id,
      st: 11,
      dx: 12,
      iq: 13,
      ht: 14,
    });
    await page.goto(`/characters/${character.id}`);
    await selectCharacterSection(page, 'Skills');

    const ownerName = page.getByRole('textbox', { name: 'character name', exact: true }).first();
    const ownerWidths = [320, 375, 390, 639, 640, 641, 768, 1024, 1280];
    for (const width of ownerWidths) {
      await page.setViewportSize({ width, height: 800 });
      await expect(ownerName).toHaveValue(characterName);
      const geometry = await ownerName.evaluate(async (element) => {
        await document.fonts.ready;
        const input = element as HTMLInputElement;
        const style = getComputedStyle(input);
        const canvas = document.createElement('canvas');
        const context = canvas.getContext('2d');
        if (!context) throw new Error('Canvas text measurement is unavailable');
        context.font = [
          style.fontStyle,
          style.fontVariant,
          style.fontWeight,
          style.fontSize,
          style.fontFamily,
        ]
          .filter(Boolean)
          .join(' ');
        const textWidth = context.measureText(input.value).width;
        const padding =
          Number.parseFloat(style.paddingLeft) + Number.parseFloat(style.paddingRight);
        const rect = input.getBoundingClientRect();
        return {
          textWidth,
          contentWidth: input.clientWidth - padding,
          font: context.font,
          x: rect.x,
          right: rect.right,
          scrollWidth: document.documentElement.scrollWidth,
        };
      });
      expect(
        geometry.textWidth,
        `full character name fits at ${width}px (${geometry.font})`,
      ).toBeLessThanOrEqual(geometry.contentWidth + 1);
      expect(geometry.x).toBeGreaterThanOrEqual(0);
      expect(geometry.right).toBeLessThanOrEqual(width + 1);
      expect(geometry.scrollWidth).toBeLessThanOrEqual(width);
      if (width === 320 || width === 640) {
        await page.evaluate(() => window.scrollTo(0, 0));
        await expect(ownerName).toBeInViewport();
        await attachReviewScreenshot(page, testInfo, `editable-name-${width}`);
      }
    }
    const longOwnerName =
      'PneumonoultramicroscopicsilicovolcanoconiosisResponsiveSurveyorWithAnUnusuallyLongTitle';
    await page.setViewportSize({ width: 320, height: 568 });
    await ownerName.fill(longOwnerName);
    await ownerName.press('End');
    await expect(ownerName).toHaveValue(longOwnerName);
    await expect
      .poll(() => ownerName.evaluate((input: HTMLInputElement) => input.scrollLeft))
      .toBeGreaterThan(0);
    await ownerName.blur();
    await expect
      .poll(async () => {
        const response = await page.request.get(`/api/v1/characters/${character.id}`, {
          headers: { Authorization: `Bearer ${ownerToken}` },
        });
        if (!response.ok()) return null;
        return ((await response.json()) as { name?: string }).name ?? null;
      })
      .toBe(longOwnerName);

    await page.reload();
    await selectCharacterSection(page, 'Skills');
    await expect(
      page.getByRole('textbox', { name: 'character name', exact: true }).first(),
    ).toHaveValue(longOwnerName);

    viewerContext = await browser.newContext({ viewport: { width: 320, height: 568 } });
    const viewer = await viewerContext.newPage();
    const viewerToken = await register(viewer, viewerEmail, 'Read-only title viewer');
    await create(`/campaigns/${campaign.id}/members`, { email: viewerEmail });

    await viewer.goto(`/campaigns/${campaign.id}`);
    const rosterCard = viewer.locator('article').filter({ hasText: longOwnerName });
    const rosterHeading = rosterCard.getByRole('heading', {
      level: 2,
      name: longOwnerName,
      exact: true,
    });
    const rosterNameLink = rosterCard.getByRole('link', { name: longOwnerName, exact: true });
    await expect(rosterHeading).toBeVisible();
    await expect(rosterNameLink).toHaveAttribute('href', `/characters/${character.id}`);
    for (const attribute of ['ST 11', 'DX 12', 'IQ 13', 'HT 14']) {
      await expect(rosterCard.getByText(attribute, { exact: true })).toHaveCount(0);
    }
    for (const viewport of responsiveViewports) {
      await viewer.setViewportSize(viewport);
      const geometry = await Promise.all(
        [rosterCard, rosterHeading, rosterNameLink].map((node) =>
          node.evaluate((element) => {
            const rect = element.getBoundingClientRect();
            return {
              x: rect.x,
              right: rect.right,
              clientWidth: element.clientWidth,
              scrollWidth: element.scrollWidth,
            };
          }),
        ),
      );
      for (const box of geometry) {
        expect(
          box.x,
          `roster content starts in viewport at ${viewport.width}`,
        ).toBeGreaterThanOrEqual(0);
        expect(
          box.right,
          `roster content ends in viewport at ${viewport.width}`,
        ).toBeLessThanOrEqual(viewport.width + 1);
      }
      for (const textMetrics of geometry.slice(1)) {
        expect(
          textMetrics.scrollWidth,
          `roster name wraps at ${viewport.width}`,
        ).toBeLessThanOrEqual(textMetrics.clientWidth + 1);
      }
      await expect(rosterNameLink).toBeVisible();
      await expect
        .poll(() => viewer.evaluate(() => document.documentElement.scrollWidth))
        .toBeLessThanOrEqual(viewport.width);
      if ([320, 568, 640, 768, 1024, 1440].includes(viewport.width)) {
        await viewer.evaluate(() => window.scrollTo(0, 0));
        await attachReviewScreenshot(
          viewer,
          testInfo,
          `minimal-roster-${viewport.width}x${viewport.height}`,
          { fullPage: true, animations: 'disabled' },
        );
      }
    }

    await viewer.goto(`/characters/${character.id}`);
    const minimalHeading = viewer.getByRole('heading', { name: longOwnerName, exact: true });
    await expect(minimalHeading).toBeVisible();
    for (const viewport of responsiveViewports) {
      await viewer.setViewportSize(viewport);
      const geometry = await minimalHeading.evaluate((heading) => {
        const rect = heading.getBoundingClientRect();
        return {
          x: rect.x,
          right: rect.right,
          height: rect.height,
          fontSize: Number.parseFloat(getComputedStyle(heading).fontSize),
          viewportWidth: document.documentElement.clientWidth,
          scrollWidth: document.documentElement.scrollWidth,
        };
      });
      expect(geometry.viewportWidth).toBe(viewport.width);
      expect(geometry.x).toBeGreaterThanOrEqual(0);
      expect(geometry.right).toBeLessThanOrEqual(viewport.width + 1);
      expect(geometry.height).toBeGreaterThan(geometry.fontSize * 1.2);
      expect(geometry.scrollWidth).toBeLessThanOrEqual(viewport.width);
      await expect(minimalHeading).toBeVisible();
      if ([320, 568, 640, 768, 1024, 1440].includes(viewport.width)) {
        await viewer.evaluate(() => window.scrollTo(0, 0));
        await attachReviewScreenshot(
          viewer,
          testInfo,
          `minimal-view-long-name-${viewport.width}x${viewport.height}`,
          { fullPage: true, animations: 'disabled' },
        );
      }
    }

    const enableSharing = await page.request.patch(`/api/v1/campaigns/${campaign.id}`, {
      data: { shareCharacterSheets: true },
      headers: { Authorization: `Bearer ${ownerToken}` },
    });
    expect(enableSharing.ok(), await enableSharing.text()).toBeTruthy();
    for (const viewport of responsiveViewports) {
      const { width } = viewport;
      await viewer.setViewportSize(viewport);
      await viewer.reload();
      await selectCharacterSection(viewer, 'Skills');
      await expect(
        viewer.getByText('The campaign owner has hidden detailed sheet information', {
          exact: false,
        }),
      ).toHaveCount(0);
      const sharedHeading = viewer
        .getByRole('heading', { name: longOwnerName, exact: true })
        .first();
      await expect(sharedHeading).toBeVisible();
      await sharedHeading.scrollIntoViewIfNeeded();
      await expect(sharedHeading).toBeInViewport();
      const sharedGeometry = await sharedHeading.evaluate((heading) => {
        const rect = heading.getBoundingClientRect();
        return {
          x: rect.x,
          right: rect.right,
          height: rect.height,
          fontSize: Number.parseFloat(getComputedStyle(heading).fontSize),
          viewportWidth: document.documentElement.clientWidth,
          scrollWidth: document.documentElement.scrollWidth,
        };
      });
      expect(sharedGeometry.viewportWidth).toBe(width);
      expect(sharedGeometry.x).toBeGreaterThanOrEqual(0);
      expect(sharedGeometry.right).toBeLessThanOrEqual(width + 1);
      expect(sharedGeometry.height).toBeGreaterThan(sharedGeometry.fontSize * 1.2);
      expect(sharedGeometry.scrollWidth).toBeLessThanOrEqual(width);
      if (width === 320 || width === 640) {
        await attachReviewScreenshot(viewer, testInfo, `shared-view-long-name-${width}`);
      }
    }
    expect(viewerToken).toBeTruthy();
  } finally {
    await viewerContext?.close();
    try {
      if (campaignId) {
        const token = await page
          .evaluate(
            () =>
              JSON.parse(localStorage.getItem('gpc.tokenPair.v1') ?? '{}').accessToken as string,
          )
          .catch(() => undefined);
        if (token) {
          await page.request.delete(`/api/v1/campaigns/${campaignId}`, {
            headers: { Authorization: `Bearer ${token}` },
          });
        }
      }
      await pool.query(
        'delete from campaigns where name=$1 and owner_id=(select id from users where email=$2)',
        [campaignName, ownerEmail],
      );
      await pool.query('delete from users where email = any($1::text[])', [
        [ownerEmail, viewerEmail],
      ]);
    } finally {
      await pool.end();
    }
  }
});

test('overview stays compact and description and conditional effects work at supported widths', async ({
  page,
  context,
}, testInfo) => {
  test.setTimeout(180_000);
  await page.setViewportSize({ width: 1280, height: 900 });
  const token = await register(page);
  async function create(path: string, data: object) {
    const response = await page.request.post(`/api/v1${path}`, {
      data,
      headers: { Authorization: `Bearer ${token}` },
    });
    expect(response.ok(), await response.text()).toBeTruthy();
    return response.json();
  }
  async function update(path: string, data: object) {
    const response = await page.request.patch(`/api/v1${path}`, {
      data,
      headers: { Authorization: `Bearer ${token}` },
    });
    expect(response.ok(), await response.text()).toBeTruthy();
    return response.json();
  }

  const campaign = await create('/campaigns', {
    name: 'Overview campaign',
    experimentalActiveEffects: true,
  });
  const longConditionLabel =
    'Focused stance against overwhelming odds while maintaining a defensive formation';
  const longLinkCaption = 'Open the full character reference and campaign rules';
  const traitDefinition = await create(`/campaigns/${campaign.id}/library/traits`, {
    name: 'Focused stance',
    kind: 'advantage',
    basePoints: 1,
    effects: [
      {
        target: 'dx',
        value: 2,
        scaling: 'flat',
        conditionGroup: 'focused',
        conditionLabel: longConditionLabel,
      },
    ],
  });
  const effectDefinition = await create(`/campaigns/${campaign.id}/library/active-effects`, {
    name: 'Adrenaline',
    effects: [
      {
        target: 'st',
        value: 1,
        conditionGroup: 'adrenaline',
        conditionLabel: 'Adrenaline',
      },
    ],
    stacking: { kind: 'additive', key: 'adrenaline' },
    duration: { kind: 'minutes', amount: 5 },
  });
  const character = await create('/characters', {
    name: 'Compact overview hero',
    campaignId: campaign.id,
  });
  await create(`/characters/${character.id}/traits`, {
    name: 'Focused stance',
    kind: 'advantage',
    points: 1,
    libraryTraitId: traitDefinition.id,
  });
  const now = new Date();
  const activeEffect = {
    id: crypto.randomUUID(),
    definitionId: effectDefinition.id,
    sourceRevision: effectDefinition.revision,
    sourceCampaignId: campaign.id,
    name: effectDefinition.name,
    description: effectDefinition.description,
    source: effectDefinition.source,
    tags: effectDefinition.tags,
    effects: effectDefinition.effects,
    capabilities: effectDefinition.capabilities,
    stacking: effectDefinition.stacking,
    state: 'active',
    appliedAt: now.toISOString(),
    duration: effectDefinition.duration,
    remainingRounds: null,
    expiresAt: new Date(now.getTime() + 5 * 60_000).toISOString(),
    sourceInventoryId: null,
    notes: null,
  };
  await update(`/characters/${character.id}`, { activeEffects: [activeEffect] });

  await page.goto(`/characters/${character.id}`);
  await selectCharacterSection(page, 'Overview');
  await expect(page.getByRole('heading', { name: 'Attributes', exact: true })).toBeVisible();
  await expect(
    page.getByRole('heading', { name: 'Secondary attributes', exact: true }),
  ).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Status', exact: true })).toBeVisible();
  for (const heading of ['Attributes', 'Secondary attributes', 'Status']) {
    await expect(page.getByRole('button', { name: heading, exact: true })).toHaveCount(0);
  }
  await expect(
    page.getByRole('heading', { name: 'Conditional effects', exact: true }),
  ).toBeVisible();

  const descriptionView = page.getByRole('group', { name: 'Character description' });
  await expect(descriptionView).toBeVisible();
  await expect(descriptionView).toContainText('No description yet.');
  await context.route('https://example.com/overview-reference', (route) =>
    route.fulfill({ status: 200, contentType: 'text/html', body: '<title>Reference</title>' }),
  );
  await context.setOffline(true);
  await page.getByRole('button', { name: 'Edit description', exact: true }).click();
  await page.getByRole('button', { name: 'Edit raw markdown', exact: true }).click();
  const editor = page.getByRole('textbox', { name: 'description', exact: true });
  await expect(editor).toBeVisible();
  await editor.fill(`[${longLinkCaption}](https://example.com/overview-reference)`);
  await page.getByRole('button', { name: 'Done editing description', exact: true }).click();
  const queuedDescription = await page.evaluate(async () => {
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open('gurps-pc-local');
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    try {
      return await new Promise<Array<{ fieldPath?: string; attemptedValue?: string }>>(
        (resolve, reject) => {
          const request = db.transaction('outbox').objectStore('outbox').getAll();
          request.onsuccess = () => resolve(request.result);
          request.onerror = () => reject(request.error);
        },
      );
    } finally {
      db.close();
    }
  });
  expect(queuedDescription).toContainEqual(
    expect.objectContaining({
      fieldPath: 'appearance',
      attemptedValue: `[${longLinkCaption}](https://example.com/overview-reference)`,
    }),
  );
  await context.setOffline(false);
  await expect(page.getByRole('button', { name: /^All changes saved/ }).first()).toBeVisible({
    timeout: 20_000,
  });
  await page.getByRole('button', { name: 'Edit description', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Back to rich text', exact: true })).toBeVisible();
  await expect(editor).toHaveValue(`[${longLinkCaption}](https://example.com/overview-reference)`);
  await page.getByRole('button', { name: 'Back to rich text', exact: true }).click();
  await page.getByRole('button', { name: 'Done editing description', exact: true }).click();
  const reference = page.getByRole('link', { name: longLinkCaption, exact: true });
  await expect(reference).toHaveAttribute('href', 'https://example.com/overview-reference');
  await reference.click();
  await expect(page).toHaveURL('https://example.com/overview-reference');
  await page.goBack();
  await expect(page).toHaveURL(new RegExp(`/characters/${character.id}$`));

  await context.route('**/api/v1/sync/operations', async (route) => {
    const request = route.request().postDataJSON() as {
      operations: Array<{ clientOpId: string }>;
    };
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        outcomes: request.operations.map(({ clientOpId }) => ({
          clientOpId,
          status: 'rejected',
          reason: 'description rejected in UI test',
        })),
      }),
    });
  });
  await page.getByRole('button', { name: 'Edit description', exact: true }).click();
  await page.getByRole('button', { name: 'Edit raw markdown', exact: true }).click();
  await editor.fill('[Rejected edit](https://example.com/rejected)');
  await page.getByRole('button', { name: 'Done editing description', exact: true }).click();
  await expect(
    page.getByText(/Couldn't sync description — description rejected in UI test/),
  ).toBeVisible({
    timeout: 20_000,
  });
  await expect(descriptionView).toHaveAttribute('data-flashing', 'true', { timeout: 20_000 });
  await expect(descriptionView).toContainText(longLinkCaption);
  await context.unroute('**/api/v1/sync/operations');

  const focused = page.getByRole('checkbox', { name: longConditionLabel, exact: true });
  const adrenaline = page.getByRole('checkbox', { name: 'Adrenaline', exact: true });
  await expect(focused).not.toBeChecked();
  await expect(adrenaline).not.toBeChecked();
  await focused.click();
  await expect(focused).toBeChecked();
  await adrenaline.click();
  await expect(focused).toBeChecked();
  await expect(adrenaline).toBeChecked();
  await expect(page.getByRole('heading', { name: 'Attributes', exact: true })).toBeVisible();

  const characterPath = new URL(page.url()).pathname;
  await expect(page.getByRole('heading', { name: 'Points', exact: true })).toBeVisible();
  const foldNames = [/^Conditional effects$/];
  const widths = [320, 767, 768, 769, 1279, 1280, 1281];
  for (const width of widths) {
    await page.setViewportSize({ width, height: 900 });
    for (const name of foldNames) {
      const fold = page.getByRole('button', { name });
      await expect(fold).toBeVisible();
      if (width === 320 && name instanceof RegExp && name.source === '^Conditional effects$') {
        if ((await fold.getAttribute('aria-expanded')) !== 'true') await fold.click();
        await expect(
          page.getByRole('checkbox', { name: longConditionLabel, exact: true }),
        ).toBeVisible();
        const labelBox = await page.getByText(longConditionLabel, { exact: true }).boundingBox();
        expect(labelBox).not.toBeNull();
        if (labelBox) {
          expect(labelBox.x).toBeGreaterThanOrEqual(0);
          expect(labelBox.x + labelBox.width).toBeLessThanOrEqual(width);
        }
      }
      if ((await fold.getAttribute('aria-expanded')) === 'true') await fold.click();
      await expect(fold).toHaveAttribute('aria-expanded', 'false');
      const panel = fold.locator('xpath=ancestor::section[1]');
      const [panelBox, headingBox] = await Promise.all([panel.boundingBox(), fold.boundingBox()]);
      expect(panelBox).not.toBeNull();
      expect(headingBox).not.toBeNull();
      if (panelBox && headingBox) {
        expect(panelBox.height - headingBox.height).toBeGreaterThanOrEqual(0);
        expect(panelBox.height - headingBox.height).toBeLessThanOrEqual(2);
      }
    }
    // Encumbrance is a plain stat card, never a fold.
    await expect(page.getByRole('button', { name: /^Encumbrance/ })).toHaveCount(0);
    const encumbranceCard = page
      .getByRole('heading', { name: 'Encumbrance', exact: true })
      .locator('xpath=ancestor::section[1]');
    await expect(encumbranceCard.getByText('Carrying', { exact: true })).toBeVisible();
    // Points, Encumbrance and the Conditional effects fold share one column.
    const utilities = encumbranceCard.locator('xpath=..');
    await expect(utilities.getByRole('button', { name: /^Conditional effects$/ })).toBeVisible();
    await expect(utilities.getByRole('heading', { name: 'Points', exact: true })).toBeVisible();
    const utilityItems = utilities.locator('xpath=./*');
    await expect(utilityItems).toHaveCount(3);
    for (let index = 0; index < (await utilityItems.count()) - 1; index += 1) {
      const [current, next] = await Promise.all([
        utilityItems.nth(index).boundingBox(),
        utilityItems.nth(index + 1).boundingBox(),
      ]);
      expect(current).not.toBeNull();
      expect(next).not.toBeNull();
      if (current && next) expect(next.y - (current.y + current.height)).toBeLessThanOrEqual(20);
    }
    if (width >= 768) {
      // The utility column's last panel and Status end on the same line.
      const [statusBox, lastUtilityBox] = await Promise.all([
        page
          .getByRole('heading', { name: 'Status', exact: true })
          .locator('xpath=ancestor::section[1]')
          .boundingBox(),
        utilityItems.last().boundingBox(),
      ]);
      expect(statusBox).not.toBeNull();
      expect(lastUtilityBox).not.toBeNull();
      if (statusBox && lastUtilityBox) {
        expect(
          Math.abs(statusBox.y + statusBox.height - (lastUtilityBox.y + lastUtilityBox.height)),
        ).toBeLessThanOrEqual(1);
      }
    }
    const documentWidth = await page.locator('html').evaluate((node) => node.scrollWidth);
    expect(documentWidth).toBeLessThanOrEqual(width);
    await captureReviewScreenshot(page, { path: testInfo.outputPath(`overview-${width}.png`) });
  }

  const emptyCharacter = await create('/characters', { name: 'No conditions hero' });
  await page.goto(`/characters/${emptyCharacter.id}`);
  await selectCharacterSection(page, 'Overview');
  await expect(page.getByRole('heading', { name: 'Attributes', exact: true })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Conditional effects', exact: true })).toHaveCount(
    0,
  );

  await page.goto(characterPath);
  await expect(page.getByRole('link', { name: longLinkCaption, exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Edit description', exact: true }).click();
  await page.getByRole('button', { name: 'Edit raw markdown', exact: true }).click();
  await editor.fill('');
  await page.getByRole('button', { name: 'Done editing description', exact: true }).click();
  await expect(descriptionView).toContainText('No description yet.');
  await page.getByRole('button', { name: 'Edit description', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Back to rich text', exact: true })).toBeVisible();
  await expect(editor).toHaveValue('');
  await page.getByRole('button', { name: 'Back to rich text', exact: true }).click();
  await page.getByRole('button', { name: 'Done editing description', exact: true }).click();
});
