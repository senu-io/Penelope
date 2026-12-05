export type Role = 'admin' | 'manager' | 'operator';
export type ApiKeyScope = 'manager' | 'operator' | 'readonly';
export type BaseUnit = 'ea' | 'box' | 'pallet' | 'kg' | 'l' | 'm';
export type MovementType = 'initial' | 'receive' | 'dispatch' | 'cycle_count' | 'damage';
export type ProductSortBy =
  | 'sku'
  | 'name'
  | 'quantity_on_hand'
  | 'unit_price_eur'
  | 'line_valuation_eur'
  | 'updated_at'
  | 'created_at';
export type SortDir = 'asc' | 'desc';
export type DataIoFormat = 'csv' | 'json';
export type DataIoExportTarget = 'products' | 'ledger' | 'audit';
export type AuditEntityType =
  | 'auth'
  | 'user'
  | 'api_key'
  | 'category'
  | 'product'
  | 'stock_ledger'
  | 'data_io'
  | 'system';

export interface UserResponse {
  id: string;
  email: string;
  full_name: string;
  role: Role;
  is_active: boolean;
  last_login_at: string | null;
  created_at: string;
}

export interface UsersListResponse {
  items: UserResponse[];
  total: number;
}

export interface CreateUserRequest {
  email: string;
  full_name: string;
  password: string;
  role: Role;
}

export interface UpdateUserRequest {
  full_name?: string;
  role?: Role;
  is_active?: boolean;
  password?: string;
}

export interface ApiKeyResponse {
  id: string;
  name: string;
  key_prefix: string;
  role_scope: ApiKeyScope;
  created_by: string;
  last_used_at: string | null;
  expires_at: string | null;
  revoked_at: string | null;
  created_at: string;
}

export interface ApiKeysListResponse {
  items: ApiKeyResponse[];
  total: number;
}

export interface CreateApiKeyRequest {
  name: string;
  role_scope: ApiKeyScope;
  expires_at?: string | null;
}

export interface CreateApiKeyResponse {
  api_key: ApiKeyResponse;
  raw_key: string;
}

export interface MePermissions {
  is_admin: boolean;
  can_manage: boolean;
  can_operate: boolean;
  can_view_confidential_notes: boolean;
}

export interface AuthMeResponse {
  auth_type: 'session' | 'api_key';
  effective_role: string;
  permissions: MePermissions;
  user?: UserResponse;
  api_key?: ApiKeyResponse;
}

export interface CategorySummaryResponse {
  id: string;
  name: string;
  code: string;
  description: string;
  active_product_count: number;
  created_at: string;
}

export interface CategoriesListResponse {
  items: CategorySummaryResponse[];
  total: number;
}

export interface CategoryResponse {
  id: string;
  name: string;
  code: string;
  description: string;
  created_at: string;
}

export interface CreateCategoryRequest {
  name: string;
  code: string;
  description?: string;
}

export interface UpdateCategoryRequest {
  name?: string;
  code?: string;
  description?: string;
}

export interface ProductResponse {
  id: string;
  sku: string;
  barcode: string | null;
  name: string;
  description: string;
  category_id: string;
  base_unit: BaseUnit;
  allow_fractional: boolean;
  bin_location: string;
  quantity_on_hand: string;
  reorder_point: string;
  currency_code: 'EUR';
  total_cost_basis_eur: string;
  line_valuation_eur: string;
  unit_cost_eur: string;
  unit_price_eur: string;
  has_encrypted_notes: boolean;
  notes?: string;
  is_archived: boolean;
  updated_at: string;
  created_at: string;
}

export interface ProductListQuery {
  search?: string;
  category_id?: string;
  low_stock_only?: boolean;
  include_archived?: boolean;
  sort_by?: ProductSortBy;
  sort_dir?: SortDir;
  limit?: number;
  offset?: number;
}

export interface ProductListPage {
  items: ProductResponse[];
  total: number;
  limit: number;
  offset: number;
}

export interface CreateProductRequest {
  sku: string;
  barcode?: string | null;
  name: string;
  description?: string;
  category_id: string;
  base_unit: BaseUnit;
  allow_fractional?: boolean;
  bin_location: string;
  reorder_point?: string;
  unit_price_eur?: string;
  notes?: string | null;
  initial_quantity?: string;
  initial_unit_cost_eur?: string;
  initial_reference_code?: string;
  initial_reason?: string;
  idempotency_key?: string;
}

