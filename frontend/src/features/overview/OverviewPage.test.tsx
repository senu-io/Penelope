import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { vi } from 'vitest';
import { ThemeProvider } from '../../components/ThemeContext';
import type { AuthMeResponse, DashboardSummaryResponse } from '../../lib/types';
import { AuthProvider } from '../auth/AuthContext';
import { OverviewPage } from './OverviewPage';

function jsonResponse(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

const AUTH_ME: AuthMeResponse = {
  auth_type: 'session',
  effective_role: 'manager',
  permissions: {
    is_admin: false,
    can_manage: true,
    can_operate: true,
    can_view_confidential_notes: true,
  },
  user: {
    id: '11111111-1111-1111-1111-111111111111',
    email: 'manager@penelope.local',
    full_name: 'Warehouse Manager',
    role: 'manager',
    is_active: true,
    last_login_at: '2026-12-04T19:00:00Z',
    created_at: '2026-11-01T10:00:00Z',
  },
};

const POPULATED_SUMMARY: DashboardSummaryResponse = {
  currency_code: 'EUR',
  total_inventory_value_eur: '12450.00',
  active_sku_count: 24,
  low_stock_count: 2,
  movements_7d_count: 18,
  category_valuations: [
    {
      category_id: 'cat-1',
      category_name: 'Fasteners',
      category_code: 'FST',
      active_sku_count: 15,
      valuation_eur: '8450.00',
    },
    {
      category_id: 'cat-2',
      category_name: 'Hydraulics',
      category_code: 'HYD',
      active_sku_count: 9,
      valuation_eur: '4000.00',
    },
  ],
  low_stock_items: [
    {
      product_id: 'prod-1',
      sku: 'BOLT-M8-SS',
      name: 'Stainless Hex Bolt M8',
      category_id: 'cat-1',
      category_name: 'Fasteners',
      base_unit: 'box',
      bin_location: 'A-01-02',
      quantity_on_hand: '0.0000',
      reorder_point: '10.0000',
      deficit: '10.0000',
      unit_cost_eur: '12.5000',
      line_valuation_eur: '0.00',
    },
    {
      product_id: 'prod-2',
      sku: 'SEAL-200',
      name: 'Hydraulic Piston Seal 200mm',
      category_id: 'cat-2',
      category_name: 'Hydraulics',
      base_unit: 'ea',
      bin_location: 'B-04-01',
      quantity_on_hand: '3.0000',
      reorder_point: '8.0000',
      deficit: '5.0000',
      unit_cost_eur: '18.0000',
      line_valuation_eur: '54.00',
    },
  ],
  recent_movements: [
    {
      id: 'mov-1',
      idempotency_key: 'idem-1',
      product_id: 'prod-1',
      sku: 'BOLT-M8-SS',
      product_name: 'Stainless Hex Bolt M8',
      base_unit: 'box',
      movement_type: 'dispatch',
      previous_qty: '5.0000',
      delta: '-5.0000',
      new_qty: '0.0000',
      currency_code: 'EUR',
      total_cost_basis_eur_snapshot: '0.0000',
      unit_cost_eur_snapshot: '12.5000',
      reference_code: 'SO-4012',
      reason: 'Outbound order',
      actor_user_id: '11111111-1111-1111-1111-111111111111',
      actor_api_key_id: null,
      created_at: '2026-12-04T19:00:00Z',
    },
    {
      id: 'mov-2',
      idempotency_key: 'idem-2',
      product_id: 'prod-2',
      sku: 'SEAL-200',
      product_name: 'Hydraulic Piston Seal 200mm',
      base_unit: 'ea',
      movement_type: 'receive',
      previous_qty: '1.0000',
      delta: '2.0000',
      new_qty: '3.0000',
      currency_code: 'EUR',
      total_cost_basis_eur_snapshot: '54.0000',
      unit_cost_eur_snapshot: '18.0000',
      reference_code: 'PO-910',
      reason: 'Supplier delivery',
      actor_user_id: '11111111-1111-1111-1111-111111111111',
      actor_api_key_id: null,
      created_at: '2026-12-04T18:30:00Z',
    },
  ],
};

function renderOverview() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });

  return render(
    <QueryClientProvider client={client}>
      <ThemeProvider>
        <AuthProvider>
          <MemoryRouter>
            <OverviewPage />
          </MemoryRouter>
        </AuthProvider>
      </ThemeProvider>
    </QueryClientProvider>,
  );
}

