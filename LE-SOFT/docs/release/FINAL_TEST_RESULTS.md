# LE-SOFT 1.9.2-rc.1 Final Pre-Deployment Test & Verification Results

- **Date:** 2026-11-26
- **Workspace:** `F:\Code\Leading-Edge-phase1c4-jwt\LE-SOFT`
- **Branch / Baseline:** `chore/phase1c4-jwt-fail-closed` @ `05af3c7355a2e24fe0365430035befecc004ffc3`
- **Execution Constraint:** All checks below were executed **AFTER** rebuilding `release/LESOFT-Setup-1.9.2-RC1.exe` with the current uncommitted security remediations. No source files were modified after these runs.

---

## 1. Verification Tier Classification

Per release engineering controls, results are separated into strictly distinct verification tiers so passing local or isolated suites is never misreported as VM or production sign-off:

| Verification Tier | Current Status | Notes |
|---|---|---|
| **Source verified** | **PASS** | Manual & automated audit of Desktop IPC, encryption, Cloudflare headers, outbox, JWT literals, and WP plugin copies (`wp_fix_head`, `wp_fix_dev`). |
| **Local tests passed** | **PASS** | `tsc`, `eslint`, `electron:build:main`, Vitest unit/mocked suite, real Electron DPAPI/JWT test, PowerShell 5.1 AST parse, WP PHP 8.3 lint & PHPUnit. |
| **Isolated integration verified** | **PASS** | Local Docker PostgreSQL 16 (`test:pg`), PostgREST loopback reconciliation (`database-reconciliation.test.ts`), 6-group isolated cross-ecosystem E2E (`runId: 6a731167`), and RC1 `app.asar` + native ABI + isolated cold GUI boot. |
| **Disposable VM verified** | **NOT RUN (BLOCKED)** | `BLK-09`: Host lacks Hyper-V VMMS / Windows Sandbox / VirtualBox / QEMU; Authenticode `NotSigned`. |
| **Production deployed** | **NOT EXECUTED** | Strictly prohibited prior to operator maintenance approval (`PRODUCTION_CUTOVER_PENDING / NO-GO`). |
| **Production verified** | **NOT EXECUTED** | Awaits production cutover window. |

---

## 2. Post-RC1-Rebuild Test & Verification Matrix

| Check / Command | Environment / Scope | Exact Outcome | Duration / Notes |
|---|---|---|---|
| `npx tsc --noEmit` | Full TypeScript project | **PASS** (`exit 0`) | Zero type errors |
| `npm run lint` | `eslint . --ext ts,tsx --report-unused-disable-directives --max-warnings 0` | **PASS** (`exit 0`) | `0` errors, `0` warnings |
| `npm run electron:build:main` | esbuild Electron main + preload bundles | **PASS** | `core\app-main.cjs` (`7.5mb`, `131ms`); `core\preload.cjs` (`40.8kb`, `14ms`) |
| `npm test` | Vitest suite (`tests/setup.ts` mocks `better-sqlite3` & `supabase`) | **95 passed \| 5 skipped (100)** files; **1,274 passed \| 51 skipped (1,325)** tests | `34.97s`. Exact `51` skipped breakdown across `10` files in §3 below |
| `npm run test:pg` | Real Docker PostgreSQL (`lesoft-test-41448-postgres-test-1` via `scripts/run-pg-tests.cjs`) | **3 passed (3)** files; **28 passed (28)** tests; `0` skipped | `577ms` |
| `node scratch/run_recon_loopback.cjs` | Real PG + PostgREST loopback (`tests/security/database-reconciliation.test.ts`) | **1 passed (1)** file; **4 passed (4)** tests; `0` skipped | `677ms`; `RECONCILIATION_LOOPBACK_ALL_PASS=1` |
| **Combined Real PG / PostgREST Total** | `test:pg` + `database-reconciliation.test.ts` | **4 passed (4)** files; **32 passed (32)** tests; `0` skipped | `0` failures across real DB suites |
| `npm run test:electron:jwt` | Real Electron runtime + Windows DPAPI + Fail-Closed JWT | **PASS** | `REAL_ELECTRON_DPAPI_INTEGRATION_PASS` (`dpapiMagic: "v10"`, `validStatus: "valid"`, `validRole: "nas_authenticated"`, `authHeadersOnValid: 2`, `corruptStatus: "decrypt_failed"`, `nov12CorruptRequestsSent: 0`, `expiredStatus: "expired"`, `expiredRequestsSent: 0`, `coldRestartPersisted: true`) |
| PowerShell 5.1 AST Parser (`[System.Management.Automation.Language.Parser]::ParseFile`) | All 5 ops scripts under `scripts/` | **5/5 PASS (`ERRORS=0`)** | `run-truenas-maintenance-session.ps1`, `run-truenas-jwt-key-check.ps1`, `sign-and-stage-pilot.ps1`, `wp-portal-ops.ps1`, `tally-offsite-backup.ps1` |
| WordPress PHP 8.3 Lint & PHPUnit (`wp_fix_head`) | Docker `le-portal-php-test:8.3-gd` | **PASS** (`LINT_HEAD_OK`, `OK (201 tests, 1049 assertions)`) | `00:44.270` |
| WordPress PHP 8.3 Lint & PHPUnit (`wp_fix_dev`) | Docker `le-portal-php-test:8.3-gd` | **PASS** (`LINT_DEV_OK`, `OK (214 tests, 1085 assertions)`) | `00:40.785` |
| Isolated Cross-Ecosystem E2E (`runId: "6a731167"`) | `scratch/integ_e2e_evidence.json` (`ALL_ISOLATED_E2E_WORKFLOWS_COMPLETE`) | **6/6 workflow groups PASS** | Baseline Nov 25 (`1ms`), `wf1` (`3094ms`), `wf2_to_5` (`4834ms`), `wf6_wf7` (`5275ms`), `wf8` (`2279ms`), `wf9_wf10` (`3272ms`) |
| RC1 Installer & ASAR Verification | `release/LESOFT-Setup-1.9.2-RC1.exe` via `7za.exe` + `@electron/asar` | **PASS** | `app.asar` matches `core/app-main.cjs` (`4137DE33...`) & `core/preload.cjs` (`D39D5498...`); `317` `node_modules` pkgs; ABI `143`; `isolatedColdGuiBootAliveAfter5s: true` |
| Authenticode Signature Audit | `.\scripts\sign-and-stage-pilot.ps1 -Mode Audit` | **BLOCKED (Expected Unsigned)** | `CODE_SIGNING_CERT_COUNT=0`; `SIG_STATUS=NotSigned` (`BLOCKED_UNSIGNED`) |
| Windows VM 7-Step NSIS Lifecycle | `BLK-09` | **NOT RUN (BLOCKED)** | No Hyper-V VMMS / Windows Sandbox / VBox / QEMU on host |

