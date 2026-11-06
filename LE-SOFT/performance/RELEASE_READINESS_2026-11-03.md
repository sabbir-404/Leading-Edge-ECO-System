# LE-SOFT and Portal Release Readiness — 2026-11-03

## Decision

**HOLD — do not publish a new desktop release or deploy the portal changes yet.**

The current application project still rejects required MAKE requests, the cloud MAKE gateway is not deployed, and the live user and file-storage policies need security review. Releasing now would leave database failover unverified and could expose staff data or private order files. No live database, Edge Function, WordPress deployment, or release tag was changed during this review.

## Supabase and database findings

- The configured LE-SOFT application project is **LESERVER** (`ildkkgjrolcjijwfokek`). It is active and healthy at the Supabase control plane.
- The newly connected **LEMiktrotik** project (`twnyxwbxnhlyuicdhpzn`) is a separate MikroTik project, not LE-SOFT staging. It was not used for tests or changed.
- LESERVER currently has `portal-staff-auth` deployed, but no `make-data-gateway`. The desktop source expects the gateway for cloud MAKE access. Its local gateway source intentionally rejects all writes until transaction-safe handlers exist.
- LESERVER's `make_*` tables currently grant data access to `service_role` only and have a `service_role`-only policy. This is an appropriate boundary for confidential MAKE data, but current clients still make requests that reach PostgREST directly and fail authorization.
- The last 24-hour Postgres log query returned repeated `permission denied` errors, latest at **15:11 UTC on Nov 3**: 118 for `make_orders`, 103 for `make_products`, and 91 for `make_order_items`, plus denials for other tables. Cloud failover and cloud mirroring are therefore not verified as operational.
- The live `public.users` table still grants `authenticated` broad table privileges and has permissive full-access/read policies. The safe gateway sanitizer does not make direct table access safe; this requires a reviewed server-only boundary before release.
- Storage policies for `make-order-files` allow authenticated reads and updates by bucket ID rather than restricting each user's authorized objects. The current direct policy is not an acceptable private-file boundary for production.
- Security advisors still report three authenticated-executable `SECURITY DEFINER` quota RPCs and disabled leaked-password protection. These require review; this report does not change them.
- No production SQL, storage policy, function, or data was changed.

### Follow-up capacity and gateway check

- Read-only live metrics on Nov 3: database size **25,103,507 bytes** (~24 MiB), **9 of 60** database connections, and **54** storage objects totaling **75,885,128 bytes** (~72 MiB). These measurements do not indicate database or file-storage exhaustion.
- The last-24-hour Postgres log query returned **1,214 SQLSTATE 42501** authorization errors and **one 42803** error. No `disk full`, quota, connection-limit, or out-of-memory error appeared in the queried Postgres log set. Deleting products, orders, or uploaded files would not fix the observed 42501 failures, so no business data was cleared.
- Live grants confirm the reason for the MAKE errors: all inspected `make_*` tables deny `authenticated` and `anon` table privileges and carry only a `service_role` RLS policy. This is the intended confidentiality boundary for cost/sale prices and production attachments. The desktop source routes cloud MAKE requests through `make-data-gateway`, but LESERVER does not have that function deployed; legacy/direct PostgREST requests therefore fail with 42501.
- Local isolated Edge Function smoke test: unauthenticated request **401**, authenticated catalog read **200** (zero catalog rows in the local test database), and cloud write **403**. Temporary test auth/profile data was removed and verified absent. Writes are rejected by design until transaction-safe workflow handlers are implemented; this local read test does not prove production failover or order writes.
- No database, storage, policy, production function, or business data was modified in this follow-up. The release remains **HOLD** until the server gateway covers every required access path and the MAKE writes are safely implemented and tested in isolated staging.

## Staging availability

