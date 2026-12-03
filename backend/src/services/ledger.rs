use crate::config::KeyRing;
use crate::error::AppError;
use crate::guards::ActorContext;
use crate::models::{
    validate_movement_delta, validate_unit_cost_eur, BaseUnit, CurrencyCode, MovementType,
    ProductRecord, ProductResponse, StockLedgerRecord, StockLedgerResponse,
};
use crate::services::catalog::{product_record_to_response, PRODUCT_SELECT_COLUMNS};
use chrono::{DateTime, Utc};
use rust_decimal::Decimal;
use serde::{Deserialize, Serialize};
use sqlx::{PgPool, Postgres, QueryBuilder};
use std::str::FromStr;
use uuid::Uuid;

pub const DEFAULT_LEDGER_LIMIT: i64 = 50;
pub const MAX_LEDGER_LIMIT: i64 = 200;
pub const DASHBOARD_LOW_STOCK_LIMIT: i64 = 25;
pub const DASHBOARD_RECENT_MOVEMENTS_LIMIT: i64 = 10;

const LEDGER_JOIN_SELECT: &str = r#"
    l.id,
    l.idempotency_key,
    l.product_id,
    p.sku,
    p.name AS product_name,
    p.base_unit,
    l.movement_type,
    l.previous_qty,
    l.delta,
    l.new_qty,
    l.currency_code,
    l.total_cost_basis_eur_snapshot,
    l.unit_cost_eur_snapshot,
    l.reference_code,
    l.reason,
    l.actor_user_id,
    l.actor_api_key_id,
    l.created_at
"#;

#[derive(Debug, Deserialize)]
pub struct StockAdjustmentRequest {
    pub product_id: Uuid,
    pub movement_type: String,
    pub delta: Decimal,
    pub inbound_unit_cost_eur: Option<Decimal>,
    pub reference_code: Option<String>,
    pub reason: String,
    pub idempotency_key: Option<Uuid>,
}

#[derive(Debug, Clone, Serialize)]
pub struct StockAdjustmentResponse {
    pub ledger_entry: StockLedgerResponse,
    pub product: ProductResponse,
}

#[derive(Debug, Clone, Default)]
pub struct LedgerListFilter {
    pub product_id: Option<Uuid>,
    pub sku: Option<String>,
    pub movement_type: Option<String>,
    pub actor_user_id: Option<Uuid>,
    pub actor_api_key_id: Option<Uuid>,
    pub from: Option<DateTime<Utc>>,
    pub to: Option<DateTime<Utc>>,
    pub limit: Option<i64>,
    pub offset: Option<i64>,
}

#[derive(Debug, Clone, sqlx::FromRow)]
struct LedgerEntryRow {
    id: Uuid,
    idempotency_key: Uuid,
    product_id: Uuid,
    sku: String,
    product_name: String,
    base_unit: String,
    movement_type: String,
    previous_qty: Decimal,
    delta: Decimal,
    new_qty: Decimal,
    currency_code: String,
    total_cost_basis_eur_snapshot: Decimal,
    unit_cost_eur_snapshot: Decimal,
    reference_code: Option<String>,
    reason: String,
    actor_user_id: Option<Uuid>,
    actor_api_key_id: Option<Uuid>,
    created_at: DateTime<Utc>,
}

#[derive(Debug, Clone, Serialize)]
pub struct LedgerEntryItem {
    pub id: Uuid,
    pub idempotency_key: Uuid,
    pub product_id: Uuid,
    pub sku: String,
    pub product_name: String,
    pub base_unit: BaseUnit,
    pub movement_type: MovementType,
    #[serde(with = "rust_decimal::serde::str")]
    pub previous_qty: Decimal,
    #[serde(with = "rust_decimal::serde::str")]
    pub delta: Decimal,
    #[serde(with = "rust_decimal::serde::str")]
    pub new_qty: Decimal,
    pub currency_code: CurrencyCode,
    #[serde(with = "rust_decimal::serde::str")]
    pub total_cost_basis_eur_snapshot: Decimal,
    #[serde(with = "rust_decimal::serde::str")]
    pub unit_cost_eur_snapshot: Decimal,
    pub reference_code: Option<String>,
    pub reason: String,
    pub actor_user_id: Option<Uuid>,
    pub actor_api_key_id: Option<Uuid>,
    pub created_at: DateTime<Utc>,
}

