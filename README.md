# Leading-Edge ECO-System

Monorepo for Leading Edge's internal ERP, WordPress Sales & Design Portal integration, public website, and mobile field applications.

## Repository Map

| Directory / Path | Purpose | Primary Stack |
| --- | --- | --- |
| [`LE-SOFT/`](LE-SOFT/README.md) | Windows Desktop ERP (Inventory, Billing, Accounting, HRM, CRM, Quotations, MAKE Manufacturing) & TrueNAS/DB/operator automation scripts | Electron 40, React 18, TypeScript, Vite 6, SQLite (`better-sqlite3`), PostgREST/PostgreSQL |
| [`wordpress-plugin/le-make-sales-portal/`](wordpress-plugin/le-make-sales-portal/README.md) | WordPress Sales & Furniture Design Portal plugin (`[make_sales_portal]`, v1.8.15) with Role-Based CAD/PDF access | PHP 8.0+, WordPress, MySQL, PostgREST / NAS Storage API via Cloudflare Access |
| [`Leading-Edge-Website/`](Leading-Edge-Website/README.md) | Public e-commerce website frontend & Express/MySQL API backend | React 18, Vite 5, Express 4, MySQL (`mysql2`) |
| `LE-SOFT/mobile-staff/` | Expo/React Native internal staff app | Expo ~54, React Native 0.81 |
| `LE-SOFT/mobile-customer/` | Expo/React Native customer storefront app | Expo ~55, React Native 0.83 |
| [`docs/`](docs/ARCHITECTURE.md) | Multi-laptop architecture, setup, migrations, env vars, deployment, and known limitations | Markdown |
| [`LE-SOFT/docs/`](LE-SOFT/docs/ENVIRONMENTS.md) | Desktop blueprint, user guide, environment boundaries, and release cutover runbooks | Markdown |
| [`ECOSYSTEM_AUDIT/`](ECOSYSTEM_AUDIT/) & [`wiki/`](wiki/) | Historical audits and architecture notes | Markdown |

> **Separate Repository Note:** Quotation website unification work lives in its own separate GitHub repository (`Dev-Leading-Edge`, branch `feat/unify-quotation-website-portal`) and must **not** be merged into this repository's `.git` metadata.

---

## Verified Prerequisites

| Tool | Recommended / CI Version | Notes |
| --- | --- | --- |
| **OS** | Windows 10/11 (primary target) & macOS Apple Silicon / Intel | Cross-platform desktop build & dev loop verified on macOS arm64 and Windows x64; CI runs on Ubuntu 24.04 |
| **Node.js** | v22 LTS (`ci.yml` uses Node `22`) | Tested locally on Node `v24.21.0`; Node `>= 20` supported |
| **npm** | v10+ / v11 | Tested locally on `11.19.0`; use `npm ci` with existing `package-lock.json` |
| **Docker Desktop** | Running local daemon | Required for isolated PostgreSQL integration tests (`npm run test:pg`), local PostgreSQL/PostgREST dev (`npm run dev:db:up` / `npm run electron:dev`), and optional PHP 8.3 WordPress linting |
| **Python** | 3.10+ (`python3` / `python` / `py -3`) | Needed for TrueNAS reconciliation / verification helper scripts under `LE-SOFT/scripts/` |
| **PHP / Docker PHP** | PHP 8.0+ (or Docker `php:8.3-cli-alpine`) | Needed when linting or testing `wordpress-plugin/le-make-sales-portal/` |
| **PostgreSQL Client (`psql`) / Tailscale** | Optional (production ops) | Required only when connecting directly to `le-nas-server` or Hostinger live operations |

---

## Quick Start (Windows & macOS — Offline Friendly)

All local development, authenticated desktop dashboard testing, linting, unit tests, isolated PostgreSQL integration tests, TypeScript checks, Vite builds, Electron main-process bundles, mobile TypeScript/Metro checks, and WordPress PHP linting run **without** connectivity to `le-nas-server` (`100.88.85.6`), Hostinger, or cloud Supabase:

```bash
git clone https://github.com/sabbir-404/Leading-Edge-ECO-System.git
cd Leading-Edge-ECO-System
git checkout fix/lesoft-production-readiness

cd LE-SOFT
npm ci
```

Copy safe local templates (never commit populated `.env.*.local` files):

```bash
cp .env.development.example .env.development.local
```

Start the local PostgreSQL + PostgREST dev stack, provision a dev-only Ed25519 license, and launch Electron:

```bash
npm run dev:db:up             # Local PG 17 (127.0.0.1:55433) + PostgREST v12.2 (127.0.0.1:3001) + migrations 069..094, 007..009
npm run dev:license           # Provision dev-only Ed25519 license in local dev userData
npm run electron:dev          # Launch Vite + Electron against local PostgREST
```

Run core offline checks & builds:

```bash
npm run lint
npm run build:check           # Type-check + build Vite renderer -> LE-SOFT/resource/
npx tsc --noEmit -p tsconfig.electron.json
npm run electron:build:main   # Build core/main.cjs, core/app-main.cjs, core/preload.cjs
npm test
npm run test:pg               # Requires Docker Desktop running locally
npm run test:electron:jwt     # Real OS safeStorage (DPAPI / Keychain) JWT verification
```

Full onboarding, native module troubleshooting (`better-sqlite3`), mobile workflows, and NAS-offline vs NAS-online workflows are documented in:

- [Architecture Overview](docs/ARCHITECTURE.md)
- [Multi-Laptop & Offline Development Setup](docs/DEVELOPMENT_SETUP.md)
- [Databases & Migrations](docs/DATABASE_AND_MIGRATIONS.md)
- [Environment Variables Reference](docs/ENVIRONMENT_VARIABLES.md)
- [Mobile Backend Audit & TrueNAS Migration Plan](docs/MOBILE_MIGRATION_PLAN.md)
- [Release Readiness Status](docs/RELEASE_READINESS.md)
- [Deployment & Cutover Guide](docs/DEPLOYMENT.md)
- [Known Limitations & Offline Boundaries](docs/KNOWN_LIMITATIONS.md)
- [Canonical Production Blocker Register](LE-SOFT/release/REMAINING_BLOCKERS.md)
- [Contributing & Multi-Laptop Git Workflow](CONTRIBUTING.md)
