# LE-SOFT 1.9.2-rc.1 Windows Installer Lifecycle Report

- **Date:** 2026-11-26
- **Workspace:** `F:\Code\Leading-Edge-phase1c4-jwt\LE-SOFT` (`chore/phase1c4-jwt-fail-closed`)
- **Blocker Reference:** `BLK-09` (Disposable Windows VM NSIS Lifecycle) & Authenticode Code Signing
- **Lifecycle Verdict:** **`BLOCKED`** (`Disposable VM verified: NOT RUN`)

---

## 1. Executive Summary

Full 7-step Windows NSIS installer lifecycle validation (install baseline -> upgrade -> uninstall -> fresh RC1 install) could **not** be executed on this workstation because no disposable Windows virtual machine or Windows Sandbox runtime exists, Docker Desktop is configured for Linux containers only (`OSType=linux`), and the live Windows user profile contains active LE-SOFT user directories (`%APPDATA%\LESOFT` and `%APPDATA%\le-soft`) that must not be mutated or polluted during pre-deployment testing.

Instead, **isolated packaging, ASAR integrity, native addon ABI compatibility, and isolated cold GUI boot** were verified without modifying Windows registry state, AppData, or the frozen `1.9.2` production baseline installer. Additionally, Authenticode signature inspection confirmed both `LESOFT-Setup-1.9.2-RC1.exe` and unpacked `LESOFT.exe` remain **unsigned** (`CODE_SIGNING_CERT_COUNT=0`).

---

## 2. Host Virtualization & Safety Probe Results

| Check / Capability | Observed State on Workstation | Impact |
|---|---|---|
| Windows Sandbox (`C:\Windows\System32\WindowsSandbox.exe`) | `False` (Absent) | Cannot spawn ephemeral Windows Sandbox session |
| Hyper-V VMMS (`C:\Windows\System32\vmms.exe`) | `False` (`vmcompute` Manual only) | Cannot provision/manage isolated Hyper-V Windows VM |
| VirtualBox / QEMU (`VBoxManage`, `qemu-system-x86_64`) | Absent | No secondary desktop hypervisor available |
| Docker Desktop (`OSType`) | `linux` only | Cannot run Win32 GUI binaries or NSIS installers |
| WSL (`wsl --status`) | WSL2 `docker-desktop` | Linux kernel subsystem; cannot execute NSIS UI flow |
| Live AppData (`sabbi` user profile) | `APPDATA_LESOFT=True`, `APPDATA_LE_SOFT=True` | Running NSIS on host directly risks production/local profile corruption and registry mutation |

Because running the NSIS installer directly on the development host violates isolation boundaries and cannot simulate a clean target workstation, **`BLK-09` remains OPEN / BLOCKED**.

---

## 3. Verification Tier Separation: What Was Verified vs. What Remains Blocked

### 3.1 Completed (`Isolated packaging & cold-boot verified`, NOT VM NSIS Lifecycle)

