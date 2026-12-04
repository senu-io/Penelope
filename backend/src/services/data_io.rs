use crate::config::KeyRing;
use crate::error::AppError;
use crate::guards::ActorContext;
use crate::models::{
    round_line_valuation_eur, validate_movement_delta, validate_quantity, validate_unit_cost_eur,
    validate_unit_price_eur, AuditLogRecord, AuditLogResponse, BaseUnit, CurrencyCode,
    MovementType,
};
use crate::services::audit::{
    AuditEventInput, AuditService, AuditVisibilityScope, OPERATIONAL_ENTITY_TYPES,
};
use crate::services::catalog::{
    encrypt_product_notes, validate_barcode, validate_bin_location, validate_category_code,
    validate_notes, validate_product_description, validate_product_name, validate_sku,
    validate_unit_fractional_pair,
};
use crate::services::ledger::{validate_movement_reason, validate_reference_code};
use chrono::{DateTime, Utc};
use rust_decimal::Decimal;
use serde::{Deserialize, Serialize};
use serde_json::json;
use sqlx::PgPool;
use std::collections::{HashMap, HashSet};
use std::str::FromStr;
use uuid::Uuid;

pub const DATA_IO_MAX_IMPORT_BYTES: usize = 10 * 1024 * 1024;
pub const MAX_IMPORT_ROWS: usize = 10_000;
const MAX_REPORTED_ERRORS: usize = 200;

const REQUIRED_CSV_COLUMNS: [&str; 5] =
    ["sku", "name", "category_code", "base_unit", "bin_location"];
const KNOWN_CSV_COLUMNS: [&str; 15] = [
    "sku",
    "barcode",
    "name",
    "description",
    "category_code",
    "base_unit",
    "allow_fractional",
    "bin_location",
    "reorder_point",
    "unit_price_eur",
    "notes",
    "initial_quantity",
    "initial_unit_cost_eur",
    "initial_reference_code",
    "initial_reason",
];

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum DataIoFormat {
    Csv,
    Json,
}

impl DataIoFormat {
    pub fn as_str(&self) -> &'static str {
        match self {
            Self::Csv => "csv",
            Self::Json => "json",
        }
    }

    pub fn content_type(&self) -> &'static str {
        match self {
            Self::Csv => "text/csv; charset=utf-8",
            Self::Json => "application/json; charset=utf-8",
        }
    }

    pub fn extension(&self) -> &'static str {
        self.as_str()
    }
}

impl FromStr for DataIoFormat {
    type Err = AppError;

    fn from_str(s: &str) -> Result<Self, Self::Err> {
        match s.trim().to_ascii_lowercase().as_str() {
            "csv" => Ok(Self::Csv),
            "json" => Ok(Self::Json),
            _ => Err(AppError::validation(
                "INVALID_FORMAT",
                "format must be csv or json.",
            )),
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum DataIoExportTarget {
    Products,
    Ledger,
    Audit,
}

impl DataIoExportTarget {
    pub fn as_str(&self) -> &'static str {
        match self {
            Self::Products => "products",
            Self::Ledger => "ledger",
            Self::Audit => "audit",
        }
    }

    pub fn audit_action(&self) -> &'static str {
        match self {
            Self::Products => "data_io.export.products",
            Self::Ledger => "data_io.export.ledger",
            Self::Audit => "data_io.export.audit",
        }
    }
}

impl FromStr for DataIoExportTarget {
    type Err = AppError;

