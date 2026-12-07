use crate::config::KeyRing;
use crate::crypto;
use crate::error::AppError;
use crate::guards::ActorContext;
use crate::models::{
    validate_movement_delta, validate_quantity, validate_unit_cost_eur, validate_unit_price_eur,
    BaseUnit, CategoryRecord, CategoryResponse, ProductRecord, ProductResponse,
};
use crate::services::ledger::{validate_movement_reason, validate_reference_code};
use crate::services::{AuditEventInput, AuditService};
use chrono::{DateTime, Utc};
use rust_decimal::Decimal;
use serde::{Deserialize, Serialize};
use serde_json::json;
use sqlx::{PgPool, Postgres, QueryBuilder};
use std::str::FromStr;
use uuid::Uuid;

pub const DEFAULT_CATALOG_LIMIT: i64 = 50;
pub const MAX_CATALOG_LIMIT: i64 = 200;

pub(crate) const PRODUCT_SELECT_COLUMNS: &str = r#"
    id,
    sku,
    barcode,
    name,
    description,
    category_id,
    base_unit,
    allow_fractional,
    bin_location,
    quantity_on_hand,
    reorder_point,
    currency_code,
    total_cost_basis_eur,
    unit_cost_eur,
    unit_price_eur,
    encrypted_notes,
    is_archived,
    updated_at,
    created_at
"#;

#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub enum PatchField<T> {
    #[default]
    Missing,
    Null,
    Value(T),
}

impl<'de, T> Deserialize<'de> for PatchField<T>
where
    T: Deserialize<'de>,
{
    fn deserialize<D>(deserializer: D) -> Result<Self, D::Error>
    where
        D: serde::Deserializer<'de>,
    {
        Option::<T>::deserialize(deserializer).map(|opt| match opt {
            Some(v) => Self::Value(v),
            None => Self::Null,
        })
    }
}

#[derive(Debug, Clone, sqlx::FromRow, Serialize)]
pub struct CategorySummaryResponse {
    pub id: Uuid,
    pub name: String,
    pub code: String,
    pub description: String,
    pub active_product_count: i64,
    pub created_at: DateTime<Utc>,
}

#[derive(Debug, Clone, Serialize)]
pub struct CategoriesListResponse {
    pub items: Vec<CategorySummaryResponse>,
    pub total: usize,
}

#[derive(Debug, Deserialize)]
pub struct CreateCategoryRequest {
    pub name: String,
    pub code: String,
    #[serde(default)]
    pub description: String,
}

#[derive(Debug, Deserialize)]
pub struct UpdateCategoryRequest {
    pub name: Option<String>,
    pub code: Option<String>,
    pub description: Option<String>,
}

#[derive(Deserialize)]
pub struct CreateProductRequest {
    pub sku: String,
    pub barcode: Option<String>,
    pub name: String,
    #[serde(default)]
    pub description: String,
    pub category_id: Uuid,
    pub base_unit: String,
    #[serde(default)]
    pub allow_fractional: bool,
    pub bin_location: String,
    pub reorder_point: Option<Decimal>,
    pub unit_price_eur: Option<Decimal>,
    pub notes: Option<String>,
    pub initial_quantity: Option<Decimal>,
    pub initial_unit_cost_eur: Option<Decimal>,
    pub initial_reference_code: Option<String>,
    pub initial_reason: Option<String>,
    pub idempotency_key: Option<Uuid>,
}

#[derive(Deserialize)]
pub struct UpdateProductRequest {
    pub sku: Option<String>,
    #[serde(default)]
    pub barcode: PatchField<String>,
    pub name: Option<String>,
    pub description: Option<String>,
    pub category_id: Option<Uuid>,
    pub bin_location: Option<String>,
    pub reorder_point: Option<Decimal>,
    pub unit_price_eur: Option<Decimal>,
    #[serde(default)]
    pub notes: PatchField<String>,
    pub is_archived: Option<bool>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ProductSortBy {
    Sku,
    Name,
    QuantityOnHand,
    UnitPriceEur,
    LineValuationEur,
    UpdatedAt,
    CreatedAt,
}

impl FromStr for ProductSortBy {
    type Err = AppError;