impl TryFrom<LedgerEntryRow> for LedgerEntryItem {
    type Error = AppError;

    fn try_from(row: LedgerEntryRow) -> Result<Self, Self::Error> {
        let base_unit = BaseUnit::from_str(&row.base_unit).map_err(|_| {
            AppError::internal(format!("unexpected base_unit in db: {}", row.base_unit))
        })?;
        let movement_type = MovementType::from_str(&row.movement_type).map_err(|_| {
            AppError::internal(format!(
                "unexpected movement_type in db: {}",
                row.movement_type
            ))
        })?;
        let currency_code = CurrencyCode::from_str(&row.currency_code).map_err(|_| {
            AppError::internal(format!(
                "unexpected currency_code in db: {}",
                row.currency_code
            ))
        })?;

        Ok(Self {
            id: row.id,
            idempotency_key: row.idempotency_key,
            product_id: row.product_id,
            sku: row.sku,
            product_name: row.product_name,
            base_unit,
            movement_type,
            previous_qty: row.previous_qty,
            delta: row.delta,
            new_qty: row.new_qty,
            currency_code,
            total_cost_basis_eur_snapshot: row.total_cost_basis_eur_snapshot,
            unit_cost_eur_snapshot: row.unit_cost_eur_snapshot,
            reference_code: row.reference_code,
            reason: row.reason,
            actor_user_id: row.actor_user_id,
            actor_api_key_id: row.actor_api_key_id,
            created_at: row.created_at,
        })
    }
}

#[derive(Debug, Clone, Serialize)]
pub struct LedgerListPage {
    pub items: Vec<LedgerEntryItem>,
    pub total: i64,
    pub limit: i64,
    pub offset: i64,
}

#[derive(Debug, Clone, sqlx::FromRow, Serialize)]
pub struct CategoryValuationItem {
    pub category_id: Uuid,
    pub category_name: String,
    pub category_code: String,
    pub active_sku_count: i64,
    #[serde(with = "rust_decimal::serde::str")]
    pub valuation_eur: Decimal,
}

#[derive(Debug, Clone, sqlx::FromRow)]
struct LowStockRow {
    product_id: Uuid,
    sku: String,
    name: String,
    category_id: Uuid,
    category_name: String,
    base_unit: String,
    bin_location: String,
    quantity_on_hand: Decimal,
    reorder_point: Decimal,
    deficit: Decimal,
    unit_cost_eur: Decimal,
    line_valuation_eur: Decimal,
}

#[derive(Debug, Clone, Serialize)]
pub struct LowStockItem {
    pub product_id: Uuid,
    pub sku: String,
    pub name: String,
    pub category_id: Uuid,
    pub category_name: String,
    pub base_unit: BaseUnit,
    pub bin_location: String,
    #[serde(with = "rust_decimal::serde::str")]
    pub quantity_on_hand: Decimal,
    #[serde(with = "rust_decimal::serde::str")]
    pub reorder_point: Decimal,
    #[serde(with = "rust_decimal::serde::str")]
    pub deficit: Decimal,
    #[serde(with = "rust_decimal::serde::str")]
    pub unit_cost_eur: Decimal,
    #[serde(with = "rust_decimal::serde::str")]
    pub line_valuation_eur: Decimal,
}

impl TryFrom<LowStockRow> for LowStockItem {
    type Error = AppError;

    fn try_from(row: LowStockRow) -> Result<Self, Self::Error> {
        let base_unit = BaseUnit::from_str(&row.base_unit).map_err(|_| {
            AppError::internal(format!("unexpected base_unit in db: {}", row.base_unit))
        })?;
        Ok(Self {
            product_id: row.product_id,
            sku: row.sku,
            name: row.name,
            category_id: row.category_id,
            category_name: row.category_name,
            base_unit,
            bin_location: row.bin_location,
            quantity_on_hand: row.quantity_on_hand,
            reorder_point: row.reorder_point,
            deficit: row.deficit,
            unit_cost_eur: row.unit_cost_eur,
            line_valuation_eur: row.line_valuation_eur,
        })
    }
}

