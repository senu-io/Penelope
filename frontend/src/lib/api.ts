import type {
  AuthMeResponse,
  DashboardSummaryResponse,
  ErrorEnvelope,
  ProductResponse,
  UserResponse,
} from './types';

const API_BASE_URL = ((import.meta.env.VITE_API_BASE_URL as string | undefined) ?? '').replace(
  /\/+$/,
  '',
);

export class ApiError extends Error {
  status: number;
  code: string;
  details?: unknown;
  retryAfterSecs?: number;

  constructor(
    status: number,
    code: string,
    message: string,
    details?: unknown,
    retryAfterSecs?: number,
  ) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
    this.details = details;
    this.retryAfterSecs = retryAfterSecs;
  }
}

export async function apiRequest<T>(path: string, init?: RequestInit): Promise<T> {
  const headers = new Headers(init?.headers);
  if (!headers.has('Accept')) {
    headers.set('Accept', 'application/json');
  }
  if (typeof init?.body === 'string' && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }

  let res: Response;
  try {
    res = await fetch(`${API_BASE_URL}${path}`, {
      ...init,
      headers,
      credentials: 'include',
    });
  } catch {
    throw new ApiError(
      0,
      'NETWORK_ERROR',
      'Unable to reach the server. Check your connection and try again.',
    );
  }

  if (!res.ok) {
    const retryHeader = res.headers.get('Retry-After');
    const parsedRetry = retryHeader ? Number.parseInt(retryHeader, 10) : NaN;
    const retryAfterSecs = Number.isFinite(parsedRetry) && parsedRetry > 0 ? parsedRetry : undefined;

    let code = 'REQUEST_FAILED';
    let message = 'The request could not be completed. Try again.';
    let details: unknown;

    try {
      const body = (await res.json()) as Partial<ErrorEnvelope>;
      if (body?.error?.code) {
        code = body.error.code;
      }
      if (body?.error?.message) {
        message = body.error.message;
      }
      details = body?.error?.details;
    } catch {
      // non-json error body falls back to generic message
    }

    throw new ApiError(res.status, code, message, details, retryAfterSecs);
  }

  if (res.status === 204) {
    return undefined as T;
  }

  const text = await res.text();
  if (!text) {
    return undefined as T;
  }

  return JSON.parse(text) as T;
}

export const authApi = {
  me: () => apiRequest<AuthMeResponse>('/api/v1/auth/me'),
  login: (email: string, password: string) =>
    apiRequest<UserResponse>('/api/v1/auth/login', {
      method: 'POST',
      body: JSON.stringify({ email, password }),
    }),
  logout: () =>
    apiRequest<void>('/api/v1/auth/logout', {
      method: 'POST',
    }),
};

export const catalogApi = {
  lookupProduct: (code: string) =>
    apiRequest<ProductResponse>(`/api/v1/products/lookup?code=${encodeURIComponent(code.trim())}`),
};

export const dashboardApi = {
  summary: () => apiRequest<DashboardSummaryResponse>('/api/v1/dashboard/summary'),
};
