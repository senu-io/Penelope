import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { vi } from 'vitest';
import { ThemeProvider } from '../../components/ThemeContext';
import { AuthProvider } from './AuthContext';
import { ProtectedRoute } from './ProtectedRoute';
import { SignInPage } from './SignInPage';

function jsonResponse(body: unknown, status = 200, headers?: Record<string, string>) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json', ...headers },
  });
}

function renderSignInApp(initialEntry: string | { pathname: string; state?: unknown } = '/sign-in') {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });

  return render(
    <QueryClientProvider client={client}>
      <ThemeProvider>
        <AuthProvider>
          <MemoryRouter initialEntries={[initialEntry]}>
            <Routes>
              <Route path="/sign-in" element={<SignInPage />} />
              <Route
                path="/"
                element={
                  <ProtectedRoute>
                    <h1>Overview Home</h1>
                  </ProtectedRoute>
                }
              />
            </Routes>
          </MemoryRouter>
        </AuthProvider>
      </ThemeProvider>
    </QueryClientProvider>,
  );
}

describe('SignInPage', () => {
  beforeEach(() => {
    window.localStorage.clear();
    vi.restoreAllMocks();
  });

  it('validates email on blur and preserves input after 401 failure', async () => {
    const user = userEvent.setup();
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input);
      if (url.endsWith('/api/v1/auth/me')) {
        return jsonResponse({ error: { code: 'UNAUTHORIZED', message: 'No session' } }, 401);
      }
      if (url.endsWith('/api/v1/auth/login')) {
        return jsonResponse({ error: { code: 'UNAUTHORIZED', message: 'Invalid credentials' } }, 401);
      }
      return jsonResponse({}, 404);
    });

    renderSignInApp();

    const emailInput = await screen.findByLabelText('Email');
    const passwordInput = screen.getByLabelText('Password');

    await user.type(emailInput, 'bad-email');
    await user.tab();
    expect(screen.getByText('Enter a valid email address.')).toBeInTheDocument();

    await user.clear(emailInput);
    await user.type(emailInput, 'op@penelope.local');
    await user.type(passwordInput, 'WrongPassword123');
    await user.click(screen.getByRole('button', { name: 'Sign in' }));

    expect(await screen.findByRole('alert')).toHaveTextContent('Incorrect email or password.');
    expect(emailInput).toHaveValue('op@penelope.local');
    expect(fetchMock).toHaveBeenCalled();
  });

  it('surfaces Retry-After countdown when rate limited (429)', async () => {
    const user = userEvent.setup();
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input);
      if (url.endsWith('/api/v1/auth/me')) {
        return jsonResponse({ error: { code: 'UNAUTHORIZED', message: 'No session' } }, 401);
      }
      return jsonResponse(
        { error: { code: 'RATE_LIMITED', message: 'Too many requests' } },
        429,
        { 'Retry-After': '42' },
      );
    });

    renderSignInApp();

    await user.type(await screen.findByLabelText('Email'), 'op@penelope.local');
    await user.type(screen.getByLabelText('Password'), 'SomePassword123');
    await user.click(screen.getByRole('button', { name: 'Sign in' }));

    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Too many sign-in attempts. Try again in 42 seconds.',
    );
  });

  it('signs in with credentials include, stores no auth token in localStorage, and navigates to /', async () => {
    const user = userEvent.setup();
    let signedIn = false;

    const fetchMock = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = String(input);
      expect(init?.credentials).toBe('include');

      if (url.endsWith('/api/v1/auth/login')) {
        signedIn = true;
        return jsonResponse({
          id: '11111111-1111-1111-1111-111111111111',
          email: 'manager@penelope.local',
          full_name: 'Warehouse Manager',
          role: 'manager',
          is_active: true,
          last_login_at: '2026-12-04T19:50:00Z',
          created_at: '2026-11-01T10:00:00Z',
        });
      }

      if (url.endsWith('/api/v1/auth/me')) {
        if (!signedIn) {
          return jsonResponse({ error: { code: 'UNAUTHORIZED', message: 'No session' } }, 401);
        }
        return jsonResponse({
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
            last_login_at: '2026-12-04T19:50:00Z',
            created_at: '2026-11-01T10:00:00Z',
          },
        });
      }

      return jsonResponse({}, 404);
    });

    renderSignInApp();

    await user.type(await screen.findByLabelText('Email'), 'manager@penelope.local');
    await user.type(screen.getByLabelText('Password'), 'ManagerPass123!');
    await user.click(screen.getByRole('button', { name: 'Sign in' }));

    await waitFor(() => {
      expect(screen.getByRole('heading', { name: 'Overview Home' })).toBeInTheDocument();
    });

    expect(window.localStorage.getItem('token')).toBeNull();
    expect(window.localStorage.getItem('penelope_session')).toBeNull();
    expect(fetchMock).toHaveBeenCalled();
  });

  it('falls back to / when location.state.from contains an unsafe redirect target', async () => {
    const user = userEvent.setup();
    let signedIn = false;

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input);
      if (url.endsWith('/api/v1/auth/login')) {
        signedIn = true;
        return jsonResponse({
          id: '11111111-1111-1111-1111-111111111111',
          email: 'manager@penelope.local',
          full_name: 'Warehouse Manager',
          role: 'manager',
          is_active: true,
          last_login_at: '2026-12-04T19:50:00Z',
          created_at: '2026-11-01T10:00:00Z',
        });
      }
      if (url.endsWith('/api/v1/auth/me')) {
        if (!signedIn) {
          return jsonResponse({ error: { code: 'UNAUTHORIZED', message: 'No session' } }, 401);
        }
        return jsonResponse({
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
            last_login_at: '2026-12-04T19:50:00Z',
            created_at: '2026-11-01T10:00:00Z',
          },
        });
      }
      return jsonResponse({}, 404);
    });

    renderSignInApp({
      pathname: '/sign-in',
      state: { from: { pathname: '//evil.example/phish', search: '?next=1' } },
    });

    await user.type(await screen.findByLabelText('Email'), 'manager@penelope.local');
    await user.type(screen.getByLabelText('Password'), 'ManagerPass123!');
    await user.click(screen.getByRole('button', { name: 'Sign in' }));

    await waitFor(() => {
      expect(screen.getByRole('heading', { name: 'Overview Home' })).toBeInTheDocument();
    });
  });
});
