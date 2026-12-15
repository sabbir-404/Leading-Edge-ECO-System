# Known Limitations, Offline Boundaries & Open Items

## 1. Features Requiring Live TrueNAS (`le-nas-server`) & Production Infrastructure

When `le-nas-server` (`100.88.85.6`) or Hostinger/Cloudflare are offline or unreachable:

| Workflow / Test | Dependency | Behavior While Offline |
| --- | --- | --- |
| Live TrueNAS ERP sync / PostgREST queries (`100.88.85.6:3001`, `https://db.lenas.me`) | TrueNAS + Tailscale / Cloudflare Access | Cannot sync with live DB; local development uses the isolated Docker PostgreSQL 17 + PostgREST v12.2.0 mirror (`npm run dev:db:up` + `npm run electron:dev`) |
| Live Encrypted Storage Server (`100.88.85.6:8081`, `https://storage.lenas.me`) | `lesoft-storage` container on TrueNAS + Cloudflare Access (`BLK-03`) | Live CAD/PDF retrieval/uploads unavailable; local `DurableUploadService` and real SQLite tests run isolated |
| Live Telemetry & NAS E2E suites (`npm run test:live`) | Reachable NAS + credentials | Skipped in default `npm test`; time out in `npm run test:live` while NAS is powered off |
| WordPress portal live deployment & verification (`scripts/wp-portal-ops.ps1`, `BLK-04`) | Hostinger SSH / live WP + reachable Cloudflare/TrueNAS backend | Deferred until TrueNAS is online and `storage.lenas.me/health` returns HTTP 200; offline PHP 8.3 syntax checks (`php -l`) and boundary regression tests run locally |

---

## 2. Local Environment Notes (Windows & macOS)

- **Docker Desktop Required for Local PG/PostgREST & PG Tests:** `npm run dev:db:up` (`127.0.0.1:55433` / `:3001`) and `npm run test:pg` (`127.0.0.1:55432`) require Docker Desktop running locally. On macOS, scripts automatically append `~/.docker/bin` to `PATH`.
- **Native Addon ABI (`better-sqlite3`):** `npm ci` compiles `better-sqlite3` for Electron 40 (ABI `143`). Default `npm test` mocks `better-sqlite3` via `tests/setup.ts`. Real native SQLite tests (`TEST_REAL_SQLITE=true`) run under Electron (`ELECTRON_RUN_AS_NODE=1`) to match ABI `143`.
- **Generated Bundles Must Be Rebuilt After Clone:** `LE-SOFT/resource/`, `LE-SOFT/dist-electron/`, and `LE-SOFT/core/*.cjs` are excluded from Git. Run `npm run build:check` and `npm run electron:build:main` after cloning or pulling changes.
- **macOS Packaging vs Windows Installer Validation:** macOS unpackaged `.app` builds (`electron-builder --mac --dir --publish never`) verify `arm64` native bundling only; Windows NSIS installer builds, Authenticode code signing (`BLK-05`), and the 7-step disposable Windows VM NSIS QA (`BLK-09`) **cannot** be validated on macOS and require a genuine Windows x64 host + organizational certificate.
- **Separate Repositories:** Quotation portal unification development (`Dev-Leading-Edge`) lives in a separate Git repository and must not be merged into this repo's `.git` directory.
- **Gitlink (`LE Mail Campaign software`):** A historical gitlink entry exists in root tree without a `.gitmodules` file; it does not block LE-SOFT builds or tests.

---

## 3. Open Architecture, Security & Release Items

- **External Production Blockers (`BLK-01`–`BLK-05`, `BLK-07`, `BLK-09`, `BLK-10`):** Remain **NOT COMPLETED** while TrueNAS and external production services are offline. Tracked authoritatively in [`LE-SOFT/release/REMAINING_BLOCKERS.md`](../LE-SOFT/release/REMAINING_BLOCKERS.md).
- **Legacy Remote Branches (`origin/main-windows`, `origin/main-mac`):** Clean active branches (`main`, `staging`, `chore/phase1c4-jwt-fail-closed`, `fix/lesoft-production-readiness`) use the post-cleanup history (`0` occurrences of `le_soft_backup.dump` or `Employee Profile Report*`). Legacy remote refs `origin/main-windows` and `origin/main-mac` still point to pre-cleanup history — **never merge or push them**.
- **WordPress Auth Cutover (`wordpress-plugin/le-make-sales-portal/`):** Salesperson IDORs, `anon_key` publish auth removal, read-only `make_auditor` role, notification/stats `le_nas_user_id` scoping, and SVG inline XSS hardening are resolved in source, while `auth_login` and `LEMakeNasDbClient` still retain pre-cutover Supabase failover / direct `users.password_hash` reads pending Hostinger cutover (`BLK-04`) once TrueNAS migrations `007–009` are live (`BLK-01`).
- **Mobile Companion Apps (`LE-SOFT/mobile-staff/`, `LE-SOFT/mobile-customer/`):** Both pass `npx tsc --noEmit` (`0` errors) and Android Metro Hermes bundling cleanly, but still target `@supabase/supabase-js` and require the staged API gateway cutover documented in [`docs/MOBILE_MIGRATION_PLAN.md`](MOBILE_MIGRATION_PLAN.md).
- **Third-Party Dependency Audit (`npm audit --omit=dev`):** Upstream transitive advisories remain (`LE-SOFT`: 0 critical / 7 high / 12 moderate; `mobile-customer`: 2 critical / 12 high / 25 moderate; `mobile-staff`: 2 critical / 13 high / 27 moderate) and should be evaluated with targeted major/minor upgrades tested against Electron 40 and Expo 54/55 compatibility rather than blind `npm audit fix --force`.
- **NSIS Uninstall Data Preservation:** `LE-SOFT/build/uninstall.nsh` guards registry cleanup with `${ifNot} ${isUpdated}` and preserves both `%APPDATA%\LESOFT` and `%APPDATA%\le-soft` customer offline databases, encrypted credentials, and Ed25519 V2 hardware-bound licenses across both in-place upgrades and clean uninstalls; verify on Windows VM QA (`BLK-09`).
