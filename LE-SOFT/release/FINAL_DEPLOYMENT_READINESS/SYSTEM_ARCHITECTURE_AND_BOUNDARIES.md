# System Architecture & Trust Boundaries — LE-SOFT ERP Ecosystem

**Status Classification:** `STAGING_VERIFIED` / `ENGINEERING_COMPLETE` (`OPERATOR_VERIFICATION_PENDING`; `PRODUCTION_CUTOVER_PENDING`)  
**Assessment Timestamp:** `2026-11-21 +06:00`  
**Release Candidate Baseline:** Branch `chore/phase1c4-jwt-fail-closed` over `05af3c7355a2e24fe0365430035befecc004ffc3`

---

## 1. Ecosystem Components & Deployment Topology

| Tier / Component | Runtime / Location | Trust Zone | Primary Role |
|---|---|---|---|
| **LE-SOFT Electron Desktop App** (`1.9.2-rc.1`) | Windows desktop workstations (`LESOFT.exe` + Chromium renderer + preload IPC bridge) | End-user Workstation (Untrusted Client) | Full ERP UI (Billing, CRM/Customer Ledger, Inventory/Products, Vouchers/Accounting, Purchase Requisitions, MAKE Custom Orders); **zero `service_role` keys** |
| **Local Workstation SQLite & Vault** | User profile (`%APPDATA%\LESOFT\` / `%APPDATA%\le-soft\` / `--user-data-dir`): `lesoft_offline.db`, `lesoft_durable_outbox.db`, `lesoft_durable_uploads.db`, `.session.vault`, `.field-master-seed.key`, `supabase-config.json` | Workstation Local OS / DPAPI | Offline SQLite queues (`better-sqlite3`), DPAPI `v10` (`safeStorage`) encrypted workstation NAS JWT + CF secret, volatile main-process-only `activeOperatorSessionToken` |
| **TrueNAS Primary Database** (`100.88.85.6`) | `lesoft-postgres` (`postgres:16-alpine`, PG `16.15`, `0.0.0.0:5432->5432/tcp`, volume `lesoft_postgres_data`) | Private NAS / Tailscale | Authoritative ERP & MAKE database (`79` baseline production tables, `110` tables post-`001`..`007`, `le_portal_private` auth/session schema post-`008`) |
| **TrueNAS PostgREST API** | `lesoft-db-api-lesoft-db-api-1` (`postgrest/postgrest:v12.2.0`, proxied at `https://db.lenas.me`) | Cloudflare Access + JWT Edge | REST & RPC gateway to `public` schema transitioning from `admin` to non-superuser `authenticator` (`PGRST_DB_ANON_ROLE=web_anon`) + HS256 JWT (`nas_authenticated`) |
| **TrueNAS Encrypted Media Storage** | `scripts/nas-storage-server.js` (proxied at `https://storage.lenas.me`) | Cloudflare Access + JWT Edge | AES-256-GCM at-rest encrypted object store (`LEF1` header), authenticated via Bearer HS256 JWT (`nas_authenticated`) and `X-Subfolder` path enforcement |
| **TrueNAS Pull Replication Worker** | `lesoft-nas-pull-worker` (`scripts/nas-pull-replication-worker.cjs`) | Internal NAS Docker | Cloud-to-NAS async replication with nullable unpriced preservation (`DEFAULT NULL` / `preserveNullablePrice`) |
| **WordPress Sales Portal** | Hostinger (`https://portal.leadingedge.com.bd`, plugin `le-make-sales-portal`) | Public Web (WP Auth) | Browser-based Salesperson / Designer / Factory Manager MAKE order portal proxying to TrueNAS PostgREST & Encrypted Storage (`enc:v1:` secrets + HMAC media proxy) |
| **Supabase Cloud Failover** | `https://ildkkgjrolcjijwfokek.supabase.co` | Managed Cloud Fallback | Online fallback database/storage when NAS is unavailable (`anon` key only on desktop; `MakeCloudGatewayClient` for MAKE; server-side Auth sync pending) |

---

## 2. Preserved Repository & Environment Boundaries

1. **Frozen Integration Workspace:** `F:\Code\Leading-Edge-integration\LE-SOFT` (`release/v1.9.2`, commit `05af3c7355a2e24fe0365430035befecc004ffc3`, migrations `001`–`007`) — untouched.
2. **Pre-existing Worktree:** `F:\Code\Leading Edge\LE-SOFT` (`feat/failover-uploads-buffer`) — untouched.
3. **WordPress Repository:** `F:\Repository\Dev-Leading-Edge` — untouched; hardened plugin patch preserved in [PROPOSED_WP_PORTAL_HARDENING.patch](file:///F:/Code/Leading-Edge-phase1c4-jwt/LE-SOFT/release/FINAL_DEPLOYMENT_READINESS/PROPOSED_WP_PORTAL_HARDENING.patch).
4. **Production Infrastructure & Profiles:** Live TrueNAS (`100.88.85.6`), Hostinger WordPress, Supabase Cloud, Cloudflare Tunnels, and `%APPDATA%\LESOFT` (`12-Nov-26`) remain unmodified.

---

## 3. Authentication, Authorization & Cutover Architecture (`007` + `008`)

1. **Workstation Credential & `service_role` Removal (`Sec 3`):**
   - Desktop packages ONLY `PUBLIC_SUPABASE_URL` and `PUBLIC_SUPABASE_ANON_KEY` (`role: "anon"`). `SetupScreen.tsx` and `Settings.tsx` no longer expose or accept a Supabase `service_role` key; `electron/supabase.ts` strips legacy `serviceRoleKey` fields on read, rejects any non-empty `serviceRoleKey` on write (`saveSupabaseConfig`), and hardcodes `supabaseAdmin = null`.
   - TrueNAS database JWT (`nasJwtToken`) must be provisioned per workstation into Electron `safeStorage` (`DPAPI v10`) and fails closed on missing/malformed/expired/wrong-role tokens.
2. **Operator Session & Scoped Server-Side RPC Boundary (`008_scoped_admin_rpcs.sql`):**
   - Desktop login invokes `nasClient.rpc('erp_authenticate_operator', ...)` (using `$2b$`/`$2y$`-to-`$2a$` normalized `extensions.crypt` against `public.users`, with persistent DB-backed brute-force lockout in `le_portal_private.auth_throttle` committing even on HTTP `403` via `set_config('response.status', '403', true)`).
   - Successful login issues an opaque 64-hex-char operator token stored ONLY as `SHA-256` `token_hash` in `le_portal_private.erp_operator_sessions` (8-hour expiry) and held solely in main-process volatile memory (`SessionManager.setOperatorSessionToken()` — never returned over IPC to renderer).
   - Privileged desktop workflows (`erp_create_user`, `erp_update_user`, `erp_delete_user`, `erp_change_user_password`, `erp_verify_admin_password`, `erp_create_user_group`, `erp_update_user_group`, `erp_delete_user_group`, `erp_delete_billing_customer`, `erp_kick_user_session`, `erp_get_device_sessions`, `erp_clear_database_section`, `erp_revoke_operator_session`) execute strictly as `SECURITY DEFINER` (`SET search_path = ''`, granted ONLY to `nas_authenticated, le_erp_runtime`, revoked from `PUBLIC/anon/web_anon`), verifying session validity and DB role/permissions server-side and logging to `le_portal_private.audit_logs`.
3. **PostgREST Role Boundary (`Sec 4`):**
   - Transitioning `lesoft-db-api-lesoft-db-api-1` `PGRST_DB_URI` from superuser `admin` to non-superuser `authenticator` (`PGRST_DB_ANON_ROLE=web_anon`) guarantees zero privilege escalation: unauthenticated callers get `web_anon` (`401` on protected tables/RPCs), while authenticated workstations and WordPress hold `nas_authenticated` (`403` on direct `users.password_hash`, `user_groups` writes, `billing_customers` deletes, enforcing mediation through `008` RPCs).
4. **Documented Cloud Cutover Dependency:**
   - Because desktop `supabaseAdmin` was eliminated, user creation/updates/deletion and password changes committed on TrueNAS via `008` RPCs do NOT directly update Supabase Cloud Auth (`auth.users`) or Cloud `user_groups`; deploying a server-side Cloud Auth sync Edge Function / replication service is required before Cloud failover reflects new or password-updated staff accounts.
