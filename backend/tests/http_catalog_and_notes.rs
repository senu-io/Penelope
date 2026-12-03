mod common;

use axum::body::Body;
use axum::http::{header, Method, Request, StatusCode};
use penelope_backend::{routes, AppState};
use serde_json::{json, Value};
use std::sync::Arc;
use tower::ServiceExt;
use uuid::Uuid;

#[tokio::test]
async fn categories_crud_validation_noop_and_rbac() {
    let (_owner_pool, app_pool) = common::setup_pools().await;
    let pw = "catalog_cat_pass_2026!";

    let (admin_id, _admin_email) = common::seed_user(&app_pool, "admin", true, pw).await;
    let (_mgr_id, mgr_email) = common::seed_user(&app_pool, "manager", true, pw).await;
    let (_op_id, op_email) = common::seed_user(&app_pool, "operator", true, pw).await;

    let app = routes::build_router(AppState::new(
        app_pool.clone(),
        Arc::new(common::test_app_config(false)),
    ));

    let mgr_cookie = common::login_cookie(&app, &mgr_email, pw).await;
    let op_cookie = common::login_cookie(&app, &op_email, pw).await;
    let (_mgr_key_id, mgr_key) = common::seed_api_key(&app_pool, admin_id, "manager").await;
    let (_op_key_id, op_key) = common::seed_api_key(&app_pool, admin_id, "operator").await;
    let (_ro_key_id, ro_key) = common::seed_api_key(&app_pool, admin_id, "readonly").await;

    let code_raw = format!("bear-{}", &Uuid::new_v4().simple().to_string()[..6]);
    let code_upper = code_raw.to_ascii_uppercase();
    let cat_name = format!("Bearings {}", code_upper);

    // operators and readonly keys cannot create categories
    for (hdr, val) in [
        (header::COOKIE.as_str(), op_cookie.as_str()),
        ("x-api-key", op_key.as_str()),
        ("x-api-key", ro_key.as_str()),
    ] {
        let mut req = Request::builder()
            .method(Method::POST)
            .uri("/api/v1/categories")
            .header(hdr, val)
            .header(header::CONTENT_TYPE, "application/json");
        if hdr == header::COOKIE.as_str() {
            req = req.header(header::ORIGIN, "http://localhost:5173");
        }
        let res = app
            .clone()
            .oneshot(
                req.body(Body::from(
                    json!({ "name": cat_name, "code": code_raw }).to_string(),
                ))
                .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(res.status(), StatusCode::FORBIDDEN);
    }

    let create_res = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::POST)
                .uri("/api/v1/categories")
                .header(header::COOKIE, &mgr_cookie)
                .header(header::ORIGIN, "http://localhost:5173")
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(
                    json!({
                        "name": cat_name,
                        "code": code_raw,
                        "description": "Radial and thrust bearings"
                    })
                    .to_string(),
                ))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(create_res.status(), StatusCode::CREATED);
    let created = common::json_body(create_res).await;
    let cat_id = created["id"].as_str().unwrap().to_string();
    assert_eq!(created["code"], code_upper);

    let dup_res = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::POST)
                .uri("/api/v1/categories")
                .header("x-api-key", &mgr_key)
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(
                    json!({ "name": format!("Other {code_upper}"), "code": code_upper })
                        .to_string(),
                ))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(dup_res.status(), StatusCode::CONFLICT);

    let empty_patch = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::PATCH)
                .uri(format!("/api/v1/categories/{cat_id}"))
                .header("x-api-key", &mgr_key)
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from("{}"))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(empty_patch.status(), StatusCode::UNPROCESSABLE_ENTITY);
    assert_eq!(
        common::json_body(empty_patch).await["error"]["code"],
        "EMPTY_UPDATE"
    );

    let updated_desc = "Updated bearing catalog";
    let patch_res = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::PATCH)
                .uri(format!("/api/v1/categories/{cat_id}"))
                .header("x-api-key", &mgr_key)
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(
                    json!({ "description": updated_desc }).to_string(),
                ))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(patch_res.status(), StatusCode::OK);
    assert_eq!(
        common::json_body(patch_res).await["description"],
        updated_desc
    );

    // repeating identical description must not append another category.update audit row
    let noop_res = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::PATCH)
                .uri(format!("/api/v1/categories/{cat_id}"))
                .header("x-api-key", &mgr_key)
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(
                    json!({ "description": updated_desc }).to_string(),
                ))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(noop_res.status(), StatusCode::OK);

    let update_audit_count: i64 = sqlx::query_scalar(
        "SELECT COUNT(*) FROM public.audit_logs WHERE entity_type = 'category' AND entity_id = $1 AND action = 'category.update'",
    )
    .bind(&cat_id)
    .fetch_one(&app_pool)
    .await
    .unwrap();
    assert_eq!(update_audit_count, 1);

    let list_res = app
        .oneshot(
            Request::builder()
                .uri("/api/v1/categories")
                .header("x-api-key", &ro_key)
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(list_res.status(), StatusCode::OK);
    let list_json = common::json_body(list_res).await;
    assert!(serde_json::to_string(&list_json)
        .unwrap()
        .contains(&code_upper));
}

