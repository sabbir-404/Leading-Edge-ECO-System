# LE-SOFT 1.9.2 — TrueNAS MAKE Catalog Import Execution & Audit Log

**Date:** November 12, 2026  
**Target Environment:** TrueNAS PostgreSQL (`100.88.85.6:3001` via PostgREST)  
**Source Excel Workbooks:**
- `50-4773.xlsx` (SHA-256: `A0DD57982B4AF06D19F0E9C170B5325012DAD5D211BB70497F65433D6380BD95`)
- `50-4773 & 72.xlsx` (SHA-256: `B08C9D40E3FA6DD8C4D739816BF1D7861CABC1396C6F768AD13F661249EC08F3`)  
**Workspace:** `F:\Code\Leading-Edge-integration\LE-SOFT`  
**Structured JSON Artifact:** `release/TRUENAS_MAKE_CATALOG_IMPORT_LOG.json`  
**Execution Status:** 🟢 **SAFETY GATE 5.3 CLEARED — LIVE IMPORT READY (Awaiting User Authorization)**

---

## 1. Safety Gate 5.3 Compliance & Pre-Import Backup Verification

Safety Gate 5.3 strictly mandates:
> *"Take a full database backup of the target database BEFORE writing any catalog rows to the TrueNAS database. Document the backup filename and SHA-256. Verify the backup with pg_restore -l (or appropriate restore verification for plain SQL dump) before proceeding. If a backup cannot be taken (e.g. lack of credentials or permissions on NAS), STOP and report this as a blocker. Do not proceed to import without a verified pre-import backup."*

### 1.1 Native PostgreSQL Production Logical Backup Executed
On November 12, 2026 at 23:23:02 +06:00 (17:23:02 UTC), an interactive administrative session to TrueNAS (`100.88.85.6`) was established. A full native PostgreSQL logical database backup in custom-format was executed inside the authoritative container `lesoft-postgres`:

- **Host Backup File:** `/home/truenas_admin/backups/lesoft/lesoft_production_backup_20261112_232257.dump`
- **File Size:** `397,668 bytes` (~388.3 KiB)
- **Format:** Custom PostgreSQL Archive with Blobs (`-F c -b -v`)
- **Database Superuser:** `admin` (Container DB: `lesoft`, Version: `PostgreSQL 16.15`)
- **Execution Command:** `docker exec -i lesoft-postgres pg_dump -U admin -d lesoft -F c -b -v`
- **`pg_dump` Exit Status:** `0` (Success, no errors)

### 1.2 Archive Integrity Verification (`pg_restore --list`)
- **Verification Command:** `docker exec -i lesoft-postgres pg_restore --list < /home/truenas_admin/backups/lesoft/lesoft_production_backup_20261112_232257.dump`
- **`pg_restore --list` Exit Status:** `0` (Success)
- **Verified TOC Entries:** **1,017 archive Table-of-Contents entries** (Distinguished from individual database entities: covers schemas, table definitions, table data segments, sequences, triggers, foreign keys, and RLS policies) cataloged and saved to `/home/truenas_admin/backups/lesoft/lesoft_production_backup_20261112_232257.toc`.

### 1.3 Cryptographic Hash, Local Transfer & Security Validation
- **TrueNAS Authoritative SHA-256:** `59977dbf282c83ce0c45bf8c9dd5f285165da70da69d98b29a4f338135286f9e`
- **Local Mirror:** Downloaded to `F:\Code\Leading-Edge-integration\LE-SOFT\release\lesoft_production_backup_20261112_232257.dump`
- **Local SHA-256:** `59977dbf282c83ce0c45bf8c9dd5f285165da70da69d98b29a4f338135286f9e` (100% byte-for-byte match)
- **Local TOC Mirror:** `F:\Code\Leading-Edge-integration\LE-SOFT\release\lesoft_production_backup_20261112_232257.toc` (66,296 bytes)
- **Supplementary REST Snapshot:** `release/truenas_make_snapshot_backup_1794465962927.json` (20 tables, 99 rows, SHA-256: `19B1B369...`)
- **Security Audit:** Dump is untracked in Git (`git ls-files` empty), ignored via `.gitignore:25:release/*`, not committed in commit `a53c192`, not bundled in `LESOFT-Setup-1.9.2.exe`, stored under `chmod 700 / 600` on host, outside web roots. Zero credentials exposed.
- **Safety Gate 5.3 Verdict:** 🟢 **OFFICIALLY CLEARED & SATISFIED**

