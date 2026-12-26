import { type Page, expect } from '@playwright/test';
import { test } from './authenticated-fixture';
import { attachReviewScreenshot } from './review-artifacts';

/**
 * The player's builder against the real server: a reviewed build reaches the
 * server, and one applied offline arrives after reconnecting. Screenshots at
 * phone and desktop widths, plus the widths around the layout's breakpoint.
 */

async function api<T>(page: Page, path: string, data?: object): Promise<T> {
  const accessToken = await page.evaluate(
    () => JSON.parse(localStorage.getItem('gpc.tokenPair.v1') ?? '{}').accessToken as string,
  );
  const headers = { authorization: `Bearer ${accessToken}` };
  const response = data
    ? await page.request.post(`/api/v1${path}`, { data, headers })
    : await page.request.get(`/api/v1${path}`, { headers });
  expect(response.ok(), `${path}: ${response.status()} ${await response.text()}`).toBeTruthy();
  return (await response.json()) as T;
}

const entry = (name: string) => ({ key: name.toLowerCase(), sourceId: null });
const DESKTOP = { width: 1280, height: 900 };
const PHONE = { width: 390, height: 844 };

async function seed(page: Page) {
  const campaign = await api<{ id: string }>(page, '/campaigns', {
    name: 'Lantern Coast',
    pointTarget: 150,
    disadvantageCap: 75,
  });
  const library = `/campaigns/${campaign.id}/library`;
  for (const [name, kind, basePoints] of [
    ['Quay Sense', 'advantage', 5],
    ['Sure Footing', 'advantage', 5],
    ['Night Watch', 'disadvantage', -5],
    ['Guild Dues', 'disadvantage', -4],
    ['Dock Oath', 'disadvantage', -1],
  ] as const) {
    await api(page, `${library}/traits`, { name, key: name.toLowerCase(), kind, basePoints });
  }
  for (const name of ['Broadsword', 'Spear']) {
    await api(page, `${library}/skills`, {
      name,
      key: name.toLowerCase(),
      attribute: 'DX',
      difficulty: 'A',
      tags: ['weapon'],
    });
  }
  const buy = (id: string, target: object) => ({ id, kind: 'buy', target });
  const stat = (id: string, axis: string, value: number) =>
    buy(id, { kind: 'stat', axis, basis: 'score', value });
  const trait = (id: string, traitKind: string, name: string) =>
    buy(id, { kind: 'trait', traitKind, entry: entry(name) });
  await api(page, `${library}/build-templates`, {
    name: 'Harbor Runner',
    description: 'Ask the harbormaster about papers before play.',
    plan: {
      version: 1,
      root: 'all',
      nodes: [
        { id: 'all', kind: 'all', children: ['dx', 'adv', 'pool', 'weapon', 'lenses'] },
        stat('dx', 'dx', 11),
        { id: 'adv', kind: 'choose', min: 1, max: 1, children: ['quay', 'sure'] },
        trait('quay', 'advantage', 'Quay Sense'),
        trait('sure', 'advantage', 'Sure Footing'),
        { id: 'pool', kind: 'spend', points: -5, children: ['night', 'dues', 'oath'] },
        trait('night', 'disadvantage', 'Night Watch'),
        trait('dues', 'disadvantage', 'Guild Dues'),
        trait('oath', 'disadvantage', 'Dock Oath'),
        buy('weapon', { kind: 'skill', entry: { tag: 'weapon' }, unit: 'points', value: 4 }),
        { id: 'lenses', kind: 'choose', min: 0, max: 1, children: ['courier'] },
        { id: 'courier', kind: 'lens', label: 'Sworn courier', children: ['will'] },
        buy('will', { kind: 'stat', axis: 'will', basis: 'add', value: 1 }),
      ],
    },
  });
  await api(page, `${library}/build-templates`, {
    name: 'Night Lookout with a deliberately long occupational template name',
    printedPoints: 10,
    plan: {
      version: 1,
      root: 'all',
      nodes: [{ id: 'all', kind: 'all', children: ['ht'] }, stat('ht', 'ht', 11)],
    },
  });
  const character = await api<{ id: string }>(page, '/characters', {
    name: 'Mara Venn',
    campaignId: campaign.id,
  });
  return character.id;
}