#[tokio::test]
async fn products_crud_encrypted_notes_and_role_visibility() {
    let (_owner_pool, app_pool) = common::setup_pools().await;
    let pw = "catalog_prod_pass_2026!";

    let (admin_id, admin_email) = common::seed_user(&app_pool, "admin", true, pw).await;
    let (_mgr_id, mgr_email) = common::seed_user(&app_pool, "manager", true, pw).await;
    let (_op_id, op_email) = common::seed_user(&app_pool, "operator", true, pw).await;
    let (_, cat_id) = common::seed_actor_and_category(&app_pool).await;

    let app = routes::build_router(AppState::new(
        app_pool.clone(),
        Arc::new(common::test_app_config(false)),
    ));

    let admin_cookie = common::login_cookie(&app, &admin_email, pw).await;
    let mgr_cookie = common::login_cookie(&app, &mgr_email, pw).await;
    let op_cookie = common::login_cookie(&app, &op_email, pw).await;
    let (_mgr_key_id, mgr_key) = common::seed_api_key(&app_pool, admin_id, "manager").await;
    let (_op_key_id, op_key) = common::seed_api_key(&app_pool, admin_id, "operator").await;
    let (_ro_key_id, ro_key) = common::seed_api_key(&app_pool, admin_id, "readonly").await;

    let secret_note = format!("Supplier rebate code SECRET-{}", Uuid::new_v4().simple());
    let sku_raw = format!("hv-{}", &Uuid::new_v4().simple().to_string()[..8]);
    let sku_upper = sku_raw.to_ascii_uppercase();
    let barcode = format!("890142{}", &Uuid::new_v4().simple().to_string()[..6]);

    // operator cannot create products
    let op_create = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::POST)
                .uri("/api/v1/products")
                .header(header::COOKIE, &op_cookie)
                .header(header::ORIGIN, "http://localhost:5173")
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(
                    json!({
                        "sku": sku_raw,
                        "name": "Unauthorized Item",
                        "category_id": cat_id,
                        "base_unit": "ea",
                        "bin_location": "A-01-01"
                    })
                    .to_string(),
                ))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(op_create.status(), StatusCode::FORBIDDEN);

    // discrete unit with allow_fractional=true is rejected
    let bad_frac = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::POST)
                .uri("/api/v1/products")
                .header(header::COOKIE, &mgr_cookie)
                .header(header::ORIGIN, "http://localhost:5173")
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(
                    json!({
                        "sku": sku_raw,
                        "name": "Bad Discrete",
                        "category_id": cat_id,
                        "base_unit": "ea",
                        "allow_fractional": true,
                        "bin_location": "A-01-01"
                    })
                    .to_string(),
                ))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(bad_frac.status(), StatusCode::UNPROCESSABLE_ENTITY);
    assert_eq!(
        common::json_body(bad_frac).await["error"]["code"],
        "FRACTIONAL_NOT_ALLOWED"
    );

    // create product with confidential notes and atomic initial stock
    let create_res = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::POST)
                .uri("/api/v1/products")
                .header(header::COOKIE, &mgr_cookie)
                .header(header::ORIGIN, "http://localhost:5173")
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(
                    json!({
                        "sku": sku_raw,
                        "barcode": barcode,
                        "name": "Sealed Roller Bearing 6204",
                        "description": "High-load radial bearing",
                        "category_id": cat_id,
                        "base_unit": "ea",
                        "allow_fractional": false,
                        "bin_location": "A-04-02",
                        "reorder_point": "20",
                        "unit_price_eur": "34.50",
                        "notes": secret_note,
                        "initial_quantity": "14",
                        "initial_unit_cost_eur": "18.450000"
                    })
                    .to_string(),
                ))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(create_res.status(), StatusCode::CREATED);
    let created = common::json_body(create_res).await;
    let prod_id = created["id"].as_str().unwrap().to_string();
    assert_eq!(created["sku"], sku_upper);
    assert_eq!(created["quantity_on_hand"], "14.0000");
    assert_eq!(created["line_valuation_eur"], "258.30");
    assert_eq!(created["has_encrypted_notes"], true);
    assert_eq!(created["notes"], secret_note);

    // verify raw ciphertext in postgres is versioned envelope (0x01) and never plaintext
    let raw_bytes: Option<Vec<u8>> =
        sqlx::query_scalar("SELECT encrypted_notes FROM public.products WHERE id = $1::uuid")
            .bind(&prod_id)
            .fetch_one(&app_pool)
            .await
            .unwrap();
    let cipher = raw_bytes.expect("ciphertext present");
    assert_eq!(cipher[0], 0x01);
    assert!(!String::from_utf8_lossy(&cipher).contains(&secret_note));

    // verify product.create audit row omits plaintext notes
    let create_audit: Value = sqlx::query_scalar(
        "SELECT details FROM public.audit_logs WHERE entity_type = 'product' AND entity_id = $1 AND action = 'product.create'",
    )
    .bind(&prod_id)
    .fetch_one(&app_pool)
    .await
    .unwrap();
    assert_eq!(create_audit["has_encrypted_notes"], true);
    assert!(!create_audit.to_string().contains(&secret_note));

    // admin, manager session, and manager api key receive decrypted notes across detail & lookup
    for (hdr, val) in [
        (header::COOKIE.as_str(), admin_cookie.as_str()),
        (header::COOKIE.as_str(), mgr_cookie.as_str()),
        ("x-api-key", mgr_key.as_str()),
    ] {
        for path in [
            format!("/api/v1/products/{prod_id}"),
            format!("/api/v1/products/lookup?code={barcode}"),
        ] {
            let res = app
                .clone()
                .oneshot(
                    Request::builder()
                        .uri(&path)
                        .header(hdr, val)
                        .body(Body::empty())
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(res.status(), StatusCode::OK);
            let body = common::json_body(res).await;
            assert_eq!(body["has_encrypted_notes"], true);
            assert_eq!(body["notes"], secret_note);
        }
    }

    // operator session, operator key, and readonly key must never receive plaintext notes
    for (hdr, val) in [
        (header::COOKIE.as_str(), op_cookie.as_str()),
        ("x-api-key", op_key.as_str()),
        ("x-api-key", ro_key.as_str()),
    ] {
        for path in [
            format!("/api/v1/products/{prod_id}"),
            format!("/api/v1/products/lookup?code={sku_upper}"),
            format!("/api/v1/products?search={sku_upper}"),
        ] {
            let res = app
                .clone()
                .oneshot(
                    Request::builder()
                        .uri(&path)
                        .header(hdr, val)
                        .body(Body::empty())
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(res.status(), StatusCode::OK);
            let body = common::json_body(res).await;
            let text = serde_json::to_string(&body).unwrap();
            assert!(!text.contains(&secret_note));
            assert!(!text.contains("\"notes\""));
        }
    }

    // patch clears notes and barcode via explicit null, then no-op skips extra audit row
    let clear_res = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::PATCH)
                .uri(format!("/api/v1/products/{prod_id}"))
                .header(header::COOKIE, &mgr_cookie)
                .header(header::ORIGIN, "http://localhost:5173")
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(
                    json!({ "notes": null, "barcode": null }).to_string(),
                ))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(clear_res.status(), StatusCode::OK);
    let cleared = common::json_body(clear_res).await;
    assert_eq!(cleared["has_encrypted_notes"], false);
    assert!(cleared.get("notes").is_none());
    assert!(cleared["barcode"].is_null());

    let noop_patch = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::PATCH)
                .uri(format!("/api/v1/products/{prod_id}"))
                .header(header::COOKIE, &mgr_cookie)
                .header(header::ORIGIN, "http://localhost:5173")
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(json!({ "bin_location": "A-04-02" }).to_string()))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(noop_patch.status(), StatusCode::OK);

    let update_count: i64 = sqlx::query_scalar(
        "SELECT COUNT(*) FROM public.audit_logs WHERE entity_type = 'product' AND entity_id = $1 AND action = 'product.update'",
    )
    .bind(&prod_id)
    .fetch_one(&app_pool)
    .await
    .unwrap();
    assert_eq!(update_count, 1);

    // archive and unarchive record dedicated audit actions
    let archive_res = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::PATCH)
                .uri(format!("/api/v1/products/{prod_id}"))
                .header(header::COOKIE, &mgr_cookie)
                .header(header::ORIGIN, "http://localhost:5173")
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(json!({ "is_archived": true }).to_string()))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(archive_res.status(), StatusCode::OK);
    assert_eq!(common::json_body(archive_res).await["is_archived"], true);

    let unarchive_res = app
        .oneshot(
            Request::builder()
                .method(Method::PATCH)
                .uri(format!("/api/v1/products/{prod_id}"))
                .header(header::COOKIE, &mgr_cookie)
                .header(header::ORIGIN, "http://localhost:5173")
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(json!({ "is_archived": false }).to_string()))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(unarchive_res.status(), StatusCode::OK);

    let arch_cnt: i64 = sqlx::query_scalar(
        "SELECT COUNT(*) FROM public.audit_logs WHERE entity_type = 'product' AND entity_id = $1 AND action IN ('product.archive', 'product.unarchive')",
    )
    .bind(&prod_id)
    .fetch_one(&app_pool)
    .await
    .unwrap();
    assert_eq!(arch_cnt, 2);
}

