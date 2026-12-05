import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { vi } from 'vitest';
import { ThemeProvider } from '../../components/ThemeContext';
import { ToastProvider } from '../../components/ToastRegion';
import type {
  AuthMeResponse,
  LedgerEntryItem,
  LedgerListPage,
  ProductResponse,
} from '../../lib/types';
import { AuthProvider } from '../auth/AuthContext';
import { LedgerPage } from './LedgerPage';

function jsonResponse(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

const AUTH_OPERATOR: AuthMeResponse = {
  auth_type: 'session',
  effective_role: 'operator',
  permissions: {
    is_admin: false,
    can_manage: false,
    can_operate: true,
    can_view_confidential_notes: false,
  },
  user: {
    id: '22222222-2222-2222-2222-222222222222',
    email: 'operator@penelope.local',
    full_name: 'Warehouse Operator',
    role: 'operator',
    is_active: true,
    last_login_at: '2026-12-05T10:00:00Z',
    created_at: '2026-11-01T10:00:00Z',
  },
};

const SAMPLE_PRODUCT: ProductResponse = {
  id: 'prod-1',
  sku: 'HV-204-BRG',
  barcode: '5901234123457',
  name: 'Sealed Roller Bearing 6204',
  description: '',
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
  has_encrypted_notes: false,
  is_archived: false,
  updated_at: '2026-12-05T10:00:00Z',
  created_at: '2026-11-01T10:00:00Z',
};

const SAMPLE_ENTRY: LedgerEntryItem = {
  id: 'mov-1',
  idempotency_key: 'idem-1',
  product_id: 'prod-1',
  sku: 'HV-204-BRG',
  product_name: 'Sealed Roller Bearing 6204',
  base_unit: 'ea',
  movement_type: 'receive',
  previous_qty: '4.0000',
  delta: '10.0000',
  new_qty: '14.0000',
  currency_code: 'EUR',
  total_cost_basis_eur_snapshot: '258.300000',
  unit_cost_eur_snapshot: '18.450000',
  reference_code: 'PO-2026-089',
  reason: 'Dock 2 delivery',
  actor_user_id: '22222222-2222-2222-2222-222222222222',
  actor_api_key_id: null,
  created_at: '2026-12-05T09:15:00Z',
};

function renderLedger(initialPath = '/ledger') {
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
                <Route path="/ledger" element={<LedgerPage />} />
                <Route path="/catalog" element={<h1>Catalog Target</h1>} />
              </Routes>
            </MemoryRouter>
          </AuthProvider>
        </ToastProvider>
      </ThemeProvider>
    </QueryClientProvider>,
  );
}

