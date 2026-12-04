pub mod audit;
pub mod bootstrap;
pub mod catalog;
pub mod data_io;
pub mod ledger;
pub mod seed;

pub use audit::{
    AuditEventInput, AuditLogFilter, AuditLogPage, AuditService, AuditVisibilityScope,
};
#[cfg(feature = "test-helpers")]
pub use bootstrap::insert_bootstrap_admin_in_tx;
pub use bootstrap::{bootstrap_initial_admin, BootstrapOutcome};
pub use catalog::{
    CatalogService, CategoriesListResponse, CategorySummaryResponse, CreateCategoryRequest,
    CreateProductRequest, PatchField, ProductListFilter, ProductListPage, UpdateCategoryRequest,
    UpdateProductRequest,
};
pub use data_io::{
    escape_csv_text_cell, format_csv_numeric_cell, parse_csv_records, write_csv_row,
    DataIoExportTarget, DataIoFormat, DataIoService, ExportPayload, ImportProductsResponse,
    ImportRowError, DATA_IO_MAX_IMPORT_BYTES, MAX_IMPORT_ROWS,
};
pub use ledger::{
    resolve_idempotency_key, validate_movement_reason, validate_reference_code,
    CategoryValuationItem, DashboardSummaryResponse, LedgerEntryItem, LedgerListFilter,
    LedgerListPage, LedgerService, LowStockItem, StockAdjustmentRequest, StockAdjustmentResponse,
};
#[cfg(feature = "test-helpers")]
pub use seed::seed_demo_warehouse_in_tx;
pub use seed::{seed_demo_warehouse, SeedOutcome};
