export type Role = 'admin' | 'manager' | 'operator';
export type ApiKeyScope = 'manager' | 'operator' | 'readonly';
export type BaseUnit = 'ea' | 'box' | 'pallet' | 'kg' | 'l' | 'm';
export type MovementType = 'initial' | 'receive' | 'dispatch' | 'cycle_count' | 'damage';

export interface UserResponse {
  id: string;
  email: string;
  full_name: string;
  role: Role;
  is_active: boolean;
  last_login_at: string | null;
  created_at: string;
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

export interface ErrorDetail {
  code: string;
  message: string;
  details?: unknown;
}

export interface ErrorEnvelope {
  error: ErrorDetail;
}
