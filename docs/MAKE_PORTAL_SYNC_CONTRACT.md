# MAKE & WordPress Sales Portal Synchronization Contract and Runbook

**Status:** Stage A (Local Cross-System Verified) — Stage B/C (Live Production Cutover) Pending External Gates  
**Authoritative ERP Database:** TrueNAS PostgreSQL (`lesoft`) via PostgREST (`100.88.85.6:3001` LAN / `https://db.lenas.me` Cloudflare Tunnel)  
**Sales Portal Host:** Hostinger WordPress (`https://portal.leadingedge.com.bd`)  
**Desktop Client:** LE-SOFT Electron (`LE-SOFT/`)

---

## 1. Architectural Boundaries & Source of Truth

| Domain | Authoritative Store | Permitted Access Path | Prohibited Patterns |
| --- | --- | --- | --- |
| MAKE catalog, attributes, orders, items, versions, approvals, payments, production updates, alteration audit log, ERP users | **TrueNAS PostgreSQL (`lesoft`)** | Authenticated PostgREST (`nas_authenticated` JWT) + approved `SECURITY DEFINER` RPCs | Browser-to-PostgreSQL connections; Hostinger-authoritative MAKE DB; unrestricted bidirectional DB replication; production Supabase dependency |
| WordPress sessions, WP user meta, encrypted portal settings (`enc:v1:`), local offline failure buffer (`le_make_failed_orders`) | **Hostinger MySQL** | WordPress server-side PHP (`le-make-sales-portal` / `le-portal-core`) | Storing plaintext CF secrets; treating WP MySQL as ERP source of truth |
| LE-SOFT offline durable queue, local cache, encrypted `.session.vault` | **Local Workstation SQLite + OS `safeStorage`** | Electron Main Process only | Renderer direct DB access; plaintext JWT/session storage; silent fallback to `anon`/unauthenticated reads |

---

## 2. Authentication, Session, and Role-Based Authorization Contract

### 2.1 Authentication Boundaries
- **Desktop Login:** Calls `POST /rpc/erp_authenticate_operator(p_username, p_password, p_device_id, p_workstation_name)` over PostgREST using the workstation's scoped `nas_authenticated` JWT stored via OS `safeStorage` (`DPAPI` on Windows, Keychain on macOS). Fails closed if the JWT is missing, malformed, expired, or has `web_anon`/`anon` role.
- **WordPress Portal Login:** `POST /wp-json/le-make/v1/auth/login` calls `POST /rpc/portal_authenticate_staff(p_login, p_password, p_client_ip, p_gateway_ip)` on TrueNAS PostgREST.
  - Password verification runs exclusively inside PostgreSQL (`extensions.crypt`) via `SECURITY DEFINER` with `SET search_path = ''`.
  - Direct reads of `users.password_hash` and `users.auth_id` are **prohibited** and revoked under migration `007`.
  - **Fail-Closed Rule:** If TrueNAS is unreachable, returns non-2xx, or the configured NAS JWT fails validation, the portal returns HTTP `503 Service Unavailable` (`nas_auth_unavailable`) or `401 Unauthorized` — **never** falling back to legacy WordPress passwords or Supabase Auth.
- **ERP-to-Portal Publish Calls (`check_publish_permission`):** Require either an authenticated WP administrator/designer session OR a valid `X-LE-Operator-Session` token verified server-side against `POST /rpc/erp_validate_operator_session`. Public `anon` keys are never accepted as authorization proof.
- **Cloudflare Access Header Allowlist:** `CF-Access-Client-Id` and `CF-Access-Client-Secret` are attached **only** when the configured endpoint hostname matches the approved tunnel hosts (`db.lenas.me`, `storage.lenas.me`), never leaked to arbitrary URLs.

### 2.2 Role Permission Matrix