#[derive(Debug, Clone, Serialize)]
pub struct DashboardSummaryResponse {
    pub currency_code: CurrencyCode,
    #[serde(with = "rust_decimal::serde::str")]
    pub total_inventory_value_eur: Decimal,
    pub active_sku_count: i64,
    pub low_stock_count: i64,
    pub movements_7d_count: i64,
    pub category_valuations: Vec<CategoryValuationItem>,
    pub low_stock_items: Vec<LowStockItem>,
    pub recent_movements: Vec<LedgerEntryItem>,
}

#[derive(sqlx::FromRow)]
struct ProductAdjustmentMeta {
    allow_fractional: bool,
    is_archived: bool,
}

#[derive(sqlx::FromRow)]
struct DashboardKpiRow {
    total_inventory_value_eur: Decimal,
    active_sku_count: i64,
    low_stock_count: i64,
}

fn has_disallowed_multiline_control(s: &str) -> bool {
    s.chars()
        .any(|c| c.is_control() && !matches!(c, '\n' | '\r' | '\t'))
}

pub fn validate_movement_reason(raw: &str) -> Result<String, AppError> {
    let trimmed = raw.trim();
    let len = trimmed.chars().count();
    if len == 0 || len > 500 || has_disallowed_multiline_control(trimmed) {
        return Err(AppError::validation(
            "INVALID_REASON",
            "Movement reason must be between 1 and 500 characters.",
        ));
    }
    Ok(trimmed.to_string())
}

pub fn validate_reference_code(raw: Option<&str>) -> Result<Option<String>, AppError> {
    let Some(val) = raw else {
        return Ok(None);
    };
    let trimmed = val.trim();
    if trimmed.is_empty() {
        return Ok(None);
    }
    if trimmed.chars().count() > 64 || trimmed.chars().any(char::is_control) {
        return Err(AppError::validation(
            "INVALID_REFERENCE_CODE",
            "Reference code cannot exceed 64 characters or contain control characters.",
        ));
    }
    Ok(Some(trimmed.to_string()))
}

pub fn resolve_idempotency_key(
    header_raw: Option<&str>,
    body_key: Option<Uuid>,
) -> Result<Uuid, AppError> {
    let header_key = match header_raw {
        Some(raw) => {
            let trimmed = raw.trim();
            if trimmed.is_empty() {
                return Err(AppError::validation(
                    "INVALID_IDEMPOTENCY_KEY",
                    "Idempotency-Key header must be a valid UUID.",
                ));
            }
            let parsed = Uuid::parse_str(trimmed).map_err(|_| {
                AppError::validation(
                    "INVALID_IDEMPOTENCY_KEY",
                    "Idempotency-Key header must be a valid UUID.",
                )
            })?;
            Some(parsed)
        }
        None => None,
    };

    match (header_key, body_key) {
        (Some(h), Some(b)) if h == b => Ok(h),
        (Some(_), Some(_)) => Err(AppError::validation(
            "IDEMPOTENCY_KEY_MISMATCH",
            "Idempotency-Key header does not match body idempotency_key.",
        )),
        (Some(h), None) => Ok(h),
        (None, Some(b)) => Ok(b),
        (None, None) => Err(AppError::validation(
            "IDEMPOTENCY_KEY_REQUIRED",
            "An idempotency key is required via Idempotency-Key header or request body.",
        )),
    }
}

struct NormalizedLedgerFilter {
    product_id: Option<Uuid>,
    sku: Option<String>,
    movement_type: Option<MovementType>,
    actor_user_id: Option<Uuid>,
    actor_api_key_id: Option<Uuid>,
    from: Option<DateTime<Utc>>,
    to: Option<DateTime<Utc>>,
    limit: i64,
    offset: i64,
}