export interface UpdateProductRequest {
  sku?: string;
  barcode?: string | null;
  name?: string;
  description?: string;
  category_id?: string;
  bin_location?: string;
  reorder_point?: string;
  unit_price_eur?: string;
  notes?: string | null;
  is_archived?: boolean;
}

export interface StockLedgerResponse {
  id: string;
  idempotency_key: string;
  product_id: string;
  movement_type: MovementType;
  previous_qty: string;
  delta: string;
  new_qty: string;
  currency_code: 'EUR';
  total_cost_basis_eur_snapshot: string;
  unit_cost_eur_snapshot: string;
  reference_code: string | null;
  reason: string;
  actor_user_id: string | null;
  actor_api_key_id: string | null;
  created_at: string;
}

export interface StockAdjustmentRequest {
  product_id: string;
  movement_type: Exclude<MovementType, 'initial'>;
  delta: string;
  inbound_unit_cost_eur?: string;
  reference_code?: string;
  reason: string;
  idempotency_key?: string;
}

export interface StockAdjustmentResponse {
  ledger_entry: StockLedgerResponse;
  product: ProductResponse;
}

export interface LedgerEntryItem {
  id: string;
  idempotency_key: string;
  product_id: string;
  sku: string;
  product_name: string;
  base_unit: BaseUnit;
  movement_type: MovementType;
  previous_qty: string;
  delta: string;
  new_qty: string;
  currency_code: 'EUR';
  total_cost_basis_eur_snapshot: string;
  unit_cost_eur_snapshot: string;
  reference_code: string | null;
  reason: string;
  actor_user_id: string | null;
  actor_api_key_id: string | null;
  created_at: string;
}

export interface LedgerListQuery {
  product_id?: string;
  sku?: string;
  movement_type?: MovementType;
  actor_user_id?: string;
  actor_api_key_id?: string;
  from?: string;
  to?: string;
  limit?: number;
  offset?: number;
}

export interface LedgerListPage {
  items: LedgerEntryItem[];
  total: number;
  limit: number;
  offset: number;
}

export interface CategoryValuationItem {
  category_id: string;
  category_name: string;
  category_code: string;
  active_sku_count: number;
  valuation_eur: string;
}

export interface LowStockItem {
  product_id: string;
  sku: string;
  name: string;
  category_id: string;
  category_name: string;
  base_unit: BaseUnit;
  bin_location: string;
  quantity_on_hand: string;
  reorder_point: string;
  deficit: string;
  unit_cost_eur: string;
  line_valuation_eur: string;
}

export interface DashboardSummaryResponse {
  currency_code: 'EUR';
  total_inventory_value_eur: string;
  active_sku_count: number;
  low_stock_count: number;
  movements_7d_count: number;
  category_valuations: CategoryValuationItem[];
  low_stock_items: LowStockItem[];
  recent_movements: LedgerEntryItem[];
}

export interface ImportRowError {
  row: number;
  field: string;
  code: string;
  message: string;
}

export interface ImportProductsResponse {
  dry_run: boolean;
  format: DataIoFormat;
  valid_rows: number;
  created_count: number;
  initial_movements: number;
}

export interface AuditLogResponse {
  id: string;
  actor_user_id: string | null;
  actor_api_key_id: string | null;
  actor_label: string;
  action: string;
  entity_type: string;
  entity_id: string | null;
  ip_address: string;
  details: Record<string, unknown>;
  created_at: string;
}

export interface AuditLogsQuery {
  entity_type?: string;
  entity_id?: string;
  action?: string;
  actor_user_id?: string;
  actor_api_key_id?: string;
  from?: string;
  to?: string;
  limit?: number;
  offset?: number;
}

export interface AuditLogPage {
  items: AuditLogResponse[];
  total: number;
  limit: number;
  offset: number;
}

export interface ErrorDetail {
  code: string;
  message: string;
  details?: unknown;
}

export interface ErrorEnvelope {
  error: ErrorDetail;
}
