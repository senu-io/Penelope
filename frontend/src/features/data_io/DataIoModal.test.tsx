import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { vi } from 'vitest';
import { ThemeProvider } from '../../components/ThemeContext';
import { ToastProvider } from '../../components/ToastRegion';
import type { AuthMeResponse } from '../../lib/types';
import { AuthProvider } from '../auth/AuthContext';
import { DataIoModal } from './DataIoModal';

function jsonResponse(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

const AUTH_MANAGER: AuthMeResponse = {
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
    last_login_at: '2026-12-05T10:00:00Z',
    created_at: '2026-11-01T10:00:00Z',
  },
};

function renderModal(
  props: {
    defaultTab?: 'import' | 'export';
    defaultExportTarget?: 'products' | 'ledger' | 'audit';
    onClose?: () => void;
  } = {},
) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  const onClose = props.onClose ?? vi.fn();

  return {
    onClose,
    ...render(
      <QueryClientProvider client={client}>
        <ThemeProvider>
          <ToastProvider>
            <AuthProvider>
              <DataIoModal
                open
                defaultTab={props.defaultTab}
                defaultExportTarget={props.defaultExportTarget}
                onClose={onClose}
              />
            </AuthProvider>
          </ToastProvider>
        </ThemeProvider>
      </QueryClientProvider>,
    ),
  };
}

describe('DataIoModal', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it('displays row-level validation errors on dry-run 422 and keeps Commit disabled', async () => {
    const user = userEvent.setup();
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input);
      if (url.endsWith('/api/v1/auth/me')) return jsonResponse(AUTH_MANAGER);
      if (url.includes('/api/v1/data-io/import/products')) {
        return jsonResponse(
          {
            error: {
              code: 'IMPORT_VALIDATION_FAILED',
              message: 'Import contains validation errors. No records were created.',
              details: {
                errors: [
                  {
                    row: 2,
                    field: 'sku',
                    code: 'SKU_ALREADY_EXISTS',
                    message: "SKU 'HV-204-BRG' already exists.",
                  },
                ],
              },
            },
          },
          422,
        );
      }
      return jsonResponse({}, 404);
    });

    renderModal();

    const dialog = await screen.findByRole('dialog', { name: 'Data exchange' });
    await user.type(
      within(dialog).getByLabelText('Import payload'),
      'sku,name,category_code,base_unit,bin_location\nHV-204-BRG,Bearing,FST,ea,A-01',
    );
    await user.click(within(dialog).getByRole('button', { name: 'Validate (Dry run)' }));

    expect(await within(dialog).findByRole('alert')).toHaveTextContent(
      'Import contains validation errors.',
    );
    expect(within(dialog).getByText('SKU_ALREADY_EXISTS')).toBeInTheDocument();
    expect(within(dialog).getByRole('button', { name: 'Commit import' })).toBeDisabled();
  });

  it('commits validated CSV import after dry-run passes and shows toast', async () => {
    const user = userEvent.setup();
    const onClose = vi.fn();
    const captured: { url: string; contentType: string | null } = { url: '', contentType: null };

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = String(input);
      expect(init?.credentials).toBe('include');
      if (url.endsWith('/api/v1/auth/me')) return jsonResponse(AUTH_MANAGER);
      if (url.includes('dry_run=true')) {
        return jsonResponse({
          dry_run: true,
          format: 'csv',
          valid_rows: 2,
          created_count: 0,
          initial_movements: 0,
        });
      }
      if (url.includes('dry_run=false')) {
        captured.url = url;
        captured.contentType = new Headers(init?.headers).get('Content-Type');
        return jsonResponse(
          {
            dry_run: false,
            format: 'csv',
            valid_rows: 2,
            created_count: 2,
            initial_movements: 1,
          },
          201,
        );
      }
      return jsonResponse({}, 404);
    });

    renderModal({ onClose });

    const dialog = await screen.findByRole('dialog', { name: 'Data exchange' });
    await user.type(
      within(dialog).getByLabelText('Import payload'),
      'sku,name,category_code,base_unit,bin_location\nSKU-A,Bolt A,FST,ea,A-01',
    );
    await user.click(within(dialog).getByRole('button', { name: 'Validate (Dry run)' }));

    expect(await within(dialog).findByText(/Ready to commit import/)).toBeInTheDocument();

    const commitBtn = within(dialog).getByRole('button', { name: 'Commit import' });
    expect(commitBtn).toBeEnabled();
    await user.click(commitBtn);

    await waitFor(() => {
      expect(onClose).toHaveBeenCalledTimes(1);
    });
    expect(captured.url).toContain('format=csv');
    expect(captured.contentType).toContain('text/csv');
    expect(
      await screen.findByText('Imported 2 products (1 opening movements).'),
    ).toBeInTheDocument();
  });

  it('downloads exported dataset with server Content-Disposition filename', async () => {
    const user = userEvent.setup();
    const createUrlMock = vi.fn(() => 'blob:penelope-test');
    const revokeUrlMock = vi.fn();
    Object.defineProperty(URL, 'createObjectURL', { value: createUrlMock, writable: true });
    Object.defineProperty(URL, 'revokeObjectURL', { value: revokeUrlMock, writable: true });
    const clickSpy = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input);
      if (url.endsWith('/api/v1/auth/me')) return jsonResponse(AUTH_MANAGER);
      if (url.includes('/api/v1/data-io/export/ledger?format=json')) {
        return new Response('[{"sku":"HV-204-BRG"}]', {
          status: 200,
          headers: {
            'Content-Type': 'application/json; charset=utf-8',
            'Content-Disposition': 'attachment; filename="penelope_ledger_20261205.json"',
          },
        });
      }
      return jsonResponse({}, 404);
    });

    renderModal({ defaultTab: 'import' });

    const dialog = await screen.findByRole('dialog', { name: 'Data exchange' });
    await user.click(within(dialog).getByRole('tab', { name: 'Export data' }));
    await user.selectOptions(within(dialog).getByLabelText('Dataset'), 'ledger');
    await user.selectOptions(within(dialog).getByLabelText('Format'), 'json');
    await user.click(within(dialog).getByRole('button', { name: 'Download export' }));

    await waitFor(() => {
      expect(clickSpy).toHaveBeenCalledTimes(1);
    });
    expect(createUrlMock).toHaveBeenCalledTimes(1);
    expect(revokeUrlMock).toHaveBeenCalledWith('blob:penelope-test');
    expect(await screen.findByRole('status')).toHaveTextContent(
      'Downloaded penelope_ledger_20261205.json.',
    );
  });
});
