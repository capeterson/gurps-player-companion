/**
 * The campaign library at realistic scale: hundreds of skills and spells
 * across many colleges must stay navigable (groups, category search and
 * deep links), render Markdown only for opened entries, and
 * keep working offline because the library is sync-backed.
 *
 * One account and page are reused for every width (rate-limited sign-up).
 */
import { type Page, expect, test } from '@playwright/test';
import { descriptionField, editEntry, entryRow, saveEntry } from './library-editor';

const COLLEGES = Array.from(
  { length: 20 },
  (_, index) => `College ${String(index).padStart(2, '0')}`,
);
const WIDTHS = [390, 639, 640, 641, 1023, 1024, 1025, 1280];

async function register(page: Page) {
  await page.goto('/register');
  await page
    .getByLabel(/email/i)
    .fill(`library-scale-${Date.now()}-${Math.random().toString(36).slice(2)}@example.com`);
  await page.getByLabel(/display name/i).fill('Library GM');
  await page.getByLabel(/^password\b/i).fill('CorrectHorseBatteryStaple1');
  await page.getByRole('button', { name: /create account/i }).click();
  await expect(page).toHaveURL(/(\/|\/characters)$/, { timeout: 15_000 });
}

async function token(page: Page): Promise<string> {
  return page.evaluate(
    () => JSON.parse(localStorage.getItem('gpc.tokenPair.v1') ?? '{}').accessToken as string,
  );
}

async function request(page: Page, method: 'GET' | 'POST', path: string, data?: object) {
  const response = await page.request.fetch(`/api/v1${path}`, {
    method,
    ...(data ? { data } : {}),
    headers: { Authorization: `Bearer ${await token(page)}` },
  });
  expect(response.ok(), await response.text()).toBeTruthy();
  return response.json();
}

async function seedLargeLibrary(page: Page): Promise<string> {
  const campaign = await request(page, 'POST', '/campaigns', { name: 'Scale campaign' });
  const skills = Array.from({ length: 300 }, (_, index) => ({
    name: `Skill ${String(index).padStart(3, '0')}`,
    attribute: ['ST', 'DX', 'IQ', 'HT', 'Will', 'Per'][index % 6],
    difficulty: ['E', 'A', 'H', 'VH'][index % 4],
    description: `Practised **technique** number ${index} with a long explanatory paragraph that should stay on one line when collapsed.`,
  }));
  const spells = Array.from({ length: 300 }, (_, index) => ({
    name: `Spell ${String(index).padStart(3, '0')}`,
    college: COLLEGES[index % COLLEGES.length],
    difficulty: index % 2 ? 'VH' : 'H',
    baseEnergyCost: (index % 9) + 1,
    description: `Casts **effect ${index}** at range.`,
  }));
  // JSON is valid YAML, and one import keeps seeding to a single request.
  const yaml = JSON.stringify({ version: 11, library: { traits: [], skills, items: [], spells } });
  await request(page, 'POST', `/campaigns/${campaign.id}/library/import`, { yaml, mode: 'merge' });
  return campaign.id as string;
}

async function expectNoPageOverflow(page: Page, width: number) {
  await expect
    .poll(() => page.evaluate(() => document.documentElement.scrollWidth))
    .toBeLessThanOrEqual(width);
}

