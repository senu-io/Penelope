import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { vi } from 'vitest';
import { ThemeProvider } from '../../components/ThemeContext';
import { ToastProvider } from '../../components/ToastRegion';
import type {
  AuthMeResponse,
  CategoriesListResponse,
  ProductListPage,
  ProductResponse,
  Role,
} from '../../lib/types';
import { AuthProvider } from '../auth/AuthContext';
import { ProtectedRoute } from '../auth/ProtectedRoute';
import { CatalogPage } from './CatalogPage';

function jsonResponse(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

function makeAuth(role: Role): AuthMeResponse {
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
      id: '11111111-1111-1111-1111-111111111111',
      email: `${role}@penelope.local`,
      full_name: `Test ${role}`,
      role,
      is_active: true,
      last_login_at: '2026-12-05T10:00:00Z',
      created_at: '2026-11-01T10:00:00Z',
    },
  };
}

const CATEGORIES: CategoriesListResponse = {
  items: [
    {
      id: 'cat-1',
      name: 'Fasteners',
      code: 'FST',
      description: 'Bolts and anchors',
      active_product_count: 1,
      created_at: '2026-11-01T10:00:00Z',
    },
  ],
  total: 1,
};

const SAMPLE_PRODUCT: ProductResponse = {
  id: 'prod-1',
  sku: 'HV-204-BRG',
  barcode: '5901234123457',
  name: 'Sealed Roller Bearing 6204',
  description: 'High-load radial bearing',
  category_id: 'cat-1',
  base_unit: 'ea',
  allow_fractional: false,
  bin_location: 'A-04-02',
  quantity_on_hand: '14.0000',
  reorder_point: '20.0000',
  currency_code: 'EUR',
  total_cost_basis_eur: '258.300000',
  line_valuation_eur: '258.30',
  unit_cost_eur: '18.450000',
  unit_price_eur: '34.50',
  has_encrypted_notes: true,
  notes: 'Supplier contract #42',
  is_archived: false,
  updated_at: '2026-12-05T10:00:00Z',
  created_at: '2026-11-01T10:00:00Z',
};

function renderCatalog(initialPath = '/catalog') {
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
                  path="/catalog"
                  element={
                    <ProtectedRoute>
                      <CatalogPage />
                    </ProtectedRoute>
                  }
                />
                <Route path="/ledger" element={<h1>Ledger Target</h1>} />
              </Routes>
            </MemoryRouter>
          </AuthProvider>
        </ToastProvider>
      </ThemeProvider>
    </QueryClientProvider>,
  );
}