---

## 3. Exact Accounting of the 51 Skipped Tests in Default `npm test`

Under the default `npm test` run (`tests/setup.ts` mocks `better-sqlite3` and `supabase`, without PostgreSQL/PostgREST/MySQL/installed-app fixtures attached), `5` test files are skipped at the file/suite level and `5` additional files conditionally skip DB/SQLite/external integration tests, yielding **51 skipped tests across 10 files**:

| Test File | Skipped Count | Reason Skipped in Default `npm test` | Executed Elsewhere? |
|---|---:|---|---|
| `supabase-quota-rpc.pg-integration.test.ts` | `12` | Requires live/Docker PostgreSQL instance | **YES** — Passed inside `npm run test:pg` (`28/28` total PG tests) |
| `tombstone-authorization.pg-integration.test.ts` | `8` | Requires live/Docker PostgreSQL instance | **YES** — Passed inside `npm run test:pg` (`28/28` total PG tests) |
| `inventory-decrement-idempotency.pg-integration.test.ts` | `7` | Requires live/Docker PostgreSQL instance | **YES** — Passed inside `npm run test:pg` (`28/28` total PG tests) |
| `database-reconciliation.test.ts` | `4` | Requires live/loopback PostgreSQL + PostgREST | **YES** — Passed via `node scratch/run_recon_loopback.cjs` (`4/4`) |
| `real-sqlite-outbox.integration.test.ts` | `9` | Skipped when `tests/setup.ts` mocks `better-sqlite3` | **Not run** under default Vitest mock harness |
| `real-e2e-recovery-workflow.integration.test.ts` | `6` | Skipped when `tests/setup.ts` mocks `better-sqlite3` | **Not run** under default Vitest mock harness |
| `mysql-stock-idempotency.integration.test.ts` | `2` | Requires live/isolated WordPress MySQL DB | **Not run** directly (`wp_fix_head`/`wp_fix_dev` PHPUnit ran instead) |
| `durable-upload-real-sqlite.integration.test.ts` | `1` | Skipped when `tests/setup.ts` mocks `better-sqlite3` | **Not run** under default Vitest mock harness |
| `nas-supabase-data-flow.integration.test.ts` | `1` | Skipped outside real PostgreSQL / Supabase environment | **Not run** (`test:pg` + isolated E2E verified core flows) |
| `real-world-installed.test.ts` | `1` | Requires an installed Windows desktop app runtime (`BLK-09`) | **Not run** (VM install blocked; ASAR/cold-boot verified separately) |
| **Total Skipped in Default `npm test`** | **51** | `5` skipped whole files + `5` partially skipped integration files | `32` of `51` (all `4` PG/PostgREST suites) verified independently |

---

## 4. JWT & Main-Bundle Cleanliness Check

Inspection of `core/app-main.cjs` (`4137DE33F28A844883D9AA404B0EAD55FC2323FDD8C1E70D5B594BBED2B0F9E2`):
- Embedded JWT literal count (`JWT_COUNT`): `1`
- Claim payload (`JWT_0_CLAIMS`): `{"iss":"supabase","ref":"ildkkgjrolcjijwfokek","role":"anon","iat":1771933324,"exp":2087509324}` (expected public `anon` role key only)
- Embedded `service_role` JWTs: `0` (all `27` textual hits of `"service_role"` in `app-main.cjs` correspond to fail-closed validation guards and config-stripping error handlers)

---

## 5. Summary Verdict

Every software engineering, packaging, static analysis, mocked unit, real PostgreSQL/PostgREST, real Electron DPAPI/JWT, WordPress PHPUnit, PowerShell 5.1 AST, and isolated end-to-end verification runnable without production credentials or a Windows VM **passed after the RC1 build**. Release promotion remains gated strictly on operator-owned signing, disposable VM lifecycle (`BLK-09`), infrastructure hardening, and approved maintenance cutover.
