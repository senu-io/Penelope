use crate::error::AppError;
use crate::guards::{AppJson, AppQuery, AuthenticatedActor, RequireOperator};
use crate::services::{
    resolve_idempotency_key, DashboardSummaryResponse, LedgerListFilter, LedgerListPage,
    LedgerService, StockAdjustmentRequest, StockAdjustmentResponse,
};
use crate::state::AppState;
use axum::extract::State;
use axum::http::HeaderMap;
use axum::Json;
use chrono::{DateTime, Utc};
use serde::Deserialize;
use uuid::Uuid;

const IDEMPOTENCY_KEY_HEADER: &str = "idempotency-key";

#[derive(Debug, Deserialize)]
pub struct LedgerQuery {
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

pub async fn record_adjustment(
    State(state): State<AppState>,
    RequireOperator(actor): RequireOperator,
    headers: HeaderMap,
    AppJson(payload): AppJson<StockAdjustmentRequest>,
) -> Result<Json<StockAdjustmentResponse>, AppError> {
    let raw_headers: Vec<_> = headers.get_all(IDEMPOTENCY_KEY_HEADER).iter().collect();
    if raw_headers.len() > 1 {
        return Err(AppError::validation(
            "INVALID_IDEMPOTENCY_KEY",
            "Multiple Idempotency-Key headers are not permitted.",
        ));
    }

    let header_str = match raw_headers.first() {
        Some(val) => Some(val.to_str().map_err(|_| {
            AppError::validation(
                "INVALID_IDEMPOTENCY_KEY",
                "Idempotency-Key header must be valid ASCII/UTF-8.",
            )
        })?),
        None => None,
    };

    let idempotency_key = resolve_idempotency_key(header_str, payload.idempotency_key)?;
    let res = LedgerService::record_adjustment(
        &state.db,
        &state.config.keyring,
        &actor,
        idempotency_key,
        payload,
    )
    .await?;

    Ok(Json(res))
}

pub async fn list_ledger(
    State(state): State<AppState>,
    AuthenticatedActor(_actor): AuthenticatedActor,
    AppQuery(query): AppQuery<LedgerQuery>,
) -> Result<Json<LedgerListPage>, AppError> {
    let filter = LedgerListFilter {
        product_id: query.product_id,
        sku: query.sku,
        movement_type: query.movement_type,
        actor_user_id: query.actor_user_id,
        actor_api_key_id: query.actor_api_key_id,
        from: query.from,
        to: query.to,
        limit: query.limit,
        offset: query.offset,
    };
    let page = LedgerService::list_ledger(&state.db, &filter).await?;
    Ok(Json(page))
}

pub async fn dashboard_summary(
    State(state): State<AppState>,
    AuthenticatedActor(_actor): AuthenticatedActor,
) -> Result<Json<DashboardSummaryResponse>, AppError> {
    let summary = LedgerService::dashboard_summary(&state.db).await?;
    Ok(Json(summary))
}