describe('CatalogPage', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it('syncs ?sku= filter, clears filters, and shows decrypted confidential notes for managers', async () => {
    const user = userEvent.setup();
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input);
      if (url.endsWith('/api/v1/auth/me')) return jsonResponse(makeAuth('manager'));
      if (url.endsWith('/api/v1/categories')) return jsonResponse(CATEGORIES);
      if (url.includes('/api/v1/products')) {
        const page: ProductListPage = { items: [SAMPLE_PRODUCT], total: 1, limit: 25, offset: 0 };
        return jsonResponse(page);
      }
      return jsonResponse({}, 404);
    });

    renderCatalog('/catalog?sku=HV-204-BRG');

    const searchInput = await screen.findByLabelText('Filter catalog');
    expect(searchInput).toHaveValue('HV-204-BRG');

    const table = await screen.findByRole('region', { name: 'Product catalog table' });
    expect(within(table).getByText('HV-204-BRG')).toBeInTheDocument();
    expect(within(table).getByText('Low stock')).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Clear filters' }));
    expect(searchInput).toHaveValue('');

    await user.click(within(table).getByRole('button', { name: 'Edit' }));
    const drawer = await screen.findByRole('dialog', { name: 'Edit HV-204-BRG' });
    expect(within(drawer).getByLabelText('Confidential notes')).toHaveValue(
      'Supplier contract #42',
    );
  });

  it('hides management actions for operator role while keeping Label accessible', async () => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input);
      if (url.endsWith('/api/v1/auth/me')) return jsonResponse(makeAuth('operator'));
      if (url.endsWith('/api/v1/categories')) return jsonResponse(CATEGORIES);
      if (url.includes('/api/v1/products')) {
        const opProduct: ProductResponse = { ...SAMPLE_PRODUCT, notes: undefined };
        return jsonResponse({ items: [opProduct], total: 1, limit: 25, offset: 0 });
      }
      return jsonResponse({}, 404);
    });

    renderCatalog('/catalog');

    const table = await screen.findByRole('region', { name: 'Product catalog table' });
    expect(await within(table).findByText('HV-204-BRG')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'New product' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Categories' })).not.toBeInTheDocument();
    expect(within(table).queryByRole('button', { name: 'Edit' })).not.toBeInTheDocument();
    expect(within(table).getByRole('button', { name: 'Label' })).toBeInTheDocument();
  });

  it('creates a new product via ProductDrawer and shows a confirmation toast', async () => {
    const user = userEvent.setup();
    const captured: { payload: Record<string, unknown> | null } = { payload: null };

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = String(input);
      expect(init?.credentials).toBe('include');
      if (url.endsWith('/api/v1/auth/me')) return jsonResponse(makeAuth('manager'));
      if (url.endsWith('/api/v1/categories')) return jsonResponse(CATEGORIES);
      if (url.endsWith('/api/v1/products') && init?.method === 'POST') {
        captured.payload = JSON.parse(String(init.body)) as Record<string, unknown>;
        return jsonResponse({ ...SAMPLE_PRODUCT, sku: 'NEW-100', name: 'M10 Anchor' }, 201);
      }
      if (url.includes('/api/v1/products')) {
        return jsonResponse({ items: [SAMPLE_PRODUCT], total: 1, limit: 25, offset: 0 });
      }
      return jsonResponse({}, 404);
    });

    renderCatalog('/catalog');

    await user.click(await screen.findByRole('button', { name: 'New product' }));
    const drawer = await screen.findByRole('dialog', { name: 'New product' });

    await user.type(within(drawer).getByLabelText('SKU'), 'new-100');
    await user.type(within(drawer).getByLabelText('Product name'), 'M10 Anchor');
    await user.type(within(drawer).getByLabelText('Bin location'), 'C-02-01');
    await user.click(within(drawer).getByRole('button', { name: 'Create product' }));

    await waitFor(() => {
      expect(captured.payload).not.toBeNull();
    });
    expect(captured.payload?.sku).toBe('NEW-100');
    expect(captured.payload?.name).toBe('M10 Anchor');
    expect(await screen.findByRole('status')).toHaveTextContent('Created NEW-100.');
  });

  it('renders Code-128B and QR SVGs in LabelPrintModal and invokes window.print()', async () => {
    const user = userEvent.setup();
    const printSpy = vi.spyOn(window, 'print').mockImplementation(() => {});

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input);
      if (url.endsWith('/api/v1/auth/me')) return jsonResponse(makeAuth('operator'));
      if (url.endsWith('/api/v1/categories')) return jsonResponse(CATEGORIES);
      if (url.includes('/api/v1/products')) {
        return jsonResponse({ items: [SAMPLE_PRODUCT], total: 1, limit: 25, offset: 0 });
      }
      return jsonResponse({}, 404);
    });

    renderCatalog('/catalog');

    const table = await screen.findByRole('region', { name: 'Product catalog table' });
    await user.click(await within(table).findByRole('button', { name: 'Label' }));

    const dialog = await screen.findByRole('dialog', { name: 'Print SKU labels' });
    const barcodes = within(dialog).getAllByRole('img', {
      name: 'Code 128 barcode for 5901234123457',
    });
    const qrs = within(dialog).getAllByRole('img', { name: 'QR code for HV-204-BRG' });
    expect(barcodes[0].querySelectorAll('rect').length).toBeGreaterThan(5);
    expect(qrs[0].querySelector('path')?.getAttribute('d')?.length).toBeGreaterThan(20);

    await user.click(within(dialog).getByRole('button', { name: 'Print labels' }));
    expect(printSpy).toHaveBeenCalledTimes(1);
  });

  it('blocks product creation when opening stock quantity is invalid instead of silently skipping it', async () => {
    const user = userEvent.setup();
    let postCalls = 0;

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = String(input);
      if (url.endsWith('/api/v1/auth/me')) return jsonResponse(makeAuth('manager'));
      if (url.endsWith('/api/v1/categories')) return jsonResponse(CATEGORIES);
      if (url.endsWith('/api/v1/products') && init?.method === 'POST') {
        postCalls += 1;
        return jsonResponse(SAMPLE_PRODUCT, 201);
      }
      if (url.includes('/api/v1/products')) {
        return jsonResponse({ items: [SAMPLE_PRODUCT], total: 1, limit: 25, offset: 0 });
      }
      return jsonResponse({}, 404);
    });

    renderCatalog('/catalog');

    await user.click(await screen.findByRole('button', { name: 'New product' }));
    const drawer = await screen.findByRole('dialog', { name: 'New product' });

    await user.type(within(drawer).getByLabelText('SKU'), 'NEW-200');
    await user.type(within(drawer).getByLabelText('Product name'), 'Hex Bolt');
    await user.type(within(drawer).getByLabelText('Bin location'), 'B-01-01');

    const initQtyInput = within(drawer).getByLabelText('Initial quantity');
    for (const badQty of ['abc', '-5', '10,5']) {
      await user.clear(initQtyInput);
      await user.type(initQtyInput, badQty);
      await user.click(within(drawer).getByRole('button', { name: 'Create product' }));
      expect(await within(drawer).findByRole('alert')).toHaveTextContent(/positive number/i);
    }

    expect(postCalls).toBe(0);
  });

  it('warns and omits 1D barcode bars when a product barcode has non-ASCII characters', async () => {
    const user = userEvent.setup();
    const nonAsciiProduct: ProductResponse = {
      ...SAMPLE_PRODUCT,
      barcode: 'SKU-€1',
    };

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input);
      if (url.endsWith('/api/v1/auth/me')) return jsonResponse(makeAuth('operator'));
      if (url.endsWith('/api/v1/categories')) return jsonResponse(CATEGORIES);
      if (url.includes('/api/v1/products')) {
        return jsonResponse({ items: [nonAsciiProduct], total: 1, limit: 25, offset: 0 });
      }
      return jsonResponse({}, 404);
    });

    renderCatalog('/catalog');

    const table = await screen.findByRole('region', { name: 'Product catalog table' });
    await user.click(await within(table).findByRole('button', { name: 'Label' }));

    const dialog = await screen.findByRole('dialog', { name: 'Print SKU labels' });
    expect(within(dialog).getByRole('alert')).toHaveTextContent(/Code-128B/i);
    expect(
      within(dialog).queryByRole('img', { name: /Code 128 barcode/i }),
    ).not.toBeInTheDocument();
    expect(within(dialog).getAllByRole('img', { name: 'QR code for HV-204-BRG' }).length).toBeGreaterThan(0);
  });
});