fn validate_and_normalize_ledger_filter(
    filter: &LedgerListFilter,
) -> Result<NormalizedLedgerFilter, AppError> {
    let limit = match filter.limit {
        Some(n) if n <= 0 => {
            return Err(AppError::validation(
                "INVALID_LIMIT",
                "limit must be at least 1.",
            ));
        }
        Some(n) => n.min(MAX_LEDGER_LIMIT),
        None => DEFAULT_LEDGER_LIMIT,
    };

    let offset = match filter.offset {
        Some(n) if n < 0 => {
            return Err(AppError::validation(
                "INVALID_OFFSET",
                "offset cannot be negative.",
            ));
        }
        Some(n) => n,
        None => 0,
    };

    if let (Some(from), Some(to)) = (filter.from, filter.to) {
        if from > to {
            return Err(AppError::validation(
                "INVALID_DATE_RANGE",
                "'from' timestamp cannot be later than 'to' timestamp.",
            ));
        }
    }

    let sku = match filter.sku.as_deref().map(str::trim) {
        Some(raw) if !raw.is_empty() => {
            if raw.chars().count() > 64 || raw.chars().any(char::is_control) {
                return Err(AppError::validation(
                    "INVALID_SKU",
                    "SKU filter cannot exceed 64 characters or contain control characters.",
                ));
            }
            Some(raw.to_ascii_uppercase())
        }
        _ => None,
    };

    let movement_type = match filter.movement_type.as_deref().map(str::trim) {
        Some(raw) if !raw.is_empty() => Some(MovementType::from_str(raw)?),
        _ => None,
    };

    Ok(NormalizedLedgerFilter {
        product_id: filter.product_id,
        sku,
        movement_type,
        actor_user_id: filter.actor_user_id,
        actor_api_key_id: filter.actor_api_key_id,
        from: filter.from,
        to: filter.to,
        limit,
        offset,
    })
}

fn apply_ledger_where_clauses<'a>(
    qb: &mut QueryBuilder<'a, Postgres>,
    filter: &'a NormalizedLedgerFilter,
) {
    qb.push(" WHERE 1=1");

    if let Some(pid) = filter.product_id {
        qb.push(" AND l.product_id = ");
        qb.push_bind(pid);
    }
    if let Some(ref sku) = filter.sku {
        qb.push(" AND p.sku = ");
        qb.push_bind(sku);
    }
    if let Some(mt) = filter.movement_type {
        qb.push(" AND l.movement_type = ");
        qb.push_bind(mt.as_str());
    }
    if let Some(uid) = filter.actor_user_id {
        qb.push(" AND l.actor_user_id = ");
        qb.push_bind(uid);
    }
    if let Some(kid) = filter.actor_api_key_id {
        qb.push(" AND l.actor_api_key_id = ");
        qb.push_bind(kid);
    }
    if let Some(from) = filter.from {
        qb.push(" AND l.created_at >= ");
        qb.push_bind(from);
    }
    if let Some(to) = filter.to {
        qb.push(" AND l.created_at <= ");
        qb.push_bind(to);
    }
}

pub struct LedgerService;

