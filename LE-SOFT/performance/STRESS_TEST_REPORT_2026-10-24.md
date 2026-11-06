# LE-SOFT local stress and startup report

**Date:** 2026-10-24  
**Code version:** 1.9.1  
**Test boundary:** Local development services, synthetic records, and temporary SQLite databases only. Production NAS and Supabase were not contacted.

## Findings and changes

- Fixed both private package-path lookups in `scripts/run-electron-environment.cjs`. The launcher now resolves the Vite and concurrently CLIs through each package's public `package.json` export and declared `bin` path. Node 24 no longer rejects these package subpaths.
- Fixed Electron's first-run development startup. The device monitor now creates the environment-specific user-data directory before writing `.device-id`.
- Added adaptive, capped outbox concurrency: one active write at a small backlog, two at 24+ pending records, and at most three at 128+ records. Writes targeting the same identified row remain serialized; unrelated rows may drain in parallel.
- Added exponential retry delays for failed Supabase writes and NAS replication, starting at 1 second and capping at 5 minutes with jitter. The worker skips not-yet-due rows and uses an indexed due-time scan. Its concurrency-tier estimate reads at most 128 due records instead of counting an unbounded backlog on every poll.
- Coalesced outbox status broadcasts to at most one every 200 ms during bursts.
- Added a partial SQLite due-time index for actionable outbox rows and made the drain query use it, so completed/dead-letter history and delayed retries are excluded from each queue scan.
- Added upload backpressure: at most three concurrent transfers and 64 MiB of staged-file buffers in flight. A file larger than that budget runs alone. The background worker now dispatches a bounded batch together through this gate.
- Removed the login-screen `set-theme` authorization error. The handler validates the theme and only changes the current window's title bar, which is also used before login.

## Verification

| Check | Result |
| --- | --- |
| Full Vitest suite | **977 passed**, 49 skipped; 60 files passed, 4 skipped |
| TypeScript + production Vite build | **Passed** |
| ESLint | **Passed** |
| License configuration check | **Passed** |
| WordPress CAD viewer build | **Passed** |
| `npm run dev` | **Passed**; Vite served the app shell |
| `npm run electron:dev` | **Passed startup**; built main/preload, created the window, initialized the development SQLite stores and workers; stopped manually after startup verification |
| Grafana k6 2.3.0 local Vite run (official archive checksum verified) | **Passed**; 40 seconds, ramp to 25 VUs, 4,442 requests, 8,884/8,884 checks, 0 failed requests, p95 1.24 ms |
| Isolated SQLite outbox pressure run | **Passed**; 25,000 synthetic rows inserted in 223 ms, 1,000 pending afterward, 100-row due page in 0.193 ms; query plan used `idx_outbox_actionable_due` |
| Outbox/upload pressure regressions | **Passed**; write concurrency stayed at or below 3, same-row writes serialized, 24 simultaneous upload requests stayed at or below 3, two 40 MiB reservations serialized, and exponential retry delays were verified |

The k6 profile is deliberately restricted to loopback URLs and requests the Vite HTML shell plus the transformed React entry module. The SQLite benchmark extracts the production schema from `DurableOutboxService.ts`, creates a temporary database, and uses synthetic data. Neither run models remote network latency or Postgres behavior.

## Limits and follow-up

- No isolated PostgreSQL/Supabase staging service was available: Docker Desktop's engine was not running, no staging environment file was present, and no Supabase MCP database tools were connected. I did not send load to the production NAS or Supabase database, so their current connection limits, RLS behavior, query plans, and write capacity remain unverified.
- The native `better-sqlite3` Node test suite could not run under the host Node 24 process because the installed native addon reports module ABI 143 while that Node runtime requires ABI 137. The actual Electron dev process did load and initialize the SQLite stores successfully. The separate Python benchmark exercised the production SQLite schema and index plan but is not a substitute for a native binding stress test.
- The production build still reports existing bundle warnings: `exceljs` uses `eval`, and the CAD viewer/export-report chunks are approximately 1.29 MB and 1.58 MB before gzip. The WordPress CAD viewer build also warns about its approximately 1.29 MB CAD bundle. These did not fail the build, but should be code-split before targeting low-memory machines.

The local pressure script can be rerun with `python performance/sqlite-outbox-pressure.py`. The loopback k6 profile is `performance/k6-local-dev-smoke.js`; start `npm run dev` first and use `BASE_URL=http://[::1]:5173` on this host, where Vite binds to IPv6 loopback.
