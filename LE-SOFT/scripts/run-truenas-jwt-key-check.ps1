<#
.SYNOPSIS
    Runs the Phase 1C.11 effective JWT signing-key compatibility check on TrueNAS.
.DESCRIPTION
    Eliminates manual TTY heredoc paste truncation and documents remote side effects accurately:
      1. Scans the local Python checker to confirm zero secret patterns exist.
      2. Computes its local SHA-256 checksum.
      3. Uploads a temporary copy via dedicated Ed25519 SSH key to `/tmp` on TrueNAS.
      4. Applies `chmod 700`, verifies remote SHA-256 matches BEFORE executing `sudo python3`.
      5. Runs `sudo -v` interactively (no `sudo -S`, no password piping, no stored passwords),
         compares PostgREST vs NAS Storage signing keys in memory without mutating JWT/container/DB
         configuration, and deletes the temporary `/tmp` file via `trap` in all exit paths.
#>
[CmdletBinding()]
param(
    [string]$TrueNasHost = '100.88.85.6',
    [string]$SshUser = 'truenas_admin',
    [string]$KeyPath = (Join-Path $env:USERPROFILE '.ssh\id_ed25519_truenas'),
    [string]$LocalScript = '',
    [switch]$RequireMatch
)

$ErrorActionPreference = 'Stop'

if ([string]::IsNullOrWhiteSpace($LocalScript)) {
    $LocalScript = Join-Path -Path $PSScriptRoot -ChildPath 'verify-truenas-jwt-key-compatibility.py'
}

if (-not (Test-Path -LiteralPath $LocalScript)) {
    throw "Operator script not found: $LocalScript"
}
if (-not (Test-Path -LiteralPath $KeyPath)) {
    throw "Dedicated TrueNAS SSH private key not found: $KeyPath"
}

$rawScript = Get-Content -LiteralPath $LocalScript -Raw -Encoding UTF8
if ($rawScript -match 'eyJhbGci|sb_secret|sbp_|BEGIN (RSA |EC |OPENSSH )?PRIVATE KEY') {
    throw "Refusing transfer: unexpected secret-like literal detected in $LocalScript"
}

$sha256 = [System.Security.Cryptography.SHA256]::Create()
try {
    $stream = [System.IO.File]::OpenRead($LocalScript)
    try {
        $localSha256 = ([System.BitConverter]::ToString($sha256.ComputeHash($stream))).Replace('-', '').ToLowerInvariant()
    }
    finally {
        $stream.Dispose()
    }
}
finally {
    $sha256.Dispose()
}
$token = ([guid]::NewGuid().ToString('N')).Substring(0, 8)
$remoteTmp = "/tmp/lesoft_verify_jwt_compat_${token}.py"
$remoteWrapper = "/tmp/lesoft_verify_jwt_wrap_${token}.sh"
$target = "$SshUser@$TrueNasHost"

Write-Host "[1/3] Local script SHA-256: $localSha256"
Write-Host "[2/3] Uploading non-secret verification script to $target`:$remoteTmp ..."

$prevEap = $ErrorActionPreference
$ErrorActionPreference = 'Continue'
try {
    & scp -i $KeyPath -o IdentitiesOnly=yes -o LogLevel=ERROR -- $LocalScript "${target}:${remoteTmp}"
    $scpExit = $LASTEXITCODE
}
finally {
    $ErrorActionPreference = $prevEap
}
if ($scpExit -ne 0) {
    throw "scp upload failed with exit code $scpExit"
}

$matchGuard = if ($RequireMatch) {
    @'
case "$RES" in
  *JWT_SIGNING_KEYS_MATCH*) ;;
  *) exit 4 ;;
esac
'@
} else {
    ''
}

$remoteCmd = @"
#!/usr/bin/env bash
set -euo pipefail
cleanup() { rm -f '$remoteTmp' '$remoteWrapper'; }
trap cleanup EXIT INT TERM HUP
chmod 700 '$remoteTmp'
ACTUAL_HASH=`$(sha256sum '$remoteTmp' | awk '{print `$1}')
if [ "`$ACTUAL_HASH" != "$localSha256" ]; then
  echo "JWT_SIGNING_KEY_UNAVAILABLE"
  exit 2
fi
sudo -v
PY_RC=0
RES=`$(sudo python3 '$remoteTmp') || PY_RC=`$?
echo "`$RES"
if [ "`$PY_RC" -ne 0 ]; then
  exit "`$PY_RC"
fi
$matchGuard
"@ -replace "`r`n", "`n"

$utf8NoBom = New-Object System.Text.UTF8Encoding($false)
$wrapperB64 = [Convert]::ToBase64String($utf8NoBom.GetBytes($remoteCmd))
$bootstrapCmd = "umask 077 && echo $wrapperB64 | base64 -d > $remoteWrapper && chmod 700 $remoteWrapper && bash $remoteWrapper"

Write-Host "[3/3] Opening interactive SSH session for sudo authentication and read-only check..."
$prevEap = $ErrorActionPreference
$ErrorActionPreference = 'Continue'
try {
    & ssh -tt -o LogLevel=ERROR -i $KeyPath -o IdentitiesOnly=yes $target $bootstrapCmd
    $sshExit = $LASTEXITCODE
}
finally {
    $ErrorActionPreference = $prevEap
}
if ($sshExit -ne 0) {
    throw "Remote execution exited with code $sshExit"
}
$global:LASTEXITCODE = 0
