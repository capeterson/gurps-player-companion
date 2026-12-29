import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const guestState = vi.hoisted(() => ({ guest: false }));
const guardSpy = vi.hoisted(() => vi.fn());

vi.mock('./lib/api.ts', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./lib/api.ts')>();
  return {
    ...actual,
    api: vi.fn(async () => ({
      id: 'u1',
      email: 'rowan@example.invalid',
      displayName: 'Rowan',
      isSuperuser: false,
    })),
  };
});
vi.mock('./lib/guestSession.ts', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./lib/guestSession.ts')>();
  return { ...actual, guestCampaignId: () => (guestState.guest ? 'preview' : null) };
});
vi.mock('./lib/themeSync.ts', () => ({ useThemePreferenceSync: () => undefined }));
vi.mock('./components/SyncStatusIndicator.tsx', () => ({
  SyncStatusIndicator: () => <button type="button">All changes saved</button>,
}));
vi.mock('./components/NotificationsBell.tsx', () => ({
  NotificationsBell: () => <button type="button">Notifications</button>,
}));
vi.mock('./components/AppBreadcrumbs.ts', () => ({
  appBreadcrumbPage: () => null,
  useAppEntityBreadcrumb: (pathname: string) =>
    pathname.startsWith('/characters/')
      ? { kind: 'character', id: 'c1', name: 'Kestrel Vale' }
      : null,
}));
vi.mock('./hooks/useEntityDocumentTitle.ts', () => ({ useEntityDocumentTitle: () => undefined }));
vi.mock('./hooks/useUnsyncedChangesGuard.tsx', () => ({
  useUnsyncedChangesGuard: () => ({ guard: guardSpy, dialog: null }),
}));

import { useEffect, useState } from 'react';
import { App } from './App.tsx';
import { useCharacterHeaderChrome } from './components/CharacterHeaderChromeContext.tsx';
import { resetThemeStoreForTests, setThemeMode } from './lib/theme.ts';

/** Stands in for the character status bar, which renders the compact chrome. */
function CompactChrome() {
  const chrome = useCharacterHeaderChrome();
  return (
    <div data-testid="compact-bar">
      <div data-testid="compact-first">{chrome?.menu}</div>
      <div data-testid="compact-last">{chrome?.actions}</div>
    </div>
  );
}

/** Like the real status bar, renders the compact chrome only after the header has mounted. */
function LateCompactChrome() {
  const [ready, setReady] = useState(false);
  useEffect(() => setReady(true), []);
  return ready ? <CompactChrome /> : null;
}

function renderApp(path: string) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
      <MemoryRouter initialEntries={[path]}>
        <Routes>
          <Route element={<App />}>
            <Route path="/campaigns" element={<h1>Campaigns page</h1>} />
            <Route path="/about" element={<h1>About page</h1>} />
            <Route path="/characters/:id" element={<CompactChrome />} />
            <Route path="/late-character" element={<LateCompactChrome />} />
          </Route>
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  guardSpy.mockReset();
  localStorage.clear();
  guestState.guest = false;
  resetThemeStoreForTests();
  setThemeMode('light');
});

describe('App header theme control', () => {
  it('moves light/dark into the user menu and keeps the brand mark linked home', async () => {
    const user = userEvent.setup();
    renderApp('/campaigns');
    const header = screen.getByRole('banner');
    expect(within(header).getByRole('link', { name: 'Sunbolt home' })).toHaveAttribute('href', '/');
    // Nothing in the bar itself switches modes; the item lives in the menu.
    expect(header.querySelectorAll('button[aria-label^="Switch to"]')).toHaveLength(1);
    expect(header.querySelector('ul button[aria-label^="Switch to"]')).not.toBeNull();

    const summary = within(header).getByLabelText('Open user menu');
    await user.click(summary);
    const item = within(header).getByRole('button', { name: 'Switch to Dark mode' });
    expect(item.textContent).toBe('Dark mode');
    expect(item.closest('ul')).not.toBeNull();
    await user.click(item);
    expect(document.documentElement.dataset.theme).toBe('corona-obsidian');
    const back = within(header).getByRole('button', { name: 'Switch to Light mode' });
    expect(back.textContent).toBe('Light mode');
    await user.click(back);
    expect(document.documentElement.dataset.theme).toBe('heliolance');
    await user.keyboard('{Escape}');
    expect(summary.closest('details')).not.toHaveAttribute('open');
    expect(summary).toHaveFocus();
  });

  it('lets guests switch mode from the menu too', () => {
    guestState.guest = true;
    renderApp('/campaigns');
    expect(screen.getByRole('button', { name: 'Switch to Dark mode' })).toBeTruthy();
    expect(screen.queryByRole('link', { name: 'Settings' })).toBeNull();
  });
});

