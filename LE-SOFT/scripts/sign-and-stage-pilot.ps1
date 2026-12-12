<#
.SYNOPSIS
    Authenticode code-signing workflow and isolated pilot workstation readiness checker (Requirement 8).
.DESCRIPTION
    Discovers Windows Kits signtool.exe, audits code-signing certificates in Cert:\CurrentUser\My and
    Cert:\LocalMachine\My, verifies baseline & RC1 installer digests against the release manifest, signs cleanly
    when an organizational certificate thumbprint is supplied (fail-closed otherwise), and checks pilot prerequisites.
#>
[CmdletBinding()]
param(
    [ValidateSet('Audit','Sign','PilotPreflight')]
    [string]$Mode = 'Audit',
    [string]$InstallerPath = '',
    [string]$CertificateThumbprint = '',
    [string]$TimestampUrl = 'http://timestamp.digicert.com',
    [string]$PilotUserDataDir = ''
)

$ErrorActionPreference = 'Stop'
$repoRoot = Split-Path -Path $PSScriptRoot -Parent
if ([string]::IsNullOrWhiteSpace($InstallerPath)) {
    $InstallerPath = Join-Path -Path $repoRoot -ChildPath 'release\LESOFT-Setup-1.9.2-RC1.exe'
}

$signtool = Get-ChildItem 'C:\Program Files (x86)\Windows Kits\10\bin' -Filter 'signtool.exe' -Recurse -ErrorAction SilentlyContinue |
    Where-Object { $_.FullName -match '\\x64\\signtool\.exe$' } |
    Select-Object -First 1 -ExpandProperty FullName

$certs = @(
    Get-ChildItem 'Cert:\CurrentUser\My' -CodeSigningCert -ErrorAction SilentlyContinue
    Get-ChildItem 'Cert:\LocalMachine\My' -CodeSigningCert -ErrorAction SilentlyContinue
)

switch ($Mode) {
    'Audit' {
        Write-Host "SIGNTOOL_X64=$($signtool)"
        Write-Host "CODE_SIGNING_CERT_COUNT=$($certs.Count)"
        if ($certs.Count -gt 0) {
            $certs | Select-Object Thumbprint, Subject, NotAfter | Format-Table -AutoSize
        }
        foreach ($exe in @((Join-Path $repoRoot 'release\LESOFT-Setup-1.9.2.exe'), $InstallerPath)) {
            if (Test-Path -LiteralPath $exe) {
                $sig = Get-AuthenticodeSignature -LiteralPath $exe
                $sha = (Get-FileHash -Algorithm SHA256 -LiteralPath $exe).Hash.ToLowerInvariant()
                Write-Host "BINARY=$([IO.Path]::GetFileName($exe)) SIG_STATUS=$($sig.Status) SHA256=$sha"
            }
        }
    }

    'Sign' {
        if (-not $signtool) { throw 'signtool.exe (x64) not found under Windows Kits 10.' }
        if (-not (Test-Path -LiteralPath $InstallerPath)) { throw "Installer not found: $InstallerPath" }
        if ([string]::IsNullOrWhiteSpace($CertificateThumbprint)) {
            throw 'Signing blocked: no organizational -CertificateThumbprint supplied (and local store has 0 signing certs unless installed).'
        }
        $match = $certs | Where-Object { $_.Thumbprint -eq $CertificateThumbprint } | Select-Object -First 1
        if (-not $match) {
            throw "Certificate thumbprint $CertificateThumbprint not found in CurrentUser\My or LocalMachine\My."
        }
        & $signtool sign /fd SHA256 /tr $TimestampUrl /td SHA256 /sha1 $CertificateThumbprint $InstallerPath
        if ($LASTEXITCODE -ne 0) { throw "signtool exited with $LASTEXITCODE" }
        $verifySig = Get-AuthenticodeSignature -LiteralPath $InstallerPath
        if ($verifySig.Status -ne 'Valid') {
            throw "Post-sign Authenticode check returned $($verifySig.Status)"
        }
        Write-Host "SIGNED_OK: $InstallerPath Status=$($verifySig.Status) Sha256=$((Get-FileHash -Algorithm SHA256 -LiteralPath $InstallerPath).Hash.ToLowerInvariant())"
    }

    'PilotPreflight' {
        $manifestPath = Join-Path $repoRoot 'release\FINAL_DEPLOYMENT_READINESS\ARTIFACT_AND_PATCH_MANIFEST.sha256'
        $actual = (Get-FileHash -Algorithm SHA256 -LiteralPath $InstallerPath).Hash.ToLowerInvariant()
        $line = Select-String -Path $manifestPath -Pattern ([regex]::Escape([IO.Path]::GetFileName($InstallerPath))) | Select-Object -First 1
        if (-not $line -or ($line.Line -notmatch "^$actual\s+")) {
            throw "Installer SHA-256 ($actual) does not match manifest!"
        }
        $sig = Get-AuthenticodeSignature -LiteralPath $InstallerPath
        Write-Host "PILOT_INSTALLER_SHA256_OK=$actual SIG_STATUS=$($sig.Status)"
        if ($sig.Status -ne 'Valid') {
            Write-Host 'PILOT_POLICY_NOTICE: Installer is NotSigned; single-workstation pilot requires explicit IT SmartScreen exception after hash verification.'
        }
        if (-not [string]::IsNullOrWhiteSpace($PilotUserDataDir) -and (Test-Path -LiteralPath $PilotUserDataDir)) {
            Write-Host "PILOT_PROFILE_BACKUP_REQUIRED: Back up $PilotUserDataDir before running RC1 installer."
        }
    }
}
