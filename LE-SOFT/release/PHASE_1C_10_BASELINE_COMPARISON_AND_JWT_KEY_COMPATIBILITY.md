# LE-SOFT Phase 1C.10 — Baseline Test Comparison & TrueNAS JWT Signing-Key Compatibility

**Date:** November 19, 2026 (`+06:00`)  
**Phase Status:** **TASK A (BASELINE COMPARISON): COMPLETE (`0` REGRESSIONS)** · **TASK B (SIGNING-KEY COMPATIBILITY): `NOT VERIFIED` (`JWT_SIGNING_KEY_UNAVAILABLE` — AWAITING OPERATOR INTERACTIVE SUDO)** · **TASK C (WORDPRESS PROBE): `PENDING`** · **TASK D (PATCH INTEGRITY): PASS**  
**Remediation Worktree:** `F:\Code\Leading-Edge-phase1c4-jwt\LE-SOFT` (`chore/phase1c4-jwt-fail-closed`, `0` commits ahead of `05af3c7355a2e24fe0365430035befecc004ffc3`)  
**Continues From:** [PHASE_1C_9_ELECTRON_AUTH_HARDENING_AND_REGRESSION_VALIDATION.md](file:///F:/Code/Leading-Edge-integration/LE-SOFT/release/PHASE_1C_9_ELECTRON_AUTH_HARDENING_AND_REGRESSION_VALIDATION.md)

---

## Executive Summary

Phase 1C.10 investigated the two pre-pilot gates remaining after Phase 1C.9 without modifying any production infrastructure, workstation profiles, or protected repositories:

1. **Full-Suite Failure Comparison (Task A — PASS / `0` Regressions Introduced):** Running `npm test` inside a freshly created, detached baseline worktree at `05af3c7355a2e24fe0365430035befecc004ffc3` (with clean lockfile dependencies via `npm ci`) confirmed **zero introduced regressions** across all `87` baseline test files (`1,248` tests). Five of the six Phase 1C.9 failures reproduced identically on the untouched baseline (`PRE_EXISTING_CONFIRMED`), while the sole remaining failure (`tests/qa/bug006_010_remediation.test.ts` test `BUG-006`) passed `17/17` on the clean `npm ci` baseline and failed in the remediation worktree solely because `F:\Code\Leading-Edge-phase1c4-jwt\LE-SOFT\node_modules` is linked via an NTFS junction (`ENVIRONMENT_DEPENDENT`).
2. **TrueNAS Effective Signing-Key Compatibility (Task B — `NOT VERIFIED` / `JWT_SIGNING_KEY_UNAVAILABLE`):** Static decoding parity was verified locally across `7/7` synthetic dummy test vectors (matching PostgREST v12.2.0 and Node `scripts/nas-storage-server.js` crypto HMAC-SHA256 bytes). Non-interactive SSH confirmed `truenas_admin@100.88.85.6` cannot access Docker without an interactive `sudo` password (`permission denied` on `/var/run/docker.sock`, `sudo: a password is required`). Safe single-operator execution in an interactive SSH terminal is required to emit `JWT_SIGNING_KEYS_MATCH`, `JWT_SIGNING_KEYS_MISMATCH`, or `JWT_SIGNING_KEY_UNAVAILABLE`.
3. **WordPress Probe & Patch Integrity (Tasks C & D):** Corrected Hostinger probe script SHA-256 (`A464CA55...CE4047`) and `GET /make_product_colors?select=id&limit=0` verified (**execution `PENDING`**). Phase 1C.9 patch SHA-256 (`8714B6C6...E30157`) unchanged, clean-baseline `git apply --check` passed (`exit 0`), `0` secret literals detected, and protected profiles/workspaces remained untouched.

---

## 1. Baseline Commit & Clean Detached Worktree Verification

| Check | Command / Action | Observed Evidence | Status |
| --- | --- | --- | --- |
| Temporary worktree creation | `git -C 'F:\Code\Leading Edge' worktree add --detach C:\Users\sabbi\AppData\Local\Temp\le1c10b_8f8c53 05af3c7355a2e24fe0365430035befecc004ffc3` | Dedicated temp dir outside all protected workspaces & remediation worktree | **PASS** |
| Baseline commit & cleanliness | `git rev-parse HEAD` & `git status --short` inside `le1c10b_8f8c53\LE-SOFT` | `BASELINE_HEAD=05af3c7355a2e24fe0365430035befecc004ffc3`; `git status --short` empty (`0` changes) | **PASS** |
| Lockfile dependency install | `npm ci` (using `LE-SOFT/package-lock.json` at `05af3c7`) | `added 923 packages ... in 2m`; rebuilt `better-sqlite3` & `cpu-features`; `NPM_CI_EXIT=0`; `NODE_MODULES_SYMLINK=false` (`LinkType` empty) | **PASS** |
| Cleanup after test run | `git -C 'F:\Code\Leading Edge' worktree remove --force C:\Users\sabbi\AppData\Local\Temp\le1c10b_8f8c53` + `git worktree prune` | Removed temp worktree only; `git worktree list` confirms original `3` worktrees intact | **PASS** |

---

## 2. Exact Full-Suite Baseline Results (`05af3c7355a2e24fe0365430035befecc004ffc3`)

Executed `npm test` (`node scripts/run-tests.cjs` -> `vitest run`) inside `C:\Users\sabbi\AppData\Local\Temp\le1c10b_8f8c53\LE-SOFT`:

| Metric | Untouched Baseline (`05af3c7`) | Phase 1C.9 Remediation (`chore/phase1c4-jwt-fail-closed`) | Delta Explained |
| --- | --- | --- | --- |
| **Test Files Total** | **`87`** | **`88`** | `+1` new passing file (`tests/security/nas-jwt-fail-closed.test.ts`) |
| **Files Passed** | **`80`** | **`80`** | `+1` (`nas-jwt-fail-closed`) and `-1` (`bug006_010_remediation` junction test) |
| **Files Skipped** | **`5`** | **`5`** | Identical `5` environment-gated files |
| **Files Failed** | **`2`** | **`3`** | Baseline: `2` files · Phase 1C.9: same `2` + `bug006_010_remediation` |
| **Individual Tests Total** | **`1,248`** | **`1,263`** | `+15` new tests in `nas-jwt-fail-closed.test.ts` |
| **Tests Passed** | **`1,192`** | **`1,206`** | `+15` new tests passed, `-1` junction check (`1192 + 15 - 1 = 1206`) |
| **Tests Skipped** | **`51`** | **`51`** | Identical `51` skipped tests across the same `10` files |
| **Tests Failed** | **`5`** | **`6`** | Same `5` baseline failures + `1` NTFS junction check |
| **Process Exit Code** | **`1` (`BASELINE_NPM_TEST_EXIT=1`)** | **`1` (`FULL_NPM_TEST_EXIT=1`)** | Identical non-zero exit due to missing offline staging DB & installer `.exe` |
| **Duration** | `18.14s` (`tests 55.96s`) | `108.73s` (`tests 60.58s`) | Same Vitest v4.1.10 runner |

---

## 3. Detailed Failure-by-Failure & Skip Comparison (All 88 Files)

Out of **87** files present at baseline `05af3c7355a2e24fe0365430035befecc004ffc3`, **86 files** matched the Phase 1C.9 remediation worktree in pass/fail/skip structure (**85** identically matching test/pass/skip counts; `tests/security/auth-database-separation.test.ts` and `tests/truenas/truenas-live-connectivity.test.ts` retained all baseline tests passing with `0` skips/failures, and **83** files were untouched in count and status). File **#88** (`tests/security/nas-jwt-fail-closed.test.ts`) was added by the remediation branch (`15/15 PASS`).

### 3.1 Failed Test Files Comparison

| Test File | Individual Test(s) | Phase 1C.9 Result | Untouched Baseline Result | Observed Failure Detail |
| --- | --- | --- | --- | --- |
| `tests/make/import-readiness-and-validation.test.ts` | `Item 3`, `Item 4`, `Item 2 & 5`, `Directive 3` (`4` tests; `Item 5 Dry-Run` passed in both) | `❯ (5 tests \| 4 failed)` | `❯ (5 tests \| 4 failed)` | Both fail identically at `client.connect()` to `127.0.0.1:54333` with `Error: connect ECONNREFUSED 127.0.0.1:54333` (`STAGING_CONFIG` expects container `truenas_db_staging`; no listener on `54333`). |
| `tests/qa/bug006_010_remediation.test.ts` | `BUG-006: Packaging & local dependency integrity > ensures node_modules is a real directory (not an NTFS junction/symlink) with required production modules` (`1` test; other `16` passed) | `❯ (17 tests \| 1 failed)` | **`✓ (17 tests)` (ALL PASSED)** | Phase 1C.9 worktree `node_modules` is an NTFS junction (`LinkType: Junction` -> `F:\Code\Leading-Edge-integration\LE-SOFT\node_modules`), causing `fs.lstatSync('node_modules').isSymbolicLink()` at `L33` to return `true`. Under `npm ci` in clean baseline, `LinkType` is empty and all `17/17` pass. Patch makes `0` edits to this file or `node_modules`. |
| `tests/security/real-world-installed.test.ts` | `1. Build Verification: Production installer and installed executable exist and are valid` (`1` failed, `1` skipped, `4` passed) | `❯ (6 tests \| 1 failed \| 1 skipped)` | `❯ (6 tests \| 1 failed \| 1 skipped)` | Both fail identically at `L90`: `expect(fs.existsSync(installerPath)).toBe(true)` (`false`), because `findInstaller()` scans `LE-SOFT/release/` for `/^LESOFT.*\.exe$/i` which does not exist in unbuilt git checkouts; Test 3 or 5 skips identically when developer signing/generation keys are absent. |

### 3.2 All Skipped Test Files Comparison (`51` Skipped Tests Identical in Both Runs)

| Test File | Baseline (`05af3c7`) | Phase 1C.9 Remediation | Delta |
| --- | --- | --- | --- |
| `tests/integration/durable-upload-real-sqlite.integration.test.ts` | `↓ (1 test \| 1 skipped)` | `↓ (1 test \| 1 skipped)` | None |
| `tests/integration/inventory-decrement-idempotency.pg-integration.test.ts` | `↓ (7 tests \| 7 skipped)` | `↓ (7 tests \| 7 skipped)` | None |
| `tests/integration/mysql-stock-idempotency.integration.test.ts` | `✓ (10 tests \| 2 skipped)` | `✓ (10 tests \| 2 skipped)` | None |
| `tests/integration/nas-supabase-data-flow.integration.test.ts` | `✓ (10 tests \| 1 skipped)` | `✓ (10 tests \| 1 skipped)` | None |
| `tests/integration/real-e2e-recovery-workflow.integration.test.ts` | `✓ (7 tests \| 6 skipped)` | `✓ (7 tests \| 6 skipped)` | None |
| `tests/integration/real-sqlite-outbox.integration.test.ts` | `↓ (9 tests \| 9 skipped)` | `↓ (9 tests \| 9 skipped)` | None |
| `tests/integration/supabase-quota-rpc.pg-integration.test.ts` | `✓ (13 tests \| 12 skipped)` | `✓ (13 tests \| 12 skipped)` | None |
| `tests/integration/tombstone-authorization.pg-integration.test.ts` | `↓ (8 tests \| 8 skipped)` | `↓ (8 tests \| 8 skipped)` | None |
| `tests/security/database-reconciliation.test.ts` | `↓ (4 tests \| 4 skipped)` | `↓ (4 tests \| 4 skipped)` | None |
| `tests/security/real-world-installed.test.ts` | `❯ (6 tests \| 1 failed \| 1 skipped)` | `❯ (6 tests \| 1 failed \| 1 skipped)` | None |

---

## 4. Final Classification of the Six Reported Failures

| # | Test File & Case | Final Classification | Evidence Supporting Classification |
| --- | --- | --- | --- |
| 1 | `import-readiness-and-validation.test.ts` — Item 3 | **`PRE_EXISTING_CONFIRMED`** *(also `ENVIRONMENT_DEPENDENT`)* | Fails identically on untouched `05af3c7` (`ECONNREFUSED 127.0.0.1:54333`; `NO_54333_LISTENER`). |
| 2 | `import-readiness-and-validation.test.ts` — Item 4 | **`PRE_EXISTING_CONFIRMED`** *(also `ENVIRONMENT_DEPENDENT`)* | Fails identically on untouched `05af3c7` (`ECONNREFUSED 127.0.0.1:54333`). |
| 3 | `import-readiness-and-validation.test.ts` — Item 2 & 5 | **`PRE_EXISTING_CONFIRMED`** *(also `ENVIRONMENT_DEPENDENT`)* | Fails identically on untouched `05af3c7` (`ECONNREFUSED 127.0.0.1:54333`). |
| 4 | `import-readiness-and-validation.test.ts` — Directive 3 | **`PRE_EXISTING_CONFIRMED`** *(also `ENVIRONMENT_DEPENDENT`)* | Fails identically on untouched `05af3c7` (`ECONNREFUSED 127.0.0.1:54333`). |
| 5 | `bug006_010_remediation.test.ts` — BUG-006 `node_modules` check | **`ENVIRONMENT_DEPENDENT`** *(`0` code regression)* | Passed `17/17` on untouched `05af3c7` with `npm ci` real directory; failed in Phase 1C.9 worktree strictly because `F:\Code\Leading-Edge-phase1c4-jwt\LE-SOFT\node_modules` is an NTFS `Junction` targeting `Leading-Edge-integration\LE-SOFT\node_modules`. |
| 6 | `real-world-installed.test.ts` — Test 1 installer verification | **`PRE_EXISTING_CONFIRMED`** *(also `ENVIRONMENT_DEPENDENT`)* | Fails identically on untouched `05af3c7` because pre-built `release/LESOFT*.exe` artifact is absent in unbuilt source checkouts. |

**Regression Verdict:** **0 `INTRODUCED_REGRESSION`**. All `15/15` new tests in `tests/security/nas-jwt-fail-closed.test.ts` and all `80` passing files ran cleanly without regressions.

---

## 5. Node, npm & Execution Environment Details

| Environment Property | Observed Value |
| --- | --- |
| Operating System | `Microsoft Windows NT 10.0.26200.0` (`win32 x64`) |
| Node.js Version | `v24.19.0` |
| npm Version | `11.17.0` |
| Test Framework | `vitest/4.1.10 win32-x64 node-v24.19.0` invoked via `npm test` -> `node scripts/run-tests.cjs` |
| Profile Isolation (`run-tests.cjs`) | Fresh temp `APPDATA` (`lesoft-test-profile-*`); strips live URLs/secrets from env; `LE_SOFT_ENVIRONMENT=testing`, `NODE_ENV=test`, `VITE_SUPABASE_URL=http://127.0.0.1:54321` |
| Local Staging PostgreSQL (`127.0.0.1:54333`) | `NO_54333_LISTENER` (offline during both baseline and Phase 1C.9 runs) |
| Worktree `node_modules` Types | Phase 1C.9 worktree: NTFS `Junction` -> `F:\Code\Leading-Edge-integration\LE-SOFT\node_modules`; Temporary baseline worktree (`le1c10b_8f8c53`): real directory (`npm ci` from baseline lockfile) |

---

## 6. Runtime Signing-Key Compatibility Result (**`NOT VERIFIED` / `JWT_SIGNING_KEY_UNAVAILABLE`**)

Non-interactive SSH verification to TrueNAS (`100.88.85.6`) established:
- Authenticated SSH identity: `uid=950(truenas_admin) gid=950(truenas_admin) groups=950(truenas_admin),544(builtin_administrators)` and Python `3.11.9` (`/usr/bin/python3`) + `/usr/bin/docker` are installed.
- Unprivileged Docker socket access returned: `permission denied while trying to connect to the Docker daemon socket at unix:///var/run/docker.sock`.
- Non-interactive sudo preflight returned: `sudo: a password is required`.

Because Antigravity's terminal cannot prompt or receive interactive sudo passwords securely (and `sudo -S`, password piping, and credential files are prohibited), **both** running container secrets (`lesoft-db-api-lesoft-db-api-1` `PGRST_JWT_SECRET` and `lesoft-storage-lesoft-storage-1` `NAS_JWT_SECRET_B64`) could not be read automatically. Live key compatibility therefore remains **`JWT_SIGNING_KEY_UNAVAILABLE` (`NOT VERIFIED`)** until the authorized operator executes the read-only command below privately in an interactive SSH session.

---

## 7. Method for Effective Key-Byte Comparison (Zero Secret Exposure)

### 7.1 Exact Consumer Decoding Rules Verified From Source & Live Audit

1. **NAS Storage Server (`lesoft-storage-lesoft-storage-1`, [scripts/nas-storage-server.js#L43-L45, #L70](file:///F:/Code/Leading-Edge-integration/LE-SOFT/scripts/nas-storage-server.js#L43-L70)):**
   - Phase 1C.5 audit (`phase1c5_live_audit_20261118_170145.txt#L266-L273`) shows `EnvKeys`: `PORT`, `NAS_STORAGE_PATH`, `NAS_JWT_SECRET_B64`, `NAS_STORAGE_ENCRYPTION_KEY`, `NAS_STORAGE_MAX_FILE_MB`.
   - Service code evaluates:
     `jwtSecret = process.env.NAS_JWT_SECRET_B64 ? Buffer.from(process.env.NAS_JWT_SECRET_B64, 'base64').toString('utf8') : String(process.env.NAS_JWT_SECRET || '')`
     and passes that JavaScript string to `crypto.createHmac('sha256', jwtSecret)` (converting string to UTF-8 bytes, replacing invalid UTF-8 sequences with U+FFFD `EF BF BD`).
2. **PostgREST 12.2.0 (`lesoft-db-api-lesoft-db-api-1`, [docker-compose-truenas.yml#L61-L77](file:///F:/Code/Leading-Edge-integration/LE-SOFT/docker-compose-truenas.yml#L61-L77)):**
   - Phase 1C.5 audit (`phase1c5_live_audit_20261118_170145.txt#L380-L387`) shows `EnvKeys`: `PGRST_DB_ANON_ROLE`, `PGRST_JWT_SECRET`, `PGRST_DB_URI`, `PGRST_DB_SCHEMA` (`PGRST_JWT_SECRET_IS_BASE64` is absent).
   - PostgREST v12.2.0 interprets `PGRST_JWT_SECRET` as Base64 only if `PGRST_JWT_SECRET_IS_BASE64 == "true"`, parses `oct` JWK `k` octets if formatted as a JSON JWK object, or otherwise uses direct UTF-8 octets of `PGRST_JWT_SECRET`.

### 7.2 Local Workstation Parity Validation (Synthetic Dummy Values Only)

Before recommending the TrueNAS operator script, Python comparison logic was validated locally (`SYNTHETIC_DUMMY_COMPARISON_TESTS_PASS (7/7 vectors including real Node crypto parity)`, `SYNTHETIC_TEST_EXIT=0`, `PY_COMPILE_EXIT=0`):
- **7/7** synthetic vectors passed, covering matching UTF-8 vs Base64 keys, `NAS_JWT_SECRET` fallback, JWK `oct` formatting, distinct-key mismatch, missing-var `UNAVAILABLE`, non-UTF-8 binary Base64 edge cases (`Buffer.toString('utf8')` U+FFFD vs raw octets -> `MISMATCH`), and exact HMAC-SHA256 output parity against local `node` `crypto.createHmac`.

### 7.3 Authorized Operator Interactive TrueNAS Command

Connect interactively using the dedicated key, then paste the command below (`sudo -v` handles the password prompt on `/dev/tty` cleanly before reading the heredoc; zero secrets touch shell history, CLI args, temp files, or output logs):

```powershell
ssh -tt -i "$env:USERPROFILE\.ssh\id_ed25519_truenas" -o IdentitiesOnly=yes truenas_admin@100.88.85.6
```

Once connected, run privately:

```bash
sudo -v && sudo python3 - <<'PY'
import base64, hmac, json, subprocess, sys

def read_env(container):
    out = subprocess.check_output(
        ["docker", "inspect", "-f", "{{json .Config.Env}}", container],
        stderr=subprocess.DEVNULL,
    )
    return {k: v for k, _, v in (x.partition("=") for x in json.loads(out.decode("utf-8")))}

try:
    de = read_env("lesoft-db-api-lesoft-db-api-1")
    se = read_env("lesoft-storage-lesoft-storage-1")
except Exception:
    print("JWT_SIGNING_KEY_UNAVAILABLE")
    sys.exit(0)

r = de.get("PGRST_JWT_SECRET", "")
if not r:
    print("JWT_SIGNING_KEY_UNAVAILABLE")
    sys.exit(0)

if de.get("PGRST_JWT_SECRET_IS_BASE64", "").lower() == "true":
    try:
        a = base64.b64decode(r, validate=True)
    except Exception:
        print("JWT_SIGNING_KEY_UNAVAILABLE")
        sys.exit(0)
else:
    s = r.lstrip()
    a = None
    if s.startswith("{"):
        try:
            o = json.loads(s)
            if o.get("kty") == "oct" and isinstance(o.get("k"), str):
                k = o["k"]
                a = base64.urlsafe_b64decode(k + "=" * ((4 - len(k) % 4) % 4))
        except Exception:
            pass
    if a is None:
        a = r.encode("utf-8")

b64 = se.get("NAS_JWT_SECRET_B64", "")
if b64:
    try:
        b = base64.b64decode(b64).decode("utf-8", errors="replace").encode("utf-8")
    except Exception:
        print("JWT_SIGNING_KEY_UNAVAILABLE")
        sys.exit(0)
else:
    n = se.get("NAS_JWT_SECRET", "")
    if not n:
        print("JWT_SIGNING_KEY_UNAVAILABLE")
        sys.exit(0)
    b = n.encode("utf-8")

print("JWT_SIGNING_KEYS_MATCH" if hmac.compare_digest(a, b) else "JWT_SIGNING_KEYS_MISMATCH")
PY
```

---

## 8. WordPress Corrected Probe Status (**`PENDING`**)

| Item | Verified State | Evidence |
| --- | --- | --- |
| Proposed script path | Exists in integration repo | [wp-phase1c7-readonly-nas-check.proposed.php](file:///F:/Code/Leading-Edge-integration/LE-SOFT/scripts/wp-phase1c7-readonly-nas-check.proposed.php) |
| SHA-256 checksum | Verified **EXACT MATCH** | `A464CA555C051244720B1707F221AE1FD9A2ABE8F8C4D6F847DCD0D825CE4047` |
| Probe endpoint | Confirmed safe read-only endpoint | Line `#L81` & `#L114`: `GET /make_product_colors?select=id&limit=0` |
| Hostinger live execution | **`PENDING`** | Not uploaded, modified, or executed against `portal.leadingedge.com.bd` |

---

## 9. Remediation Patch Integrity & Worktree Status (**PASS**)

- **Patch Artifact:** `C:\Users\sabbi\.gemini\antigravity\brain\8e3c2d51-150f-4dac-b27b-9780ad083cc0\scratch\PROPOSED_ELECTRON_JWT_FAIL_CLOSED_FIX_1C9.patch`
- **Size & SHA-256:** `125,736 B` · `8714B6C675A52B8FEA62F9A8330C27C0CBCA36985C11F3E49A85A9C19AE30157` (unchanged from Phase 1C.9)
- **Clean-Baseline `git apply --check`:** `BASELINE_WORKTREE_PATCH_CHECK_EXIT=0` against untouched `05af3c7355a2e24fe0365430035befecc004ffc3` (`10` files, `+1913 / -119`: `8` modified tracked files + `2` new test files `scripts/verify-electron-jwt-safestorage-real.cjs` and `tests/security/nas-jwt-fail-closed.test.ts`).
- **Secret Scan:** `SUSPECT_LINES_COUNT=0` across all added lines (`eyJ` appears strictly inside two test descriptions/comments about Nov 12 format rejection; zero tokens, passwords, or signing keys present).
- **Remediation Worktree Commits:** `0` commits ahead of `05af3c7355a2e24fe0365430035befecc004ffc3`.

---

## 10. Production Services & User Profile Safety Confirmation (**PASS**)

| Protected Target | Observed Post-Phase-1C.10 State | Status |
| --- | --- | --- |
| `C:\Users\sabbi\AppData\Roaming\LESOFT\supabase-config.json` | `950 B` · `12-Nov-26 12:43:04 PM` · SHA-256 `BED30E912D7CF7CFE80CFD1779D3ED50CA7BC4721E1AAF43399D1F9F540F3DEF` | **PASS (Unchanged)** |
| `C:\Users\sabbi\AppData\Roaming\LE-SOFT\supabase-config.json` | `950 B` · `12-Nov-26 12:43:04 PM` · SHA-256 `BED30E912D7CF7CFE80CFD1779D3ED50CA7BC4721E1AAF43399D1F9F540F3DEF` | **PASS (Unchanged)** |
| `F:\Code\Leading-Edge-integration\LE-SOFT` | `release/v1.9.2` @ `05af3c7` · `INTEGRATION_TRACKED_DIRTY=0` | **PASS (Unchanged)** |
| `F:\Code\Leading Edge\LE-SOFT` | Original `feat/failover-uploads-buffer` worktree (`0` Phase 1C.10 changes) | **PASS (Unchanged)** |
| `F:\Repository\Dev-Leading-Edge` | WordPress repo (`0` Phase 1C.10 changes) | **PASS (Unchanged)** |
| Live TrueNAS / WordPress / Supabase / Cloudflare / `Tallydata` / Migrations `001`–`007` | Zero writes, zero restarts, zero grants modified, Migration `007` remains unapplied | **PASS (Unchanged)** |

---

## 11. Exact Remaining Actions Before Workstation JWT Issuance

1. **Operator runs Section 7.3 command privately on TrueNAS (`100.88.85.6`)** via interactive `ssh -tt` and confirms **`JWT_SIGNING_KEYS_MATCH`**. *(If `JWT_SIGNING_KEYS_MISMATCH`, stop and plan secret alignment before issuing any token.)*
2. **Code review & merge approval** of `chore/phase1c4-jwt-fail-closed` / `PROPOSED_ELECTRON_JWT_FAIL_CLOSED_FIX_1C9.patch`.
3. **Optional/parallel Hostinger readiness check:** Administrator reviews, uploads, and runs `scripts/wp-phase1c7-readonly-nas-check.proposed.php` via WP-CLI to record `readonly_api_http_status: 200` on `GET /make_product_colors?select=id&limit=0`.
4. **Explicit separate authorization** from the user before minting/provisioning a `nas_authenticated` workstation JWT or touching a pilot workstation profile.

---

## Final Approval Matrix

| Approval | Required Evidence | Status |
| --- | --- | --- |
| **Electron code review** | Patch integrity (`8714B6C6...E30157`, `git apply --check` exit `0`) + targeted tests (`11/11` files, `179/179` + real Electron DPAPI + cold-restart matrix PASS) | **READY FOR REVIEW / APPROVAL** |
| **Full-suite regression assessment** | Untouched baseline (`05af3c7`) comparison completed cleanly (`0` code regressions; `5` failures `PRE_EXISTING_CONFIRMED`, `1` `BUG-006` junction `ENVIRONMENT_DEPENDENT`) | **PASS (ASSESSED — `0` REGRESSIONS)** |
| **JWT workstation issuance** | Runtime TrueNAS verification output `JWT_SIGNING_KEYS_MATCH` + explicit authorization | **BLOCKED / NOT VERIFIED (AWAITING OPERATOR SUDO CHECK)** |
| **WordPress readiness** | Corrected Hostinger probe (`A464CA55...CE4047`) uploaded & verified HTTP `200` | **`PENDING` (OPERATOR RUN NEEDED)** |
| **Single-workstation pilot** | All prior gates + explicit pilot authorization | **HOLD (BLOCKED ON MERGE + KEY MATCH + APPROVAL)** |
| **Live Migration 007** | Separate approval, passing pilot verification & maintenance window plan | **HOLD (NOT AUTHORIZED)** |
