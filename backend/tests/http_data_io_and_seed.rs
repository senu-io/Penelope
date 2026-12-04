mod common;

use axum::body::{to_bytes, Body};
use axum::http::{header, Method, Request, StatusCode};
use penelope_backend::services::{parse_csv_records, DATA_IO_MAX_IMPORT_BYTES};
use penelope_backend::{routes, AppState};
use serde_json::{json, Value};
use std::sync::Arc;
use tower::ServiceExt;
use uuid::Uuid;

const ORIGIN: &str = "http://localhost:5173";

async fn create_category(app: &axum::Router, cookie: &str, name: &str, code: &str) -> Uuid {
    let res = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::POST)
                .uri("/api/v1/categories")
                .header(header::COOKIE, cookie)
                .header(header::ORIGIN, ORIGIN)
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(
                    json!({
                        "name": name,
                        "code": code,
                        "description": "data_io integration test category"
                    })
                    .to_string(),
                ))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(res.status(), StatusCode::CREATED);
    let body = common::json_body(res).await;
    Uuid::parse_str(body["id"].as_str().unwrap()).unwrap()
}

#[tokio::test]
async fn import_products_csv_dry_run_commit_notes_and_validation_errors() {
    let (_owner_pool, app_pool) = common::setup_pools().await;
    let state = AppState::new(app_pool.clone(), Arc::new(common::test_app_config(false)));
    let app = routes::build_router(state);

    let (_mgr_id, mgr_email) =
        common::seed_user(&app_pool, "manager", true, "DataIoMgrPass123!").await;
    let (_op_id, op_email) =
        common::seed_user(&app_pool, "operator", true, "DataIoOpPass123!").await;
    let mgr_cookie = common::login_cookie(&app, &mgr_email, "DataIoMgrPass123!").await;
    let op_cookie = common::login_cookie(&app, &op_email, "DataIoOpPass123!").await;

    let suffix = &Uuid::new_v4().simple().to_string()[..8].to_uppercase();
    let cat_code = format!("IOCAT-{suffix}");
    create_category(&app, &mgr_cookie, &format!("IO Cat {suffix}"), &cat_code).await;

    let sku1 = format!("IO-CSV-1-{suffix}");
    let sku2 = format!("IO-CSV-2-{suffix}");
    let bc1 = format!("8901{suffix}01");
    let secret_note = format!("Top secret CSV contract {suffix}");

    let csv_body = format!(
        "\u{FEFF}sku,barcode,name,description,category_code,base_unit,allow_fractional,bin_location,reorder_point,unit_price_eur,notes,initial_quantity,initial_unit_cost_eur,initial_reference_code,initial_reason\r\n\
         {sku1},{bc1},\"Bearing, Sealed\",\"Steel, 6204\",{cat_code},ea,false,A-01-01,10,29.95,\"{secret_note}\",15,12.50,PO-IO-1,CSV opening lot\r\n\
         {sku2},,Bulk Lubricant,Synthetic,{cat_code},l,true,A-01-02,5.5,8.25,,22.5,3.10,,\r\n"
    );

    // unauthenticated and operator are rejected
    let unauth = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::POST)
                .uri("/api/v1/data-io/import/products?format=csv")
                .header(header::CONTENT_TYPE, "text/csv")
                .body(Body::from(csv_body.clone()))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(unauth.status(), StatusCode::UNAUTHORIZED);

    let op_forbid = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::POST)
                .uri("/api/v1/data-io/import/products?format=csv")
                .header(header::COOKIE, &op_cookie)
                .header(header::ORIGIN, ORIGIN)
                .header(header::CONTENT_TYPE, "text/csv")
                .body(Body::from(csv_body.clone()))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(op_forbid.status(), StatusCode::FORBIDDEN);

    // dry_run validates and returns 200 without writing any rows
    let dry_res = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::POST)
                .uri("/api/v1/data-io/import/products?dry_run=true")
                .header(header::COOKIE, &mgr_cookie)
                .header(header::ORIGIN, ORIGIN)
                .header(header::CONTENT_TYPE, "text/csv; charset=utf-8")
                .body(Body::from(csv_body.clone()))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(dry_res.status(), StatusCode::OK);
    let dry_json = common::json_body(dry_res).await;
    assert_eq!(dry_json["dry_run"], true);
    assert_eq!(dry_json["format"], "csv");
    assert_eq!(dry_json["valid_rows"], 2);
    assert_eq!(dry_json["created_count"], 0);

    let count_after_dry: i64 =
        sqlx::query_scalar("SELECT COUNT(*) FROM public.products WHERE sku = ANY($1)")
            .bind(vec![sku1.clone(), sku2.clone()])
            .fetch_one(&app_pool)
            .await
            .unwrap();
    assert_eq!(count_after_dry, 0);

    // invalid csv returns 422 IMPORT_VALIDATION_FAILED with 1-based row numbers and writes nothing
    let bad_csv = format!(
        "sku,name,category_code,base_unit,allow_fractional,bin_location,initial_quantity\r\n\
         GOOD-{suffix},Valid Item,{cat_code},ea,false,A-01-03,\r\n\
         BAD SKU!,Bad Item,NO_SUCH_CAT,ea,true,A-01-04,5\r\n"
    );
    let bad_res = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::POST)
                .uri("/api/v1/data-io/import/products?format=csv")
                .header(header::COOKIE, &mgr_cookie)
                .header(header::ORIGIN, ORIGIN)
                .header(header::CONTENT_TYPE, "text/csv")
                .body(Body::from(bad_csv))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(bad_res.status(), StatusCode::UNPROCESSABLE_ENTITY);
    let bad_json = common::json_body(bad_res).await;
    assert_eq!(bad_json["error"]["code"], "IMPORT_VALIDATION_FAILED");
    let errs = bad_json["error"]["details"]["errors"].as_array().unwrap();
    assert!(errs.iter().any(|e| e["row"] == 3 && e["field"] == "sku"));
    assert!(errs
        .iter()
        .any(|e| e["row"] == 3 && e["field"] == "category_code"));
    assert!(errs
        .iter()
        .any(|e| e["row"] == 3 && e["field"] == "allow_fractional"));

    let rolled_back_count: i64 =
        sqlx::query_scalar("SELECT COUNT(*) FROM public.products WHERE sku = $1")
            .bind(format!("GOOD-{suffix}"))
            .fetch_one(&app_pool)
            .await
            .unwrap();
    assert_eq!(rolled_back_count, 0);

    // live commit creates both products, encrypts notes, posts initial stock, and records audit
    let live_res = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::POST)
                .uri("/api/v1/data-io/import/products?format=csv")
                .header(header::COOKIE, &mgr_cookie)
                .header(header::ORIGIN, ORIGIN)
                .header(header::CONTENT_TYPE, "text/csv")
                .body(Body::from(csv_body))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(live_res.status(), StatusCode::CREATED);
    let live_json = common::json_body(live_res).await;
    assert_eq!(live_json["dry_run"], false);
    assert_eq!(live_json["created_count"], 2);
    assert_eq!(live_json["initial_movements"], 2);

    // verify encrypted_notes is raw ciphertext in db and decrypts via /products/lookup for manager
    let raw_ct: Option<Vec<u8>> =
        sqlx::query_scalar("SELECT encrypted_notes FROM public.products WHERE sku = $1")
            .bind(&sku1)
            .fetch_one(&app_pool)
            .await
            .unwrap();
    let ct = raw_ct.expect("ciphertext stored");
    assert_eq!(ct[0], 0x01);
    assert!(!String::from_utf8_lossy(&ct).contains(&secret_note));

    let lookup_res = app
        .clone()
        .oneshot(
            Request::builder()
                .uri(format!("/api/v1/products/lookup?code={sku1}"))
                .header(header::COOKIE, &mgr_cookie)
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(lookup_res.status(), StatusCode::OK);
    let lookup_json = common::json_body(lookup_res).await;
    assert_eq!(lookup_json["notes"], secret_note);
    assert_eq!(lookup_json["quantity_on_hand"], "15.0000");

    // verify route-local 10 mb cap allows > 2 mb payload (dry_run) without hitting global 2 mb limit
    let mut big_csv = String::from("sku,name,category_code,base_unit,bin_location,description\r\n");
    let pad = "X".repeat(900);
    for i in 0..2600 {
        big_csv.push_str(&format!(
            "BIG-{suffix}-{i:04},Big Item {i},{cat_code},ea,Z-01-01,{pad}\r\n"
        ));
    }
    assert!(big_csv.len() > 2 * 1024 * 1024);
    assert!(big_csv.len() < DATA_IO_MAX_IMPORT_BYTES);

    let big_res = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::POST)
                .uri("/api/v1/data-io/import/products?format=csv&dry_run=true")
                .header(header::COOKIE, &mgr_cookie)
                .header(header::ORIGIN, ORIGIN)
                .header(header::CONTENT_TYPE, "text/csv")
                .body(Body::from(big_csv))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(big_res.status(), StatusCode::OK);
    let big_json = common::json_body(big_res).await;
    assert_eq!(big_json["valid_rows"], 2600);
}

