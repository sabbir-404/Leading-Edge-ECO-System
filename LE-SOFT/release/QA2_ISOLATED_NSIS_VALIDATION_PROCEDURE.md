# LE-SOFT 1.9.2 (QA2) — Isolated Windows VM NSIS Lifecycle Validation Procedure

**Release Candidate Installer:** `LESOFT-Setup-1.9.2-QA2.exe`  
**Expected Installer Size:** `182,733,707` bytes  
**Expected Installer SHA-256:** `DC04037456C27A92854346356CB6518D8562EB1C57D354DFE525877666438134`  
**Source Commit:** `7a91ba4b78206f689e809029e004f9508c5f509a` (`7a91ba4`, branch `release/v1.9.2`)  
**Expected Installed `LESOFT.exe` SHA-256:** `69F038E3F328B8F39B6C207F686A08FCBFE9CB3325D13AA3F37237B7DC6D9755` (`214,343,680` bytes)  
**Expected Packaged `resources\app.asar` SHA-256:** `518F9ADE120CA77B0A21360463118B550D9531FE4389C7307F1D3DA849C12738` (`232,897,728` bytes, `20,119` entries)  
**Staging Transfer Folder (Gitignored):** `release\qa2_nsis_validation_package\` *(contains verified installer copy, `SHA256SUMS.txt`, `Invoke-QA2NsisVmChecks.ps1`, `disposable-staging-supabase-config.template.json`, and this procedure)*

---

## 0. Hard Safety, Database & Cleanup Rules

1. **Zero Host Execution:** **NEVER** run `LESOFT-Setup-1.9.2-QA2.exe` or uninstall `LESOFT` on the developer workstation or current user profile. Execute this procedure **only** inside a clean, disposable Windows 10/11 VM (`snapshot` taken before test start).
2. **Preserve Original & QA1 Installers:** Keep `release\LESOFT-Setup-1.9.2.exe`, `release\LESOFT-Setup-1.9.2-QA1.exe`, and `release\LESOFT-Setup-1.9.2-QA2.exe` byte-identical on the host. Do not rebuild QA2 or alter source code or [build/uninstall.nsh](file:///f:/Code/Leading-Edge-integration/LE-SOFT/build/uninstall.nsh) during validation.
3. **Clean VM Precondition:** The disposable VM must have **no existing LESOFT installation**, **no `%APPDATA%\le-soft` directory**, **no real user documents/data**, **no production Tailscale route (`100.88.85.6`)**, and **no production credentials/JWTs/license keys**.
4. **Database & Network Safety (Non-Negotiable):**
   - Zero TrueNAS production writes, zero DDL/migrations, zero changes to `Tallydata` or `Tallydata01`.
   - Zero real customer records, zero changes to the 80-product catalog or existing MAKE orders.
   - Product `2331` must remain quarantined and products `2200–2217` must remain unpriced.
   - Any optional post-login checks beyond activation/cold boot must run with **`LE_SOFT_ENVIRONMENT=staging`** pointed strictly at a **disposable cloned staging database on loopback/VM-isolated mock** (`electron/runtime-environment.ts` blocks `ildkkgjrolcjijwfokek.supabase.co`, `100.88.85.6`, `192.168.1.14`, `db.lenas.me`, and `storage.lenas.me` whenever `LE_SOFT_ENVIRONMENT=staging`).
5. **Defect Reporting Rule (Do Not Patch Uninstaller):** If uninstallation leaves stale files/shortcuts/registry keys behind or deletes unrelated files, record it as a **FAIL / defect** requiring a separate fix and QA3 rebuild. Do not edit `build/uninstall.nsh` to make the test pass.

---

## 1. Static Uninstaller & Packaging Specification (`build/uninstall.nsh` + `package.json`)

From static inspection of [package.json](file:///f:/Code/Leading-Edge-integration/LE-SOFT/package.json#L101-L157), [build/uninstall.nsh](file:///f:/Code/Leading-Edge-integration/LE-SOFT/build/uninstall.nsh#L1-L19), [builder-debug.yml](file:///f:/Code/Leading-Edge-integration/LE-SOFT/release/builder-debug.yml), and `app-builder-lib/templates/nsis/uninstaller.nsh`, QA2's NSIS package defines:

- **Installer Mode:** Assisted GUI (`oneClick: false`, `allowToChangeInstallationDirectory: true`), `productName: LESOFT`, `appId: com.leadingedge.lesoft`, NSIS GUID `a60505c5-a22e-5544-bd11-63fb37464fb2`.
- **Shortcuts Created:**
  - Desktop shortcut (`createDesktopShortcut: "always"`): `%USERPROFILE%\Desktop\LESOFT.lnk` (or Public Desktop if installed per-machine).
  - Start Menu shortcut (`createStartMenuShortcut: true`, `shortcutName: "LESOFT"`): `%APPDATA%\Microsoft\Windows\Start Menu\Programs\LESOFT.lnk` (or All Users Start Menu if per-machine).
- **Exact Targets Removed During Uninstall:**
  1. **`customUnInstall` macro ([build/uninstall.nsh](file:///f:/Code/Leading-Edge-integration/LE-SOFT/build/uninstall.nsh#L8-L19)):** Executes first in `Section "un.Uninstall"`:
     - `RMDir /r "$APPDATA\le-soft"` (removes `license.json`, `supabase-config.json`, `.field-master-seed.key`, `.device-id`, `.installation-id`, `app.log`, `Local Storage`, `Session Storage`, `IndexedDB`, `lesoft_offline.db*`, `lesoft_durable_outbox.db*`, `lesoft_durable_uploads.db*`, `upload_staging\`, caches).
     - `DeleteRegKey HKCU "Software\le-soft"`
     - `DeleteRegKey HKCU "Software\LESOFT"`
  2. **Standard NSIS Uninstaller (`uninstaller.nsh`):**
     - Checks app isn't running (`un.checkAppRunning`), then runs `RMDir /r $INSTDIR` (removes `LESOFT.exe`, `Uninstall LESOFT.exe`, `resources\*`, Electron binaries).
     - Calls `WinShell::UninstAppUserModelId`, `WinShell::UninstShortcut`, `Delete` for Desktop `LESOFT.lnk` and Start Menu `LESOFT.lnk`, and removes empty Start Menu folder if present.
     - Deletes `${UNINSTALL_REGISTRY_KEY}` (`HKCU\Software\Microsoft\Windows\CurrentVersion\Uninstall\a60505c5-a22e-5544-bd11-63fb37464fb2`, or `HKLM` equivalent in per-machine installs) and `${INSTALL_REGISTRY_KEY}` (`HKCU\Software\a60505c5-a22e-5544-bd11-63fb37464fb2`).
  3. **Behavioral Watchpoint:** Because `build/uninstall.nsh` invokes `RMDir /r "$APPDATA\le-soft"` unconditionally inside `customUnInstall` before `uninstaller.nsh`'s `--delete-app-data` / `SetShellVarContext current` block, explicitly verify clean `$APPDATA\le-soft` removal in per-user mode AND verify zero collateral deletions in `$APPDATA`, `$LOCALAPPDATA`, `$DESKTOP`, and unrelated registry hives.

---

## 2. Step-by-Step Reproducible VM Test Procedure (Steps 1–12)

> [!TIP]
> You can copy the entire gitignored folder `F:\Code\Leading-Edge-integration\LE-SOFT\release\qa2_nsis_validation_package\` to `C:\QA2-Validation\` inside the disposable VM and run the companion script `Invoke-QA2NsisVmChecks.ps1` at each checkpoint (`-Phase PreFlight`, `-Phase PostInstall`, `-Phase LaunchShortcut`, `-Phase PostUninstall`).

### Step 1 — Take Clean Disposable VM Snapshot & Run Pre-Flight Check
1. Boot a clean Windows 10 or Windows 11 VM (`x64`). Confirm Tailscale is **not** connected to `100.88.85.6` and create a clean VM canary marker on Desktop (e.g., `C:\Users\<vmuser>\Desktop\vm-unrelated-canary.txt`) to verify uninstall does not touch unrelated user files.
2. **Create a hypervisor snapshot** named `pre-qa2-nsis-baseline` BEFORE copying or running the installer.
3. Verify the VM has zero pre-existing LESOFT artifacts (`Invoke-QA2NsisVmChecks.ps1 -Phase PreFlight -WorkDir C:\QA2-Validation`), confirming:
   - `%APPDATA%\le-soft` does not exist.
   - `%LOCALAPPDATA%\Programs\LESOFT` and `C:\Program Files\LESOFT` do not exist.
   - Zero `LESOFT` / `a60505c5-a22e-5544-bd11-63fb37464fb2` keys in `HKCU` or `HKLM` Uninstall hives.
   - `[Environment]::GetEnvironmentVariable('NODE_PATH', ...)` is empty across `Process`, `User`, and `Machine`.

### Step 2 — Copy & Verify QA2 Installer Inside the VM
1. Copy `release\qa2_nsis_validation_package\` (containing `LESOFT-Setup-1.9.2-QA2.exe`) to `C:\QA2-Validation\` inside the VM.
2. Verify hash, byte length, and file metadata in PowerShell:
   ```powershell
   $exe = "C:\QA2-Validation\LESOFT-Setup-1.9.2-QA2.exe"
   $item = Get-Item $exe
   $sha = (Get-FileHash $exe -Algorithm SHA256).Hash
   [pscustomobject]@{
     Bytes = $item.Length
     ExpectedBytes = 182733707
     SHA256 = $sha
     Match = ($sha -eq "DC04037456C27A92854346356CB6518D8562EB1C57D354DFE525877666438134" -and $item.Length -eq 182733707)
     FileVersion = $item.VersionInfo.FileVersion
     ProductName = $item.VersionInfo.ProductName
   } | Format-List
   ```
   **Acceptance:** `Match = True`, `FileVersion = 1.9.2`, `ProductName = LESOFT`.

### Step 3 — Perform Actual NSIS GUI Installation
1. Double-click `C:\QA2-Validation\LESOFT-Setup-1.9.2-QA2.exe` (or launch via Explorer / `Start-Process -Wait -PassThru` to capture exact installer exit code) inside the VM desktop session.
2. Complete the actual assisted NSIS wizard interactively:
   - License screen (`LICENSE.txt`): click **I Agree**.
   - Choose Installation Options (if prompted, record whether per-user `"Only for me"` default or all-users is selected; default QA baseline is per-user `%LOCALAPPDATA%\Programs\LESOFT`).
   - Destination Folder: accept default (`%LOCALAPPDATA%\Programs\LESOFT`) and click **Install**.
   - Completion page: **uncheck** `"Run LESOFT"` on the Finish page so Step 7 tests launching strictly via the created Windows shortcut. Capture screenshot `VM-01_nsis_wizard_complete.png`.
3. Record any SmartScreen prompt, UAC prompt, warning dialog, and exact installer process exit code (`ExitCode = 0` expected).

### Step 4 — Verify Installed Files & Executable Checksum
1. Run `.\Invoke-QA2NsisVmChecks.ps1 -Phase PostInstall -WorkDir C:\QA2-Validation` (or inspect `$INSTDIR`):
   - Verify presence of:
     - `LESOFT.exe`
     - `Uninstall LESOFT.exe`
     - `resources\app.asar`
     - `resources\app-update.yml`
     - `resources\app.asar.unpacked\node_modules\better-sqlite3\build\Release\better_sqlite3.node`
   - Verify SHA-256 of installed binaries:
     - Installed `LESOFT.exe` SHA-256 == `69F038E3F328B8F39B6C207F686A08FCBFE9CB3325D13AA3F37237B7DC6D9755`
     - Installed `resources\app.asar` SHA-256 == `518F9ADE120CA77B0A21360463118B550D9531FE4389C7307F1D3DA849C12738`

### Step 5 — Inspect Windows Uninstall & Install Registry Entries
Confirm registry registration (`HKCU` for per-user install; also inspect `HKLM` / `WOW6432Node` cleanly):
- Uninstall key: `HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\a60505c5-a22e-5544-bd11-63fb37464fb2`
  - `DisplayName`: `LESOFT 1.9.2`
  - `DisplayVersion`: `1.9.2`
  - `Publisher`: `Leading Edge`
  - `UninstallString`: `"<INSTDIR>\Uninstall LESOFT.exe" /currentuser`
  - `QuietUninstallString`: `"<INSTDIR>\Uninstall LESOFT.exe" /currentuser /S`
- Install tracking key: `HKCU:\Software\a60505c5-a22e-5544-bd11-63fb37464fb2`
  - `InstallLocation` == `<INSTDIR>`
  - `ShortcutName` == `LESOFT`
- Capture screenshot `VM-02_apps_and_features_registered.png` showing `LESOFT 1.9.2` in Windows **Settings -> Apps -> Installed apps**.

### Step 6 — Verify Start Menu & Desktop Shortcuts
Inspect both `.lnk` shortcuts via `WScript.Shell`:
1. Start Menu: `$env:APPDATA\Microsoft\Windows\Start Menu\Programs\LESOFT.lnk`
2. Desktop: `$env:USERPROFILE\Desktop\LESOFT.lnk`
Verify for both:
- `Exists == True`
- `TargetPath == <INSTDIR>\LESOFT.exe`
- `WorkingDirectory == <INSTDIR>` (or valid install root)
- `Arguments` empty (no `--inspect` / `--remote-debugging-port` flags, which would trigger `lockout.ts` in packaged mode)
Capture screenshot `VM-03_desktop_and_start_menu_shortcuts.png`.

### Step 7 — Launch LESOFT Through Installed Shortcut Without `NODE_PATH`
1. Verify `NODE_PATH` is unset (`Process`, `User`, `Machine`), and ensure `LE_SOFT_ENVIRONMENT`, `NODE_ENV`, and `ELECTRON_RUN_AS_NODE` are unset for genuine cold boot.
2. Launch LESOFT **by invoking the Desktop or Start Menu `.lnk`** (`Invoke-Item "$env:USERPROFILE\Desktop\LESOFT.lnk"` or double-clicking the Desktop icon), **NOT** `release\win-unpacked\LESOFT.exe` directly.
3. Confirm `LESOFT.exe` stays alive (`HasExited == False`, native `MainWindowHandle != 0`), its parent/binary path is `<INSTDIR>\LESOFT.exe`, and no Node/Electron `Cannot find module` or JS popup errors appear.

### Step 8 — Verify Expected Activation / Login Screen & Local Initialization
1. In the launched clean VM (with no pre-existing `%APPDATA%\le-soft\license.json`), verify `App.tsx` renders the **Software Activation** (`LicenseGate`) screen showing a deterministic Machine ID (`LE-XXXX-XXXX-XXXX`). Capture screenshot `VM-04_installed_shortcut_activation_screen.png`.
2. Inspect `%APPDATA%\le-soft` after ~10 seconds to confirm local engine initialization (`Invoke-QA2NsisVmChecks.ps1 -Phase LaunchShortcut`):
   - `app.log` exists and shows `IPC handlers registered`, `Window created call done`, `Offline DB ready`, `Background services registered` (with **no** fatal uncaught errors).
   - `lesoft_offline.db`, `lesoft_durable_outbox.db`, `lesoft_durable_uploads.db` initialized in SQLite WAL mode.
   - `.field-master-seed.key`, `.device-id`, `.installation-id` present.

### Step 9 — Optional Further Checks (Disposable Staging Services Only — Never Production)
1. **Strict Guard:** Do **not** activate with a production license or configure production endpoints (`100.88.85.6`, `192.168.1.14`, `ildkkgjrolcjijwfokek.supabase.co`, `db.lenas.me`, `storage.lenas.me`).
2. To verify authenticated login, Dashboard, `NASConnectionManager`, and catalog/order screens through the installed binary inside the VM:
   - Export **`LE_SOFT_ENVIRONMENT=staging`** before launching the shortcut, supply a disposable cloned PostgreSQL/PostgREST endpoint + loopback auth/staging service configured via `disposable-staging-supabase-config.template.json`, and use a test-only staging license/user.
   - Verify Login -> `#/dashboard`, NAS Connection badge, `#/make/products` (`80` catalog products intact, `2331` quarantined, `2200–2217` unpriced), `#/make/track` (`0` `PGRST200` errors), and SQLite `lesoft_offline.db` / `lesoft_durable_outbox.db` activity.
   - Capture screenshot `VM-05_disposable_staging_login_dashboard.png`.
