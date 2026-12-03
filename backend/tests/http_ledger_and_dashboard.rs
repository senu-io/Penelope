mod common;

use axum::body::Body;
use axum::http::{header, Method, Request, StatusCode};
use chrono::Utc;
use penelope_backend::{routes, AppState};
use rust_decimal::Decimal;
use serde_json::{json, Value};
use std::str::FromStr;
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
                        "description": "ledger integration test category"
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

async fn create_product(app: &axum::Router, cookie: &str, payload: Value) -> Value {
    let res = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::POST)
                .uri("/api/v1/products")
                .header(header::COOKIE, cookie)
                .header(header::ORIGIN, ORIGIN)
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(payload.to_string()))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(res.status(), StatusCode::CREATED);
    common::json_body(res).await
}

#[tokio::test]
async fn adjustments_lifecycle_mwa_idempotency_and_errors() {
    let (_owner_pool, app_pool) = common::setup_pools().await;
    let state = AppState::new(app_pool.clone(), Arc::new(common::test_app_config(false)));
    let app = routes::build_router(state);

    let (admin_id, _admin_email) =
        common::seed_user(&app_pool, "admin", true, "LedgerAdminPass123!").await;
    let (_mgr_id, mgr_email) =
        common::seed_user(&app_pool, "manager", true, "LedgerMgrPass123!").await;
    let (op_id, op_email) =
        common::seed_user(&app_pool, "operator", true, "LedgerOpPass123!").await;

    let mgr_cookie = common::login_cookie(&app, &mgr_email, "LedgerMgrPass123!").await;
    let op_cookie = common::login_cookie(&app, &op_email, "LedgerOpPass123!").await;
    let (_ro_key_id, ro_key) = common::seed_api_key(&app_pool, admin_id, "readonly").await;
    let (op_key_id, op_key) = common::seed_api_key(&app_pool, admin_id, "operator").await;

    let suffix = &Uuid::new_v4().simple().to_string()[..8].to_uppercase();
    let cat_id = create_category(
        &app,
        &mgr_cookie,
        &format!("Ledger Cat {suffix}"),
        &format!("LGCAT-{suffix}"),
    )
    .await;

    let discrete_prod = create_product(
        &app,
        &mgr_cookie,
        json!({
            "sku": format!("LDG-EA-{suffix}"),
            "name": "Discrete Bearing",
            "category_id": cat_id,
            "base_unit": "ea",
            "allow_fractional": false,
            "bin_location": "B-02-01",
            "reorder_point": "5",
            "unit_price_eur": "30.00",
            "notes": "Confidential supplier rebate 7%"
        }),
    )
    .await;
    let prod_id = Uuid::parse_str(discrete_prod["id"].as_str().unwrap()).unwrap();

    let frac_prod = create_product(
        &app,
        &mgr_cookie,
        json!({
            "sku": format!("LDG-KG-{suffix}"),
            "name": "Bulk Resin",
            "category_id": cat_id,
            "base_unit": "kg",
            "allow_fractional": true,
            "bin_location": "B-02-02",
            "reorder_point": "2.5"
        }),
    )
    .await;
    let frac_prod_id = Uuid::parse_str(frac_prod["id"].as_str().unwrap()).unwrap();

    // unauthenticated and readonly api key are rejected
    let unauth = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::POST)
                .uri("/api/v1/inventory/adjustments")
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(
                    json!({
                        "product_id": prod_id,
                        "movement_type": "receive",
                        "delta": "10",
                        "inbound_unit_cost_eur": "12.50",
                        "reason": "unauth receive",
                        "idempotency_key": Uuid::new_v4()
                    })
                    .to_string(),
                ))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(unauth.status(), StatusCode::UNAUTHORIZED);

    let ro_forbidden = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::POST)
                .uri("/api/v1/inventory/adjustments")
                .header("x-api-key", &ro_key)
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(
                    json!({
                        "product_id": prod_id,
                        "movement_type": "receive",
                        "delta": "10",
                        "inbound_unit_cost_eur": "12.50",
                        "reason": "readonly blocked",
                        "idempotency_key": Uuid::new_v4()
                    })
                    .to_string(),
                ))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(ro_forbidden.status(), StatusCode::FORBIDDEN);

    // missing, mismatched, and duplicate idempotency keys fail with 422
    let missing_idem = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::POST)
                .uri("/api/v1/inventory/adjustments")
                .header(header::COOKIE, &op_cookie)
                .header(header::ORIGIN, ORIGIN)
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(
                    json!({
                        "product_id": prod_id,
                        "movement_type": "receive",
                        "delta": "10",
                        "inbound_unit_cost_eur": "12.50",
                        "reason": "missing key"
                    })
                    .to_string(),
                ))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(missing_idem.status(), StatusCode::UNPROCESSABLE_ENTITY);
    assert_eq!(
        common::json_body(missing_idem).await["error"]["code"],
        "IDEMPOTENCY_KEY_REQUIRED"
    );

    let mismatch_idem = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::POST)
                .uri("/api/v1/inventory/adjustments")
                .header(header::COOKIE, &op_cookie)
                .header(header::ORIGIN, ORIGIN)
                .header("idempotency-key", Uuid::new_v4().to_string())
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(
                    json!({
                        "product_id": prod_id,
                        "movement_type": "receive",
                        "delta": "10",
                        "inbound_unit_cost_eur": "12.50",
                        "reason": "mismatched key",
                        "idempotency_key": Uuid::new_v4()
                    })
                    .to_string(),
                ))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(mismatch_idem.status(), StatusCode::UNPROCESSABLE_ENTITY);
    assert_eq!(
        common::json_body(mismatch_idem).await["error"]["code"],
        "IDEMPOTENCY_KEY_MISMATCH"
    );

    let dup_header_idem = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::POST)
                .uri("/api/v1/inventory/adjustments")
                .header(header::COOKIE, &op_cookie)
                .header(header::ORIGIN, ORIGIN)
                .header("idempotency-key", Uuid::new_v4().to_string())
                .header("idempotency-key", Uuid::new_v4().to_string())
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(
                    json!({
                        "product_id": prod_id,
                        "movement_type": "receive",
                        "delta": "10",
                        "inbound_unit_cost_eur": "12.50",
                        "reason": "dup header"
                    })
                    .to_string(),
                ))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(dup_header_idem.status(), StatusCode::UNPROCESSABLE_ENTITY);
    assert_eq!(
        common::json_body(dup_header_idem).await["error"]["code"],
        "INVALID_IDEMPOTENCY_KEY"
    );

    // movement_type = initial is rejected on /inventory/adjustments
    let initial_rejected = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::POST)
                .uri("/api/v1/inventory/adjustments")
                .header(header::COOKIE, &op_cookie)
                .header(header::ORIGIN, ORIGIN)
                .header("idempotency-key", Uuid::new_v4().to_string())
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(
                    json!({
                        "product_id": prod_id,
                        "movement_type": "initial",
                        "delta": "10",
                        "inbound_unit_cost_eur": "12.50",
                        "reason": "initial not allowed here"
                    })
                    .to_string(),
                ))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(initial_rejected.status(), StatusCode::UNPROCESSABLE_ENTITY);
    assert_eq!(
        common::json_body(initial_rejected).await["error"]["code"],
        "INVALID_MOVEMENT_TYPE"
    );

    // operator receives 10 @ 12.50 with header idempotency key; notes stay hidden for operator
    let recv1_key = Uuid::new_v4();
    let recv1_payload = json!({
        "product_id": prod_id,
        "movement_type": "receive",
        "delta": "10",
        "inbound_unit_cost_eur": "12.50",
        "reference_code": "PO-2026-101",
        "reason": "First inbound lot"
    });
    let recv1_res = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::POST)
                .uri("/api/v1/inventory/adjustments")
                .header(header::COOKIE, &op_cookie)
                .header(header::ORIGIN, ORIGIN)
                .header("idempotency-key", recv1_key.to_string())
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(recv1_payload.to_string()))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(recv1_res.status(), StatusCode::OK);
    let recv1 = common::json_body(recv1_res).await;
    assert_eq!(recv1["ledger_entry"]["movement_type"], "receive");
    assert_eq!(
        Decimal::from_str(recv1["ledger_entry"]["previous_qty"].as_str().unwrap()).unwrap(),
        common::dec("0")
    );
    assert_eq!(
        Decimal::from_str(recv1["ledger_entry"]["delta"].as_str().unwrap()).unwrap(),
        common::dec("10")
    );
    assert_eq!(
        Decimal::from_str(recv1["ledger_entry"]["new_qty"].as_str().unwrap()).unwrap(),
        common::dec("10")
    );
    assert_eq!(recv1["ledger_entry"]["actor_user_id"], op_id.to_string());
    assert!(recv1["ledger_entry"].get("request_hash").is_none());
    assert_eq!(recv1["product"]["quantity_on_hand"], "10.0000");
    assert_eq!(recv1["product"]["total_cost_basis_eur"], "125.000000");
    assert_eq!(recv1["product"]["unit_cost_eur"], "12.500000");
    assert_eq!(recv1["product"]["has_encrypted_notes"], true);
    assert!(recv1["product"].get("notes").is_none());

    // exact replay returns same ledger entry without mutating stock again
    let replay_res = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::POST)
                .uri("/api/v1/inventory/adjustments")
                .header(header::COOKIE, &op_cookie)
                .header(header::ORIGIN, ORIGIN)
                .header("idempotency-key", recv1_key.to_string())
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(recv1_payload.to_string()))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(replay_res.status(), StatusCode::OK);
    let replay = common::json_body(replay_res).await;
    assert_eq!(replay["ledger_entry"]["id"], recv1["ledger_entry"]["id"]);
    assert_eq!(replay["product"]["quantity_on_hand"], "10.0000");

    // same idempotency key with different delta returns 409 IDEMPOTENCY_KEY_PAYLOAD_MISMATCH
    let conflict_res = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::POST)
                .uri("/api/v1/inventory/adjustments")
                .header(header::COOKIE, &op_cookie)
                .header(header::ORIGIN, ORIGIN)
                .header("idempotency-key", recv1_key.to_string())
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(
                    json!({
                        "product_id": prod_id,
                        "movement_type": "receive",
                        "delta": "12",
                        "inbound_unit_cost_eur": "12.50",
                        "reference_code": "PO-2026-101",
                        "reason": "First inbound lot"
                    })
                    .to_string(),
                ))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(conflict_res.status(), StatusCode::CONFLICT);
    assert_eq!(
        common::json_body(conflict_res).await["error"]["code"],
        "IDEMPOTENCY_KEY_PAYLOAD_MISMATCH"
    );

    // manager receives 5 @ 15.50 -> mwa = (125 + 77.5) / 15 = 13.50 and decrypted notes returned
    let recv2_res = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::POST)
                .uri("/api/v1/inventory/adjustments")
                .header(header::COOKIE, &mgr_cookie)
                .header(header::ORIGIN, ORIGIN)
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(
                    json!({
                        "product_id": prod_id,
                        "movement_type": "receive",
                        "delta": "5",
                        "inbound_unit_cost_eur": "15.50",
                        "reason": "Second inbound lot",
                        "idempotency_key": Uuid::new_v4()
                    })
                    .to_string(),
                ))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(recv2_res.status(), StatusCode::OK);
    let recv2 = common::json_body(recv2_res).await;
    assert_eq!(recv2["product"]["quantity_on_hand"], "15.0000");
    assert_eq!(recv2["product"]["total_cost_basis_eur"], "202.500000");
    assert_eq!(recv2["product"]["unit_cost_eur"], "13.500000");
    assert_eq!(recv2["product"]["notes"], "Confidential supplier rebate 7%");

    // operator dispatches 3, logs damage -2, and posts positive cycle count +1
    let dispatch_res = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::POST)
                .uri("/api/v1/inventory/adjustments")
                .header(header::COOKIE, &op_cookie)
                .header(header::ORIGIN, ORIGIN)
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(
                    json!({
                        "product_id": prod_id,
                        "movement_type": "dispatch",
                        "delta": "-3",
                        "reference_code": "SO-9001",
                        "reason": "Order shipment",
                        "idempotency_key": Uuid::new_v4()
                    })
                    .to_string(),
                ))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(dispatch_res.status(), StatusCode::OK);
    let dispatch_body = common::json_body(dispatch_res).await;
    assert_eq!(dispatch_body["product"]["quantity_on_hand"], "12.0000");
    assert_eq!(
        dispatch_body["product"]["total_cost_basis_eur"],
        "162.000000"
    );

    let damage_res = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::POST)
                .uri("/api/v1/inventory/adjustments")
                .header("x-api-key", &op_key)
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(
                    json!({
                        "product_id": prod_id,
                        "movement_type": "damage",
                        "delta": "-2",
                        "reason": "Crushed box in aisle B",
                        "idempotency_key": Uuid::new_v4()
                    })
                    .to_string(),
                ))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(damage_res.status(), StatusCode::OK);
    let damage_body = common::json_body(damage_res).await;
    assert_eq!(damage_body["product"]["quantity_on_hand"], "10.0000");
    assert_eq!(
        damage_body["ledger_entry"]["actor_api_key_id"],
        op_key_id.to_string()
    );
    assert!(damage_body["ledger_entry"]["actor_user_id"].is_null());

    let cycle_res = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::POST)
                .uri("/api/v1/inventory/adjustments")
                .header(header::COOKIE, &op_cookie)
                .header(header::ORIGIN, ORIGIN)
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(
                    json!({
                        "product_id": prod_id,
                        "movement_type": "cycle_count",
                        "delta": "1",
                        "reason": "Found extra unit during cycle count",
                        "idempotency_key": Uuid::new_v4()
                    })
                    .to_string(),
                ))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(cycle_res.status(), StatusCode::OK);
    let cycle_body = common::json_body(cycle_res).await;
    assert_eq!(cycle_body["product"]["quantity_on_hand"], "11.0000");
    assert_eq!(cycle_body["product"]["total_cost_basis_eur"], "148.500000");

    // over-dispatch fails with 422 INSUFFICIENT_STOCK
    let over_dispatch = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::POST)
                .uri("/api/v1/inventory/adjustments")
                .header(header::COOKIE, &op_cookie)
                .header(header::ORIGIN, ORIGIN)
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(
                    json!({
                        "product_id": prod_id,
                        "movement_type": "dispatch",
                        "delta": "-999",
                        "reason": "Oversized shipment",
                        "idempotency_key": Uuid::new_v4()
                    })
                    .to_string(),
                ))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(over_dispatch.status(), StatusCode::UNPROCESSABLE_ENTITY);
    assert_eq!(
        common::json_body(over_dispatch).await["error"]["code"],
        "INSUFFICIENT_STOCK"
    );

    // discrete unit rejects fractional delta; fractional kg unit accepts it
    let discrete_frac = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::POST)
                .uri("/api/v1/inventory/adjustments")
                .header(header::COOKIE, &op_cookie)
                .header(header::ORIGIN, ORIGIN)
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(
                    json!({
                        "product_id": prod_id,
                        "movement_type": "receive",
                        "delta": "1.5",
                        "inbound_unit_cost_eur": "10.00",
                        "reason": "Bad fractional on discrete",
                        "idempotency_key": Uuid::new_v4()
                    })
                    .to_string(),
                ))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(discrete_frac.status(), StatusCode::UNPROCESSABLE_ENTITY);
    assert_eq!(
        common::json_body(discrete_frac).await["error"]["code"],
        "FRACTIONAL_NOT_ALLOWED"
    );

    let frac_ok = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::POST)
                .uri("/api/v1/inventory/adjustments")
                .header(header::COOKIE, &op_cookie)
                .header(header::ORIGIN, ORIGIN)
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(
                    json!({
                        "product_id": frac_prod_id,
                        "movement_type": "receive",
                        "delta": "2.375",
                        "inbound_unit_cost_eur": "8.00",
                        "reason": "Fractional resin lot",
                        "idempotency_key": Uuid::new_v4()
                    })
                    .to_string(),
                ))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(frac_ok.status(), StatusCode::OK);
    assert_eq!(
        common::json_body(frac_ok).await["product"]["quantity_on_hand"],
        "2.3750"
    );

    // archiving product blocks subsequent stock adjustments with 409 PRODUCT_ARCHIVED
    let archive_res = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::PATCH)
                .uri(format!("/api/v1/products/{prod_id}"))
                .header(header::COOKIE, &mgr_cookie)
                .header(header::ORIGIN, ORIGIN)
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(json!({ "is_archived": true }).to_string()))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(archive_res.status(), StatusCode::OK);

    let archived_adj = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::POST)
                .uri("/api/v1/inventory/adjustments")
                .header(header::COOKIE, &op_cookie)
                .header(header::ORIGIN, ORIGIN)
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(
                    json!({
                        "product_id": prod_id,
                        "movement_type": "receive",
                        "delta": "1",
                        "inbound_unit_cost_eur": "10.00",
                        "reason": "Should fail on archived sku",
                        "idempotency_key": Uuid::new_v4()
                    })
                    .to_string(),
                ))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(archived_adj.status(), StatusCode::CONFLICT);
    assert_eq!(
        common::json_body(archived_adj).await["error"]["code"],
        "PRODUCT_ARCHIVED"
    );
}

