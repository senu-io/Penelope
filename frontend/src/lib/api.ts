import type {
  ApiKeyResponse,
  ApiKeysListResponse,
  AuditLogPage,
  AuditLogsQuery,
  AuthMeResponse,
  CategoriesListResponse,
  CategoryResponse,
  CreateApiKeyRequest,
  CreateApiKeyResponse,
  CreateCategoryRequest,
  CreateProductRequest,
  CreateUserRequest,
  DashboardSummaryResponse,
  DataIoExportTarget,
  DataIoFormat,
  ErrorEnvelope,
  ImportProductsResponse,
  LedgerListPage,
  LedgerListQuery,
  ProductListPage,
  ProductListQuery,
  ProductResponse,
  StockAdjustmentRequest,
  StockAdjustmentResponse,
  UpdateCategoryRequest,
  UpdateProductRequest,
  UpdateUserRequest,
  UserResponse,
  UsersListResponse,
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

function buildQueryString(
  params: Record<string, string | number | boolean | undefined | null>,
): string {
  const qs = new URLSearchParams();
  for (const [key, val] of Object.entries(params)) {
    if (val === undefined || val === null || val === '') {
      continue;
    }
    qs.set(key, String(val));
  }
  const encoded = qs.toString();
  return encoded ? `?${encoded}` : '';
}

async function parseErrorResponse(res: Response): Promise<ApiError> {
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

  return new ApiError(res.status, code, message, details, retryAfterSecs);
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
    throw await parseErrorResponse(res);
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

function parseFilename(disposition: string | null, fallback: string): string {
  if (!disposition) {
    return fallback;
  }
  const match = /filename="([^"]+)"/i.exec(disposition);
  if (match && match[1]) {
    return match[1];
  }
  return fallback;
}

export async function apiDownload(
  path: string,
  fallbackFilename: string,
): Promise<{ blob: Blob; filename: string; contentType: string }> {
  let res: Response;
  try {
    res = await fetch(`${API_BASE_URL}${path}`, {
      method: 'GET',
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
    throw await parseErrorResponse(res);
  }

  const blob = await res.blob();
  const contentType = res.headers.get('Content-Type') ?? 'application/octet-stream';
  const filename = parseFilename(res.headers.get('Content-Disposition'), fallbackFilename);
  return { blob, filename, contentType };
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
  listCategories: () => apiRequest<CategoriesListResponse>('/api/v1/categories'),
  createCategory: (payload: CreateCategoryRequest) =>
    apiRequest<CategoryResponse>('/api/v1/categories', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  updateCategory: (id: string, payload: UpdateCategoryRequest) =>
    apiRequest<CategoryResponse>(`/api/v1/categories/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body: JSON.stringify(payload),
    }),
  listProducts: (query: ProductListQuery = {}) =>
    apiRequest<ProductListPage>(
      `/api/v1/products${buildQueryString({
        search: query.search,
        category_id: query.category_id,
        low_stock_only: query.low_stock_only ? true : undefined,
        include_archived: query.include_archived ? true : undefined,
        sort_by: query.sort_by,
        sort_dir: query.sort_dir,
        limit: query.limit,
        offset: query.offset,
      })}`,
    ),
  getProduct: (id: string) =>
    apiRequest<ProductResponse>(`/api/v1/products/${encodeURIComponent(id)}`),
  lookupProduct: (code: string) =>
    apiRequest<ProductResponse>(`/api/v1/products/lookup?code=${encodeURIComponent(code.trim())}`),
  createProduct: (payload: CreateProductRequest) =>
    apiRequest<ProductResponse>('/api/v1/products', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  updateProduct: (id: string, payload: UpdateProductRequest) =>
    apiRequest<ProductResponse>(`/api/v1/products/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body: JSON.stringify(payload),
    }),
};

export const ledgerApi = {
  listLedger: (query: LedgerListQuery = {}) =>
    apiRequest<LedgerListPage>(
      `/api/v1/inventory/ledger${buildQueryString({
        product_id: query.product_id,
        sku: query.sku,
        movement_type: query.movement_type,
        actor_user_id: query.actor_user_id,
        actor_api_key_id: query.actor_api_key_id,
        from: query.from,
        to: query.to,
        limit: query.limit,
        offset: query.offset,
      })}`,
    ),
  recordAdjustment: (payload: StockAdjustmentRequest, idempotencyKey: string) =>
    apiRequest<StockAdjustmentResponse>('/api/v1/inventory/adjustments', {
      method: 'POST',
      headers: {
        'Idempotency-Key': idempotencyKey,
      },
      body: JSON.stringify(payload),
    }),
};

export const dashboardApi = {
  summary: () => apiRequest<DashboardSummaryResponse>('/api/v1/dashboard/summary'),
};

export const dataIoApi = {
  importProducts: (format: DataIoFormat, dryRun: boolean, rawBody: string) =>
    apiRequest<ImportProductsResponse>(
      `/api/v1/data-io/import/products${buildQueryString({ format, dry_run: dryRun })}`,
      {
        method: 'POST',
        headers: {
          'Content-Type': format === 'csv' ? 'text/csv; charset=utf-8' : 'application/json',
        },
        body: rawBody,
      },
    ),
  exportData: (target: DataIoExportTarget, format: DataIoFormat, includeArchived = false) =>
    apiDownload(
      `/api/v1/data-io/export/${encodeURIComponent(target)}${buildQueryString({
        format,
        include_archived: target === 'products' && includeArchived ? true : undefined,
      })}`,
      `penelope_${target}.${format}`,
    ),
};

export const auditApi = {
  listLogs: (query: AuditLogsQuery = {}) =>
    apiRequest<AuditLogPage>(
      `/api/v1/audit-logs${buildQueryString({
        entity_type: query.entity_type,
        entity_id: query.entity_id,
        action: query.action,
        actor_user_id: query.actor_user_id,
        actor_api_key_id: query.actor_api_key_id,
        from: query.from,
        to: query.to,
        limit: query.limit,
        offset: query.offset,
      })}`,
    ),
};

export const adminApi = {
  listUsers: () => apiRequest<UsersListResponse>('/api/v1/admin/users'),
  createUser: (payload: CreateUserRequest) =>
    apiRequest<UserResponse>('/api/v1/admin/users', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  updateUser: (id: string, payload: UpdateUserRequest) =>
    apiRequest<UserResponse>(`/api/v1/admin/users/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body: JSON.stringify(payload),
    }),
  listApiKeys: () => apiRequest<ApiKeysListResponse>('/api/v1/admin/api-keys'),
  createApiKey: (payload: CreateApiKeyRequest) =>
    apiRequest<CreateApiKeyResponse>('/api/v1/admin/api-keys', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  revokeApiKey: (id: string) =>
    apiRequest<ApiKeyResponse>(`/api/v1/admin/api-keys/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    }),
};