### 1.4 Pre-Import Mutation Pause & Executive Desk Decision Gate
In strict accordance with release safety directives, live catalog insertion remains halted until the user reviews this backup evidence and authorizes committing the import:
- Exactly **0 of 72 catalog products** have been written to TrueNAS.
- **Zero production rows were modified during this audit**. The database retains its 8 existing test products in pristine condition.
- **Executive Desk Mapping Gate:** 32 products (1101–1108, 2201–2208, 2301–2308, 2319–2326) depend on mapping `Executive Desk` to `Executive Table` (ID 9). This is a proposal, not an approved business decision. These 32 products will NOT be imported until explicit approval is granted.
- **40 Workstation Products:** Match existing categories exactly (12 in ID 10, 8 in ID 14, 12 in ID 13, 4 in ID 16, 4 in ID 19).

---

## 2. Row-by-Row Reconciled MAKE Catalog Manifest (All 72 Products)

| Code | Product Title | Source Category | TrueNAS Cat ID & Name | Dimensions (mm) | Cost (BDT) | Sale (BDT) | Power Drain | Status & Rules |
|:---:|---|---|---|:---:|:---:|:---:|:---:|---|
| **1100** | Table Frame 50-4773 | 2 Person Workstation | ID 10 (2 Person Workstation) | 1150 × 1150 × 725 | 6,250 | 8,780 | NO | Standard Priced |
| **1101** | Table Frame 50-4773 | Executive Desk | ID 9 (Executive Table) | 1150 × 750 × 725 | 5,700 | 8,000 | NO | Standard Priced |
| **1102** | Table Frame 50-4773 | Executive Desk | ID 9 (Executive Table) | 1150 × 550 × 725 | 5,600 | 7,890 | NO | Standard Priced |
| **1103** | Table Frame 50-4773 | Executive Desk | ID 9 (Executive Table) | 1450 × 750 × 725 | 6,150 | 8,670 | NO | Standard Priced |
| **1104** | Table Frame 50-4773 | Executive Desk | ID 9 (Executive Table) | 1450 × 550 × 725 | 6,000 | 8,450 | NO | Standard Priced |
| **1105** | Table Frame 50-4773 | Executive Desk | ID 9 (Executive Table) | 1550 × 750 × 725 | 6,250 | 8,780 | NO | Standard Priced |
| **1106** | Table Frame 50-4773 | Executive Desk | ID 9 (Executive Table) | 1550 × 550 × 725 | 6,100 | 8,560 | NO | Standard Priced |
| **1107** | Table Frame 50-4773 | Executive Desk | ID 9 (Executive Table) | 1750 × 750 × 725 | 6,550 | 9,230 | NO | Standard Priced |
| **1108** | Table Frame 50-4773 | Executive Desk | ID 9 (Executive Table) | 1750 × 550 × 725 | 6,400 | 9,000 | NO | Standard Priced |
| **1109** | Table Frame 50-4773 | 4 Person Workstation | ID 13 (4 Person Workstation) | 2350 × 1150 × 725 | 10,400 | 14,560 | NO | Standard Priced |
| **1110** | Table Frame 50-4773 | 2 Person Workstation | ID 10 (2 Person Workstation) | 2350 × 750 × 725 | 9,600 | 13,450 | NO | Standard Priced |
| **1111** | Table Frame 50-4773 | 2 Person Workstation | ID 10 (2 Person Workstation) | 2350 × 550 × 725 | 9,350 | 13,120 | NO | Standard Priced |
| **1112** | Table Frame 50-4773 | 6 Person Workstation | ID 16 (6 Person Workstation) | 3550 × 1150 × 725 | 14,500 | 20,340 | NO | Standard Priced |
| **1113** | Table Frame 50-4773 | 3 Person Workstation | ID 14 (3 Person Workstation) | 3550 × 750 × 725 | 13,400 | 18,780 | NO | Standard Priced |
| **1114** | Table Frame 50-4773 | 3 Person Workstation | ID 14 (3 Person Workstation) | 3550 × 550 × 725 | 13,150 | 18,450 | NO | Standard Priced |
| **1115** | Table Frame 50-4773 | 8 Person Workstation | ID 19 (8 Person Workstation) | 4750 × 1150 × 725 | 18,600 | 26,120 | NO | Standard Priced |
| **1116** | Table Frame 50-4773 | 4 Person Workstation | ID 13 (4 Person Workstation) | 4750 × 750 × 725 | 17,300 | 24,230 | NO | Standard Priced |
| **1117** | Table Frame 50-4773 | 4 Person Workstation | ID 13 (4 Person Workstation) | 4750 × 550 × 725 | 16,900 | 23,780 | NO | Standard Priced |
| **2200** | Table Frame 50-4772 | 2 Person Workstation | ID 10 (2 Person Workstation) | 1150 × 1150 × 725 | **NULL** | **NULL** | NO | 🟡 **UNPRICED** (Designer Pricing Required) |
| **2201** | Table Frame 50-4772 | Executive Desk | ID 9 (Executive Table) | 1150 × 750 × 725 | **NULL** | **NULL** | NO | 🟡 **UNPRICED** (Designer Pricing Required) |
| **2202** | Table Frame 50-4772 | Executive Desk | ID 9 (Executive Table) | 1150 × 550 × 725 | **NULL** | **NULL** | NO | 🟡 **UNPRICED** (Designer Pricing Required) |
| **2203** | Table Frame 50-4772 | Executive Desk | ID 9 (Executive Table) | 1450 × 750 × 725 | **NULL** | **NULL** | NO | 🟡 **UNPRICED** (Designer Pricing Required) |
| **2204** | Table Frame 50-4772 | Executive Desk | ID 9 (Executive Table) | 1450 × 550 × 725 | **NULL** | **NULL** | NO | 🟡 **UNPRICED** (Designer Pricing Required) |
| **2205** | Table Frame 50-4772 | Executive Desk | ID 9 (Executive Table) | 1550 × 750 × 725 | **NULL** | **NULL** | NO | 🟡 **UNPRICED** (Designer Pricing Required) |
| **2206** | Table Frame 50-4772 | Executive Desk | ID 9 (Executive Table) | 1550 × 550 × 725 | **NULL** | **NULL** | NO | 🟡 **UNPRICED** (Designer Pricing Required) |
| **2207** | Table Frame 50-4772 | Executive Desk | ID 9 (Executive Table) | 1750 × 750 × 725 | **NULL** | **NULL** | NO | 🟡 **UNPRICED** (Designer Pricing Required) |
| **2208** | Table Frame 50-4772 | Executive Desk | ID 9 (Executive Table) | 1750 × 550 × 725 | **NULL** | **NULL** | NO | 🟡 **UNPRICED** (Designer Pricing Required) |
| **2209** | Table Frame 50-4772 | 4 Person Workstation | ID 13 (4 Person Workstation) | 2350 × 1150 × 725 | **NULL** | **NULL** | NO | 🟡 **UNPRICED** (Designer Pricing Required) |
| **2210** | Table Frame 50-4772 | 2 Person Workstation | ID 10 (2 Person Workstation) | 2350 × 750 × 725 | **NULL** | **NULL** | NO | 🟡 **UNPRICED** (Designer Pricing Required) |
| **2211** | Table Frame 50-4772 | 2 Person Workstation | ID 10 (2 Person Workstation) | 2350 × 550 × 725 | **NULL** | **NULL** | NO | 🟡 **UNPRICED** (Designer Pricing Required) |
| **2212** | Table Frame 50-4772 | 6 Person Workstation | ID 16 (6 Person Workstation) | 3550 × 1150 × 725 | **NULL** | **NULL** | NO | 🟡 **UNPRICED** (Designer Pricing Required) |
| **2213** | Table Frame 50-4772 | 3 Person Workstation | ID 14 (3 Person Workstation) | 3550 × 750 × 725 | **NULL** | **NULL** | NO | 🟡 **UNPRICED** (Designer Pricing Required) |
| **2214** | Table Frame 50-4772 | 3 Person Workstation | ID 14 (3 Person Workstation) | 3550 × 550 × 725 | **NULL** | **NULL** | NO | 🟡 **UNPRICED** (Designer Pricing Required) |
| **2215** | Table Frame 50-4772 | 8 Person Workstation | ID 19 (8 Person Workstation) | 4750 × 1150 × 725 | **NULL** | **NULL** | NO | 🟡 **UNPRICED** (Designer Pricing Required) |
| **2216** | Table Frame 50-4772 | 4 Person Workstation | ID 13 (4 Person Workstation) | 4750 × 750 × 725 | **NULL** | **NULL** | NO | 🟡 **UNPRICED** (Designer Pricing Required) |
| **2217** | Table Frame 50-4772 | 4 Person Workstation | ID 13 (4 Person Workstation) | 4750 × 550 × 725 | **NULL** | **NULL** | NO | 🟡 **UNPRICED** (Designer Pricing Required) |
| **2300** | Table Frame 50-4773 | 2 Person Workstation | ID 10 (2 Person Workstation) | 1150 × 1150 × 725 | 6,250 | 8,780 | 🟢 **YES** | Standard Priced |
| **2301** | Table Frame 50-4773 | Executive Desk | ID 9 (Executive Table) | 1150 × 750 × 725 | 5,700 | 8,000 | 🟢 **YES** | Standard Priced |
| **2302** | Table Frame 50-4773 | Executive Desk | ID 9 (Executive Table) | 1150 × 550 × 725 | 5,600 | 7,890 | 🟢 **YES** | Standard Priced |
| **2303** | Table Frame 50-4773 | Executive Desk | ID 9 (Executive Table) | 1450 × 750 × 725 | 6,150 | 8,670 | 🟢 **YES** | Standard Priced |
| **2304** | Table Frame 50-4773 | Executive Desk | ID 9 (Executive Table) | 1450 × 550 × 725 | 6,000 | 8,450 | 🟢 **YES** | Standard Priced |
| **2305** | Table Frame 50-4773 | Executive Desk | ID 9 (Executive Table) | 1550 × 750 × 725 | 6,250 | 8,780 | 🟢 **YES** | Standard Priced |
| **2306** | Table Frame 50-4773 | Executive Desk | ID 9 (Executive Table) | 1550 × 550 × 725 | 6,100 | 8,560 | 🟢 **YES** | Standard Priced |
| **2307** | Table Frame 50-4773 | Executive Desk | ID 9 (Executive Table) | 1750 × 750 × 725 | 6,550 | 9,230 | 🟢 **YES** | Standard Priced |
| **2308** | Table Frame 50-4773 | Executive Desk | ID 9 (Executive Table) | 1750 × 550 × 725 | 6,400 | 9,000 | 🟢 **YES** | Standard Priced |
| **2309** | Table Frame 50-4773 | 4 Person Workstation | ID 13 (4 Person Workstation) | 2350 × 1150 × 725 | 10,400 | 14,560 | 🟢 **YES** | Standard Priced |
| **2310** | Table Frame 50-4773 | 2 Person Workstation | ID 10 (2 Person Workstation) | 2350 × 750 × 725 | 9,600 | 13,450 | 🟢 **YES** | Standard Priced |
| **2311** | Table Frame 50-4773 | 2 Person Workstation | ID 10 (2 Person Workstation) | 2350 × 550 × 725 | 9,350 | 13,120 | 🟢 **YES** | Standard Priced |
| **2312** | Table Frame 50-4773 | 6 Person Workstation | ID 16 (6 Person Workstation) | 3550 × 1150 × 725 | 14,500 | 20,340 | 🟢 **YES** | Standard Priced |
| **2313** | Table Frame 50-4773 | 3 Person Workstation | ID 14 (3 Person Workstation) | 3550 × 750 × 725 | 13,400 | 18,780 | 🟢 **YES** | Standard Priced |
| **2314** | Table Frame 50-4773 | 3 Person Workstation | ID 14 (3 Person Workstation) | 3550 × 550 × 725 | 13,150 | 18,450 | 🟢 **YES** | Standard Priced |
| **2315** | Table Frame 50-4773 | 8 Person Workstation | ID 19 (8 Person Workstation) | 4750 × 1150 × 725 | 18,600 | 26,120 | 🟢 **YES** | Standard Priced |
| **2316** | Table Frame 50-4773 | 4 Person Workstation | ID 13 (4 Person Workstation) | 4750 × 750 × 725 | 17,300 | 24,230 | 🟢 **YES** | Standard Priced |
| **2317** | Table Frame 50-4773 | 4 Person Workstation | ID 13 (4 Person Workstation) | 4750 × 550 × 725 | 16,900 | 23,780 | 🟢 **YES** | Standard Priced |
| **2318** | Table Frame 50-4773 | 2 Person Workstation | ID 10 (2 Person Workstation) | 1150 × 1150 × 725 | 5,300 | 7,450 | NO | Standard Priced |
| **2319** | Table Frame 50-4773 | Executive Desk | ID 9 (Executive Table) | 1150 × 750 × 725 | 4,800 | 6,780 | NO | Standard Priced |
| **2320** | Table Frame 50-4773 | Executive Desk | ID 9 (Executive Table) | 1150 × 550 × 725 | 4,650 | 6,560 | NO | Standard Priced |
| **2321** | Table Frame 50-4773 | Executive Desk | ID 9 (Executive Table) | 1450 × 750 × 725 | 4,900 | 6,890 | NO | Standard Priced |
| **2322** | Table Frame 50-4773 | Executive Desk | ID 9 (Executive Table) | 1450 × 550 × 725 | 4,800 | 6,780 | NO | Standard Priced |
| **2323** | Table Frame 50-4773 | Executive Desk | ID 9 (Executive Table) | 1550 × 750 × 725 | 5,000 | 7,000 | NO | Standard Priced |
| **2324** | Table Frame 50-4773 | Executive Desk | ID 9 (Executive Table) | 1550 × 550 × 725 | 4,900 | 6,890 | NO | Standard Priced |
| **2325** | Table Frame 50-4773 | Executive Desk | ID 9 (Executive Table) | 1750 × 750 × 725 | 5,100 | 7,230 | NO | Standard Priced |
| **2326** | Table Frame 50-4773 | Executive Desk | ID 9 (Executive Table) | 1750 × 550 × 725 | 5,000 | 7,000 | NO | Standard Priced |
| **2327** | Table Frame 50-4773 | 4 Person Workstation | ID 13 (4 Person Workstation) | 2350 × 1150 × 725 | 8,400 | 11,780 | NO | Standard Priced |
| **2328** | Table Frame 50-4773 | 2 Person Workstation | ID 10 (2 Person Workstation) | 2350 × 750 × 725 | 7,700 | 10,780 | NO | Standard Priced |
| **2329** | Table Frame 50-4773 | 2 Person Workstation | ID 10 (2 Person Workstation) | 2350 × 550 × 725 | 7,400 | 10,450 | NO | Standard Priced |
| **2330** | Table Frame 50-4773 | 6 Person Workstation | ID 16 (6 Person Workstation) | 3550 × 1150 × 725 | 11,500 | 16,120 | NO | Standard Priced |
| **2331** | Table Frame 50-4773 | 3 Person Workstation | ID 14 (3 Person Workstation) | 3550 × 750 × 725 | **NULL** | 14,670 | NO | 🔴 **QUARANTINED** (Production Hold / Cost NULL / Raw 104,850 in audit) |
| **2332** | Table Frame 50-4773 | 3 Person Workstation | ID 14 (3 Person Workstation) | 3550 × 550 × 725 | 10,100 | 14,230 | NO | Standard Priced |
| **2333** | Table Frame 50-4773 | 8 Person Workstation | ID 19 (8 Person Workstation) | 4750 × 1150 × 725 | 14,650 | 20,560 | NO | Standard Priced |
| **2334** | Table Frame 50-4773 | 4 Person Workstation | ID 13 (4 Person Workstation) | 4750 × 750 × 725 | 13,300 | 18,670 | NO | Standard Priced |
| **2335** | Table Frame 50-4773 | 4 Person Workstation | ID 13 (4 Person Workstation) | 4750 × 550 × 725 | 13,000 | 18,230 | NO | Standard Priced |