    fn from_str(s: &str) -> Result<Self, Self::Err> {
        match s.trim().to_ascii_lowercase().as_str() {
            "products" => Ok(Self::Products),
            "ledger" => Ok(Self::Ledger),
            "audit" => Ok(Self::Audit),
            _ => Err(AppError::validation(
                "INVALID_EXPORT_TARGET",
                "Export target must be one of: products, ledger, audit.",
            )),
        }
    }
}

#[derive(Debug, Clone, Serialize)]
pub struct ImportRowError {
    pub row: usize,
    pub field: String,
    pub code: String,
    pub message: String,
}

#[derive(Debug, Clone, Serialize)]
pub struct ImportProductsResponse {
    pub dry_run: bool,
    pub format: DataIoFormat,
    pub valid_rows: usize,
    pub created_count: usize,
    pub initial_movements: usize,
}

#[derive(Debug, Clone)]
pub struct ExportPayload {
    pub bytes: Vec<u8>,
    pub content_type: &'static str,
    pub filename: String,
    pub row_count: usize,
}

#[derive(Debug, Deserialize)]
struct RawImportProductRow {
    #[serde(default)]
    sku: String,
    barcode: Option<String>,
    #[serde(default)]
    name: String,
    #[serde(default)]
    description: String,
    #[serde(default)]
    category_code: String,
    #[serde(default)]
    base_unit: String,
    #[serde(default)]
    allow_fractional: Option<bool>,
    #[serde(default)]
    bin_location: String,
    reorder_point: Option<Decimal>,
    unit_price_eur: Option<Decimal>,
    notes: Option<String>,
    initial_quantity: Option<Decimal>,
    initial_unit_cost_eur: Option<Decimal>,
    initial_reference_code: Option<String>,
    initial_reason: Option<String>,
}

#[derive(Debug, Deserialize)]
#[serde(untagged)]
enum JsonImportEnvelope {
    Array(Vec<RawImportProductRow>),
    Wrapped { items: Vec<RawImportProductRow> },
}

struct ParsedImportCandidate {
    row: usize,
    sku: String,
    barcode: Option<String>,
    name: String,
    description: String,
    category_code: String,
    base_unit: String,
    allow_fractional_raw: Option<String>,
    allow_fractional_bool: Option<bool>,
    bin_location: String,
    reorder_point_raw: Option<String>,
    reorder_point_dec: Option<Decimal>,
    unit_price_raw: Option<String>,
    unit_price_dec: Option<Decimal>,
    notes: Option<String>,
    initial_qty_raw: Option<String>,
    initial_qty_dec: Option<Decimal>,
    initial_cost_raw: Option<String>,
    initial_cost_dec: Option<Decimal>,
    initial_reference_code: Option<String>,
    initial_reason: Option<String>,
}

struct ValidatedImportRow {
    row: usize,
    sku: String,
    barcode: Option<String>,
    name: String,
    description: String,
    category_id: Uuid,
    base_unit: BaseUnit,
    allow_fractional: bool,
    bin_location: String,
    reorder_point: Decimal,
    unit_price_eur: Decimal,
    notes: Option<String>,
    initial_stock: Option<(Decimal, Decimal, Option<String>, String)>,
}

#[derive(sqlx::FromRow)]
struct CategoryCodeRow {
    id: Uuid,
    code: String,
}

#[derive(sqlx::FromRow)]
struct ProductExportRow {
    id: Uuid,
    sku: String,
    barcode: Option<String>,
    name: String,
    description: String,
    category_code: String,
    category_name: String,
    base_unit: String,
    allow_fractional: bool,
    bin_location: String,
    quantity_on_hand: Decimal,
    reorder_point: Decimal,
    currency_code: String,
    total_cost_basis_eur: Decimal,
    unit_cost_eur: Decimal,
    unit_price_eur: Decimal,
    has_encrypted_notes: bool,
    is_archived: bool,
    updated_at: DateTime<Utc>,
    created_at: DateTime<Utc>,
}

#[derive(Debug, Clone, Serialize)]
struct ProductExportDto {
    id: Uuid,
    sku: String,
    barcode: Option<String>,
    name: String,
    description: String,
    category_code: String,
    category_name: String,
    base_unit: BaseUnit,
    allow_fractional: bool,
    bin_location: String,
    #[serde(with = "rust_decimal::serde::str")]
    quantity_on_hand: Decimal,
    #[serde(with = "rust_decimal::serde::str")]
    reorder_point: Decimal,
    currency_code: CurrencyCode,
    #[serde(with = "rust_decimal::serde::str")]
    total_cost_basis_eur: Decimal,
    #[serde(with = "rust_decimal::serde::str")]
    line_valuation_eur: Decimal,
    #[serde(with = "rust_decimal::serde::str")]
    unit_cost_eur: Decimal,
    #[serde(with = "rust_decimal::serde::str")]
    unit_price_eur: Decimal,
    has_encrypted_notes: bool,
    is_archived: bool,
    updated_at: DateTime<Utc>,
    created_at: DateTime<Utc>,
}

#[derive(sqlx::FromRow)]
struct LedgerExportRow {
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
struct LedgerExportDto {
    id: Uuid,
    idempotency_key: Uuid,
    product_id: Uuid,
    sku: String,
    product_name: String,
    base_unit: BaseUnit,
    movement_type: MovementType,
    #[serde(with = "rust_decimal::serde::str")]
    previous_qty: Decimal,
    #[serde(with = "rust_decimal::serde::str")]
    delta: Decimal,
    #[serde(with = "rust_decimal::serde::str")]
    new_qty: Decimal,
    currency_code: CurrencyCode,
    #[serde(with = "rust_decimal::serde::str")]
    total_cost_basis_eur_snapshot: Decimal,
    #[serde(with = "rust_decimal::serde::str")]
    unit_cost_eur_snapshot: Decimal,
    reference_code: Option<String>,
    reason: String,
    actor_user_id: Option<Uuid>,
    actor_api_key_id: Option<Uuid>,
    created_at: DateTime<Utc>,
}

pub fn parse_csv_records(input: &str) -> Result<Vec<(usize, Vec<String>)>, AppError> {
    let content = input.strip_prefix('\u{FEFF}').unwrap_or(input);
    let mut chars = content.chars().peekable();
    let mut records: Vec<(usize, Vec<String>)> = Vec::new();
    let mut current_row: Vec<String> = Vec::new();
    let mut field = String::new();
    let mut in_quotes = false;
    let mut field_just_closed_quote = false;
    let mut line_num: usize = 1;
    let mut row_start_line: usize = 1;
    let mut at_field_start = true;

    while let Some(ch) = chars.next() {
        if in_quotes {
            if ch == '"' {
                if chars.peek() == Some(&'"') {
                    chars.next();
                    field.push('"');
                } else {
                    in_quotes = false;
                    field_just_closed_quote = true;
                }
            } else {
                if ch == '\n' {
                    line_num += 1;
                }
                field.push(ch);
            }
            continue;
        }

        if field_just_closed_quote {
            match ch {
                ',' => {
                    current_row.push(std::mem::take(&mut field));
                    field_just_closed_quote = false;
                    at_field_start = true;
                }
                '\r' => {
                    if chars.peek() == Some(&'\n') {
                        chars.next();
                    }
                    current_row.push(std::mem::take(&mut field));
                    push_csv_record(&mut records, row_start_line, &mut current_row);
                    line_num += 1;
                    row_start_line = line_num;
                    field_just_closed_quote = false;
                    at_field_start = true;
                }
                '\n' => {
                    current_row.push(std::mem::take(&mut field));
                    push_csv_record(&mut records, row_start_line, &mut current_row);
                    line_num += 1;
                    row_start_line = line_num;
                    field_just_closed_quote = false;
                    at_field_start = true;
                }
                _ => {
                    return Err(AppError::validation(
                        "INVALID_CSV",
                        format!("Unexpected character after closing quote on line {line_num}."),
                    ));
                }
            }
            continue;
        }

        match ch {
            '"' if at_field_start => {
                in_quotes = true;
                at_field_start = false;
            }
            '"' => {
                return Err(AppError::validation(
                    "INVALID_CSV",
                    format!("Unescaped quote inside unquoted field on line {line_num}."),
                ));
            }
            ',' => {
                current_row.push(std::mem::take(&mut field));
                at_field_start = true;
            }
            '\r' => {
                if chars.peek() == Some(&'\n') {
                    chars.next();
                }
                current_row.push(std::mem::take(&mut field));
                push_csv_record(&mut records, row_start_line, &mut current_row);
                line_num += 1;
                row_start_line = line_num;
                at_field_start = true;
            }
            '\n' => {
                current_row.push(std::mem::take(&mut field));
                push_csv_record(&mut records, row_start_line, &mut current_row);
                line_num += 1;
                row_start_line = line_num;
                at_field_start = true;
            }
            other => {
                field.push(other);
                at_field_start = false;
            }
        }
    }

    if in_quotes {
        return Err(AppError::validation(
            "INVALID_CSV",
            format!("Unterminated quoted field starting on line {row_start_line}."),
        ));
    }

    if !at_field_start || !current_row.is_empty() || field_just_closed_quote {
        current_row.push(field);
        push_csv_record(&mut records, row_start_line, &mut current_row);
    }

    Ok(records)
}

fn push_csv_record(
    records: &mut Vec<(usize, Vec<String>)>,
    row_line: usize,
    current_row: &mut Vec<String>,
) {
    let row = std::mem::take(current_row);
    let is_blank = row.iter().all(|cell| cell.trim().is_empty());
    if !is_blank {
        records.push((row_line, row));
    }
}

// neutralize spreadsheet formula triggers per SEC-FILE-01 and apply rfc 4180 quoting
pub fn escape_csv_text_cell(raw: &str) -> String {
    let trimmed_start = raw.trim_start();
    let is_formula_risk = raw.starts_with(['=', '+', '-', '@', '\t', '\r'])
        || trimmed_start.starts_with(['=', '+', '-', '@']);

    if is_formula_risk {
        let escaped = raw.replace('"', "\"\"");
        return format!("\"'{escaped}\"");
    }

    if raw.contains([',', '"', '\n', '\r']) {
        let escaped = raw.replace('"', "\"\"");
        format!("\"{escaped}\"")
    } else {
        raw.to_string()
    }
}

pub fn format_csv_numeric_cell(raw: &str) -> String {
    raw.to_string()
}

pub fn write_csv_row(cells: &[String]) -> String {
    let mut line = cells.join(",");
    line.push_str("\r\n");
    line
}

fn parse_csv_bool(raw: &str) -> Result<bool, AppError> {
    match raw.trim().to_ascii_lowercase().as_str() {
        "" | "false" | "0" | "no" => Ok(false),
        "true" | "1" | "yes" => Ok(true),
        _ => Err(AppError::validation(
            "INVALID_BOOLEAN",
            "allow_fractional must be true or false.",
        )),
    }
}

fn parse_csv_decimal(raw: &str, field: &str) -> Result<Option<Decimal>, AppError> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Ok(None);
    }
    let dec = Decimal::from_str(trimmed).map_err(|_| {
        AppError::validation(
            "INVALID_DECIMAL",
            format!("{field} must be a valid decimal number."),
        )
    })?;
    Ok(Some(dec))
}

