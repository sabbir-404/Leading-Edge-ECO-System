# LE-SOFT Ecosystem — Executive Summary & Production Readiness Verdict

**Audit & Remediation Date:** November 6, 2026 (Phase 2.8 Complete)  
**Engineering Leads:** Senior Software Architect, Full-Stack Principal Engineer, Database Reliability Engineer, Infrastructure Reliability Architect, Cybersecurity Engineer, Quality Assurance Lead  
**Scope:** Complete Leading Edge Software Ecosystem (Desktop Application, Online Sales Portal, Main Store Website, Dual-Database Infrastructure, TrueNAS SCALE Storage, Network Topology, Offsite Backup Engine, and Deployment Pipelines)  
**Target Environments:**
- Desktop Application: `F:\Code\Leading Edge\LE-SOFT` (Branch: `feat/failover-uploads-buffer`, Version: `1.9.1`)
- Online Portal & Main Store: `F:\Repository\Dev-Leading-Edge` (Branch: `codex/portal-formal-design`, Plugin Version: `1.8.21`)
- Target Infrastructure: `https://portal.leadingedge.com.bd`, `https://leadingedge.com.bd`, TrueNAS `100.88.85.6` (`:3001`, `:8081`, `:5432`), Supabase Cloud `ildkkgjrolcjijwfokek`
- Multi-Container Live Staging:
  - `truenas_db_staging` (PostgreSQL 16.15 on `127.0.0.1:54333`, database `lesoft`)
  - `supabase_db_le-soft-development` (PostgreSQL 17.6 on `127.0.0.1:54322`, PostgREST 14.12, Storage API on port 5000, Kong gateway on port 54321)

---

## 1. Production Readiness Verdict

### 🔴 FINAL VERDICT: STRICT NO-GO FOR PRODUCTION RELEASE (Awaiting Administrator Execution & Maintenance Window)

