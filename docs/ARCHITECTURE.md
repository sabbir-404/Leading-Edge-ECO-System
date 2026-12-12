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
- **Main Process (`LE-SOFT/electron/`):** Electron 40 main process bundled via esbuild (`scripts/build-electron-main.cjs`) into `core/main.cjs`, `core/app-main.cjs`, and `core/preload.cjs`.
- **Local Persistence & Resilience:**
  - `better-sqlite3` local database, durable transactional outbox (`DurableOutboxService`), and durable media upload queue (`DurableUploadService`).
  - Fail-closed AES-256-GCM field encryption (`electron/field-encryption.ts`) using `LE_FIELD_ENCRYPTION_KEY` wrapped per machine via Windows DPAPI, plus bounded legacy migration support (`e1:`/`e2:`/`e3:` via `LE_LEGACY_FIELD_ENCRYPTION_KEY`).
  - Strict Cloudflare Tunnel allowlist (`electron/utils/cloudflareTunnel.ts`): `CF-Access-Client-Id` and `CF-Access-Client-Secret` headers are attached **only** to exact approved HTTPS hosts (`db.lenas.me`, `storage.lenas.me`) on default port 443 without userinfo.
  - Strict environment isolation (`electron/runtime-environment.ts`): `development`, `testing`, and `staging` refuse connections to known production hosts (`100.88.85.6`, `192.168.1.14`, `db.lenas.me`, `storage.lenas.me`, `ildkkgjrolcjijwfokek.supabase.co`).

### 2. TrueNAS Authoritative Backend (`le-nas-server`)
- **Database:** PostgreSQL (`lesoft`) managed via `LE-SOFT/database/truenas/migrations/069..094` and cutover security migrations `LE-SOFT/database/postgresql/migrations/007..009`.
- **REST/RPC Gateway:** PostgREST (`3001`, or HTTPS `https://db.lenas.me` via Cloudflare Access).
- **Encrypted File Storage (`LE-SOFT/scripts/lesoft-storage/` & `scripts/nas-storage-server.js`):** Serves and validates PSD/PSB/DXF/PDF/image files with magic-byte checks and `LEF1` AES-256-GCM encryption (`NAS_STORAGE_ENCRYPTION_KEY`), authenticated by NAS JWT parity (`NAS_JWT_SECRET_B64`).

### 3. Hostinger WordPress Sales & Design Portal (`wordpress-plugin/le-make-sales-portal/`)
- WordPress plugin (v1.8.15) exposing the MAKE portal via `[make_sales_portal]`.
- Role hierarchy (`Administrator`, `make_designer`, `make_salesperson`, `Factory Manager`) with ownership enforcement, sale/cost/blueprint separation, watermarked customer PDFs, and encrypted Cloudflare credentials (`enc:v1:`).

### 4. Public Website (`Leading-Edge-Website/`)
- Separate React 18 / Vite 5 storefront & admin SPA paired with an Express 4 + MySQL 2 REST API in `Leading-Edge-Website/server/`.

### 5. Companion Mobile Apps & Legacy Cloud Mirror
- `LE-SOFT/mobile-staff/` and `LE-SOFT/mobile-customer/` use React Native / Expo with Supabase client libraries configured via environment variables.
- `LE-SOFT/supabase/` retains historical schema migrations (`001`–`20261106...`) and Edge Functions (`cloud-staff-admin-sync`, `make-data-gateway`) for migration/deprecation reference while production runtime shifts cleanly to TrueNAS PostgreSQL.
