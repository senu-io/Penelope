import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { vi } from 'vitest';
import { AuthProvider } from '../features/auth/AuthContext';
import { ProtectedRoute } from '../features/auth/ProtectedRoute';
import { Module5PlaceholderPage } from '../features/placeholders/Module5PlaceholderPage';
import type { AuthMeResponse, ProductResponse, Role } from '../lib/types';
import { AppShell } from './AppShell';
import { ThemeProvider } from './ThemeContext';
import { ToastProvider } from './ToastRegion';

function jsonResponse(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

function makeAuthMe(role: Role): AuthMeResponse {
  return {
    auth_type: 'session',
    effective_role: role,
    permissions: {
      is_admin: role === 'admin',
      can_manage: role === 'admin' || role === 'manager',
      can_operate: true,
      can_view_confidential_notes: role === 'admin' || role === 'manager',
    },
    user: {
      id: '22222222-2222-2222-2222-222222222222',
      email: `${role}@penelope.local`,
      full_name: `Test ${role}`,
      role,
      is_active: true,
      last_login_at: '2026-12-04T19:00:00Z',
      created_at: '2026-11-01T10:00:00Z',
    },
  };
}

const SAMPLE_PRODUCT: ProductResponse = {
  id: '33333333-3333-3333-3333-333333333333',
  sku: 'SKU-001',
  barcode: '5901234123457',
  name: 'Stainless Hex Bolt M8',
  description: 'Marine grade hex bolt',
  category_id: '44444444-4444-4444-4444-444444444444',
  base_unit: 'box',
  allow_fractional: false,
  bin_location: 'A-04-02',
  quantity_on_hand: '14.0000',
  reorder_point: '10.0000',
  currency_code: 'EUR',
  total_cost_basis_eur: '175.0000',
  line_valuation_eur: '175.00',
  unit_cost_eur: '12.5000',
  unit_price_eur: '19.00',
  has_encrypted_notes: false,
  is_archived: false,
  updated_at: '2026-12-04T19:00:00Z',
  created_at: '2026-11-01T10:00:00Z',
};

function renderShell(initialPath = '/') {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });

  return render(
    <QueryClientProvider client={client}>
      <ThemeProvider>
        <ToastProvider>
          <AuthProvider>
            <MemoryRouter initialEntries={[initialPath]}>
              <Routes>
                <Route
                  element={
                    <ProtectedRoute>
                      <AppShell />
                    </ProtectedRoute>
                  }
                >
                  <Route index element={<h1>Overview</h1>} />
                  <Route path="catalog" element={<Module5PlaceholderPage section="catalog" />} />
                  <Route path="ledger" element={<Module5PlaceholderPage section="ledger" />} />
                  <Route
                    path="audit"
                    element={
                      <ProtectedRoute requiredRole="manager" inline>
                        <Module5PlaceholderPage section="audit" />
                      </ProtectedRoute>
                    }
                  />
                  <Route
                    path="admin"
                    element={
                      <ProtectedRoute requiredRole="admin" inline>
                        <Module5PlaceholderPage section="admin" />
                      </ProtectedRoute>
                    }
                  />
                </Route>
              </Routes>
            </MemoryRouter>
          </AuthProvider>
        </ToastProvider>
      </ThemeProvider>
    </QueryClientProvider>,
  );
}

describe('AppShell', () => {
  beforeEach(() => {
    window.localStorage.clear();
    document.documentElement.dataset.theme = 'light';
    vi.restoreAllMocks();
  });

  it('hides Audit log and Access & API keys for operator role', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(jsonResponse(makeAuthMe('operator')));

    renderShell('/');

    const mainNav = await screen.findByRole('navigation', { name: 'Main navigation' });
    expect(within(mainNav).getByRole('link', { name: 'Overview' })).toBeInTheDocument();
    expect(within(mainNav).getByRole('link', { name: 'Catalog' })).toBeInTheDocument();
    expect(within(mainNav).getByRole('link', { name: 'Stock ledger' })).toBeInTheDocument();
    expect(within(mainNav).queryByRole('link', { name: 'Audit log' })).not.toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'Access & API keys' })).not.toBeInTheDocument();
  });

  it('shows Audit log and hides Access & API keys for manager role', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(jsonResponse(makeAuthMe('manager')));

    renderShell('/');

    const mainNav = await screen.findByRole('navigation', { name: 'Main navigation' });
    expect(within(mainNav).getByRole('link', { name: 'Audit log' })).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'Access & API keys' })).not.toBeInTheDocument();
  });

  it('shows admin navigation and toggles light/dark theme for admin role', async () => {
    const user = userEvent.setup();
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(jsonResponse(makeAuthMe('admin')));

    renderShell('/');

    const mainNav = await screen.findByRole('navigation', { name: 'Main navigation' });
    expect(within(mainNav).getByRole('link', { name: 'Audit log' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Access & API keys' })).toBeInTheDocument();

    const themeButton = screen.getAllByRole('button', { name: 'Dark mode' })[0];
    await user.click(themeButton);
    expect(document.documentElement.dataset.theme).toBe('dark');

    const lightButton = screen.getAllByRole('button', { name: 'Light mode' })[0];
    await user.click(lightButton);
    expect(document.documentElement.dataset.theme).toBe('light');
  });

  it('shows Access restricted when an operator navigates directly to /admin', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(jsonResponse(makeAuthMe('operator')));

    renderShell('/admin');

    expect(await screen.findByRole('heading', { name: 'Access restricted' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Return to Overview' })).toBeInTheDocument();
  });

  it('focuses lookup on slash key and displays found and not-found barcode results', async () => {
    const user = userEvent.setup();
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = String(input);
      expect(init?.credentials).toBe('include');

      if (url.endsWith('/api/v1/auth/me')) {
        return jsonResponse(makeAuthMe('operator'));
      }
      if (url.includes('/api/v1/products/lookup?code=SKU-001')) {
        return jsonResponse(SAMPLE_PRODUCT);
      }
      if (url.includes('/api/v1/products/lookup?code=UNKNOWN-999')) {
        return jsonResponse({ error: { code: 'NOT_FOUND', message: 'Product not found' } }, 404);
      }
      return jsonResponse({}, 404);
    });

    renderShell('/');

    const lookupInput = await screen.findByLabelText('Scan barcode or enter SKU');
    expect(lookupInput).not.toHaveFocus();

    await user.keyboard('/');
    expect(lookupInput).toHaveFocus();

    await user.type(lookupInput, 'SKU-001{Enter}');

    const resultRegion = await screen.findByRole('region', { name: 'Quick lookup result' });
    expect(within(resultRegion).getByText('SKU-001')).toBeInTheDocument();
    expect(within(resultRegion).getByText('Stainless Hex Bolt M8')).toBeInTheDocument();
    expect(within(resultRegion).getByText('A-04-02')).toBeInTheDocument();
    expect(within(resultRegion).getByText('14 box')).toBeInTheDocument();
    expect(within(resultRegion).getByText(/175\.00/)).toBeInTheDocument();

    await user.clear(lookupInput);
    await user.type(lookupInput, 'UNKNOWN-999{Enter}');

    await waitFor(() => {
      const notFoundRegion = screen.getByRole('region', { name: 'Quick lookup result' });
      expect(notFoundRegion).toHaveTextContent('No product matched "UNKNOWN-999".');
    });

    expect(fetchMock).toHaveBeenCalled();
  });
});
