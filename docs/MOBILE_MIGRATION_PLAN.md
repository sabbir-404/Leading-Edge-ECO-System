# Mobile Applications — Backend Audit & TrueNAS/PostgREST Migration Plan

> **Scope:** `LE-SOFT/mobile-staff` (Expo SDK 54 / RN 0.81.5) and `LE-SOFT/mobile-customer` (Expo SDK 55 / RN 0.83.2)  
> **Status:** Both apps compile cleanly (`npx tsc --noEmit` exits 0) and bundle cleanly via Metro (`expo export --platform android`), but **neither app has completed migration from legacy Supabase Cloud to TrueNAS PostgreSQL / PostgREST**. Production backend contracts were intentionally left unchanged pending server-side mobile API / RPC readiness.

---

## 1. Current Backend Dependency Inventory (Verified Against Source)

### 1.1 `LE-SOFT/mobile-staff`
- **Client bootstrap:** `LE-SOFT/mobile-staff/src/lib/supabase.ts` uses `@supabase/supabase-js` with `AsyncStorage` and `EXPO_PUBLIC` / `Constants.expoConfig.extra` (`SUPABASE_URL`, `SUPABASE_ANON_KEY`).
- **Authentication:** Calls `supabase.auth.signInWithPassword`, `supabase.auth.getUser`, `supabase.auth.updateUser`, `supabase.auth.signOut`, and resolves ERP operator rows via `public.users.auth_id`.
- **Direct table access incompatible with TrueNAS migrations `007–009`:**
  - `users`: Issues `.select('*')`, `.eq('auth_id', ...)`, and direct `.update({ is_active })` (blocked by migration `007` column-level `SELECT` restrictions and migration `008` RPC-only user mutations).
  - `active_sessions`: Queries and deletes rows directly (TrueNAS uses `le_portal_private.erp_operator_sessions` + `erp_get_device_sessions` / `erp_kick_user_session`).
  - `bills` / `bill_items` / `bill_shipping` / `products`: `BillingScreen.tsx` and `AlterBillScreen.tsx` perform non-atomic multi-step client-side `DELETE` + `INSERT` and direct `products.update({ quantity })` instead of atomic server-side RPCs (`apply_inventory_decrement` / transactional billing RPC). Also writes to `bill_audit_logs` rather than `bill_audit`.
  - `quotations`, `quotation_items`, `ledgers`, `vouchers`, `voucher_entries`, `billing_customers`, `hrm_employees`, `hrm_attendance`, `hrm_leaves`, `hrm_payroll`, `make_orders`, `notifications`, `internal_messages`: Direct PostgREST table CRUD assuming Supabase JWT + RLS.
- **Realtime:** `ChatRoomScreen.tsx` subscribes to `supabase.channel('internal_messages:...')` (Supabase Realtime WebSocket — not provided natively by standalone PostgREST).
- **Field encryption:** `src/lib/encryption.ts` reads `ENCRYPTION_KEY_BASE` from `app.json > extra` (with a dev fallback string) and decrypts/encrypts fields client-side using `asmcrypto.js` + `crypto-js`.

### 1.2 `LE-SOFT/mobile-customer`
- **Client bootstrap:** `LE-SOFT/mobile-customer/src/lib/supabase.ts` uses `@supabase/supabase-js` with `AsyncStorage` and `EXPO_PUBLIC_SUPABASE_URL` / `EXPO_PUBLIC_SUPABASE_ANON_KEY`.
- **Authentication:** `src/screens/AuthScreen.tsx` uses `supabase.auth.signUp` and `supabase.auth.signInWithPassword`; `App.tsx` tracks `Session | null` via `supabase.auth.getSession` and `supabase.auth.onAuthStateChange`.
- **Storefront data:** `src/screens/StorefrontScreen.tsx` currently displays placeholder storefront cards and calls `supabase.auth.getUser()` / `supabase.auth.signOut()` only (no ERP tables queried yet).

---

## 2. Target Architecture & Security Boundaries

