use crate::error::AppError;
use crate::guards::{AppJson, AppPath, AppQuery, AuthenticatedActor, RequireManager};
use crate::models::{CategoryResponse, ProductResponse};
use crate::services::{
    CatalogService, CategoriesListResponse, CreateCategoryRequest, CreateProductRequest,
    ProductListFilter, ProductListPage, UpdateCategoryRequest, UpdateProductRequest,
};
use crate::state::AppState;
use axum::extract::State;
use axum::http::StatusCode;
use axum::Json;
use serde::Deserialize;
use uuid::Uuid;

#[derive(Debug, Deserialize)]
pub struct ProductsQuery {
    pub search: Option<String>,
    pub category_id: Option<Uuid>,
    #[serde(default)]
    pub low_stock_only: bool,
    #[serde(default)]
    pub include_archived: bool,
    pub sort_by: Option<String>,
    pub sort_dir: Option<String>,
    pub limit: Option<i64>,
    pub offset: Option<i64>,
}

#[derive(Debug, Deserialize)]
pub struct ProductLookupQuery {
    pub code: String,
}

pub async fn list_categories(
    State(state): State<AppState>,
    AuthenticatedActor(_actor): AuthenticatedActor,
) -> Result<Json<CategoriesListResponse>, AppError> {
    let list = CatalogService::list_categories(&state.db).await?;
    Ok(Json(list))
}

pub async fn create_category(
    State(state): State<AppState>,
    RequireManager(actor): RequireManager,
    AppJson(payload): AppJson<CreateCategoryRequest>,
) -> Result<(StatusCode, Json<CategoryResponse>), AppError> {
    let created = CatalogService::create_category(&state.db, &actor, payload).await?;
    Ok((StatusCode::CREATED, Json(created)))
}

pub async fn update_category(
    State(state): State<AppState>,
    RequireManager(actor): RequireManager,
    AppPath(category_id): AppPath<Uuid>,
    AppJson(payload): AppJson<UpdateCategoryRequest>,
) -> Result<Json<CategoryResponse>, AppError> {
    let updated = CatalogService::update_category(&state.db, &actor, category_id, payload).await?;
    Ok(Json(updated))
}

pub async fn list_products(
    State(state): State<AppState>,
    AuthenticatedActor(actor): AuthenticatedActor,
    AppQuery(query): AppQuery<ProductsQuery>,
) -> Result<Json<ProductListPage>, AppError> {
    let filter = ProductListFilter {
        search: query.search,
        category_id: query.category_id,
        low_stock_only: query.low_stock_only,
        include_archived: query.include_archived,
        sort_by: query.sort_by,
        sort_dir: query.sort_dir,
        limit: query.limit,
        offset: query.offset,
    };
    let page =
        CatalogService::list_products(&state.db, &state.config.keyring, &actor, &filter).await?;
    Ok(Json(page))
}

pub async fn lookup_product(
    State(state): State<AppState>,
    AuthenticatedActor(actor): AuthenticatedActor,
    AppQuery(query): AppQuery<ProductLookupQuery>,
) -> Result<Json<ProductResponse>, AppError> {
    let product =
        CatalogService::lookup_product(&state.db, &state.config.keyring, &actor, &query.code)
            .await?;
    Ok(Json(product))
}

pub async fn get_product(
    State(state): State<AppState>,
    AuthenticatedActor(actor): AuthenticatedActor,
    AppPath(product_id): AppPath<Uuid>,
) -> Result<Json<ProductResponse>, AppError> {
    let product =
        CatalogService::get_product(&state.db, &state.config.keyring, &actor, product_id).await?;
    Ok(Json(product))
}

pub async fn create_product(
    State(state): State<AppState>,
    RequireManager(actor): RequireManager,
    AppJson(payload): AppJson<CreateProductRequest>,
) -> Result<(StatusCode, Json<ProductResponse>), AppError> {
    let created =
        CatalogService::create_product(&state.db, &state.config.keyring, &actor, payload).await?;
    Ok((StatusCode::CREATED, Json(created)))
}

pub async fn update_product(
    State(state): State<AppState>,
    RequireManager(actor): RequireManager,
    AppPath(product_id): AppPath<Uuid>,
    AppJson(payload): AppJson<UpdateProductRequest>,
) -> Result<Json<ProductResponse>, AppError> {
    let updated = CatalogService::update_product(
        &state.db,
        &state.config.keyring,
        &actor,
        product_id,
        payload,
    )
    .await?;
    Ok(Json(updated))
}
