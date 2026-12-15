# Multi-Laptop & Offline Development Setup (Windows & macOS)

Use this guide to set up **Leading-Edge-ECO-System** on a new Windows or macOS workstation even when `le-nas-server` (`100.88.85.6`) is offline or unreachable.

---

## 1. Prerequisites

1. **Git** (Git for Windows with Git Credential Manager, or Xcode Command Line Tools on macOS)
2. **Node.js** — **v22 LTS** recommended (matches `.github/workflows/ci.yml`; Node `>= 20` and `v24.x` are verified)
3. **Docker Desktop** — required for:
   - Local PostgreSQL 17 + PostgREST v12.2.0 development stack (`npm run dev:db:up`, `npm run electron:dev`)
   - Ephemeral PostgreSQL 17 integration tests (`npm run test:pg`)
   - Optional Docker PHP 8.3 syntax checks when native PHP is not installed
4. **Native C++ Build Tools** (only if rebuilding `better-sqlite3` from source):
   - Windows: Visual Studio Build Tools ("Desktop development with C++")
   - macOS: Xcode Command Line Tools (`xcode-select --install`)
5. **Optional tools:**
   - **Python 3.10+** (`python3` on macOS/Linux, `python` or `py -3` on Windows) for reconciliation/verification tests
   - **PHP 8.0+** (or Docker `php:8.3-cli-alpine`) for WordPress plugin syntax checks
   - **Tailscale + PostgreSQL client (`psql`, `pg_dump`)** only when connecting to live TrueNAS

---

## 2. Clone and Install Dependencies

```bash
git clone https://github.com/sabbir-404/Leading-Edge-ECO-System.git
cd Leading-Edge-ECO-System
git checkout fix/lesoft-production-readiness

# Desktop ERP
cd LE-SOFT
npm ci
```

If native addon rebuild or Electron download hits issues during `npm ci`:
```bash
npm ci --ignore-scripts
node node_modules/electron/install.js
npm run rebuild
```

Install companion subprojects independently as needed:
```bash
# Mobile Staff (Expo SDK 54)
cd LE-SOFT/mobile-staff && npm ci

# Mobile Customer (Expo SDK 55)
cd LE-SOFT/mobile-customer && npm ci

# Public Website (React + Express/MySQL)
cd Leading-Edge-Website && npm ci
cd Leading-Edge-Website/server && npm ci
```

---

## 3. Configure Local Offline Environment Files

Copy only the templates you need. Never place production hosts (`100.88.85.6`, `db.lenas.me`, `storage.lenas.me`, `portal.leadingedge.com.bd`) or real production secrets inside local `.env` files, and never copy `.dpapi` files across machines:

```bash
cd LE-SOFT
cp .env.development.example .env.development.local
```

Optional subproject templates (all gitignored when copied):
- `LE-SOFT/.env.example` -> `LE-SOFT/.env.local`
- `LE-SOFT/.env.staging.example` -> `LE-SOFT/.env.staging.local`
- `LE-SOFT/mobile-customer/.env.example` -> `LE-SOFT/mobile-customer/.env.local`
- `LE-SOFT/mobile-staff/.env.example` -> `LE-SOFT/mobile-staff/.env.local`
- `Leading-Edge-Website/.env.example` -> `Leading-Edge-Website/server/.env`

---

## 4. Local PostgreSQL + PostgREST Development Stack (Offline Authenticated Loop)

Ensure Docker Desktop is running, then run from `LE-SOFT/`:

```bash
# Start PostgreSQL 17 (127.0.0.1:55433) + PostgREST v12.2.0 (127.0.0.1:3001),
# apply migrations (baseline + 069..094 + 007..009), and seed synthetic dev users:
npm run dev:db:up

# Check container health, schema exposure, role separation (web_anon=401, nas_authenticated=200), and RPCs:
npm run dev:db:status

# Inspect PostgreSQL and PostgREST container logs:
npm run dev:db:logs

# Wipe and reinitialize ONLY the isolated local development Docker volume:
npm run dev:db:reset

# Stop containers cleanly (preserves local dev volume):
npm run dev:db:down
```

Synthetic local-only development accounts are defined in [`LE-SOFT/database/dev/999_local_dev_seed.sql`](../LE-SOFT/database/dev/999_local_dev_seed.sql) (`dev_admin`, `dev_sales`, `dev_sales2`, `dev_designer`, `dev_factory`, `dev_auditor`, `dev_inactive`) and hashed with the real `le_portal_private.erp_hash_password` function. `npm run electron:dev` (`scripts/dev-postgrest.cjs ensure-dev-accounts`) also provisions a synthetic `dev_superadmin` account (`role: 'superadmin'`) with a securely generated random password saved in gitignored `LE-SOFT/.dev-credentials.local` (`0600`). Production TrueNAS accounts (`sabbirsuperadmin`, etc.) are intentionally absent from `lesoft_dev` — never copy production user records or password hashes into the local database.

---

## 5. Provision a Development-Only Ed25519 License

LE-SOFT enforces real Ed25519 signature verification (`electron/license-manager.ts`). To unlock the local `development` environment without bypassing verification or exposing any production signing key:

```bash
cd LE-SOFT
npm run dev:license
```

