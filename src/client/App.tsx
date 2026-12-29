import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useRef, useSyncExternalStore } from 'react';
import { Link, Navigate, Outlet, useLocation, useNavigate } from 'react-router-dom';
import { appBreadcrumbPage, useAppEntityBreadcrumb } from './components/AppBreadcrumbs.ts';
import { CharacterHeaderChromeContext } from './components/CharacterHeaderChromeContext.tsx';
import { NotificationsBell } from './components/NotificationsBell.tsx';
import { SyncStatusIndicator } from './components/SyncStatusIndicator.tsx';
import { AppIcon } from './components/ui/AppIcon.tsx';
import { BrandMark } from './components/ui/BrandMark.tsx';
import { useDropdownMenu } from './hooks/useDropdownMenu.ts';
import { useEntityDocumentTitle } from './hooks/useEntityDocumentTitle.ts';
import { useRouteFocusAndScroll } from './hooks/useRouteFocusAndScroll.ts';
import { useUnsyncedChangesGuard } from './hooks/useUnsyncedChangesGuard.tsx';
import { useViewportBoundedOverlay } from './hooks/useViewportBoundedOverlay.ts';
import { api } from './lib/api.ts';
import { guestCampaignId } from './lib/guestSession.ts';
import { clearLocalUserPreferences, revokeRefreshToken } from './lib/localSessionCleanup.ts';
import { clearSessionQueryCache } from './lib/sessionQueryCache.tsx';
import {
  clearPendingThemePreferences,
  modeLabel,
  oppositeMode,
  setThemeMode,
  useThemeState,
} from './lib/theme.ts';
import { useThemePreferenceSync } from './lib/themeSync.ts';
import { tokenStore } from './lib/tokenStore.ts';
import { getSyncOrchestrator } from './sync/orchestrator.ts';

const CAMPAIGN_ROOT = '/campaigns';

interface MeResponse {
  id: string;
  email: string;
  displayName: string;
  isSuperuser: boolean;
}