fn parse_csv_import_candidates(text: &str) -> Result<Vec<ParsedImportCandidate>, AppError> {
    let records = parse_csv_records(text)?;
    let Some((_header_line, header_cells)) = records.first() else {
        return Err(AppError::validation(
            "EMPTY_IMPORT",
            "Import payload contains no records.",
        ));
    };

    let mut header_map: HashMap<String, usize> = HashMap::new();
    for (idx, raw_name) in header_cells.iter().enumerate() {
        let name = raw_name.trim().to_ascii_lowercase();
        if name.is_empty() {
            return Err(AppError::validation(
                "INVALID_CSV_HEADERS",
                "CSV header contains an empty column name.",
            ));
        }
        if !KNOWN_CSV_COLUMNS.contains(&name.as_str()) {
            return Err(AppError::validation(
                "UNKNOWN_CSV_COLUMN",
                format!("Unsupported CSV column '{name}'."),
            ));
        }
        if header_map.insert(name.clone(), idx).is_some() {
            return Err(AppError::validation(
                "INVALID_CSV_HEADERS",
                format!("Duplicate CSV header column '{name}'."),
            ));
        }
    }

    for required in REQUIRED_CSV_COLUMNS {
        if !header_map.contains_key(required) {
            return Err(AppError::validation(
                "INVALID_CSV_HEADERS",
                format!("Missing required CSV header column '{required}'."),
            ));
        }
    }

    let data_rows = &records[1..];
    if data_rows.is_empty() {
        return Err(AppError::validation(
            "EMPTY_IMPORT",
            "CSV file contains headers but no product rows.",
        ));
    }
    if data_rows.len() > MAX_IMPORT_ROWS {
        return Err(AppError::validation(
            "IMPORT_ROW_LIMIT_EXCEEDED",
            format!("Import cannot exceed {MAX_IMPORT_ROWS} rows per request."),
        ));
    }

    let expected_cols = header_cells.len();
    let get_cell = |row: &[String], key: &str| -> Option<String> {
        header_map.get(key).and_then(|&i| row.get(i)).cloned()
    };

    let mut candidates = Vec::with_capacity(data_rows.len());
    for (line_no, row) in data_rows {
        if row.len() > expected_cols {
            return Err(AppError::validation(
                "INVALID_CSV",
                format!(
                    "CSV row on line {line_no} has {} columns, expected at most {expected_cols}.",
                    row.len()
                ),
            ));
        }

        candidates.push(ParsedImportCandidate {
            row: *line_no,
            sku: get_cell(row, "sku").unwrap_or_default(),
            barcode: get_cell(row, "barcode"),
            name: get_cell(row, "name").unwrap_or_default(),
            description: get_cell(row, "description").unwrap_or_default(),
            category_code: get_cell(row, "category_code").unwrap_or_default(),
            base_unit: get_cell(row, "base_unit").unwrap_or_default(),
            allow_fractional_raw: get_cell(row, "allow_fractional"),
            allow_fractional_bool: None,
            bin_location: get_cell(row, "bin_location").unwrap_or_default(),
            reorder_point_raw: get_cell(row, "reorder_point"),
            reorder_point_dec: None,
            unit_price_raw: get_cell(row, "unit_price_eur"),
            unit_price_dec: None,
            notes: get_cell(row, "notes"),
            initial_qty_raw: get_cell(row, "initial_quantity"),
            initial_qty_dec: None,
            initial_cost_raw: get_cell(row, "initial_unit_cost_eur"),
            initial_cost_dec: None,
            initial_reference_code: get_cell(row, "initial_reference_code"),
            initial_reason: get_cell(row, "initial_reason"),
        });
    }

    Ok(candidates)
}

fn parse_json_import_candidates(text: &str) -> Result<Vec<ParsedImportCandidate>, AppError> {
    let trimmed = text.strip_prefix('\u{FEFF}').unwrap_or(text).trim();
    if trimmed.is_empty() {
        return Err(AppError::validation(
            "EMPTY_IMPORT",
            "Import payload is empty.",
        ));
    }

    let envelope: JsonImportEnvelope = serde_json::from_str(trimmed).map_err(|_| {
        AppError::validation(
            "INVALID_JSON_IMPORT",
            "JSON import must be an array of product objects or an object with an 'items' array.",
        )
    })?;

    let rows = match envelope {
        JsonImportEnvelope::Array(items) | JsonImportEnvelope::Wrapped { items } => items,
    };

    if rows.is_empty() {
        return Err(AppError::validation(
            "EMPTY_IMPORT",
            "Import payload contains no product rows.",
        ));
    }
    if rows.len() > MAX_IMPORT_ROWS {
        return Err(AppError::validation(
            "IMPORT_ROW_LIMIT_EXCEEDED",
            format!("Import cannot exceed {MAX_IMPORT_ROWS} rows per request."),
        ));
    }

    Ok(rows
        .into_iter()
        .enumerate()
        .map(|(idx, raw)| ParsedImportCandidate {
            row: idx + 1,
            sku: raw.sku,
            barcode: raw.barcode,
            name: raw.name,
            description: raw.description,
            category_code: raw.category_code,
            base_unit: raw.base_unit,
            allow_fractional_raw: None,
            allow_fractional_bool: raw.allow_fractional,
            bin_location: raw.bin_location,
            reorder_point_raw: None,
            reorder_point_dec: raw.reorder_point,
            unit_price_raw: None,
            unit_price_dec: raw.unit_price_eur,
            notes: raw.notes,
            initial_qty_raw: None,
            initial_qty_dec: raw.initial_quantity,
            initial_cost_raw: None,
            initial_cost_dec: raw.initial_unit_cost_eur,
            initial_reference_code: raw.initial_reference_code,
            initial_reason: raw.initial_reason,
        })
        .collect())
}

