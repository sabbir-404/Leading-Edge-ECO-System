# LE-SOFT `1.9.2-rc.1` Disposable Windows VM QA Execution Guide (`BLK-09`)

- **Date:** 2026-11-27
- **Blocker:** `BLK-09` (Disposable Windows VM NSIS Installer Lifecycle Validation)
- **Workspace Reference:** `F:\Code\Leading-Edge-phase1c4-jwt\LE-SOFT` (`chore/phase1c4-jwt-fail-closed`)
- **Current Status:** **`BLOCKED`** *(Workstation lacks Hyper-V VMMS, Windows Sandbox, VirtualBox, QEMU, and Windows containers; never executed against host `sabbi` profile)*

> [!CAUTION]
> **Isolation & Profile Protection Rules:**
> - **NEVER** run `LESOFT-Setup-1.9.2.exe` or `LESOFT-Setup-1.9.2-RC1.exe` installers or uninstallers on the developer host or live `sabbi` user profile (`%APPDATA%\LESOFT` and `%APPDATA%\le-soft` are active on host).
> - **NEVER** connect the disposable QA VM to Tailscale (`100.88.85.6`), production TrueNAS (`db.lenas.me` / `storage.lenas.me`), or production Supabase (`ildkkgjrolcjijwfokek.supabase.co`).
> - Set `LE_SOFT_ENVIRONMENT=staging` for any optional logged-in staging flow so [electron/runtime-environment.ts](file:///F:/Code/Leading-Edge-phase1c4-jwt/LE-SOFT/electron/runtime-environment.ts#L4-L59) hard-blocks accidental production traffic.

---

## 1. VM Requirements & Isolation Settings

| Requirement | Specification |
|---|---|
| **Guest OS** | Clean Windows 10 (`22H2+` x64) or Windows 11 (`23H2/24H2` x64) with standard desktop user/admin session. |
| **Pre-Existing LE-SOFT State** | **Zero** existing install in `%LOCALAPPDATA%\Programs\LESOFT` or `C:\Program Files\LESOFT`, **zero** `%APPDATA%\le-soft` or `%APPDATA%\LESOFT`, **zero** `HKCU`/`HKLM` uninstall keys for GUID `a60505c5-a22e-5544-bd11-63fb37464fb2`, **zero** `NODE_PATH` / `ELECTRON_RUN_AS_NODE` env vars. |
| **Network Isolation** | Host-only / NAT isolated from corporate LAN `192.168.1.14` and Tailscale `100.88.85.6`. |
| **Hypervisor Snapshot** | Mandatory baseline snapshot named `pre-rc1-qa-clean` taken **before** copying or launching any installer. |
| **Canary Protection Files** | Create non-LESOFT canary markers prior to uninstall tests (matching [QA2_ISOLATED_NSIS_VALIDATION_PROCEDURE.md](file:///F:/Code/Leading-Edge-phase1c4-jwt/LE-SOFT/release/QA2_ISOLATED_NSIS_VALIDATION_PROCEDURE.md#L47-L54)) to prove `build/uninstall.nsh` only removes `le-soft` / `LESOFT` data. |

---

## 2. Required Test Files & Verified SHA-256 Hashes

Transfer into `C:\LESOFT-VM-QA\` inside the VM and verify SHA-256 **before starting**:

| File | Purpose | Size (Bytes) | Verified Unsigned SHA-256 *(Pre-Signing)* |
|---|---|---|---|
| `LESOFT-Setup-1.9.2.exe` | Baseline `1.9.2` installer for upgrade test | `182,737,016` | `fc0596c0f21899000e8d9799339b2f91da7779b30c75bdc87111f156784788d8` |
| `LESOFT-Setup-1.9.2-RC1.exe` | Target `1.9.2-rc.1` installer | `182,739,236` *(re-record after `BLK-05` signing)* | `83b41983ff6d0d0ae7962be2b1163c268a0fe4434fcd7e4ad07f7ed71d6e943b` *(replace with signed SHA-256 if signed)* |
| `latest-rc1.yml` | Release candidate metadata | `354` *(or post-sign)* | `02a153d38d154d5c158c84a8251ef085d9b525a96f44991a65360d98658acc8d` |

Expected internal RC1 payload references (from [rc1-build-and-asar-verification.json](file:///F:/Code/Leading-Edge-phase1c4-jwt/LE-SOFT/artifacts/release/rc1-predeployment/rc1-build-and-asar-verification.json)):
- `resources\app.asar`: `232,984,740` B, SHA-256 `9a10b57ee6935a272fc36b536071e1c13f8d2d3a2be255323da18ef16f046bbe`
- Embedded `core/app-main.cjs`: SHA-256 `4137de33f28a844883d9aa404b0ead55fc2323fdd8c1e70d5b594bbed2b0f9e2`
- Installed App ID / NSIS Uninstall GUID: `com.leadingedge.lesoft` / `a60505c5-a22e-5544-bd11-63fb37464fb2`

---

## 3. VM Execution Procedure (Steps 1–10)

### Step 1 — Fail-Closed Cleanliness & Canary Setup
1. Take VM snapshot `pre-rc1-qa-clean`.
2. Confirm no pre-existing LESOFT directories, shortcuts, or uninstall registry keys exist; verify `Get-FileHash -Algorithm SHA256` on both transferred installers.
3. Create unrelated collateral canary files outside `%APPDATA%\le-soft` / `$INSTDIR` (`Desktop\qa-canary.txt`, `%APPDATA%\qa-canary-roaming\canary.txt`, `HKCU:\Software\QACanary\Token = "intact-v1"`) and record their SHA-256 hashes.
4. Check Authenticode signatures (`Get-AuthenticodeSignature C:\LESOFT-VM-QA\LESOFT-Setup-1.9.2-RC1.exe`) — **must be `Valid` prior to pilot/fleet sign-off (`BLK-05`)**.

### Step 2 — Baseline Clean Installation (`1.9.2` Initial State for Upgrade Path)
*(First clean-install test uses `LESOFT-Setup-1.9.2.exe` to simulate production workstations upgrading to RC1; Step 9 tests fresh clean RC1 install on wiped state.)*
1. Launch `C:\LESOFT-VM-QA\LESOFT-Setup-1.9.2.exe` via Explorer (`ExitCode = 0` expected).
2. Accept license (`LICENSE.txt`), accept default per-user directory (`%LOCALAPPDATA%\Programs\LESOFT`), complete wizard (`Run LESOFT` unchecked).
3. Verify Desktop shortcut (`%USERPROFILE%\Desktop\LESOFT.lnk`), Start Menu shortcut (`%APPDATA%\Microsoft\Windows\Start Menu\Programs\LESOFT.lnk`), and `HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\a60505c5-a22e-5544-bd11-63fb37464fb2`.

### Step 3 — First Launch, Activation & Login Test (`1.9.2`)
1. Launch `LESOFT` strictly through `%USERPROFILE%\Desktop\LESOFT.lnk` (confirm `NODE_PATH` unset).
2. Confirm clean cold boot without missing-module popups (`app.log` inside `%APPDATA%\le-soft` shows IPC/Offline DB/Background service readiness).
3. Seed sample local user profile / SQLite / DPAPI state inside isolated `LE_SOFT_ENVIRONMENT=staging` (pointed ONLY at a local loopback/VM staging stub — never production!).
4. Close app cleanly (`Get-Process LESOFT -ErrorAction SilentlyContinue` empty after 5s).

### Step 4 — Authentication Persistence Test (`Across Restart`)
1. Relaunch `LESOFT` cleanly via Start Menu / Desktop shortcut in `LE_SOFT_ENVIRONMENT=staging`.
2. Verify DPAPI-protected local configuration (`supabase-config.json`) reloads without re-prompting for wiped local secrets, and record local SQLite row state (canary local record/preference) + `app-version` prior to upgrade.
3. Record SHA-256 of `%APPDATA%\le-soft\supabase-config.json` and SQLite database timestamps.
4. Quit cleanly (`ExitCode = 0`, zero lingering processes).

### Step 5 — In-Place Upgrade (`1.9.2` -> Rebuilt `1.9.2-rc.1`)
1. Launch `C:\LESOFT-VM-QA\LESOFT-Setup-1.9.2-RC1.exe` over the existing `1.9.2` installation (`ExitCode = 0`).
2. Confirm NSIS detects upgrade (`${isUpdated}` path inside [build/uninstall.nsh](file:///F:/Code/Leading-Edge-phase1c4-jwt/LE-SOFT/build/uninstall.nsh#L11-L17)) and preserves `%APPDATA%\le-soft` rather than wiping user state during upgrade!
3. Verify `<INSTDIR>\resources\app.asar` matches `9a10b57ee6935a272fc36b536071e1c13f8d2d3a2be255323da18ef16f046bbe` (`version: "1.9.2-rc.1"`), `<INSTDIR>\resources\app.asar.unpacked\node_modules\better-sqlite3\build\Release\better_sqlite3.node` is present (`1,919,488` B), and `Apps -> Installed apps` displays updated version (`1.9.2-rc.1`).

### Step 6 — User-Data Preservation & Fail-Closed Post-Upgrade Launch Test
1. Relaunch upgraded `LESOFT` (`1.9.2-rc.1`) via Desktop `.lnk`.
2. Verify:
   - App reports `1.9.2-rc.1`.
   - Local SQLite data, `.field-master-seed.key`, `.device-id`, and `.installation-id` survived upgrade intact.
   - `fieldEncryptionKey` fail-closed gate & DPAPI-protected `nasJwtToken` / `cfAccessClientSecret` behavior behave cleanly without `serviceRoleKey` present.
3. Close cleanly (`ExitCode = 0`).

### Step 7 — Full NSIS Uninstallation Test
1. Uninstall `LESOFT` via **Windows Settings -> Apps -> Installed apps** (`Uninstall LESOFT.exe`).
2. Verify:
   - `%LOCALAPPDATA%\Programs\LESOFT` (and custom `$INSTDIR` if chosen) removed.
   - Desktop `.lnk` & Start Menu `.lnk` removed.
   - Uninstall & app registry keys (`a60505c5-a22e-5544-bd11-63fb37464fb2`, `HKCU\Software\le-soft`, `HKCU\Software\LESOFT`) removed.
   - `%APPDATA%\le-soft` removed cleanly per [build/uninstall.nsh](file:///F:/Code/Leading-Edge-phase1c4-jwt/LE-SOFT/build/uninstall.nsh#L11-L17) (explicit non-upgrade uninstall wipes `$APPDATA\le-soft`).
   - **Collateral Canaries Untouched:** Verify all Step 1 canary files & `HKCU:\Software\QACanary` still exist with unchanged hashes/values. *(If per-machine `C:\Program Files\LESOFT` mode is also tested, check `%APPDATA%\le-soft` cleanup explicitly per the `SetShellVarContext` watchpoint in `QA2_ISOLATED_NSIS_VALIDATION_PROCEDURE.md` §1.4.)*

### Step 8 — Fresh Clean Install of `1.9.2-rc.1`
1. On the now-clean uninstalled VM state (with no pre-existing `%APPDATA%\le-soft`), run `C:\LESOFT-VM-QA\LESOFT-Setup-1.9.2-RC1.exe`.
2. Accept wizard defaults (`ExitCode = 0`).
3. Verify installed `resources\app.asar` (`9a10b57e...`) and unpacked `better_sqlite3.node`, launch cleanly via Desktop shortcut, and verify cold launch (`1.9.2-rc.1`), activation/setup gate, native SQLite WAL init, and clean shutdown.

### Step 9 — Cleanup & Hypervisor Revert
1. Export sanitized evidence folder (screenshots, exit codes, shortcut/registry audit JSON, redacted `app.log` containing **zero** JWTs, license keys, or secrets) to release evidence storage.
2. Revert VM completely to snapshot `pre-rc1-qa-clean` (never reuse dirty QA VM state).

---

## 4. Structured VM QA Test-Results Template

Copy and fill out this JSON/Markdown record inside `artifacts/release/rc1-predeployment/vm-qa-results.json` after completing execution on the clean VM:

```json
{
  "qaExecutionDateUtc": "",
  "vmHostAndOs": "",
  "hypervisorSnapshotName": "pre-rc1-qa-clean",
  "signedInstallerPath": "release/LESOFT-Setup-1.9.2-RC1.exe",
  "signedInstallerSha256": "",
  "authenticodeStatus": "NotSigned | Valid",
  "authenticodeSignerSubject": "",
  "steps": {
    "cleanVmAndCanariesCreated": "PASS | FAIL",
    "baseline192Install": { "status": "PASS | FAIL", "exitCode": null, "notes": "" },
    "firstLaunchAndStagingLogin": { "status": "PASS | FAIL", "notes": "" },
    "restartAuthPersistence": { "status": "PASS | FAIL", "notes": "" },
    "upgrade192ToRc1": { "status": "PASS | FAIL", "exitCode": null, "notes": "" },
    "postUpgradeDataPreservedAndVersion": { "status": "PASS | FAIL", "observedVersion": "", "notes": "" },
    "windowsUninstallCleanupAndCanaries": {
      "status": "PASS | FAIL",
      "instDirRemoved": false,
      "shortcutsRemoved": false,
      "registryRemoved": false,
      "appDataLeSoftRemoved": false,
      "allCanariesIntact": false
    },
    "freshRc1CleanInstallAndColdBoot": { "status": "PASS | FAIL", "exitCode": null, "notes": "" }
  },
  "overallVmLifecycleVerdict": "PASS | FAIL",
  "operatorSignoff": ""
}
```
