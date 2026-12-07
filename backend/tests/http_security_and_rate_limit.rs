mod common;

use axum::body::Body;
use axum::extract::ConnectInfo;
use axum::http::{header, Method, Request, StatusCode};
use penelope_backend::config::AppConfig;
use penelope_backend::guards::security_headers::{CSP_POLICY, HSTS_POLICY, PERMISSIONS_POLICY};
use penelope_backend::{routes, AppState};
use serde_json::json;
use sqlx::postgres::{PgConnectOptions, PgPoolOptions};
use sqlx::PgPool;
use std::net::SocketAddr;
use std::sync::Arc;
use tower::ServiceExt;
use uuid::Uuid;

fn lazy_pool() -> PgPool {
    PgPoolOptions::new().connect_lazy_with(
        PgConnectOptions::new()
            .host("127.0.0.1")
            .port(5432)
            .username("penelope_app")
            .database("penelope_db"),
    )
}

fn config_with_limits(cookie_secure: bool, auth_per_min: u32, api_per_min: u32) -> AppConfig {
    let key_hex = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";
    let session_hex = "fedcba9876543210fedcba9876543210fedcba9876543210fedcba9876543210";
    AppConfig::from_pairs([
        (
            "DATABASE_URL",
            "postgres://penelope_app:penelope_app_password@127.0.0.1:5432/penelope_db".to_string(),
        ),
        ("FRONTEND_ORIGIN", "http://localhost:5173".to_string()),
        ("SESSION_SECRET", session_hex.to_string()),
        ("PENELOPE_ACTIVE_KEY_ID", "1".to_string()),
        ("PENELOPE_ENCRYPTION_KEYS", format!("1:{key_hex}")),
        (
            "COOKIE_SECURE",
            if cookie_secure { "true" } else { "false" }.to_string(),
        ),
        ("RATE_LIMIT_AUTH_PER_MIN", auth_per_min.to_string()),
        ("RATE_LIMIT_API_PER_MIN", api_per_min.to_string()),
    ])
    .expect("valid test config")
}

fn assert_security_headers_with_cache(
    headers: &axum::http::HeaderMap,
    expect_hsts: bool,
    expected_cache_control: &str,
) {
    assert_eq!(headers.get("content-security-policy").unwrap(), CSP_POLICY);
    assert_eq!(
        headers.get(header::X_CONTENT_TYPE_OPTIONS).unwrap(),
        "nosniff"
    );
    assert_eq!(headers.get(header::X_FRAME_OPTIONS).unwrap(), "DENY");
    assert_eq!(
        headers.get("referrer-policy").unwrap(),
        "strict-origin-when-cross-origin"
    );
    assert_eq!(
        headers.get("permissions-policy").unwrap(),
        PERMISSIONS_POLICY
    );
    assert_eq!(
        headers.get(header::CACHE_CONTROL).unwrap(),
        expected_cache_control
    );
    if expect_hsts {
        assert_eq!(
            headers.get(header::STRICT_TRANSPORT_SECURITY).unwrap(),
            HSTS_POLICY
        );
    } else {
        assert!(headers.get(header::STRICT_TRANSPORT_SECURITY).is_none());
    }
}

fn assert_security_headers(headers: &axum::http::HeaderMap, expect_hsts: bool) {
    assert_security_headers_with_cache(headers, expect_hsts, "no-store");
}

fn with_peer_ip(builder: axum::http::request::Builder, ip: [u8; 4], body: Body) -> Request<Body> {
    builder
        .extension(ConnectInfo(SocketAddr::from((ip, 40000))))
        .body(body)
        .unwrap()
}