async function expectContained(page: Page) {
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(
    true,
  );
  // Every control of the builder stays inside its card.
  expect(
    await page.locator('section.card').evaluate((card) => {
      const bounds = card.getBoundingClientRect();
      return [...card.querySelectorAll('button, a, input, select, label')]
        .filter((el) => {
          const box = el.getBoundingClientRect();
          return box.width > 0 && (box.left < bounds.left - 1 || box.right > bounds.right + 1);
        })
        .map((el) => el.outerHTML.slice(0, 120));
    }),
  ).toEqual([]);
}

test('a reviewed build reaches the server, online and after reconnecting', async ({
  page,
  context,
}, testInfo) => {
  test.setTimeout(150_000);
  await page.setViewportSize(DESKTOP);
  const characterId = await seed(page);
  type Sheet = { dx: number; ht: number; traits: { name: string }[]; skills: { name: string }[] };
  const server = () => api<Sheet>(page, `/characters/${characterId}`);
  const shot = (name: string) =>
    attachReviewScreenshot(page, testInfo, name, {
      fullPage: true,
      path: testInfo.outputPath(`${name}.png`),
    });

  await page.goto(`/characters/${characterId}`);
  await page.reload();
  const enter = page.getByRole('link', { name: 'Build from template', exact: true });
  await expect(enter).toBeVisible({ timeout: 30_000 });
  await shot('entry-desktop');
  await enter.click();
  await expect(page.getByRole('link', { name: /Harbor Runner/ })).toBeVisible({ timeout: 30_000 });
  await shot('picker-desktop');
  await page.setViewportSize(PHONE);
  await expectContained(page);
  await shot('picker-phone');

  await page.getByRole('link', { name: /Harbor Runner/ }).click();
  await expect(page.getByRole('button', { name: 'Review problems' })).toBeEnabled();
  await expectContained(page);
  await shot('unanswered-phone');
  await page.getByRole('radio', { name: /^Quay Sense/ }).check();
  await page.getByRole('checkbox', { name: /^Guild Dues/ }).check();
  await expect(page.getByText('−4 of −5 points')).toBeVisible();
  await shot('short-pool-phone');
  await page.getByRole('checkbox', { name: /^Dock Oath/ }).check();
  await page.getByLabel('Skill', { exact: true }).selectOption({ label: 'Broadsword' });
  await page.getByRole('checkbox', { name: 'Sworn courier' }).check();
  await expect(page.getByRole('button', { name: 'Review changes' })).toBeEnabled();
  await expectContained(page);
  await shot('choices-phone');
  await page.setViewportSize(DESKTOP);
  await shot('choices-desktop');
  for (const width of [639, 640, 641]) {
    await page.setViewportSize({ width, height: 844 });
    await expectContained(page);
  }
  await page.setViewportSize({ width: 320, height: 700 });
  await expectContained(page);
  await shot('choices-320');

  await page.setViewportSize(PHONE);
  await page.getByRole('button', { name: 'Review changes' }).click();
  const apply = page.getByRole('button', { name: 'Apply changes' });
  await expect(apply).toBeDisabled();
  await expectContained(page);
  await shot('review-phone');
  await page.setViewportSize(DESKTOP);
  await shot('review-desktop');
  await page.getByRole('checkbox', { name: /still being created/ }).check();
  await apply.click();
  await expect(page.getByText('Changes applied.')).toBeVisible();
  await shot('applied-desktop');
  await expect.poll(async () => (await server()).dx, { timeout: 30_000 }).toBe(11);
  const applied = await server();
  expect(applied.traits.map((t) => t.name).sort()).toEqual([
    'Dock Oath',
    'Guild Dues',
    'Quay Sense',
  ]);
  expect(applied.skills.map((s) => s.name)).toEqual(['Broadsword']);

  // Offline: the same flow, sent on reconnection.
  await page.getByRole('link', { name: 'Close' }).click();
  await page.getByRole('link', { name: 'Build from template', exact: true }).click();
  await expect(page.getByRole('link', { name: /Night Lookout/ })).toBeVisible();
  await context.setOffline(true);
  await page.getByRole('link', { name: /Night Lookout/ }).click();
  await page.getByRole('button', { name: 'Review changes' }).click();
  await page.getByRole('button', { name: 'Apply changes' }).click();
  await expect(page.getByText('Changes are on this device.')).toBeVisible();
  await page.setViewportSize(PHONE);
  await expectContained(page);
  await shot('offline-phone');
  await context.setOffline(false);
  await expect.poll(async () => (await server()).ht, { timeout: 60_000 }).toBe(11);
});