impl LedgerService {
    pub async fn record_adjustment(
        pool: &PgPool,
        keyring: &KeyRing,
        actor: &ActorContext,
        idempotency_key: Uuid,
        req: StockAdjustmentRequest,
    ) -> Result<StockAdjustmentResponse, AppError> {
        let movement_type = MovementType::from_str(&req.movement_type)?;
        if matches!(movement_type, MovementType::Initial) {
            return Err(AppError::validation(
                "INVALID_MOVEMENT_TYPE",
                "Adjustment movement_type must be one of: receive, dispatch, cycle_count, damage.",
            ));
        }

        let reason = validate_movement_reason(&req.reason)?;
        let reference_code = validate_reference_code(req.reference_code.as_deref())?;
        let inbound_cost = req
            .inbound_unit_cost_eur
            .map(validate_unit_cost_eur)
            .transpose()?;

        let mut tx = pool.begin().await?;

        // read product flags without FOR UPDATE so record_stock_movement keeps advisory_lock -> product lock order
        let meta = sqlx::query_as::<_, ProductAdjustmentMeta>(
            "SELECT allow_fractional, is_archived FROM public.products WHERE id = $1",
        )
        .bind(req.product_id)
        .fetch_optional(&mut *tx)
        .await?
        .ok_or_else(|| AppError::not_found("PRODUCT_NOT_FOUND", "Product not found."))?;

        let delta = validate_movement_delta(req.delta, meta.allow_fractional)?;

        let existing_id: Option<Uuid> =
            sqlx::query_scalar("SELECT id FROM public.stock_ledger WHERE idempotency_key = $1")
                .bind(idempotency_key)
                .fetch_optional(&mut *tx)
                .await?;

        if existing_id.is_none() && meta.is_archived {
            tx.rollback().await?;
            return Err(AppError::conflict(
                "PRODUCT_ARCHIVED",
                "Archived products cannot receive stock adjustments.",
            ));
        }

        let ledger_record = sqlx::query_as::<_, StockLedgerRecord>(
            r#"
            SELECT
                id,
                idempotency_key,
                request_hash,
                product_id,
                movement_type,
                previous_qty,
                delta,
                new_qty,
                currency_code,
                total_cost_basis_eur_snapshot,
                unit_cost_eur_snapshot,
                reference_code,
                reason,
                actor_user_id,
                actor_api_key_id,
                created_at
            FROM public.record_stock_movement($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)
            "#,
        )
        .bind(idempotency_key)
        .bind(req.product_id)
        .bind(movement_type.as_str())
        .bind(delta)
        .bind(inbound_cost)
        .bind(&reference_code)
        .bind(&reason)
        .bind(actor.audit_user_id())
        .bind(actor.audit_api_key_id())
        .bind(actor.actor_label())
        .bind(&actor.ip_address)
        .fetch_one(&mut *tx)
        .await?;

        let refresh_sql =
            format!("SELECT {PRODUCT_SELECT_COLUMNS} FROM public.products WHERE id = $1");
        let product_record = sqlx::query_as::<_, ProductRecord>(&refresh_sql)
            .bind(req.product_id)
            .fetch_one(&mut *tx)
            .await?;

        // guard against a concurrent archive race on a newly inserted movement
        if existing_id.is_none() && product_record.is_archived {
            tx.rollback().await?;
            return Err(AppError::conflict(
                "PRODUCT_ARCHIVED",
                "Archived products cannot receive stock adjustments.",
            ));
        }

        tx.commit().await?;

        let ledger_entry = StockLedgerResponse::try_from(ledger_record)?;
        let product = product_record_to_response(
            keyring,
            product_record,
            actor.can_view_confidential_notes(),
        )?;

        Ok(StockAdjustmentResponse {
            ledger_entry,
            product,
        })
    }

    pub async fn list_ledger(
        pool: &PgPool,
        filter: &LedgerListFilter,
    ) -> Result<LedgerListPage, AppError> {
        let norm = validate_and_normalize_ledger_filter(filter)?;

        let mut count_qb = QueryBuilder::<Postgres>::new(
            "SELECT COUNT(*) FROM public.stock_ledger l JOIN public.products p ON p.id = l.product_id",
        );
        apply_ledger_where_clauses(&mut count_qb, &norm);
        let total: i64 = count_qb.build_query_scalar().fetch_one(pool).await?;

        let mut data_qb = QueryBuilder::<Postgres>::new(format!(
            "SELECT {LEDGER_JOIN_SELECT} FROM public.stock_ledger l JOIN public.products p ON p.id = l.product_id"
        ));
        apply_ledger_where_clauses(&mut data_qb, &norm);
        data_qb.push(" ORDER BY l.created_at DESC, l.id DESC LIMIT ");
        data_qb.push_bind(norm.limit);
        data_qb.push(" OFFSET ");
        data_qb.push_bind(norm.offset);

        let rows: Vec<LedgerEntryRow> = data_qb.build_query_as().fetch_all(pool).await?;
        let items = rows
            .into_iter()
            .map(LedgerEntryItem::try_from)
            .collect::<Result<Vec<_>, _>>()?;

        Ok(LedgerListPage {
            items,
            total,
            limit: norm.limit,
            offset: norm.offset,
        })
    }