export function App() {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const location = useLocation();
  const entityBreadcrumb = useAppEntityBreadcrumb(location.pathname);
  const campaignPage = appBreadcrumbPage(location.pathname);
  // The signed-in home is the characters listing.
  const charactersListing = location.pathname === '/' || location.pathname === '/characters';
  const characterActive = charactersListing || entityBreadcrumb?.kind === 'character';
  const characterDetail = /^\/characters\/[^/]+\/?$/.test(location.pathname);
  const campaignActive =
    location.pathname === CAMPAIGN_ROOT || entityBreadcrumb?.kind === 'campaign';
  const { mode } = useThemeState();
  const mainRef = useRef<HTMLElement>(null);
  const mobileCharacterMenu = useDropdownMenu();
  const userMenu = useDropdownMenu();
  useRouteFocusAndScroll(mainRef);
  const mobileCharacterMenuPanelRef = useViewportBoundedOverlay<HTMLUListElement>(true, undefined, {
    constrainHeight: true,
  });
  const userMenuPanelRef = useViewportBoundedOverlay<HTMLUListElement>(true, undefined, {
    constrainHeight: true,
  });
  const me = useQuery({
    queryKey: ['auth', 'me'],
    queryFn: () => api<MeResponse>('/auth/me'),
  });
  const previewId = useSyncExternalStore(tokenStore.subscribe, guestCampaignId, () => null);
  const guest = previewId !== null;

  useThemePreferenceSync(!guest);
  const discardGuard = useUnsyncedChangesGuard();

  async function signOut(destination = '/login') {
    revokeRefreshToken();
    clearSessionQueryCache(queryClient);
    clearPendingThemePreferences();
    tokenStore.clear();
    // Wipe the local Dexie before navigating so account switching on
    // the same device never leaks the previous user's rows into a
    // useLiveQuery render.
    await getSyncOrchestrator().purge();
    clearLocalUserPreferences();
    navigate(destination);
  }

  /** Guests leave without a discard prompt: a read-only session has nothing unsaved. */
  function exitPreview(destination: '/' | '/register') {
    void signOut(destination);
  }

  function toggleTheme() {
    setThemeMode(oppositeMode(mode));
  }

  useEntityDocumentTitle(entityBreadcrumb?.name);

  const nextModeLabel = `${modeLabel(oppositeMode(mode))} mode`;
  const themeMenuItem = (
    <li>
      <button type="button" onClick={toggleTheme} aria-label={`Switch to ${nextModeLabel}`}>
        <AppIcon name={mode === 'dark' ? 'sun' : 'moon'} size={16} />
        {nextModeLabel}
      </button>
    </li>
  );

  const characterName = entityBreadcrumb?.kind === 'character' ? entityBreadcrumb.name : null;
  const accountIdentity = (
    <li className="menu-title block px-3 py-2">
      {guest ? (
        'Read-only preview'
      ) : me.data ? (
        <span className="block">
          {me.data.displayName}
          <small className="block font-normal text-muted">{me.data.email}</small>
        </span>
      ) : (
        'Account'
      )}
    </li>
  );
  const compactBrand = (
    <Link
      to="/"
      aria-label="Sunbolt home"
      className="flex h-11 items-center no-cap sm:gap-1 sm:pr-3"
    >
      <span className="grid size-11 shrink-0 place-items-center">
        <BrandMark />
      </span>
      <span className="hidden font-display font-semibold sm:inline">Sunbolt</span>
    </Link>
  );
  const mobileCharacterMenuNode = (
    <nav aria-label="Character and app navigation" className="shrink-0 overflow-visible">
      <details ref={mobileCharacterMenu.ref} className="dropdown dropdown-end relative">
        <summary
          className="btn btn-ghost btn-sm min-h-11! h-11! w-11! shrink-0 justify-center rounded-none border-0 p-0 shadow-none"
          aria-label={`Open navigation for ${characterName ?? 'character'}`}
          title="Open navigation"
        >
          <AppIcon name="menu" size={20} />
        </summary>
        <ul
          ref={mobileCharacterMenuPanelRef}
          style={{
            marginRight: 'calc(0px - var(--viewport-overlay-shift-x, 0px))',
            maxHeight:
              'min(calc(100dvh - 1rem), var(--viewport-overlay-available-height, calc(100dvh - 5rem)))',
          }}
          className="menu dropdown-content z-50 mt-1 w-52 max-w-[min(calc(100dvw-1rem),var(--viewport-overlay-available-width,calc(100dvw-1rem)))] flex-nowrap overflow-y-auto [&>li]:shrink-0 [overflow-wrap:anywhere] rounded-box border border-base-300 bg-base-100 p-2 shadow-arcane-lg"
        >
          {accountIdentity}
          <li>
            <Link to="/characters">Characters</Link>
          </li>
          <li>
            <Link to="/campaigns">Campaigns</Link>
          </li>
          {!guest && (
            <li>
              <Link to="/settings">Settings</Link>
            </li>
          )}
          {!guest && (
            <li>
              <Link to="/recycle-bin">Recycle bin</Link>
            </li>
          )}
          {themeMenuItem}
          <li>
            <Link to="/about">About</Link>
          </li>
          {me.data?.isSuperuser && (
            <li>
              <a href="/admin">Admin</a>
            </li>
          )}
          <li>
            {guest ? (
              <button type="button" onClick={() => exitPreview('/')}>
                Exit preview
              </button>
            ) : (
              <button
                type="button"
                onClick={() => {
                  // Close before a confirmation opens so cancelling returns focus to the trigger.
                  mobileCharacterMenu.close(true);
                  void discardGuard.guard('signOut', () => signOut());
                }}
              >
                Sign out
              </button>
            )}
          </li>
        </ul>
      </details>
    </nav>
  );

  if (
    guest &&
    (location.pathname.startsWith('/settings') ||
      location.pathname === '/recycle-bin' ||
      (entityBreadcrumb?.kind === 'campaign' && entityBreadcrumb.id !== previewId))
  )
    return <Navigate to={`/campaigns/${previewId}`} replace />;

  return (
    <CharacterHeaderChromeContext.Provider
      value={{
        menu: compactBrand,
        actions: (
          <div className="relative flex w-full shrink-0 items-center justify-end before:absolute before:inset-y-2 before:left-0 before:w-px before:bg-base-300/70 before:content-[''] [&>details]:shrink-0 [&>span]:shrink-0">
            <SyncStatusIndicator triggerClassName="min-h-11! h-11! w-11! shrink-0! rounded-none! border-0! shadow-none!" />
            {!guest && (
              <NotificationsBell triggerClassName="min-h-11! h-11! w-11! shrink-0! rounded-none! border-0! shadow-none!" />
            )}
            {mobileCharacterMenuNode}
          </div>
        ),
      }}
    >
      {/* Campaign workspace pages name the campaign and section in-flow
          (CampaignWorkspaceHeader), so their sticky header stays one row
          ([data-workspace-row] stops wrapping). Below 1024px it drops the repeated
          `› campaign › section` trail ([data-workspace-crumb]); from 1024px the trail
          stays and the campaign name truncates to fit. */}
      <div className="arcane-edge min-h-screen bg-base-200 text-base-content [&:has([data-campaign-workspace-header])_[data-workspace-row]]:flex-nowrap max-lg:[&:has([data-campaign-workspace-header])_[data-workspace-crumb]]:hidden">
        <button
          type="button"
          className="sr-only focus:not-sr-only focus:fixed focus:left-2 focus:top-2 focus:z-[60] focus:rounded-field focus:bg-base-100 focus:px-3 focus:py-2 focus:shadow-arcane-lg"
          onClick={() => {
            // A hash link would push a router entry and leave focus behind.
            mainRef.current?.focus();
            mainRef.current?.scrollIntoView();
          }}
        >
          Skip to main content
        </button>
        <header
          data-workspace-row
          className={`app-header sticky top-0 z-50 flex w-full flex-wrap items-center justify-between gap-1 max-sm:gap-x-0 border-b border-base-300 bg-base-100 px-1 py-1 sm:gap-3 sm:px-7 sm:py-3 ${characterDetail ? 'gap-y-0 sm:gap-y-0 max-[1280px]:has-[#character-status-header-slot>aside]:px-2 max-[1280px]:has-[#character-status-header-slot>aside]:py-1' : ''}`}
        >
          <div
            data-header-row-item
            data-header-left
            className={`app-header-normal flex min-w-0 items-center sm:gap-4 ${characterDetail ? 'min-[1280px]:order-1 min-[1280px]:min-w-[28rem] min-[1280px]:flex-1 min-[1280px]:basis-0 min-[1280px]:gap-6' : ''}`}
          >
            <Link
              to="/"
              aria-label="Sunbolt home"
              className="flex h-11 min-w-11 shrink-0 items-center justify-center gap-2 self-start no-cap sm:h-9 sm:min-w-0 sm:gap-3"
            >
              <BrandMark />
              <span className="hidden font-display text-base font-semibold sm:inline">Sunbolt</span>
            </Link>
            <nav
              data-workspace-row
              aria-label="Primary navigation"
              className={`flex min-w-0 flex-1 flex-wrap items-center gap-x-1.5 sm:gap-1 ${characterDetail ? 'min-[1280px]:flex-nowrap' : ''}`}
            >
              <div
                className={`flex min-w-0 items-center rounded-field transition ${
                  entityBreadcrumb?.kind === 'character' ? '' : 'shrink-0'
                } ${characterActive ? 'header-nav-active' : ''}`}
              >
                <Link
                  to="/characters"
                  aria-current={charactersListing ? 'page' : undefined}
                  className={`inline-flex h-11 shrink-0 items-center whitespace-nowrap rounded-field text-xs font-medium transition sm:h-9 sm:px-3.5 sm:text-sm ${
                    characterActive
                      ? 'text-base-content'
                      : 'text-muted hover:bg-base-content/10 hover:text-base-content'
                  }`}
                >
                  <AppIcon name="identity" size={16} className="mr-1.5 hidden sm:inline-block" />
                  Characters
                </Link>
                {entityBreadcrumb?.kind === 'character' && (
                  <>
                    <span aria-hidden="true" className="text-dim">
                      ›
                    </span>
                    <Link
                      data-header-name
                      to={`/characters/${entityBreadcrumb.id}`}
                      className="max-w-28 truncate rounded-field px-2 py-2 text-sm font-medium text-base-content transition hover:bg-base-content/10 sm:max-w-48 lg:max-w-80"
                      title={entityBreadcrumb.name}
                    >
                      {entityBreadcrumb.name ?? 'Loading…'}
                    </Link>
                  </>
                )}
              </div>
              <div
                className={`flex min-w-0 items-center rounded-field transition ${
                  characterDetail ? 'min-[1280px]:shrink-0' : ''
                } ${campaignActive ? 'header-nav-active' : ''}`}
              >
                <Link
                  to={CAMPAIGN_ROOT}
                  aria-current={location.pathname === CAMPAIGN_ROOT ? 'page' : undefined}
                  className={`inline-flex h-11 shrink-0 items-center whitespace-nowrap rounded-field text-xs font-medium transition sm:h-9 sm:px-3.5 sm:text-sm ${
                    campaignActive
                      ? 'text-base-content'
                      : 'text-muted hover:bg-base-content/10 hover:text-base-content'
                  }`}
                >
                  <AppIcon name="campaign" size={16} className="mr-1.5 hidden sm:inline-block" />
                  Campaigns
                </Link>
                {entityBreadcrumb?.kind === 'campaign' && (
                  <>
                    <span data-workspace-crumb aria-hidden="true" className="text-dim">
                      ›
                    </span>
                    <Link
                      data-workspace-crumb
                      to={`/campaigns/${entityBreadcrumb.id}`}
                      className="min-w-0 max-w-28 truncate rounded-field px-2 py-2 text-sm font-medium text-base-content transition hover:bg-base-content/10 sm:max-w-48 lg:max-w-80"
                      title={entityBreadcrumb.name}
                    >
                      {entityBreadcrumb.name ?? 'Loading…'}
                    </Link>
                  </>
                )}
                {campaignPage && (
                  <>
                    <span data-workspace-crumb aria-hidden="true" className="text-dim">
                      ›
                    </span>
                    <span
                      data-workspace-crumb
                      aria-current="page"
                      className="max-w-28 shrink-0 truncate px-2 py-2 text-sm font-medium text-base-content sm:max-w-40"
                    >
                      {campaignPage}
                    </span>
                  </>
                )}
              </div>
            </nav>
          </div>
          <div
            id="character-status-header-slot"
            className={characterDetail ? 'empty:hidden w-full min-[1280px]:contents' : 'hidden'}
          />
          <div
            data-header-row-item
            className={`app-header-normal ml-auto flex shrink-0 items-center sm:gap-2 ${characterDetail ? 'min-[1280px]:order-5 min-[1280px]:border-l min-[1280px]:border-base-300 min-[1280px]:pl-3' : ''}`}
          >
            <SyncStatusIndicator triggerClassName="max-sm:size-11" />
            {!guest && <NotificationsBell triggerClassName="max-sm:size-11" />}
            <details ref={userMenu.ref} className="dropdown dropdown-end relative z-50">
              <summary
                className="btn btn-ghost btn-sm max-md:btn-square max-sm:size-11"
                aria-label="Open user menu"
              >
                <AppIcon name="identity" size={20} className="md:hidden" />
                {guest ? (
                  <span className="hidden md:inline">Guest</span>
                ) : (
                  <>
                    <span className="hidden text-muted min-[1536px]:inline">Signed in as</span>
                    <span className="hidden truncate md:inline md:max-w-32 lg:max-w-48">
                      {me.data?.displayName ?? 'Account'}
                    </span>
                  </>
                )}
                <AppIcon name="chevronDown" size={14} className="hidden md:inline" />
              </summary>
              <ul
                ref={userMenuPanelRef}
                style={{
                  marginRight: 'calc(0px - var(--viewport-overlay-shift-x, 0px))',
                  maxHeight:
                    'min(calc(100dvh - 1rem), var(--viewport-overlay-available-height, calc(100dvh - 5rem)))',
                }}
                className="menu dropdown-content z-50 mt-2 w-56 max-w-[min(calc(100dvw-1rem),var(--viewport-overlay-available-width,calc(100dvw-1rem)))] flex-nowrap overflow-y-auto [&>li]:shrink-0 [overflow-wrap:anywhere] rounded-box border border-base-300 bg-base-100 p-2 shadow-arcane-lg"
              >
                {accountIdentity}
                <li>
                  <Link to="/about">About</Link>
                </li>
                {!guest && (
                  <li>
                    <Link to="/settings">
                      <AppIcon name="settings" size={16} />
                      Settings
                    </Link>
                  </li>
                )}
                {!guest && (
                  <li>
                    <Link to="/recycle-bin">
                      <AppIcon name="trash" size={16} />
                      Recycle bin
                    </Link>
                  </li>
                )}
                {themeMenuItem}
                {me.data?.isSuperuser && (
                  /* Hard-anchor: admin lives in a separate Vite entry
                    (see src/client/admin/main.tsx) so SPA Link won't
                    cross the bundle boundary. */
                  <li>
                    <a href="/admin">Admin</a>
                  </li>
                )}
                <li>
                  {guest ? (
                    <button type="button" onClick={() => exitPreview('/')}>
                      Exit preview
                    </button>
                  ) : (
                    <button
                      type="button"
                      onClick={() => {
                        userMenu.close(true);
                        void discardGuard.guard('signOut', () => signOut());
                      }}
                    >
                      Sign out
                    </button>
                  )}
                </li>
              </ul>
            </details>
          </div>
          {characterDetail && (
            <div id="character-status-header-strip-slot" className="hidden min-[1280px]:contents" />
          )}
        </header>
        <main
          ref={mainRef}
          id="main-content"
          tabIndex={-1}
          className="relative z-0 mx-auto w-full max-w-[80rem] p-4 outline-none sm:p-7"
        >
          {guest && (
            <aside
              aria-label="Preview"
              className="alert mb-4 flex flex-wrap items-center justify-between gap-3 border-info/40 bg-info/10 sm:mb-6"
            >
              <span className="flex flex-wrap items-center gap-x-3">
                <strong>Read-only preview.</strong>
                {location.pathname !== `/campaigns/${previewId}` && (
                  <Link
                    className="link inline-flex items-center pointer-coarse:min-h-11"
                    to={`/campaigns/${previewId}`}
                  >
                    Back to the party
                  </Link>
                )}
              </span>
              <span className="flex flex-wrap gap-2">
                <button
                  type="button"
                  className="btn btn-primary btn-sm pointer-coarse:min-h-11"
                  onClick={() => exitPreview('/register')}
                >
                  Create your account
                </button>
                <button
                  type="button"
                  className="btn btn-ghost btn-sm pointer-coarse:min-h-11"
                  onClick={() => exitPreview('/')}
                >
                  Exit preview
                </button>
              </span>
            </aside>
          )}
          <Outlet />
        </main>
        {discardGuard.dialog}
      </div>
    </CharacterHeaderChromeContext.Provider>
  );
}
