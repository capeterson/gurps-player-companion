import { expect, test } from '@playwright/test';
import { parse } from 'yaml';
import { selectCharacterSection } from './character-navigation';
import {
  addEntry,
  chooseAction,
  editEntry,
  entryRow,
  line,
  nameField,
  saveEntry,
  storedEntry,
  writeRule,
} from './library-editor';
import { captureReviewScreenshot } from './review-artifacts';

const suffix = () => `${Date.now()}-${Math.random().toString(36).slice(2)}`;

async function create<T>(page: import('@playwright/test').Page, path: string, body: object) {
  const accessToken = await page.evaluate(
    () => JSON.parse(localStorage.getItem('gpc.tokenPair.v1') ?? '{}').accessToken as string,
  );
  const response = await page.request.post(`/api/v1${path}`, {
    data: body,
    headers: { Authorization: `Bearer ${accessToken}` },
  });
  expect(response.ok(), `${path}: ${response.status()} ${await response.text()}`).toBeTruthy();
  return (await response.json()) as T;
}

async function geometry(locator: import('@playwright/test').Locator) {
  const box = await locator.boundingBox();
  if (!box) throw new Error('Race dialog has no visible bounding box');
  return box;
}

const widths = [320, 639, 640, 641, 767, 768, 769, 1280];

