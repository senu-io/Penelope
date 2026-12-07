<p align="center">
  <img src="assets/logo/logo_128.png" alt="Penelope logo" width="84">
</p>

<h1 align="center">Penelope</h1>

<p align="center">
  Self-hosted warehouse inventory, ACID stock ledger, and audit management system.<br>
  Built with Rust (Axum + SQLx), PostgreSQL 16, and React 18.
</p>

<p align="center">
  <a href="https://github.com/senu-io/Penelope/releases/tag/v1.0.0-alpha.3"><img src="https://img.shields.io/badge/release-v1.0.0--alpha.3-326E6E" alt="Release: v1.0.0-alpha.3"></a>
  <a href="https://github.com/senu-io/Penelope/releases"><img src="https://img.shields.io/badge/platform-Linux%20%7C%20Windows-CE7D36" alt="Platform: Linux and Windows"></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-Apache%202.0-141414" alt="Apache 2.0 License"></a>
</p>

<p align="center">
  <a href="#features">Features</a> &middot;
  <a href="#screenshots">Screenshots</a> &middot;
  <a href="#quick-start">Quick Start</a> &middot;
  <a href="#architecture">Architecture</a> &middot;
  <a href="#security-model">Security</a> &middot;
  <a href="#configuration">Configuration</a> &middot;
  <a href="#testing">Testing</a>
</p>

<p align="center">
  <img src="assets/screenshots/overview.png" alt="Penelope Operational Overview showing EUR inventory valuation, category breakdown, and low-stock triage" width="100%">
</p>

---

## Overview

Penelope is a self-hosted warehouse and inventory management system designed for teams that want transactional stock integrity and local data ownership without recurring SaaS seat fees. A single compiled Rust binary serves both the `/api/v1` REST API and the built React web client, backed by a least-privilege PostgreSQL 16 database.

## Features

- **Product and SKU Catalog:** Full CRUD for SKUs, printable ASCII barcodes, categories, units of measure (`ea`, `box`, `pallet`, `kg`, `l`, `m`), bin locations, reorder thresholds, Moving Weighted Average (MWA) EUR cost tracking (`total_cost_basis_eur` and `unit_cost_eur`), and AES-256-GCM encrypted confidential notes.
- **Append-Only ACID Stock Ledger:** Idempotent, row-locked stock movements (`initial`, `receive`, `dispatch`, `cycle_count`, `damage`) executed through `SECURITY DEFINER` PostgreSQL functions and protected by append-only triggers.
- **Operational Overview and Quick Lookup:** Real-time KPI strip, category valuation chart, low-stock triage queue, recent ledger activity, and `/` or `Ctrl+K` instant SKU/barcode lookup.
- **Printable Barcode and QR Labels:** Pure SVG Code-128B barcodes and ISO/IEC 18004 QR codes (Versions 1 to 12, up to 287 bytes) with a monochrome `@media print` label sheet layout.
- **CSV and JSON Data Exchange (`data_io`):** Atomic bulk product imports with a `dry_run` row validation preview, plus formula-injection-safe CSV and JSON exports for products, ledger history, and audit logs.
- **Role-Based Access Control and Audit Trail:** Three roles (`admin`, `manager`, `operator`), scoped SHA-256 API keys (`pen_live_...`), and a role-scoped chronological audit log.
- **Cross-Platform Control Panels:** Native Windows GUI (`Penelope Control Panel.exe`) and interactive Linux shell console (`penelope-panel.sh`) for first-run secret generation, safe encryption key rotation, PostgreSQL management, and live logs.

## Screenshots

<table>
  <tr>
    <td width="50%" align="center">
      <img src="assets/screenshots/catalog.png" alt="Product catalog with SKU search, MWA unit cost, bin locations, and encrypted note indicators">
      <br>
      <sub><strong>Product Catalog</strong>: SKU search, MWA cost basis, bin locations, and confidential notes.</sub>
    </td>
    <td width="50%" align="center">
      <img src="assets/screenshots/ledger.png" alt="Immutable stock ledger showing chronological inventory movements and balance history">
      <br>
      <sub><strong>Stock Ledger</strong>: Append-only movement history with idempotent adjustments.</sub>
    </td>
  </tr>
  <tr>
    <td width="50%" align="center">
      <img src="assets/screenshots/audit.png" alt="Role-scoped audit trail with actor, action, and resource filtering">
      <br>
      <sub><strong>Audit Log</strong>: Chronological, tamper-evident trail filterable by actor and action.</sub>
    </td>
    <td width="50%" align="center">
      <img src="assets/screenshots/admin.png" alt="Access governance panel for user roles and scoped API keys">
      <br>
      <sub><strong>Access and API Keys</strong>: User role management and instant API key minting or revocation.</sub>
    </td>
  </tr>
