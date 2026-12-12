# Post-Deployment Verification & Supervised Pilot Monitoring Plan — LE-SOFT ERP

Run every gate immediately during maintenance and throughout the 24–48 hour supervised pilot before approving fleet rollout. Record timestamps, operator initials, HTTP statuses, and exit codes. **Never record plaintext passwords, JWTs, signing keys, `enc:v1:` ciphertexts, or customer PII in logs or checklists.**

---

## 1. TrueNAS Database (`007` + `008`) & PostgREST (`authenticator`) Security Gates

- [ ] **P0 Key Parity Pre-Condition Confirmed:** `scripts/run-truenas-jwt-key-check.ps1` printed `JWT_SIGNING_KEYS_MATCH`.
- [ ] **PostgREST Process Role & Session Check (`Sec 3`):**
  - Inside recreated `lesoft-db-api-lesoft-db-api-1`, confirm container env uses `PGRST_DB_URI` with non-superuser `authenticator` (RFC 3986 percent-encoded password) and `PGRST_DB_ANON_ROLE=web_anon`.
  - Query `lesoft-postgres`:
    - `SELECT usename, application_name, state FROM pg_stat_activity WHERE application_name LIKE 'PostgREST%';` -> shows **`authenticator`**, zero `admin`.
    - `SELECT rolname, rolsuper, rolinherit, rolcanlogin FROM pg_roles WHERE rolname = 'authenticator';` -> `false | false | true`.
    - Role memberships (`pg_auth_members`) -> includes **`web_anon`** and **`nas_authenticated`**.
    - Direct session probe under `SET ROLE authenticator` -> `current_user = authenticator`, `session_user = ...`.
- [ ] **Expected Security Denials (`web_anon`, Column Protection, Scope Guards):**
  - Unauthenticated `GET https://db.lenas.me/` & `GET /users?select=id` & `GET /companies?select=id` -> **`401`** (or Cloudflare/edge **`403`**).
  - Signed JWT claiming `role: "anon"` -> **`403`**.
  - `nas_authenticated` `GET /users?select=id,password_hash&limit=1` -> **`403`**.
  - `nas_authenticated` `GET /users?select=auth_id&limit=1` -> **`403`**.
  - `nas_authenticated` `GET /app_license?select=id&limit=1` -> **`403`**.
  - `nas_authenticated` `GET /nas_client_registry?select=installation_id&limit=1` -> **`403`**.
  - `nas_authenticated` `POST /user_groups` -> **`403`**.
  - `nas_authenticated` `DELETE /billing_customers?id=eq.999999` -> **`403`**.
- [ ] **`008` Scoped Admin RPC Checks:**
  - `POST /rpc/erp_authenticate_operator` with valid credentials + `nas_authenticated` Bearer JWT issues volatile 64-hex token; repeated wrong passwords commit HTTP **`403` `AUTH_RATE_LIMITED`**.
  - Non-superadmin operator receives **`403`** on `erp_create_user`, `erp_delete_billing_customer`, and `erp_get_device_sessions`.
  - `erp_clear_database_section` enforces **`403 IMMUTABLE_LEDGER_POLICY`** on financial/ledger tables.
  - Sending the 64-hex `erp_operator_sessions` token directly as `Authorization: Bearer <opToken>` returns **`401`** (confirms non-interchangeability with HS256 PostgREST JWT).
- [ ] **Infrastructure Health (`Sec 1`):** `ix-postgres` stopped cleanly (`midclt app.query` stopped), static `/mnt/.ix-apps/app_mounts/postgres/data` archived + SHA-256 verified (dataset untouched/never deleted), `ss -ltnp | grep 5432` owned solely by `lesoft-postgres`, off-NAS backup + restore verified.

---

## 2. TrueNAS Workers & Encrypted Media Storage (`storage.lenas.me`)

- [ ] **Pull Worker Image/Source Parity (`Sec 6`):** `docker exec lesoft-nas-pull-worker sha256sum /app/nas-pull-replication-worker.cjs` equals `d4f350ceec902fa6ea3d5301a4fa71f0e4d355090e0eaf0a1729c064412e2f43`; `NULL` unpriced vs explicit `0` order/product pricing preserved with zero default `0` coercion.
- [ ] **Server-Side Cloud Auth & TrueNAS->Cloud Mirror (`Sec 4`):** `cloud-staff-admin-sync` deployed cleanly + `truenas-cloud-sync-daemon` running with zero replication backlog growth and zero desktop `service_role` usage.
- [ ] **Encrypted Storage:** `GET /health` returns HTTP **`200`** `{"status":"healthy","protectedStorage":true,"encryption":"AES-256-GCM"}`; `POST /upload` requires Bearer `nas_authenticated` + `X-Subfolder: make-order-files` and decrypts cleanly (`401` without JWT).

---

## 3. WordPress Sales Portal (`portal.leadingedge.com.bd`)