#[tokio::test]
async fn ledger_filtering_pagination_and_rbac() {
    let (_owner_pool, app_pool) = common::setup_pools().await;
    let state = AppState::new(app_pool.clone(), Arc::new(common::test_app_config(false)));
    let app = routes::build_router(state);

    let (admin_id, _admin_email) =
        common::seed_user(&app_pool, "admin", true, "LdgFilterAdmin123!").await;
    let (_mgr_id, mgr_email) =
        common::seed_user(&app_pool, "manager", true, "LdgFilterMgr123!").await;
    let (op_id, op_email) = common::seed_user(&app_pool, "operator", true, "LdgFilterOp123!").await;

    let mgr_cookie = common::login_cookie(&app, &mgr_email, "LdgFilterMgr123!").await;
    let op_cookie = common::login_cookie(&app, &op_email, "LdgFilterOp123!").await;
    let (_ro_id, ro_key) = common::seed_api_key(&app_pool, admin_id, "readonly").await;
    let (op_key_id, op_key) = common::seed_api_key(&app_pool, admin_id, "operator").await;

    let suffix = &Uuid::new_v4().simple().to_string()[..8].to_uppercase();
    let cat_id = create_category(
        &app,
        &mgr_cookie,
        &format!("Filter Cat {suffix}"),
        &format!("FLTCAT-{suffix}"),
    )
    .await;

    let sku = format!("FLT-SKU-{suffix}");
    let created = create_product(
        &app,
        &mgr_cookie,
        json!({
            "sku": sku,
            "name": "Filter Test Valve",
            "category_id": cat_id,
            "base_unit": "ea",
            "allow_fractional": false,
            "bin_location": "C-01-01",
            "initial_quantity": "20",
            "initial_unit_cost_eur": "5.00"
        }),
    )
    .await;
    let prod_id = Uuid::parse_str(created["id"].as_str().unwrap()).unwrap();

    // add one operator session dispatch and one operator api-key receive
    let disp = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::POST)
                .uri("/api/v1/inventory/adjustments")
                .header(header::COOKIE, &op_cookie)
                .header(header::ORIGIN, ORIGIN)
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(
                    json!({
                        "product_id": prod_id,
                        "movement_type": "dispatch",
                        "delta": "-4",
                        "reason": "Floor pick",
                        "idempotency_key": Uuid::new_v4()
                    })
                    .to_string(),
                ))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(disp.status(), StatusCode::OK);

    let recv = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::POST)
                .uri("/api/v1/inventory/adjustments")
                .header("x-api-key", &op_key)
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(
                    json!({
                        "product_id": prod_id,
                        "movement_type": "receive",
                        "delta": "6",
                        "inbound_unit_cost_eur": "6.00",
                        "reason": "Scanner receive",
                        "idempotency_key": Uuid::new_v4()
                    })
                    .to_string(),
                ))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(recv.status(), StatusCode::OK);

    // unauthenticated rejected
    let unauth = app
        .clone()
        .oneshot(
            Request::builder()
                .uri("/api/v1/inventory/ledger")
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(unauth.status(), StatusCode::UNAUTHORIZED);

    // readonly api key can read ledger filtered by lowercase sku and paginated
    let by_sku = app
        .clone()
        .oneshot(
            Request::builder()
                .uri(format!(
                    "/api/v1/inventory/ledger?sku={}&limit=2&offset=0",
                    sku.to_lowercase()
                ))
                .header("x-api-key", &ro_key)
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(by_sku.status(), StatusCode::OK);
    let page = common::json_body(by_sku).await;
    assert_eq!(page["total"], 3);
    assert_eq!(page["limit"], 2);
    assert_eq!(page["offset"], 0);
    let items = page["items"].as_array().unwrap();
    assert_eq!(items.len(), 2);
    assert_eq!(items[0]["sku"], sku);
    assert_eq!(items[0]["product_name"], "Filter Test Valve");
    assert_eq!(items[0]["base_unit"], "ea");
    assert_eq!(items[0]["movement_type"], "receive");
    assert_eq!(items[1]["movement_type"], "dispatch");
    assert!(items[0].get("request_hash").is_none());
    assert!(items[0].get("encrypted_notes").is_none());

    // filter by actor_user_id and movement_type
    let by_actor = app
        .clone()
        .oneshot(
            Request::builder()
                .uri(format!(
                    "/api/v1/inventory/ledger?product_id={prod_id}&actor_user_id={op_id}&movement_type=dispatch"
                ))
                .header(header::COOKIE, &op_cookie)
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(by_actor.status(), StatusCode::OK);
    let actor_page = common::json_body(by_actor).await;
    assert_eq!(actor_page["total"], 1);
    assert_eq!(actor_page["items"][0]["delta"], "-4.0000");

    // filter by actor_api_key_id
    let by_key = app
        .clone()
        .oneshot(
            Request::builder()
                .uri(format!(
                    "/api/v1/inventory/ledger?product_id={prod_id}&actor_api_key_id={op_key_id}"
                ))
                .header("x-api-key", &ro_key)
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(by_key.status(), StatusCode::OK);
    let key_page = common::json_body(by_key).await;
    assert_eq!(key_page["total"], 1);
    assert_eq!(key_page["items"][0]["delta"], "6.0000");

    // invalid filters return 422
    let now = Utc::now();
    let from_z =
        (now + chrono::Duration::hours(1)).to_rfc3339_opts(chrono::SecondsFormat::Secs, true);
    let to_z = now.to_rfc3339_opts(chrono::SecondsFormat::Secs, true);
    let bad_range = app
        .clone()
        .oneshot(
            Request::builder()
                .uri(format!("/api/v1/inventory/ledger?from={from_z}&to={to_z}"))
                .header("x-api-key", &ro_key)
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(bad_range.status(), StatusCode::UNPROCESSABLE_ENTITY);
    assert_eq!(
        common::json_body(bad_range).await["error"]["code"],
        "INVALID_DATE_RANGE"
    );
}

#[tokio::test]
async fn dashboard_summary_valuation_low_stock_and_recent_movements() {
    let (_owner_pool, app_pool) = common::setup_pools().await;
    let state = AppState::new(app_pool.clone(), Arc::new(common::test_app_config(false)));
    let app = routes::build_router(state);

    let (admin_id, _admin_email) =
        common::seed_user(&app_pool, "admin", true, "DashAdminPass123!").await;
    let (_mgr_id, mgr_email) =
        common::seed_user(&app_pool, "manager", true, "DashMgrPass123!").await;
    let mgr_cookie = common::login_cookie(&app, &mgr_email, "DashMgrPass123!").await;
    let (_ro_id, ro_key) = common::seed_api_key(&app_pool, admin_id, "readonly").await;

    let suffix = &Uuid::new_v4().simple().to_string()[..8].to_uppercase();
    let cat_id = create_category(
        &app,
        &mgr_cookie,
        &format!("Dashboard Cat {suffix}"),
        &format!("DSHCAT-{suffix}"),
    )
    .await;

    // product a: 3 kg @ 0.335000 = 1.005000 cost basis -> rounds half-away-from-zero to 1.01
    // huge reorder_point guarantees both a and b surface in top 25 low_stock_items even with other test rows
    let sku_a = format!("DSH-A-{suffix}");
    create_product(
        &app,
        &mgr_cookie,
        json!({
            "sku": sku_a,
            "name": "Half-Up Rounding Powder",
            "category_id": cat_id,
            "base_unit": "kg",
            "allow_fractional": true,
            "bin_location": "D-01-01",
            "reorder_point": "900000",
            "notes": "Hidden dashboard secret",
            "initial_quantity": "3",
            "initial_unit_cost_eur": "0.335000"
        }),
    )
    .await;

    // product b: 2 ea @ 10.00 = 20.00, larger deficit than product a
    let sku_b = format!("DSH-B-{suffix}");
    create_product(
        &app,
        &mgr_cookie,
        json!({
            "sku": sku_b,
            "name": "High Deficit Motor",
            "category_id": cat_id,
            "base_unit": "ea",
            "allow_fractional": false,
            "bin_location": "D-01-02",
            "reorder_point": "950000",
            "initial_quantity": "2",
            "initial_unit_cost_eur": "10.00"
        }),
    )
    .await;

    // product c: stocked at 250.00 then archived -> excluded from active count, valuation, and low_stock_items
    let sku_c = format!("DSH-C-{suffix}");
    let prod_c = create_product(
        &app,
        &mgr_cookie,
        json!({
            "sku": sku_c,
            "name": "Archived Spare",
            "category_id": cat_id,
            "base_unit": "ea",
            "allow_fractional": false,
            "bin_location": "D-01-03",
            "reorder_point": "999999",
            "initial_quantity": "5",
            "initial_unit_cost_eur": "50.00"
        }),
    )
    .await;
    let prod_c_id = prod_c["id"].as_str().unwrap();
    let archive_c = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::PATCH)
                .uri(format!("/api/v1/products/{prod_c_id}"))
                .header(header::COOKIE, &mgr_cookie)
                .header(header::ORIGIN, ORIGIN)
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(json!({ "is_archived": true }).to_string()))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(archive_c.status(), StatusCode::OK);

    // unauthenticated rejected
    let unauth = app
        .clone()
        .oneshot(
            Request::builder()
                .uri("/api/v1/dashboard/summary")
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(unauth.status(), StatusCode::UNAUTHORIZED);

    // readonly api key fetches summary
    let res = app
        .clone()
        .oneshot(
            Request::builder()
                .uri("/api/v1/dashboard/summary")
                .header("x-api-key", &ro_key)
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(res.status(), StatusCode::OK);
    let summary = common::json_body(res).await;

    assert_eq!(summary["currency_code"], "EUR");
    assert!(summary["active_sku_count"].as_i64().unwrap() >= 2);
    assert!(summary["low_stock_count"].as_i64().unwrap() >= 2);
    assert!(summary["movements_7d_count"].as_i64().unwrap() >= 3);

    // repeatable-read snapshot invariant: sum of category valuations equals total_inventory_value_eur
    let total_val = Decimal::from_str(summary["total_inventory_value_eur"].as_str().unwrap())
        .expect("decimal total");
    let cat_vals = summary["category_valuations"].as_array().unwrap();
    let sum_cats: Decimal = cat_vals
        .iter()
        .map(|c| Decimal::from_str(c["valuation_eur"].as_str().unwrap()).unwrap())
        .sum();
    assert_eq!(sum_cats, total_val);

    // our unique category reflects exact line-item rounded sum (1.01 + 20.00 = 21.01) and excludes archived product c
    let our_cat = cat_vals
        .iter()
        .find(|c| c["category_id"] == cat_id.to_string())
        .expect("our category present");
    assert_eq!(our_cat["active_sku_count"], 2);
    assert_eq!(our_cat["valuation_eur"], "21.01");

    // low_stock_items excludes archived product c, omits confidential notes, and ranks b ahead of a
    let low_items = summary["low_stock_items"].as_array().unwrap();
    assert!(low_items.len() <= 25);
    assert!(!low_items.iter().any(|item| item["sku"] == sku_c));
    for item in low_items {
        assert!(item.get("notes").is_none());
        assert!(item.get("encrypted_notes").is_none());
    }
    let idx_b = low_items.iter().position(|item| item["sku"] == sku_b);
    let idx_a = low_items.iter().position(|item| item["sku"] == sku_a);
    assert!(idx_b.is_some() && idx_a.is_some());
    assert!(idx_b.unwrap() < idx_a.unwrap());

    // recent_movements capped at 10, joined with sku metadata, no request_hash
    let recent = summary["recent_movements"].as_array().unwrap();
    assert!(!recent.is_empty() && recent.len() <= 10);
    assert!(recent[0]["sku"].is_string());
    assert!(recent[0].get("request_hash").is_none());
}
