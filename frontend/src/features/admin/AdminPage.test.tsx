import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { vi } from 'vitest';
import { ThemeProvider } from '../../components/ThemeContext';
import { ToastProvider } from '../../components/ToastRegion';
import type { ApiKeyResponse, AuthMeResponse, UserResponse } from '../../lib/types';
import { AuthProvider } from '../auth/AuthContext';
import { ProtectedRoute } from '../auth/ProtectedRoute';
import { AdminPage } from './AdminPage';

function jsonResponse(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

const ADMIN_USER: UserResponse = {
  id: 'admin-1',
  email: 'admin@penelope.local',
  full_name: 'System Admin',
  role: 'admin',
  is_active: true,
  last_login_at: '2026-12-05T09:00:00Z',
  created_at: '2026-11-01T10:00:00Z',
};

const AUTH_ADMIN: AuthMeResponse = {
  auth_type: 'session',
  effective_role: 'admin',
  permissions: {
    is_admin: true,
    can_manage: true,
    can_operate: true,
    can_view_confidential_notes: true,
  },
  user: ADMIN_USER,
};

const SAMPLE_KEY: ApiKeyResponse = {
  id: 'key-1',
  name: 'Dock 1 scanner',
  key_prefix: 'pen_live_1234abcd',
  role_scope: 'operator',
  created_by: 'admin-1',
  last_used_at: null,
  expires_at: null,
  revoked_at: null,
  created_at: '2026-11-01T10:00:00Z',
};

function renderAdmin() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });

  return render(
    <QueryClientProvider client={client}>
      <ThemeProvider>
        <ToastProvider>
          <AuthProvider>
            <MemoryRouter initialEntries={['/admin']}>
              <Routes>
                <Route
                  path="/admin"
                  element={
                    <ProtectedRoute requiredRole="admin" inline>
                      <AdminPage />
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

describe('AdminPage', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it('surfaces self-deactivation conflict and creates new users', async () => {
    const user = userEvent.setup();
    const captured: { createdEmail: string | null } = { createdEmail: null };

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = String(input);
      if (url.endsWith('/api/v1/auth/me')) return jsonResponse(AUTH_ADMIN);
      if (url.endsWith('/api/v1/admin/users') && init?.method === 'POST') {
        const body = JSON.parse(String(init.body)) as { email: string; full_name: string };
        captured.createdEmail = body.email;
        return jsonResponse(
          {
            ...ADMIN_USER,
            id: 'user-2',
            email: body.email,
            full_name: body.full_name,
            role: 'operator',
          },
          201,
        );
      }
      if (url.endsWith('/api/v1/admin/users/admin-1') && init?.method === 'PATCH') {
        return jsonResponse(
          {
            error: {
              code: 'CANNOT_DEACTIVATE_SELF',
              message: 'Administrators cannot deactivate their own active account.',
            },
          },
          409,
        );
      }
      if (url.endsWith('/api/v1/admin/users')) {
        return jsonResponse({ items: [ADMIN_USER], total: 1 });
      }
      return jsonResponse({}, 404);
    });

    renderAdmin();

    const usersTable = await screen.findByRole('region', { name: 'Users table' });
    await user.click(await within(usersTable).findByRole('button', { name: 'Edit' }));

    const editDialog = await screen.findByRole('dialog', { name: 'Edit admin@penelope.local' });
    await user.click(within(editDialog).getByLabelText('Active account'));
    await user.click(within(editDialog).getByRole('button', { name: 'Save changes' }));

    expect(await within(editDialog).findByRole('alert')).toHaveTextContent(
      'Administrators cannot deactivate their own active account.',
    );

    await user.click(within(editDialog).getByRole('button', { name: 'Cancel' }));
    await user.click(screen.getByRole('button', { name: 'New user' }));

    const createDialog = await screen.findByRole('dialog', { name: 'New user' });
    await user.type(within(createDialog).getByLabelText('Email'), 'newop@penelope.local');
    await user.type(within(createDialog).getByLabelText('Full name'), 'New Operator');
    await user.type(
      within(createDialog).getByLabelText('Password (min 12 chars)'),
      'StrongPass1234',
    );
    await user.click(within(createDialog).getByRole('button', { name: 'Create user' }));

    await waitFor(() => {
      expect(captured.createdEmail).toBe('newop@penelope.local');
    });
    expect(await screen.findByText('Created user newop@penelope.local.')).toBeInTheDocument();
  });

  it('reveals newly issued API key once, clears it on close, and revokes active keys', async () => {
    const user = userEvent.setup();
    const captured: { revokedId: string | null } = { revokedId: null };

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = String(input);
      if (url.endsWith('/api/v1/auth/me')) return jsonResponse(AUTH_ADMIN);
      if (url.endsWith('/api/v1/admin/users')) {
        return jsonResponse({ items: [ADMIN_USER], total: 1 });
      }
      if (url.endsWith('/api/v1/admin/api-keys') && init?.method === 'POST') {
        return jsonResponse(
          {
            api_key: { ...SAMPLE_KEY, id: 'key-2', name: 'Nightly sync' },
            raw_key: 'pen_live_test_demo_key_preview',
          },
          201,
        );
      }
      if (url.endsWith('/api/v1/admin/api-keys/key-1') && init?.method === 'DELETE') {
        captured.revokedId = 'key-1';
        return jsonResponse({ ...SAMPLE_KEY, revoked_at: '2026-12-05T11:00:00Z' });
      }
      if (url.endsWith('/api/v1/admin/api-keys')) {
        return jsonResponse({ items: [SAMPLE_KEY], total: 1 });
      }
      return jsonResponse({}, 404);
    });

    renderAdmin();

    await user.click(await screen.findByRole('tab', { name: 'API keys' }));
    await user.click(await screen.findByRole('button', { name: 'Issue API key' }));

    const issueDialog = await screen.findByRole('dialog', { name: 'Issue API key' });
    await user.type(within(issueDialog).getByLabelText('Key name'), 'Nightly sync');
    await user.click(within(issueDialog).getByRole('button', { name: 'Issue key' }));

    const revealDialog = await screen.findByRole('dialog', { name: 'API key issued' });
    expect(within(revealDialog).getByTestId('revealed-api-key')).toHaveTextContent(
      'pen_live_test_demo_key_preview',
    );

    await user.click(within(revealDialog).getByRole('button', { name: 'Done' }));
    expect(screen.queryByTestId('revealed-api-key')).not.toBeInTheDocument();

    const keysTable = screen.getByRole('region', { name: 'API keys table' });
    await user.click(await within(keysTable).findByRole('button', { name: 'Revoke' }));

    const revokeDialog = await screen.findByRole('dialog', { name: 'Revoke API key' });
    await user.click(within(revokeDialog).getByRole('button', { name: 'Confirm revoke' }));

    await waitFor(() => {
      expect(captured.revokedId).toBe('key-1');
    });
    expect(await screen.findByText('Revoked API key Dock 1 scanner.')).toBeInTheDocument();
  });
});
