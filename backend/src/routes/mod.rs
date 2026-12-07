pub mod admin;
pub mod audit;
pub mod auth;
pub mod catalog;
pub mod data_io;
pub mod health;
pub mod ledger;

use crate::error::AppError;
use crate::guards::{build_cors_layer, rate_limit_middleware, security_headers_middleware};
use crate::services::DATA_IO_MAX_IMPORT_BYTES;
use crate::state::AppState;
use axum::extract::{DefaultBodyLimit, Request};
use axum::http::{header, HeaderValue, Method, StatusCode};
use axum::middleware::{from_fn, from_fn_with_state, Next};
use axum::response::Response;
use axum::routing::{delete, get, patch, post};
use axum::Router;
use tower_http::services::{ServeDir, ServeFile};
use tower_http::trace::TraceLayer;

const DEFAULT_MAX_BODY_BYTES: usize = 2 * 1024 * 1024;

async fn api_not_found() -> AppError {
    AppError::not_found("ROUTE_NOT_FOUND", "Endpoint not found.")
}

async fn method_not_allowed() -> AppError {
    AppError::method_not_allowed("HTTP method is not allowed for this endpoint.")
}

async fn spa_cache_headers_middleware(req: Request, next: Next) -> Response {
    let is_read = matches!(*req.method(), Method::GET | Method::HEAD);
    let is_hashed_asset = req.uri().path().starts_with("/assets/");
    let mut res = next.run(req).await;

    if is_read && res.status() == StatusCode::OK {
        let is_html = res
            .headers()
            .get(header::CONTENT_TYPE)
            .and_then(|v| v.to_str().ok())
            .is_some_and(|ct| ct.to_ascii_lowercase().starts_with("text/html"));

        if is_hashed_asset && !is_html {
            res.headers_mut().insert(
                header::CACHE_CONTROL,
                HeaderValue::from_static("public, max-age=31536000, immutable"),
            );
        } else if is_html {
            res.headers_mut()
                .insert(header::CACHE_CONTROL, HeaderValue::from_static("no-cache"));
        }
    }

    res
}

pub fn build_router(state: AppState) -> Router {
    let api_v1 = Router::new()
        .route("/health/live", get(health::live))
        .route("/health/ready", get(health::ready))
        .route("/auth/login", post(auth::login))
        .route("/auth/logout", post(auth::logout))
        .route("/auth/me", get(auth::me))
        .route(
            "/categories",
            get(catalog::list_categories).post(catalog::create_category),
        )
        .route("/categories/:id", patch(catalog::update_category))
        .route(
            "/products",
            get(catalog::list_products).post(catalog::create_product),
        )
        .route("/products/lookup", get(catalog::lookup_product))
        .route(
            "/products/:id",
            get(catalog::get_product).patch(catalog::update_product),
        )
        .route("/inventory/adjustments", post(ledger::record_adjustment))
        .route("/inventory/ledger", get(ledger::list_ledger))
        .route("/dashboard/summary", get(ledger::dashboard_summary))
        .route(
            "/data-io/import/products",
            post(data_io::import_products).layer(DefaultBodyLimit::max(DATA_IO_MAX_IMPORT_BYTES)),
        )
        .route("/data-io/export/:target", get(data_io::export_data))
        .route("/audit-logs", get(audit::list_audit_logs))
        .route(
            "/admin/users",
            get(admin::list_users).post(admin::create_user),
        )
        .route("/admin/users/:id", patch(admin::update_user))
        .route(
            "/admin/api-keys",
            get(admin::list_api_keys).post(admin::create_api_key),
        )
        .route("/admin/api-keys/:id", delete(admin::revoke_api_key));

    let api_router = Router::new()
        .nest("/v1", api_v1)
        .fallback(api_not_found)
        .method_not_allowed_fallback(method_not_allowed);

    let router = if let Some(dist_dir) = state.config.frontend_dist_dir.clone() {
        let index_file = dist_dir.join("index.html");
        let spa_service = ServeDir::new(dist_dir).fallback(ServeFile::new(index_file));
        let spa_router = Router::new()
            .fallback_service(spa_service)
            .layer(from_fn(spa_cache_headers_middleware));
        Router::new().nest("/api", api_router).merge(spa_router)
    } else {
        Router::new()
            .nest("/api", api_router)
            .fallback(api_not_found)
    };

    router
        .method_not_allowed_fallback(method_not_allowed)
        .layer(from_fn_with_state(state.clone(), rate_limit_middleware))
        .layer(DefaultBodyLimit::max(DEFAULT_MAX_BODY_BYTES))
        .layer(build_cors_layer(&state.config.cors_allowed_origins))
        .layer(from_fn_with_state(
            state.clone(),
            security_headers_middleware,
        ))
        .layer(TraceLayer::new_for_http())
        .with_state(state)
}