fn push_err(errors: &mut Vec<ImportRowError>, row: usize, field: &str, err: AppError) {
    if errors.len() >= MAX_REPORTED_ERRORS {
        return;
    }
    let (_, code, message, _) = err.to_error_payload();
    errors.push(ImportRowError {
        row,
        field: field.to_string(),
        code,
        message,
    });
}

fn push_custom_err(
    errors: &mut Vec<ImportRowError>,
    row: usize,
    field: &str,
    code: &str,
    message: impl Into<String>,
) {
    if errors.len() >= MAX_REPORTED_ERRORS {
        return;
    }
    errors.push(ImportRowError {
        row,
        field: field.to_string(),
        code: code.to_string(),
        message: message.into(),
    });
}

pub struct DataIoService;

impl DataIoService {
    pub async fn import_products(
        pool: &PgPool,
        keyring: &KeyRing,
        actor: &ActorContext,
        format: DataIoFormat,
        dry_run: bool,
        raw_bytes: &[u8],
    ) -> Result<ImportProductsResponse, AppError> {
        let text = std::str::from_utf8(raw_bytes).map_err(|_| {
            AppError::validation("INVALID_UTF8", "Import payload must be valid UTF-8 text.")
        })?;

        let candidates = match format {
            DataIoFormat::Csv => parse_csv_import_candidates(text)?,
            DataIoFormat::Json => parse_json_import_candidates(text)?,
        };

        let categories =
            sqlx::query_as::<_, CategoryCodeRow>("SELECT id, code FROM public.categories")
                .fetch_all(pool)
                .await?;
        let cat_map: HashMap<String, Uuid> = categories
            .into_iter()
            .map(|c| (c.code.to_ascii_uppercase(), c.id))
            .collect();

        let mut errors: Vec<ImportRowError> = Vec::new();
        let mut validated: Vec<ValidatedImportRow> = Vec::with_capacity(candidates.len());
        let mut seen_skus: HashSet<String> = HashSet::new();
        let mut seen_barcodes: HashSet<String> = HashSet::new();

        for item in candidates {
            let row = item.row;
            let row_err_start = errors.len();

            let sku = match validate_sku(&item.sku) {
                Ok(v) => {
                    if !seen_skus.insert(v.clone()) {
                        push_custom_err(
                            &mut errors,
                            row,
                            "sku",
                            "DUPLICATE_SKU_IN_FILE",
                            format!("Duplicate SKU '{v}' within import payload."),
                        );
                    }
                    Some(v)
                }
                Err(e) => {
                    push_err(&mut errors, row, "sku", e);
                    None
                }
            };

            let barcode = match validate_barcode(item.barcode.as_deref()) {
                Ok(opt) => {
                    if let Some(ref b) = opt {
                        if !seen_barcodes.insert(b.clone()) {
                            push_custom_err(
                                &mut errors,
                                row,
                                "barcode",
                                "DUPLICATE_BARCODE_IN_FILE",
                                format!("Duplicate barcode '{b}' within import payload."),
                            );
                        }
                    }
                    Some(opt)
                }
                Err(e) => {
                    push_err(&mut errors, row, "barcode", e);
                    None
                }
            };

            let name = match validate_product_name(&item.name) {
                Ok(v) => Some(v),
                Err(e) => {
                    push_err(&mut errors, row, "name", e);
                    None
                }
            };

            let description = match validate_product_description(&item.description) {
                Ok(v) => Some(v),
                Err(e) => {
                    push_err(&mut errors, row, "description", e);
                    None
                }
            };

            let category_id = match validate_category_code(&item.category_code) {
                Ok(code) => match cat_map.get(&code) {
                    Some(&id) => Some(id),
                    None => {
                        push_custom_err(
                            &mut errors,
                            row,
                            "category_code",
                            "CATEGORY_NOT_FOUND",
                            format!("Category code '{code}' does not exist."),
                        );
                        None
                    }
                },
                Err(e) => {
                    push_err(&mut errors, row, "category_code", e);
                    None
                }
            };

            let base_unit = match BaseUnit::from_str(&item.base_unit) {
                Ok(v) => Some(v),
                Err(e) => {
                    push_err(&mut errors, row, "base_unit", e);
                    None
                }
            };

            let allow_fractional = if let Some(b) = item.allow_fractional_bool {
                Some(b)
            } else if let Some(ref raw) = item.allow_fractional_raw {
                match parse_csv_bool(raw) {
                    Ok(b) => Some(b),
                    Err(e) => {
                        push_err(&mut errors, row, "allow_fractional", e);
                        None
                    }
                }
            } else {
                Some(false)
            };

            if let (Some(bu), Some(af)) = (base_unit, allow_fractional) {
                if let Err(e) = validate_unit_fractional_pair(bu, af) {
                    push_err(&mut errors, row, "allow_fractional", e);
                }
            }

            let bin_location = match validate_bin_location(&item.bin_location) {
                Ok(v) => Some(v),
                Err(e) => {
                    push_err(&mut errors, row, "bin_location", e);
                    None
                }
            };

            let reorder_dec = if let Some(d) = item.reorder_point_dec {
                Ok(Some(d))
            } else if let Some(ref raw) = item.reorder_point_raw {
                parse_csv_decimal(raw, "reorder_point")
            } else {
                Ok(None)
            };
            let reorder_point = match (reorder_dec, allow_fractional) {
                (Ok(opt), Some(af)) => {
                    match validate_quantity(opt.unwrap_or_else(|| Decimal::from(10)), af) {
                        Ok(v) => Some(v),
                        Err(e) => {
                            push_err(&mut errors, row, "reorder_point", e);
                            None
                        }
                    }
                }
                (Err(e), _) => {
                    push_err(&mut errors, row, "reorder_point", e);
                    None
                }
                _ => None,
            };

            let price_dec = if let Some(d) = item.unit_price_dec {
                Ok(Some(d))
            } else if let Some(ref raw) = item.unit_price_raw {
                parse_csv_decimal(raw, "unit_price_eur")
            } else {
                Ok(None)
            };
            let unit_price_eur = match price_dec {
                Ok(opt) => match validate_unit_price_eur(opt.unwrap_or(Decimal::ZERO)) {
                    Ok(v) => Some(v),
                    Err(e) => {
                        push_err(&mut errors, row, "unit_price_eur", e);
                        None
                    }
                },
                Err(e) => {
                    push_err(&mut errors, row, "unit_price_eur", e);
                    None
                }
            };

            let notes = match validate_notes(item.notes.as_deref()) {
                Ok(v) => Some(v),
                Err(e) => {
                    push_err(&mut errors, row, "notes", e);
                    None
                }
            };

            let init_qty_dec = if let Some(d) = item.initial_qty_dec {
                Ok(Some(d))
            } else if let Some(ref raw) = item.initial_qty_raw {
                parse_csv_decimal(raw, "initial_quantity")
            } else {
                Ok(None)
            };
            let init_cost_dec = if let Some(d) = item.initial_cost_dec {
                Ok(Some(d))
            } else if let Some(ref raw) = item.initial_cost_raw {
                parse_csv_decimal(raw, "initial_unit_cost_eur")
            } else {
                Ok(None)
            };

            let mut initial_stock = None;
            match (init_qty_dec, init_cost_dec, allow_fractional) {
                (Err(e), _, _) => push_err(&mut errors, row, "initial_quantity", e),
                (_, Err(e), _) => push_err(&mut errors, row, "initial_unit_cost_eur", e),
                (Ok(Some(qty)), Ok(cost_opt), Some(af)) => match validate_quantity(qty, af) {
                    Ok(norm_qty) if norm_qty.is_zero() => {
                        if cost_opt.is_some() {
                            push_custom_err(
                                &mut errors,
                                row,
                                "initial_unit_cost_eur",
                                "INITIAL_QUANTITY_REQUIRED",
                                "initial_unit_cost_eur requires a positive initial_quantity.",
                            );
                        }
                    }
                    Ok(norm_qty) => {
                        let delta_res = validate_movement_delta(norm_qty, af);
                        let cost_res = match cost_opt {
                            Some(c) => validate_unit_cost_eur(c),
                            None => Err(AppError::validation(
                                "INBOUND_COST_REQUIRED",
                                "initial_unit_cost_eur is required when initial_quantity > 0.",
                            )),
                        };
                        let ref_res =
                            validate_reference_code(item.initial_reference_code.as_deref());
                        let reason_res = match item.initial_reason.as_deref().map(str::trim) {
                            Some(r) if !r.is_empty() => validate_movement_reason(r),
                            _ => Ok("Initial stock from bulk import".to_string()),
                        };

                        match (delta_res, cost_res, ref_res, reason_res) {
                            (Ok(d), Ok(c), Ok(rf), Ok(rs)) => {
                                initial_stock = Some((d, c, rf, rs));
                            }
                            (d_r, c_r, rf_r, rs_r) => {
                                if let Err(e) = d_r {
                                    push_err(&mut errors, row, "initial_quantity", e);
                                }
                                if let Err(e) = c_r {
                                    push_err(&mut errors, row, "initial_unit_cost_eur", e);
                                }
                                if let Err(e) = rf_r {
                                    push_err(&mut errors, row, "initial_reference_code", e);
                                }
                                if let Err(e) = rs_r {
                                    push_err(&mut errors, row, "initial_reason", e);
                                }
                            }
                        }
                    }
                    Err(e) => push_err(&mut errors, row, "initial_quantity", e),
                },
                (Ok(None), Ok(Some(_)), _) => {
                    push_custom_err(
                        &mut errors,
                        row,
                        "initial_unit_cost_eur",
                        "INITIAL_QUANTITY_REQUIRED",
                        "initial_unit_cost_eur requires a positive initial_quantity.",
                    );
                }
                _ => {}
            }

            if errors.len() == row_err_start {
                if let (
                    Some(sku),
                    Some(barcode),
                    Some(name),
                    Some(description),
                    Some(category_id),
                    Some(base_unit),
                    Some(allow_fractional),
                    Some(bin_location),
                    Some(reorder_point),
                    Some(unit_price_eur),
                    Some(notes),
                ) = (
                    sku,
                    barcode,
                    name,
                    description,
                    category_id,
                    base_unit,
                    allow_fractional,
                    bin_location,
                    reorder_point,
                    unit_price_eur,
                    notes,
                ) {
                    validated.push(ValidatedImportRow {
                        row,
                        sku,
                        barcode,
                        name,
                        description,
                        category_id,
                        base_unit,
                        allow_fractional,
                        bin_location,
                        reorder_point,
                        unit_price_eur,
                        notes,
                        initial_stock,
                    });
                }
            }
        }

        // check existing database conflicts for all syntactically valid skus and barcodes
        let candidate_skus: Vec<String> = validated.iter().map(|v| v.sku.clone()).collect();
        if !candidate_skus.is_empty() {
            let existing_skus: Vec<String> =
                sqlx::query_scalar("SELECT sku FROM public.products WHERE sku = ANY($1)")
                    .bind(&candidate_skus)
                    .fetch_all(pool)
                    .await?;
            let existing_sku_set: HashSet<String> = existing_skus.into_iter().collect();
            for item in &validated {
                if existing_sku_set.contains(&item.sku) {
                    push_custom_err(
                        &mut errors,
                        item.row,
                        "sku",
                        "SKU_ALREADY_EXISTS",
                        format!("SKU '{}' already exists in the catalog.", item.sku),
                    );
                }
            }
        }

        let candidate_barcodes: Vec<String> =
            validated.iter().filter_map(|v| v.barcode.clone()).collect();
        if !candidate_barcodes.is_empty() {
            let existing_barcodes: Vec<String> =
                sqlx::query_scalar("SELECT barcode FROM public.products WHERE barcode = ANY($1)")
                    .bind(&candidate_barcodes)
                    .fetch_all(pool)
                    .await?;
            let existing_bc_set: HashSet<String> = existing_barcodes.into_iter().collect();
            for item in &validated {
                if let Some(ref bc) = item.barcode {
                    if existing_bc_set.contains(bc) {
                        push_custom_err(
                            &mut errors,
                            item.row,
                            "barcode",
                            "BARCODE_ALREADY_EXISTS",
                            format!("Barcode '{bc}' already exists in the catalog."),
                        );
                    }
                }
            }
        }

        if !errors.is_empty() {
            errors.sort_by_key(|e| e.row);
            return Err(AppError::validation_with_details(
                "IMPORT_VALIDATION_FAILED",
                "Import contains validation errors. No records were created.",
                json!({ "errors": errors }),
            ));
        }

        let valid_rows = validated.len();
        if dry_run {
            return Ok(ImportProductsResponse {
                dry_run: true,
                format,
                valid_rows,
                created_count: 0,
                initial_movements: 0,
            });
        }

        let mut tx = pool.begin().await?;
        let mut initial_movements: usize = 0;
        let mut encrypted_notes_count: usize = 0;

        for item in &validated {
            let product_id = Uuid::new_v4();
            let encrypted_notes =
                encrypt_product_notes(keyring, product_id, item.notes.as_deref())?;
            if encrypted_notes.is_some() {
                encrypted_notes_count += 1;
            }

            sqlx::query(
                r#"
                INSERT INTO public.products (
                    id, sku, barcode, name, description, category_id,
                    base_unit, allow_fractional, bin_location, reorder_point,
                    currency_code, unit_price_eur, encrypted_notes, is_archived
                )
                VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, 'EUR', $11, $12, FALSE)
                "#,
            )
            .bind(product_id)
            .bind(&item.sku)
            .bind(&item.barcode)
            .bind(&item.name)
            .bind(&item.description)
            .bind(item.category_id)
            .bind(item.base_unit.as_str())
            .bind(item.allow_fractional)
            .bind(&item.bin_location)
            .bind(item.reorder_point)
            .bind(item.unit_price_eur)
            .bind(&encrypted_notes)
            .execute(&mut *tx)
            .await?;

            if let Some((delta, unit_cost, ref ref_code, ref reason)) = item.initial_stock {
                sqlx::query(
                    "SELECT id FROM public.record_stock_movement($1, $2, 'initial', $3, $4, $5, $6, $7, $8, $9, $10)",
                )
                .bind(Uuid::new_v4())
                .bind(product_id)
                .bind(delta)
                .bind(unit_cost)
                .bind(ref_code)
                .bind(reason)
                .bind(actor.audit_user_id())
                .bind(actor.audit_api_key_id())
                .bind(actor.actor_label())
                .bind(&actor.ip_address)
                .fetch_one(&mut *tx)
                .await?;
                initial_movements += 1;
            }
        }