test('race choice previews safely and campaign race definitions support UI CRUD', async ({
  page,
}, testInfo) => {
  test.setTimeout(150_000);
  page.setDefaultTimeout(10_000);
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.goto('/register');
  await page.getByLabel(/email/i).fill(`race-e2e-${suffix()}@example.com`);
  await page.getByLabel(/display name/i).fill('Synthetic Race QA');
  await page.getByLabel(/^password\b/i).fill('CorrectHorseBatteryStaple1');
  await page.getByRole('button', { name: /create account/i }).click();
  await expect(page.getByRole('navigation')).toBeVisible({ timeout: 15_000 });

  const campaign = await create<{ id: string }>(page, '/campaigns', {
    name: `Synthetic race campaign ${suffix()}`,
  });
  const character = await create<{ id: string }>(page, '/characters', {
    name: 'Synthetic Race Explorer',
    campaignId: campaign.id,
    st: 10,
    dx: 10,
    iq: 10,
    ht: 10,
  });

  await page.goto(`/campaigns/${campaign.id}/library?section=races`);
  await expect(page.getByRole('button', { name: 'Add race', exact: true })).toBeVisible({
    timeout: 30_000,
  });

  const raceName = 'Synthetic Scholar with an intentionally long name for narrow viewports';
  const variantName =
    'Northwood caste with a long ceremonial name to exercise narrow viewport wrapping';
  const lensName = 'Synthetic Night Sight lens with a long title for mobile wrapping';
  const raceEntry = await addEntry(page, 'race');
  const raceNameField = nameField(raceEntry);
  await raceNameField.fill(raceName);
  await line(raceEntry, 'Points').fill('25 points');
  await writeRule(raceEntry, 'Traits: "Acute Vision" [2]');
  await writeRule(
    raceEntry,
    `Variant: ${variantName}, 30 points\nAs ${raceName}. Adds ST +1, "Forest Lore" (IQ/Average) [2].\nFeature: A ceremonial forest tradition described with enough synthetic detail to confirm preview text wraps cleanly on a phone.`,
  );
  await writeRule(raceEntry, `Form: Owl form, 0 points\nAs ${raceName}. Adds ST +2.`);
  await raceNameField.scrollIntoViewIfNeeded();
  await captureReviewScreenshot(page, {
    path: testInfo.outputPath('race-editor-desktop.png'),
    animations: 'disabled',
  });
  await page.setViewportSize({ width: 320, height: 740 });
  await raceNameField.scrollIntoViewIfNeeded();
  await captureReviewScreenshot(page, {
    path: testInfo.outputPath('race-editor-mobile.png'),
    animations: 'disabled',
  });
  await page.setViewportSize({ width: 1280, height: 900 });
  await line(raceEntry, 'Variant').scrollIntoViewIfNeeded();
  await captureReviewScreenshot(page, {
    path: testInfo.outputPath('race-variant-editor-desktop.png'),
    animations: 'disabled',
  });
  await saveEntry(raceEntry, 'Add race');
  await expect(entryRow(page, raceName)).toBeVisible({ timeout: 20_000 });

  const lensEntry = await addEntry(page, 'race');
  await nameField(lensEntry).fill(lensName);
  await line(lensEntry, 'Type').fill('Lens');
  await line(lensEntry, 'Points').fill('5 points');
  await saveEntry(lensEntry, 'Add race');
  await expect(entryRow(page, lensName)).toBeVisible({ timeout: 20_000 });

  const editing = await editEntry(page, raceName);
  await nameField(editing).fill(`${raceName} revised`);
  await saveEntry(editing);
  const revisedName = `${raceName} revised`;
  await expect(page.getByRole('button', { name: revisedName, exact: true })).toBeVisible({
    timeout: 20_000,
  });

  await page.goto(`/characters/${character.id}`);
  await selectCharacterSection(page, 'Overview');
  const raceButton = page.getByRole('button', { name: 'Change race: Human', exact: true });
  await expect(raceButton).toBeVisible();
  await expect(page.getByText('Race', { exact: true }).last()).toBeVisible();
  const ledger = page.getByRole('button', { name: /\d+ pts$/ });
  await ledger.hover();
  const raceLedgerRow = page
    .locator('li')
    .filter({ has: page.getByText('Race', { exact: true }) })
    .first();
  await expect(raceLedgerRow).toContainText('0');
  await page.mouse.move(0, 0);
  await raceButton.click();
  const dialog = page.getByRole('dialog', { name: 'Choose race' });
  await expect(dialog).toBeVisible();
  const raceSelect = dialog.locator('select').first();
  await expect(raceSelect.locator('option').filter({ hasText: revisedName })).toHaveCount(1, {
    timeout: 20_000,
  });
  const raceId = await raceSelect
    .locator('option')
    .filter({ hasText: revisedName })
    .getAttribute('value');
  if (!raceId) throw new Error('Synthetic race did not appear in the race selector');
  await raceSelect.selectOption(raceId);
  await dialog
    .getByRole('combobox', { name: 'Variant', exact: true })
    .selectOption({ label: `${variantName} · 30 points` });
  await dialog
    .getByRole('combobox', { name: 'Current form', exact: true })
    .selectOption({ label: 'Owl form' });
  await dialog.getByLabel(lensName).check();
  await expect(dialog.getByText(/Race points: 0 → 35/)).toBeVisible();
  await expect(dialog.locator('p').filter({ hasText: /^Owl form ·/ })).toBeVisible();
  await dialog.getByLabel('Current form').selectOption('');
  await expect(
    dialog.locator('p').filter({ hasText: new RegExp(`^${variantName} ·`) }),
  ).toBeVisible();
  await expect(dialog.getByText('Forest Lore')).toBeVisible();

  for (const width of widths) {
    await test.step(`race dialog fits ${width}px`, async () => {
      await page.setViewportSize({ width, height: width < 400 ? 740 : 800 });
      const box = await geometry(dialog.locator('.modal-box'));
      expect(box.x, `dialog starts inside ${width}px viewport`).toBeGreaterThanOrEqual(0);
      expect(box.x + box.width, `dialog ends inside ${width}px viewport`).toBeLessThanOrEqual(
        width + 1,
      );
      expect(box.y).toBeGreaterThanOrEqual(0);
      expect(box.y + box.height).toBeLessThanOrEqual((width < 400 ? 740 : 800) + 1);
      await expect(raceSelect).toBeVisible();
      await expect(dialog.getByRole('button', { name: 'Apply race' })).toBeVisible();
      if ([320, 640, 768, 1280].includes(width)) {
        await captureReviewScreenshot(page, {
          path: testInfo.outputPath(`race-choice-${width}.png`),
          animations: 'disabled',
        });
      }
    });
  }
  await page.setViewportSize({ width: 320, height: 740 });
  const modalBox = dialog.locator('.modal-box');
  const modalScroll = await modalBox.evaluate((element) => ({
    clientHeight: element.clientHeight,
    scrollHeight: element.scrollHeight,
  }));
  expect(modalScroll.scrollHeight).toBeGreaterThan(modalScroll.clientHeight);
  const applyRace = dialog.getByRole('button', { name: 'Apply race' });
  await applyRace.scrollIntoViewIfNeeded();
  const applyBox = await geometry(applyRace);
  expect(applyBox.x).toBeGreaterThanOrEqual(0);
  expect(applyBox.x + applyBox.width).toBeLessThanOrEqual(321);
  expect(applyBox.y).toBeGreaterThanOrEqual(0);
  expect(applyBox.y + applyBox.height).toBeLessThanOrEqual(741);
  await captureReviewScreenshot(page, {
    path: testInfo.outputPath('race-choice-320-apply.png'),
    animations: 'disabled',
  });
  await modalBox.evaluate((element) => {
    element.scrollTop = 0;
  });
  await dialog.getByRole('button', { name: 'Cancel', exact: true }).click();
  await expect(raceButton).toBeVisible();
  await expect(raceButton).toContainText('Human');

  await raceButton.click();
  await raceSelect.selectOption(raceId);
  await dialog
    .getByRole('combobox', { name: 'Variant', exact: true })
    .selectOption({ label: `${variantName} · 30 points` });
  await dialog.getByLabel(lensName).check();
  await dialog.getByRole('button', { name: 'Apply race' }).click();
  const ownedRaceName = `${variantName} · ${lensName}`;
  await expect(
    page.getByRole('button', { name: `Change race: ${ownedRaceName}`, exact: true }),
  ).toBeVisible({
    timeout: 15_000,
  });
  const strengthBase = page.getByLabel('ST base');
  await expect(strengthBase).toHaveValue('10');
  const strengthBreakdown = strengthBase.locator('xpath=../..');
  await expect(strengthBreakdown.getByText('11', { exact: true })).toBeVisible();
  await expect(strengthBreakdown.getByText('+1', { exact: true })).toBeVisible();
  await selectCharacterSection(page, 'Skills');
  const racialSkill = page.getByRole('row', { name: /Forest Lore/ });
  await expect(racialSkill).toBeVisible();
  await expect(racialSkill.getByText('2 race', { exact: true })).toBeVisible();
  await racialSkill.getByRole('button', { name: 'View Forest Lore' }).click();
  await expect(
    page.getByText('Included in your race. Change this purchase through Race in Overview.'),
  ).toBeVisible();
  await expect(page.getByRole('button', { name: 'Edit Forest Lore' })).toHaveCount(0);
  await selectCharacterSection(page, 'Overview');
  await ledger.focus();
  await expect(raceLedgerRow).toContainText('35');
  for (const width of widths) {
    await page.setViewportSize({ width, height: 800 });
    await raceLedgerRow.scrollIntoViewIfNeeded();
    const box = await geometry(raceLedgerRow);
    expect(box.x, `race ledger starts inside ${width}px viewport`).toBeGreaterThanOrEqual(0);
    expect(box.x + box.width, `race ledger ends inside ${width}px viewport`).toBeLessThanOrEqual(
      width + 1,
    );
  }
  await page.setViewportSize({ width: 1280, height: 1800 });
  await page.evaluate(() => window.scrollTo(0, 0));
  await captureReviewScreenshot(page, {
    path: testInfo.outputPath('race-overview-desktop.png'),
    animations: 'disabled',
  });

  await page.goto(`/campaigns/${campaign.id}/library?section=races`);
  await entryRow(page, revisedName).click();
  await chooseAction(
    page.getByRole('article', { name: revisedName, exact: true }),
    `More for ${revisedName}`,
    'Delete',
  );
  await expect(page.getByRole('dialog', { name: `Delete ${revisedName}?` })).toBeVisible();
  await page
    .getByRole('dialog', { name: `Delete ${revisedName}?` })
    .getByRole('button', { name: /delete/i })
    .click();
  await expect(page.getByRole('button', { name: revisedName, exact: true })).toHaveCount(0, {
    timeout: 20_000,
  });
});