| Role (`users.role` / WP role) | Catalog & Pricing Visibility | Order Read Scope | Create / Edit / Cancel Orders | Designer Pricing & Override | Production Stage Advance |
| --- | --- | --- | --- | --- | --- |
| **Administrator / Superadmin** (`administrator`, `superadmin`, `admin`, `manager`) | Cost + Sale | All orders | All orders (including paid/billed cancellation) | Full pricing + loss/2331 override with mandatory reason & verified cost snapshot | All stages |
| **Furniture Designer** (`furniture_designer`, `make_designer`) | Cost + Sale | All orders | Create/alter specs & pricing | Set specs, cost, sale prices, approve/reject specs | Design & Pre-Production stages |
| **Salesperson** (`salesperson`, `salesman`, `make_salesperson`) | Portal: Sale only (`cost_price` redacted). Desktop: Cost visible per tested business rule, catalog sale locked | **Own orders only** (`salesman_id == actor.id`) | Own orders only; cannot alter/cancel paid or billed orders; cannot override loss/2331 | Denied (`403`) | Denied (`403`) |
| **Factory Manager** (`factory_manager`) | Cost + production blueprints (sale/customer drawings withheld) | All orders | Read-only on commercial pricing/orders | Denied (`403`) | Manufacturing & Delivery stages |
| **Auditor / Viewer** (`make_auditor`, `auditor`, `viewer`) | Read-only | All orders (read-only) | **All writes denied (`403`)** | Denied (`403`) | Denied (`403`) |

---

## 3. Catalog & Data Integrity Rules

1. **No Fabricated Prices or Costs:** Unpriced catalog entries (e.g., product codes `2200–2217`) must remain `NULL` in PostgreSQL, Desktop, and Portal — never coerced to `0`.
2. **Product `2331` Cost Anomaly Quarantine:** Product code `2331` carries an unverified cost anomaly and must remain `cost_price = NULL` / on pricing-review hold until verified from authoritative accounting data.
   - Standard order approvals and salesperson/designer portal approvals are **blocked** (`403`) while Product `2331` lacks a verified cost.
   - Only an authorized Administrator may approve an order containing Product `2331`, and only by supplying an explicit `override.reason` (>=3 chars) and a positive `override.verifiedCost` (`authorizedCostSnapshot`), both persisted in `custom_details.pricing_override` and logged to `make_order_alteration_log` (`action_type = 'pricing_review_override'`).
3. **Strict Attribute Validation:** Both Desktop (`MakeOrderService.validateCatalogItemAttributes`) and Portal reject inactive products (`is_active = false`), unknown or inactive attribute IDs, cross-product attribute IDs, and unlinked global attributes whenever a product defines explicit link rows in `make_product_specs`, `make_product_sizes`, or `make_product_colors`.
4. **Precision & Currency:** All currency values are stored as finite non-negative numeric values in BDT (`numeric`), with dimensions carrying explicit units (`mm`, `in`, `cm`, `ft`).

---

## 4. Operation-by-Operation Synchronization Contract

Every write across Desktop and WordPress Portal conforms to the contract below:

| Operation | Desktop Entrypoint | Portal REST Endpoint | Source of Truth & Tables | Stable ID & Idempotency Key | Concurrency Guard | Actor & Timestamps | Audit Events |
| --- | --- | --- | --- | --- | --- | --- | --- |
| **List Catalog & Attributes** | `make-get-products`, `make-get-categories`, `CatalogAttributeResolver` | `GET /wp-json/le-make/v1/products`, `/categories` | TrueNAS `make_products`, `make_categories`, `make_product_*` | `make_products.id`, `product_code` (immutable) | Read-only (filtered by `is_active`) | Session-scoped role redaction (`cost_price` stripped for portal salesperson) | N/A |
| **Create MAKE Order** | `make-create-order` (`MakeOrderService.createOrder`) + `DurableOutboxService` | `POST /wp-json/le-make/v1/orders` (`LEMakeApiController::create_order`) | TrueNAS `make_orders`, `make_order_items`, `make_order_payments`, `make_order_versions`, `make_order_updates` | `make_orders.id`, `order_number`, **`outbox_operation_id`** (`UNIQUE` via migration `094`) | Pre-insert lookup + PostgreSQL `23505` unique conflict deduplication | `salesman_id` bound from authenticated actor for salespersons; `created_at`, `updated_at` UTC ISO-8601 | Initial `make_order_updates` note + v1 `make_order_versions` snapshot |
| **Designer Specs & Pricing Save** | `make-designer-save-specs-and-pricing` | Portal designer revision endpoints | TrueNAS `make_orders`, `make_order_items`, `make_order_versions` | `make_orders.id` + `version_number` | **`expected_updated_at` / `expected_version`** (`PATCH ...?id=eq.X&updated_at=eq.T`) | `actorSession.userId` / WP user `le_nas_user_id`; bumps `updated_at` | New `make_order_versions` row + `make_order_alteration_log` |
| **Approve / Reject Order or Version** | `approve-make-order` (`MakeOrderService.approveOrder`) | `POST /orders/{id}/approve-version`, `/reject-version` | TrueNAS `make_orders`, `make_order_approvals`, `make_order_alteration_log` | `make_orders.id` + `current_version` | **`expected_updated_at` / `expected_version`**; conditional PATCH returns `409 Conflict` if stale | `approved_by` / `actorSession.userId` (never trusted from client body); `approved_at`, `updated_at` | `make_order_approvals` row + `make_order_alteration_log` (`pricing_override` / `pricing_review_override` when overridden) |
| **Alter Existing Order** | `make-alter-order` (`MakeOrderService.alterOrder`) | Portal alteration workflow | TrueNAS `make_orders`, `make_order_items`, `make_order_versions`, `make_order_alteration_log` | `make_orders.id`, incremented `current_version` | **`expected_updated_at` / `expected_version`** with rollback on stale mismatch | `actorSession.userId`, `user_role`, mandatory `change_reason`; bumps `updated_at` | Diffed `make_order_versions` snapshot + `make_order_alteration_log` |
| **Advance Production Stage** | `make-update-production-stage` (`MakeProductionService.advanceOrderStage`) | `POST /orders/{id}/stage` (`update_stage`) | TrueNAS `make_orders`, `make_order_updates` | `make_orders.id` + stage index (`0..5`) | **`expected_updated_at` / `expected_version`**; rolls back `make_order_updates` insert on conflict | `updated_by` / `actorSession.userId`; `updated_at` | `make_order_updates` row with stage name, note, optional photo URLs |
| **Record Order Payment** | `make-record-payment` (`MakeOrderService.recordOrderPayment`) | Portal payment endpoints | TrueNAS `make_order_payments`, `make_orders.money_received` | `make_order_payments.id` + `(order_id, reference, amount)` duplicate guard | `expected_updated_at` + terminal `Cancelled` check | `recorded_by` from session; `payment_date`, `updated_at` | `make_order_payments` ledger entry + `make_order_updates` |
| **Cancel Order (Non-Destructive)** | `make-cancel-order` (`MakeOrderService.cancelOrder`) | `POST /orders/{id}/cancel` (`LEMakeApiController::cancel_order`) | TrueNAS `make_orders` (`status='Cancelled'`), `make_order_alteration_log`, `make_order_updates`, pending `bill_shipping` | `make_orders.id` | **`expected_updated_at` / `expected_version`**; rejects already-`Cancelled` or `Delivered` orders | Mandatory `reason` (>=3 chars); paid/billed orders require Administrator; `custom_details.cancellation` stores actor + timestamp | `make_order_alteration_log` (`action_type='order_cancelled'`) + `make_order_updates` |

---

## 5. Idempotency, Retry, Conflict, Cancellation, and Outage Policies

### 5.1 Idempotency & Duplicate Prevention
- **Desktop UI (`PlaceOrder.tsx`):** Enforces a synchronous `submittingRef` double-click lock and generates one stable UUID `idempotency_key` per submission attempt, retaining it across network retries and clearing it only after confirmed server acceptance.
- **Desktop Outbox (`DurableOutboxService`):** Stores queued writes in AES-256-GCM-encrypted local SQLite (`better-sqlite3`) keyed by `outbox_operation_id`. Replaying the same operation resolves the existing TrueNAS row on `23505` unique conflict without duplicating orders, items, or stock/financial rows.
- **Portal (`LEMakeNasDbClient::create_order`):** Requires/generates a deterministic `outbox_operation_id` (`idempotency_key`), checks for an existing `make_orders` row before insert, recovers cleanly from `23505`, and rolls back header insertion if `make_order_items` or initial payment persistence fails.

### 5.2 Optimistic Concurrency & Conflict Handling
- Clients pass `expected_updated_at` (and optionally `expected_version`) on all order mutations (`approve`, `reject`, `alter`, `stage`, `cancel`, `designer save`).
- Mutations verify the live row matches the expected concurrency token **and** append `updated_at=eq.<expected_updated_at>` to the PostgREST `PATCH`.
- On mismatch, **no newer data is overwritten**: Desktop returns `{ success: false, conflict: true, current_updated_at, current_version }`, and Portal returns HTTP **`409 Conflict`** (`order_conflict`), instructing the operator to refresh before retrying.