        AuditService::record_event(
            &mut tx,
            &AuditEventInput {
                actor_user_id: actor.audit_user_id(),
                actor_api_key_id: actor.audit_api_key_id(),
                actor_label: actor.actor_label(),
                action: "data_io.import.products".to_string(),
                entity_type: "data_io".to_string(),
                entity_id: None,
                ip_address: actor.ip_address.clone(),
                details: json!({
                    "format": format.as_str(),
                    "created_count": valid_rows,
                    "initial_movements": initial_movements,
                    "encrypted_notes_count": encrypted_notes_count
                }),
            },
        )
        .await?;

        tx.commit().await?;

        Ok(ImportProductsResponse {
            dry_run: false,
            format,
            valid_rows,
            created_count: valid_rows,
            initial_movements,
        })
    }

    pub async fn export_data(
        pool: &PgPool,
        actor: &ActorContext,
        target: DataIoExportTarget,
        format: DataIoFormat,
        include_archived: bool,
    ) -> Result<ExportPayload, AppError> {
        let filename = format!(
            "penelope_{}_{}.{}",
            target.as_str(),
            Utc::now().format("%Y%m%d"),
            format.extension()
        );

        let (bytes, row_count, audit_details) = match target {
            DataIoExportTarget::Products => {
                let (b, count) = export_products(pool, format, include_archived).await?;
                (
                    b,
                    count,
                    json!({
                        "format": format.as_str(),
                        "row_count": count,
                        "include_archived": include_archived
                    }),
                )
            }
            DataIoExportTarget::Ledger => {
                let (b, count) = export_ledger(pool, format).await?;
                (
                    b,
                    count,
                    json!({
                        "format": format.as_str(),
                        "row_count": count
                    }),
                )
            }
            DataIoExportTarget::Audit => {
                let scope = actor.audit_visibility_scope().ok_or_else(|| {
                    AppError::forbidden(
                        "Manager or Admin permissions required to export audit logs.",
                    )
                })?;
                let (b, count) = export_audit(pool, scope, format).await?;
                let scope_str = match scope {
                    AuditVisibilityScope::Full => "full",
                    AuditVisibilityScope::Operational => "operational",
                };
                (
                    b,
                    count,
                    json!({
                        "format": format.as_str(),
                        "row_count": count,
                        "scope": scope_str
                    }),
                )
            }
        };

        AuditService::record_standalone_event(
            pool,
            &AuditEventInput {
                actor_user_id: actor.audit_user_id(),
                actor_api_key_id: actor.audit_api_key_id(),
                actor_label: actor.actor_label(),
                action: target.audit_action().to_string(),
                entity_type: "data_io".to_string(),
                entity_id: None,
                ip_address: actor.ip_address.clone(),
                details: audit_details,
            },
        )
        .await?;

        Ok(ExportPayload {
            bytes,
            content_type: format.content_type(),
            filename,
            row_count,
        })
    }
}