- [ ] `le_make_*` secret options stored with `enc:v1:` prefix in DB (verified cleanly via PHP helper returning boolean count only — **never print ciphertexts or raw keys**).
- [ ] Read-only endpoint `GET /make_product_colors?select=id&limit=0` & `POST /rpc/portal_authenticate_staff` return **`200`**.
- [ ] Salesperson sees hidden `cost_price`, catalog server-side price enforcement (`400` over-discount), duplicate order idempotency conflict protection, working `X-Subfolder: make-order-files` uploads, and signed `/le-make/v1/media-proxy?...&sig=...` (`403` on forged `sig`, SVG `Content-Disposition: attachment` + sandbox CSP).

---

## 4. Electron Supervised Pilot (`LESOFT-Setup-1.9.2-RC1.exe`) & 24–48h Monitoring Criteria (`Sec 8`)

### A. Single Pilot Provisioning Checks
- [ ] Installer SHA-256 verified against `ARTIFACT_AND_PATCH_MANIFEST.sha256`; Authenticode policy (signed or approved pilot SmartScreen exception) recorded.
- [ ] Clean pilot workstation profile (`%APPDATA%\LESOFT` backed up prior) launches `1.9.2-rc.1`, contains **zero** `serviceRoleKey` fields in Setup/Settings UI, and stores provisioned `nas_authenticated` JWT encrypted under OS `safeStorage` (`DPAPI v10`, zero raw JWT/keys in `%APPDATA%\LESOFT\logs` or stdout).

### B. Signal Classification Matrix During 24–48h Supervised Pilot

Do **not** demand zero overall HTTP `401`/`403` responses — Migration `007` and `008` are explicitly designed to deny unauthorized requests. Classify telemetry strictly:

| Telemetry Signal / Event | Classification | Pilot Gate Action |
|---|---|---|
| `401`/`403` on unauthenticated `web_anon` probes, `role=anon` JWTs, `SELECT /users?select=password_hash`, direct `POST /user_groups`, `DELETE /billing_customers`, non-admin `erp_create_user`, `IMMUTABLE_LEDGER_POLICY`, forged media `sig`, unauthenticated Storage GET/POST | **EXPECTED SECURITY DENIAL** | **PASS** (record count only; proves `007`/`008`/Storage enforcement) |
| **ANY unexpected `401`/`403` on legitimate authorized workflows** (e.g., pilot workstation reading catalog/orders, operator login via `erp_authenticate_operator`, authorized admin RPC, WordPress portal upload/media proxy) | **HARD FAILURE (`ABORT / INVESTIGATE`)** | Pause fleet rollout; inspect safe endpoint/role metadata without dumping tokens; fix permissions forward or roll back |
| **ANY unexpected HTTP `5xx`** on PostgREST (`:3001`), NAS Storage (`:8081`), `cloud-staff-admin-sync`, or WordPress portal | **HARD FAILURE (`ABORT`)** | Halt pilot expansion; inspect container logs (`sanitized`) & execute rollback if service-impacting |
| **Business workflow completion failure** (login, customer/bill save, journal/voucher entry, MAKE order/version/approval/payment) | **HARD FAILURE (`ABORT`)** | Halt pilot expansion immediately |
| **Order duplication** (`make_orders.order_number` or duplicate portal submission) | **HARD FAILURE (`ABORT`)** | Verify idempotency key enforcement & WordPress patch parity before retry |
| **File upload or decryption failure** (`400 Invalid storage path`, `LEF1` decrypt error, broken signed proxy URL) | **HARD FAILURE (`ABORT`)** | Verify `X-Subfolder` header & NAS storage AES key/JWT parity |
| **Replication backlog or dead-letter growth** (`nas_cloud_push_checkpoints` stalled / `nas_cloud_auth_events.status='failed'` / `nas-pull-worker` stalled) | **HARD FAILURE (`HOLD FLEET`)** | Inspect sanitized error string & retry/network connectivity |
| **Database connection drops / pool exhaustion** (`lesoft-postgres` errors, PostgREST reconnect storms, OOM on `7.6Gi` TrueNAS host) | **HARD FAILURE (`ABORT`)** | Confirm `ix-postgres` stopped, inspect memory/connection counts |
| **Authentication / session failures** (`enc:v1:safeStorage:` `decrypt_failed`, unexpected session kicks, Cloud Auth sync drift) | **HARD FAILURE (`ABORT`)** | Inspect sanitized diagnostics (`getNasJwtDiagnostics().status` only — never raw ciphertext/tokens) |

### C. Sanitized Monitoring Guardrails
- Log **only**: UTC timestamp, service/container name, HTTP status code, anonymized route pattern/RPC name, error code, PostgreSQL SQLSTATE, replication checkpoint lag count, and `jti`/workstation ID (`ws-pilot-01`).
- **NEVER collect or log**: passwords, `Authorization: Bearer ...` headers, raw HS256 JWTs, `PGRST_JWT_SECRET`, `SUPABASE_SERVICE_ROLE_KEY`, `CLOUD_SYNC_INTERNAL_SECRET`, `erp_operator_sessions` tokens, `enc:v1:` ciphertexts, or customer phones/addresses.
