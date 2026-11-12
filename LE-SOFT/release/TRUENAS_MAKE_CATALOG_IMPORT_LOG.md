# LE-SOFT 1.9.2 — TrueNAS MAKE Catalog Import Execution & Audit Log

**Date:** November 12, 2026  
**Target Environment:** TrueNAS PostgreSQL (`100.88.85.6:3001` via PostgREST)  
**Source Excel Workbooks:**
- `50-4773.xlsx` (SHA-256: `A0DD57982B4AF06D19F0E9C170B5325012DAD5D211BB70497F65433D6380BD95`)
- `50-4773 & 72.xlsx` (SHA-256: `B08C9D40E3FA6DD8C4D739816BF1D7861CABC1396C6F768AD13F661249EC08F3`)  
**Workspace:** `F:\Code\Leading-Edge-integration\LE-SOFT`  
**Structured JSON Artifact:** `release/TRUENAS_MAKE_CATALOG_IMPORT_LOG.json`  
**Execution Status:** 🟡 **SAFETY GATE 5.3 ENFORCED — LIVE IMPORT HALTED (NO-GO)**

---

## 1. Safety Gate 5.3 Enforcement & Blocker Report

### 1.1 Pre-Import Data Snapshot Backup Taken
Prior to attempting any write operation, an automated REST table snapshot was executed across all 20 MAKE tables on TrueNAS:
- **Backup File:** `F:\Code\Leading-Edge-integration\LE-SOFT\release\truenas_make_snapshot_backup_1794465962927.json`
- **Timestamp:** `2026-11-12T06:46:02.927Z`
- **Total Tables Dumped:** 20 tables (`make_products`, `make_product_categories`, `make_product_sizes`, `make_orders`, etc.)
- **Total Rows Dumped:** 99 rows
- **Cryptographic Hash (SHA-256):** `19B1B369223ACAF2AC36FEFB357EEB6F5AC1AB5BEBC7C3E07A4AFF2F2572D19A`

### 1.2 Blocker Analysis: Physical `pg_dump` & `pg_restore -l`
Safety Gate 5.3 strictly mandates:
> *"Take a full database backup of the target database BEFORE writing any catalog rows to the TrueNAS database. Document the backup filename and SHA-256. Verify the backup with pg_restore -l (or appropriate restore verification for plain SQL dump) before proceeding. If a backup cannot be taken (e.g. lack of credentials or permissions on NAS), STOP and report this as a blocker. Do not proceed to import without a verified pre-import backup."*

**Blocker Findings:**
1. Direct PostgreSQL port 5432 is open over Tailscale (`TcpTestSucceeded: True`), but enforces SCRAM-SHA-256 password authentication.
2. The superuser password for role `postgres` is intentionally withheld from local repository files and development workstations to prevent credential leakage.
3. SSH on port 22 enforces publickey authentication; authorized private keys are not present on this machine.
4. Without port 5432 database superuser credentials or TrueNAS shell access, a custom-format binary `pg_dump` cannot be created by the client machine, preventing execution of `pg_restore -l`.
5. In strict accordance with the mandatory safety rules, **live database mutations were immediately halted**. Exactly **0 of 72 catalog products** were written to TrueNAS. The database retains its 8 existing test products completely untouched.

### 1.3 DBA Template Commands for Clearance
To clear Safety Gate 5.3, an authorized TrueNAS administrator must execute:
```bash
# 1. Create full custom-format physical database dump on TrueNAS:
pg_dump -h 100.88.85.6 -p 5432 -U postgres -d lesoft -F c -b -v -f truenas_lesoft_pre_make_backup.dump

# 2. Verify dump integrity via catalog listing:
pg_restore -l truenas_lesoft_pre_make_backup.dump
```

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
