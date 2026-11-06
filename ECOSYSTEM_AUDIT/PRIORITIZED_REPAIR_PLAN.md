# LE-SOFT Ecosystem — Prioritized Engineering Repair Plan

**Document Path:** `ECOSYSTEM_AUDIT/PRIORITIZED_REPAIR_PLAN.md`  
**Date:** November 6, 2026 (Updated with Phase 2.8 NAS Reliability, SMB Migration, RDP Architecture & Offsite Backup Engine)  
**Status:** Local Engineering Complete & Proven in Dual-Database Staging — Ready for Administrator Execution  

---

## 1. Overview & Priority Definitions

- **P0 (Critical Blocker):** Must be resolved before release. Causes data leakage, irreversible data loss, split-brain divergence, session aborts, or total outage of core functionality.
- **P1 (High Priority):** Major business process breakage, schema drift, or broken failover/replication pathways.
- **P2 (Medium Priority):** Reliability, error handling, performance optimization, and repository alignment.
- **P3 (Low Priority):** Bundle size reduction, technical debt cleanup, and minor UI polishing.

---

## 2. P0 Repairs — Critical Security & Operational Failures

### Task P0-1: Revoke Anonymous Access & Creator-Role Default ACLs on TrueNAS
- **Target Instance:** TrueNAS PostgreSQL (Port 5432 / DB: `lesoft`)
- **Status:** 🟢 **Proven Live in PostgreSQL 16.15 Staging (6/6 Checks Passed)**
- **Administrator Production Step:** Execute `scripts/truenas-security-hardening.sql` on TrueNAS PostgreSQL (`100.88.85.6:5432`), followed by `scripts/test-truenas-full-authorization-matrix.sql`.

### Task P0-2: Eliminate Split-Brain Failover via Two-Sided Symmetrical Fencing
- **Target Instance:** Supabase Cloud & TrueNAS PostgreSQL
- **Status:** 🟢 **Proven Live in Real Multi-Instance Staging (10/10 Tests Passed)**
- **Administrator Production Step:** Apply migration `20261105150000_phase2_5_fencing_concurrency_and_mirroring.sql` to Supabase Cloud and Section 7.5 of `truenas-security-hardening.sql` to TrueNAS PostgreSQL.

### Task P0-3: Cloud Gateway Privileged Role Fencing & Lease Evaluation
- **Target Instance:** Supabase Cloud Edge Functions (`make-data-gateway`)
- **Status:** 🟢 **Proven Live in Staging (31/31 Gateway Tests Passed)**
- **Administrator Production Step:** Deploy Edge Function `make-data-gateway` to Supabase Cloud project `ildkkgjrolcjijwfokek`.

### Task P0-4: Restrict Supabase Storage `make-order-files` Access & Real HTTP API Proof
- **Target Instance:** Supabase Storage (`make-order-files`)
- **Status:** 🟢 **Proven Live via Real HTTP Calls (9/9 Endpoints Passed)**
- **Administrator Production Step:** Apply migration `20261104_secure_storage_policies.sql` to Supabase Cloud.

### Task P0-5: Hardening of Failover Recovery Records & Quarantine
- **Target Instance:** Supabase Cloud & TrueNAS Pull Worker
- **Status:** 🟢 **Proven in Staging (60/60 Tests Passed)**
- **Administrator Production Step:** Deploy updated `nas-pull-replication-worker.cjs` to TrueNAS container.

### Task P0-6: Sequence Privilege for Replication Reconciliation
- **Target Instance:** TrueNAS PostgreSQL
- **Status:** 🟢 **Proven in Staging (Sequence setval and row check passed)**
- **Administrator Production Step:** Included in `truenas-security-hardening.sql`.

### Task P0-7: WordPress Portal Credential Scrambling & Identity Security
- **Target Instance:** `portal.leadingedge.com.bd`
- **Status:** 🟢 **Proven in Staging (PHPUnit SoftwareIdentityTest: 6/6 Passed)**
- **Administrator Production Step:** Deploy updated `le-portal-core` plugin bundle (v1.8.21) to portal server.