This generates a workstation-local Ed25519 keypair under `<devUserData>/.dev-license-keypair/` (mode `0600`), signs a `devOnly: true, env: "development"` `LE2.*` license bound to your workstation's Machine ID, and stores `.dev-license-public.pem` + `license.json` in `<devUserData>`. Development-marked licenses are strictly rejected in `staging`, `testing`, `production`, and all packaged builds.

---

## 6. Start LE-SOFT Locally

### Full Electron + Vite + Local PostgREST (Recommended)
```bash
cd LE-SOFT
npm run electron:dev
```
`scripts/run-electron-environment.cjs` verifies/starts the local PostgREST profile (`dev-postgrest.cjs`), mints a short-lived local `nas_authenticated` JWT in memory (`LE_LOCAL_DEV_NAS_JWT`, accepted only in unpackaged `development` against loopback), starts Vite, and launches Electron with `ELECTRON_RUN_AS_NODE` cleared.

### UI-Only Development (Vite Only)
```bash
cd LE-SOFT
npm run dev
```

*(To use the legacy Supabase CLI backend instead, set `LE_DEV_BACKEND=supabase` before running `npm run electron:dev`.)*

---

## 7. Running Tests (Unit, Integration, Security, Mobile, WordPress)

### Desktop ERP (`LE-SOFT/`)
```bash
cd LE-SOFT

# ESLint (0 warnings allowed)
npm run lint

# Renderer TypeScript + Vite production build -> LE-SOFT/resource/
npm run build:check

# Electron main/preload strict TypeScript check (must exit 0)
npx tsc --noEmit -p tsconfig.electron.json

# Electron main/preload esbuild bundle -> LE-SOFT/core/
npm run electron:build:main

# Unit & security regression suite (Vitest, isolated temp profile)
npm test

# Ephemeral Docker PostgreSQL 17 integration suite (port 55432)
npm run test:pg

# Real Electron OS safeStorage (Windows DPAPI / macOS Keychain) JWT verification
npm run test:electron:jwt

# Optional: Live local PostgREST auth contract suite (requires `npm run dev:db:up`)
RUN_LOCAL_DEV_POSTGREST_TESTS=true npx vitest run tests/security/post-007-auth-compatibility.test.ts
```

### Real Native SQLite Integration Tests (Under Electron ABI 143)
On macOS:
```bash
cd LE-SOFT
TEST_REAL_SQLITE=true ELECTRON_RUN_AS_NODE=1 ./node_modules/electron/dist/Electron.app/Contents/MacOS/Electron ./node_modules/vitest/vitest.mjs run tests/integration/real-sqlite-outbox.integration.test.ts tests/integration/durable-upload-real-sqlite.integration.test.ts
```

### Mobile Applications
```bash
# Customer app
cd LE-SOFT/mobile-customer
npx tsc --noEmit
npm start

# Staff app
cd LE-SOFT/mobile-staff
npx tsc --noEmit
npm start
```

### WordPress Plugin PHP Syntax Check
Using native PHP or Docker PHP 8.3 (no local PHP install required):
```bash
docker run --rm -v "$PWD/wordpress-plugin:/plugin:ro" php:8.3-cli-alpine sh -c 'set -e; for f in $(find /plugin -name "*.php" | sort); do php -l "$f"; done'
```

---

## 8. Building Desktop Packages

Ensure all checks above pass first, and **never overwrite** the frozen `LE-SOFT/release/LESOFT-Setup-1.9.2.exe` baseline:

```bash
cd LE-SOFT

# Windows NSIS installer (run on Windows x64; requires Authenticode cert before fleet distribution)
npm run dist

# macOS arm64/x64 bundle (run on macOS)
npm run dist:mac

# macOS unpacked directory smoke verification (output outside LE-SOFT/release/)
npm run build && npm run electron:build:main
npx electron-builder --mac --dir --publish never --config.directories.output=/tmp/lesoft-mac-dir-check
```

---

## 9. Troubleshooting Across Laptops

| Symptom | Cause | Fix |
| --- | --- | --- |
| `better-sqlite3` `NODE_MODULE_VERSION` mismatch (`143` vs Node ABI) | Native addon compiled for Electron vs Node | Run `npm run rebuild` for Electron (`electron:dev` / `dist` / ABI 143 SQLite tests). Default `npm test` mocks `better-sqlite3` via `tests/setup.ts`. |
| Missing `core/main.cjs` or `resource/index.html` after fresh clone | Generated bundles are gitignored | Run `npm run build:check && npm run electron:build:main`. |
| `Refusing non-isolated endpoint in development environment` | Production host set while `LE_SOFT_ENVIRONMENT` != `production` | Remove production URLs from `.env.development.local`; use `127.0.0.1` loopback endpoints. |
| Docker CLI not found in non-login macOS shell | Docker Desktop installs CLI in `~/.docker/bin` | `dev-postgrest.cjs`, `run-pg-tests.cjs`, and `run-electron-environment.cjs` automatically append `~/.docker/bin` on macOS. |
| `npm run test:live` times out | `le-nas-server` is offline or Tailscale disconnected | Expected while NAS is offline; use `npm test`, `npm run test:pg`, and `npm run dev:db:up`. |