async fn export_products(
    pool: &PgPool,
    format: DataIoFormat,
    include_archived: bool,
) -> Result<(Vec<u8>, usize), AppError> {
    // never select encrypted_notes bytes in bulk exports; emit boolean flag only
    let rows = sqlx::query_as::<_, ProductExportRow>(
        r#"
        SELECT
            p.id,
            p.sku,
            p.barcode,
            p.name,
            p.description,
            c.code AS category_code,
            c.name AS category_name,
            p.base_unit,
            p.allow_fractional,
            p.bin_location,
            p.quantity_on_hand,
            p.reorder_point,
            p.currency_code,
            p.total_cost_basis_eur,
            p.unit_cost_eur,
            p.unit_price_eur,
            (p.encrypted_notes IS NOT NULL) AS has_encrypted_notes,
            p.is_archived,
            p.updated_at,
            p.created_at
        FROM public.products p
        JOIN public.categories c ON c.id = p.category_id
        WHERE ($1 OR p.is_archived = FALSE)
        ORDER BY p.sku ASC, p.id ASC
        "#,
    )
    .bind(include_archived)
    .fetch_all(pool)
    .await?;

    let mut dtos = Vec::with_capacity(rows.len());
    for r in rows {
        let base_unit = BaseUnit::from_str(&r.base_unit).map_err(|_| {
            AppError::internal(format!("unexpected base_unit in db: {}", r.base_unit))
        })?;
        let currency_code = CurrencyCode::from_str(&r.currency_code).map_err(|_| {
            AppError::internal(format!(
                "unexpected currency_code in db: {}",
                r.currency_code
            ))
        })?;
        dtos.push(ProductExportDto {
            id: r.id,
            sku: r.sku,
            barcode: r.barcode,
            name: r.name,
            description: r.description,
            category_code: r.category_code,
            category_name: r.category_name,
            base_unit,
            allow_fractional: r.allow_fractional,
            bin_location: r.bin_location,
            quantity_on_hand: r.quantity_on_hand,
            reorder_point: r.reorder_point,
            currency_code,
            total_cost_basis_eur: r.total_cost_basis_eur,
            line_valuation_eur: round_line_valuation_eur(r.total_cost_basis_eur),
            unit_cost_eur: r.unit_cost_eur,
            unit_price_eur: r.unit_price_eur,
            has_encrypted_notes: r.has_encrypted_notes,
            is_archived: r.is_archived,
            updated_at: r.updated_at,
            created_at: r.created_at,
        });
    }

    let count = dtos.len();
    match format {
        DataIoFormat::Json => {
            let bytes = serde_json::to_vec_pretty(&json!({ "items": dtos, "total": count }))
                .map_err(|e| {
                    AppError::internal(format!("failed to serialize products json: {e}"))
                })?;
            Ok((bytes, count))
        }
        DataIoFormat::Csv => {
            let mut out = String::new();
            out.push_str(&write_csv_row(
                &[
                    "id",
                    "sku",
                    "barcode",
                    "name",
                    "description",
                    "category_code",
                    "category_name",
                    "base_unit",
                    "allow_fractional",
                    "bin_location",
                    "quantity_on_hand",
                    "reorder_point",
                    "currency_code",
                    "total_cost_basis_eur",
                    "line_valuation_eur",
                    "unit_cost_eur",
                    "unit_price_eur",
                    "has_encrypted_notes",
                    "is_archived",
                    "updated_at",
                    "created_at",
                ]
                .map(ToString::to_string),
            ));
            for d in &dtos {
                out.push_str(&write_csv_row(&[
                    format_csv_numeric_cell(&d.id.to_string()),
                    escape_csv_text_cell(&d.sku),
                    escape_csv_text_cell(d.barcode.as_deref().unwrap_or("")),
                    escape_csv_text_cell(&d.name),
                    escape_csv_text_cell(&d.description),
                    escape_csv_text_cell(&d.category_code),
                    escape_csv_text_cell(&d.category_name),
                    format_csv_numeric_cell(d.base_unit.as_str()),
                    format_csv_numeric_cell(&d.allow_fractional.to_string()),
                    escape_csv_text_cell(&d.bin_location),
                    format_csv_numeric_cell(&d.quantity_on_hand.to_string()),
                    format_csv_numeric_cell(&d.reorder_point.to_string()),
                    format_csv_numeric_cell(d.currency_code.as_str()),
                    format_csv_numeric_cell(&d.total_cost_basis_eur.to_string()),
                    format_csv_numeric_cell(&d.line_valuation_eur.to_string()),
                    format_csv_numeric_cell(&d.unit_cost_eur.to_string()),
                    format_csv_numeric_cell(&d.unit_price_eur.to_string()),
                    format_csv_numeric_cell(&d.has_encrypted_notes.to_string()),
                    format_csv_numeric_cell(&d.is_archived.to_string()),
                    format_csv_numeric_cell(&d.updated_at.to_rfc3339()),
                    format_csv_numeric_cell(&d.created_at.to_rfc3339()),
                ]));
            }
            Ok((out.into_bytes(), count))
        }
    }
}