#[tokio::test]
async fn import_products_json_commit_and_payload_limit() {
    let (_owner_pool, app_pool) = common::setup_pools().await;
    let state = AppState::new(app_pool.clone(), Arc::new(common::test_app_config(false)));
    let app = routes::build_router(state);

    let (_mgr_id, mgr_email) =
        common::seed_user(&app_pool, "manager", true, "DataIoJsonMgr123!").await;
    let mgr_cookie = common::login_cookie(&app, &mgr_email, "DataIoJsonMgr123!").await;

    let suffix = &Uuid::new_v4().simple().to_string()[..8].to_uppercase();
    let cat_code = format!("JCAT-{suffix}");
    create_category(&app, &mgr_cookie, &format!("JSON Cat {suffix}"), &cat_code).await;

    let sku = format!("IO-JSON-{suffix}");
    let payload = json!([
        {
            "sku": sku,
            "barcode": format!("8902{suffix}01"),
            "name": "JSON Imported Valve",
            "category_code": cat_code,
            "base_unit": "ea",
            "allow_fractional": false,
            "bin_location": "J-01-01",
            "reorder_point": "5",
            "unit_price_eur": "42.00",
            "initial_quantity": "8",
            "initial_unit_cost_eur": "21.00"
        }
    ]);

    let ok_res = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::POST)
                .uri("/api/v1/data-io/import/products")
                .header(header::COOKIE, &mgr_cookie)
                .header(header::ORIGIN, ORIGIN)
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(payload.to_string()))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(ok_res.status(), StatusCode::CREATED);
    let ok_json = common::json_body(ok_res).await;
    assert_eq!(ok_json["format"], "json");
    assert_eq!(ok_json["created_count"], 1);
    assert_eq!(ok_json["initial_movements"], 1);

    // re-importing same sku triggers SKU_ALREADY_EXISTS in row error details
    let dup_res = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::POST)
                .uri("/api/v1/data-io/import/products?format=json")
                .header(header::COOKIE, &mgr_cookie)
                .header(header::ORIGIN, ORIGIN)
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(payload.to_string()))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(dup_res.status(), StatusCode::UNPROCESSABLE_ENTITY);
    let dup_json = common::json_body(dup_res).await;
    assert_eq!(dup_json["error"]["code"], "IMPORT_VALIDATION_FAILED");
    assert_eq!(
        dup_json["error"]["details"]["errors"][0]["code"],
        "SKU_ALREADY_EXISTS"
    );

    // payload > 10 mb returns 413 PAYLOAD_TOO_LARGE json envelope
    let oversized = vec![b'a'; DATA_IO_MAX_IMPORT_BYTES + 1024];
    let too_big = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::POST)
                .uri("/api/v1/data-io/import/products?format=json")
                .header(header::COOKIE, &mgr_cookie)
                .header(header::ORIGIN, ORIGIN)
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(oversized))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(too_big.status(), StatusCode::PAYLOAD_TOO_LARGE);
    let too_big_json = common::json_body(too_big).await;
    assert_eq!(too_big_json["error"]["code"], "PAYLOAD_TOO_LARGE");
}

