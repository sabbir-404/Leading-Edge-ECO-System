# LE-SOFT Desktop Application

Windows Electron ERP desktop application for Leading Edge (`version 1.9.2`), covering Inventory, Billing/POS, Double-Entry Accounting, Quotations, HRM, CRM, Shipping, MAKE Custom Manufacturing, CAD/PDF previewing, and TrueNAS PostgreSQL + Encrypted Media integration.

## Directory Layout

- `src/` — React 18 + Tailwind + TanStack Query renderer application
- `electron/` — Electron 40 main process, SQLite cache (`better-sqlite3`), durable outbox/upload services, field encryption (DPAPI + AES-256-GCM), PostgREST failover engine, IPC handlers
- `core/` — Generated Electron entry bundles (`main.cjs`, `app-main.cjs`, `preload.cjs`; gitignored, rebuilt via `npm run electron:build:main`)
- `resource/` — Generated Vite renderer output (`vite build`; gitignored)
- `database/` — Authoritative database migrations:
  - `database/postgresql/migrations/` (`007`–`009` TrueNAS cutover security/RPC migrations)
  - `database/truenas/migrations/` (`069`–`094` TrueNAS schema chain)
  - `database/mysql/migrations/` (WordPress/store MySQL stock sync idempotency)
  - `database/README.md` (multi-database migration runbook)
- `supabase/` — Historical Supabase CLI migrations and Edge Functions (`cloud-staff-admin-sync`, `make-data-gateway`)
- `scripts/` — Build helpers, isolated test runners, TrueNAS maintenance/reconciliation tooling, and NAS storage server (`nas-storage-server.js`)
- `tests/` — Vitest unit, security, MAKE workflow, telemetry, and Docker PostgreSQL integration suites
- `mobile-staff/`, `mobile-customer/` — Expo React Native companion mobile applications
- `docs/` — Product blueprint, environments policy, MAKE module specs, and release cutover runbooks
- `release/` — Markdown readiness audits, manifests (`release/FINAL_DEPLOYMENT_READINESS/`), and gitignored local installers

## Common Commands (Run inside `LE-SOFT/`)

| Command | Purpose | Requires NAS? |
| --- | --- | --- |
| `npm ci` | Install exact locked npm dependencies | No |
| `npm run lint` | Run ESLint with `--max-warnings 0` | No |
| `npm test` | Run isolated Vitest unit/security suites (loopback env, temp AppData) | No |
| `npm run test:pg` | Spin up disposable `postgres:17-alpine` via Docker & run PostgreSQL integration tests | No (Docker required) |
| `npm run build:check` | Run TypeScript type-check (`tsc`) + Vite renderer build into `resource/` | No |
| `npx tsc --noEmit -p tsconfig.electron.json` | Type-check Electron main/preload sources | No |
| `npm run electron:build:main` | Bundle `core/main.cjs`, `core/app-main.cjs`, and `core/preload.cjs` | No |
| `npm run dev` | Start isolated Vite renderer on `127.0.0.1` (`--vite-only`) | No |
| `npm run electron:dev` | Provision/start local Supabase CLI under `%APPDATA%\LE-SOFT\development-supabase`, start Vite + Electron | No (Docker + Supabase CLI required) |
| `npm run electron:staging` | Run Electron against `.env.staging.local` (rejects production endpoints) | Staging only |
| `npm run rebuild` | Rebuild native `better-sqlite3` against installed Electron headers | No |
| `npm run dist` | Build unsigned Windows NSIS installer into `release/` | No |

See [docs/ENVIRONMENTS.md](docs/ENVIRONMENTS.md) for strict runtime isolation boundaries and [`../docs/DEVELOPMENT_SETUP.md`](../docs/DEVELOPMENT_SETUP.md) for full Windows multi-laptop onboarding instructions.