### 5.3 Non-Destructive Cancellation Semantics
- Cancellation **never** deletes rows from `make_orders`, `make_order_items`, `make_order_payments`, or posted `bills`.
- If `money_received > 0` OR a posted `bills` row exists (via `bill_id` or `bills.invoice_number`), only an Administrator may cancel so financial reversal/credit-note handling stays controlled.
- Pending `bill_shipping` rows (`ready_to_ship`) are cancelled best-effort; already-`Delivered` orders cannot be cancelled.
- Once `status = 'Cancelled'`, all further approvals, pricing saves, alterations, payments, and production stage transitions fail closed (`400` / error).

### 5.4 Outage Behavior & Reconnection Recovery
- **Desktop:** Failed writes return `retryable: true` and persist durably in `DurableOutboxService`; UI never represents a failed/queued write as confirmed server-side until TrueNAS acknowledges it.
- **Portal:** When TrueNAS is unreachable or returns `5xx`, `create_order` queues the payload locally in `le_make_failed_orders` and returns HTTP **`503 Service Unavailable`** (`nas_unavailable`, `queued: true`) — never HTTP `200`/`201`. `GET /system/status` exposes `last_successful_sync_at` and `pending_failed_orders`. Calling `POST /sync/check` (or scheduled recovery) drains `le_make_failed_orders` via `sync_durable_failed_orders_to_nas()` using the original `outbox_operation_id` so retries create zero duplicates.

### 5.5 Reconciliation Procedure
Periodically (and after any NAS outage), operators verify consistency using read-only SQL/PostgREST queries on TrueNAS:
1. **Duplicate Idempotency Check:** Confirm `SELECT outbox_operation_id, COUNT(*) FROM make_orders WHERE outbox_operation_id IS NOT NULL GROUP BY 1 HAVING COUNT(*) > 1;` returns `0` rows.
2. **Orphan Header Check:** Confirm `SELECT o.id, o.order_number FROM make_orders o LEFT JOIN make_order_items i ON i.order_id = o.id WHERE i.id IS NULL AND o.status <> 'Cancelled';` returns `0` rows.
3. **Portal Pending Queue Check:** Check `GET /wp-json/le-make/v1/system/status` → `pending_failed_orders === 0` and fresh `last_successful_sync_at`.
4. **Product `2331` Integrity Check:** Confirm `SELECT product_code, cost_price, sale_price FROM make_products WHERE product_code = '2331';` remains `cost_price IS NULL` until explicitly verified and approved.

---

## 6. Cross-System Local Verification Suite (`npm run test:make:sync`)

Run against the isolated local PostgreSQL 17 + PostgREST v12.2.0 stack (`npm run dev:db:up`) using real compiled Electron MAKE services (with native `better-sqlite3` via `ELECTRON_RUN_AS_NODE=1`) and Docker PHP 8.3 running actual `LEMakeNasDbClient` + `LEMakeApiController`:

```bash
cd LE-SOFT
npm run dev:db:reset
npm run test:make:sync
```

Verified scenario coverage (8 groups / 11 cross-system proofs, synthetic fixtures only):
1. Portal authentication via `portal_authenticate_staff` (valid roles, invalid password `401`, inactive user `401`, expired/anon JWT `401`, NAS outage `503`).
2. Desktop → Portal visibility + unlinked attribute rejection + Desktop duplicate retry (`1` PG row) + salesperson `cost_price` redaction.
3. Salesperson cross-owner isolation (`404`/`403` + Desktop error) and `make_auditor` read-only enforcement (`200` read / `403` writes).
4. Portal → Desktop visibility (`canonical_authority='nas'`) + Portal duplicate retry (`1` PG row) + Desktop `MakeSearchService` visibility.
5. Bidirectional updates & optimistic concurrency (Desktop designer save → stale Portal approve `409` → fresh Portal approve `200` → stale Desktop alter `conflict=true` → Portal stage 1 → Desktop stage 2 → Portal sees `Production On Going`).
6. Non-destructive cancellation consistency & financial integrity (Portal cancel blocks Desktop approve; Desktop Admin cancel of paid order preserves `make_order_payments` and blocks Portal stage advance).
7. Product `2331` quarantine (`403` on Portal) + Desktop Admin override with verified cost snapshot persisted to `make_order_alteration_log`.
8. TrueNAS outage queueing (`503`, `pending_failed_orders=1`) & reconnection recovery (`failed_orders_recovered=1`, `0` duplicates) + Desktop encrypted `DurableOutboxService` replay deduplication.

