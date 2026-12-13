# Environment Variables & Runtime Isolation

LE-SOFT enforces strict isolation between local/test environments and production infrastructure inside `LE-SOFT/electron/runtime-environment.ts` and `LE-SOFT/electron/supabase.ts`.

## 1. Environment Modes (`LE_SOFT_ENVIRONMENT`)

| Mode | Triggered By | Allowed Endpoints |
| --- | --- | --- |
| `development` | `npm run dev`, `npm run electron:dev`, `NODE_ENV=development` | Loopback only (`127.0.0.1`, `localhost`, `::1`) |
| `testing` | `npm test`, `npm run test:pg`, `NODE_ENV=test` | Loopback only (`lesoft_test` DB required for PG tests) |
| `staging` | `npm run electron:staging` (`.env.staging.local`) | Dedicated staging hosts (known production hosts are rejected) |
| `production` | Packaged installed app | Live production endpoints & DPAPI/secure-storage config |

Known production hosts rejected in non-production modes (`isKnownProductionEndpoint()`):
- `100.88.85.6`
- `192.168.1.14`
- `db.lenas.me`
- `storage.lenas.me`
- `ildkkgjrolcjijwfokek.supabase.co`

---

## 2. Environment Templates Map

| Template File | Copy To (Gitignored) | Used By |
| --- | --- | --- |
| `LE-SOFT/.env.example` | `LE-SOFT/.env.local` | Complete reference of Desktop & CLI variables |
| `LE-SOFT/.env.development.example` | `LE-SOFT/.env.development.local` | `npm run dev` & `npm run electron:dev` |
| `LE-SOFT/.env.staging.example` | `LE-SOFT/.env.staging.local` | `npm run electron:staging` |
| `LE-SOFT/mobile-customer/.env.example` | `LE-SOFT/mobile-customer/.env.local` | Customer Expo mobile app (`EXPO_PUBLIC_SUPABASE_*`) |
| `LE-SOFT/mobile-staff/.env.example` | `LE-SOFT/mobile-staff/.env.local` | Staff Expo mobile app (`SUPABASE_*`) |
| `LE-SOFT/scripts/lesoft-storage/.env.example` | `/root/lesoft-storage.env` (TrueNAS) | `nas-storage-server.js` container on TrueNAS |
| `Leading-Edge-Website/.env.example` | `Leading-Edge-Website/server/.env` | Storefront Express/MySQL API server |

---

## 3. Critical LE-SOFT Variables

### Encryption (`electron/field-encryption.ts`)
- `LE_FIELD_ENCRYPTION_KEY`: Required shared AES-256-GCM key for encrypting sensitive ERP fields. Fails closed when absent or malformed. On Windows workstations, wrapped per machine using DPAPI — **never copy `.dpapi` files between laptops; provision `LE_FIELD_ENCRYPTION_KEY` natively on each machine.**
- `LE_LEGACY_FIELD_ENCRYPTION_KEY`: Optional key supplied **only** during controlled decryption/migration of legacy `e1:` / `e2:` / `e3:` ciphertexts.

### NAS & Cloudflare Tunnels (`electron/supabase.ts`, `electron/utils/cloudflareTunnel.ts`)
- `NAS_URL`, `NAS_LOCAL_URL`, `NAS_STORAGE_URL`, `NAS_LOCAL_STORAGE_URL`: PostgREST (`3001`) and Storage (`8081`) endpoints.
- `NAS_TUNNEL_URL`, `NAS_TUNNEL_STORAGE_URL`: HTTPS Cloudflare Tunnel endpoints (`db.lenas.me`, `storage.lenas.me`).
- `CF_ACCESS_CLIENT_ID`, `CF_ACCESS_CLIENT_SECRET`: Cloudflare Access service token credentials. `filterCfAccessHeadersForUrl()` ensures headers are sent **only** to exact approved HTTPS hostnames on default port 443 with no userinfo.
- `NAS_ANON_KEY`, `NAS_JWT_TOKEN`: PostgREST bearer/API credentials.

### Storage Server (`LE-SOFT/scripts/nas-storage-server.js`)
- `NAS_JWT_SECRET_B64` (or `NAS_JWT_SECRET`): Must match PostgREST's JWT signing secret (base64).
- `NAS_STORAGE_ENCRYPTION_KEY`: Dedicated 32-byte base64 key (`openssl rand -base64 32`) for `LEF1` media encryption at rest. Never reuse the JWT signing secret.
- `NAS_STORAGE_MAX_FILE_MB`: Max file upload size in MB (default `100`).

### Local Development & Test Controls
- `LE_LOCAL_DEV_NAS_JWT`: Short-lived `nas_authenticated` JWT minted in memory by `scripts/run-electron-environment.cjs` when launching `npm run electron:dev`. Accepted **strictly** in unpackaged `development` mode against loopback (`127.0.0.1`/`localhost`) endpoints only; ignored in `staging`, `testing`, `production`, and packaged builds.
- `LE_DEV_BACKEND`: Optional selector for `npm run electron:dev` (`postgrest` default; set `supabase` only if opting into the legacy local Supabase CLI profile).
- `TEST_POSTGRES_URL`, `LE_SOFT_TEST_PG_EXTERNAL`: Control local Docker or external `lesoft_test` PostgreSQL connection in `npm run test:pg`.
- `RUN_LOCAL_DEV_POSTGREST_TESTS`: Set to `true` to run opt-in auth contract tests against a running local `dev:db:up` PostgREST stack.
- `RUN_STAGING_IMPORT_PG_TESTS`: Set to `true` to run MAKE catalog staging import tests against a disposable PostgreSQL instance on `54333`.
- `TEST_REAL_SQLITE`: Set to `true` (under Electron ABI 143 runtime) to execute real native `better-sqlite3` outbox/upload integration tests.
- `LE_RUN_INSTALLED_PRODUCTION_TESTS`: Set to `true` on Windows only when validating an installed production `.exe` binary (`real-world-installed.test.ts`).
- `LE_ARTIFACT_DIR`, `NAS_SECRETS_FILE`, `LE_CSV_PATH`, `LE_STOCK_CSV_PATH`, `LE_SUPABASE_CONFIG_PATH`: Optional path overrides for verification/import helper scripts under `LE-SOFT/scripts/` (cross-machine portable defaults avoid hardcoded user folders).