    pub async fn dashboard_summary(pool: &PgPool) -> Result<DashboardSummaryResponse, AppError> {
        let mut tx = pool.begin().await?;
        sqlx::query("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY")
            .execute(&mut *tx)
            .await?;

        let kpis = sqlx::query_as::<_, DashboardKpiRow>(
            r#"
            SELECT
                COALESCE(SUM(pg_catalog.round(total_cost_basis_eur, 2)), 0.00::numeric(22, 2)) AS total_inventory_value_eur,
                COUNT(*) AS active_sku_count,
                COUNT(*) FILTER (WHERE quantity_on_hand <= reorder_point) AS low_stock_count
            FROM public.products
            WHERE is_archived = FALSE
            "#,
        )
        .fetch_one(&mut *tx)
        .await?;

        let movements_7d_count: i64 = sqlx::query_scalar(
            r#"
            SELECT COUNT(*)
            FROM public.stock_ledger
            WHERE created_at >= pg_catalog.now() - INTERVAL '7 days'
            "#,
        )
        .fetch_one(&mut *tx)
        .await?;

        let category_valuations = sqlx::query_as::<_, CategoryValuationItem>(
            r#"
            SELECT
                c.id AS category_id,
                c.name AS category_name,
                c.code AS category_code,
                COUNT(p.id) FILTER (WHERE p.is_archived = FALSE) AS active_sku_count,
                COALESCE(
                    SUM(pg_catalog.round(p.total_cost_basis_eur, 2)) FILTER (WHERE p.is_archived = FALSE),
                    0.00::numeric(22, 2)
                ) AS valuation_eur
            FROM public.categories c
            LEFT JOIN public.products p ON p.category_id = c.id
            GROUP BY c.id, c.name, c.code
            ORDER BY valuation_eur DESC, c.name ASC, c.id ASC
            "#,
        )
        .fetch_all(&mut *tx)
        .await?;

        let low_stock_rows = sqlx::query_as::<_, LowStockRow>(
            r#"
            SELECT
                p.id AS product_id,
                p.sku,
                p.name,
                p.category_id,
                c.name AS category_name,
                p.base_unit,
                p.bin_location,
                p.quantity_on_hand,
                p.reorder_point,
                (p.reorder_point - p.quantity_on_hand) AS deficit,
                p.unit_cost_eur,
                pg_catalog.round(p.total_cost_basis_eur, 2) AS line_valuation_eur
            FROM public.products p
            JOIN public.categories c ON c.id = p.category_id
            WHERE p.is_archived = FALSE
              AND p.quantity_on_hand <= p.reorder_point
            ORDER BY (p.reorder_point - p.quantity_on_hand) DESC, p.sku ASC, p.id ASC
            LIMIT $1
            "#,
        )
        .bind(DASHBOARD_LOW_STOCK_LIMIT)
        .fetch_all(&mut *tx)
        .await?;

        let recent_sql = format!(
            "SELECT {LEDGER_JOIN_SELECT} \
             FROM public.stock_ledger l \
             JOIN public.products p ON p.id = l.product_id \
             ORDER BY l.created_at DESC, l.id DESC \
             LIMIT $1"
        );
        let recent_rows = sqlx::query_as::<_, LedgerEntryRow>(&recent_sql)
            .bind(DASHBOARD_RECENT_MOVEMENTS_LIMIT)
            .fetch_all(&mut *tx)
            .await?;

        tx.commit().await?;

        let low_stock_items = low_stock_rows
            .into_iter()
            .map(LowStockItem::try_from)
            .collect::<Result<Vec<_>, _>>()?;
        let recent_movements = recent_rows
            .into_iter()
            .map(LedgerEntryItem::try_from)
            .collect::<Result<Vec<_>, _>>()?;

        Ok(DashboardSummaryResponse {
            currency_code: CurrencyCode::Eur,
            total_inventory_value_eur: kpis.total_inventory_value_eur,
            active_sku_count: kpis.active_sku_count,
            low_stock_count: kpis.low_stock_count,
            movements_7d_count,
            category_valuations,
            low_stock_items,
            recent_movements,
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use chrono::Duration;

    #[test]
    fn resolves_idempotency_key_from_header_and_body() {
        let k1 = Uuid::new_v4();
        let k2 = Uuid::new_v4();
        let k1_str = k1.to_string();

        assert_eq!(resolve_idempotency_key(Some(&k1_str), None).unwrap(), k1);
        assert_eq!(resolve_idempotency_key(None, Some(k1)).unwrap(), k1);
        assert_eq!(
            resolve_idempotency_key(Some(&format!("  {k1_str}  ")), Some(k1)).unwrap(),
            k1
        );

        let (_, mismatch_code, _, _) = resolve_idempotency_key(Some(&k1_str), Some(k2))
            .unwrap_err()
            .to_error_payload();
        assert_eq!(mismatch_code, "IDEMPOTENCY_KEY_MISMATCH");

        let (_, missing_code, _, _) = resolve_idempotency_key(None, None)
            .unwrap_err()
            .to_error_payload();
        assert_eq!(missing_code, "IDEMPOTENCY_KEY_REQUIRED");

        let (_, blank_code, _, _) = resolve_idempotency_key(Some("   "), Some(k1))
            .unwrap_err()
            .to_error_payload();
        assert_eq!(blank_code, "INVALID_IDEMPOTENCY_KEY");

        let (_, invalid_code, _, _) = resolve_idempotency_key(Some("not-a-uuid"), None)
            .unwrap_err()
            .to_error_payload();
        assert_eq!(invalid_code, "INVALID_IDEMPOTENCY_KEY");
    }

    #[test]
    fn validates_movement_reason_and_reference_code() {
        assert_eq!(
            validate_movement_reason("  Inbound PO delivery  ").unwrap(),
            "Inbound PO delivery"
        );
        assert!(validate_movement_reason("   ").is_err());
        assert!(validate_movement_reason(&"a".repeat(501)).is_err());
        assert!(validate_movement_reason("bad\0null").is_err());

        assert_eq!(validate_reference_code(None).unwrap(), None);
        assert_eq!(validate_reference_code(Some("   ")).unwrap(), None);
        assert_eq!(
            validate_reference_code(Some(" PO-2026-089 "))
                .unwrap()
                .as_deref(),
            Some("PO-2026-089")
        );
        assert!(validate_reference_code(Some(&"R".repeat(65))).is_err());
        assert!(validate_reference_code(Some("PO\n123")).is_err());
    }

    #[test]
    fn validates_and_normalizes_ledger_filters() {
        let now = Utc::now();
        let ok = validate_and_normalize_ledger_filter(&LedgerListFilter {
            sku: Some("  hv-204-brg ".to_string()),
            movement_type: Some("receive".to_string()),
            limit: Some(999),
            offset: Some(10),
            from: Some(now - Duration::hours(1)),
            to: Some(now),
            ..Default::default()
        })
        .unwrap();
        assert_eq!(ok.sku.as_deref(), Some("HV-204-BRG"));
        assert_eq!(ok.movement_type, Some(MovementType::Receive));
        assert_eq!(ok.limit, MAX_LEDGER_LIMIT);
        assert_eq!(ok.offset, 10);

        let (_, lim_code, _, _) = validate_and_normalize_ledger_filter(&LedgerListFilter {
            limit: Some(0),
            ..Default::default()
        })
        .err()
        .unwrap()
        .to_error_payload();
        assert_eq!(lim_code, "INVALID_LIMIT");

        let (_, off_code, _, _) = validate_and_normalize_ledger_filter(&LedgerListFilter {
            offset: Some(-1),
            ..Default::default()
        })
        .err()
        .unwrap()
        .to_error_payload();
        assert_eq!(off_code, "INVALID_OFFSET");

        let (_, range_code, _, _) = validate_and_normalize_ledger_filter(&LedgerListFilter {
            from: Some(now),
            to: Some(now - Duration::seconds(1)),
            ..Default::default()
        })
        .err()
        .unwrap()
        .to_error_payload();
        assert_eq!(range_code, "INVALID_DATE_RANGE");

        let (_, mt_code, _, _) = validate_and_normalize_ledger_filter(&LedgerListFilter {
            movement_type: Some("teleport".to_string()),
            ..Default::default()
        })
        .err()
        .unwrap()
        .to_error_payload();
        assert_eq!(mt_code, "INVALID_MOVEMENT_TYPE");
    }
}
