<p align="center">
  <img src="assets/logo/logo_128.png" alt="Penelope logo" width="88">
</p>

<h1 align="center">Penelope</h1>

<p align="center">
  Warehouse inventory, stock ledger, and audit management system.<br>
  <a href="https://github.com/senu-io/Penelope/actions/workflows/ci.yml"><img src="https://github.com/senu-io/Penelope/actions/workflows/ci.yml/badge.svg" alt="CI"></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-Apache%202.0-326E6E" alt="Apache 2.0 License"></a>
  <img src="https://img.shields.io/badge/version-v1.0.0--alpha.3-075431" alt="Version: v1.0.0-alpha.3">
</p>

---

Penelope is a self-hosted warehouse inventory management system backed by Rust (`Axum` + `SQLx`), PostgreSQL 16, and a React 18 + Vite web client.

## Features

- **Product & SKU Catalog:** Full CRUD for SKUs, barcodes, categories, units of measure (`ea`, `box`, `pallet`, `kg`, `l`, `m`), bin locations, reorder thresholds, Moving Weighted Average (MWA) EUR cost tracking (`total_cost_basis_eur` + `unit_cost_eur`), and AES-256-GCM encrypted confidential product notes.
- **ACID Stock Ledger:** Idempotent, row-locked stock movements (`initial`, `receive`, `dispatch`, `cycle_count`, `damage`) enforced by `SECURITY DEFINER` PostgreSQL functions and append-only ledger/audit triggers.
- **Operational Overview & Quick Scanner:** Ruled KPI strip, category valuation chart, low-stock triage table, recent ledger feed, and `/` or `Ctrl+K` quick barcode/SKU lookup.
- **Printable Barcode & QR Labels:** Pure SVG Code-128B and QR bin labels with `@media print` monochrome label sheet layout.
- **CSV & JSON Data Exchange (`data_io`):** All-or-nothing bulk product import with `dry_run` row validation preview and formula-injection-safe CSV/JSON exports for products, ledger, and audit logs.
- **Security, RBAC & Audit Trail:** Argon2id password hashing, HttpOnly sessions (`SESSION_SECRET`-keyed HMAC-SHA256) with Origin/Referer CSRF checks, SHA-256 scoped API keys (`pen_live_...`), 3-tier RBAC (`admin`, `manager`, `operator`), 3-tier PostgreSQL privilege separation, and role-scoped chronological audit logs.

## Technology Stack

| Layer | Technology |
| :--- | :--- |
| Backend | Rust, Axum, Tokio, SQLx, Tower, Rust Decimal |
| Database | PostgreSQL 16 |
| Cryptography | Argon2id, Versioned AES-256-GCM + AAD, SHA-256 |
| Frontend | React 18, Vite, TypeScript, Tailwind CSS, TanStack Table & Query |
| CI | GitHub Actions (`.github/workflows/ci.yml`) |

## Repository Structure

```text
.
├── .github/workflows/ci.yml       # GitHub Actions CI (backend + postgres 16 & frontend)
├── .github/workflows/release.yml  # GitHub Releases builder (Linux & Windows archives)
├── assets/                        # Project logos
├── backend/                       # Rust backend (Axum, SQLx migrations, integration tests)
├── control-panel/                 # Windows GUI & Linux TUI control panels
├── frontend/                      # React 18 + Vite + TypeScript client (Tideline UI)
├── unit_test/                # Test runner script and fixtures
├── .sample_env.env           # Environment configuration template
├── docker-compose.yml        # PostgreSQL 16 service
├── THIRD_PARTY_NOTICES.md    # Licenses for bundled fonts and icons
└── LICENSE                   # Apache License 2.0
```

## Quick Start

Copy `.sample_env.env` to `.env`, replace the `CHANGE_ME_*` secrets, and start PostgreSQL. For a fresh first boot, set `RUN_MIGRATIONS_ON_STARTUP=true` and `BOOTSTRAP_INITIAL_ADMIN=true` in `.env` (or run `sqlx migrate run` manually):

```powershell
cp .sample_env.env .env
docker compose up -d
```