---

## 7. Controlled Production Deployment & Rollback Runbook (Stage B → Stage C)

> [!CAUTION]
> **CRITICAL LIVE HOSTINGER VERSION DIVERGENCE — NEVER DOWNGRADE!**  
> Verified via read-only Hostinger inspection on `2026-12-13`: live `https://portal.leadingedge.com.bd` (`u844765482`, site ID `31018051`) runs **`le-make-sales-portal` v1.8.21** alongside **`le-portal-core` v1.2.15** and `le-quotation-builder` v1.9.5, whereas the repository tree `wordpress-plugin/le-make-sales-portal/` is based on **v1.8.15**.  
> **Never upload repository v1.8.15 directly over live v1.8.21.** Doing so would downgrade production and break `le-portal-core` integration. Stage C must forward-port the verified TrueNAS-primary + fail-closed auth + concurrency + cancellation hardening onto the live `v1.8.21` / `le-portal-core` `v1.2.15` baseline.

### Stage B — Pre-Deployment Gates (All Required Before Any Live Write)
1. **TrueNAS SSH Inspection & Off-NAS Backup (`BLK-01`):** Authenticate to `truenas_admin@100.88.85.6`, inspect live schema/migrations (`007–009`, `094`, `portal_authenticate_staff`, `authenticator` role, live 72-product MAKE catalog + `2331`), capture a fresh off-NAS `pg_dump` + globals backup, and prove restore into an isolated test PostgreSQL container (`OFF_NAS_RESTORE_VERIFIED=1`).
2. **Cloudflare Zero Trust Service Auth (`BLK-03`):** Add Service Auth policy for `https://storage.lenas.me/health` matching `le_make_cf_client_id` (confirm HTTP `200` with token, `403` without).
3. **Hostinger Backup Verification (`BLK-04`):** Confirm a fresh restorable Hostinger file + DB backup for `portal.leadingedge.com.bd` (`31018051`) before modifying plugin files.

### Stage C — Controlled Cutover Order
1. **TrueNAS First:** Apply approved migrations (`007 -> 008 -> 009`, `094`, `portal_authenticate_staff` if absent), verify `web_anon` returns `401` and `nas_authenticated` RPCs return `200`, and deploy hardened `nas-storage-server.js` + `nas-pull-replication-worker.cjs` (`BLK-10`).
2. **Portal Second (Forward-Port onto Live v1.8.21 + `le-portal-core` v1.2.15):** Deploy the audited forward-port removing Supabase-first writes in `create_order()`, removing Supabase Auth fallback in `authenticate_user_by_login()` / `class-software-identity.php`, removing dead `/auth/v1/user` calls in `get_publish_actor()`, and adding `idempotency_key`, `expected_updated_at`/`409`, `cancel_order`, and `make_auditor` mapping.
3. **Re-Save Encrypted Secrets & Purge Cache:** Re-save encrypted `enc:v1:` Cloudflare & NAS credentials in WP Admin (`Settings -> LE MAKE Portal`), then purge LiteSpeed Cache on `portal.leadingedge.com.bd` only.
4. **Read-Only Live Smoke Verification:** Verify login for each role (`administrator`, `make_designer`, `make_salesperson`, `factory_manager`, `make_auditor`), invalid password `401`, catalog load (`72` products, `2331` `NULL` cost), `GET /system/status`, and zero `exceed_egress_quota` errors in Hostinger logs. Do **not** create fake production orders or alter live stock.

### Rollback Procedure
- **TrueNAS:** Restore the verified off-NAS `pg_dump` backup (`OFF_NAS_RESTORE_VERIFIED=1`) or execute verified `LE-SOFT/database/postgresql/rollback/007_and_008_rollback.sql` and restore PostgREST container env backup.
- **Hostinger Portal:** Restore the pre-deployment plugin directory backup for `portal.leadingedge.com.bd` (`wp-content/plugins/le-make-sales-portal` and `le-portal-core`) and purge LiteSpeed Cache. Never touch `leadingedge.com.bd` or `dev.leadingedge.com.bd`.