- A new Supabase project was quoted at **$0/month**, but creation was blocked because the organization has reached its two-project free-plan limit.
- A Supabase development branch is quoted at **$0.01344/hour, recurring**. It was not created because that recurring cost has not been approved.
- Desktop tests and the dev launcher use isolated local Supabase state. They do not substitute for staging integration tests against the live app schema and service behavior.

## Code and test results

### Portal

- Full PHPUnit suite: **188 tests, 861 assertions — passed**.
- Focused MAKE authorization suite: **12 tests, 44 assertions — passed**.
- Disposable PostgreSQL integration suite (`npm run test:pg`): **21 tests passed**. The test runner created and removed its isolated `lesoft_test` container and volume; no production or staging credentials were passed to the runner.
- PHP syntax checks, portal JavaScript syntax check, and `git diff --check` — passed.
- The portal changes in this work harden MAKE authorization, ownership checks, price validation, and role-based field/file visibility. Portal design/CSS was not changed and the live site was not deployed.

### Desktop

- `npm test`: **65 test files passed, 4 skipped; 1,011 tests passed, 49 skipped**.
- `npm run build:check`: passed; Vite emitted the existing large-chunk and `exceljs` `eval` warnings.
- `npm run lint`: passed.
- After the local development startup fix, `npx tsc --noEmit` and `npm run electron:build:main` passed.
- `npm run electron:dev` started successfully, verified isolated local Supabase Auth/schema, built the Electron main process, and launched Electron with Vite on port 5173. With 5173 occupied, the second Vite-only launcher selected 5174 successfully.
- Startup surfaced a 23.8-second watchdog stall while a synchronous first-run password dialog was open. The source now uses Electron's asynchronous dialog API and compiles. The already-running app instance was not restarted, so the runtime effect of this change has not yet been re-tested.
- The local development superadmin credential is generated for the isolated database and shown in the first-run recovery dialog. It is separate from the production account. The current development password acknowledgement marker is absent; save the generated local password in the open dialog before closing that instance.
- Desktop app version remains **1.9.1**. No version bump, release build, GitHub release, portal deploy, or production tag was made.

## Required before release

1. Establish an isolated Supabase staging project/branch without using either production dataset.
2. Complete and test the MAKE gateway's transaction-safe write handlers, role checks, ownership checks, and idempotency behavior on staging; deploy only after the end-to-end suite passes.
3. Replace the broad `public.users` grants/policies and bucket-wide `make-order-files` policies with server-only access and narrowly scoped, authenticated file delivery.
4. Verify NAS primary operations, Supabase fallback, queued writes/uploads, product/catalog operations, costing requests, order approval, payment, production updates, and shipping against staging.
5. Re-run the full desktop and portal suites, then bump the confirmed next version and publish the desktop release and portal deployment together.

## Live follow-up — 2026-11-03

- Rechecked the Supabase organization project list. `LESERVER` (`ildkkgjrolcjijwfokek`) is active and healthy; `LEMiktrotik` (`twnyxwbxnhlyuicdhpzn`) is a separate active project and remains untouched.
- Rechecked the deployed Edge Function list on `LESERVER`: only `portal-staff-auth` is active. `make-data-gateway` is still absent, so the application’s cloud MAKE fallback cannot reach the server-side authorization path.
- Rechecked the live MAKE schema. All 20 `make_*` tables queried are present, with expected columns such as `make_order_items.designer_notes`, `make_orders.current_stage_photo`, and `make_order_versions.change_reason`; the current blocker is authorization/routing rather than a missing live table or column.
- No Supabase project, database, storage, credentials, or business data was cleared. The previous capacity check (about 24 MiB database use, 9/60 connections, and about 72 MiB across 54 storage objects) showed no exhaustion, so cleanup would be harmful and would not fix authorization.
- No production function or migration was deployed in this follow-up. The checked-in gateway intentionally denies writes until a transaction-safe, audited write path is completed; releasing or deploying it as if all MAKE fallback operations worked would leave order/catalog saves broken.

