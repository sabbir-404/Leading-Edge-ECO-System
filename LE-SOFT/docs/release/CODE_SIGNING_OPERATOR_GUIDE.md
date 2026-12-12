# LE-SOFT `1.9.2-rc.1` Authenticode Code Signing Operator Guide (`BLK-05`)

- **Date:** 2026-11-27
- **Blocker:** `BLK-05` (Installer & Binary Code Signing — Currently `NotSigned`)
- **Workspace:** `F:\Code\Leading-Edge-phase1c4-jwt\LE-SOFT` (`chore/phase1c4-jwt-fail-closed`)
- **Status:** **`BLOCKED`** *(No organizational code-signing certificate installed on current workstation; `CODE_SIGNING_CERT_COUNT=0`)*

> [!CAUTION]
> **Hard Policy Rules:**
> - **Never** bypass Authenticode signing using a self-signed certificate as a substitute for organizational code signing.
> - **Never** sign, rebuild, rename, or overwrite the frozen production baseline installer [LESOFT-Setup-1.9.2.exe](file:///F:/Code/Leading-Edge-phase1c4-jwt/LE-SOFT/release/LESOFT-Setup-1.9.2.exe) (`fc0596c0f21899000e8d9799339b2f91da7779b30c75bdc87111f156784788d8`).
> - Execute signing **only** on an authorized operator machine holding the organizational Authenticode certificate.

---

## 1. Exact Signing Requirements

1. **Tooling:** Windows Kits 10 x64 `signtool.exe` (verified present on build host at `C:\Program Files (x86)\Windows Kits\10\bin\10.0.26100.0\x64\signtool.exe`).
2. **Algorithms:** SHA-256 file digest (`/fd SHA256`) and SHA-256 RFC 3161 timestamp digest (`/td SHA256`).
3. **Timestamping:** Mandatory RFC 3161 trusted timestamp server (`/tr http://timestamp.digicert.com` or organizational CA's RFC 3161 URL) so signatures remain valid after certificate expiration.
4. **Target Scope (Outer Installer vs Inner Electron Executables):**
   - Inspection of [scripts/sign-and-stage-pilot.ps1](file:///F:/Code/Leading-Edge-phase1c4-jwt/LE-SOFT/scripts/sign-and-stage-pilot.ps1#L50-L67) confirms **`-Mode Sign` signs ONLY `$InstallerPath` (`release\LESOFT-Setup-1.9.2-RC1.exe`)** and leaves `release\LESOFT-Setup-1.9.2.exe` untouched (`Audit` checks both read-only; `Sign` writes only to `$InstallerPath`).
   - Inside the current unsigned RC1 package, **both** `LESOFT-Setup-1.9.2-RC1.exe` **and** packed `LESOFT.exe` (`resources` / app binary, `NotSigned` per [rc1-build-and-asar-verification.json](file:///F:/Code/Leading-Edge-phase1c4-jwt/LE-SOFT/artifacts/release/rc1-predeployment/rc1-build-and-asar-verification.json)) are unsigned.
   - **For full fleet trust (`electron-updater` + SmartScreen + internal `.exe` execution):** Sign on a signing build host with `CSC_LINK` / `WIN_CSC_LINK` + `CSC_KEY_PASSWORD` during `electron-builder` (or sign `win-unpacked\LESOFT.exe` + NSIS installer), OR if `BLK-05` pilot gate requires signing the verified RC1 outer installer directly on the certificate holder's station, run `.\scripts\sign-and-stage-pilot.ps1 -Mode Sign -CertificateThumbprint <thumbprint>` and record clearly whether inner `LESOFT.exe` was re-packed signed.

---

## 2. Certificate, EKU & Certificate-Store Requirements

| Requirement | Expected Specification |
|---|---|
| **Certificate Type** | Organizational Code Signing certificate (EV or OV Code Signing issued by a publicly trusted Windows Root CA; SmartScreen reputation strongly favors EV or established OV org certs). |
| **Extended Key Usage (EKU)** | Must include **`Code Signing` (`1.3.6.1.5.5.7.3.3`)**. |
| **Key Usage** | Digital Signature. Private key must be non-exportable or protected inside user/machine store / FIPS hardware token (YubiKey / HSM). |
| **Validity & Chain** | Current system time strictly within `NotBefore .. NotAfter`, complete intermediate chain present, OCSP/CRL reachable from signing host. |
| **Store Location & Permissions** | Installed in `Cert:\CurrentUser\My` (accessible by the interactive signing operator) or `Cert:\LocalMachine\My` (with explicit private-key `Read` / cryptographic use ACL granted to the signing operator account). Verified via `Get-ChildItem Cert:\CurrentUser\My -CodeSigningCert` / `Cert:\LocalMachine\My -CodeSigningCert`. |

---

## 3. Pre-Signing Backup & Audit Procedure

1. Record the pre-signing unsigned RC1 digest and create an immutable local backup **before** invoking `signtool.exe` (since `signtool` modifies the PE header in-place):
   ```powershell
   Set-Location "F:\Code\Leading-Edge-phase1c4-jwt\LE-SOFT"
   .\scripts\sign-and-stage-pilot.ps1 -Mode Audit

   $rc1 = "release\LESOFT-Setup-1.9.2-RC1.exe"
   $backupDir = Join-Path $env:TEMP ("lesoft-presign-backup-" + (Get-Date -Format "yyyyMMdd_HHmmss"))
   New-Item -ItemType Directory -Force -Path $backupDir | Out-Null
   Copy-Item -LiteralPath $rc1 -Destination (Join-Path $backupDir "LESOFT-Setup-1.9.2-RC1.exe.unsigned")
   Get-FileHash -Algorithm SHA256 -LiteralPath "release\LESOFT-Setup-1.9.2.exe", $rc1 | Format-Table -AutoSize
   ```
2. Verify preconditions before signing:
   - `CODE_SIGNING_CERT_COUNT` >= `1`
   - `release\LESOFT-Setup-1.9.2.exe` SHA-256 equals `FC0596C0F21899000E8D9799339B2F91DA7779B30C75BDC87111F156784788D8`
   - Pre-sign `release\LESOFT-Setup-1.9.2-RC1.exe` SHA-256 equals `83B41983FF6D0D0AE7962BE2B1163C268A0FE4434FCD7E4AD07F7ED71D6E943B`

---

## 4. Exact PowerShell Signing Command

Replace `<THUMBPRINT>` with the exact 40-hex thumbprint returned by `-Mode Audit`:

```powershell
.\scripts\sign-and-stage-pilot.ps1 `
  -Mode Sign `
  -InstallerPath "F:\Code\Leading-Edge-phase1c4-jwt\LE-SOFT\release\LESOFT-Setup-1.9.2-RC1.exe" `
  -CertificateThumbprint "<THUMBPRINT>" `
  -TimestampUrl "http://timestamp.digicert.com"
```

Under the hood, [sign-and-stage-pilot.ps1](file:///F:/Code/Leading-Edge-phase1c4-jwt/LE-SOFT/scripts/sign-and-stage-pilot.ps1#L60) executes:
```powershell
& $signtool sign /fd SHA256 /tr $TimestampUrl /td SHA256 /sha1 $CertificateThumbprint $InstallerPath
```
*(Ensure outbound HTTPS/HTTP port 80 access to the RFC 3161 TSA endpoint is permitted from the signing machine; if Digicert is filtered, supply an approved CA RFC 3161 TSA URL via `-TimestampUrl`.)*

---

## 5. Signature & Timestamp Verification Commands

Run **both** PowerShell `Get-AuthenticodeSignature` and Windows Kits `signtool.exe verify /pa /v` after signing:

```powershell
$rc1 = "F:\Code\Leading-Edge-phase1c4-jwt\LE-SOFT\release\LESOFT-Setup-1.9.2-RC1.exe"
$sig = Get-AuthenticodeSignature -LiteralPath $rc1
$sig | Format-List Status, StatusMessage, SignerCertificate, TimeStamperCertificate
if ($sig.Status -ne 'Valid') { throw "Authenticode verification failed: $($sig.Status)" }
if (-not $sig.TimeStamperCertificate) { throw "Missing RFC 3161 TimeStamperCertificate!" }

$signtool = Get-ChildItem 'C:\Program Files (x86)\Windows Kits\10\bin' -Filter 'signtool.exe' -Recurse |
  Where-Object { $_.FullName -match '\\x64\\signtool\.exe$' } |
  Select-Object -First 1 -ExpandProperty FullName
& $signtool verify /pa /v $rc1
```

Expected:
- `Status : Valid`
- Non-null `TimeStamperCertificate` with SHA-256 timestamp counter-signature
- `signtool verify /pa /v` exits `0` (`Successfully verified`)
- Frozen baseline `release\LESOFT-Setup-1.9.2.exe` still hashes to `FC0596C0F21899000E8D9799339B2F91DA7779B30C75BDC87111F156784788D8`.

---

## 6. Post-Signing SHA-256 Recording Procedure (`Mandatory`)

Because Authenticode embeds the signature block inside `LESOFT-Setup-1.9.2-RC1.exe`, its SHA-256 digest and byte size **will change** upon signing. Notice [sign-and-stage-pilot.ps1](file:///F:/Code/Leading-Edge-phase1c4-jwt/LE-SOFT/scripts/sign-and-stage-pilot.ps1#L70-L75) `-Mode PilotPreflight` enforces an exact match against `ARTIFACT_AND_PATCH_MANIFEST.sha256`! After signing cleanly:

1. Compute new SHA-256 of signed `release\LESOFT-Setup-1.9.2-RC1.exe` (and re-run `electron-builder` blockmap / `latest-rc1.yml` update if updater metadata is distributed).
2. Update the `release/LESOFT-Setup-1.9.2-RC1.exe` line (and `latest-rc1.yml` / `.blockmap` if regenerated) in **both**:
   - [ARTIFACT_AND_PATCH_MANIFEST.sha256 (Final Deployment Readiness)](file:///F:/Code/Leading-Edge-phase1c4-jwt/LE-SOFT/release/FINAL_DEPLOYMENT_READINESS/ARTIFACT_AND_PATCH_MANIFEST.sha256)
   - [ARTIFACT_AND_PATCH_MANIFEST.sha256](file:///F:/Code/Leading-Edge-phase1c4-jwt/LE-SOFT/release/ARTIFACT_AND_PATCH_MANIFEST.sha256)
   - [rc1-predeployment-checksums.sha256](file:///F:/Code/Leading-Edge-phase1c4-jwt/LE-SOFT/artifacts/release/rc1-predeployment/rc1-predeployment-checksums.sha256)
3. Re-run preflight verification:
   ```powershell
   .\scripts\sign-and-stage-pilot.ps1 -Mode Audit
   .\scripts\sign-and-stage-pilot.ps1 -Mode PilotPreflight
   ```
   Confirm `SIG_STATUS=Valid` and `PILOT_INSTALLER_SHA256_OK=<new_hash>`.

---

## 7. Rollback Procedure if Signing Fails

If `signtool.exe` exits non-zero, RFC 3161 timestamping times out mid-write, or `Get-AuthenticodeSignature` returns anything other than `Valid`:

1. Restore the unsigned pre-sign backup immediately:
   ```powershell
   Copy-Item -Force -LiteralPath (Join-Path $backupDir "LESOFT-Setup-1.9.2-RC1.exe.unsigned") -Destination "F:\Code\Leading-Edge-phase1c4-jwt\LE-SOFT\release\LESOFT-Setup-1.9.2-RC1.exe"
   ```
2. Verify restored hash equals `83B41983FF6D0D0AE7962BE2B1163C268A0FE4434FCD7E4AD07F7ED71D6E943B`.
3. Verify frozen baseline `release\LESOFT-Setup-1.9.2.exe` equals `FC0596C0F21899000E8D9799339B2F91DA7779B30C75BDC87111F156784788D8`.
4. Keep `BLK-05` **`BLOCKED`**; do not proceed to fleet distribution (`Session 5`) with a corrupt or partially signed binary.
