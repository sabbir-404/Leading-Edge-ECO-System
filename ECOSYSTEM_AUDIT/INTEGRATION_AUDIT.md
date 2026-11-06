# LE-SOFT Ecosystem — Integration Audit

**Document Path:** `ECOSYSTEM_AUDIT/INTEGRATION_AUDIT.md`  
**Date:** November 6, 2026 (Updated with Phase 2.5 Mirror Continuity, Phase 2.8 NAS Reliability, SMB Architecture & Offsite Backup Engine)  
**Focus:** Inter-System Communication, Identity Synchronization, Cross-Database Reconciliations, SMB File Sharing, and Disaster Recovery.  

---

## 1. Desktop-to-Supabase Cloud Integration

### 1.1 Authentication & Session Management
- **Implementation:** `LE-SOFT/electron/supabase.ts` and `LE-SOFT/src/pages/Auth/Login.tsx`.
- **Identity Provider:** Supabase GoTrue Auth on project `ildkkgjrolcjijwfokek`.
- **Session Persistence:** Electron stores the refresh token securely in encrypted local storage (`credentials.ts`) using Windows DPAPI / macOS Keychain via Electron's `safeStorage` API.
- **Account Linking:** Cloud identity authority links to `public.users.auth_id`. Handlers in `authenticated-profile-resolver.ts` resolve staff records by `auth_id`, username, or email, strictly omitting sensitive fields.

### 1.2 Two-Sided Single-Writer Fencing & Cloud Gateway Hardening
- **Implementation:** 
  - Edge Function: `LE-SOFT/supabase/functions/make-data-gateway/index.ts` & `_shared/make-authorization.ts`.
  - Database Trigger: Migration `supabase/migrations/20261105150000_phase2_5_fencing_concurrency_and_mirroring.sql`.
- **Edge Gateway Gatekeeper:** Prior to mutating state, the gateway calls `evaluateFailoverLease(leaseData, clientEpoch)`. If `active_primary != 'supabase'`, the lease is expired, or the client epoch lags the cluster epoch, the mutation is immediately rejected with HTTP 409 (`GATEWAY_FENCED`, `LEASE_EXPIRED`, or `STALE_EPOCH`).
- **Database Trigger Fencing:** Universal trigger `trg_fence_mutations` executes `check_single_writer_fence()` across all 40 Make relations. The blanket `service_role` bypass was eliminated; only `nas_replicator` or maintenance override bypasses. All client and gateway writes are rejected with SQL error `55000: FENCED_WRITE_ERROR` while TrueNAS is primary.
- **Forward Mirror Continuity:** The SECURITY DEFINER RPC `public.ingest_truenas_mirror_record(...)` allows TrueNAS to push continuous mirror records to Supabase Cloud without tripping the single-writer fence.
- **Client Partition Handling:** In `DatabaseFailoverEngine.ts`, when TrueNAS is unreachable from a workstation, the workstation checks `cluster_failover_leases`. Because TrueNAS is primary, the workstation buffers writes in local SQLite WAL outbox (`DurableOutboxService.ts`). Zero uncoordinated writes are sent to Supabase.

### 1.3 Cloud Storage, Access Policies & Real HTTP API Proof
- **Buckets:** `make-order-files` (private, used by desktop) and `make-portal-files` (private, used by portal).
- **Service:** `DurableUploadService.ts` handles chunked uploading, SHA-256 hashing, and quota reservations.
- **Quota Enforcer:** `SupabaseQuotaManager.ts` enforces a 2.2GB storage buffer ceiling against the 3GB project limit.
- **Empirical HTTP Proof:** Executed `node scripts/test-storage-http-api.cjs` against live Kong Gateway (`http://127.0.0.1:54321/storage/v1`): 9/9 HTTP tests passed.

---

## 2. Desktop-to-TrueNAS Integration

### 2.1 Multi-Tier Connection Resolution & Event Loop Hardening
- **Implementation:** `LE-SOFT/electron/services/DatabaseFailoverEngine.ts` and `NASConnectionManager.ts`.
- **Resolution Tiers:**
  1. `nas_local`: Direct LAN IP (`http://192.168.1.14:3001`) — ultra-low latency (<1ms).
  2. `nas_tunnel`: Tailscale Mesh IP (`http://100.88.85.6:3001`) — secure peer-to-peer WAN (~25–120ms).
  3. `nas_public`: Cloudflare Tunnel (`https://db.lenas.me`) — public SSL fallback (~100–300ms).
- **Timer Hardening (Phase 2.8):** Added `.unref()` to `this.heartbeatTimer` and `this.reconnectTimer` in `NASConnectionManager.ts` and `this.drainTimer` in `DurableOutboxService.ts`. This guarantees that background workers and health monitors do not hold the Node.js event loop open during application teardown or test execution.

### 2.2 TrueNAS PostgREST Authentication, Writer Fence & Privilege Boundaries
- **Container Config:** `docker-compose-truenas.yml` runs `postgrest/postgrest:v12.2.0`.
- **PGRST_DB_ANON_ROLE:** `web_anon`.
- **PGRST_JWT_SECRET:** Symmetric secret verified against desktop `NAS_JWT_TOKEN`.
- **TrueNAS Writer Fence (`check_truenas_writer_fence()`):** Active on all 40 Make relations on TrueNAS. During recovery (`RECOVERY_FENCED` and `RECOVERY_DRAINING`), ordinary client writes are rejected with SQL error `55000: FENCED_WRITE_ERROR`. Only `nas_replicator` can apply records during recovery drain.
- **Replication Permissions:** `nas_replicator` has `NOBYPASSRLS`, universal RLS access to child tables, and `UPDATE` on sequences to execute `setval()` safely during natural key ID reconciliation.

---

## 3. SMB Storage, Tally Accounting & Offsite Backup Integration

### 3.1 SMB Storage Topology & Routing
- **Shares:** `Tallydata`, `tallyData01`, `sharedDrive`.
- **In-Office Workstations:** Routed directly to `\\192.168.1.14\` across Gigabit switching (<0.5ms round-trip).
- **Remote Workstations:** Access to Tally is mediated by Office-Hosted Windows Remote Desktop (RDP) on `GeneralPC` over Tailscale. Raw SMB mounting over WAN relays is prohibited.

### 3.2 Automated Offsite Backup Pipeline
- **Script:** `LE-SOFT/scripts/tally-offsite-backup.ps1`.
- **Protocol:** Non-blocking `.NET FileShare.ReadWrite` streams.
- **Destination:** Secondary independent drive (`F:\Tally_Offsite_Backup`).
- **Cryptographic Audit:** Computes SHA-256 hashes and outputs `MANIFEST.json`.
- **Retention:** Enforces 30-day automated rolling window.
- **Verification:** Dry-run verified (80 files, 1.72 GB scanned, 0 errors, 0 writes).

---

## 4. Multi-Instance Staging Integration Suite Proof

Executed live staging verification against dual Docker PostgreSQL instances (`truenas_db_staging` on 54333, `supabase_db_le-soft-development` on 54322):
- `test-phase2_5-comprehensive.cjs`: 44/44 passed
- `audit-tables-catalogs.cjs`: 40/40 passed
- `audit-roles.cjs`: 11/11 passed
- `test-storage-http-api.cjs`: 9/9 passed
- **Total Staging Checks:** **104 Passed / 0 Failed.**