Start the Rust API server (`http://127.0.0.1:8080`):

```powershell
cd backend
cargo run
```

Start the React + Vite frontend (`http://localhost:5173`, proxying `/api` to `http://127.0.0.1:8080`):

```powershell
cd frontend
npm install
npm run dev
```

Run the full backend and frontend test suite (also executed automatically in GitHub Actions on push/PR):

```powershell
.\unit_test\scripts\run_tests.ps1 -Suite full
```

For individual backend or frontend test targets, see [unit_test/Test_Info.md](unit_test/Test_Info.md).

### Running a Pre-Built Release

Each tagged GitHub Release (`v*`) publishes `linux-x86_64` and `windows-x86_64` archives containing the compiled backend binary, `dist/` web bundle, control panel (`Penelope Control Panel.exe` on Windows / `penelope-panel.sh` on Linux), `docker-compose.yml`, and `SHA256SUMS.txt`:

1. Extract the archive and launch **`Penelope Control Panel.exe`** (Windows) or **`./penelope-panel.sh`** (Linux).
2. Click **Init .env (Secrets)** (or option `5` on Linux) to generate `.env` with fresh 256-bit cryptographic secrets and an initial admin password, then click **Start All**.
3. Open `http://127.0.0.1:8080` in your browser and sign in with the generated admin credentials.

*(Manual CLI setup also works: copy `.sample_env.env` to `.env`, replace the `CHANGE_ME_*` placeholders, uncomment `FRONTEND_DIST_DIR=./dist`, run `docker compose up -d`, and run `./penelope-backend`.)*

## Configuration

Set these values in `.env` (never commit `.env` to Git):

- `POSTGRES_USER` and `POSTGRES_PASSWORD`: Bootstrap superuser (`postgres`) used by `backend/docker/init-db.sh` only when the PostgreSQL volume is empty. Re-create the volume with `docker compose down -v && docker compose up -d` if role settings change.
- `POSTGRES_OWNER_USER`, `POSTGRES_OWNER_PASSWORD`, and `MIGRATION_DATABASE_URL`: Non-superuser schema owner (`penelope_owner`) used for migrations (required when `RUN_MIGRATIONS_ON_STARTUP=true` and rejected if equal to `DATABASE_URL`).
- `POSTGRES_APP_USER`, `POSTGRES_APP_PASSWORD`, and `DATABASE_URL`: Least-privilege runtime connection (`penelope_app`) used by the backend.
- `SESSION_SECRET`: 256-bit (64-character hex) secret generated via `openssl rand -hex 32` (placeholders, non-hex, and all-zero values are rejected).
- `PENELOPE_ACTIVE_KEY_ID` and `PENELOPE_ENCRYPTION_KEYS`: Versioned `<id>:<64_hex_chars>` keyring for `AES-256-GCM` field encryption.
- `BOOTSTRAP_INITIAL_ADMIN`, `INITIAL_ADMIN_EMAIL`, and `INITIAL_ADMIN_PASSWORD`: Optional first-run admin bootstrap (enforces a minimum 12-character password and valid email when enabled).
- `FRONTEND_ORIGIN` and `COOKIE_SECURE`: Allowed comma-separated CORS/CSRF origins (`http://localhost:5173,http://127.0.0.1:8080,http://localhost:8080` in `.sample_env.env`) and `Secure` cookie + HSTS toggle (`false` locally, `true` behind HTTPS).
- `FRONTEND_DIST_DIR`: Optional path to a built `frontend/dist` directory so the Rust server serves the web UI directly alongside `/api/v1` (unset by default for Vite dev mode).
- `SESSION_IDLE_TTL_HOURS`, `SESSION_ABSOLUTE_TTL_HOURS`, `RATE_LIMIT_AUTH_PER_MIN`, and `RATE_LIMIT_API_PER_MIN`: Session timeout windows (`24` / `168` hours) and IP rate-limit buckets (`10` / `120` requests per minute).

## License

Licensed under the [Apache License, Version 2.0](LICENSE). Third-party font and icon licenses are listed in [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