describe('LedgerPage', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it('syncs ?sku= filter, renders UTC timestamp tooltips, and clears filters', async () => {
    const user = userEvent.setup();
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input);
      if (url.endsWith('/api/v1/auth/me')) return jsonResponse(AUTH_OPERATOR);
      if (url.includes('/api/v1/inventory/ledger')) {
        const page: LedgerListPage = { items: [SAMPLE_ENTRY], total: 1, limit: 25, offset: 0 };
        return jsonResponse(page);
      }
      return jsonResponse({}, 404);
    });

    renderLedger('/ledger?sku=HV-204-BRG');

    const skuInput = await screen.findByLabelText('Filter by SKU');
    expect(skuInput).toHaveValue('HV-204-BRG');

    const table = await screen.findByRole('region', { name: 'Stock ledger table' });
    expect(within(table).getByText('PO-2026-089')).toBeInTheDocument();
    const timeEl = table.querySelector('time');
    expect(timeEl).toHaveAttribute('title', '2026-12-05 09:15 UTC');

    await user.click(screen.getByRole('button', { name: 'Clear filters' }));
    expect(skuInput).toHaveValue('');
  });

  it('validates inbound unit cost on receive and submits with Idempotency-Key header', async () => {
    const user = userEvent.setup();
    const captured: { key: string | null; body: Record<string, unknown> | null } = {
      key: null,
      body: null,
    };

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = String(input);
      expect(init?.credentials).toBe('include');
      if (url.endsWith('/api/v1/auth/me')) return jsonResponse(AUTH_OPERATOR);
      if (url.includes('/api/v1/inventory/ledger')) {
        return jsonResponse({ items: [SAMPLE_ENTRY], total: 1, limit: 25, offset: 0 });
      }
      if (url.includes('/api/v1/products')) {
        return jsonResponse({ items: [SAMPLE_PRODUCT], total: 1, limit: 100, offset: 0 });
      }
      if (url.endsWith('/api/v1/inventory/adjustments') && init?.method === 'POST') {
        const headers = new Headers(init.headers);
        captured.key = headers.get('Idempotency-Key');
        captured.body = JSON.parse(String(init.body)) as Record<string, unknown>;
        return jsonResponse({
          ledger_entry: SAMPLE_ENTRY,
          product: { ...SAMPLE_PRODUCT, quantity_on_hand: '24.0000' },
        });
      }
      return jsonResponse({}, 404);
    });

    renderLedger('/ledger');

    await user.click(await screen.findByRole('button', { name: 'Record adjustment' }));
    const dialog = await screen.findByRole('dialog', { name: 'Record stock adjustment' });

    const productSelect = within(dialog).getByLabelText('Product');
    await waitFor(() => {
      expect(within(productSelect).getByText(/HV-204-BRG/)).toBeInTheDocument();
    });
    await user.selectOptions(productSelect, 'prod-1');
    await user.type(within(dialog).getByLabelText('Quantity received'), '10');
    await user.clear(within(dialog).getByLabelText('Inbound unit cost (EUR)'));
    await user.type(within(dialog).getByLabelText('Reason'), 'Dock delivery');
    await user.click(within(dialog).getByRole('button', { name: 'Record adjustment' }));

    expect(await within(dialog).findByRole('alert')).toHaveTextContent(
      'Enter a valid inbound unit cost',
    );

    await user.type(within(dialog).getByLabelText('Inbound unit cost (EUR)'), '19.50');
    await user.click(within(dialog).getByRole('button', { name: 'Record adjustment' }));

    await waitFor(() => {
      expect(captured.body).not.toBeNull();
    });
    expect(captured.key).toMatch(/^[0-9a-f-]{36}$/i);
    expect(captured.body?.delta).toBe('10');
    expect(captured.body?.inbound_unit_cost_eur).toBe('19.50');
    expect(await screen.findByRole('status')).toHaveTextContent('Recorded receive for HV-204-BRG.');
  });

  it('reuses the exact same Idempotency-Key across retry after a transient failure', async () => {
    const user = userEvent.setup();
    const seenKeys: string[] = [];

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = String(input);
      if (url.endsWith('/api/v1/auth/me')) return jsonResponse(AUTH_OPERATOR);
      if (url.includes('/api/v1/inventory/ledger')) {
        return jsonResponse({ items: [], total: 0, limit: 25, offset: 0 });
      }
      if (url.includes('/api/v1/products')) {
        return jsonResponse({ items: [SAMPLE_PRODUCT], total: 1, limit: 100, offset: 0 });
      }
      if (url.endsWith('/api/v1/inventory/adjustments') && init?.method === 'POST') {
        const key = new Headers(init.headers).get('Idempotency-Key') ?? '';
        seenKeys.push(key);
        if (seenKeys.length === 1) {
          return jsonResponse({ error: { code: 'INTERNAL_ERROR', message: 'Temporary error' } }, 500);
        }
        return jsonResponse({ ledger_entry: SAMPLE_ENTRY, product: SAMPLE_PRODUCT });
      }
      return jsonResponse({}, 404);
    });

    renderLedger('/ledger');

    await user.click(await screen.findByRole('button', { name: 'Record adjustment' }));
    const dialog = await screen.findByRole('dialog', { name: 'Record stock adjustment' });

    const productSelect = within(dialog).getByLabelText('Product');
    await waitFor(() => {
      expect(within(productSelect).getByText(/HV-204-BRG/)).toBeInTheDocument();
    });
    await user.selectOptions(productSelect, 'prod-1');
    await user.type(within(dialog).getByLabelText('Quantity received'), '5');
    await user.type(within(dialog).getByLabelText('Reason'), 'Retry check');
    await user.click(within(dialog).getByRole('button', { name: 'Record adjustment' }));

    expect(await within(dialog).findByRole('alert')).toHaveTextContent('Temporary error');

    // retry without editing inputs: must reuse the exact same Idempotency-Key
    await user.click(within(dialog).getByRole('button', { name: 'Record adjustment' }));
    await waitFor(() => {
      expect(seenKeys.length).toBe(2);
    });
    expect(seenKeys[0]).toBe(seenKeys[1]);
  });

  it('signs positive dispatch quantity as negative delta', async () => {
    const user = userEvent.setup();
    const captured: { body: Record<string, unknown> | null } = { body: null };

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = String(input);
      if (url.endsWith('/api/v1/auth/me')) return jsonResponse(AUTH_OPERATOR);
      if (url.includes('/api/v1/inventory/ledger')) {
        return jsonResponse({ items: [], total: 0, limit: 25, offset: 0 });
      }
      if (url.includes('/api/v1/products')) {
        return jsonResponse({ items: [SAMPLE_PRODUCT], total: 1, limit: 100, offset: 0 });
      }
      if (url.endsWith('/api/v1/inventory/adjustments') && init?.method === 'POST') {
        captured.body = JSON.parse(String(init.body)) as Record<string, unknown>;
        return jsonResponse({ ledger_entry: SAMPLE_ENTRY, product: SAMPLE_PRODUCT });
      }
      return jsonResponse({}, 404);
    });

    renderLedger('/ledger');

    await user.click(await screen.findByRole('button', { name: 'Record adjustment' }));
    const dialog = await screen.findByRole('dialog', { name: 'Record stock adjustment' });

    const productSelect = within(dialog).getByLabelText('Product');
    await waitFor(() => {
      expect(within(productSelect).getByText(/HV-204-BRG/)).toBeInTheDocument();
    });
    await user.selectOptions(productSelect, 'prod-1');
    await user.selectOptions(within(dialog).getByLabelText('Movement type'), 'dispatch');
    await user.type(within(dialog).getByLabelText('Quantity dispatched'), '4');
    await user.type(within(dialog).getByLabelText('Reason'), 'Customer order SO-42');
    await user.click(within(dialog).getByRole('button', { name: 'Record adjustment' }));

    await waitFor(() => {
      expect(captured.body).not.toBeNull();
    });
    expect(captured.body?.movement_type).toBe('dispatch');
    expect(captured.body?.delta).toBe('-4');
    expect(captured.body?.inbound_unit_cost_eur).toBeUndefined();
  });
});