describe('OverviewPage', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it('renders KPI strip, flooded category chart toggle, low-stock statuses, and UTC movement tooltips', async () => {
    const user = userEvent.setup();
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input);
      if (url.endsWith('/api/v1/auth/me')) {
        return jsonResponse(AUTH_ME);
      }
      if (url.endsWith('/api/v1/dashboard/summary')) {
        return jsonResponse(POPULATED_SUMMARY);
      }
      return jsonResponse({}, 404);
    });

    renderOverview();

    const kpis = await screen.findByRole('region', { name: 'Inventory metrics' });
    expect(within(kpis).getByText('€12,450.00')).toBeInTheDocument();
    expect(within(kpis).getByText('24')).toBeInTheDocument();
    expect(within(kpis).getByText('2')).toBeInTheDocument();
    expect(within(kpis).getByText('18')).toBeInTheDocument();

    const chart = screen.getByRole('region', { name: 'Stock valuation by category' });
    const skusButton = within(chart).getByRole('button', { name: 'Active SKUs' });
    expect(skusButton).toHaveAttribute('aria-pressed', 'false');
    await user.click(skusButton);
    expect(skusButton).toHaveAttribute('aria-pressed', 'true');
    expect(within(chart).getByText('Active tracked SKUs per category')).toBeInTheDocument();

    const triage = screen.getByRole('region', { name: 'Low-stock triage' });
    expect(within(triage).getByText('Out of stock')).toBeInTheDocument();
    expect(within(triage).getByText('Low stock')).toBeInTheDocument();

    const movements = screen.getByRole('region', { name: 'Recent movements' });
    const timeEl = movements.querySelector('time');
    expect(timeEl).not.toBeNull();
    expect(timeEl).toHaveAttribute('title', '2026-12-04 19:00 UTC');
  });

  it('filters low-stock table and restores rows on Clear filters', async () => {
    const user = userEvent.setup();
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input);
      if (url.endsWith('/api/v1/auth/me')) {
        return jsonResponse(AUTH_ME);
      }
      if (url.endsWith('/api/v1/dashboard/summary')) {
        return jsonResponse(POPULATED_SUMMARY);
      }
      return jsonResponse({}, 404);
    });

    renderOverview();

    const searchInput = await screen.findByLabelText('Filter low-stock items');
    const triage = screen.getByRole('region', { name: 'Low-stock triage' });

    await user.type(searchInput, 'BOLT');
    expect(within(triage).getByText('BOLT-M8-SS')).toBeInTheDocument();
    expect(within(triage).queryByText('SEAL-200')).not.toBeInTheDocument();

    await user.clear(searchInput);
    await user.type(searchInput, 'ZZZ-NONE');
    expect(triage).toHaveTextContent('No low-stock items matched "ZZZ-NONE".');

    await user.click(within(triage).getByRole('button', { name: 'Clear filters' }));
    expect(within(triage).getByText('BOLT-M8-SS')).toBeInTheDocument();
    expect(within(triage).getByText('SEAL-200')).toBeInTheDocument();
  });

  it('shows first-run empty state when no active SKUs or movements exist', async () => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input);
      if (url.endsWith('/api/v1/auth/me')) {
        return jsonResponse(AUTH_ME);
      }
      if (url.endsWith('/api/v1/dashboard/summary')) {
        return jsonResponse({
          currency_code: 'EUR',
          total_inventory_value_eur: '0.00',
          active_sku_count: 0,
          low_stock_count: 0,
          movements_7d_count: 0,
          category_valuations: [],
          low_stock_items: [],
          recent_movements: [],
        } satisfies DashboardSummaryResponse);
      }
      return jsonResponse({}, 404);
    });

    renderOverview();

    expect(await screen.findByRole('heading', { name: 'No inventory recorded yet' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Open Catalog' })).toHaveAttribute('href', '/catalog');
  });

  it('shows error state and recovers after clicking Retry', async () => {
    const user = userEvent.setup();
    let summaryCalls = 0;

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input);
      if (url.endsWith('/api/v1/auth/me')) {
        return jsonResponse(AUTH_ME);
      }
      if (url.endsWith('/api/v1/dashboard/summary')) {
        summaryCalls += 1;
        if (summaryCalls === 1) {
          return jsonResponse(
            { error: { code: 'INTERNAL_ERROR', message: 'Database temporarily unavailable.' } },
            500,
          );
        }
        return jsonResponse(POPULATED_SUMMARY);
      }
      return jsonResponse({}, 404);
    });

    renderOverview();

    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('Unable to load operational overview');
    expect(alert).toHaveTextContent('Database temporarily unavailable.');

    await user.click(within(alert).getByRole('button', { name: 'Retry' }));

    await waitFor(() => {
      expect(screen.getByRole('region', { name: 'Inventory metrics' })).toBeInTheDocument();
    });
    expect(screen.getByText('€12,450.00')).toBeInTheDocument();
  });
});