async fn export_ledger(pool: &PgPool, format: DataIoFormat) -> Result<(Vec<u8>, usize), AppError> {
    let rows = sqlx::query_as::<_, LedgerExportRow>(
        r#"
        SELECT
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
        FROM public.stock_ledger l
        JOIN public.products p ON p.id = l.product_id
        ORDER BY l.created_at DESC, l.id DESC
        "#,
    )
    .fetch_all(pool)
    .await?;

    let mut dtos = Vec::with_capacity(rows.len());
    for r in rows {
        let base_unit = BaseUnit::from_str(&r.base_unit).map_err(|_| {
            AppError::internal(format!("unexpected base_unit in db: {}", r.base_unit))
        })?;
        let movement_type = MovementType::from_str(&r.movement_type).map_err(|_| {
            AppError::internal(format!(
                "unexpected movement_type in db: {}",
                r.movement_type
            ))
        })?;
        let currency_code = CurrencyCode::from_str(&r.currency_code).map_err(|_| {
            AppError::internal(format!(
                "unexpected currency_code in db: {}",
                r.currency_code
            ))
        })?;
        dtos.push(LedgerExportDto {
            id: r.id,
            idempotency_key: r.idempotency_key,
            product_id: r.product_id,
            sku: r.sku,
            product_name: r.product_name,
            base_unit,
            movement_type,
            previous_qty: r.previous_qty,
            delta: r.delta,
            new_qty: r.new_qty,
            currency_code,
            total_cost_basis_eur_snapshot: r.total_cost_basis_eur_snapshot,
            unit_cost_eur_snapshot: r.unit_cost_eur_snapshot,
            reference_code: r.reference_code,
            reason: r.reason,
            actor_user_id: r.actor_user_id,
            actor_api_key_id: r.actor_api_key_id,
            created_at: r.created_at,
        });
    }

    let count = dtos.len();
    match format {
        DataIoFormat::Json => {
            let bytes = serde_json::to_vec_pretty(&json!({ "items": dtos, "total": count }))
                .map_err(|e| AppError::internal(format!("failed to serialize ledger json: {e}")))?;
            Ok((bytes, count))
        }
        DataIoFormat::Csv => {
            let mut out = String::new();
            out.push_str(&write_csv_row(
                &[
                    "id",
                    "idempotency_key",
                    "product_id",
                    "sku",
                    "product_name",
                    "base_unit",
                    "movement_type",
                    "previous_qty",
                    "delta",
                    "new_qty",
                    "currency_code",
                    "total_cost_basis_eur_snapshot",
                    "unit_cost_eur_snapshot",
                    "reference_code",
                    "reason",
                    "actor_user_id",
                    "actor_api_key_id",
                    "created_at",
                ]
                .map(ToString::to_string),
            ));
            for d in &dtos {
                out.push_str(&write_csv_row(&[
                    format_csv_numeric_cell(&d.id.to_string()),
                    format_csv_numeric_cell(&d.idempotency_key.to_string()),
                    format_csv_numeric_cell(&d.product_id.to_string()),
                    escape_csv_text_cell(&d.sku),
                    escape_csv_text_cell(&d.product_name),
                    format_csv_numeric_cell(d.base_unit.as_str()),
                    format_csv_numeric_cell(d.movement_type.as_str()),
                    format_csv_numeric_cell(&d.previous_qty.to_string()),
                    format_csv_numeric_cell(&d.delta.to_string()),
                    format_csv_numeric_cell(&d.new_qty.to_string()),
                    format_csv_numeric_cell(d.currency_code.as_str()),
                    format_csv_numeric_cell(&d.total_cost_basis_eur_snapshot.to_string()),
                    format_csv_numeric_cell(&d.unit_cost_eur_snapshot.to_string()),
                    escape_csv_text_cell(d.reference_code.as_deref().unwrap_or("")),
                    escape_csv_text_cell(&d.reason),
                    format_csv_numeric_cell(
                        &d.actor_user_id.map(|u| u.to_string()).unwrap_or_default(),
                    ),
                    format_csv_numeric_cell(
                        &d.actor_api_key_id
                            .map(|u| u.to_string())
                            .unwrap_or_default(),
                    ),
                    format_csv_numeric_cell(&d.created_at.to_rfc3339()),
                ]));
            }
            Ok((out.into_bytes(), count))
        }
    }
}