test('navigates a large library at every breakpoint and edits it offline', async ({ page }) => {
  test.setTimeout(180_000);
  await page.setViewportSize({ width: 1280, height: 900 });
  await register(page);
  const campaignId = await seedLargeLibrary(page);
  const library = (await request(page, 'GET', `/campaigns/${campaignId}/library`)) as {
    spells: { id: string; name: string }[];
    skills: { id: string; name: string }[];
  };
  const target = library.spells.find((spell) => spell.name === 'Spell 257');
  if (!target) throw new Error('seeded spell missing');

  await page.goto(`/campaigns/${campaignId}/library?section=spells`);
  await expect(entryRow(page, 'Spell 000')).toBeVisible({ timeout: 30_000 });

  for (const width of WIDTHS) {
    await test.step(`${width}px`, async () => {
      await page.setViewportSize({ width, height: 800 });
      await page.evaluate(() => window.scrollTo(0, 0));
      const groups = page.locator('.library-group-heading');
      await expect(groups).toHaveCount(20);
      await expect(page.getByRole('listitem')).toHaveCount(300);
      await expect(page.locator('.markdown-body')).toHaveCount(0);
      const group = groups.filter({ hasText: 'College 19' }).getByRole('button');
      await group.scrollIntoViewIfNeeded();
      await group.click();
      await expect(group).toHaveAttribute('aria-expanded', 'false');
      await expect(entryRow(page, 'Spell 019')).toHaveCount(0);
      await group.click();
      await expect(group).toHaveAttribute('aria-expanded', 'true');
      const row = entryRow(page, 'Spell 019');
      await row.scrollIntoViewIfNeeded();
      await expect(row).toBeInViewport();
      const [rowBox, editBox] = await Promise.all([
        row.boundingBox(),
        page.getByRole('button', { name: 'Edit Spell 019', exact: true }).boundingBox(),
      ]);
      if (!rowBox || !editBox) throw new Error('Spell row is not measurable');
      expect(rowBox.x + rowBox.width).toBeLessThanOrEqual(editBox.x);
      expect(editBox.x + editBox.width).toBeLessThanOrEqual(width);
      await expectNoPageOverflow(page, width);
    });
  }

  await test.step('category search narrows a large list without losing other matches', async () => {
    const search = page.getByRole('searchbox', { name: 'Search library' });
    await search.fill('Spell 257');
    await expect(page.getByRole('listitem')).toHaveCount(1);
    await expect(entryRow(page, 'Spell 257')).toBeVisible();
    await expect(page.getByRole('status')).toHaveText('1 of 300 spells');
    await page.getByRole('button', { name: 'Clear filters', exact: true }).click();
    await expect(page.getByRole('listitem')).toHaveCount(300);
    const college = page.getByRole('region', { name: 'College 00', exact: true });
    await expect(college.getByRole('listitem').first()).toContainText('Spell 000');
    await expect(college.getByRole('listitem').last()).toContainText('Spell 280');
  });

  await test.step('opening an entry renders its Markdown; a deep link reopens it', async () => {
    await page.goto(`/campaigns/${campaignId}/library?section=spells&open=${target.id}`);
    const row = entryRow(page, 'Spell 257');
    await expect(row).toHaveAttribute('aria-current', 'true', { timeout: 30_000 });
    await expect(page.getByRole('article', { name: 'Spell 257', exact: true })).toBeVisible();
    await expect(page.locator('.markdown-body strong')).toHaveText('effect 257');
    // Only the opened entry mounted a Markdown renderer.
    await expect(page.locator('.markdown-body')).toHaveCount(1);
  });

  await test.step('an offline edit is kept locally and syncs after reconnecting', async () => {
    await page.goto(`/campaigns/${campaignId}/library?section=skills&q=Skill+042`);
    await expect(page.getByRole('status')).toHaveText('1 of 300 skills', {
      timeout: 30_000,
    });
    await page.context().setOffline(true);
    await page.evaluate(() => window.dispatchEvent(new Event('offline')));
    const entry = await editEntry(page, 'Skill 042');
    await descriptionField(entry).click();
    await entry.getByRole('button', { name: 'Edit raw markdown' }).click();
    await descriptionField(entry).fill('Edited **offline**');
    await saveEntry(entry);
    await entryRow(page, 'Skill 042').click();
    await expect(page.getByText('Edited offline', { exact: true })).toBeVisible();

    await page.context().setOffline(false);
    await page.evaluate(() => window.dispatchEvent(new Event('online')));
    const skillId = library.skills.find((entry) => entry.name === 'Skill 042')?.id;
    await expect
      .poll(
        async () => {
          const current = (await request(page, 'GET', `/campaigns/${campaignId}/library`)) as {
            skills: { id: string; description: string | null }[];
          };
          return current.skills.find((entry) => entry.id === skillId)?.description;
        },
        { timeout: 30_000 },
      )
      .toBe('Edited **offline**');
  });
});