</table>

## Quick Start

### Pre-Built Release

Tagged GitHub Releases (`v*`) ship pre-built `linux-x86_64` and `windows-x86_64` archives containing the compiled backend binary, `dist/` web bundle, control panel, `docker-compose.yml`, and `SHA256SUMS.txt`. Docker Engine or Docker Desktop is required for PostgreSQL 16.

1. Download the archive for your platform from [GitHub Releases](https://github.com/senu-io/Penelope/releases) and verify its digest:

   ```bash
   sha256sum -c SHA256SUMS.txt
   ```

2. Extract the archive and launch **`Penelope Control Panel.exe`** (Windows) or **`./penelope-panel.sh`** (Linux).
3. Click **Init .env (Secrets)** (or select option `5` on Linux) to generate `.env` with fresh 256-bit cryptographic secrets and an initial admin password.
4. Click **Start All** (or option `1` on Linux), then open `http://127.0.0.1:8080` and sign in with the generated credentials.

<details>
<summary>Manual CLI startup (without the control panel)</summary>

```bash
cp .sample_env.env .env
# replace CHANGE_ME_* placeholders in .env and uncomment FRONTEND_DIST_DIR=./dist
docker compose up -d
RUN_MIGRATIONS_ON_STARTUP=true BOOTSTRAP_INITIAL_ADMIN=true ./penelope-backend
```

</details>

### Run From Source

Prerequisites: Rust stable toolchain, Node.js 22+, and Docker (for PostgreSQL 16).

1. Prepare environment secrets and start PostgreSQL 16 (set `RUN_MIGRATIONS_ON_STARTUP=true` and `BOOTSTRAP_INITIAL_ADMIN=true` for the first boot):

   ```bash
   cp .sample_env.env .env
   # fill in CHANGE_ME_* secrets in .env (or use ./control-panel/linux/penelope-panel.sh --init-env)
   docker compose up -d
   ```

2. Start the Rust API server (`http://127.0.0.1:8080`):

   ```bash
   cd backend
   cargo run
   ```

3. Start the React + Vite dev server (`http://localhost:5173`, proxying `/api` to `:8080`):

   ```bash
   cd frontend
   npm install
   npm run dev
   ```

## Architecture

Penelope runs as a three-tier layered modular monolith so cross-table writes commit inside a single PostgreSQL ACID transaction with zero microservice overhead.

```mermaid
flowchart LR
  UI["React 18 + Vite SPA\n(Tideline UI)"]
  API["Rust Axum 0.7 API\nTower Security Guards + Domain Services"]
  DB["PostgreSQL 16\n3-Role Isolation + SECURITY DEFINER + Triggers"]

  UI -- "HTTPS / JSON (/api/v1)\nHttpOnly Cookie or X-API-Key" --> API
  API -- "SQLx Parameterized Queries\n(penelope_app least-privilege)" --> DB
```

| Layer | Technology |
| :--- | :--- |
| Backend | Rust, Axum 0.7, Tokio, SQLx 0.8, Tower, Rust Decimal |
| Database | PostgreSQL 16 (3-role privilege separation, append-only triggers) |
| Cryptography | Argon2id, Versioned AES-256-GCM + AAD, HMAC-SHA256, SHA-256 |
| Frontend | React 18, Vite 6, TypeScript, Tailwind CSS, TanStack Query and Table |
| CI and Releases | GitHub Actions (`ci.yml` + gated `release.yml` with archive smoke tests) |

## Security Model

| Area | Implementation |
| :--- | :--- |
| Passwords and Sessions | Argon2id password hashing; `HttpOnly` `SameSite=Lax` session cookies keyed with `SESSION_SECRET`; idle (24h) and absolute (168h) TTLs |
| API Keys and CSRF | Scoped `pen_live_...` keys stored as SHA-256 hashes only; `Origin`/`Referer` CSRF validation on cookie-authenticated mutations |
| Field Encryption | Confidential product notes encrypted with versioned AES-256-GCM (`0x01 \| key_id \| 12B nonce \| ciphertext \| 16B tag`) bound to row UUID via AAD; multi-key `KeyRing` for zero-downtime rotation |
| Database Isolation | Three PostgreSQL roles: `postgres` (bootstrap only), `penelope_owner` (migrations), `penelope_app` (least-privilege DML, locked stock/cost columns) |
| HTTP Hardening | CSP, `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`, `Referrer-Policy`, `Permissions-Policy`, optional HSTS, IP token-bucket rate limiting, and `no-store` on `/api/*` (with `immutable` caching on hashed `/assets/*`) |

## Configuration

Copy `.sample_env.env` to `.env` and never commit `.env` to Git.

| Variable(s) | Purpose |
| :--- | :--- |
| `POSTGRES_USER`, `POSTGRES_PASSWORD` | Bootstrap superuser used by `backend/docker/init-db.sh` only when the PostgreSQL volume is empty |
| `POSTGRES_OWNER_USER`, `POSTGRES_OWNER_PASSWORD`, `MIGRATION_DATABASE_URL` | Non-superuser schema owner used for SQLx migrations (rejected if equal to `DATABASE_URL`) |
| `POSTGRES_APP_USER`, `POSTGRES_APP_PASSWORD`, `DATABASE_URL` | Least-privilege runtime connection used by the API server |
| `SESSION_SECRET` | 64-character hex (256-bit) session key; placeholders and all-zero values are rejected on startup |
| `PENELOPE_ACTIVE_KEY_ID`, `PENELOPE_ENCRYPTION_KEYS` | Versioned `<id>:<64_hex_chars>` AES-256-GCM keyring (comma-separated for key rotation) |
| `RUN_MIGRATIONS_ON_STARTUP`, `BOOTSTRAP_INITIAL_ADMIN` | Optional startup migration and first-run admin creation (`INITIAL_ADMIN_EMAIL`, `INITIAL_ADMIN_PASSWORD`, `INITIAL_ADMIN_NAME`) |
| `FRONTEND_ORIGIN`, `FRONTEND_DIST_DIR`, `COOKIE_SECURE` | Allowed CORS/CSRF origins, optional single-server static SPA directory, and HTTPS `Secure` cookie + HSTS toggle |
| `SESSION_IDLE_TTL_HOURS`, `SESSION_ABSOLUTE_TTL_HOURS` | Session timeout windows (default `24` and `168` hours) |
| `RATE_LIMIT_AUTH_PER_MIN`, `RATE_LIMIT_API_PER_MIN` | Per-IP rate limit buckets (default `10` and `120` requests per minute) |

> **Note on updating secrets in an existing deployment:**
> - **Encryption keys:** Always keep older key IDs in `PENELOPE_ENCRYPTION_KEYS` when rotating to a new `PENELOPE_ACTIVE_KEY_ID` so previously encrypted product notes remain readable. Both control panels provide a built-in **Rotate Encryption Key** action that backs up `.env` first and preserves prior keys.
> - **Database passwords:** Changing PostgreSQL passwords in `.env` does not update roles inside an already-initialized PostgreSQL data volume. Update role passwords with coordinated `ALTER ROLE` statements rather than wiping the database volume.

## Repository Structure

```text
.
├── .github/
│   ├── release-notes/             # Versioned release notes published by release.yml
│   └── workflows/                 # CI (ci.yml) and gated Release (release.yml) workflows
├── assets/                        # Project logos and README screenshots
├── backend/                       # Rust backend (Axum, SQLx migrations, integration tests)
├── control-panel/                 # Windows GUI (C#) and Linux interactive (Bash) control panels
├── frontend/                      # React 18 + Vite + TypeScript client (Tideline UI)
├── scripts/                       # Repository checks (release notes copy check)
├── unit_test/                     # Test runner script and fixtures
├── .sample_env.env                # Environment configuration template
├── docker-compose.yml             # PostgreSQL 16 service definition
├── THIRD_PARTY_NOTICES.md         # Licenses for bundled fonts and icons
└── LICENSE                        # Apache License 2.0
```

## Testing

Run the full backend and frontend test suite locally (PostgreSQL 16 container running):

```powershell
.\unit_test\scripts\run_tests.ps1 -Suite full
```

Or run backend and frontend checks directly:

```bash
# backend formatting, lint, unit, and integration tests
cd backend
cargo fmt --all -- --check
cargo clippy --all-targets --all-features -- -D warnings
cargo test --lib --locked

# frontend audit, typecheck, build, and unit tests
cd frontend
npm audit --omit=dev
npm run typecheck
npm run build
npm test
```

For individual test targets and integration suite details, see [unit_test/Test_Info.md](unit_test/Test_Info.md).

## License

Licensed under the [Apache License, Version 2.0](LICENSE). Third-party font and icon licenses are listed in [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