    fn from_str(s: &str) -> Result<Self, Self::Err> {
        match s.trim().to_ascii_lowercase().as_str() {
            "sku" => Ok(Self::Sku),
            "name" => Ok(Self::Name),
            "quantity_on_hand" => Ok(Self::QuantityOnHand),
            "unit_price_eur" => Ok(Self::UnitPriceEur),
            "line_valuation_eur" => Ok(Self::LineValuationEur),
            "updated_at" => Ok(Self::UpdatedAt),
            "created_at" => Ok(Self::CreatedAt),
            _ => Err(AppError::validation(
                "INVALID_SORT_BY",
                "sort_by must be one of: sku, name, quantity_on_hand, unit_price_eur, line_valuation_eur, updated_at, created_at.",
            )),
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum SortDir {
    Asc,
    Desc,
}

impl FromStr for SortDir {
    type Err = AppError;

    fn from_str(s: &str) -> Result<Self, Self::Err> {
        match s.trim().to_ascii_lowercase().as_str() {
            "asc" => Ok(Self::Asc),
            "desc" => Ok(Self::Desc),
            _ => Err(AppError::validation(
                "INVALID_SORT_DIR",
                "sort_dir must be asc or desc.",
            )),
        }
    }
}

#[derive(Debug, Clone, Default)]
pub struct ProductListFilter {
    pub search: Option<String>,
    pub category_id: Option<Uuid>,
    pub low_stock_only: bool,
    pub include_archived: bool,
    pub sort_by: Option<String>,
    pub sort_dir: Option<String>,
    pub limit: Option<i64>,
    pub offset: Option<i64>,
}

#[derive(Debug, Clone, Serialize)]
pub struct ProductListPage {
    pub items: Vec<ProductResponse>,
    pub total: i64,
    pub limit: i64,
    pub offset: i64,
}

fn has_disallowed_multiline_control(s: &str) -> bool {
    s.chars()
        .any(|c| c.is_control() && !matches!(c, '\n' | '\r' | '\t'))
}

pub fn validate_category_name(raw: &str) -> Result<String, AppError> {
    let trimmed = raw.trim();
    let len = trimmed.chars().count();
    if len == 0 || len > 100 || trimmed.chars().any(char::is_control) {
        return Err(AppError::validation(
            "INVALID_CATEGORY_NAME",
            "Category name must be between 1 and 100 characters.",
        ));
    }
    Ok(trimmed.to_string())
}

pub fn validate_category_code(raw: &str) -> Result<String, AppError> {
    let normalized = raw.trim().to_ascii_uppercase();
    if normalized.is_empty()
        || normalized.len() > 32
        || !normalized
            .chars()
            .all(|c| c.is_ascii_uppercase() || c.is_ascii_digit() || matches!(c, '-' | '_'))
    {
        return Err(AppError::validation(
            "INVALID_CATEGORY_CODE",
            "Category code must be 1 to 32 ASCII letters, digits, hyphens, or underscores.",
        ));
    }
    Ok(normalized)
}

pub fn validate_category_description(raw: &str) -> Result<String, AppError> {
    let trimmed = raw.trim();
    if trimmed.chars().count() > 500 || has_disallowed_multiline_control(trimmed) {
        return Err(AppError::validation(
            "INVALID_DESCRIPTION",
            "Category description cannot exceed 500 characters.",
        ));
    }
    Ok(trimmed.to_string())
}

pub fn validate_sku(raw: &str) -> Result<String, AppError> {
    let normalized = raw.trim().to_ascii_uppercase();
    if normalized.is_empty()
        || normalized.len() > 64
        || !normalized
            .chars()
            .all(|c| c.is_ascii_uppercase() || c.is_ascii_digit() || matches!(c, '-' | '_'))
    {
        return Err(AppError::validation(
            "INVALID_SKU",
            "SKU must be 1 to 64 ASCII letters, digits, hyphens, or underscores.",
        ));
    }
    Ok(normalized)
}

pub fn validate_barcode(raw: Option<&str>) -> Result<Option<String>, AppError> {
    let Some(val) = raw else {
        return Ok(None);
    };
    let trimmed = val.trim();
    if trimmed.is_empty() {
        return Ok(None);
    }
    let len = trimmed.chars().count();
    if !(4..=64).contains(&len) || !trimmed.chars().all(|c| c.is_ascii_graphic()) {
        return Err(AppError::validation(
            "INVALID_BARCODE",
            "Barcode must be 4 to 64 printable ASCII characters without spaces.",
        ));
    }
    Ok(Some(trimmed.to_string()))
}

pub fn validate_product_name(raw: &str) -> Result<String, AppError> {
    let trimmed = raw.trim();
    let len = trimmed.chars().count();
    if len == 0 || len > 160 || trimmed.chars().any(char::is_control) {
        return Err(AppError::validation(
            "INVALID_PRODUCT_NAME",
            "Product name must be between 1 and 160 characters.",
        ));
    }
    Ok(trimmed.to_string())
}

pub fn validate_product_description(raw: &str) -> Result<String, AppError> {
    let trimmed = raw.trim();
    if trimmed.chars().count() > 1000 || has_disallowed_multiline_control(trimmed) {
        return Err(AppError::validation(
            "INVALID_DESCRIPTION",
            "Product description cannot exceed 1000 characters.",
        ));
    }
    Ok(trimmed.to_string())
}

pub fn validate_bin_location(raw: &str) -> Result<String, AppError> {
    let trimmed = raw.trim();
    let len = trimmed.chars().count();
    if len == 0 || len > 64 || trimmed.chars().any(char::is_control) {
        return Err(AppError::validation(
            "INVALID_BIN_LOCATION",
            "Bin location must be between 1 and 64 characters.",
        ));
    }
    Ok(trimmed.to_string())
}

pub fn validate_notes(raw: Option<&str>) -> Result<Option<String>, AppError> {
    let Some(val) = raw else {
        return Ok(None);
    };
    let trimmed = val.trim();
    if trimmed.is_empty() {
        return Ok(None);
    }
    if trimmed.len() > 8192 || trimmed.contains('\0') {
        return Err(AppError::validation(
            "INVALID_NOTES",
            "Confidential notes cannot exceed 8192 bytes or contain null characters.",
        ));
    }
    Ok(Some(trimmed.to_string()))
}

pub fn validate_unit_fractional_pair(
    base_unit: BaseUnit,
    allow_fractional: bool,
) -> Result<(), AppError> {
    if allow_fractional && !base_unit.supports_fractional() {
        return Err(AppError::validation(
            "FRACTIONAL_NOT_ALLOWED",
            "Discrete units (ea, box, pallet) cannot enable fractional quantities.",
        ));
    }
    Ok(())
}

pub fn product_notes_aad(product_id: Uuid) -> String {
    format!("products:encrypted_notes:{product_id}")
}

pub fn encrypt_product_notes(
    keyring: &KeyRing,
    product_id: Uuid,
    notes: Option<&str>,
) -> Result<Option<Vec<u8>>, AppError> {
    let Some(plaintext) = notes else {
        return Ok(None);
    };
    let aad = product_notes_aad(product_id);
    let ciphertext = crypto::encrypt_field(keyring, plaintext.as_bytes(), aad.as_bytes())
        .map_err(|e| AppError::internal(format!("failed to encrypt product notes: {e}")))?;
    Ok(Some(ciphertext))
}

pub fn decrypt_product_notes(
    keyring: &KeyRing,
    product_id: Uuid,
    ciphertext: Option<&[u8]>,
    can_view: bool,
) -> Result<Option<String>, AppError> {
    if !can_view {
        return Ok(None);
    }
    let Some(bytes) = ciphertext else {
        return Ok(None);
    };
    let aad = product_notes_aad(product_id);
    let plaintext = crypto::decrypt_field(keyring, bytes, aad.as_bytes())
        .map_err(|e| AppError::internal(format!("failed to decrypt product notes: {e}")))?;
    let text = String::from_utf8(plaintext.to_vec())
        .map_err(|e| AppError::internal(format!("decrypted product notes are not utf-8: {e}")))?;
    Ok(Some(text))
}

pub fn product_record_to_response(
    keyring: &KeyRing,
    record: ProductRecord,
    can_view_notes: bool,
) -> Result<ProductResponse, AppError> {
    let decrypted = decrypt_product_notes(
        keyring,
        record.id,
        record.encrypted_notes.as_deref(),
        can_view_notes,
    )?;
    ProductResponse::from_record(record, decrypted)
}

pub fn escape_ilike_pattern(raw: &str) -> String {
    let mut out = String::with_capacity(raw.len());
    for ch in raw.chars() {
        match ch {
            '\\' | '%' | '_' => {
                out.push('\\');
                out.push(ch);
            }
            other => out.push(other),
        }
    }
    out
}

fn order_by_clause(sort_by: ProductSortBy, sort_dir: SortDir) -> &'static str {
    match (sort_by, sort_dir) {
        (ProductSortBy::Sku, SortDir::Asc) => " ORDER BY sku ASC, id ASC",
        (ProductSortBy::Sku, SortDir::Desc) => " ORDER BY sku DESC, id ASC",
        (ProductSortBy::Name, SortDir::Asc) => " ORDER BY name ASC, id ASC",
        (ProductSortBy::Name, SortDir::Desc) => " ORDER BY name DESC, id ASC",
        (ProductSortBy::QuantityOnHand, SortDir::Asc) => " ORDER BY quantity_on_hand ASC, id ASC",
        (ProductSortBy::QuantityOnHand, SortDir::Desc) => " ORDER BY quantity_on_hand DESC, id ASC",
        (ProductSortBy::UnitPriceEur, SortDir::Asc) => " ORDER BY unit_price_eur ASC, id ASC",
        (ProductSortBy::UnitPriceEur, SortDir::Desc) => " ORDER BY unit_price_eur DESC, id ASC",
        (ProductSortBy::LineValuationEur, SortDir::Asc) => {
            " ORDER BY pg_catalog.round(total_cost_basis_eur, 2) ASC, id ASC"
        }
        (ProductSortBy::LineValuationEur, SortDir::Desc) => {
            " ORDER BY pg_catalog.round(total_cost_basis_eur, 2) DESC, id ASC"
        }
        (ProductSortBy::UpdatedAt, SortDir::Asc) => " ORDER BY updated_at ASC, id ASC",
        (ProductSortBy::UpdatedAt, SortDir::Desc) => " ORDER BY updated_at DESC, id ASC",
        (ProductSortBy::CreatedAt, SortDir::Asc) => " ORDER BY created_at ASC, id ASC",
        (ProductSortBy::CreatedAt, SortDir::Desc) => " ORDER BY created_at DESC, id ASC",
    }
}

struct NormalizedProductFilter {
    search_pattern: Option<String>,
    category_id: Option<Uuid>,
    low_stock_only: bool,
    include_archived: bool,
    sort_by: ProductSortBy,
    sort_dir: SortDir,
    limit: i64,
    offset: i64,
}

fn validate_and_normalize_product_filter(
    filter: &ProductListFilter,
) -> Result<NormalizedProductFilter, AppError> {
    let limit = match filter.limit {
        Some(n) if n <= 0 => {
            return Err(AppError::validation(
                "INVALID_LIMIT",
                "limit must be at least 1.",
            ));
        }
        Some(n) => n.min(MAX_CATALOG_LIMIT),
        None => DEFAULT_CATALOG_LIMIT,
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

    let sort_by = match filter.sort_by.as_deref().map(str::trim) {
        Some(raw) if !raw.is_empty() => ProductSortBy::from_str(raw)?,
        _ => ProductSortBy::Sku,
    };

    let sort_dir = match filter.sort_dir.as_deref().map(str::trim) {
        Some(raw) if !raw.is_empty() => SortDir::from_str(raw)?,
        _ => SortDir::Asc,
    };

    let search_pattern = match filter.search.as_deref().map(str::trim) {
        Some(s) if !s.is_empty() => {
            if s.chars().count() > 200 || s.chars().any(char::is_control) {
                return Err(AppError::validation(
                    "INVALID_SEARCH_QUERY",
                    "Search query cannot exceed 200 characters or contain control characters.",
                ));
            }
            Some(format!("%{}%", escape_ilike_pattern(s)))
        }
        _ => None,
    };

    Ok(NormalizedProductFilter {
        search_pattern,
        category_id: filter.category_id,
        low_stock_only: filter.low_stock_only,
        include_archived: filter.include_archived,
        sort_by,
        sort_dir,
        limit,
        offset,
    })
}

fn apply_product_where_clauses<'a>(
    qb: &mut QueryBuilder<'a, Postgres>,
    filter: &'a NormalizedProductFilter,
) {
    qb.push(" WHERE 1=1");

    if !filter.include_archived {
        qb.push(" AND is_archived = FALSE");
    }
    if let Some(cid) = filter.category_id {
        qb.push(" AND category_id = ");
        qb.push_bind(cid);
    }
    if filter.low_stock_only {
        qb.push(" AND quantity_on_hand <= reorder_point");
    }
    if let Some(ref pat) = filter.search_pattern {
        qb.push(" AND (sku ILIKE ");
        qb.push_bind(pat);
        qb.push(" ESCAPE '\\' OR COALESCE(barcode, '') ILIKE ");
        qb.push_bind(pat);
        qb.push(" ESCAPE '\\' OR name ILIKE ");
        qb.push_bind(pat);
        qb.push(" ESCAPE '\\' OR bin_location ILIKE ");
        qb.push_bind(pat);
        qb.push(" ESCAPE '\\')");
    }
}

pub struct CatalogService;

impl CatalogService {
    pub async fn list_categories(pool: &PgPool) -> Result<CategoriesListResponse, AppError> {
        let items = sqlx::query_as::<_, CategorySummaryResponse>(
            r#"
            SELECT
                c.id,
                c.name,
                c.code,
                c.description,
                COUNT(p.id) FILTER (WHERE p.is_archived = FALSE) AS active_product_count,
                c.created_at
            FROM public.categories c
            LEFT JOIN public.products p ON p.category_id = c.id
            GROUP BY c.id
            ORDER BY c.name ASC, c.id ASC
            "#,
        )
        .fetch_all(pool)
        .await?;

        let total = items.len();
        Ok(CategoriesListResponse { items, total })
    }

    pub async fn create_category(
        pool: &PgPool,
        actor: &ActorContext,
        req: CreateCategoryRequest,
    ) -> Result<CategoryResponse, AppError> {
        let name = validate_category_name(&req.name)?;
        let code = validate_category_code(&req.code)?;
        let description = validate_category_description(&req.description)?;

        let cat_id = Uuid::new_v4();
        let mut tx = pool.begin().await?;

        let created = sqlx::query_as::<_, CategoryRecord>(
            r#"
            INSERT INTO public.categories (id, name, code, description)
            VALUES ($1, $2, $3, $4)
            RETURNING id, name, code, description, created_at
            "#,
        )
        .bind(cat_id)
        .bind(&name)
        .bind(&code)
        .bind(&description)
        .fetch_one(&mut *tx)
        .await?;

        AuditService::record_event(
            &mut tx,
            &AuditEventInput {
                actor_user_id: actor.audit_user_id(),
                actor_api_key_id: actor.audit_api_key_id(),
                actor_label: actor.actor_label(),
                action: "category.create".to_string(),
                entity_type: "category".to_string(),
                entity_id: Some(created.id.to_string()),
                ip_address: actor.ip_address.clone(),
                details: json!({
                    "name": created.name,
                    "code": created.code
                }),
            },
        )
        .await?;

        tx.commit().await?;
        Ok(CategoryResponse::from(created))
    }

    pub async fn update_category(
        pool: &PgPool,
        actor: &ActorContext,
        category_id: Uuid,
        req: UpdateCategoryRequest,
    ) -> Result<CategoryResponse, AppError> {
        if req.name.is_none() && req.code.is_none() && req.description.is_none() {
            return Err(AppError::validation(
                "EMPTY_UPDATE",
                "At least one field must be provided when updating a category.",
            ));
        }

        let next_name_opt = req
            .name
            .as_deref()
            .map(validate_category_name)
            .transpose()?;
        let next_code_opt = req
            .code
            .as_deref()
            .map(validate_category_code)
            .transpose()?;
        let next_desc_opt = req
            .description
            .as_deref()
            .map(validate_category_description)
            .transpose()?;

        let mut tx = pool.begin().await?;

        let target = sqlx::query_as::<_, CategoryRecord>(
            r#"
            SELECT id, name, code, description, created_at
            FROM public.categories
            WHERE id = $1
            FOR UPDATE
            "#,
        )
        .bind(category_id)
        .fetch_optional(&mut *tx)
        .await?
        .ok_or_else(|| AppError::not_found("CATEGORY_NOT_FOUND", "Category not found."))?;

        let next_name = next_name_opt.unwrap_or_else(|| target.name.clone());
        let next_code = next_code_opt.unwrap_or_else(|| target.code.clone());
        let next_desc = next_desc_opt.unwrap_or_else(|| target.description.clone());

        let mut changed_fields: Vec<&'static str> = Vec::new();
        if next_name != target.name {
            changed_fields.push("name");
        }
        if next_code != target.code {
            changed_fields.push("code");
        }
        if next_desc != target.description {
            changed_fields.push("description");
        }

        if changed_fields.is_empty() {
            tx.rollback().await?;
            return Ok(CategoryResponse::from(target));
        }

        let updated = sqlx::query_as::<_, CategoryRecord>(
            r#"
            UPDATE public.categories
            SET name = $2, code = $3, description = $4
            WHERE id = $1
            RETURNING id, name, code, description, created_at
            "#,
        )
        .bind(target.id)
        .bind(&next_name)
        .bind(&next_code)
        .bind(&next_desc)
        .fetch_one(&mut *tx)
        .await?;

        AuditService::record_event(
            &mut tx,
            &AuditEventInput {
                actor_user_id: actor.audit_user_id(),
                actor_api_key_id: actor.audit_api_key_id(),
                actor_label: actor.actor_label(),
                action: "category.update".to_string(),
                entity_type: "category".to_string(),
                entity_id: Some(updated.id.to_string()),
                ip_address: actor.ip_address.clone(),
                details: json!({
                    "name": updated.name,
                    "code": updated.code,
                    "changed_fields": changed_fields
                }),
            },
        )
        .await?;

        tx.commit().await?;
        Ok(CategoryResponse::from(updated))
    }

    pub async fn list_products(
        pool: &PgPool,
        keyring: &KeyRing,
        actor: &ActorContext,
        filter: &ProductListFilter,
    ) -> Result<ProductListPage, AppError> {
        let norm = validate_and_normalize_product_filter(filter)?;

        let mut count_qb = QueryBuilder::<Postgres>::new("SELECT COUNT(*) FROM public.products");
        apply_product_where_clauses(&mut count_qb, &norm);
        let total: i64 = count_qb.build_query_scalar().fetch_one(pool).await?;

        let mut data_qb = QueryBuilder::<Postgres>::new(format!(
            "SELECT {PRODUCT_SELECT_COLUMNS} FROM public.products"
        ));
        apply_product_where_clauses(&mut data_qb, &norm);
        data_qb.push(order_by_clause(norm.sort_by, norm.sort_dir));
        data_qb.push(" LIMIT ");
        data_qb.push_bind(norm.limit);
        data_qb.push(" OFFSET ");
        data_qb.push_bind(norm.offset);

        let records: Vec<ProductRecord> = data_qb.build_query_as().fetch_all(pool).await?;
        let can_view = actor.can_view_confidential_notes();
        let items = records
            .into_iter()
            .map(|r| product_record_to_response(keyring, r, can_view))
            .collect::<Result<Vec<_>, _>>()?;

        Ok(ProductListPage {
            items,
            total,
            limit: norm.limit,
            offset: norm.offset,
        })
    }

    pub async fn get_product(
        pool: &PgPool,
        keyring: &KeyRing,
        actor: &ActorContext,
        product_id: Uuid,
    ) -> Result<ProductResponse, AppError> {
        let sql = format!("SELECT {PRODUCT_SELECT_COLUMNS} FROM public.products WHERE id = $1");
        let record = sqlx::query_as::<_, ProductRecord>(&sql)
            .bind(product_id)
            .fetch_optional(pool)
            .await?
            .ok_or_else(|| AppError::not_found("PRODUCT_NOT_FOUND", "Product not found."))?;

        product_record_to_response(keyring, record, actor.can_view_confidential_notes())
    }

    pub async fn lookup_product(
        pool: &PgPool,
        keyring: &KeyRing,
        actor: &ActorContext,
        raw_code: &str,
    ) -> Result<ProductResponse, AppError> {
        let trimmed = raw_code.trim();
        if trimmed.is_empty()
            || trimmed.chars().count() > 64
            || trimmed.chars().any(char::is_control)
        {
            return Err(AppError::validation(
                "INVALID_LOOKUP_CODE",
                "Lookup code must be between 1 and 64 characters.",
            ));
        }
        let upper = trimmed.to_ascii_uppercase();

        let sql = format!(
            "SELECT {PRODUCT_SELECT_COLUMNS} FROM public.products \
             WHERE sku = $1 OR barcode = $2 \
             ORDER BY CASE WHEN barcode = $2 THEN 0 ELSE 1 END, is_archived ASC, id ASC \
             LIMIT 1"
        );
        let record = sqlx::query_as::<_, ProductRecord>(&sql)
            .bind(&upper)
            .bind(trimmed)
            .fetch_optional(pool)
            .await?
            .ok_or_else(|| AppError::not_found("PRODUCT_NOT_FOUND", "Product not found."))?;

        product_record_to_response(keyring, record, actor.can_view_confidential_notes())
    }

    pub async fn create_product(
        pool: &PgPool,
        keyring: &KeyRing,
        actor: &ActorContext,
        req: CreateProductRequest,
    ) -> Result<ProductResponse, AppError> {
        let sku = validate_sku(&req.sku)?;
        let barcode = validate_barcode(req.barcode.as_deref())?;
        let name = validate_product_name(&req.name)?;
        let description = validate_product_description(&req.description)?;
        let base_unit = BaseUnit::from_str(&req.base_unit)?;
        validate_unit_fractional_pair(base_unit, req.allow_fractional)?;
        let bin_location = validate_bin_location(&req.bin_location)?;
        let reorder_point = validate_quantity(
            req.reorder_point.unwrap_or_else(|| Decimal::from(10)),
            req.allow_fractional,
        )?;
        let unit_price_eur = validate_unit_price_eur(req.unit_price_eur.unwrap_or(Decimal::ZERO))?;
        let notes = validate_notes(req.notes.as_deref())?;

        let initial_stock = match (req.initial_quantity, req.initial_unit_cost_eur) {
            (Some(qty), cost_opt) => {
                let norm_qty = validate_quantity(qty, req.allow_fractional)?;
                if norm_qty.is_zero() {
                    if cost_opt.is_some() {
                        return Err(AppError::validation(
                            "INITIAL_QUANTITY_REQUIRED",
                            "initial_unit_cost_eur requires a positive initial_quantity.",
                        ));
                    }
                    None
                } else {
                    let delta = validate_movement_delta(norm_qty, req.allow_fractional)?;
                    let raw_cost = cost_opt.ok_or_else(|| {
                        AppError::validation(
                            "INBOUND_COST_REQUIRED",
                            "initial_unit_cost_eur is required when initial_quantity > 0.",
                        )
                    })?;
                    let norm_cost = validate_unit_cost_eur(raw_cost)?;
                    let reason = match req.initial_reason.as_deref().map(str::trim) {
                        Some(raw) if !raw.is_empty() => validate_movement_reason(raw)?,
                        _ => "Initial stock on product creation".to_string(),
                    };
                    let reference_code =
                        validate_reference_code(req.initial_reference_code.as_deref())?;
                    Some((
                        req.idempotency_key.unwrap_or_else(Uuid::new_v4),
                        delta,
                        norm_cost,
                        reference_code,
                        reason,
                    ))
                }
            }
            (None, Some(_)) => {
                return Err(AppError::validation(
                    "INITIAL_QUANTITY_REQUIRED",
                    "initial_unit_cost_eur requires a positive initial_quantity.",
                ));
            }
            (None, None) => None,
        };

        let product_id = Uuid::new_v4();
        let encrypted_notes = encrypt_product_notes(keyring, product_id, notes.as_deref())?;
        let has_notes = encrypted_notes.is_some();

        let mut tx = pool.begin().await?;

        // penelope_app only holds column-restricted insert grants; stock/cost stay 0 until record_stock_movement
        let insert_sql = format!(
            "INSERT INTO public.products ( \
                id, sku, barcode, name, description, category_id, \
                base_unit, allow_fractional, bin_location, reorder_point, \
                currency_code, unit_price_eur, encrypted_notes, is_archived \
             ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, 'EUR', $11, $12, FALSE) \
             RETURNING {PRODUCT_SELECT_COLUMNS}"
        );
        let mut created = sqlx::query_as::<_, ProductRecord>(&insert_sql)
            .bind(product_id)
            .bind(&sku)
            .bind(&barcode)
            .bind(&name)
            .bind(&description)
            .bind(req.category_id)
            .bind(base_unit.as_str())
            .bind(req.allow_fractional)
            .bind(&bin_location)
            .bind(reorder_point)
            .bind(unit_price_eur)
            .bind(&encrypted_notes)
            .fetch_one(&mut *tx)
            .await?;

        AuditService::record_event(
            &mut tx,
            &AuditEventInput {
                actor_user_id: actor.audit_user_id(),
                actor_api_key_id: actor.audit_api_key_id(),
                actor_label: actor.actor_label(),
                action: "product.create".to_string(),
                entity_type: "product".to_string(),
                entity_id: Some(created.id.to_string()),
                ip_address: actor.ip_address.clone(),
                details: json!({
                    "sku": created.sku,
                    "name": created.name,
                    "category_id": created.category_id,
                    "base_unit": created.base_unit,
                    "has_encrypted_notes": has_notes
                }),
            },
        )
        .await?;

        if let Some((idem_key, delta, unit_cost, ref_code, reason)) = initial_stock {
            sqlx::query(
                "SELECT id FROM public.record_stock_movement($1, $2, 'initial', $3, $4, $5, $6, $7, $8, $9, $10)",
            )
            .bind(idem_key)
            .bind(created.id)
            .bind(delta)
            .bind(unit_cost)
            .bind(&ref_code)
            .bind(&reason)
            .bind(actor.audit_user_id())
            .bind(actor.audit_api_key_id())
            .bind(actor.actor_label())
            .bind(&actor.ip_address)
            .fetch_one(&mut *tx)
            .await?;

            let refresh_sql =
                format!("SELECT {PRODUCT_SELECT_COLUMNS} FROM public.products WHERE id = $1");
            created = sqlx::query_as::<_, ProductRecord>(&refresh_sql)
                .bind(created.id)
                .fetch_one(&mut *tx)
                .await?;
        }

        tx.commit().await?;
        product_record_to_response(keyring, created, actor.can_view_confidential_notes())
    }

    pub async fn update_product(
        pool: &PgPool,
        keyring: &KeyRing,
        actor: &ActorContext,
        product_id: Uuid,
        req: UpdateProductRequest,
    ) -> Result<ProductResponse, AppError> {
        if req.sku.is_none()
            && matches!(req.barcode, PatchField::Missing)
            && req.name.is_none()
            && req.description.is_none()
            && req.category_id.is_none()
            && req.bin_location.is_none()
            && req.reorder_point.is_none()
            && req.unit_price_eur.is_none()
            && matches!(req.notes, PatchField::Missing)
            && req.is_archived.is_none()
        {
            return Err(AppError::validation(
                "EMPTY_UPDATE",
                "At least one field must be provided when updating a product.",
            ));
        }

        let next_sku_opt = req.sku.as_deref().map(validate_sku).transpose()?;
        let next_barcode_patch = match &req.barcode {
            PatchField::Missing => None,
            PatchField::Null => Some(None),
            PatchField::Value(raw) => Some(validate_barcode(Some(raw.as_str()))?),
        };
        let next_name_opt = req.name.as_deref().map(validate_product_name).transpose()?;
        let next_desc_opt = req
            .description
            .as_deref()
            .map(validate_product_description)
            .transpose()?;
        let next_bin_opt = req
            .bin_location
            .as_deref()
            .map(validate_bin_location)
            .transpose()?;
        let next_price_opt = req
            .unit_price_eur
            .map(validate_unit_price_eur)
            .transpose()?;
        let next_notes_patch = match &req.notes {
            PatchField::Missing => None,
            PatchField::Null => Some(None),
            PatchField::Value(raw) => Some(validate_notes(Some(raw.as_str()))?),
        };

        let mut tx = pool.begin().await?;

        let lock_sql = format!(
            "SELECT {PRODUCT_SELECT_COLUMNS} FROM public.products WHERE id = $1 FOR UPDATE"
        );
        let target = sqlx::query_as::<_, ProductRecord>(&lock_sql)
            .bind(product_id)
            .fetch_optional(&mut *tx)
            .await?
            .ok_or_else(|| AppError::not_found("PRODUCT_NOT_FOUND", "Product not found."))?;

        let next_reorder_opt = req
            .reorder_point
            .map(|rp| validate_quantity(rp, target.allow_fractional))
            .transpose()?;

        let next_sku = next_sku_opt.unwrap_or_else(|| target.sku.clone());
        let next_barcode = next_barcode_patch.unwrap_or_else(|| target.barcode.clone());
        let next_name = next_name_opt.unwrap_or_else(|| target.name.clone());
        let next_desc = next_desc_opt.unwrap_or_else(|| target.description.clone());
        let next_category_id = req.category_id.unwrap_or(target.category_id);
        let next_bin = next_bin_opt.unwrap_or_else(|| target.bin_location.clone());
        let next_reorder = next_reorder_opt.unwrap_or(target.reorder_point);
        let next_price = next_price_opt.unwrap_or(target.unit_price_eur);
        let next_archived = req.is_archived.unwrap_or(target.is_archived);

        let mut changed_fields: Vec<&'static str> = Vec::new();
        if next_sku != target.sku {
            changed_fields.push("sku");
        }
        if next_barcode != target.barcode {
            changed_fields.push("barcode");
        }
        if next_name != target.name {
            changed_fields.push("name");
        }
        if next_desc != target.description {
            changed_fields.push("description");
        }
        if next_category_id != target.category_id {
            changed_fields.push("category_id");
        }
        if next_bin != target.bin_location {
            changed_fields.push("bin_location");
        }
        if next_reorder != target.reorder_point {
            changed_fields.push("reorder_point");
        }
        if next_price != target.unit_price_eur {
            changed_fields.push("unit_price_eur");
        }
        if next_archived != target.is_archived {
            changed_fields.push("is_archived");
        }

        let mut notes_updated = false;
        let next_encrypted_notes = match next_notes_patch {
            None => target.encrypted_notes.clone(),
            Some(None) => {
                if target.encrypted_notes.is_some() {
                    notes_updated = true;
                    changed_fields.push("notes");
                }
                None
            }
            Some(Some(new_plaintext)) => {
                let existing_plain = decrypt_product_notes(
                    keyring,
                    target.id,
                    target.encrypted_notes.as_deref(),
                    true,
                )?;
                if existing_plain.as_deref() == Some(new_plaintext.as_str()) {
                    target.encrypted_notes.clone()
                } else {
                    notes_updated = true;
                    changed_fields.push("notes");
                    encrypt_product_notes(keyring, target.id, Some(&new_plaintext))?
                }
            }
        };

        if changed_fields.is_empty() {
            tx.rollback().await?;
            return product_record_to_response(
                keyring,
                target,
                actor.can_view_confidential_notes(),
            );
        }

        let update_sql = format!(
            "UPDATE public.products \
             SET sku = $2, barcode = $3, name = $4, description = $5, category_id = $6, \
                 bin_location = $7, reorder_point = $8, unit_price_eur = $9, \
                 encrypted_notes = $10, is_archived = $11, updated_at = pg_catalog.now() \
             WHERE id = $1 \
             RETURNING {PRODUCT_SELECT_COLUMNS}"
        );
        let updated = sqlx::query_as::<_, ProductRecord>(&update_sql)
            .bind(target.id)
            .bind(&next_sku)
            .bind(&next_barcode)
            .bind(&next_name)
            .bind(&next_desc)
            .bind(next_category_id)
            .bind(&next_bin)
            .bind(next_reorder)
            .bind(next_price)
            .bind(&next_encrypted_notes)
            .bind(next_archived)
            .fetch_one(&mut *tx)
            .await?;

        let audit_action = if !target.is_archived && next_archived {
            "product.archive"
        } else if target.is_archived && !next_archived {
            "product.unarchive"
        } else {
            "product.update"
        };

        AuditService::record_event(
            &mut tx,
            &AuditEventInput {
                actor_user_id: actor.audit_user_id(),
                actor_api_key_id: actor.audit_api_key_id(),
                actor_label: actor.actor_label(),
                action: audit_action.to_string(),
                entity_type: "product".to_string(),
                entity_id: Some(updated.id.to_string()),
                ip_address: actor.ip_address.clone(),
                details: json!({
                    "sku": updated.sku,
                    "changed_fields": changed_fields,
                    "notes_updated": notes_updated,
                    "is_archived": updated.is_archived
                }),
            },
        )
        .await?;

        tx.commit().await?;
        product_record_to_response(keyring, updated, actor.can_view_confidential_notes())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn validates_sku_barcode_and_category_fields() {
        assert_eq!(validate_sku("  hv-204_brg ").unwrap(), "HV-204_BRG");
        assert!(validate_sku("").is_err());
        assert!(validate_sku("SKU WITH SPACE").is_err());
        assert!(validate_sku(&"A".repeat(65)).is_err());

        assert_eq!(validate_barcode(None).unwrap(), None);
        assert_eq!(validate_barcode(Some("   ")).unwrap(), None);
        assert_eq!(
            validate_barcode(Some(" 890142500192 ")).unwrap().as_deref(),
            Some("890142500192")
        );
        assert!(validate_barcode(Some("123")).is_err());
        assert!(validate_barcode(Some("bad code")).is_err());
        assert!(validate_barcode(Some("SKU-€1")).is_err());

        assert_eq!(validate_category_code("  fast-01 ").unwrap(), "FAST-01");
        assert!(validate_category_code("bad code!").is_err());
        assert!(validate_unit_fractional_pair(BaseUnit::Ea, true).is_err());
        assert!(validate_unit_fractional_pair(BaseUnit::Kg, true).is_ok());
    }

    #[test]
    fn patch_field_distinguishes_missing_null_and_value() {
        #[derive(Deserialize)]
        struct Probe {
            #[serde(default)]
            notes: PatchField<String>,
        }

        let missing: Probe = serde_json::from_str("{}").unwrap();
        assert_eq!(missing.notes, PatchField::Missing);

        let cleared: Probe = serde_json::from_str(r#"{"notes":null}"#).unwrap();
        assert_eq!(cleared.notes, PatchField::Null);

        let present: Probe = serde_json::from_str(r#"{"notes":"keep dry"}"#).unwrap();
        assert_eq!(present.notes, PatchField::Value("keep dry".to_string()));
    }

    #[test]
    fn escapes_ilike_wildcards_and_enforces_sort_whitelist() {
        assert_eq!(escape_ilike_pattern(r"HV_204%a\b"), r"HV\_204\%a\\b");
        assert_eq!(
            ProductSortBy::from_str("line_valuation_eur").unwrap(),
            ProductSortBy::LineValuationEur
        );
        assert!(ProductSortBy::from_str("password_hash; DROP TABLE users").is_err());
        assert_eq!(SortDir::from_str("DESC").unwrap(), SortDir::Desc);
        assert!(SortDir::from_str("sideways").is_err());
    }
}