Evidence recorded in [rc1-build-and-asar-verification.json](file:///F:/Code/Leading-Edge-phase1c4-jwt/LE-SOFT/artifacts/release/rc1-predeployment/rc1-build-and-asar-verification.json) and [rc1-predeployment-checksums.sha256](file:///F:/Code/Leading-Edge-phase1c4-jwt/LE-SOFT/artifacts/release/rc1-predeployment/rc1-predeployment-checksums.sha256):

- **Installer Output Built & Hashed:**
  - `release/LESOFT-Setup-1.9.2-RC1.exe`: `182,739,236` bytes, SHA-256 `83B41983FF6D0D0AE7962BE2B1163C268A0FE4434FCD7E4AD07F7ED71D6E943B`
  - `release/LESOFT-Setup-1.9.2-RC1.exe.blockmap`: `191,283` bytes, SHA-256 `7851374763B6E30A18F3538BB64754D59CCCECC485053BE45A65F2772874C72F`
  - `release/latest-rc1.yml`: `354` bytes, SHA-256 `02A153D38D154D5C158C84A8251EF085D9B525A96F44991A65360D98658ACC8D`
- **Frozen Production Baseline Untouched:**
  - `release/LESOFT-Setup-1.9.2.exe`: `182,737,016` bytes, SHA-256 `FC0596C0F21899000E8D9799339B2F91DA7779B30C75BDC87111F156784788D8`
- **Archive & ASAR Extraction (`7za.exe` + `@electron/asar`):**
  - Extracted `resources\app.asar`: `232,984,740` bytes, SHA-256 `9A10B57EE6935A272FC36B536071E1C13F8D2D3A2BE255323DA18EF16F046BBE`
  - `package.json` inside ASAR: `{"name":"le-soft","version":"1.9.2-rc.1"}`
  - Exact main/preload bundle parity inside ASAR:
    - `matchesWorkspaceMainBundle: true` (`4137DE33F28A844883D9AA404B0EAD55FC2323FDD8C1E70D5B594BBED2B0F9E2`)
    - `matchesWorkspacePreloadBundle: true` (`D39D54989282953F98655356E12DA38E09E4D2B075D4B3F39C266279CD4F302E`)
  - Bundled `node_modules` packages: `317`
  - Bundled renderer entry (`resource/index.html`): present
  - Bundled native SQLite binary (`better_sqlite3.node`): `1,919,488` bytes
- **Native Addon ABI & Isolated GUI Boot:**
  - `nativeRuntimeCheck`: `{"abi":"143","sqlite":1,"sharp":"0.35.5","bcryptHashLen":60,"mysql2Ok":true,"updaterOk":true}`
  - Extracted unpacked `LESOFT.exe` cold GUI boot against an isolated temporary `--user-data-dir`: `isolatedColdGuiBootAliveAfter5s: true`

### 3.2 Authenticode Signature Audit (`scripts/sign-and-stage-pilot.ps1 -Mode Audit`)

- `SIGNTOOL_X64=C:\Program Files (x86)\Windows Kits\10\bin\10.0.26100.0\x64\signtool.exe`
- `CODE_SIGNING_CERT_COUNT=0`
- `release/LESOFT-Setup-1.9.2-RC1.exe`: `SIG_STATUS=NotSigned` (`BLOCKED_UNSIGNED`)
- Extracted `LESOFT.exe`: `NotSigned`

Unsigned NSIS installers trigger Windows SmartScreen warnings and break `electron-updater` publisher signature trust on pilot and production endpoints.

### 3.3 Required Disposable Windows VM 7-Step Lifecycle (`BLK-09` — NOT RUN)

Before approving workstation pilot distribution, an operator must execute all 7 steps from [QA2_ISOLATED_NSIS_VALIDATION_PROCEDURE.md](file:///F:/Code/Leading-Edge-phase1c4-jwt/LE-SOFT/release/QA2_ISOLATED_NSIS_VALIDATION_PROCEDURE.md) inside a clean disposable Windows 10/11 VM (Windows Sandbox or Hyper-V VM):

| Step | Action Required in Clean Disposable Windows VM | Status |
|---|---|---|
| 1 | Silent/interactive install of frozen baseline `LESOFT-Setup-1.9.2.exe` (`FC0596C0...`) | **NOT RUN** (`BLK-09`) |
| 2 | First-run launch of `1.9.2`, UI initialization, and sample local profile / SQLite / DPAPI seed | **NOT RUN** (`BLK-09`) |
| 3 | Graceful exit and verification that zero background Electron/updater locks remain | **NOT RUN** (`BLK-09`) |
| 4 | In-place upgrade install using signed `LESOFT-Setup-1.9.2-RC1.exe` (`1.9.2-rc.1`) | **NOT RUN** (`BLK-09`) |
| 5 | Post-upgrade launch: confirm version `1.9.2-rc.1`, preserved SQLite/DPAPI data, native addons, and Fail-Closed JWT behavior | **NOT RUN** (`BLK-09`) |
| 6 | Full NSIS uninstallation via Apps & Features / `Uninstall LE-SOFT.exe`: confirm shortcut, install dir, and service cleanup | **NOT RUN** (`BLK-09`) |
| 7 | Clean fresh install of signed `LESOFT-Setup-1.9.2-RC1.exe` on wiped state + cold boot verification | **NOT RUN** (`BLK-09`) |

---

## 4. Acceptance Criteria to Unblock `BLK-09`

1. Obtain valid Authenticode code-signing certificate (`CODE_SIGNING_CERT_COUNT >= 1`) and sign both unpacked app binaries and `LESOFT-Setup-1.9.2-RC1.exe`.
2. Provision a clean disposable Windows 10/11 VM or enable Windows Sandbox on a QA/operator machine without production profiles.
3. Execute Steps 1–7 above and capture installation logs, uninstaller exit codes, version/DPAPI screenshots, and updated Authenticode verification output.