### Task P0-8: In-Office SMB Migration (Eliminate WAN DERP Bounce)
- **Target Instance:** In-Office Workstations (`GeneralPC`, `Brand Manager PC`, etc.)
- **Status:** 🟢 **Runbook Authored & Drive Mapping Verified**
- **Action Required:** Local IT staff execute `net use T: \\192.168.1.14\Tallydata /persistent:yes` and `net use Z: \\192.168.1.14\sharedDrive /persistent:yes` on all office PCs, disconnecting the high-latency Tailscale virtual mapping `\\100.88.85.6\`.

### Task P0-9: Remote Tally Architecture Cutover (Office-Hosted RDP)
- **Target Instance:** Remote Accountant Laptops & Workstation `GeneralPC`
- **Status:** 🟢 **Architecture Designed & Approved**
- **Action Required:** Strictly prohibit mounting raw SMB over WAN. Configure Windows Remote Desktop (RDP) on `GeneralPC` accessible over Tailscale. Remote users access Tally via RDP, keeping ISAM file locking local (<0.5ms).

### Task P0-10: Workstation NIC Power Throttling Hardening
- **Target Instance:** Client Network Adapters (Realtek GbE / Intel GbE)
- **Status:** 🟢 **Script Authored with Zero-Risk Rollback**
- **Action Required:** Execute PowerShell script with Administrator privileges on client workstations to disable Energy-Efficient Ethernet (IEEE 802.3az), Green Ethernet, and Power Saving Mode, preventing transceiver sleep drop-outs.

### Task P0-11: Office Router Port Forwarding (UDP 41641)
- **Target Instance:** Office Gateway Router (`192.168.1.1`)
- **Status:** 🟢 **Runbook Authored**
- **Action Required:** Configure router NAT forwarding rule: UDP port 41641 -> `192.168.1.14:41641`. Enables direct P2P WireGuard connections and bypasses DERP relays.

### Task P0-12: Independent Automated Offsite Disaster Recovery
- **Target Instance:** TrueNAS SMB Datasets (`Tallydata`, `tallyData01`)
- **Status:** 🟢 **Implemented, Verified & Dry-Run Tested (80/80 files, 1.72 GB)**
- **Action Required:** Schedule Windows Task Scheduler job executing `scripts/tally-offsite-backup.ps1` daily at 23:30 to mirror datasets to independent physical storage with SHA-256 manifests and 30-day retention.

---

## 3. P1 Repairs — High-Priority Software Hardening

### Task P1-1: Background Interval Timer Hardening
- **Target Files:** `LE-SOFT/electron/services/make/NASConnectionManager.ts`, `DurableOutboxService.ts`
- **Status:** 🟢 **Completed & Verified**
- **Description:** Added `.unref()` to `heartbeatTimer`, `reconnectTimer`, and `drainTimer` so background processes do not block application teardown or hang Vitest test runners.

### Task P1-2: Parallel Test Worker Filesystem Isolation
- **Target Files:** `LE-SOFT/tests/make/image-loading.test.ts`
- **Status:** 🟢 **Completed & Verified**
- **Description:** Isolated mock userdata path to `temp_userdata_image_loading`, eliminating file collisions with `failover-edge-cases.test.ts`. 18/18 tests pass deterministically.

### Task P1-3: MAKE Customer Ledger Suite & Utilities
- **Target Files:** `LE-SOFT/src/pages/Make/MakeCustomerLedger.tsx`, `tests/make/customer-ledger.test.ts`
- **Status:** 🟢 **Completed & Verified**
- **Description:** Exported `groupOrdersByCustomer`, `filterLedgerCustomers`, and `formatMoney`. Comprehensive test suite (13/13 passing) verifies customer balance calculations and role-based financial privacy.

---

## 4. Production Release Execution Roadmap

```
Phase 1: IT Network Configuration (Office Router & Workstation SMB Migration)
Phase 2: Scheduled Maintenance Window (Database Hardening & Migrations)
Phase 3: Service Deployment (Edge Function, Replication Worker, Portal Plugin)
Phase 4: Remote RDP & Offsite Backup Task Automation
Phase 5: Final Production Smoke Test & Formal Release Sign-Off
```
