import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { vi } from 'vitest';
import { ThemeProvider } from '../../components/ThemeContext';
import { ToastProvider } from '../../components/ToastRegion';
import type { AuditLogPage as AuditLogPageDto, AuthMeResponse, Role } from '../../lib/types';
import { AuthProvider } from '../auth/AuthContext';
import { ProtectedRoute } from '../auth/ProtectedRoute';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { AuditLogPage } from './AuditLogPage';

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

const SAMPLE_PAGE: AuditLogPageDto = {
  items: [
    {
      id: 'aud-1',
      actor_user_id: '11111111-1111-1111-1111-111111111111',
      actor_api_key_id: null,
      actor_label: 'manager@penelope.local',
      action: 'product.update',
      entity_type: 'product',
      entity_id: 'prod-1',
      ip_address: '127.0.0.1',
      details: { sku: 'HV-204-BRG', changed_fields: ['reorder_point'] },
      created_at: '2026-12-05T08:45:00Z',
    },
  ],
  total: 1,
  limit: 25,
  offset: 0,
};

function renderAudit() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });

  return render(
    <QueryClientProvider client={client}>
      <ThemeProvider>
        <ToastProvider>
          <AuthProvider>
            <MemoryRouter initialEntries={['/audit']}>
              <Routes>
                <Route
                  path="/audit"
                  element={
                    <ProtectedRoute requiredRole="manager" inline>
                      <AuditLogPage />
                    </ProtectedRoute>
                  }
                />
              </Routes>
            </MemoryRouter>
          </AuthProvider>
        </ToastProvider>
      </ThemeProvider>
    </QueryClientProvider>,
  );
}

describe('AuditLogPage', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it('scopes entity filter options to operational entities for manager role', async () => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input);
      if (url.endsWith('/api/v1/auth/me')) return jsonResponse(makeAuth('manager'));
      if (url.includes('/api/v1/audit-logs')) return jsonResponse(SAMPLE_PAGE);
      return jsonResponse({}, 404);
    });

    renderAudit();

    const entitySelect = await screen.findByLabelText('Filter by entity');
    expect(within(entitySelect).getByRole('option', { name: 'Products' })).toBeInTheDocument();
    expect(within(entitySelect).getByRole('option', { name: 'Stock ledger' })).toBeInTheDocument();
    expect(within(entitySelect).queryByRole('option', { name: 'Auth' })).not.toBeInTheDocument();
    expect(
      within(entitySelect).queryByRole('option', { name: 'API keys' }),
    ).not.toBeInTheDocument();
  });

  it('exposes all entity types for admin and expands structured JSON details', async () => {
    const user = userEvent.setup();
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input);
      if (url.endsWith('/api/v1/auth/me')) return jsonResponse(makeAuth('admin'));
      if (url.includes('/api/v1/audit-logs')) return jsonResponse(SAMPLE_PAGE);
      return jsonResponse({}, 404);
    });

    renderAudit();

    const entitySelect = await screen.findByLabelText('Filter by entity');
    expect(within(entitySelect).getByRole('option', { name: 'Auth' })).toBeInTheDocument();
    expect(within(entitySelect).getByRole('option', { name: 'API keys' })).toBeInTheDocument();

    const table = await screen.findByRole('region', { name: 'Audit events table' });
    const timeEl = table.querySelector('time');
    expect(timeEl).toHaveAttribute('title', '2026-12-05 08:45 UTC');

    await user.click(within(table).getByRole('button', { name: 'Details' }));
    expect(within(table).getByText(/"HV-204-BRG"/)).toBeInTheDocument();
  });
});
