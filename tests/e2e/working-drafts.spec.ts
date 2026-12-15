import { type Locator, type Page, expect } from '@playwright/test';
import { test } from './authenticated-fixture';
import { selectCharacterSection } from './character-navigation';
import { attachReviewScreenshot } from './review-artifacts';

/**
 * Real working drafts, driven only through the visible UI: nothing here seeds
 * IndexedDB. `sheet-draft-indicators.spec.ts` covers the dock/petal markers
 * from stored rows; this scenario proves the form actually produces, resumes
 * and discards them.
 */

async function createViaApi<T>(page: Page, path: string, data: object): Promise<T> {
  const accessToken = await page.evaluate(() => {
    const pair = JSON.parse(localStorage.getItem('gpc.tokenPair.v1') ?? '{}') as {
      accessToken?: string;
    };
    if (!pair.accessToken) throw new Error('Missing synthetic session');
    return pair.accessToken;
  });
  const response = await page.request.post(`/api/v1${path}`, {
    data,
    headers: { authorization: `Bearer ${accessToken}` },
  });
  expect(response.ok(), `${path}: ${response.status()} ${await response.text()}`).toBeTruthy();
  return (await response.json()) as T;
}

const DESKTOP = { width: 1280, height: 900 };
const NARROW = { width: 390, height: 700 };

/** The dialog's visible box lies inside the viewport at the current size. */
async function expectInsideViewport(page: Page, dialog: Locator) {
  const viewport = page.viewportSize();
  if (!viewport) throw new Error('Missing viewport');
  const box = await dialog.locator('.modal-box').boundingBox();
  if (!box) throw new Error('Missing dialog box');
  expect(box.x).toBeGreaterThanOrEqual(0);
  expect(box.y).toBeGreaterThanOrEqual(0);
  expect(box.x + box.width).toBeLessThanOrEqual(viewport.width);
  expect(box.y + box.height).toBeLessThanOrEqual(viewport.height);
  for (const name of ['Keep editing', 'Discard changes']) {
    const button = await dialog.getByRole('button', { name, exact: true }).boundingBox();
    if (!button) throw new Error(`Missing ${name} button`);
    expect(button.x).toBeGreaterThanOrEqual(0);
    expect(button.x + button.width).toBeLessThanOrEqual(viewport.width);
    expect(button.y + button.height).toBeLessThanOrEqual(viewport.height);
  }
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(
    true,
  );
}

/** The Skills destination carries the unfinished-draft marker (or none). */
async function expectSkillsMarked(page: Page, marked: boolean) {
  const viewport = page.viewportSize();
  if (!viewport) throw new Error('Missing viewport');
  if (viewport.width >= 1280) {
    const button = page.locator('.sheet-dock').getByRole('button', { name: 'Skills', exact: true });
    await expect(button.locator('.sheet-draft-pencil')).toHaveCount(marked ? 1 : 0);
    await expect(button).toHaveAccessibleDescription(marked ? 'Unfinished draft' : '');
    return;
  }
  await page.getByRole('button', { name: 'Open character navigation', exact: true }).click();
  const petal = page.locator('.sheet-flower').getByRole('button', { name: 'Skills', exact: true });
  await expect(petal.locator('.sheet-draft-pencil')).toHaveCount(marked ? 1 : 0);
  await expect(petal).toHaveAccessibleDescription(marked ? 'Unfinished draft' : '');
  await page.keyboard.press('Escape');
}

async function openSkills(page: Page) {
  await selectCharacterSection(page, 'Skills');
  await expect(page.getByText(/^\d+ skills?$/)).toBeVisible();
}

