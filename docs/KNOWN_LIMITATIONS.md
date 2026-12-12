# Known Limitations, Offline Boundaries & Open Items

## 1. Features Requiring Live TrueNAS (`le-nas-server`) & Production Infrastructure

When `le-nas-server` (`100.88.85.6`) or Hostinger/Cloudflare are offline or unreachable:

| Workflow / Test | Dependency | Behavior While Offline |
| --- | --- | --- |
| Live TrueNAS ERP sync / PostgREST queries (`100.88.85.6:3001`, `https://db.lenas.me`) | TrueNAS + Tailscale / Cloudflare Access | Cannot sync with live DB; local dev works against loopback services (`npm run electron:dev`) |
| Live Encrypted Storage Server (`100.88.85.6:8081`, `https://storage.lenas.me`) | `lesoft-storage` container on TrueNAS | Live CAD/PDF retrieval/uploads unavailable; local DurableUploadService tests run mocked |
| Live Telemetry & NAS E2E suites (`npm run test:live`, `tests/truenas/truenas-live-connectivity.test.ts` without skip) | Reachable NAS + credentials | Skipped in default `npm test`; fail/time out in `npm run test:live` while NAS is powered off |
| WordPress portal live portal deployment & verification (`scripts/wp-portal-ops.ps1`) | Hostinger SSH / live WP + reachable Cloudflare/TrueNAS backend | Deferred until NAS is online and storage tunnel returns HTTP 200 |

## 2. Local Environment Requirements on a Fresh Windows Laptop

- **Docker Desktop Required for PostgreSQL Integration Tests:** `npm run test:pg` starts `postgres:17-alpine` on `127.0.0.1:55432`. Without Docker Desktop running (or `LE_SOFT_TEST_PG_EXTERNAL=true`), `npm run test:pg` cannot run.
- **Native Addon ABI (`better-sqlite3`):** `npm test` runs in Node.js while packaged execution runs under Electron 40. Switching between the two may require running `npm rebuild better-sqlite3` (Node) or `npm run rebuild` / `electron-rebuild` (Electron).
- **Generated Bundles Must Be Rebuilt After Clone:** `LE-SOFT/resource/`, `LE-SOFT/dist-electron/`, and `LE-SOFT/core/*.cjs` are excluded from Git. Run `npm run build:check` and `npm run electron:build:main` after cloning or pulling changes before running Electron directly.
- **Separate Repositories:** Quotation portal unification development (`Dev-Leading-Edge`) lives in a separate Git repository and must not be merged into this repo's `.git` directory.
- **Gitlink (`LE Mail Campaign software`):** An untracked/historical gitlink entry exists in root tree (`LE Mail Campaign software`) without a `.gitmodules` file; it does not block LE-SOFT builds or tests.

## 3. Release & Security Backlog Notes

- **Installer Code Signing:** Organizational Authenticode signing and clean Windows VM lifecycle QA (`LESOFT-Setup-1.9.2-RC1.exe`) remain external operator gates prior to broad workstation rollout (`docs/DEPLOYMENT.md`).
- **Pre-`HEAD` Historical Commits on `main` / Branch Ancestry:** Sensitive artifacts present in earlier commits (prior to their removal from `HEAD` in the cleanup commit — specifically `LE-SOFT/supabase/le_soft_backup.dump`, `Comapny Data/Employee Profile Report as List_3_13_2026 3_16_41 PM.csv`, and legacy inline `anon` JWT literals in helper scripts) remain reachable in git history until an authorized history rewrite (`git filter-repo`) + force-push window is coordinated with all contributors, and any exposed keys/credentials are rotated.
- **Mobile Companion Apps (`LE-SOFT/mobile-staff/`, `LE-SOFT/mobile-customer/`):** Still target the Supabase SDK (`@supabase/supabase-js`) configured via environment variables and have not yet been migrated to direct TrueNAS PostgREST APIs.
- **`ARTIFACT_AND_PATCH_MANIFEST.sha256`:** Checksums inside `LE-SOFT/release/FINAL_DEPLOYMENT_READINESS/ARTIFACT_AND_PATCH_MANIFEST.sha256` capture the exact pre-reorganization RC1 snapshot (including local `.exe` installers that are gitignored); regenerate or verify hashes after any release rebuild.
- **Strict Electron TypeScript Check (`tsc --noEmit -p tsconfig.electron.json`):** Currently reports pre-existing strict type errors in `LE-SOFT/electron/` (`ipc/handlers/make.ts`, `ipc-handlers.ts`, `accounting-engine.ts`, `supabase.ts`, `write-queue.ts`, `DurableOutboxService.ts`, `DurableUploadService.ts`, `MakeOrderService.ts`, `CatalogAttributeResolver.ts`), whereas runtime bundling via esbuild (`npm run electron:build:main`) and renderer `npm run build:check` succeed cleanly. Fix those strict TS annotations before expecting `.github/workflows/ci.yml` to pass green end-to-end.