Per the Leading Edge production architecture:
1. **TrueNAS PostgreSQL** is the authoritative ERP database (exposed only to authenticated services, never directly to mobile browsers/apps without an authenticated API boundary).
2. **Hostinger MySQL / WordPress** remains authoritative for public customer-facing content/storefront data, communicating with TrueNAS only over authenticated APIs.
3. **No mobile client** may ever ship a PostgreSQL `service_role` key, a long-lived shared `nas_authenticated` workstation JWT, or plaintext production database credentials.
4. **Cloudflare Zero Trust / Edge API gateway** must terminate external mobile TLS traffic and issue per-user short-lived operator/customer tokens.

---

## 3. Staged Migration Plan

### Stage 1 — Staff Authentication & Session API (Prerequisite for `mobile-staff`)
1. Expose an authenticated HTTPS API gateway (reverse proxy / edge worker / thin Node API) in front of TrueNAS PostgREST that:
   - Accepts staff login (`username`, `password`, `device_id`, `device_type: 'Mobile'`).
   - Calls TrueNAS `public.erp_authenticate_operator(...)` server-side using a server-held `nas_authenticated` credential (never embedded in the APK/IPA).
   - Returns a per-session short-lived JWT / opaque operator token stored in `expo-secure-store` (replacing plain `AsyncStorage` for auth tokens).
2. Replace all `supabase.auth.getUser()` + `.eq('auth_id', ...)` lookups in `mobile-staff` with the operator profile returned by `erp_validate_operator_session`.
3. Replace direct `users` and `active_sessions` mutations in `UsersScreen.tsx` and `SettingsScreen.tsx` with migration `008` RPCs (`erp_update_user`, `erp_change_own_password`, `erp_get_device_sessions`, `erp_kick_user_session`).

### Stage 2 — Transactional Billing, Inventory & ERP Parity (`mobile-staff`)
1. Replace `BillingScreen.tsx` / `AlterBillScreen.tsx` direct `products.update({ quantity })` and non-atomic `bill_items` delete-then-insert flows with atomic PostgreSQL RPCs (reusing `apply_inventory_decrement` and a transactional billing/alteration RPC) + idempotency keys (`client_request_id`).
2. Align `bill_audit_logs` table reference in `AlterBillScreen.tsx` with the canonical `bill_audit` table.
3. Replace `supabase.from('users').select('*')` in `ChatListScreen.tsx`, `ChatRoomScreen.tsx`, `SettingsScreen.tsx`, and `DashboardScreen.tsx` with explicit safe column lists matching migration `007` (`id,username,full_name,role,group_id,email,phone,is_active,created_at`).
4. Replace `supabase.channel(...)` in `ChatRoomScreen.tsx` with either authenticated Server-Sent Events (SSE) / WebSocket relay backed by PostgreSQL `LISTEN/NOTIFY` or bounded polling via migration `009`'s chat RPCs (`erp_get_chat_messages`, `erp_send_chat_message`, `erp_mark_chat_read`).
5. Move `ENCRYPTION_KEY_BASE` delivery out of static `app.json > extra` into authenticated runtime key provisioning or server-side encryption/decryption at the mobile API boundary.

### Stage 3 — Customer App Backend Contract (`mobile-customer`)
1. Decide whether customer accounts live in **Hostinger WordPress / WooCommerce** (aligned with the public website) or a dedicated customer auth service fronting TrueNAS.
2. Replace `supabase.auth.signUp` / `signInWithPassword` in `mobile-customer/src/screens/AuthScreen.tsx` with the chosen customer REST API + `expo-secure-store`.
3. Wire `StorefrontScreen.tsx`, `Cart`, `Orders`, and `Profile` tabs to authenticated public catalog and customer order endpoints (never exposing internal ERP cost prices, supplier data, or staff tables).

### Stage 4 — Verification Gate Before Cutover
- Add automated integration tests against the local Docker PostgREST profile (`LE-SOFT/docker-compose.dev.yml`) and the mobile API gateway covering:
  - Staff login, session expiry, revocation, and forced kick (`erp_kick_user_session`).
  - Role/permission enforcement (non-admin blocked from user management and bill deletion).
  - Atomic stock decrement under concurrent mobile + desktop POS checkout.
- Verify Android/iOS builds (`npx tsc --noEmit`, `npx expo export --platform android`, and native EAS/Gradle build) with zero Supabase Cloud environment variables configured.