#[tokio::test]
async fn export_products_csv_formula_injection_and_no_notes_leak() {
    let (_owner_pool, app_pool) = common::setup_pools().await;
    let state = AppState::new(app_pool.clone(), Arc::new(common::test_app_config(false)));
    let app = routes::build_router(state);

    let (_mgr_id, mgr_email) =
        common::seed_user(&app_pool, "manager", true, "DataIoExpMgr123!").await;
    let mgr_cookie = common::login_cookie(&app, &mgr_email, "DataIoExpMgr123!").await;

    let suffix = &Uuid::new_v4().simple().to_string()[..8].to_uppercase();
    let cat_id = create_category(
        &app,
        &mgr_cookie,
        &format!("Export Cat {suffix}"),
        &format!("EXPCAT-{suffix}"),
    )
    .await;

    let sku = format!("EXP-CSV-{suffix}");
    let secret_note = format!("Never export this secret {suffix}");
    let create_res = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::POST)
                .uri("/api/v1/products")
                .header(header::COOKIE, &mgr_cookie)
                .header(header::ORIGIN, ORIGIN)
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(
                    json!({
                        "sku": sku,
                        "name": "+1+1 Formula Name",
                        "description": "=CMD|' /C calc'!A0",
                        "category_id": cat_id,
                        "base_unit": "ea",
                        "allow_fractional": false,
                        "bin_location": "-2+3-BIN",
                        "reorder_point": "5",
                        "unit_price_eur": "19.99",
                        "notes": secret_note,
                        "initial_quantity": "4",
                        "initial_unit_cost_eur": "10.00",
                        "initial_reference_code": "@SUM(A1:A2)",
                        "initial_reason": "=HYPERLINK(\"http://evil.example\")"
                    })
                    .to_string(),
                ))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(create_res.status(), StatusCode::CREATED);

    // export products csv with Origin header to verify CORS exposes Content-Disposition
    let csv_res = app
        .clone()
        .oneshot(
            Request::builder()
                .uri("/api/v1/data-io/export/products?format=csv")
                .header(header::COOKIE, &mgr_cookie)
                .header(header::ORIGIN, ORIGIN)
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(csv_res.status(), StatusCode::OK);
    assert_eq!(
        csv_res.headers().get(header::CONTENT_TYPE).unwrap(),
        "text/csv; charset=utf-8"
    );
    let disp = csv_res
        .headers()
        .get(header::CONTENT_DISPOSITION)
        .unwrap()
        .to_str()
        .unwrap();
    assert!(disp.starts_with("attachment; filename=\"penelope_products_"));
    assert!(disp.ends_with(".csv\""));

    let exposed = csv_res
        .headers()
        .get(header::ACCESS_CONTROL_EXPOSE_HEADERS)
        .unwrap()
        .to_str()
        .unwrap()
        .to_ascii_lowercase();
    assert!(exposed.contains("content-disposition"));

    let csv_bytes = to_bytes(csv_res.into_body(), usize::MAX).await.unwrap();
    let csv_text = String::from_utf8(csv_bytes.to_vec()).unwrap();
    assert!(!csv_text.contains(&secret_note));
    assert!(csv_text.contains("\"'=CMD|' /C calc'!A0\""));
    assert!(csv_text.contains("\"'+1+1 Formula Name\""));
    assert!(csv_text.contains("\"'-2+3-BIN\""));

    let parsed = parse_csv_records(&csv_text).expect("exported csv is valid rfc4180");
    let header_row = &parsed[0].1;
    let sku_col = header_row.iter().position(|c| c == "sku").unwrap();
    let qty_col = header_row
        .iter()
        .position(|c| c == "quantity_on_hand")
        .unwrap();
    let has_notes_col = header_row
        .iter()
        .position(|c| c == "has_encrypted_notes")
        .unwrap();
    let our_row = parsed[1..]
        .iter()
        .find(|(_, r)| r[sku_col] == sku)
        .map(|(_, r)| r)
        .expect("exported row found");
    assert_eq!(our_row[qty_col], "4.0000");
    assert_eq!(our_row[has_notes_col], "true");

    // export products json also omits confidential notes
    let json_res = app
        .clone()
        .oneshot(
            Request::builder()
                .uri("/api/v1/data-io/export/products?format=json")
                .header(header::COOKIE, &mgr_cookie)
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(json_res.status(), StatusCode::OK);
    let json_body: Value = common::json_body(json_res).await;
    let items = json_body["items"].as_array().unwrap();
    let our_json = items.iter().find(|i| i["sku"] == sku).expect("json row");
    assert_eq!(our_json["has_encrypted_notes"], true);
    assert!(our_json.get("notes").is_none());
    assert!(our_json.get("encrypted_notes").is_none());

    // verify data_io.export.products audit row exists
    let export_audits: i64 = sqlx::query_scalar(
        "SELECT COUNT(*) FROM public.audit_logs WHERE entity_type = 'data_io' AND action = 'data_io.export.products'",
    )
    .fetch_one(&app_pool)
    .await
    .unwrap();
    assert!(export_audits >= 2);
}

#[tokio::test]
async fn export_ledger_and_audit_scoping_and_rbac() {
    let (_owner_pool, app_pool) = common::setup_pools().await;
    let state = AppState::new(app_pool.clone(), Arc::new(common::test_app_config(false)));
    let app = routes::build_router(state);

    let (admin_id, admin_email) =
        common::seed_user(&app_pool, "admin", true, "ExpAuditAdmin123!").await;
    let (_mgr_id, mgr_email) =
        common::seed_user(&app_pool, "manager", true, "ExpAuditMgr123!").await;
    let (_op_id, op_email) = common::seed_user(&app_pool, "operator", true, "ExpAuditOp123!").await;

    // login creates auth.login.success rows (security entity_type = 'auth')
    let admin_cookie = common::login_cookie(&app, &admin_email, "ExpAuditAdmin123!").await;
    let mgr_cookie = common::login_cookie(&app, &mgr_email, "ExpAuditMgr123!").await;
    let op_cookie = common::login_cookie(&app, &op_email, "ExpAuditOp123!").await;
    let (_ro_id, ro_key) = common::seed_api_key(&app_pool, admin_id, "readonly").await;
    let (_mk_id, mgr_key) = common::seed_api_key(&app_pool, admin_id, "manager").await;

    // operator and readonly api key are forbidden from exporting
    for (hdr_name, hdr_val) in [
        (header::COOKIE.as_str(), op_cookie.as_str()),
        ("x-api-key", ro_key.as_str()),
    ] {
        let res = app
            .clone()
            .oneshot(
                Request::builder()
                    .uri("/api/v1/data-io/export/ledger?format=csv")
                    .header(hdr_name, hdr_val)
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(res.status(), StatusCode::FORBIDDEN);
    }

    // manager api key can export ledger csv without request_hash
    let ledger_res = app
        .clone()
        .oneshot(
            Request::builder()
                .uri("/api/v1/data-io/export/ledger?format=csv")
                .header("x-api-key", &mgr_key)
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(ledger_res.status(), StatusCode::OK);
    let ledger_csv = String::from_utf8(
        to_bytes(ledger_res.into_body(), usize::MAX)
            .await
            .unwrap()
            .to_vec(),
    )
    .unwrap();
    let first_line = ledger_csv.lines().next().unwrap_or("");
    assert!(!first_line.contains("request_hash"));
    assert!(first_line.contains("idempotency_key"));

    // manager audit export only includes operational entity types (never auth/user/api_key/system)
    let mgr_audit_res = app
        .clone()
        .oneshot(
            Request::builder()
                .uri("/api/v1/data-io/export/audit?format=json")
                .header(header::COOKIE, &mgr_cookie)
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(mgr_audit_res.status(), StatusCode::OK);
    let mgr_audit = common::json_body(mgr_audit_res).await;
    for item in mgr_audit["items"].as_array().unwrap() {
        let et = item["entity_type"].as_str().unwrap();
        assert!(
            matches!(et, "category" | "product" | "stock_ledger" | "data_io"),
            "manager audit export leaked restricted entity_type: {et}"
        );
    }

    // admin audit export includes security entity_type = 'auth' rows
    let admin_audit_res = app
        .clone()
        .oneshot(
            Request::builder()
                .uri("/api/v1/data-io/export/audit?format=json")
                .header(header::COOKIE, &admin_cookie)
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(admin_audit_res.status(), StatusCode::OK);
    let admin_audit = common::json_body(admin_audit_res).await;
    assert!(admin_audit["items"]
        .as_array()
        .unwrap()
        .iter()
        .any(|i| i["entity_type"] == "auth"));
}

#[tokio::test]
async fn seed_demo_warehouse_respects_disabled_and_existing_data_guards() {
    use penelope_backend::services::{seed_demo_warehouse, SeedOutcome};

    let (_owner_pool, app_pool) = common::setup_pools().await;
    let cfg = common::test_app_config(false);

    // disabled flag exits immediately without touching the database
    let disabled = seed_demo_warehouse(&app_pool, &cfg.keyring, false)
        .await
        .expect("disabled seed succeeds");
    assert_eq!(disabled, SeedOutcome::Disabled);

    // ensure at least one category exists so enabled seed skips idempotently
    let (_user_id, _cat_id) = common::seed_actor_and_category(&app_pool).await;

    let skipped = seed_demo_warehouse(&app_pool, &cfg.keyring, true)
        .await
        .expect("idempotent skip succeeds");
    match skipped {
        SeedOutcome::SkippedExistingData {
            existing_categories,
            ..
        } => assert!(existing_categories >= 1),
        other => panic!("expected SkippedExistingData, got {other:?}"),
    }
}

#[cfg(feature = "test-helpers")]
#[tokio::test]
async fn seed_demo_warehouse_in_tx_creates_uneven_catalog_encrypted_notes_and_exact_ledger_balances(
) {
    use penelope_backend::services::catalog::decrypt_product_notes;
    use penelope_backend::services::{seed_demo_warehouse_in_tx, SeedOutcome};
    use rust_decimal::Decimal;

    let (_owner_pool, app_pool) = common::setup_pools().await;
    let cfg = common::test_app_config(false);
    let (admin_id, admin_email) =
        common::seed_user(&app_pool, "admin", true, "SeedTxAdminPass123!").await;

    let ns = Uuid::new_v4().simple().to_string()[..6].to_uppercase();
    let mut tx = app_pool.begin().await.expect("begin seed tx");

    let outcome = seed_demo_warehouse_in_tx(&mut tx, &cfg.keyring, admin_id, &admin_email, &ns)
        .await
        .expect("seed_demo_warehouse_in_tx succeeds");

    let (cat_count, prod_count, move_count, notes_count) = match outcome {
        SeedOutcome::Seeded {
            categories,
            products,
            movements,
            encrypted_notes,
        } => (categories, products, movements, encrypted_notes),
        other => panic!("expected Seeded outcome, got {other:?}"),
    };
    assert_eq!(cat_count, 6);
    assert_eq!(prod_count, 17);
    assert!(move_count >= 25);
    assert!(notes_count >= 5);

    // verify every seeded product matches SUM(stock_ledger.delta) exactly
    #[derive(sqlx::FromRow)]
    struct SeedBalanceRow {
        id: Uuid,
        sku: String,
        quantity_on_hand: Decimal,
        reorder_point: Decimal,
        ledger_sum: Decimal,
        is_archived: bool,
        encrypted_notes: Option<Vec<u8>>,
    }

    let prefix_pattern = format!("{ns}-%");
    let balances: Vec<SeedBalanceRow> = sqlx::query_as(
        r#"
        SELECT
            p.id,
            p.sku,
            p.quantity_on_hand,
            p.reorder_point,
            COALESCE(SUM(l.delta), 0.0000) AS ledger_sum,
            p.is_archived,
            p.encrypted_notes
        FROM public.products p
        LEFT JOIN public.stock_ledger l ON l.product_id = p.id
        WHERE p.sku LIKE $1
        GROUP BY p.id, p.sku, p.quantity_on_hand, p.reorder_point, p.is_archived, p.encrypted_notes
        "#,
    )
    .bind(&prefix_pattern)
    .fetch_all(&mut *tx)
    .await
    .expect("query seeded balances");

    assert_eq!(balances.len(), prod_count);

    let mut active_low_stock = 0usize;
    let mut archived = 0usize;
    let mut decrypted_notes = 0usize;

    for row in balances {
        assert_eq!(
            row.quantity_on_hand, row.ledger_sum,
            "stock balance mismatch for seeded sku {}",
            row.sku
        );
        if row.is_archived {
            archived += 1;
        } else if row.quantity_on_hand <= row.reorder_point {
            active_low_stock += 1;
        }
        if let Some(ct) = row.encrypted_notes {
            assert_eq!(ct[0], 0x01, "expected version 1 aes-gcm envelope");
            let plain = decrypt_product_notes(&cfg.keyring, row.id, Some(&ct), true)
                .expect("decrypt seeded notes")
                .expect("plaintext present");
            assert!(!plain.is_empty());
            assert!(!String::from_utf8_lossy(&ct).contains(&plain));
            decrypted_notes += 1;
        }
    }

    assert!(active_low_stock >= 5);
    assert_eq!(archived, 1);
    assert_eq!(decrypted_notes, notes_count);

    // verify system.seed.executed audit event was written in the same tx without plaintext notes
    let seed_audit: (String, Value) = sqlx::query_as(
        r#"
        SELECT actor_label, details
        FROM public.audit_logs
        WHERE entity_type = 'system'
          AND action = 'system.seed.executed'
        ORDER BY created_at DESC
        LIMIT 1
        "#,
    )
    .fetch_one(&mut *tx)
    .await
    .expect("system.seed.executed audit row");

    assert_eq!(seed_audit.0, "system:seed");
    assert_eq!(seed_audit.1["categories"], cat_count);
    assert_eq!(seed_audit.1["products"], prod_count);
    assert_eq!(seed_audit.1["movements"], move_count);
    assert_eq!(seed_audit.1["encrypted_notes"], notes_count);

    tx.rollback().await.expect("rollback isolated seed tx");
}