#[tokio::test]
async fn security_headers_cors_and_body_limit_enforced_across_statuses() {
    let app = routes::build_router(AppState::new(
        lazy_pool(),
        Arc::new(config_with_limits(false, 60, 240)),
    ));

    let live_res = app
        .clone()
        .oneshot(
            Request::builder()
                .uri("/api/v1/health/live")
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(live_res.status(), StatusCode::OK);
    assert_security_headers(live_res.headers(), false);

    let unauth_res = app
        .clone()
        .oneshot(
            Request::builder()
                .uri("/api/v1/auth/me")
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(unauth_res.status(), StatusCode::UNAUTHORIZED);
    assert_security_headers(unauth_res.headers(), false);

    let not_found_res = app
        .clone()
        .oneshot(
            Request::builder()
                .uri("/api/v1/unknown-path")
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(not_found_res.status(), StatusCode::NOT_FOUND);
    assert_security_headers(not_found_res.headers(), false);
    assert_eq!(
        common::json_body(not_found_res).await["error"]["code"],
        "ROUTE_NOT_FOUND"
    );

    let bad_method_res = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::GET)
                .uri("/api/v1/auth/login")
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(bad_method_res.status(), StatusCode::METHOD_NOT_ALLOWED);
    assert_security_headers(bad_method_res.headers(), false);
    assert_eq!(
        common::json_body(bad_method_res).await["error"]["code"],
        "METHOD_NOT_ALLOWED"
    );

    // payload over 2 MB hits DefaultBodyLimit and returns a json 413 envelope with security headers
    let oversized_body = format!(
        r#"{{"email":"a@b.c","password":"{}"}}"#,
        "x".repeat(2 * 1024 * 1024 + 128)
    );
    let too_large_res = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::POST)
                .uri("/api/v1/auth/login")
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(oversized_body))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(too_large_res.status(), StatusCode::PAYLOAD_TOO_LARGE);
    assert_security_headers(too_large_res.headers(), false);
    assert_eq!(
        common::json_body(too_large_res).await["error"]["code"],
        "PAYLOAD_TOO_LARGE"
    );

    let ok_preflight = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::OPTIONS)
                .uri("/api/v1/admin/users")
                .header(header::ORIGIN, "http://localhost:5173")
                .header(header::ACCESS_CONTROL_REQUEST_METHOD, "POST")
                .header(
                    header::ACCESS_CONTROL_REQUEST_HEADERS,
                    "content-type, idempotency-key, x-api-key",
                )
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_security_headers(ok_preflight.headers(), false);
    assert_eq!(
        ok_preflight
            .headers()
            .get(header::ACCESS_CONTROL_ALLOW_ORIGIN)
            .unwrap(),
        "http://localhost:5173"
    );
    assert_eq!(
        ok_preflight
            .headers()
            .get(header::ACCESS_CONTROL_ALLOW_CREDENTIALS)
            .unwrap(),
        "true"
    );

    let evil_preflight = app
        .oneshot(
            Request::builder()
                .method(Method::OPTIONS)
                .uri("/api/v1/admin/users")
                .header(header::ORIGIN, "https://evil.example")
                .header(header::ACCESS_CONTROL_REQUEST_METHOD, "POST")
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert!(evil_preflight
        .headers()
        .get(header::ACCESS_CONTROL_ALLOW_ORIGIN)
        .is_none());

    let https_app = routes::build_router(AppState::new(
        lazy_pool(),
        Arc::new(config_with_limits(true, 60, 240)),
    ));
    let https_res = https_app
        .oneshot(
            Request::builder()
                .uri("/api/v1/health/live")
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(https_res.status(), StatusCode::OK);
    assert_security_headers(https_res.headers(), true);
}

#[tokio::test]
async fn rate_limiter_enforces_auth_and_api_buckets_isolates_ips_and_exempts_health() {
    let app = routes::build_router(AppState::new(
        lazy_pool(),
        Arc::new(config_with_limits(false, 10, 4)),
    ));

    let ip_a = [10, 0, 0, 1];
    let ip_b = [10, 0, 0, 2];

    // consume 9 auth tokens via blank login (fails 422 before db/argon2) + 1 via unauthenticated logout (401)
    for _ in 0..9 {
        let req = with_peer_ip(
            Request::builder()
                .method(Method::POST)
                .uri("/api/v1/auth/login")
                .header(header::CONTENT_TYPE, "application/json"),
            ip_a,
            Body::from(r#"{"email":"","password":""}"#),
        );
        let res = app.clone().oneshot(req).await.unwrap();
        assert_eq!(res.status(), StatusCode::UNPROCESSABLE_ENTITY);
    }

    let logout_req = with_peer_ip(
        Request::builder()
            .method(Method::POST)
            .uri("/api/v1/auth/logout"),
        ip_a,
        Body::empty(),
    );
    let logout_res = app.clone().oneshot(logout_req).await.unwrap();
    assert_eq!(logout_res.status(), StatusCode::UNAUTHORIZED);

    // 11th auth call from ip_a must 429 even if client spoofs X-Forwarded-For
    let limited_req = with_peer_ip(
        Request::builder()
            .method(Method::POST)
            .uri("/api/v1/auth/login")
            .header(header::CONTENT_TYPE, "application/json")
            .header(header::ORIGIN, "http://localhost:5173")
            .header("x-forwarded-for", "198.51.100.99"),
        ip_a,
        Body::from(r#"{"email":"","password":""}"#),
    );
    let limited_res = app.clone().oneshot(limited_req).await.unwrap();
    assert_eq!(limited_res.status(), StatusCode::TOO_MANY_REQUESTS);
    assert_security_headers(limited_res.headers(), false);
    assert_eq!(
        limited_res
            .headers()
            .get(header::ACCESS_CONTROL_ALLOW_ORIGIN)
            .unwrap(),
        "http://localhost:5173"
    );
    let exposed = limited_res
        .headers()
        .get(header::ACCESS_CONTROL_EXPOSE_HEADERS)
        .unwrap()
        .to_str()
        .unwrap()
        .to_ascii_lowercase();
    assert!(exposed.contains("retry-after"));
    assert!(exposed.contains("content-disposition"));
    let retry_after: u64 = limited_res
        .headers()
        .get(header::RETRY_AFTER)
        .unwrap()
        .to_str()
        .unwrap()
        .parse()
        .unwrap();
    assert!(retry_after >= 1);
    assert_eq!(
        common::json_body(limited_res).await["error"]["code"],
        "RATE_LIMITED"
    );

    // different peer ip keeps its own auth bucket
    let other_ip_res = app
        .clone()
        .oneshot(with_peer_ip(
            Request::builder()
                .method(Method::POST)
                .uri("/api/v1/auth/login")
                .header(header::CONTENT_TYPE, "application/json"),
            ip_b,
            Body::from(r#"{"email":"","password":""}"#),
        ))
        .await
        .unwrap();
    assert_eq!(other_ip_res.status(), StatusCode::UNPROCESSABLE_ENTITY);

    // general api bucket is independent of auth bucket (4 allowed, 5th returns 429)
    for _ in 0..4 {
        let res = app
            .clone()
            .oneshot(with_peer_ip(
                Request::builder().uri("/api/v1/auth/me"),
                ip_a,
                Body::empty(),
            ))
            .await
            .unwrap();
        assert_eq!(res.status(), StatusCode::UNAUTHORIZED);
    }

    let api_limited = app
        .clone()
        .oneshot(with_peer_ip(
            Request::builder().uri("/api/v1/auth/me"),
            ip_a,
            Body::empty(),
        ))
        .await
        .unwrap();
    assert_eq!(api_limited.status(), StatusCode::TOO_MANY_REQUESTS);
    assert!(api_limited.headers().get(header::RETRY_AFTER).is_some());

    // health probes and cors preflights stay exempt even after both buckets are exhausted
    let health_res = app
        .clone()
        .oneshot(with_peer_ip(
            Request::builder().uri("/api/v1/health/live"),
            ip_a,
            Body::empty(),
        ))
        .await
        .unwrap();
    assert_eq!(health_res.status(), StatusCode::OK);

    let preflight_res = app
        .oneshot(with_peer_ip(
            Request::builder()
                .method(Method::OPTIONS)
                .uri("/api/v1/auth/login")
                .header(header::ORIGIN, "http://localhost:5173")
                .header(header::ACCESS_CONTROL_REQUEST_METHOD, "POST"),
            ip_a,
            Body::empty(),
        ))
        .await
        .unwrap();
    assert_ne!(preflight_res.status(), StatusCode::TOO_MANY_REQUESTS);
}

#[tokio::test]
async fn cookie_csrf_blocks_missing_null_and_mismatched_origins_on_admin_mutations() {
    let (_owner_pool, app_pool) = common::setup_pools().await;
    let pw = "csrf_admin_pass_2026!";
    let (_admin_id, admin_email) = common::seed_user(&app_pool, "admin", true, pw).await;
    let (op_id, _) = common::seed_user(&app_pool, "operator", true, pw).await;

    let app = routes::build_router(AppState::new(
        app_pool.clone(),
        Arc::new(common::test_app_config(false)),
    ));
    let admin_cookie = common::login_cookie(&app, &admin_email, pw).await;

    let mutations = [
        (
            Method::POST,
            "/api/v1/admin/users".to_string(),
            json!({
                "email": format!("csrf_{}@penelope.local", Uuid::new_v4().simple()),
                "full_name": "Blocked User",
                "password": "blocked_pass_2026!",
                "role": "operator"
            })
            .to_string(),
        ),
        (
            Method::PATCH,
            format!("/api/v1/admin/users/{op_id}"),
            json!({ "full_name": "Blocked Rename" }).to_string(),
        ),
        (
            Method::POST,
            "/api/v1/admin/api-keys".to_string(),
            json!({ "name": "Blocked Key", "role_scope": "readonly" }).to_string(),
        ),
    ];

    for (method, uri, body_str) in &mutations {
        let missing_origin = app
            .clone()
            .oneshot(
                Request::builder()
                    .method(method.clone())
                    .uri(uri)
                    .header(header::COOKIE, &admin_cookie)
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(body_str.clone()))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(missing_origin.status(), StatusCode::FORBIDDEN);

        // origin: null must still fail even when paired with an allowed referer
        let null_origin = app
            .clone()
            .oneshot(
                Request::builder()
                    .method(method.clone())
                    .uri(uri)
                    .header(header::COOKIE, &admin_cookie)
                    .header(header::ORIGIN, "null")
                    .header(header::REFERER, "http://localhost:5173/admin")
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(body_str.clone()))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(null_origin.status(), StatusCode::FORBIDDEN);

        let evil_origin = app
            .clone()
            .oneshot(
                Request::builder()
                    .method(method.clone())
                    .uri(uri)
                    .header(header::COOKIE, &admin_cookie)
                    .header(header::ORIGIN, "https://evil.example")
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(body_str.clone()))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(evil_origin.status(), StatusCode::FORBIDDEN);
    }

    let create_ok = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::POST)
                .uri("/api/v1/admin/api-keys")
                .header(header::COOKIE, &admin_cookie)
                .header(header::ORIGIN, "http://localhost:5173")
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(
                    json!({ "name": "CSRF Verified Key", "role_scope": "readonly" }).to_string(),
                ))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(create_ok.status(), StatusCode::CREATED);
    let key_id = common::json_body(create_ok).await["api_key"]["id"]
        .as_str()
        .unwrap()
        .to_string();

    let revoke_no_origin = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::DELETE)
                .uri(format!("/api/v1/admin/api-keys/{key_id}"))
                .header(header::COOKIE, &admin_cookie)
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(revoke_no_origin.status(), StatusCode::FORBIDDEN);

    let revoke_ok = app
        .oneshot(
            Request::builder()
                .method(Method::DELETE)
                .uri(format!("/api/v1/admin/api-keys/{key_id}"))
                .header(header::COOKIE, &admin_cookie)
                .header(header::ORIGIN, "http://localhost:5173")
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(revoke_ok.status(), StatusCode::OK);
}

#[tokio::test]
async fn spa_static_serving_handles_assets_client_routes_and_keeps_api_404s_json() {
    let temp_dir = std::env::temp_dir().join(format!("penelope_spa_test_{}", Uuid::new_v4()));
    let assets_dir = temp_dir.join("assets");
    std::fs::create_dir_all(&assets_dir).expect("create temp dist assets dir");
    std::fs::write(
        temp_dir.join("index.html"),
        "<!doctype html><html><body>penelope-spa</body></html>",
    )
    .expect("write index.html");
    std::fs::write(assets_dir.join("app.js"), "console.log('ok');").expect("write app.js");

    let key_hex = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";
    let session_hex = "fedcba9876543210fedcba9876543210fedcba9876543210fedcba9876543210";
    let cfg = AppConfig::from_pairs([
        (
            "DATABASE_URL",
            "postgres://penelope_app:penelope_app_password@127.0.0.1:5432/penelope_db".to_string(),
        ),
        ("FRONTEND_ORIGIN", "http://127.0.0.1:8080".to_string()),
        ("SESSION_SECRET", session_hex.to_string()),
        ("PENELOPE_ACTIVE_KEY_ID", "1".to_string()),
        ("PENELOPE_ENCRYPTION_KEYS", format!("1:{key_hex}")),
        ("RATE_LIMIT_AUTH_PER_MIN", "10".to_string()),
        ("RATE_LIMIT_API_PER_MIN", "1".to_string()),
        ("FRONTEND_DIST_DIR", temp_dir.to_string_lossy().into_owned()),
    ])
    .expect("valid spa test config");

    let app = routes::build_router(AppState::new(lazy_pool(), Arc::new(cfg)));
    let peer_ip = [10, 0, 0, 42];

    let root_res = app
        .clone()
        .oneshot(with_peer_ip(
            Request::builder().uri("/"),
            peer_ip,
            Body::empty(),
        ))
        .await
        .unwrap();
    assert_eq!(root_res.status(), StatusCode::OK);
    assert_security_headers_with_cache(root_res.headers(), false, "no-cache");
    let root_bytes = axum::body::to_bytes(root_res.into_body(), usize::MAX)
        .await
        .unwrap();
    assert!(std::str::from_utf8(&root_bytes)
        .unwrap()
        .contains("penelope-spa"));

    // static assets stay exempt from the 1/min api rate limit and get immutable caching
    for _ in 0..3 {
        let asset_res = app
            .clone()
            .oneshot(with_peer_ip(
                Request::builder().uri("/assets/app.js"),
                peer_ip,
                Body::empty(),
            ))
            .await
            .unwrap();
        assert_eq!(asset_res.status(), StatusCode::OK);
        assert_security_headers_with_cache(
            asset_res.headers(),
            false,
            "public, max-age=31536000, immutable",
        );
        let asset_bytes = axum::body::to_bytes(asset_res.into_body(), usize::MAX)
            .await
            .unwrap();
        assert_eq!(
            std::str::from_utf8(&asset_bytes).unwrap(),
            "console.log('ok');"
        );
    }

    // missing asset falls back to index.html and must not be cached as immutable
    let missing_asset_res = app
        .clone()
        .oneshot(with_peer_ip(
            Request::builder().uri("/assets/nonexistent.js"),
            peer_ip,
            Body::empty(),
        ))
        .await
        .unwrap();
    assert_eq!(missing_asset_res.status(), StatusCode::OK);
    assert_security_headers_with_cache(missing_asset_res.headers(), false, "no-cache");

    let client_route_res = app
        .clone()
        .oneshot(with_peer_ip(
            Request::builder().uri("/catalog"),
            peer_ip,
            Body::empty(),
        ))
        .await
        .unwrap();
    assert_eq!(client_route_res.status(), StatusCode::OK);
    let client_bytes = axum::body::to_bytes(client_route_res.into_body(), usize::MAX)
        .await
        .unwrap();
    assert!(std::str::from_utf8(&client_bytes)
        .unwrap()
        .contains("penelope-spa"));

    let unknown_v1 = app
        .clone()
        .oneshot(with_peer_ip(
            Request::builder().uri("/api/v1/does-not-exist"),
            peer_ip,
            Body::empty(),
        ))
        .await
        .unwrap();
    assert_eq!(unknown_v1.status(), StatusCode::NOT_FOUND);
    assert_security_headers(unknown_v1.headers(), false);
    let v1_json = common::json_body(unknown_v1).await;
    assert_eq!(v1_json["error"]["code"], "ROUTE_NOT_FOUND");

    let unknown_api = app
        .oneshot(with_peer_ip(
            Request::builder().uri("/api/does-not-exist"),
            peer_ip,
            Body::empty(),
        ))
        .await
        .unwrap();
    assert_eq!(unknown_api.status(), StatusCode::NOT_FOUND);
    let api_json = common::json_body(unknown_api).await;
    assert_eq!(api_json["error"]["code"], "ROUTE_NOT_FOUND");

    let _ = std::fs::remove_dir_all(&temp_dir);
}