test('race component copies in YAML retain references through save and reopen', async ({
  page,
}) => {
  test.setTimeout(120_000);
  await page.goto('/register');
  await page.getByLabel(/email/i).fill(`race-identity-${suffix()}@example.com`);
  await page.getByLabel(/display name/i).fill('Race identity QA');
  await page.getByLabel(/^password\b/i).fill('CorrectHorseBatteryStaple1');
  await page.getByRole('button', { name: /create account/i }).click();
  await expect(page.getByRole('navigation')).toBeVisible({ timeout: 15_000 });
  const campaign = await create<{ id: string }>(page, '/campaigns', {
    name: `Identity ${suffix()}`,
  });
  const character = await create<{ id: string }>(page, '/characters', {
    name: 'Identity character',
    campaignId: campaign.id,
    st: 10,
    dx: 10,
    iq: 10,
    ht: 10,
  });
  const race = await create<{ id: string }>(page, `/campaigns/${campaign.id}/library/races`, {
    name: 'Identity race',
    key: 'identity-race',
    kind: 'race',
    traits: [{ key: 'keen', name: 'Keen', kind: 'advantage', points: 2 }],
    skills: [{ key: 'lore', name: 'Lore', points: 1 }],
    variants: [
      {
        key: 'variant-original',
        name: 'Variant',
        traits: [{ key: 'variant-trait', name: 'Variant trait', points: 1 }],
      },
    ],
    forms: [
      {
        key: 'form-original',
        name: 'Form',
        skills: [{ key: 'form-skill', name: 'Form skill', points: 1 }],
      },
    ],
  });
  await create(page, `/campaigns/${campaign.id}/library/races`, {
    name: 'Identity lens',
    key: 'identity-lens',
    kind: 'lens',
    compatibleRaceKeys: ['identity-race'],
    removesTraits: ['keen', 'sharp'],
    traits: [
      { key: 'keen', name: 'Lens Keen', kind: 'advantage', points: 3 },
      { key: 'sharp', name: 'Lens Sharp', points: 1 },
    ],
  });
  await page.goto(`/campaigns/${campaign.id}/library?section=races`);
  const editing = await editEntry(page, 'Identity race');
  await chooseAction(editing, 'More for Identity race', 'Edit as YAML');
  const saved = parse(await editing.getByRole('textbox', { name: 'Entry as YAML' }).inputValue());
  const traits = saved.traits as Array<Record<string, unknown>>;
  const skills = saved.skills as Array<Record<string, unknown>>;
  const variants = saved.variants as Array<Record<string, unknown>>;
  const forms = saved.forms as Array<Record<string, unknown>>;
  // Keys are deliberately YAML-only. A copy gets a new identity while its
  // original and every reference from another entry keep theirs.
  const copied = {
    ...saved,
    traits: [{ ...traits[0], key: 'keen-copy', name: 'Renamed copy' }, ...traits],
    skills: [...skills, { ...skills[0], key: 'lore-copy' }],
    variants: [...variants, { ...variants[0], key: 'variant-copy', name: 'Renamed variant copy' }],
    forms: [...forms, { ...forms[0], key: 'form-copy', name: 'Renamed form copy' }],
  };
  await editing.getByRole('textbox', { name: 'Entry as YAML' }).fill(JSON.stringify(copied));
  await saveEntry(editing);
  await page.reload();
  const reopened = await editEntry(page, 'Identity race');
  await chooseAction(reopened, 'More for Identity race', 'Edit as YAML');
  await expect(reopened.getByRole('textbox', { name: 'Entry as YAML' })).toHaveValue(/keen-copy/);
  await expect
    .poll(async () => {
      const current = await storedEntry(page, campaign.id, 'races', 'Identity race');
      return {
        traits: (current?.traits as Array<{ key: string; name: string }>).map(({ key, name }) => ({
          key,
          name,
        })),
        skills: (current?.skills as Array<{ key: string }>).map(({ key }) => key),
        variants: (current?.variants as Array<{ key: string; name: string }>).map(
          ({ key, name }) => ({ key, name }),
        ),
        forms: (current?.forms as Array<{ key: string; name: string }>).map(({ key, name }) => ({
          key,
          name,
        })),
      };
    })
    .toEqual({
      traits: [
        { key: 'keen-copy', name: 'Renamed copy' },
        { key: 'keen', name: 'Keen' },
      ],
      skills: ['lore', 'lore-copy'],
      variants: [
        { key: 'variant-original', name: 'Variant' },
        { key: 'variant-copy', name: 'Renamed variant copy' },
      ],
      forms: [
        { key: 'form-original', name: 'Form' },
        { key: 'form-copy', name: 'Renamed form copy' },
      ],
    });
  await page.goto(`/characters/${character.id}`);
  await selectCharacterSection(page, 'Overview');
  await page.getByRole('button', { name: 'Change race: Human' }).click();
  const dialog = page.getByRole('dialog', { name: 'Choose race' });
  await dialog.locator('select').first().selectOption(race.id);
  await dialog.getByLabel('Identity lens').check();
  await expect(dialog.getByText('Renamed copy')).toBeVisible();
  await expect(dialog.getByText('Lens Keen')).toBeVisible();
});