3. Close LESOFT cleanly from the window close button (`ExitCode = 0`) and wait 5 seconds for `before-quit` flush/exit (`Get-Process LESOFT -ErrorAction SilentlyContinue` returns empty).

### Step 10 — Uninstall Through Windows' Normal Uninstall Interface
1. Open **Windows Settings -> Apps -> Installed apps** (or Control Panel **Programs and Features**), locate **`LESOFT 1.9.2`**, and click **Uninstall** -> complete the NSIS uninstaller GUI wizard cleanly.
2. Record any errors/prompts and take screenshot `VM-06_windows_uninstall_complete.png`. *(Never click "delete folder manually"; use Windows UI uninstaller only.)*

### Step 11 — Verify Application-Data, Registry, Shortcut & Collateral Cleanup
Run `.\Invoke-QA2NsisVmChecks.ps1 -Phase PostUninstall -WorkDir C:\QA2-Validation -ExpectedInstallDir "<INSTDIR>"` and confirm every item:
- `<INSTDIR>` (`%LOCALAPPDATA%\Programs\LESOFT`) removed (`Exists == False`, or only empty/in-use lock flagged as defect).
- Desktop shortcut `%USERPROFILE%\Desktop\LESOFT.lnk` removed (`Exists == False`).
- Start Menu shortcut `%APPDATA%\Microsoft\Windows\Start Menu\Programs\LESOFT.lnk` removed (`Exists == False`).
- Registry keys removed (`Exists == False` for all):
  - `HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\a60505c5-a22e-5544-bd11-63fb37464fb2`
  - `HKCU:\Software\a60505c5-a22e-5544-bd11-63fb37464fb2`
  - `HKCU:\Software\le-soft`
  - `HKCU:\Software\LESOFT`