async fn export_audit(
    pool: &PgPool,
    scope: AuditVisibilityScope,
    format: DataIoFormat,
) -> Result<(Vec<u8>, usize), AppError> {
    let records = match scope {
        AuditVisibilityScope::Full => {
            sqlx::query_as::<_, AuditLogRecord>(
                r#"
                SELECT
                    id, actor_user_id, actor_api_key_id, actor_label,
                    action, entity_type, entity_id, ip_address, details, created_at
                FROM public.audit_logs
                ORDER BY created_at DESC, id DESC
                "#,
            )
            .fetch_all(pool)
            .await?
        }
        AuditVisibilityScope::Operational => {
            sqlx::query_as::<_, AuditLogRecord>(
                r#"
                SELECT
                    id, actor_user_id, actor_api_key_id, actor_label,
                    action, entity_type, entity_id, ip_address, details, created_at
                FROM public.audit_logs
                WHERE entity_type = ANY($1)
                ORDER BY created_at DESC, id DESC
                "#,
            )
            .bind(&OPERATIONAL_ENTITY_TYPES[..])
            .fetch_all(pool)
            .await?
        }
    };

    let dtos: Vec<AuditLogResponse> = records.into_iter().map(AuditLogResponse::from).collect();
    let count = dtos.len();

    match format {
        DataIoFormat::Json => {
            let bytes = serde_json::to_vec_pretty(&json!({ "items": dtos, "total": count }))
                .map_err(|e| AppError::internal(format!("failed to serialize audit json: {e}")))?;
            Ok((bytes, count))
        }
        DataIoFormat::Csv => {
            let mut out = String::new();
            out.push_str(&write_csv_row(
                &[
                    "id",
                    "actor_user_id",
                    "actor_api_key_id",
                    "actor_label",
                    "action",
                    "entity_type",
                    "entity_id",
                    "ip_address",
                    "details",
                    "created_at",
                ]
                .map(ToString::to_string),
            ));
            for d in &dtos {
                let details_str =
                    serde_json::to_string(&d.details).unwrap_or_else(|_| "{}".to_string());
                out.push_str(&write_csv_row(&[
                    format_csv_numeric_cell(&d.id.to_string()),
                    format_csv_numeric_cell(
                        &d.actor_user_id.map(|u| u.to_string()).unwrap_or_default(),
                    ),
                    format_csv_numeric_cell(
                        &d.actor_api_key_id
                            .map(|u| u.to_string())
                            .unwrap_or_default(),
                    ),
                    escape_csv_text_cell(&d.actor_label),
                    escape_csv_text_cell(&d.action),
                    escape_csv_text_cell(&d.entity_type),
                    escape_csv_text_cell(d.entity_id.as_deref().unwrap_or("")),
                    escape_csv_text_cell(&d.ip_address),
                    escape_csv_text_cell(&details_str),
                    format_csv_numeric_cell(&d.created_at.to_rfc3339()),
                ]));
            }
            Ok((out.into_bytes(), count))
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_rfc4180_csv_with_bom_quotes_commas_and_multiline() {
        let csv = "\u{FEFF}sku,name,description\r\nHV-1,\"Bolt, M8\",\"Line 1\n\"\"Quoted\"\" line 2\"\r\n\r\nHV-2,Nut,Plain\n";
        let records = parse_csv_records(csv).expect("valid csv");
        assert_eq!(records.len(), 3);
        assert_eq!(records[0].0, 1);
        assert_eq!(records[0].1, vec!["sku", "name", "description"]);
        assert_eq!(records[1].0, 2);
        assert_eq!(
            records[1].1,
            vec!["HV-1", "Bolt, M8", "Line 1\n\"Quoted\" line 2"]
        );
        assert_eq!(records[2].0, 5);
        assert_eq!(records[2].1, vec!["HV-2", "Nut", "Plain"]);

        // unterminated quote fails cleanly
        assert!(parse_csv_records("sku,name\nHV-1,\"unclosed").is_err());
        // garbage after closing quote fails cleanly
        assert!(parse_csv_records("sku,name\nHV-1,\"bad\"trailing").is_err());
    }

    #[test]
    fn escapes_csv_formula_injection_and_preserves_numeric_cells() {
        assert_eq!(
            escape_csv_text_cell("=CMD|' /C calc'!A0"),
            "\"'=CMD|' /C calc'!A0\""
        );
        assert_eq!(escape_csv_text_cell("+1+1"), "\"'+1+1\"");
        assert_eq!(escape_csv_text_cell("-2+3"), "\"'-2+3\"");
        assert_eq!(escape_csv_text_cell("@SUM(A1:A2)"), "\"'@SUM(A1:A2)\"");
        assert_eq!(
            escape_csv_text_cell("  =HYPERLINK(\"x\")"),
            "\"'  =HYPERLINK(\"\"x\"\")\""
        );
        assert_eq!(escape_csv_text_cell("\t=1+1"), "\"'\t=1+1\"");
        assert_eq!(escape_csv_text_cell("\r=1+1"), "\"'\r=1+1\"");

        // normal text and rfc 4180 quoting
        assert_eq!(escape_csv_text_cell("Sealed Bearing"), "Sealed Bearing");
        assert_eq!(
            escape_csv_text_cell("Bearing, \"6204\""),
            "\"Bearing, \"\"6204\"\"\""
        );

        // numeric cells remain unprefixed
        assert_eq!(format_csv_numeric_cell("-4.0000"), "-4.0000");
        assert_eq!(format_csv_numeric_cell("125.50"), "125.50");
    }
}
