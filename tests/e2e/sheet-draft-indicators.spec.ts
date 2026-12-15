import { type Page, expect } from '@playwright/test';
import { test } from './authenticated-fixture';
import { selectCharacterSection } from './character-navigation';

async function accessToken(page: Page): Promise<string> {
  return page.evaluate(() => {
    const raw = localStorage.getItem('gpc.tokenPair.v1');
    if (!raw) throw new Error('Missing synthetic session');
    return (JSON.parse(raw) as { accessToken: string }).accessToken;
  });
}

async function createCharacter(page: Page, name: string) {
  const bearer = await accessToken(page);
  const response = await page.request.post('/api/v1/characters', {
    data: { name },
    headers: { authorization: `Bearer ${bearer}` },
  });
  expect(response.ok(), await response.text()).toBeTruthy();
  return (await response.json()) as { id: string };
}

interface DraftForm {
  tab: string;
  /** Button that opens the add form (a dialog for items). */
  open: string;
  field: string;
  close: string;
  dialog?: string;
}

const FORMS = {
  trait: { tab: 'Traits', open: '+ Add trait', field: 'Trait name', close: 'Close add form' },
  skill: { tab: 'Skills', open: '+ Add skill', field: 'Skill', close: 'Close add form' },
  language: {
    tab: 'Skills',
    open: '+ Add language',
    field: 'Language',
    close: 'Close add form',
  },
  technique: {
    tab: 'Skills',
    open: '+ Add technique',
    field: 'Technique',
    close: 'Close add form',
  },
  spell: { tab: 'Magic', open: '+ Add spell', field: 'Spell', close: 'Close add form' },
  item: {
    tab: 'Inventory',
    open: 'Add item',
    field: 'Item name',
    close: 'Close',
    dialog: 'Add item',
  },
} satisfies Record<string, DraftForm>;

/**
 * Leave an unfinished creation form behind through the real workflow: open the
 * add form, type a name and close it. The stored draft is whatever the app writes.
 */
async function startDraft(page: Page, kind: keyof typeof FORMS) {
  const form = FORMS[kind];
  await selectCharacterSection(page, form.tab);
  await page.getByRole('button', { name: form.open, exact: true }).click();
  const scope = form.dialog ? page.getByRole('dialog', { name: form.dialog }) : page;
  await scope.getByLabel(form.field, { exact: true }).fill(`Half-typed ${kind}`);
  // Other collections keep their closed forms mounted with their own drafts.
  await expect(
    scope.getByText('Unsaved changes', { exact: true }).filter({ visible: true }),
  ).toBeVisible();
  await scope.getByRole('button', { name: form.close, exact: true }).click();
}

async function discardDraft(page: Page, kind: keyof typeof FORMS) {
  const form = FORMS[kind];
  await selectCharacterSection(page, form.tab);
  await page.getByRole('button', { name: `Resume ${kind} draft`, exact: true }).click();
  await page.getByRole('button', { name: 'Discard draft', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: /^Discard changes to / });
  await dialog.getByRole('button', { name: 'Discard changes', exact: true }).click();
  await expect(page.getByRole('button', { name: form.open, exact: true })).toBeVisible();
}

const MARKED = ['Traits', 'Skills', 'Magic', 'Inventory'] as const;
const UNMARKED = ['Overview', 'Combat', 'History'] as const;
const KINDS = ['trait', 'skill', 'spell', 'item'] as const;

