# System Architecture Overview

Leading Edge ECO-System connects showroom/design workflows, back-office desktop ERP operations, public web storefront ordering, and encrypted CAD/document storage while preserving strict security boundaries across environments.

## High-Level Topology

```
+-------------------------------------------------------------------+
|                        Developer / Staff Laptop                   |
|  +-------------------------------------------------------------+  |
|  | LE-SOFT Desktop (Electron 40 + React Renderer + SQLite)     |  |
|  | - DPAPI-wrapped field keys (LE_FIELD_ENCRYPTION_KEY)        |  |
|  | - DurableOutboxService / DurableUploadService               |  |
|  | - Fail-closed runtime environment isolation                 |  |
|  +---------------+------------------------------+--------------+  |
+------------------|------------------------------|-----------------+
                   | Tailscale (100.88.85.6)      | Optional Cloudflare Tunnel
                   v                              v
+-------------------------------------------------------------------+
|              TrueNAS Server (`le-nas-server`)                     |
|  - PostgreSQL (`lesoft`, port 5432) — Authoritative ERP DB        |
|  - PostgREST API (`lesoft-db-api`, port 3001 / https://db.lenas.me)
|  - Encrypted Media Storage (`lesoft-storage`, port 8081 / https://storage.lenas.me)
|    * LEF1 envelope format (AES-256-GCM)                          |
+----------------------------------^--------------------------------+
                                   | Cloudflare Access Service Token
                                   | + WordPress enc:v1: credentials
+----------------------------------|--------------------------------+
|         Hostinger WordPress Portal (`le-make-sales-portal`)       |
|  - `[make_sales_portal]` dashboard (Admin / Designer / Salesman   |
|    / Factory Manager capabilities & role-filtered CAD/PDF routes) |
|  - Hostinger MySQL (WP-native content, sessions, stock sync log) |
+-------------------------------------------------------------------+
```

## Core Components

### 1. LE-SOFT Desktop ERP (`LE-SOFT/`)
- **Renderer (`LE-SOFT/src/`):** React 18, TypeScript, Tailwind CSS, TanStack Query. Built via Vite 6 into `LE-SOFT/resource/`.
- **Main Process (`LE-SOFT/electron/`):** Electron 40 main process bundled cross-platform via esbuild JS API (`scripts/build-electron-main.cjs`) into `core/main.cjs`, `core/app-main.cjs`, and `core/preload.cjs`. Strict Electron TypeScript (`npx tsc --noEmit -p tsconfig.electron.json`) compiles with 0 errors.
- **Licensing & Authentication:**
  - Offline Ed25519 license verification (`electron/license-manager.ts`). Local `development` supports explicit `devOnly: true` licenses verified through the same `crypto.verify` path with a workstation-local keypair (`npm run dev:license`); dev licenses fail closed in `staging`, `testing`, `production`, and all packaged builds.
  - Operator authentication uses TrueNAS PostgreSQL RPC `erp_authenticate_operator` (migration `008`) with fail-closed OS `safeStorage` (Windows DPAPI / macOS Keychain) JWT protection and encrypted offline `.session.vault` unlock after a verified online login.
  - Post-007 column safety: `cache-manager.ts` and `get-active-sessions` query only column-permitted staff projections and `device_sessions`, avoiding HTTP 403 triggers on revoked `password_hash` / `app_license` / presence columns.
- **Local Persistence & Transactional Integrity:**
  - `better-sqlite3` local database, durable transactional outbox (`DurableOutboxService`), and durable media upload queue (`DurableUploadService`).
  - `inventory_decrement` outbox execution calls the atomic, row-locked, idempotent PostgreSQL RPC `public.apply_inventory_decrement` (migrations `093`/`009`), with net-delta stock reconciliation on `update-bill`, delete-before-restore ordering on `delete-bill`, caller `client_request_id` deduplication on `create-bill`, and strict double-entry validation in `create-voucher` & `AutomaticPostingEngine`.
  - Fail-closed AES-256-GCM field encryption (`electron/field-encryption.ts`) using `LE_FIELD_ENCRYPTION_KEY` wrapped per machine via OS `safeStorage` / DPAPI.
  - Strict Cloudflare Tunnel allowlist (`electron/utils/cloudflareTunnel.ts`): `CF-Access-Client-Id` and `CF-Access-Client-Secret` headers are attached **only** to exact approved HTTPS hosts (`db.lenas.me`, `storage.lenas.me`) on default port 443 without userinfo.
  - Strict environment isolation (`electron/runtime-environment.ts`): `development`, `testing`, and `staging` refuse connections to production hosts (`100.88.85.6`, `192.168.1.14`, `db.lenas.me`, `storage.lenas.me`, `ildkkgjrolcjijwfokek.supabase.co`, and `portal.leadingedge.com.bd` website sync).

### 2. TrueNAS Authoritative Backend (`le-nas-server`) & Local Dev Mirror
- **Production Database:** PostgreSQL (`lesoft`) managed via `LE-SOFT/database/truenas/migrations/069..094` and cutover security migrations `LE-SOFT/database/postgresql/migrations/007..009`.
- **REST/RPC Gateway:** PostgREST (`3001`, or HTTPS `https://db.lenas.me` via Cloudflare Access).
- **Local Development Mirror (`LE-SOFT/docker-compose.dev.yml`):** Loopback-only Docker Compose profile (`127.0.0.1:55433` PostgreSQL 17 + `127.0.0.1:3001` PostgREST v12.2.0) running the actual `069..094` + `007..009` migrations with `authenticator` / `web_anon` / `nas_authenticated` role separation and synthetic-only test users (`scripts/dev-postgrest.cjs`).
- **Encrypted File Storage (`LE-SOFT/scripts/lesoft-storage/` & `scripts/nas-storage-server.js`):** Serves and validates PSD/PSB/DXF/PDF/image files with magic-byte checks and `LEF1` AES-256-GCM encryption (`NAS_STORAGE_ENCRYPTION_KEY`), authenticated by NAS JWT parity (`NAS_JWT_SECRET_B64`).

### 3. Hostinger WordPress Sales & Design Portal (`wordpress-plugin/le-make-sales-portal/`)
- WordPress plugin (v1.8.15) exposing the MAKE portal via `[make_sales_portal]`.
- Role hierarchy (`Administrator`, `make_designer`, `make_salesperson`, `make_factory_manager`, and read-only `make_auditor`) with salesperson ownership isolation (`assert_can_access_order`), linked `le_nas_user_id` scoping for stats/notifications, sale/cost/blueprint separation, watermarked customer PDFs, no inline SVG serving on `media-proxy`, and encrypted Cloudflare credentials (`enc:v1:`).

### 4. Public Website (`Leading-Edge-Website/`)
- Separate React 18 / Vite 5 storefront & admin SPA paired with an Express 4 + MySQL 2 REST API in `Leading-Edge-Website/server/`.

### 5. Companion Mobile Apps & Legacy Cloud Mirror
- `LE-SOFT/mobile-staff/` (Expo SDK 54) and `LE-SOFT/mobile-customer/` (Expo SDK 55) both pass TypeScript (`0` errors) and Android Metro bundling cleanly, and still target `@supabase/supabase-js` pending staged migration documented in [`docs/MOBILE_MIGRATION_PLAN.md`](MOBILE_MIGRATION_PLAN.md).
- `LE-SOFT/supabase/` retains historical schema migrations (`001`–`20261106...`) and Edge Functions (`cloud-staff-admin-sync`, `make-data-gateway`) for migration/deprecation reference while production desktop runtime targets TrueNAS PostgreSQL exclusively.
