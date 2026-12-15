import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { describe, expect, it, vi } from 'vitest';

vi.mock('../lib/api.ts', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../lib/api.ts')>();
  return {
    ...actual,
    api: vi.fn(async () => ({
      id: 'a1',
      email: 'a@x.invalid',
      displayName: 'Ada',
      isSuperuser: true,
    })),
  };
});

import { ToastProvider } from '../lib/toast.tsx';
import { AdminLayout } from './AdminLayout.tsx';

function renderLayout() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
      <ToastProvider>
        <MemoryRouter initialEntries={['/admin']}>
          <Routes>
            <Route element={<AdminLayout />}>
              <Route path="/admin" element={<h1>Overview page</h1>} />
            </Route>
            <Route path="/admin/login" element={<h1>Admin sign in</h1>} />
          </Routes>
        </MemoryRouter>
      </ToastProvider>
    </QueryClientProvider>,
  );
}

describe('AdminLayout', () => {
  it('moves focus to main from the skip link without a route change', async () => {
    const user = userEvent.setup();
    renderLayout();
    await user.click(screen.getByRole('button', { name: 'Skip to main content' }));
    expect(screen.getByRole('main')).toHaveFocus();
  });

  it('signs out through the shared guard and returns to admin sign-in', async () => {
    const user = userEvent.setup();
    renderLayout();
    await user.click(screen.getByRole('button', { name: 'Sign out' }));
    expect(await screen.findByRole('heading', { name: 'Admin sign in' })).toBeVisible();
  });
});