---

## 3. Relational Linkages & Technical Specification Integrity

### 3.1 Technical Steel Frame Specification
All 72 catalog products share the exact technical specification defined in the source Excel `Specifications` column:
> `Frame legs are made with 2" x 1/2" MS Box and Beams made with 2" x 1" MS Box`

This specification is preserved identically for all 72 items. It is **never overwritten or replaced with "Power Drain"**.

### 3.2 Power Drain Feature Classification
Power Drain is a functional design feature specified in the source Excel `Description` column (`With Power Drain`).
- **Codes 2300–2317 (18 items):** Explicitly contain `With Power Drain`. Classified with the Power Drain feature flag.
- **Codes 1100–1117, 2200–2217, 2318–2335 (54 items):** Standard frame products without Power Drain.

### 3.3 Pricing Semantics & Protection Rules
1. **Unpriced Products (2200–2217):** Persisted with `cost_price: null` and `sale_price: null` (SQL NULL). Order creation and approval are strictly blocked by backend validation until an authorized designer supplies verified costing.
2. **Product 2331:** Persisted with `cost_price: null` and `sale_price: 14670.00`. Category is correctly set to `3 Person Workstation` (TrueNAS ID 14) and dimensions `3550 × 750 × 725 mm`. Raw cost 104,850 is quarantined to audit metadata. Approval strictly requires an administrative override with a verified cost snapshot (> 0).

---

## 4. Execution Readiness Summary

The catalog manifest is 100% audited, verified, and ready for commit upon DBA clearance of Safety Gate 5.3.
