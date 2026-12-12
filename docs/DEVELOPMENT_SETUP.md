# Multi-Laptop & Offline Development Setup (Windows)

Use this guide to set up **Leading-Edge-ECO-System** on a new Windows laptop even when `le-nas-server` (`100.88.85.6`) is offline or unreachable.

## 1. Install Prerequisites on the New Laptop

1. **Git for Windows** (with Git Credential Manager enabled)
2. **GitHub CLI (`gh`)** — optional, useful for PRs/verification (`gh auth login`)
3. **Node.js** — **v22 LTS** recommended (matches `.github/workflows/ci.yml`; Node `>= 20` and `v24.x` also work cleanly)
4. **Docker Desktop for Windows** — required for `npm run test:pg` (PostgreSQL 17 test container) and `npm run electron:dev` (local Supabase stack)
5. **Visual Studio Build Tools ("Desktop development with C++")** — needed only if prebuilt native binaries for `better-sqlite3` are unavailable for your Node/Electron version
6. **Optional tools** (for non-JS components only):
   - **Python 3.10+** (`LE-SOFT/scripts/reconcile-supabase-export.py`, `verify-truenas-jwt-key-compatibility.py`)
   - **PHP 8.0+** (`php -l` syntax checks for `wordpress-plugin/le-make-sales-portal/`)
   - **Tailscale + PostgreSQL client (`psql`, `pg_dump`, `pg_restore`)** (required later only when TrueNAS is back online)

## 2. Clone and Install Dependencies

```powershell
git clone https://github.com/sabbir-404/Leading-Edge-ECO-System.git
cd Leading-Edge-ECO-System
git checkout chore/phase1c4-jwt-fail-closed

cd LE-SOFT
npm ci
```

> **If you hit native build or Electron download issues during `npm ci`:**
> ```powershell
> npm ci --ignore-scripts
> node node_modules/electron/install.js
> npm rebuild better-sqlite3
> ```

Other subprojects (install independently only if working on them):
- `Leading-Edge-Website/` (`npm ci` or `npm install` + `Leading-Edge-Website/server/`)
- `LE-SOFT/mobile-staff/` (`npm ci`)
- `LE-SOFT/mobile-customer/` (`npm ci`)

## 3. Configure Local Offline Environment Files

Copy only the templates you need; never put production hosts or secrets inside `.env.development.local`:

```powershell
cd LE-SOFT
Copy-Item .env.development.example .env.development.local
```

Optional overrides for direct unit/staging tools:
- `LE-SOFT/.env.example` -> `LE-SOFT/.env.local` (for local MinIO or custom non-prod tooling)
- `LE-SOFT/.env.staging.example` -> `LE-SOFT/.env.staging.local` (staging only)
- `LE-SOFT/mobile-customer/.env.example` -> `LE-SOFT/mobile-customer/.env.local`
- `LE-SOFT/mobile-staff/.env.example` -> `LE-SOFT/mobile-staff/.env.local`
- `Leading-Edge-Website/.env.example` -> `Leading-Edge-Website/server/.env`

## 4. Offline Verification Workflow (No NAS Required)

Run every check below completely offline (only Docker Desktop needed for `test:pg`):

```powershell
cd LE-SOFT

# 1. ESLint (must pass with 0 warnings)
npm run lint

# 2. Isolated Vitest suite (uses temp APPDATA & loopback env; clears NAS/cloud env vars)
npm test

# 3. Ephemeral PostgreSQL 17 integration tests via Docker (port 55432 -> 5432)
npm run test:pg

# 4. Renderer TypeScript check + Vite production bundle (outputs to LE-SOFT/resource/)
npm run build:check

# 5. Electron main & preload TypeScript check + esbuild bundle (outputs to LE-SOFT/core/)
npx tsc --noEmit -p tsconfig.electron.json
npm run electron:build:main
```

### Real Electron DPAPI / safeStorage Check (Interactive Desktop Session)
```powershell
npm run test:electron:jwt
```
*(Runs Electron locally against temporary userData to verify DPAPI / `safeStorage` JWT persistence.)*

## 5. Starting the App Locally While Offline

### UI-Only Development (Fastest, No Supabase CLI Needed)
```powershell
cd LE-SOFT
npm run dev
```
This runs Vite on `127.0.0.1` via `scripts/run-electron-environment.cjs development --vite-only`.

### Full Electron + Local Supabase Stack
Ensure Docker Desktop is running, then run:
```powershell
cd LE-SOFT
npm run electron:dev
```
`scripts/run-electron-environment.cjs` prepares an isolated Supabase CLI project under `%APPDATA%\LE-SOFT\development-supabase`, applies the local schema snapshot, launches Vite, and opens Electron without touching production NAS or production Supabase.

### Local PostgreSQL Container Only (Manual Inspection / SQL Testing)
```powershell
cd LE-SOFT
docker compose -f docker-compose.test.yml up -d
# Connect via: postgresql://lesoft_test:test-only-password@127.0.0.1:55432/lesoft_test
# Tear down when finished:
docker compose -f docker-compose.test.yml down -v
```

## 6. Building a Windows Installer Locally

Once `npm run build:check` and `npm run electron:build:main` succeed:
```powershell
cd LE-SOFT
npm run dist
```
Outputs go to `LE-SOFT/release/` (gitignored). Note that distribution outside internal testing requires organizational Authenticode code signing (`docs/DEPLOYMENT.md`).

## 7. Troubleshooting Across Laptops

| Symptom | Cause | Fix |
| --- | --- | --- |
| `better-sqlite3` `NODE_MODULE_VERSION` mismatch (`143` vs `127`/`137`) | Native addon compiled for Electron vs Node (or vice versa) | Run `npm rebuild better-sqlite3` for Node (`npm test`), or `npx electron-rebuild -f -w better-sqlite3` / `npm run rebuild` for Electron (`electron:dev` / `dist`) |
| Missing `core/main.cjs` or `resource/index.html` after fresh clone | Generated bundles are gitignored so laptops don't collide on hashed chunks | Run `npm run build:check` and `npm run electron:build:main` |
| Error `Refusing non-isolated endpoint in development environment` | Production host (`100.88.85.6`, `db.lenas.me`, etc.) set while `LE_SOFT_ENVIRONMENT` != `production` | Remove production URLs from `.env.development.local` / `.env.staging.local`; use loopback or non-prod staging hosts |
| `npm run test:pg` fails to connect | Docker Desktop not started or port `55432` busy | Start Docker Desktop cleanly or set `LE_SOFT_TEST_PG_EXTERNAL=true` with a local `lesoft_test` Postgres URL |
| Live TrueNAS tests (`npm run test:live`) time out | `le-nas-server` is powered off / offline or Tailscale disconnected | Normal when NAS is offline; use `npm test` + `npm run test:pg` for local verification |
