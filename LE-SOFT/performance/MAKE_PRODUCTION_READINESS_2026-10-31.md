# MAKE Production Readiness Review — 2026-10-31

## Release decision

**HOLD — do not publish 1.9.2 yet.** The NAS MAKE workflow passes its live end-to-end check, and the Supabase server-only MAKE policy is working. Local source now contains an authenticated cloud gateway prototype, but it has not been deployed or verified against the production project. Supabase staff tables expose password hashes and broad write access to any authenticated account, and the file bucket still permits cross-user access. Releasing before those issues are resolved would leave cloud failover unavailable and staff/file data exposed.

No live Supabase migration, Edge Function deployment, portal deployment, version bump, GitHub tag, or release was made during this review.

## Verified system state

### NAS

- Tailscale/NAS endpoints at 100.88.85.6 responded on PostgREST :3001, storage :8081, and PostgreSQL :5432 when checked on 2026-10-31.
- `node scripts/verify-make-live-e2e.cjs`: **PASS — 19 checks**. The run created a uniquely marked requestion, priced item/catalog product, unpaid order, payment, production stage update with image, altered the order/product, and verified cleanup of all test records and attachments.

### Supabase

- The live database has RLS enabled on all 20 `make_*` tables. Their table grants are restricted to `service_role`; no `anon` or `authenticated` table grants remain.
- An anonymous PostgREST read of `make_orders` returned **401**, as intended.
- Both `make-order-files` and `make-portal-files` buckets are private.
- The `make-order-files` Storage RLS policies nevertheless allow any authenticated account to read, upload, or update every object in that bucket. This includes role-sensitive drawings and factory photos if stored there. The `make-portal-files` bucket has no authenticated object policy and remains service-role-only.
- The only active Supabase Edge Function is `portal-staff-auth`; it handles staff authentication and does not provide a MAKE data API.
- A local `make-data-gateway` Edge Function and desktop client adapter have since been added to the dirty working tree. The live function list still contains only `portal-staff-auth`; the new gateway is not deployed and therefore does not provide production failover.
- The security advisor reports three authenticated SECURITY DEFINER quota RPCs and disabled leaked-password protection. The quota RPCs inspected in the previous review restrict execution to authenticated/service-role callers and validate the user/client association; they still merit documented confirmation. Leaked-password protection is a Supabase Auth dashboard setting and remains off.
- Postgres logs show **531** permission-denied (`42501`) requests on MAKE tables through 2026-10-31 13:29 UTC. These are rejected direct requests from unauthenticated PostgREST clients; the denials confirm the lockdown is active. They do not verify an authorized desktop cloud workflow. Later errors in the inspected log window were not attributed to the application without query-level evidence.
- Supabase MCP read access is now available. It confirmed 11 active staff profiles, of which 2 have no `auth_id` link.

### Current release history

- Latest GitHub release and tag: **1.9.1 / v1.9.1**.
- Local package version is **1.9.1**. A future desktop patch should be versioned **1.9.2** after blockers and regression checks are complete.
- The working tree contains extensive uncommitted user and generated build changes. It is not in a publishable release state.

## Blocking database and integration issues

### 1. Desktop cloud MAKE failover is not production-verified

The database permits MAKE reads and writes only through the server role. The local client now routes MAKE fallback through the new authenticated Edge gateway and fails closed when that function is unavailable, rather than retrying as an anonymous PostgREST client. The local gateway prototype is read-only by default; all cloud writes are explicitly rejected until transactional workflow handlers exist. The function has passed Deno type-checking and unit coverage, but it is not deployed; the production project still has no MAKE gateway. Its table authorization, complete workflow coverage, mirrored writes, and Auth profile links have not been verified end to end.

Do not put a Supabase service-role/secret key in a distributed desktop build. The server-side gateway must be reviewed against each MAKE workflow and tested across staff roles before deployment. Its current implementation is incomplete and must not be treated as an approved production authorization boundary.

The file path is also architecturally inconsistent: the database failover engine selects NAS as the primary target, while `DurableUploadService` still uploads to Supabase Storage first and then mirrors files to NAS. The authenticated Storage policies currently make that upload work but allow any authenticated user to read the whole bucket. Removing those broad policies before replacing the client upload/read path would break attachments. The app and server must move to one explicit NAS-primary, server-authorized cloud-mirror/fallback design.

### 2. Supabase staff tables expose sensitive credentials and administration