test('an add-skill draft survives close, navigation and reload, and discards only on confirmation', async ({
  page,
}, testInfo) => {
  test.setTimeout(120_000);
  await page.setViewportSize(DESKTOP);
  const campaign = await createViaApi<{ id: string }>(page, '/campaigns', {
    name: 'Working Draft Campaign',
  });
  const character = await createViaApi<{ id: string }>(page, '/characters', {
    name: 'Working Draft Character',
    campaignId: campaign.id,
  });
  const sheet = `/characters/${character.id}`;
  await page.goto(sheet);
  await openSkills(page);
  const count = page.getByText('0 skills', { exact: true });
  await expect(count).toBeVisible();
  await expectSkillsMarked(page, false);

  // An untouched form leaves nothing behind.
  await page.getByRole('button', { name: '+ Add skill', exact: true }).click();
  await page.getByRole('button', { name: 'Close add form', exact: true }).click();
  await expect(page.getByRole('button', { name: '+ Add skill', exact: true })).toBeVisible();
  await expectSkillsMarked(page, false);

  // A partially typed form becomes a draft, with no skill created.
  await page.getByRole('button', { name: '+ Add skill', exact: true }).click();
  const name = page.getByLabel('Skill', { exact: true });
  await name.fill('Half-typed Broadsword');
  await page.getByLabel('Pts', { exact: true }).fill('4');
  await expect(page.getByText('Unsaved changes', { exact: true })).toBeVisible();
  await expectSkillsMarked(page, true);
  await attachReviewScreenshot(page, testInfo, 'skill-draft-open-desktop');

  // Closing keeps it: the toggle now resumes the draft.
  await page.getByRole('button', { name: 'Close add form', exact: true }).click();
  await expect(page.getByLabel('Skill', { exact: true })).toBeHidden();
  const resume = page.getByRole('button', { name: 'Resume skill draft', exact: true });
  await expect(resume).toBeVisible();
  await expectSkillsMarked(page, true);
  await expect(count).toBeVisible();

  // Routing away and back, then a full reload, still resume it.
  await selectCharacterSection(page, 'Overview');
  await openSkills(page);
  await expect(resume).toBeVisible();
  await page.goto('/characters');
  await page.goto(sheet);
  await openSkills(page);
  await expect(resume).toBeVisible();
  await page.reload();
  await openSkills(page);
  await expectSkillsMarked(page, true);
  await expect(count).toBeVisible();
  await resume.click();
  await expect(page.getByLabel('Skill', { exact: true })).toHaveValue('Half-typed Broadsword');
  await expect(page.getByLabel('Pts', { exact: true })).toHaveValue('4');
  await expect(page.getByText('Unsaved changes', { exact: true })).toBeVisible();

  // Discard asks first; Keep editing changes nothing, at desktop width.
  const discard = page.getByRole('button', { name: 'Discard draft', exact: true });
  await discard.click();
  const dialog = page.getByRole('dialog', { name: /^Discard changes to / });
  await expect(dialog).toBeVisible();
  await expectInsideViewport(page, dialog);
  await expect(dialog.getByRole('button', { name: 'Keep editing', exact: true })).toBeFocused();
  await attachReviewScreenshot(page, testInfo, 'skill-discard-dialog-desktop', {
    animations: 'disabled',
  });
  await page.keyboard.press('Escape');
  await expect(dialog).toBeHidden();
  await expect(page.getByLabel('Skill', { exact: true })).toHaveValue('Half-typed Broadsword');
  await expect(page.getByLabel('Pts', { exact: true })).toHaveValue('4');
  await expectSkillsMarked(page, true);
  await expect(count).toBeVisible();

  // Same dialog at a narrow width, then confirm.
  await page.setViewportSize(NARROW);
  await expect(page.getByLabel('Skill', { exact: true })).toHaveValue('Half-typed Broadsword');
  await expectSkillsMarked(page, true);
  await discard.click();
  await expect(dialog).toBeVisible();
  await expectInsideViewport(page, dialog);
  await attachReviewScreenshot(page, testInfo, 'skill-discard-dialog-narrow', {
    animations: 'disabled',
  });
  await dialog.getByRole('button', { name: 'Keep editing', exact: true }).click();
  await expect(dialog).toBeHidden();
  await expect(page.getByLabel('Pts', { exact: true })).toHaveValue('4');
  await discard.click();
  await expect(dialog).toBeVisible();
  await dialog.getByRole('button', { name: 'Discard changes', exact: true }).click();
  await expect(dialog).toBeHidden();

  // Nothing was created; the draft, its marker and the form are gone.
  await expect(page.getByRole('button', { name: '+ Add skill', exact: true })).toBeVisible();
  await expect(page.getByLabel('Skill', { exact: true })).toBeHidden();
  await expect(count).toBeVisible();
  await expectSkillsMarked(page, false);
  await page.reload();
  await openSkills(page);
  await expect(page.getByRole('button', { name: '+ Add skill', exact: true })).toBeVisible();
  await expect(count).toBeVisible();
  await expectSkillsMarked(page, false);
});

test('an adventure-log entry draft survives close and reopen until explicitly saved', async ({
  page,
}, testInfo) => {
  test.setTimeout(120_000);
  await page.setViewportSize(DESKTOP);
  const campaign = await createViaApi<{ id: string }>(page, '/campaigns', {
    name: 'Working Draft Log Campaign',
  });
  await page.goto(`/campaigns/${campaign.id}/log`);
  const all = page.getByRole('button', { name: /^All\s*0$/ });
  await expect(all).toBeVisible();

  // A clean form closes without leaving a draft.
  await page.getByRole('button', { name: '+ New entry', exact: true }).click();
  await expect(page.getByRole('form', { name: 'New adventure log entry' })).toBeVisible();
  await page.getByRole('button', { name: 'Close', exact: true }).click();
  await expect(page.getByRole('button', { name: '+ New entry', exact: true })).toBeVisible();

  // Typing then closing keeps the text and saves nothing.
  const title = 'The Draft Heist of Greymoor';
  await page.getByRole('button', { name: '+ New entry', exact: true }).click();
  const form = page.getByRole('form', { name: 'New adventure log entry' });
  await form.getByLabel('Title', { exact: true }).fill(title);
  await form.getByLabel('Location', { exact: true }).fill('Greymoor cellars');
  await expect(form.getByText('Unsaved changes', { exact: true })).toBeVisible();
  await attachReviewScreenshot(page, testInfo, 'log-draft-open-desktop');
  await form.getByRole('button', { name: 'Close', exact: true }).click();
  await expect(form).toBeHidden();
  await expect(all).toBeVisible();
  await expect(page.getByRole('heading', { name: title })).toHaveCount(0);

  // Reopening, even after a reload, shows exactly what was typed.
  await page.reload();
  const resume = page.getByRole('button', { name: 'Resume draft', exact: true });
  await expect(resume).toBeVisible();
  await resume.click();
  await expect(form.getByLabel('Title', { exact: true })).toHaveValue(title);
  await expect(form.getByLabel('Location', { exact: true })).toHaveValue('Greymoor cellars');
  await expect(form.getByText('Unsaved changes', { exact: true })).toBeVisible();

  // Only the explicit save creates the entry and consumes the draft.
  await form.getByRole('button', { name: 'Save entry', exact: true }).click();
  await expect(form).toBeHidden();
  await expect(page.getByText(title, { exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: /^All\s*1$/ })).toBeVisible();
  await expect(page.getByRole('button', { name: '+ New entry', exact: true })).toBeVisible();
  await page.reload();
  await expect(page.getByText(title, { exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: /^All\s*1$/ })).toBeVisible();
  await expect(page.getByRole('button', { name: '+ New entry', exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Resume draft', exact: true })).toHaveCount(0);
  await attachReviewScreenshot(page, testInfo, 'log-saved-desktop');
});
