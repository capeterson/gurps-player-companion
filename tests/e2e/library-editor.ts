import { type Locator, type Page, expect } from '@playwright/test';

/**
 * The campaign library as its owner uses it: entries are printed lines edited
 * in place. Everything is found by accessible name, never by visible label.
 */

const API = '/api/v1';

export async function apiRequest<T>(
  page: Page,
  method: 'GET' | 'POST' | 'PATCH',
  path: string,
  data?: object,
): Promise<T> {
  const token = await page.evaluate(
    () => JSON.parse(localStorage.getItem('gpc.tokenPair.v1') ?? '{}').accessToken as string,
  );
  const response = await page.request.fetch(`${API}${path}`, {
    method,
    ...(data ? { data } : {}),
    headers: { Authorization: `Bearer ${token}` },
  });
  expect(response.ok(), `${path}: ${response.status()} ${await response.text()}`).toBeTruthy();
  return (await response.json()) as T;
}

export const createCampaign = (page: Page, name: string) =>
  apiRequest<{ id: string }>(page, 'POST', '/campaigns', { name });

/** Many entries in one request; JSON is valid YAML. */
export const importLibrary = (page: Page, campaignId: string, library: object) =>
  apiRequest(page, 'POST', `/campaigns/${campaignId}/library/import`, {
    yaml: JSON.stringify({
      version: 14,
      library: { traits: [], skills: [], items: [], ...library },
    }),
    mode: 'merge',
  });

export type StoredEntry = Record<string, unknown> & { id: string; name: string };
/** The entry as the server has it, once queued edits have arrived there. */
export async function storedEntry(
  page: Page,
  campaignId: string,
  section: string,
  name: string,
): Promise<StoredEntry | undefined> {
  const library = await apiRequest<Record<string, StoredEntry[]>>(
    page,
    'GET',
    `/campaigns/${campaignId}/library`,
  );
  return library[section]?.find((entry) => entry.name === name);
}

export async function openLibrary(page: Page, campaignId: string, query = '') {
  await page.goto(`/campaigns/${campaignId}/library${query}`);
  await expect(page.getByRole('searchbox', { name: 'Search library' })).toBeVisible({
    timeout: 30_000,
  });
}

/** The open editor: "New skill" or "Edit Surgery". */
export const editor = (page: Page, name: string) =>
  page.getByRole('article', { name, exact: true });
/** A written line of the open entry. */
export const line = (scope: Page | Locator, label: string) =>
  scope.getByRole('combobox', { name: label, exact: true });
export const nameField = (entry: Locator) =>
  entry.getByRole('textbox', { name: 'Name', exact: true });
/** The rich text surface, which has a label but no textbox role. */
export const descriptionField = (entry: Locator) =>
  entry.getByLabel('Description', { exact: true });
/** The button in the list that opens an entry. */
export const entryRow = (page: Page, name: string) =>
  page.getByRole('listitem').getByRole('button', { name, exact: true });
/** The whole row of an entry, with its price and summary. */
export const listedEntry = (page: Page, name: string) =>
  page.getByRole('listitem').filter({ has: page.getByRole('button', { name, exact: true }) });

export async function editEntry(page: Page, name: string) {
  await page
    .getByRole('listitem')
    .getByRole('button', { name: `Edit ${name}`, exact: true })
    .click();
  const entry = editor(page, `Edit ${name}`);
  await expect(entry).toBeVisible();
  return entry;
}
export async function addEntry(page: Page, noun: string) {
  await page.getByRole('button', { name: `Add ${noun}`, exact: true }).click();
  const entry = editor(page, `New ${noun}`);
  await expect(entry).toBeVisible();
  return entry;
}

/** Types a whole line, such as "Defaults: IQ−5", where a new rule begins. */
export async function writeRule(scope: Locator, text: string) {
  const write = line(scope, 'Write a rule');
  await write.fill(text);
  await write.press('Enter');
  const [label = ''] = text.split(':');
  await expect(line(scope, label).last()).toBeFocused();
}

/** Saves by the button that names it and waits for the editor to close. */
export async function saveEntry(entry: Locator, button = 'Save changes') {
  await entry.getByRole('button', { name: button, exact: true }).click();
  await expect(entry).toBeHidden();
}

export async function chooseAction(scope: Page | Locator, menu: string, action: string) {
  // A menu's summary has no button role in Chromium's accessibility tree.
  const trigger = scope.locator(`summary[aria-label="${menu}"]`);
  await trigger.click();
  await trigger.locator('..').getByRole('button', { name: action, exact: true }).click();
}

/** The element lies wholly inside the visual viewport once it stops moving. */
export async function expectInViewport(_page: Page, target: Locator) {
  await expect(target).toBeVisible();
  await expect
    .poll(() =>
      target.evaluate((element) => {
        const { left, right, top, bottom } = element.getBoundingClientRect();
        const viewport = window.visualViewport;
        const viewportLeft = viewport?.offsetLeft ?? 0;
        const viewportTop = viewport?.offsetTop ?? 0;
        const viewportRight = viewportLeft + (viewport?.width ?? innerWidth);
        const viewportBottom = viewportTop + (viewport?.height ?? innerHeight);
        const inside =
          left >= viewportLeft - 0.5 &&
          top >= viewportTop - 0.5 &&
          right <= viewportRight + 0.5 &&
          bottom <= viewportBottom + 0.5;
        return (
          inside ||
          JSON.stringify({
            left,
            right,
            top,
            bottom,
            viewportLeft,
            viewportTop,
            viewportRight,
            viewportBottom,
          })
        );
      }),
    )
    .toBe(true);
}

/** Nothing makes the page wider than the screen. */
export async function expectNoSidewaysScroll(page: Page) {
  await expect
    .poll(() => page.evaluate(() => document.documentElement.scrollWidth - innerWidth))
    .toBeLessThanOrEqual(0);
}
