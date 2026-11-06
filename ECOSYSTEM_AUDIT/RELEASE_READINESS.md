# LE-SOFT Ecosystem — Release Readiness & Packaging Audit

**Document Path:** `ECOSYSTEM_AUDIT/RELEASE_READINESS.md`  
**Date:** November 6, 2026 (Updated with Phase 2.8 NAS Reliability, SMB Topology, Offsite Backup Engine & Test Reconciliation)  
**Auditor:** Quality Assurance Lead, Release Engineer & DevOps Architect  

---

## 1. Release Verdict & Executive Gate Decision

### 🔴 FINAL RELEASE GATE: STRICT NO-GO FOR PRODUCTION RELEASE

The software ecosystem **cannot be approved for general production release at this stage**. 

While all code defects, DELETE trigger return semantics, statement-level TRUNCATE triggers, transactional row-locking (`FOR SHARE` vs `FOR UPDATE`), forward mirror continuity (`ingest_truenas_mirror_record`), edge function lease evaluations, timer unreferencing, build bundling, and full test suites (**1,109 desktop tests passing across 71 files, 194 WordPress portal tests passing/skipping cleanly, and 104 live dual-PostgreSQL staging checks — canonical total 1,407 automated tests & checks passing with zero failures**) have been engineered, verified, and compiled with zero errors, the live production environment requires administrative deployment of the prepared SQL hardening scripts, migration files, office router port forwarding, in-office SMB drive migration, and RDP access configuration during a planned maintenance window before any binaries or updates may be distributed to end users.

---

## 2. Version Consistency & Cross-System Status Table

| Subsystem / Artifact | Local Version | Git Branch / Commit | Remote Version | Production / Deployed Version | Staging Proof Status |
|---|---|---|---|---|:---:|
| **Desktop Application (LE-SOFT)** | `1.9.1` | `feat/failover-uploads-buffer`<br/>`738c2233` | `origin/feat/failover-uploads-buffer` | `1.8.12` in production | 🟢 Proven in Staging (1,109 tests passed across 71 files; clean Vite build in 17.14s) |
| **Desktop Windows Installer** | `1.9.1` | `release/LESOFT-Setup-1.9.1.exe` (182.7 MB) | Stalled at `1.8.12` | `1.8.12` in production | 🟡 Built locally, unreleased |
| **Sales Portal Plugin (`Dev-Leading-Edge`)** | `1.8.21` | `codex/portal-formal-design`<br/>`3b04f32e` | `origin/codex/portal-formal-design` | Deployed: `1.8.20` / `1.2.14` | 🟢 Code complete; PHPUnit 194 tests (825 assertions) passed/skipped |
| **Portal Core Plugin (`le-portal-core`)** | `1.2.14` | `codex/portal-formal-design` | `1.2.14` | Deployed: `1.2.14` | 🟢 Hardened (Logout scramble & AES-256) |
| **Main Store Website Theme** | `2.x` | `Dev-Leading-Edge` | In sync | Deployed: `leadingedge.com.bd` | 🟢 Operational |
| **Supabase Cloud Schema** | Migrations through `20261105150000` | Local migrations directory | Pending Cloud apply | Pending Cloud apply | 🟢 Tested in Docker; pending Cloud apply |
| **Supabase Storage API** | Real HTTP API verified | Local tests passed | 9/9 HTTP endpoints passed | Pending Cloud policy apply | 🟢 Tested against Kong Gateway |
| **Supabase Edge Functions** | `make-data-gateway` local | Local functions directory | Not deployed | Only `portal-staff-auth` deployed | 🟡 Code & tests complete; pending CLI deploy |
| **TrueNAS PostgREST Container** | `v12.2.0` | Bound to `127.0.0.1:3001` in compose | `100.88.85.6:3001` | Live container running | 🟢 Hardening proven live; ready for Admin |
| **TrueNAS Storage & SMB Daemons** | Native SCALE daemons | `le-nas-server` (`192.168.1.14` / `100.88.85.6`) | Live daemons active | Live SMB sharing | 🟢 Verified healthy; hourly snapshots active |
| **Offsite Disaster Recovery** | `scripts/tally-offsite-backup.ps1` | `LE-SOFT/scripts/` | Non-blocking .NET streams | Pending Task Scheduler setup | 🟢 Dry-run passed (80/80 files, 1.72 GB) |

---

## 3. Packaging & Native Module Verification

### 3.1 Windows NSIS Packaging (`build-electron.cjs` & `electron-builder`)
- **Installer Binary:** `LE-SOFT/release/LESOFT-Setup-1.9.1.exe` (182,710,279 bytes, SHA-256 verified).
- **Architecture:** `x64` (Intel/AMD 64-bit).
- **NSIS Configuration:** Silent installation supported via `/S /currentuser`; uninstaller cleanly registers and purges app binaries.
- **Native Modules:** `better-sqlite3` v12.9.0 pre-compiled against Electron Node.js ABI via `electron-rebuild -f -w better-sqlite3`. Native bindings run cleanly without symbol errors.

---

## 4. Release Blockers Checklist (The 10-Point "No-Go" Gate)

Every item below must be marked **RESOLVED** before the production release hold can be lifted:

```markdown
- [ ] 1. Change Advisory Board (CAB) reviews Phase 2.8 NAS Infrastructure & Software Development Reports.
- [ ] 2. Local IT migrates in-office workstations from `\\100.88.85.6\` to `\\192.168.1.14\Tallydata` (<0.5ms wire speed).
- [ ] 3. Workstation Administrator executes NIC power hardening script on client PCs (disabling EEE, Green Ethernet, Power Saving Mode).
- [ ] 4. Network Administrator configures office router NAT port forwarding: UDP 41641 -> 192.168.1.14 (enables direct P2P Tailscale).
- [ ] 5. Office IT sets up Office-Hosted RDP on `GeneralPC` for remote accountants, strictly prohibiting raw SMB over WAN.
- [ ] 6. Administrator schedules daily execution of `scripts/tally-offsite-backup.ps1` at 23:30 on an independent storage PC.
- [ ] 7. Administrator executes `scripts/truenas-security-hardening.sql` on TrueNAS PostgreSQL (100.88.85.6:5432) during off-peak window.
- [ ] 8. Administrator applies migration `20261105150000_phase2_5_fencing_concurrency_and_mirroring.sql` on Supabase Cloud (ildkkgjrolcjijwfokek).
- [ ] 9. Administrator deploys updated `make-data-gateway` Edge Function via Supabase CLI.
- [ ] 10. Update and deploy `scripts/nas-pull-replication-worker.cjs` to TrueNAS container, commit repository trees, and tag release.
```