test('unfinished creation drafts mark destinations and collection headings', async ({ page }) => {
  const character = await createCharacter(page, 'Draft Indicator Character');
  const other = await createCharacter(page, 'Other Character');
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.goto(`/characters/${character.id}`);
  await expect(page.locator('.sheet-dock')).toBeVisible();

  const dock = page.locator('.sheet-dock');
  const before = await dock.getByRole('button', { name: 'Skills', exact: true }).boundingBox();
  const iconBefore = await dock
    .getByRole('button', { name: 'Skills', exact: true })
    .locator('svg')
    .first()
    .boundingBox();
  await expect(dock.locator('.sheet-draft-pencil')).toHaveCount(0);

  // Another character's draft never marks this sheet.
  await page.goto(`/characters/${other.id}`);
  await expect(dock).toBeVisible();
  for (const kind of KINDS) await startDraft(page, kind);
  await expect(dock.locator('.sheet-draft-pencil')).toHaveCount(KINDS.length);
  await page.goto(`/characters/${character.id}`);
  await expect(dock).toBeVisible();
  await expect(dock.locator('.sheet-draft-pencil')).toHaveCount(0);

  for (const kind of KINDS) await startDraft(page, kind);
  await selectCharacterSection(page, 'Overview');
  for (const tab of MARKED) {
    const button = dock.getByRole('button', { name: tab, exact: true });
    await expect(button.locator('.sheet-draft-pencil')).toBeVisible();
    await expect(button).toHaveAccessibleDescription('Unfinished draft');
  }
  for (const tab of UNMARKED) {
    const button = dock.getByRole('button', { name: tab, exact: true });
    await expect(button.locator('.sheet-draft-pencil')).toHaveCount(0);
    await expect(button).toHaveAccessibleDescription('');
  }
  const after = await dock.getByRole('button', { name: 'Skills', exact: true }).boundingBox();
  const iconAfter = await dock
    .getByRole('button', { name: 'Skills', exact: true })
    .locator('svg')
    .first()
    .boundingBox();
  expect(after).toEqual(before);
  expect(iconAfter).toEqual(iconBefore);
  // Pencil stays inside its destination and clear of the label.
  const pencil = await dock
    .getByRole('button', { name: 'Skills', exact: true })
    .locator('.sheet-draft-pencil')
    .boundingBox();
  if (!pencil || !after) throw new Error('Missing Skills destination or pencil box');
  expect(pencil.x).toBeGreaterThanOrEqual(after.x);
  expect(pencil.x + pencil.width).toBeLessThanOrEqual(after.x + after.width);
  expect(pencil.y).toBeGreaterThanOrEqual(after.y);

  // Navigation still works and names stay unchanged.
  await selectCharacterSection(page, 'Skills');
  await expect(page.getByRole('heading', { name: 'Skills', exact: true }).first()).toBeVisible();
  const skills = page.getByRole('button', { name: 'Skills', exact: true }).filter({
    has: page.locator('.label-eyebrow'),
  });
  await expect(skills).toHaveAccessibleDescription('Unfinished draft');
  const techniques = page.getByRole('button', { name: 'Techniques', exact: true });
  await expect(techniques).toHaveAccessibleDescription('');
  await startDraft(page, 'language');
  await selectCharacterSection(page, 'Skills');
  const languages = page.getByRole('button', { name: 'Languages', exact: true });
  await expect(languages).toHaveAccessibleDescription('Unfinished draft');
  await startDraft(page, 'technique');
  await selectCharacterSection(page, 'Skills');
  await expect(techniques).toHaveAccessibleDescription('Unfinished draft');

  // Folded headings keep the indicator.
  await languages.click();
  await expect(languages).toHaveAttribute('aria-expanded', 'false');
  await expect(languages.locator('svg').last()).toBeVisible();
  await expect(languages).toHaveAccessibleDescription('Unfinished draft');

  // Mobile petals carry the same indicator without moving the controls.
  await page.setViewportSize({ width: 390, height: 700 });
  await page.getByRole('button', { name: 'Open character navigation', exact: true }).click();
  const flower = page.locator('.sheet-flower');
  for (const tab of MARKED) {
    const petal = flower.getByRole('button', { name: tab, exact: true });
    await expect(petal.locator('.sheet-draft-pencil')).toBeVisible();
    await expect(petal).toHaveAccessibleDescription('Unfinished draft');
    const box = await petal.boundingBox();
    const mark = await petal.locator('.sheet-draft-pencil').boundingBox();
    if (!box || !mark) throw new Error(`${tab} petal or its draft mark has no layout box`);
    expect(mark.x).toBeGreaterThanOrEqual(0);
    expect(mark.y).toBeGreaterThanOrEqual(0);
    expect(box.width).toBeGreaterThanOrEqual(44);
  }
  for (const tab of UNMARKED) {
    await expect(
      flower.getByRole('button', { name: tab, exact: true }).locator('.sheet-draft-pencil'),
    ).toHaveCount(0);
  }

  // Each discard clears only that collection. Skills also owns languages and techniques.
  await page.getByRole('button', { name: 'Close character navigation', exact: true }).click();
  await page.setViewportSize({ width: 1280, height: 900 });
  await languages.click();
  await discardDraft(page, 'language');
  await discardDraft(page, 'technique');
  await expect(dock.locator('.sheet-draft-pencil')).toHaveCount(MARKED.length);
  for (const kind of KINDS) {
    await discardDraft(page, kind);
    const target = dock.getByRole('button', { name: FORMS[kind].tab, exact: true });
    await expect(target.locator('.sheet-draft-pencil')).toHaveCount(0);
  }
  await page.reload();
  await expect(dock).toBeVisible();
  await expect(dock.locator('.sheet-draft-pencil')).toHaveCount(0);
});