Live SQL inspection found:

- `authenticated` has table-level SELECT, INSERT, UPDATE, and DELETE grants on `public.users` and `public.user_groups`.
- Policies on those tables include authenticated `ALL` policies with `USING (true)` and `WITH CHECK (true)`.
- The `authenticated` role can select `public.users.password_hash`.

This is a serious least-privilege flaw. I did not revoke grants on the live database because LE-SOFT currently performs staff profile/group CRUD and some password-hash reads directly through its authenticated client. Applying a blunt revocation before replacing those paths would break login administration and profile loading. Before release, replace these paths with scoped safe-profile reads and permission-checked server/RPC operations, then migrate both NAS and Supabase and test using ordinary staff and administrator accounts.

### 3. MAKE object access is not role-scoped

Although the storage buckets are marked private, `make-order-files` has authenticated SELECT, INSERT, and UPDATE policies that check only the bucket name. Any signed-in Supabase user can directly read all objects in that bucket, bypassing the software's screen-level role filters. I left the policies unchanged because the current client uploads and signs files directly; removing them without a replacement authorized file API would break cloud attachment reads/uploads. Production release requires a role- and record-checked file endpoint or tested object policies, followed by direct URL/Storage API denial tests for salesman and factory-manager roles.

### 4. Staff account mapping is incomplete

Two active Supabase staff profiles have no Auth `auth_id`. They cannot be safely associated with login accounts by guessing. Use the supported account-link/reset flow and verify each person signs in before certifying shared identity across LE-SOFT and the portal.

## Local changes and verification

The current local changes include:

- Cloud MAKE operations now fail closed if no trusted cloud service backend is configured; they no longer produce repeated anonymous table queries.
- An authenticated cloud gateway client and Edge Function now exist locally. The function verifies staff sessions, checks group permissions, redacts sensitive nested fields, rejects unbounded queries, caps results at the project's 1,000-row limit, and rejects all cloud mutations until transaction-safe workflow handlers are implemented. It has not been deployed; live table and storage policies remain unchanged.
- Upload quota cleanup skips the privileged prune RPC when no reconciliation client exists, avoiding ordinary staff sessions invoking an operation reserved for the reconciler.
- Regression coverage was added/updated for both behaviors.
- No desktop visual design, notification UI, portal styling, or live portal was changed in this review.

Checks completed:

| Check | Result |
|---|---|
| Focused gateway/failover/security tests | **PASS** — 4 files, 85 tests |
| Full desktop test suite | **PASS** — 65 files passed, 4 files skipped; 1,011 tests passed and 49 skipped |
| NAS failover regression suites | **PASS** — 76 tests |
| `deno check` on gateway and shared authorization | **PASS** |
| `npm run lint` | **PASS** |
| `npm run build:check` | **PASS** — TypeScript and Vite production build; existing ExcelJS `eval` and >500 KB bundle warnings remain |
| Live NAS MAKE end-to-end | **PASS** — 19 checks; requestion, catalog, paid order, stage image, alteration, and cleanup completed |
| Anonymous Supabase MAKE read | **PASS (denied as designed)** — HTTP 401 |

Previous portal checks in the earlier readiness pass: portal JavaScript syntax passed, affected PHP files linted in the PHP 8.3 test image, PHPUnit reported 182 tests / 834 assertions, and focused API tests reported 6 tests / 17 assertions. These were not rerun in this continuation; the live portal deployment still does not contain the pending local changes.

## Required work before release

1. Complete and threat-test the cloud gateway against create, price, edit, delete, approval, payment, production, and role-specific read flows. Replace direct `supabaseAdmin` MAKE mirror calls that bypass it.
2. Implement an authorized upload/read/signing path for both private storage buckets. Then revoke broad authenticated `make-order-files` policies and verify unauthorized reads and writes fail for each staff group.
3. Replace direct staff-table password-hash reads and authenticated user/group writes with a limited API/RPC path, then safely revoke broad table grants and policies. Verify login and administration for ordinary staff, salesman, designer, factory manager, and admin.
4. Resolve and verify the two missing Auth profile links through a supported account recovery/linking flow.
5. Deploy and test the reviewed gateway and migrations in staging first, then run authorized cloud and NAS E2E tests and rerun the portal integration checks.
6. Review and stage only intended source/migration changes, prepare version 1.9.2 artifacts, and publish only after the production security and failover gates pass.