#[tokio::test]
async fn products_search_sort_pagination_and_barcode_lookup() {
    let (_owner_pool, app_pool) = common::setup_pools().await;
    let pw = "catalog_search_pass_2026!";

    let (_mgr_id, mgr_email) = common::seed_user(&app_pool, "manager", true, pw).await;
    let (_, cat_id) = common::seed_actor_and_category(&app_pool).await;

    let app = routes::build_router(AppState::new(
        app_pool.clone(),
        Arc::new(common::test_app_config(false)),
    ));
    let mgr_cookie = common::login_cookie(&app, &mgr_email, pw).await;

    let tag = &Uuid::new_v4().simple().to_string()[..6].to_ascii_uppercase();
    let sku_low = format!("LOW_{tag}");
    let sku_high = format!("HIGH_{tag}");
    let sku_arch = format!("ARCH_{tag}");

    for (sku, name, qty, cost, reorder) in [
        (&sku_low, format!("Cable Reel {tag}"), "3.5", "10.00", "10"),
        (&sku_high, format!("Copper Wire {tag}"), "50", "25.00", "5"),
        (&sku_arch, format!("Old Spool {tag}"), "10", "5.00", "5"),
    ] {
        let res = app
            .clone()
            .oneshot(
                Request::builder()
                    .method(Method::POST)
                    .uri("/api/v1/products")
                    .header(header::COOKIE, &mgr_cookie)
                    .header(header::ORIGIN, "http://localhost:5173")
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(
                        json!({
                            "sku": sku,
                            "name": name,
                            "category_id": cat_id,
                            "base_unit": "kg",
                            "allow_fractional": true,
                            "bin_location": "B-02-01",
                            "reorder_point": reorder,
                            "unit_price_eur": "40.00",
                            "initial_quantity": qty,
                            "initial_unit_cost_eur": cost
                        })
                        .to_string(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(res.status(), StatusCode::CREATED);
        if sku == &sku_arch {
            let arch_id = common::json_body(res).await["id"]
                .as_str()
                .unwrap()
                .to_string();
            let a_res = app
                .clone()
                .oneshot(
                    Request::builder()
                        .method(Method::PATCH)
                        .uri(format!("/api/v1/products/{arch_id}"))
                        .header(header::COOKIE, &mgr_cookie)
                        .header(header::ORIGIN, "http://localhost:5173")
                        .header(header::CONTENT_TYPE, "application/json")
                        .body(Body::from(json!({ "is_archived": true }).to_string()))
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(a_res.status(), StatusCode::OK);
        }
    }

    // sql injection probe in search returns 0 rows safely
    let sqli_res = app
        .clone()
        .oneshot(
            Request::builder()
                .uri("/api/v1/products?search=%27%20OR%201%3D1%20--")
                .header(header::COOKIE, &mgr_cookie)
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(sqli_res.status(), StatusCode::OK);
    assert_eq!(common::json_body(sqli_res).await["total"], 0);

    // default excludes archived; sort_by=line_valuation_eur desc puts HIGH before LOW
    let sorted_res = app
        .clone()
        .oneshot(
            Request::builder()
                .uri(format!(
                    "/api/v1/products?category_id={cat_id}&sort_by=line_valuation_eur&sort_dir=desc"
                ))
                .header(header::COOKIE, &mgr_cookie)
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(sorted_res.status(), StatusCode::OK);
    let sorted = common::json_body(sorted_res).await;
    assert_eq!(sorted["total"], 2);
    assert_eq!(sorted["items"][0]["sku"], sku_high);
    assert_eq!(sorted["items"][1]["sku"], sku_low);

    // include_archived=true returns all 3
    let with_arch = app
        .clone()
        .oneshot(
            Request::builder()
                .uri(format!(
                    "/api/v1/products?category_id={cat_id}&include_archived=true"
                ))
                .header(header::COOKIE, &mgr_cookie)
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(common::json_body(with_arch).await["total"], 3);

    // low_stock_only=true returns only sku_low
    let low_only = app
        .clone()
        .oneshot(
            Request::builder()
                .uri(format!(
                    "/api/v1/products?category_id={cat_id}&low_stock_only=true"
                ))
                .header(header::COOKIE, &mgr_cookie)
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    let low_json = common::json_body(low_only).await;
    assert_eq!(low_json["total"], 1);
    assert_eq!(low_json["items"][0]["sku"], sku_low);

    // invalid sort_by rejected with 422
    let bad_sort = app
        .clone()
        .oneshot(
            Request::builder()
                .uri("/api/v1/products?sort_by=password_hash")
                .header(header::COOKIE, &mgr_cookie)
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(bad_sort.status(), StatusCode::UNPROCESSABLE_ENTITY);
    assert_eq!(
        common::json_body(bad_sort).await["error"]["code"],
        "INVALID_SORT_BY"
    );

    // lookup by lowercase sku works; unknown code -> 404; bad uuid -> 400
    let lookup_ok = app
        .clone()
        .oneshot(
            Request::builder()
                .uri(format!(
                    "/api/v1/products/lookup?code={}",
                    sku_low.to_ascii_lowercase()
                ))
                .header(header::COOKIE, &mgr_cookie)
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(lookup_ok.status(), StatusCode::OK);
    assert_eq!(common::json_body(lookup_ok).await["sku"], sku_low);

    let lookup_missing = app
        .clone()
        .oneshot(
            Request::builder()
                .uri("/api/v1/products/lookup?code=DOES-NOT-EXIST-999")
                .header(header::COOKIE, &mgr_cookie)
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(lookup_missing.status(), StatusCode::NOT_FOUND);

    let bad_uuid = app
        .oneshot(
            Request::builder()
                .uri("/api/v1/products/not-a-uuid")
                .header(header::COOKIE, &mgr_cookie)
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(bad_uuid.status(), StatusCode::BAD_REQUEST);
    assert_eq!(
        common::json_body(bad_uuid).await["error"]["code"],
        "INVALID_PATH_PARAM"
    );
}
