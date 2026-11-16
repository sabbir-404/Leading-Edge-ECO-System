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

## 1. Static Uninstaller & Packaging Specification (`build/uninstall.nsh` + `uninstaller.nsh` + `package.json`)

From static inspection of [package.json](file:///f:/Code/Leading-Edge-integration/LE-SOFT/package.json#L101-L157), [build/uninstall.nsh](file:///f:/Code/Leading-Edge-integration/LE-SOFT/build/uninstall.nsh#L1-L19), [builder-debug.yml](file:///f:/Code/Leading-Edge-integration/LE-SOFT/release/builder-debug.yml), `app-builder-lib/templates/nsis/multiUser.nsh`, and `app-builder-lib/templates/nsis/uninstaller.nsh`:

- **Installer Mode:** Assisted GUI (`oneClick: false`, `allowToChangeInstallationDirectory: true`, `PAGE_INSTALL_MODE` allowing per-user default or all-users selection), `productName: LESOFT`, `appId: com.leadingedge.lesoft`, NSIS GUID `a60505c5-a22e-5544-bd11-63fb37464fb2`.

### 1.1 Expected LESOFT Files & Directories to Be Deleted
- **Installation Directory (`$INSTDIR`):** `%LOCALAPPDATA%\Programs\LESOFT` (per-user default), `C:\Program Files\LESOFT` (per-machine), or custom `$INSTDIR` via `RMDir /r $INSTDIR` (`LESOFT.exe`, `Uninstall LESOFT.exe`, `resources\app.asar`, `resources\app-update.yml`, unpacked `better_sqlite3.node`, locales, DLLs).
- **User Application Data (`$APPDATA\le-soft`):** Deleted via `RMDir /r "$APPDATA\le-soft"` in [build/uninstall.nsh](file:///f:/Code/Leading-Edge-integration/LE-SOFT/build/uninstall.nsh#L14) (`license.json`, `supabase-config.json`, `.field-master-seed.key`, `.device-id`, `.installation-id`, `app.log`, `Local Storage`, `Session Storage`, `IndexedDB`, `lesoft_offline.db*`, `lesoft_durable_outbox.db*`, `lesoft_durable_uploads.db*`, `upload_staging\`, caches).

### 1.2 Expected LESOFT Shortcuts to Be Deleted
- **Desktop Shortcut (`createDesktopShortcut: "always"`):** `%USERPROFILE%\Desktop\LESOFT.lnk` (per-user) or `%PUBLIC%\Desktop\LESOFT.lnk` (per-machine), removed via `WinShell::UninstShortcut` + `Delete`.
- **Start Menu Shortcut (`createStartMenuShortcut: true`, `shortcutName: "LESOFT"`):** `%APPDATA%\Microsoft\Windows\Start Menu\Programs\LESOFT.lnk` (per-user) or `%ProgramData%\Microsoft\Windows\Start Menu\Programs\LESOFT.lnk` (per-machine), plus empty `MenuDirectory` if created.

### 1.3 Expected LESOFT Registry Keys to Be Deleted
- `HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\a60505c5-a22e-5544-bd11-63fb37464fb2` (or `HKLM:\...` / `WOW6432Node` in per-machine mode)
- `HKCU:\Software\a60505c5-a22e-5544-bd11-63fb37464fb2` (or `HKLM:\...` / `WOW6432Node` in per-machine mode)
- `HKCU:\Software\le-soft` ([build/uninstall.nsh](file:///f:/Code/Leading-Edge-integration/LE-SOFT/build/uninstall.nsh#L17))
- `HKCU:\Software\LESOFT` ([build/uninstall.nsh](file:///f:/Code/Leading-Edge-integration/LE-SOFT/build/uninstall.nsh#L18))

### 1.4 Unrelated Files, Folders & Registry Entries That Must Survive
- `%USERPROFILE%\Desktop\qa2-canary-desktop.txt` (file + SHA-256 unchanged)
- `%APPDATA%\qa2-canary-roaming\` and `canary.txt` (outside `%APPDATA%\le-soft`, SHA-256 unchanged)
- `%LOCALAPPDATA%\qa2-canary-local\` and `canary.txt` (outside LESOFT install/data dirs, SHA-256 unchanged)
- `%APPDATA%\Microsoft\Windows\Start Menu\Programs\qa2-canary-startmenu\` and `canary.txt` (outside LESOFT folder, SHA-256 unchanged)
- `%LOCALAPPDATA%\Programs\qa2-canary-programs\` and `canary.txt` (outside `%LOCALAPPDATA%\Programs\LESOFT`, SHA-256 unchanged)
- `HKCU:\Software\QA2ValidationCanary` (`CanaryToken = "qa2-unrelated-hkcu-canary-v1"`, outside all LESOFT registry keys)
- **Architectural Watchpoint:** In `uninstaller.nsh`, `!insertmacro customUnInstall` ([build/uninstall.nsh](file:///f:/Code/Leading-Edge-integration/LE-SOFT/build/uninstall.nsh#L8-L19)) runs BEFORE `uninstaller.nsh`'s `${if} $installMode == "all"; SetShellVarContext current; ${endif}` block. Verify per-user mode removes `%APPDATA%\le-soft`; if testing per-machine mode separately and `%APPDATA%\le-soft` remains, log it as a defect without altering `build/uninstall.nsh`.

---

## 2. Step-by-Step Reproducible VM Test Procedure (Steps 1–12)

> [!TIP]
> You can copy the entire gitignored folder `F:\Code\Leading-Edge-integration\LE-SOFT\release\qa2_nsis_validation_package\` to `C:\QA2-Validation\` inside the disposable VM and run the companion script `Invoke-QA2NsisVmChecks.ps1` at each checkpoint (`-Phase PreFlight`, `-Phase PostInstall`, `-Phase LaunchShortcut`, `-Phase PostUninstall`).

### Step 1 — Take Clean Disposable VM Snapshot & Run Fail-Closed Pre-Flight Check
1. Boot a clean Windows 10 or Windows 11 VM (`x64`). Confirm Tailscale is **not** connected to `100.88.85.6`.
2. **Create a hypervisor snapshot** named `pre-qa2-nsis-baseline` BEFORE copying or running the installer.
3. Copy `release\qa2_nsis_validation_package\` to `C:\QA2-Validation\` and run:
   `.\Invoke-QA2NsisVmChecks.ps1 -Phase PreFlight -WorkDir C:\QA2-Validation`
   - **Fail-Closed Checks (Runs Before Any Write):** Refuses to run on the developer workstation or source tree; verifies `%APPDATA%\le-soft`, `%LOCALAPPDATA%\Programs\LESOFT`, `C:\Program Files\LESOFT`, LESOFT registry keys (`HKCU`/`HKLM`), Desktop/Start Menu shortcuts, running `LESOFT` processes, and `NODE_PATH` (`Process`/`User`/`Machine`) are all absent/unset, and verifies `LESOFT-Setup-1.9.2-QA2.exe` size (`182,733,707` B) and SHA-256 (`DC040374...`). Aborts immediately if any check fails.
   - **Collateral Canaries Created & Recorded (`qa2-nsis-vm-results.json`):** Once clean VM verification passes, `PreFlight` creates and records exact paths, existence, and SHA-256/string values for all 6 unrelated canaries listed in §1.4 (`Desktop`, `%APPDATA%`, `%LOCALAPPDATA%`, `Start Menu\Programs`, `%LOCALAPPDATA%\Programs`, and `HKCU:\Software\QA2ValidationCanary`).

### Step 2 — Confirm QA2 Installer Integrity Inside the VM
1. Verify `PreFlight` reported `CleanVmVerified: true` and `InstallerVerified: true` (`Bytes = 182733707`, `SHA256 = DC04037456C27A92854346356CB6518D8562EB1C57D354DFE525877666438134`, `FileVersion = 1.9.2`, `ProductName = LESOFT`).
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
Run `.\Invoke-QA2NsisVmChecks.ps1 -Phase PostUninstall -WorkDir C:\QA2-Validation` (automatically uses `DetectedInstallDir` from `PostInstall`) and confirm **`OverallPostUninstallPass == true`**. Both sets of assertions MUST pass:
1. **Expected LESOFT Targets Deleted (`AllLesoftArtifactsGone == true`):**
   - `<DetectedInstallDir>` (`%LOCALAPPDATA%\Programs\LESOFT` or `C:\Program Files\LESOFT`) removed (`Exists == False`).
   - Desktop shortcuts (`%USERPROFILE%\Desktop\LESOFT.lnk` and `%PUBLIC%\Desktop\LESOFT.lnk`) removed (`Exists == False`).
   - Start Menu shortcuts (`%APPDATA%\Microsoft\Windows\Start Menu\Programs\LESOFT.lnk` and `%ProgramData%\...\LESOFT.lnk`) removed (`Exists == False`).
   - Registry keys removed (`Exists == False` for all):
     - `HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\a60505c5-a22e-5544-bd11-63fb37464fb2` (and `HKLM` / `WOW6432Node`)
     - `HKCU:\Software\a60505c5-a22e-5544-bd11-63fb37464fb2` (and `HKLM` / `WOW6432Node`)
     - `HKCU:\Software\le-soft`
     - `HKCU:\Software\LESOFT`
   - `%APPDATA%\le-soft` removed (`Exists == False`, matching `build/uninstall.nsh` `RMDir /r "$APPDATA\le-soft"`).
2. **Collateral Survival Verified (`AllCanariesIntact == true`):**
   - Do **not** declare uninstall passed merely because `$INSTDIR` and `%APPDATA%\le-soft` disappeared. Every canary created in Step 1 (`Desktop` file, `%APPDATA%` dir/file, `%LOCALAPPDATA%` dir/file, `Start Menu\Programs` dir/file, `%LOCALAPPDATA%\Programs` dir/file, and `HKCU:\Software\QA2ValidationCanary\CanaryToken`) must remain `Preserved == true` and `Intact == true` with identical SHA-256 hashes and registry string value.
Capture screenshot `VM-07_post_uninstall_cleanup_verified.png`.

### Step 12 — Record Screenshots, Sanitized Logs & Exit Codes
Collect from `C:\QA2-Validation\evidence\`:
- `qa2-nsis-vm-results.json` (hashes, registry state, shortcut target inspection, cleanup assertions, exit codes)
- Sanitized `app.log` copy (**verify zero JWTs, `eyJ...` tokens, license keys, API keys, service keys, passwords, or private IPs before attaching**)
- Screenshots `VM-01` through `VM-07`
- Revert the VM to snapshot `pre-qa2-nsis-baseline` once evidence is exported off the VM.
- Update [LE-SOFT-1.9.2-FULL-APPLICATION-QA-REPORT.md](file:///f:/Code/Leading-Edge-integration/LE-SOFT/release/LE-SOFT-1.9.2-FULL-APPLICATION-QA-REPORT.md) with actual observed results (`PASS` only if Steps 1–12 succeed cleanly end-to-end; otherwise `FAIL` with defect description).
