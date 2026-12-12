# RC1 Installer Build & Verification Report (`1.9.2-rc.1`)

**Build & Inspection Date:** `2026-11-27` (`Asia/Dhaka` / UTC+06:00)  
**Source Workspace:** `F:\Code\Leading-Edge-phase1c4-jwt\LE-SOFT` (branch `chore/phase1c4-jwt-fail-closed`, baseline `05af3c7355a2e24fe0365430035befecc004ffc3`)  
**Evidence Files:**  
- [rc1-build-and-asar-verification.json](file:///F:/Code/Leading-Edge-phase1c4-jwt/LE-SOFT/artifacts/release/rc1-predeployment/rc1-build-and-asar-verification.json)  
- [rc1-predeployment-checksums.sha256](file:///F:/Code/Leading-Edge-phase1c4-jwt/LE-SOFT/artifacts/release/rc1-predeployment/rc1-predeployment-checksums.sha256)

---

## 1. Packaging Configuration & Build Method

- **Configuration Inspected:** [package.json](file:///F:/Code/Leading-Edge-phase1c4-jwt/LE-SOFT/package.json#L102-L158) (`appId: com.leadingedge.lesoft`, `productName: LESOFT`, `files: ["resource/**/*", "core/**/*"]`, `afterPack: ./afterPack.cjs`, `nsis.include: build/uninstall.nsh`), [build-electron.cjs](file:///F:/Code/Leading-Edge-phase1c4-jwt/LE-SOFT/build-electron.cjs), [scripts/build-electron-main.cjs](file:///F:/Code/Leading-Edge-phase1c4-jwt/LE-SOFT/scripts/build-electron-main.cjs), and [build/uninstall.nsh](file:///F:/Code/Leading-Edge-phase1c4-jwt/LE-SOFT/build/uninstall.nsh).
- **Non-Junction Staging Rationale:** In `F:\Code\Leading-Edge-phase1c4-jwt\LE-SOFT`, `node_modules` is an NTFS `Junction` (`ReparsePoint`) targeting `F:\Code\Leading-Edge-integration\LE-SOFT\node_modules`. Building `electron-builder` directly across a junction drops packaged `node_modules` entries inside `app.asar`.
- **Clean Rebuild Execution:**
  1. Staged branding assets (`../icon.ico`, `../header.bmp`, `../Sidebar Image.bmp`), source trees (`src`, `public`, `electron`, `scripts`, `build`, `Logo`), and a real dereferenced `node_modules` directory into an isolated temporary folder, setting `"version": "1.9.2-rc.1"` strictly in the staged `package.json` (leaving workspace `package.json` untouched).
  2. Compiled fresh frontend assets via `vite build` (`2,797` modules, `11.57s`) and verified main-bundle esbuild output (`core/app-main.cjs`: `7,861,349` B, SHA-256 `4137DE33F28A844883D9AA404B0EAD55FC2323FDD8C1E70D5B594BBED2B0F9E2`; `core/preload.cjs`: `41,786` B, SHA-256 `D39D54989282953F98655356E12DA38E09E4D2B075D4B3F39C266279CD4F302E`; `core/main.cjs`: `761` B, SHA-256 `1019E3633156FE1A51485049FE488C100057DED1923718B7E80E791E146FE303`) exact byte-for-byte into the staged `core/`.
  3. Executed `electron-builder --win nsis --publish never -c.win.artifactName=LESOFT-Setup-1.9.2-RC1.${ext}` (`electron-builder 26.15.3`, `electron 40.10.2`), writing outputs exclusively to `release/LESOFT-Setup-1.9.2-RC1.exe`, `release/LESOFT-Setup-1.9.2-RC1.exe.blockmap`, and `release/latest-rc1.yml` without modifying frozen baseline [LESOFT-Setup-1.9.2.exe](file:///F:/Code/Leading-Edge-phase1c4-jwt/LE-SOFT/release/LESOFT-Setup-1.9.2.exe) or `release/latest.yml`.

---

## 2. Independent NSIS Extraction & `app.asar` Verification (`Isolated Artifact Verified`)

Extracted `release/LESOFT-Setup-1.9.2-RC1.exe` using `7za.exe` and unpacked `resources\app.asar` via `@electron/asar` in a disposable temp folder:

| Artifact / Property | Observed Value | Status / Verification |
|---|---|---|
| **Rebuilt Installer** (`release/LESOFT-Setup-1.9.2-RC1.exe`) | `182,739,236` B \| `83B41983FF6D0D0AE7962BE2B1163C268A0FE4434FCD7E4AD07F7ED71D6E943B` | Built from latest branch source; `FileVersion`/`ProductVersion`: `1.9.2-rc.1` |
| **Installer Blockmap** (`LESOFT-Setup-1.9.2-RC1.exe.blockmap`) | `191,283` B \| `7851374763B6E30A18F3538BB64754D59CCCECC485053BE45A65F2772874C72F` | Updated alongside RC1 `.exe` |
| **Update Manifest** (`release/latest-rc1.yml`) | `354` B \| `02A153D38D154D5C158C84A8251EF085D9B525A96F44991A65360D98658ACC8D` | References `LESOFT-Setup-1.9.2-RC1.exe` (`version: 1.9.2-rc.1`) |
| **Extracted `resources\app.asar`** | `232,984,740` B \| `9A10B57EE6935A272FC36B536071E1C13F8D2D3A2BE255323DA18EF16F046BBE` | Contains `package.json` `{"name":"le-soft","version":"1.9.2-rc.1"}`, `resource/index.html`, and **`317`** `node_modules` packages |
| **Bundled `core/app-main.cjs` inside `app.asar`** | `7,861,349` B \| `4137DE33F28A844883D9AA404B0EAD55FC2323FDD8C1E70D5B594BBED2B0F9E2` | **`matchesWorkspaceMainBundle: true`** (exact match with latest source bundle) |
| **Bundled `core/preload.cjs` inside `app.asar`** | `41,786` B \| `D39D54989282953F98655356E12DA38E09E4D2B075D4B3F39C266279CD4F302E` | **`matchesWorkspacePreloadBundle: true`** |
| **Bundled `core/main.cjs` inside `app.asar`** | `761` B \| `1019E3633156FE1A51485049FE488C100057DED1923718B7E80E791E146FE303` | **`matchesWorkspaceEntryShim: true`** |
| **Bundled `LESOFT.exe` & Native ABI `143`** | `214,343,680` B \| `7506757B8B988A4156D787F561F6D10E241510C11F0B5278F15DA00DBCE9D75E`; `better_sqlite3.node` (`1,919,488` B) | Node-mode check via `app.asar`: `{"abi":"143","sqlite":1,"sharp":"0.35.5","bcryptHashLen":60,"mysql2Ok":true,"updaterOk":true}`; isolated `--user-data-dir` cold GUI boot alive after `5s` |
| **Embedded Secret Scan (`core/app-main.cjs`)** | `1` public JWT (`{"iss":"supabase","ref":"ildkkgjrolcjijwfokek","role":"anon"}`), `0` `service_role` JWTs | Clean (`27` string hits of `service_role` are denial error strings and config stripping) |
| **Preserved Baseline `LESOFT-Setup-1.9.2.exe`** | `182,737,016` B \| `FC0596C0F21899000E8D9799339B2F91DA7779B30C75BDC87111F156784788D8` | **`untouched: true`** (byte-identical baseline preserved) |

---

## 3. Code Signing Status (`BLOCKED_UNSIGNED`)

Output from `.\scripts\sign-and-stage-pilot.ps1 -Mode Audit` and `Get-AuthenticodeSignature`:

- **`SIGNTOOL_X64`:** `C:\Program Files (x86)\Windows Kits\10\bin\10.0.26100.0\x64\signtool.exe` (available)
- **`CODE_SIGNING_CERT_COUNT`:** **`0`** (no code-signing certificate present in `Cert:\CurrentUser\My` or `Cert:\LocalMachine\My`)
- **`LESOFT-Setup-1.9.2-RC1.exe` Authenticode:** **`NotSigned`** -> **`BLOCKED_UNSIGNED`**
- **Extracted `LESOFT.exe` Authenticode:** **`NotSigned`** -> **`BLOCKED_UNSIGNED`**
- **`LESOFT-Setup-1.9.2.exe` (Baseline) Authenticode:** **`NotSigned`** (`FC0596C0...` untouched)

**Distribution Decision:** Installer binary parity is **resolved**, but fleet distribution remains **BLOCKED (`BLK-05`)** until signed with a valid organizational Authenticode certificate + RFC 3161 timestamp (`-Mode Sign`) and cleared through the disposable VM lifecycle gate (`BLK-09`). Single-workstation pilot execution on `ws-pilot-01` additionally requires explicit IT written SmartScreen exception plus manifest SHA-256 verification.