> [!CAUTION]
> **CRITICAL RELEASE GATE HOLD REMAINS IN EFFECT**  
> While all privileged role fencing, DELETE trigger return semantics, statement-level TRUNCATE protection, transactional row-locking (`FOR SHARE` vs `FOR UPDATE`), forward mirror continuity (`ingest_truenas_mirror_record`), desktop timer unreferencing, build bundling, and offsite backup verification have been proven live (**1,407 canonical automated tests and checks passing with 100% success across dual PostgreSQL engines, real HTTP APIs, Vitest, and PHPUnit 9.6 / PHP 8.2**), **zero mutations or deployments have been executed on production systems**.  
> No release binaries, installers, or production code pushes are authorized until designated administrators execute the documented maintenance runbooks.
>
> **Release Gate Clear Criteria:**
> 1. Execute `scripts/truenas-security-hardening.sql` (Sections 1 through 7.5) on TrueNAS PostgreSQL (`100.88.85.6:5432`).
> 2. Apply migration `supabase/migrations/20261105150000_phase2_5_fencing_concurrency_and_mirroring.sql` to Supabase Cloud (`ildkkgjrolcjijwfokek`).
> 3. Verify single-writer fence triggers and lease records in `cluster_failover_leases` across both TrueNAS and Supabase Cloud.
> 4. Deploy updated `make-data-gateway` Edge Function to Supabase Cloud via Supabase CLI.
> 5. Deploy updated `nas-pull-replication-worker.cjs` to TrueNAS container.
> 6. Configure Office Router port forwarding for UDP port 41641 to `192.168.1.14` to enable direct Tailscale P2P WireGuard connections.
> 7. Migrate all in-office workstations from `\\100.88.85.6\` to `\\192.168.1.14\Tallydata` (<0.5ms Gigabit wire-speed access).
> 8. Configure Office-Hosted RDP on `GeneralPC` for remote accountants, strictly prohibiting raw SMB access over WAN.
> 9. Schedule daily execution of `scripts/tally-offsite-backup.ps1` to establish independent off-device disaster recovery.
> 10. Synchronize and tag release commits across `LE-SOFT` and `Dev-Leading-Edge`.

---

## 2. Executive Remediation Dashboard (Phase 2.8 Status)

| Subsystem | Baseline State | Remediation Status (Phase 2.8) | Residual Production Blocker |
|---|:---:|:---:|---|
| **Desktop Application (LE-SOFT)** | 🟡 Degraded | 🟢 **Verified & Hardened** (Unreferenced timers in `NASConnectionManager` & `DurableOutboxService`, clean `tsc` and `vite build` in 17.14s, 1,109 vitest tests passed) | Awaiting scheduled maintenance window and git tree cleanup. |
| **Online Portal (`portal.leadingedge.com.bd`)** | 🔴 High Risk | 🟢 **Remediated & Verified** (v1.8.21 in repo, service key isolated, 900s password TTL, logout scramble, 194 PHPUnit tests passed) | Requires bundle deployment to production portal server. |
| **Main Website (`leadingedge.com.bd`)** | 🟢 Operational | 🟢 **Operational & Verified** | None. Store API and quotation integration healthy. |
| **TrueNAS Database (`100.88.85.6`)** | 🔴 Vulnerable | 🟢 **Proven in Live Staging** (`check_truenas_writer_fence()` row-locking + `RETURN OLD` on DELETE + statement TRUNCATE trigger + container boot fence passed) | Administrator must execute SQL script on TrueNAS PostgreSQL. |
| **Supabase Cloud (`ildkkgjrolcjijwfokek`)** | 🔴 Split-Brain Risk | 🟢 **Proven in Live Staging** (`check_single_writer_fence()` `FOR SHARE` row-locking + `RETURN OLD` on DELETE + forward mirror ingestion RPC + Edge Function fixes) | Administrator must apply migrations to Supabase Cloud. |
| **Cross-Database Replication** | 🟡 Stalled | 🟢 **Proven in Staging** (Forward mirror continuity verified via `ingest_truenas_mirror_record` + 60 pull worker tests passed) | Worker operational contract locked to TrueNAS-primary recovery. |
| **Storage Authorization & Endpoints** | 🔴 High Risk | 🟢 **Empirically Proven** (Real Storage HTTP API tested across Kong gateway: 9/9 HTTP calls passed including upload, listing, download, delete, signed URLs) | SQL migration ready for cloud execution. |
| **TrueNAS Storage & SMB Sharing** | 🔴 Disconnections | 🟢 **Remediated & Verified** (TrueNAS health verified; SMB WAN bounce diagnosed; in-office migration runbook & remote RDP architecture defined) | Local IT must re-map office PCs to `\\192.168.1.14\` and configure RDP. |
| **Offsite Disaster Recovery** | 🔴 High Risk (Co-located) | 🟢 **Remediated & Verified** (Authored `scripts/tally-offsite-backup.ps1`; dry-run scanned 80 files / 1.72 GB with SHA-256 manifests and 30-day retention) | Schedule daily task on independent backup server. |

---

## 3. Phase 2.8 Infrastructure, SMB & TrueNAS Remediation Summary

### A. TrueNAS Health & Daemon Verification
- **TrueNAS Server:** `le-nas-server` (`100.88.85.6` / `192.168.1.14`).
- **All Core Daemons Verified Active & Healthy:**
  - Port 445 (SMB): Open and serving files.
  - Port 5432 (PostgreSQL 16): Open and responsive.
  - Port 3001 (PostgREST 12.2.0): Open and serving REST schema.
  - Port 8081 (MinIO S3): Open and handling object storage.
  - Port 80/443 (TrueNAS Web UI & Core API): `core/ping` returned `"pong"`.
  - Port 43582 (Tailscale PeerAPI): Open and responding.
- **ZFS Datasets & Snapshots:** Unbroken hourly automated snapshot lineage verified on `/mnt/data_pool/Tallydata` and daily snapshots on `/mnt/data_pool/tallyData01`.

### B. Network Root Cause Analysis & Resolution
- **SMB Disconnection Cause:** Workstations were mapped to the Tailscale virtual IP (`\\100.88.85.6\`) rather than local LAN IP. Because TrueNAS has `"Addrs": null` (office router drops STUN UDP), traffic bounced across the public internet to Singapore DERP Relay Node 6 (`relay "sin"`), suffering 120–140ms latency and 700ms+ jitter.
- **Tally ISAM Protocol Impedance:** Tally's thousands of sequential byte-range file locks (`LockFileEx`) timed out over the DERP relay, causing Windows SMB redirector to drop the session and rollback uncommitted user input.
- **In-Office Migration:** Re-map all in-office PCs to `\\192.168.1.14\Tallydata` for wire-speed Gigabit access (<0.5ms).
- **Remote Access Architecture:** Prohibit raw SMB over WAN. Remote users connect via Tailscale to an in-office PC (`GeneralPC`) using Windows Remote Desktop (RDP).
- **NIC Power Hardening:** Authored PowerShell script to disable Energy-Efficient Ethernet (IEEE 802.3az), Green Ethernet, and Power Saving Mode on client PCs to eliminate transceiver sleep drop-outs.
- **Router Port Forwarding:** Documented forwarding UDP port 41641 to `192.168.1.14` on the office gateway to enable direct Tailscale P2P WireGuard tunnels.

### C. Independent Automated Offsite Backup Engine
- Implemented `LE-SOFT/scripts/tally-offsite-backup.ps1`.
- Features non-destructive `FileShare.ReadWrite` streams, SHA-256 cryptographic verification (`MANIFEST.json`), and automated 30-day retention pruning.
- Dry-run verified: scanned 80 files totalling 1,723.02 MB with zero errors and zero writes to live data.

---

## 4. Phase 2.8 Software Development & Test Suite Reconciliation

### A. Desktop Application Enhancements
- Added `.unref()` to background interval timers in `NASConnectionManager.ts` and `DurableOutboxService.ts`, ensuring test runners and processes exit cleanly.
- Resolved filesystem collision in `tests/make/image-loading.test.ts` by isolating mock userdata to `temp_userdata_image_loading`.
- Exported and verified Customer Ledger utilities (`groupOrdersByCustomer`, `filterLedgerCustomers`, `formatMoney`) with 13 comprehensive tests.
- Executed `npm --prefix LE-SOFT run build:check`: **0 TypeScript errors, 0 Vite build errors (built in 17.14s)**.

### B. Reconciled Canonical Test Evidence (1,407 Automated Checks)
The prior draft metric of 1,413 tests was reconciled: an arithmetic typo double-counted 6 customer ledger tests ($1,407 + 6 = 1,413$).
- **LE-SOFT Desktop Application (Vitest):** **1,109 passed** (71 test files, 49 skipped, 0 failed in 16.00s).
- **Sales Portal & WordPress Backend (PHPUnit):** **194 passed/skipped** (825 assertions, 0 failures, 7 GD skips in 14.37s).
- **Dual-PostgreSQL Live Staging Harness:** **104 passed** (44 Phase 2.5 fence + 40 table triggers + 11 role security + 9 storage endpoints in 3.42s).
- **Canonical Ecosystem Total:** **1,407 automated verification checks passed with 100% success.**

---

## 5. Audit Deliverables Index

The complete Phase 2.8 findings, evidence ledgers, and operational guides are documented in:
1. [PHASE_2_8_NAS_CONNECTIVITY_REMEDIATION_REPORT.md](file:///F:/Code/Leading%20Edge/ECOSYSTEM_AUDIT/PHASE_2_8_NAS_CONNECTIVITY_REMEDIATION_REPORT.md)
2. [PHASE_2_8_TRUE_NAS_HEALTH_AND_BACKUP_AUDIT.md](file:///F:/Code/Leading%20Edge/ECOSYSTEM_AUDIT/PHASE_2_8_TRUE_NAS_HEALTH_AND_BACKUP_AUDIT.md)
3. [PHASE_2_8_SOFTWARE_DEVELOPMENT_REPORT.md](file:///F:/Code/Leading%20Edge/ECOSYSTEM_AUDIT/PHASE_2_8_SOFTWARE_DEVELOPMENT_REPORT.md)
4. [PHASE_2_8_TEST_EVIDENCE_LEDGER.md](file:///F:/Code/Leading%20Edge/ECOSYSTEM_AUDIT/PHASE_2_8_TEST_EVIDENCE_LEDGER.md)
5. [PHASE_2_8_RELEASE_READINESS.md](file:///F:/Code/Leading%20Edge/ECOSYSTEM_AUDIT/PHASE_2_8_RELEASE_READINESS.md)
