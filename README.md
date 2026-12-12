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
| **OS** | Windows 10/11 (primary target) | Builds also support macOS desktop packaging; CI runs on Ubuntu 24.04 |
| **Node.js** | v22 LTS (`ci.yml` uses Node `22`) | Tested locally on Node `v24.19.0`; Node `>= 20` supported |
| **npm** | v10+ / v11 | Tested locally on `11.17.0`; use `npm ci` with existing `package-lock.json` |
| **Docker Desktop** | Running local daemon | Required for isolated PostgreSQL integration tests (`npm run test:pg`) and local Supabase (`npm run electron:dev`) |
| **Python** | 3.10+ | Needed only for TrueNAS reconciliation / verification helper scripts under `LE-SOFT/scripts/` |
| **PHP / Composer** | PHP 8.0+ (`php -l`) | Needed only when linting or running PHPUnit against `wordpress-plugin/le-make-sales-portal/` |
| **PostgreSQL Client (`psql`) / Tailscale** | Optional (production ops) | Required only when connecting directly to `le-nas-server` or Hostinger live operations |

---

## Quick Start (New Windows Laptop — Offline Friendly)

All local development, linting, unit tests, isolated PostgreSQL integration tests, TypeScript checks, Vite builds, and Electron main-process bundles run **without** connectivity to `le-nas-server` (`100.88.85.6`), Hostinger, or cloud Supabase:

```powershell
git clone https://github.com/sabbir-404/Leading-Edge-ECO-System.git
cd Leading-Edge-ECO-System
git checkout chore/phase1c4-jwt-fail-closed

cd LE-SOFT
npm ci
```

Copy safe local templates (never commit populated `.env.*.local` files):

```powershell
Copy-Item .env.development.example .env.development.local
```

Run core offline checks & builds:

```powershell
npm run lint
npm test
npm run test:pg               # Requires Docker Desktop running locally
npm run build:check           # Type-check + build Vite renderer -> LE-SOFT/resource/
npx tsc --noEmit -p tsconfig.electron.json
npm run electron:build:main   # Build core/main.cjs, core/app-main.cjs, core/preload.cjs
```

Full onboarding, native module troubleshooting (`better-sqlite3`), and NAS-offline vs NAS-online workflows are documented in:

- [Architecture Overview](docs/ARCHITECTURE.md)
- [Multi-Laptop & Offline Development Setup](docs/DEVELOPMENT_SETUP.md)
- [Databases & Migrations](docs/DATABASE_AND_MIGRATIONS.md)
- [Environment Variables Reference](docs/ENVIRONMENT_VARIABLES.md)
- [Deployment & Cutover Guide](docs/DEPLOYMENT.md)
- [Known Limitations & Offline Boundaries](docs/KNOWN_LIMITATIONS.md)
- [Contributing & Multi-Laptop Git Workflow](CONTRIBUTING.md)