describe('compact character header chrome', () => {
  it('leads with the brand link and ends with an icon-only hamburger holding the theme item', async () => {
    const user = userEvent.setup();
    renderApp('/characters/c1');
    const first = screen.getByTestId('compact-first');
    const brand = within(first).getByRole('link', { name: 'Sunbolt home' });
    expect(brand.getAttribute('href')).toBe('/');
    expect(brand.querySelector('img.brand-mark')).not.toBeNull();

    const last = screen.getByTestId('compact-last');
    const hamburger = within(last).getByLabelText('Open navigation for Kestrel Vale');
    expect(hamburger.textContent).toBe('');
    const controls = [...last.querySelectorAll('button, summary')].filter(
      (el) => !el.closest('ul'),
    );
    expect(controls.map((el) => el.textContent || el.getAttribute('aria-label'))).toEqual([
      'All changes saved',
      'Notifications',
      'Open navigation for Kestrel Vale',
    ]);

    await user.click(hamburger);
    const panel = hamburger.closest('details')?.querySelector('ul') as HTMLElement;
    expect(panel.textContent).not.toContain('Kestrel Vale');
    expect(hamburger.closest('details')?.className).toContain('dropdown-end');
    const item = within(panel).getByRole('button', { name: 'Switch to Dark mode' });
    expect(item.textContent).toBe('Dark mode');
    await user.click(item);
    expect(document.documentElement.dataset.theme).toBe('corona-obsidian');
    await user.keyboard('{Escape}');
    expect(hamburger.closest('details')).not.toHaveAttribute('open');
    expect(hamburger).toHaveFocus();
  });

  it('omits the bell for guests and keeps the hamburger last', () => {
    guestState.guest = true;
    renderApp('/characters/c1');
    const last = screen.getByTestId('compact-last');
    expect(within(last).queryByRole('button', { name: 'Notifications' })).toBeNull();
    const controls = [...last.querySelectorAll('button, summary')].filter(
      (el) => !el.closest('ul'),
    );
    expect(controls.at(-1)?.getAttribute('aria-label')).toBe('Open navigation for Kestrel Vale');
  });
});

describe('App header menus and landmarks', () => {
  it('keeps one menu open, closes on outside press and navigation, and returns focus on Escape', async () => {
    const user = userEvent.setup();
    renderApp('/campaigns');
    const header = screen.getByRole('banner');
    const summary = within(header).getByLabelText('Open user menu');
    const details = summary.closest('details') as HTMLDetailsElement;
    await user.click(summary);
    expect(details.open).toBe(true);
    await user.click(screen.getByRole('heading', { name: 'Campaigns page' }));
    expect(details.open).toBe(false);

    await user.click(summary);
    await user.click(within(details).getByRole('link', { name: 'About' }));
    expect(details.open).toBe(false);

    details.open = true;
    within(details)
      .getByRole('button', { name: /Sign out/ })
      .focus();
    await user.keyboard('{Escape}');
    expect(details.open).toBe(false);
    expect(summary).toHaveFocus();
  });

  it('dismisses a compact menu that mounts after the header and closes it for Sign out', async () => {
    const user = userEvent.setup();
    renderApp('/late-character');
    const hamburger = await screen.findByLabelText('Open navigation for character');
    const details = hamburger.closest('details') as HTMLDetailsElement;
    await user.click(hamburger);
    expect(details.open).toBe(true);
    await user.click(screen.getByRole('main'));
    expect(details.open).toBe(false);

    await user.click(hamburger);
    await user.click(within(details).getByRole('button', { name: 'Sign out' }));
    expect(guardSpy).toHaveBeenCalledWith('signOut', expect.any(Function));
    expect(details.open).toBe(false);
    expect(hamburger).toHaveFocus();
    // Reopening after the confirmation path opens the menu instead of toggling it shut.
    await user.click(hamburger);
    expect(details.open).toBe(true);
    expect(within(details).getByRole('button', { name: 'Sign out' })).toBeVisible();
  });

  it('closes the user menu and returns focus to it when Sign out is chosen', async () => {
    const user = userEvent.setup();
    renderApp('/campaigns');
    const summary = screen.getByLabelText('Open user menu');
    await user.click(summary);
    await user.click(screen.getByRole('button', { name: 'Sign out' }));
    expect(guardSpy).toHaveBeenCalledWith('signOut', expect.any(Function));
    expect(summary.closest('details')).not.toHaveAttribute('open');
    expect(summary).toHaveFocus();
  });

  it('names destinations Characters, Campaigns and Sign out', async () => {
    const user = userEvent.setup();
    renderApp('/campaigns');
    const nav = screen.getByRole('navigation', { name: 'Primary navigation' });
    expect(within(nav).getByRole('link', { name: 'Characters' })).toBeVisible();
    expect(within(nav).getByRole('link', { name: 'Campaigns' })).toBeVisible();
    await user.click(screen.getByLabelText('Open user menu'));
    expect(screen.getByRole('button', { name: 'Sign out' })).toBeVisible();
    expect(screen.queryByRole('button', { name: 'Logout' })).toBeNull();
  });

  it('skips to the main landmark without changing the route', async () => {
    const user = userEvent.setup();
    renderApp('/campaigns');
    const skip = screen.getByRole('button', { name: 'Skip to main content' });
    await user.click(skip);
    expect(screen.getByRole('main')).toHaveFocus();
    expect(window.location.hash).toBe('');
  });
});