- `%APPDATA%\le-soft` removed (`Exists == False`, matching `build/uninstall.nsh` `RMDir /r "$APPDATA\le-soft"`).
- **Collateral Safety:** Confirm Desktop canary file `vm-unrelated-canary.txt`, `%APPDATA%\Microsoft\Windows\Start Menu\Programs` siblings, and `%LOCALAPPDATA%\Programs` siblings remain intact (`Exists == True`).
Capture screenshot `VM-07_post_uninstall_cleanup_verified.png`.

### Step 12 — Record Screenshots, Sanitized Logs & Exit Codes
Collect from `C:\QA2-Validation\evidence\`:
- `qa2-nsis-vm-results.json` (hashes, registry state, shortcut target inspection, cleanup assertions, exit codes)
- Sanitized `app.log` copy (**verify zero JWTs, `eyJ...` tokens, license keys, API keys, service keys, passwords, or private IPs before attaching**)
- Screenshots `VM-01` through `VM-07`
- Revert the VM to snapshot `pre-qa2-nsis-baseline` once evidence is exported off the VM.
- Update [LE-SOFT-1.9.2-FULL-APPLICATION-QA-REPORT.md](file:///f:/Code/Leading-Edge-integration/LE-SOFT/release/LE-SOFT-1.9.2-FULL-APPLICATION-QA-REPORT.md) with actual observed results (`PASS` only if Steps 1–12 succeed cleanly end-to-end; otherwise `FAIL` with defect description).
