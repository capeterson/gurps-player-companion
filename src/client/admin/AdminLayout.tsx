/**
 * Minimal layout for the admin app.  Provides a thin header with a
 * "Back to app" hard link (it's a separate Vite entry — Link wouldn't
 * cross bundles), the admin's display name, and a sign-out action.
 *
 * No service-worker registration, no notifications bell, no sync UI —
 * the admin surface stays as small as possible per AGENTS.md.
 */

import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useRef } from 'react';
import { NavLink, Outlet, useNavigate } from 'react-router-dom';
import { BrandMark } from '../components/ui/BrandMark.tsx';
import { useRouteFocusAndScroll } from '../hooks/useRouteFocusAndScroll.ts';
import { useUnsyncedChangesGuard } from '../hooks/useUnsyncedChangesGuard.tsx';
import { api } from '../lib/api.ts';
import {
  clearLocalStoresWithoutSync,
  clearLocalUserPreferences,
  revokeRefreshToken,
} from '../lib/localSessionCleanup.ts';
import { clearSessionQueryCache } from '../lib/sessionQueryCache.tsx';
import { clearPendingThemePreferences } from '../lib/theme.ts';
import { tokenStore } from '../lib/tokenStore.ts';

interface MeResponse {
  id: string;
  email: string;
  displayName: string;
  isSuperuser: boolean;
}

export function AdminLayout() {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const mainRef = useRef<HTMLElement>(null);
  useRouteFocusAndScroll(mainRef);
  const discardGuard = useUnsyncedChangesGuard();
  const me = useQuery({
    queryKey: ['auth', 'me'],
    queryFn: () => api<MeResponse>('/auth/me'),
  });

  // Hard guard: a non-superuser who somehow lands here gets bounced to
  // the player app.  The server-side requireSuperuser is the real gate;
  // this just stops a brief flicker of admin chrome.
  if (me.data && !me.data.isSuperuser) {
    window.location.assign('/');
    return null;
  }

  async function signOut() {
    revokeRefreshToken();
    clearSessionQueryCache(queryClient);
    clearPendingThemePreferences();
    tokenStore.clear();
    // The admin bundle has no sync loop to fence, so wipe the mirror directly.
    await clearLocalStoresWithoutSync();
    clearLocalUserPreferences();
    navigate('/admin/login', { replace: true });
  }

  return (
    <div className="arcane-edge min-h-screen bg-base-200 text-base-content">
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
      <header className="sticky top-0 z-50 flex w-full flex-wrap items-center justify-between gap-2 border-b border-base-300 bg-base-100/95 px-3 py-3 backdrop-blur sm:gap-6 sm:px-7">
        <div className="flex min-w-0 flex-wrap items-center gap-1 sm:gap-6">
          <a href="/" className="flex items-center gap-2 no-cap sm:gap-3">
            <BrandMark />
            <span className="hidden font-display text-base font-semibold sm:inline">
              Sunbolt · Admin
            </span>
          </a>
          <nav className="flex items-center gap-1">
            <NavLink
              to="/admin"
              end
              className={({ isActive }) =>
                `rounded-field px-3 py-2 text-sm font-medium transition sm:px-3.5 ${
                  isActive
                    ? 'bg-base-200 text-base-content'
                    : 'text-muted hover:bg-base-200 hover:text-base-content'
                }`
              }
            >
              Overview
            </NavLink>
            <NavLink
              to="/admin/users"
              className={({ isActive }) =>
                `rounded-field px-3 py-2 text-sm font-medium transition sm:px-3.5 ${
                  isActive
                    ? 'bg-base-200 text-base-content'
                    : 'text-muted hover:bg-base-200 hover:text-base-content'
                }`
              }
            >
              Users
            </NavLink>
            <NavLink
              to="/admin/campaigns"
              className={({ isActive }) =>
                `rounded-field px-3 py-2 text-sm font-medium transition sm:px-3.5 ${
                  isActive
                    ? 'bg-base-200 text-base-content'
                    : 'text-muted hover:bg-base-200 hover:text-base-content'
                }`
              }
            >
              Campaigns
            </NavLink>
            <NavLink to="/admin/media" className="rounded-field px-3 py-2 text-sm">
              Images
            </NavLink>
          </nav>
        </div>
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          <a href="/" className="btn btn-ghost btn-sm">
            ← Back to app
          </a>
          <span className="hidden min-w-0 max-w-36 break-all text-xs text-base-content/60 sm:inline">
            {me.data?.displayName ?? '…'}
          </span>
          <button
            type="button"
            className="btn btn-ghost btn-sm"
            onClick={() => void discardGuard.guard('signOut', signOut)}
          >
            Sign out
          </button>
        </div>
      </header>
      <main
        ref={mainRef}
        id="main-content"
        tabIndex={-1}
        className="relative z-0 mx-auto w-full max-w-[80rem] p-4 outline-none sm:p-7"
      >
        <Outlet />
      </main>
      {discardGuard.dialog}
    </div>
  );
}
