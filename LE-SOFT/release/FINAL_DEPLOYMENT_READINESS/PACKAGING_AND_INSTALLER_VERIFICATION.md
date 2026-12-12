# Packaging & Installer Verification — LE-SOFT (`1.9.2-rc.1`)

**Reconciled Date:** `2026-11-25` (`Asia/Dhaka` / UTC+06:00)  
**Target Workspace:** `F:\Code\Leading-Edge-phase1c4-jwt\LE-SOFT`  
**Artifact Inspected:** [`release/LESOFT-Setup-1.9.2-RC1.exe`](file:///F:/Code/Leading-Edge-phase1c4-jwt/LE-SOFT/release/LESOFT-Setup-1.9.2-RC1.exe)  
**Preserved Baseline:** [`release/LESOFT-Setup-1.9.2.exe`](file:///F:/Code/Leading-Edge-phase1c4-jwt/LE-SOFT/release/LESOFT-Setup-1.9.2.exe) *(untouched byte-for-byte)*

---

## 1. Authoritative Build Digests & Metadata

| Artifact | Size (Bytes) | Verified `SHA-256` | Metadata / Status |
|---|---|---|---|
| `release/LESOFT-Setup-1.9.2-RC1.exe` | `182,737,122` | `3EED9FE917FA142E214E7BC5163CD2E554FE6C9297AF22E0CE3D94D073827CD4` | **`NotSigned`** (`ProductVersion: 1.9.2.0`, `FileVersion: 1.9.2-rc.1`) |
| `release/LESOFT-Setup-1.9.2-RC1.exe.blockmap` | `191,280` | `65F4AD2979ECB603081A1CB46E2355009AA71E7876A1FA7A98C1EF982242EF6C` | Matches RC1 NSIS build |
| `release/latest-rc1.yml` | `354` | `C537208071CF694311B3FD657FEBB1E3DFDA4A73B2F9E9CD04A9A057EAFE512F` | RC1 metadata YAML |
| `core/app-main.cjs` | `7,843,797` | `2C2EA656240E83E1A380DBF532F0EA02558332A5C0B0072A1EF726E8EC16A92C` | Rebuilt `2026-11-26` (Phase A + Ecosystem Integration Remediation fixes); **`LESOFT-Setup-1.9.2-RC1.exe` above predates this rebuild & requires RC1 repackaging before rollout** |
| `core/preload.cjs` | `41,786` | `D39D54989282953F98655356E12DA38E09E4D2B075D4B3F39C266279CD4F302E` | Preload bridge |
| `build/uninstall.nsh` | `1,143` | `FC8B0697C7F971B21A46D886DFDFF9EB3AA5E82EF4F6A1ACE8426370F38F35CC` | Compiled cleanly by `makensis`; wraps `$APPDATA\le-soft` & HKCU wipe inside `${ifNot} ${isUpdated}` ... `${endIf}` |
| `release/LESOFT-Setup-1.9.2.exe` *(Baseline)* | `182,737,016` | `FC0596C0F21899000E8D9799339B2F91DA7779B30C75BDC87111F156784788D8` | **`NotSigned`** (`1.9.2` preserved byte-for-byte) |

---

## 2. Worktree Junction Dependency Trap Prevention & `userData` Path Observation

- **Junction Mitigation:** In `F:\Code\Leading-Edge-phase1c4-jwt\LE-SOFT`, `node_modules` is a Windows junction (`ReparsePoint`). Staging non-junction `node_modules` into a temporary build dir restored all **`283`** dependencies inside `app.asar` (matching `1.9.2` baseline `283`, whereas building directly inside the junction dropped packages to `48`).
- **Observed Packaged `app.asar` Identity (`userData` Path Nuance):** Extracting `resources\app.asar\package.json` from `LESOFT-Setup-1.9.2-RC1.exe` directly showed `{"name":"le-soft","version":"1.9.2-rc.1"}`. Consequently:
  1. Packaged `1.9.2-rc.1` resolves Electron `app.getPath('userData')` via `name: "le-soft"` to **`%APPDATA%\le-soft`**, matching `build/uninstall.nsh`'s `RMDir /r "$APPDATA\le-soft"`.
  2. Existing `electron/supabase.ts` legacy config migration also retains read-only fallback support for **`%APPDATA%\LESOFT\supabase-config.json`** (where older `12-Nov-26` host state exists on this workstation).
  3. On in-place upgrades (`1.9.2 -> 1.9.2-rc.1`), `${ifNot} ${isUpdated}` preserves both `%APPDATA%\le-soft` and `%APPDATA%\LESOFT`; manual uninstall removes `$APPDATA\le-soft` cleanly without touching unrelated files.

---

## 3. Verified Non-Mutating Payload & Cold Boot Checks (`2026-11-25`)

Using isolated `7za.exe` extraction (`NoSpaces` & `Install With Spaces` temp dirs) and Chromium `--user-data-dir` isolation:
1. `ProductVersion: 1.9.2.0`, `FileVersion: 1.9.2-rc.1`, `RC1_ASAR_PKG: {"name":"le-soft","version":"1.9.2-rc.1"}`, `283` packages matching `1.9.2`.
2. Packaged `LESOFT.exe` native runtime check: `{"sqlite":1,"sharp":"0.35.5","bcryptHashLen":60,"mysql2Ok":true,"updaterOk":true}`.
3. `0` embedded `service_role` JWTs; Phase A `MediaProtocolService`, `get-audit-log`, `mark-customization-paid`, and `ipc-handlers` hardening compiled inside `core/app-main.cjs`.
4. Cold isolated GUI boot (`--user-data-dir` with inherited `ELECTRON_RUN_AS_NODE` cleared) remained alive across `6.5s` cleanly in both `NoSpaces` and `Install With Spaces` paths.

---

## 4. Explicit Release Acceptance Gap (`BLK-09`: Genuine Disposable Windows Installer Lifecycle)

> [!CAUTION]
> **OUTSTANDING ACCEPTANCE GAP (`BLK-09`):** A **genuine end-to-end Windows NSIS installer lifecycle test** has **NOT** been executed for `LESOFT-Setup-1.9.2-RC1.exe`.
>
> **Why It Could Not Run Safely On This Host:**
> 1. No disposable Windows VM (`Hyper-V` unavailable) or Windows Sandbox (`WindowsSandbox.exe` / `Containers-DisposableClientVM` unavailable) exists on this host.
> 2. Current user profile `sabbi` holds live `%APPDATA%\LESOFT` (`12-Nov-26`) & `%APPDATA%\le-soft` (`22-Nov-26`), and `installer-smoke-test.cjs` / NSIS `/S /currentuser` uses Win32 `SHGetFolderPath` (`$APPDATA`, `$DESKTOP`, `$SMPROGRAMS`), ignoring process `$env:APPDATA` overrides, mutating live HKCU uninstall/shortcut entries and triggering `RMDir /r "$APPDATA\le-soft"` on uninstall.
>
> **Required Pre-Rollout Disposable VM Gate (7 Steps, Following [QA2_ISOLATED_NSIS_VALIDATION_PROCEDURE.md](file:///F:/Code/Leading-Edge-phase1c4-jwt/LE-SOFT/release/QA2_ISOLATED_NSIS_VALIDATION_PROCEDURE.md)):**
> 1. Clean `1.9.2-rc.1` NSIS installation inside an isolated disposable Windows 10/11 VM (`NoSpaces` + shortcut checks).
> 2. Initial GUI launch via Desktop/Start Menu shortcut (`NODE_PATH` unset).
> 3. Login & application data persistence using disposable staging credentials only (never production keys).
> 4. In-place upgrade from frozen baseline `LESOFT-Setup-1.9.2.exe` (`FC0596C0...`) -> `LESOFT-Setup-1.9.2-RC1.exe` (`3EED9FE9...`).
> 5. Empirical verification that disposable workstation profile (`%APPDATA%\le-soft` and legacy `%APPDATA%\LESOFT` if present) + HKCU state survive the upgrade intact (`${ifNot} ${isUpdated}`).
> 6. Full Windows Apps & Features / NSIS uninstallation verifying removal of `$INSTDIR`, shortcuts, LE-SOFT registry keys, and `$APPDATA\le-soft` while unrelated collateral canaries survive untouched.
> 7. Clean RC1 reinstallation and recovery verification after uninstall.
>
> **Code Signing (`BLK-05`):** Both `LESOFT-Setup-1.9.2-RC1.exe` and `LESOFT.exe` remain **`NotSigned`** under `Get-AuthenticodeSignature`; organizational Authenticode signing is mandatory before broad distribution (single-pilot `ws-pilot-01` requires documented IT exception).