test('race variants follow base changes after reload and Keep preserves only the chosen variant', async ({
  page,
}) => {
  test.setTimeout(120_000);
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.goto('/register');
  await page.getByLabel(/email/i).fill(`race-follow-${suffix()}@example.com`);
  await page.getByLabel(/display name/i).fill('Race follow QA');
  await page.getByLabel(/^password\b/i).fill('CorrectHorseBatteryStaple1');
  await page.getByRole('button', { name: /create account/i }).click();
  await expect(page.getByRole('navigation')).toBeVisible({ timeout: 15_000 });
  const campaign = await create<{ id: string }>(page, '/campaigns', {
    name: `Variant follow ${suffix()}`,
  });
  const race = await create<{ id: string }>(page, `/campaigns/${campaign.id}/library/races`, {
    key: 'follow-race',
    name: 'Follow race',
    points: 10,
    attributeModifiers: { st: 1 },
    variants: [
      { key: 'following', name: 'Following variant', points: 10, attributeModifiers: { st: 1 } },
      { key: 'kept', name: 'Kept variant', points: 10, attributeModifiers: { st: 1 } },
    ],
  });
  const character = await create<{ id: string }>(page, '/characters', {
    name: 'Existing race purchase',
    campaignId: campaign.id,
  });
  await page.goto(`/characters/${character.id}`);
  await selectCharacterSection(page, 'Overview');
  await page.getByRole('button', { name: 'Change race: Human', exact: true }).click();
  const choice = page.getByRole('dialog', { name: 'Choose race' });
  await choice.locator('select').first().selectOption(race.id);
  await choice.getByRole('combobox', { name: 'Variant', exact: true }).selectOption('following');
  await choice.getByRole('button', { name: 'Apply race', exact: true }).click();
  await expect(
    page.getByRole('button', { name: 'Change race: Following variant', exact: true }),
  ).toBeVisible();

  await page.goto(`/campaigns/${campaign.id}/library?section=races`);
  let editing = await editEntry(page, 'Follow race');
  await line(editing, 'Attributes').fill('ST +2');
  await expect(
    editing.getByRole('button', { name: 'Keep ST +1 for Following variant', exact: true }),
  ).toBeVisible();
  await expect(
    editing.getByRole('button', { name: 'Keep ST +1 for Kept variant', exact: true }),
  ).toBeVisible();

  // A reload resumes the raw base edit and its pending inheritance decisions.
  await page.reload();
  await expect(page.getByRole('article', { name: 'Edit Follow race', exact: true })).toBeVisible();
  editing = page.getByRole('article', { name: 'Edit Follow race', exact: true });
  await expect(line(editing, 'Attributes')).toHaveValue('ST +2');
  await editing.getByRole('button', { name: 'Keep ST +1 for Kept variant', exact: true }).click();
  await expect(line(editing, 'Variant').last()).toHaveValue(/ST \+1/);
  await expect(
    editing.getByRole('button', { name: 'Keep ST +1 for Kept variant', exact: true }),
  ).toHaveCount(0);
  await expect(
    editing.getByRole('button', { name: 'Keep ST +1 for Following variant', exact: true }),
  ).toBeVisible();
  await saveEntry(editing);
  await expect
    .poll(async () => {
      const saved = await storedEntry(page, campaign.id, 'races', 'Follow race');
      return {
        base: saved?.attributeModifiers,
        variants: saved?.variants,
      };
    })
    .toMatchObject({
      base: { st: 2 },
      variants: [
        { key: 'following', attributeModifiers: { st: 2 } },
        { key: 'kept', attributeModifiers: { st: 1 } },
      ],
    });

  // Saved differences survive reload; a second base change follows only where
  // the previous value was not kept.
  await page.reload();
  editing = await editEntry(page, 'Follow race');
  await expect(line(editing, 'Variant').nth(1)).toHaveValue(/but ST \+1/);
  await line(editing, 'Attributes').fill('ST +3');
  await expect(
    editing.getByRole('button', { name: 'Keep ST +2 for Following variant', exact: true }),
  ).toBeVisible();
  await expect(editing.getByRole('button', { name: /for Kept variant$/ })).toHaveCount(0);
  await saveEntry(editing);
  await expect
    .poll(async () => {
      const saved = await storedEntry(page, campaign.id, 'races', 'Follow race');
      return (saved?.variants as Array<{ key: string; attributeModifiers: { st?: number } }>).map(
        ({ key, attributeModifiers }) => ({ key, st: attributeModifiers.st }),
      );
    })
    .toEqual([
      { key: 'following', st: 3 },
      { key: 'kept', st: 1 },
    ]);

  // Updating the library must not rewrite a purchase already on a character.
  await page.goto(`/characters/${character.id}`);
  await selectCharacterSection(page, 'Overview');
  const strength = page.getByLabel('ST base').locator('xpath=../..');
  await expect(strength.getByText('11', { exact: true })).toBeVisible();
  await expect(strength.getByText('+1', { exact: true })).toBeVisible();
});
