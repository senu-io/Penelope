use crate::error::AppError;
use crate::guards::{AppBytes, AppPath, AppQuery, RequireManager};
use crate::services::{DataIoExportTarget, DataIoFormat, DataIoService, ImportProductsResponse};
use crate::state::AppState;
use axum::extract::State;
use axum::http::header::{CACHE_CONTROL, CONTENT_DISPOSITION, CONTENT_TYPE};
use axum::http::{HeaderMap, HeaderValue, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::Json;
use serde::Deserialize;
use std::str::FromStr;

#[derive(Debug, Deserialize)]
pub struct ImportProductsQuery {
    pub format: Option<String>,
    #[serde(default)]
    pub dry_run: bool,
}

#[derive(Debug, Deserialize)]
pub struct ExportQuery {
    pub format: Option<String>,
    #[serde(default)]
    pub include_archived: bool,
}

fn resolve_import_format(
    query_format: Option<&str>,
    headers: &HeaderMap,
) -> Result<DataIoFormat, AppError> {
    if let Some(raw) = query_format.map(str::trim).filter(|s| !s.is_empty()) {
        return DataIoFormat::from_str(raw);
    }

    if let Some(ct) = headers.get(CONTENT_TYPE).and_then(|v| v.to_str().ok()) {
        let media = ct
            .split(';')
            .next()
            .unwrap_or("")
            .trim()
            .to_ascii_lowercase();
        if media == "text/csv" || media == "application/csv" {
            return Ok(DataIoFormat::Csv);
        }
        if media == "application/json" {
            return Ok(DataIoFormat::Json);
        }
    }

    Err(AppError::validation(
        "INVALID_FORMAT",
        "Specify ?format=csv|json or send Content-Type text/csv or application/json.",
    ))
}

pub async fn import_products(
    State(state): State<AppState>,
    RequireManager(actor): RequireManager,
    headers: HeaderMap,
    AppQuery(query): AppQuery<ImportProductsQuery>,
    AppBytes(body): AppBytes,
) -> Result<(StatusCode, Json<ImportProductsResponse>), AppError> {
    let format = resolve_import_format(query.format.as_deref(), &headers)?;
    let res = DataIoService::import_products(
        &state.db,
        &state.config.keyring,
        &actor,
        format,
        query.dry_run,
        &body,
    )
    .await?;

    let status = if query.dry_run {
        StatusCode::OK
    } else {
        StatusCode::CREATED
    };
    Ok((status, Json(res)))
}

pub async fn export_data(
    State(state): State<AppState>,
    RequireManager(actor): RequireManager,
    AppPath(target_raw): AppPath<String>,
    AppQuery(query): AppQuery<ExportQuery>,
) -> Result<Response, AppError> {
    let target = DataIoExportTarget::from_str(&target_raw)?;
    let format = match query.format.as_deref().map(str::trim) {
        Some(raw) if !raw.is_empty() => DataIoFormat::from_str(raw)?,
        _ => DataIoFormat::Csv,
    };

    let payload =
        DataIoService::export_data(&state.db, &actor, target, format, query.include_archived)
            .await?;

    let mut res = (StatusCode::OK, payload.bytes).into_response();
    res.headers_mut()
        .insert(CONTENT_TYPE, HeaderValue::from_static(payload.content_type));
    res.headers_mut()
        .insert(CACHE_CONTROL, HeaderValue::from_static("no-store"));

    let disp = format!("attachment; filename=\"{}\"", payload.filename);
    if let Ok(val) = HeaderValue::from_str(&disp) {
        res.headers_mut().insert(CONTENT_DISPOSITION, val);
    }

    Ok(res)
}
