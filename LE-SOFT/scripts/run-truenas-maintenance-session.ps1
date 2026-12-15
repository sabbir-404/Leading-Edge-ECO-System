<#
.SYNOPSIS
    Interactive operator-assisted TrueNAS production maintenance session runner.
.DESCRIPTION
    Enforces strict, fail-closed sequencing for TrueNAS production cutover:
      0. KeyCheckOnly       : Mandatory live PostgREST vs NAS Storage effective key parity check (`JWT_SIGNING_KEYS_MATCH`).
      1. Backup             : Captures PostgreSQL globals + custom dump + .toc + MANIFEST.sha256, verifies non-empty,
                              downloads offsite, checks all manifest hashes, AND executes genuine off-NAS pg_restore
                              verification against disposable postgres:16-alpine (`OFF_NAS_RESTORE_VERIFIED.json`).
      2. VerifyBackupRestore: Runs or re-verifies the genuine off-NAS pg_restore drill on a downloaded backup directory.
      3. IxPostgres         : Requires verified off-NAS restore receipt; inspects ix-postgres & lesoft-postgres, stops
                              ix-postgres cleanly via `midclt call app.stop ix-postgres`, confirms STOPPED, and archives data dir.
      4. Migrate            : Requires live key parity + verified off-NAS restore receipt + explicit operator confirmation;
                              verifies 007 & 008 SHA-256, stops pull worker, applies 007 -> 008 with `ON_ERROR_STOP=1`.
      5. Authenticator      : Requires verified off-NAS restore receipt + live DB proof that 007/008 roles exist + explicit
                              cutover confirmation; saves umask 077 container snapshot & rollback guide, updates PostgreSQL
                              `authenticator` password via `psql \getenv` + `\gexec`, and emits private 0600 compose URI
                              instructions WITHOUT automatically mutating or restarting live PostgREST containers.
      6. Workers            : Requires verified off-NAS restore receipt + live proof PostgREST connects as `authenticator`;
                              backs up live storage/pull scripts, verifies hashes, deploys atomically, restarts actual
                              containers (`lesoft-storage-lesoft-storage-1`, `lesoft-nas-pull-worker`), and verifies in-container
                              SHA-256 + live `/health`.
      7. MintPilotJwt       : Fail-closed until KeyParity, VerifiedBackupRestore, `-MigrationsApplied`,
                              `-PostgrestAuthVerified`, AND `-PilotPreflightVerified` are all confirmed.

    Security & execution invariants:
      - Zero stored passwords, zero `sudo -S`, zero secrets in CLI argv or logs.
      - Transfers remote bash scripts cleanly via `scp` + remote SHA-256 verification + base64 single-line bootstrap
        so Windows OpenSSH never corrupts quotes/newlines while keeping FD 0 bound to the interactive SSH PTY.
      - Checks `$LASTEXITCODE` on every external `ssh`, `scp`, `docker`, and `node` invocation.
#>
[CmdletBinding()]
param(
    [ValidateSet('KeyCheckOnly', 'Backup', 'VerifyBackupRestore', 'IxPostgres', 'Migrate', 'Authenticator', 'Workers', 'MintPilotJwt')]
    [string]$Phase = 'KeyCheckOnly',
    [string]$TrueNasHost = '100.88.85.6',
    [string]$SshUser = 'truenas_admin',
    [string]$KeyPath = '',
    [string]$LocalBackupDir = '',
    [string]$BackupDir = '',
    [string]$WorkstationId = 'ws-pilot-01',
    [ValidateRange(1, 90)]
    [int]$TtlDays = 30,
    [switch]$CompatibilityVerified,
    [switch]$MigrationsApplied,
    [switch]$PostgrestAuthVerified,
    [switch]$PilotPreflightVerified,
    [string]$AuthUsersExportPath = '',
    [string]$SupabaseExportDir = '/mnt/backup_pool/lesoft/supabase_export_20261127',
    [switch]$RestartLegacyPullWorker,
    [switch]$OperatorApproved
)

$ErrorActionPreference = 'Stop'

if ([string]::IsNullOrWhiteSpace($KeyPath)) {
    $KeyPath = Join-Path -Path $env:USERPROFILE -ChildPath '.ssh\id_ed25519_truenas'
}
if ([string]::IsNullOrWhiteSpace($LocalBackupDir)) {
    $LocalBackupDir = Join-Path -Path $env:LOCALAPPDATA -ChildPath 'LE-SOFT\Phase1C5OperatorBackups'
}

$repoRoot = Split-Path -Path $PSScriptRoot -Parent
$keyCheckScript = Join-Path -Path $PSScriptRoot -ChildPath 'run-truenas-jwt-key-check.ps1'
$m008Path = Join-Path -Path $repoRoot -ChildPath 'database\postgresql\migrations\008_scoped_admin_rpcs.sql'
$m009Path = Join-Path -Path $repoRoot -ChildPath 'database\postgresql\migrations\009_complete_supabase_replacement.sql'
$localM007Path = Join-Path -Path $repoRoot -ChildPath 'database\postgresql\migrations\007_transitional_postgrest_security.sql'
$fallbackM007Path = 'F:\Code\Leading-Edge-integration\LE-SOFT\database\postgresql\migrations\007_transitional_postgrest_security.sql'
$m007Path = if (Test-Path -LiteralPath $localM007Path) { $localM007Path } else { $fallbackM007Path }
$storageSrc = Join-Path -Path $PSScriptRoot -ChildPath 'nas-storage-server.js'
$pullWorkerSrc = Join-Path -Path $PSScriptRoot -ChildPath 'nas-pull-replication-worker.cjs'
$reconcileSrc = Join-Path -Path $PSScriptRoot -ChildPath 'reconcile-supabase-export.py'
$mintScript = Join-Path -Path $PSScriptRoot -ChildPath 'mint-workstation-nas-jwt.cjs'
$target = "$SshUser@$TrueNasHost"

if (-not (Test-Path -LiteralPath $keyCheckScript)) {
    throw "Required key parity script not found: $keyCheckScript"
}
$remotePhases = @('KeyCheckOnly', 'Backup', 'IxPostgres', 'Migrate', 'Authenticator', 'Workers')
if (($remotePhases -contains $Phase) -and (-not (Test-Path -LiteralPath $KeyPath))) {
    throw "Dedicated TrueNAS SSH private key not found: $KeyPath"
}

function Confirm-OperatorStep([string]$PromptText) {
    if ($OperatorApproved) {
        Write-Host "OPERATOR_APPROVED_STEP: $PromptText"
        return
    }
    $ans = Read-Host "$PromptText [yes/NO]"
    if ($ans -ne 'yes') {
        throw 'Aborted by operator before live mutation.'
    }
}

function Get-Sha256Hex([string]$LiteralPath) {
    $sha256 = [System.Security.Cryptography.SHA256]::Create()
    try {
        $stream = [System.IO.File]::OpenRead($LiteralPath)
        try {
            return ([System.BitConverter]::ToString($sha256.ComputeHash($stream))).Replace('-', '').ToLowerInvariant()
        }
        finally {
            $stream.Dispose()
        }
    }
    finally {
        $sha256.Dispose()
    }
}

function Invoke-KeyParityGate {
    if (-not (Test-Path -LiteralPath $KeyPath)) {
        throw "Dedicated TrueNAS SSH private key not found: $KeyPath"
    }
    Write-Host "=== [GATE] Running Phase 1C.11 Interactive JWT Signing-Key Check ==="
    & $keyCheckScript -TrueNasHost $TrueNasHost -SshUser $SshUser -KeyPath $KeyPath -RequireMatch
    if ($LASTEXITCODE -ne 0) {
        throw "JWT signing-key check exited non-zero ($LASTEXITCODE). Maintenance aborted (NO-GO)."
    }
    Write-Host "JWT_SIGNING_KEYS_MATCH confirmed."
}

function Invoke-TrueNasInteractiveBash([string]$ScriptBody, [switch]$CaptureOutput) {
    if (-not (Test-Path -LiteralPath $KeyPath)) {
        throw "Dedicated TrueNAS SSH private key not found: $KeyPath"
    }
    $normalized = ($ScriptBody -replace "`r`n", "`n").TrimEnd("`n") + "`n"
    $token = ([guid]::NewGuid().ToString('N')).Substring(0, 12)
    $localScriptFile = Join-Path -Path $env:TEMP -ChildPath "leop_local_${token}.sh"
    $remoteScriptFile = "/tmp/leop_${token}.sh"
    $remoteWrapperFile = "/tmp/lewrap_${token}.sh"
    $utf8NoBom = New-Object System.Text.UTF8Encoding($false)
    [System.IO.File]::WriteAllText($localScriptFile, $normalized, $utf8NoBom)

    try {
        $scriptSha = Get-Sha256Hex $localScriptFile
        scp -i $KeyPath -o IdentitiesOnly=yes -- $localScriptFile "${target}:${remoteScriptFile}"
        if ($LASTEXITCODE -ne 0) {
            throw "scp upload of remote maintenance script failed with exit code $LASTEXITCODE"
        }

        $wrapperBody = @"
#!/usr/bin/env bash
set -euo pipefail
cleanup_leop() {
  rm -f '$remoteScriptFile' '$remoteWrapperFile'
}
trap cleanup_leop EXIT INT TERM HUP
chmod 700 '$remoteScriptFile'
ACTUAL_SHA=`$(sha256sum '$remoteScriptFile' | awk '{print `$1}')
if [ "`$ACTUAL_SHA" != "$scriptSha" ]; then
  echo "REMOTE_SCRIPT_CHECKSUM_MISMATCH" >&2
  exit 97
fi
bash '$remoteScriptFile'
"@ -replace "`r`n", "`n"
        $wrapperB64 = [Convert]::ToBase64String($utf8NoBom.GetBytes($wrapperBody))
        $bootstrapCmd = "umask 077 && echo $wrapperB64 | base64 -d > $remoteWrapperFile && chmod 700 $remoteWrapperFile && bash $remoteWrapperFile"

        if ($CaptureOutput) {
            $prevEap = $ErrorActionPreference
            $ErrorActionPreference = 'Continue'
            try {
                $outLines = & ssh -tt -o LogLevel=ERROR -i $KeyPath -o IdentitiesOnly=yes $target $bootstrapCmd
                $sshExit = $LASTEXITCODE
            }
            finally {
                $ErrorActionPreference = $prevEap
            }
            if ($sshExit -ne 0) {
                throw "Interactive TrueNAS SSH session exited with non-zero code $sshExit"
            }
            return ($outLines | Out-String)
        }
        else {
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
                throw "Interactive TrueNAS SSH session exited with non-zero code $sshExit"
            }
        }
    }
    finally {
        Remove-Item -Force -LiteralPath $localScriptFile -ErrorAction SilentlyContinue
    }
}

function Resolve-BackupDirectory {
    if (-not [string]::IsNullOrWhiteSpace($BackupDir)) {
        if (-not (Test-Path -LiteralPath $BackupDir -PathType Container)) {
            throw "Specified -BackupDir does not exist: $BackupDir"
        }
        return (Resolve-Path -LiteralPath $BackupDir).Path
    }
    if (-not (Test-Path -LiteralPath $LocalBackupDir -PathType Container)) {
        throw "No local backup directory found at $LocalBackupDir. Run -Phase Backup first."
    }
    $latest = Get-ChildItem -LiteralPath $LocalBackupDir -Directory | Sort-Object Name -Descending | Select-Object -First 1
    if (-not $latest) {
        throw "No timestamped backups found under $LocalBackupDir. Run -Phase Backup first."
    }
    return $latest.FullName
}

function Test-BackupManifestHashes([string]$TargetDir) {
    $manifestFiles = @(Get-ChildItem -LiteralPath $TargetDir -Filter 'MANIFEST_*.sha256' -File)
    if ($manifestFiles.Count -ne 1) {
        throw "Expected exactly 1 MANIFEST_*.sha256 in $TargetDir (found $($manifestFiles.Count))."
    }
    $manifestPath = $manifestFiles[0].FullName
    $entries = @{}
    foreach ($line in (Get-Content -LiteralPath $manifestPath)) {
        $trimmed = $line.Trim()
        if ($trimmed -eq '') { continue }
        if ($trimmed -notmatch '^([a-f0-9]{64})\s+\*?(.+)$') {
            throw "Malformed manifest line in ${manifestPath}: $trimmed"
        }
        $expHash = $matches[1].ToLowerInvariant()
        $fileName = $matches[2].Trim()
        $fullPath = Join-Path -Path $TargetDir -ChildPath $fileName
        if (-not (Test-Path -LiteralPath $fullPath -PathType Leaf)) {
            throw "Backup file listed in manifest is missing: $fullPath"
        }
        $item = Get-Item -LiteralPath $fullPath
        if ($item.Length -le 0) {
            throw "Backup file is zero bytes (corrupt/empty): $fullPath"
        }
        $actual = Get-Sha256Hex $fullPath
        if ($actual -ne $expHash) {
            throw "Checksum mismatch on ${fileName}: expected=$expHash actual=$actual"
        }
        $entries[$fileName] = $actual
    }
    if ($entries.Count -lt 3) {
        throw "Expected at least 3 verified backup files (globals, dump, toc) in $manifestPath; found $($entries.Count)."
    }
    $globalsFile = $entries.Keys | Where-Object { $_ -match '^lesoft_globals_.*\.sql$' } | Select-Object -First 1
    $dumpFile = $entries.Keys | Where-Object { $_ -match '^lesoft_production_backup_.*\.dump$' } | Select-Object -First 1
    $tocFile = $entries.Keys | Where-Object { $_ -match '^lesoft_production_backup_.*\.dump\.toc$' } | Select-Object -First 1
    $storageFile = $entries.Keys | Where-Object { $_ -match '^lesoft_storage_backup_.*\.tar\.gz$' } | Select-Object -First 1
    if (-not $globalsFile -or -not $dumpFile -or -not $tocFile) {
        throw "Backup manifest in $TargetDir is missing required globals/dump/toc artifacts."
    }
    return @{
        Directory   = $TargetDir
        Manifest    = $manifestFiles[0].Name
        GlobalsFile = $globalsFile
        DumpFile    = $dumpFile
        TocFile     = $tocFile
        StorageFile = $storageFile
        Hashes      = $entries
    }
}

function Invoke-OffNasPostgresRestoreDrill([string]$TargetDir) {
    $verified = Test-BackupManifestHashes $TargetDir
    Write-Host "=== [RESTORE DRILL] Verifying genuine off-NAS PostgreSQL restoration from $($verified.DumpFile) ==="

    $receiptPath = Join-Path -Path $TargetDir -ChildPath 'OFF_NAS_RESTORE_VERIFIED.json'
    Remove-Item -Force -LiteralPath $receiptPath -ErrorAction SilentlyContinue

    $prevEap = $ErrorActionPreference
    $ErrorActionPreference = 'Continue'
    try {
        $infoOut = & docker info --format '{{.ServerVersion}}' 2>&1
        $dockerExit = $LASTEXITCODE
    }
    finally {
        $ErrorActionPreference = $prevEap
    }
    if ($dockerExit -ne 0) {
        $infoErr = (($infoOut | Out-String).Trim())
        throw "Docker Engine is offline (exit=$dockerExit): $infoErr. Run '-Phase VerifyBackupRestore -BackupDir `"$TargetDir`"' after starting Docker Desktop before proceeding to IxPostgres/Migrate."
    }

    $containerName = "lesoft-offnas-restore-" + ([guid]::NewGuid().ToString('N')).Substring(0, 8)
    $globalsFullPath = Join-Path -Path $TargetDir -ChildPath $verified.GlobalsFile
    $tocFullPath = Join-Path -Path $TargetDir -ChildPath $verified.TocFile
    $tocLines = Get-Content -LiteralPath $tocFullPath -Encoding UTF8
    $tocTableCount = @($tocLines | Where-Object { $_ -match ';\s+\d+\s+\d+\s+TABLE\s+public\s+' }).Count

    try {
        $mountSpec = "${TargetDir}:/backup:ro"
        $dockerArgs = @(
            'run', '-d',
            '--network', 'none',
            '--tmpfs', '/var/lib/postgresql/data:rw,mode=0700',
            '--name', $containerName,
            '-e', 'POSTGRES_USER=admin',
            '-e', 'POSTGRES_PASSWORD=restoreverify',
            '-e', 'POSTGRES_HOST_AUTH_METHOD=trust',
            '-e', 'POSTGRES_DB=lesoft',
            '-v', $mountSpec,
            'postgres:16-alpine'
        )
        $prevEap = $ErrorActionPreference
        $ErrorActionPreference = 'Continue'
        try {
            $runOut = & docker @dockerArgs 2>&1
            $runExit = $LASTEXITCODE
        }
        finally {
            $ErrorActionPreference = $prevEap
        }
        $runText = (($runOut | Out-String).Trim())
        if ($runExit -ne 0) {
            $diagText = ''
            $prevEap2 = $ErrorActionPreference
            $ErrorActionPreference = 'Continue'
            try {
                $insp = (& docker inspect --format 'Status={{.State.Status}} ExitCode={{.State.ExitCode}} Error={{.State.Error}}' $containerName 2>&1 | Out-String).Trim()
                if ($LASTEXITCODE -eq 0) {
                    $logsTail = ((& docker logs --tail 20 $containerName 2>&1) | Where-Object { $_ -notmatch 'PASSWORD|SCRAM|md5' } | Out-String).Trim()
                    $diagText = " ContainerState=[$insp] Logs=[$logsTail]"
                }
            }
            finally {
                $ErrorActionPreference = $prevEap2
            }
            throw "Failed to launch disposable postgres:16-alpine container '$containerName' (exit=$runExit): $runText$diagText"
        }

        $pgReady = $false
        $consecutiveOk = 0
        for ($i = 0; $i -lt 60; $i++) {
            $prevEap = $ErrorActionPreference
            $ErrorActionPreference = 'Continue'
            try {
                $null = & docker exec $containerName psql -U admin -d lesoft -At -c 'SELECT 1;' 2>&1
                $readyExit = $LASTEXITCODE
            }
            finally {
                $ErrorActionPreference = $prevEap
            }
            if ($readyExit -eq 0) {
                $consecutiveOk++
                if ($consecutiveOk -ge 2) { $pgReady = $true; break }
            }
            else {
                $consecutiveOk = 0
            }
            Start-Sleep -Milliseconds 500
        }
        if (-not $pgReady) {
            $prevEap2 = $ErrorActionPreference
            $ErrorActionPreference = 'Continue'
            try {
                $insp = (& docker inspect --format 'Status={{.State.Status}} ExitCode={{.State.ExitCode}} Error={{.State.Error}} OOMKilled={{.State.OOMKilled}}' $containerName 2>&1 | Out-String).Trim()
                $logsTail = ((& docker logs --tail 25 $containerName 2>&1) | Where-Object { $_ -notmatch 'PASSWORD|SCRAM|md5' } | Out-String).Trim()
            }
            finally {
                $ErrorActionPreference = $prevEap2
            }
            throw "Disposable postgres:16-alpine container '$containerName' failed readiness check within timeout. State=[$insp] Logs=[$logsTail]"
        }

        $filteredGlobals = (Get-Content -LiteralPath $globalsFullPath -Encoding UTF8) | Where-Object {
            $t = $_.Trim()
            ($t -notmatch '^(CREATE|ALTER)\s+ROLE\s+admin\b')
        }
        $globalsPayload = ($filteredGlobals -join "`n") + "`n"
        $prevOutEnc = $OutputEncoding
        $prevEap = $ErrorActionPreference
        $ErrorActionPreference = 'Continue'
        try {
            $OutputEncoding = New-Object System.Text.UTF8Encoding($false)
            $globalsOut = ($globalsPayload | & docker exec -i $containerName psql -v ON_ERROR_STOP=1 -U admin -d postgres 2>&1)
            $globalsExit = $LASTEXITCODE
        }
        finally {
            $OutputEncoding = $prevOutEnc
            $ErrorActionPreference = $prevEap
        }
        if ($globalsExit -ne 0) {
            $safeSummary = (($globalsOut | Where-Object { $_ -notmatch 'PASSWORD|SCRAM|md5|CREATE ROLE|ALTER ROLE' } | Select-Object -First 5) -join ' | ')
            throw "Failed applying filtered globals SQL during off-NAS restore verification (exit=$globalsExit): $safeSummary"
        }

        $prevEap = $ErrorActionPreference
        $ErrorActionPreference = 'Continue'
        try {
            $restoreOut = & docker exec $containerName pg_restore --exit-on-error -U admin -d lesoft --no-owner --role=admin "/backup/$($verified.DumpFile)" 2>&1
            $restoreExit = $LASTEXITCODE
        }
        finally {
            $ErrorActionPreference = $prevEap
        }
        if ($restoreExit -ne 0) {
            $safeRestoreErr = (($restoreOut | Where-Object { $_ -notmatch 'PASSWORD|SCRAM|md5' } | Select-Object -Last 10) -join ' | ')
            throw "pg_restore returned non-zero exit code ($restoreExit) on $($verified.DumpFile): $safeRestoreErr"
        }

        $probeSql = @'
SELECT
  split_part(version(), ' ', 1) || ' ' || split_part(version(), ' ', 2) AS pg_version,
  current_database() AS db_name,
  (SELECT count(*) FROM information_schema.tables WHERE table_schema='public' AND table_type='BASE TABLE') AS public_tables,
  (SELECT count(*) FROM pg_constraint c JOIN pg_namespace n ON n.oid = c.connamespace WHERE n.nspname='public') AS public_constraints,
  (SELECT count(*) FROM pg_indexes WHERE schemaname='public') AS public_indexes,
  (SELECT count(*) FROM public.users) AS users_rows,
  (SELECT count(*) FROM public.user_groups) AS user_groups_rows,
  (SELECT count(*) FROM public.companies) AS companies_rows,
  (SELECT count(*) FROM public.products) AS products_rows,
  (SELECT count(*) FROM public.stock_items) AS stock_items_rows,
  (SELECT count(*) FROM public.ledgers) AS ledgers_rows,
  (SELECT count(*) FROM public.vouchers) AS vouchers_rows,
  (SELECT count(*) FROM public.bills) AS bills_rows,
  (SELECT count(*) FROM public.billing_customers) AS billing_customers_rows,
  (SELECT count(*) FROM public.crm_customers) AS crm_customers_rows,
  (SELECT count(*) FROM public.quotations) AS quotations_rows,
  (SELECT count(*) FROM public.make_products) AS make_products_rows,
  (SELECT count(*) FROM public.make_product_specifications) AS make_specs_rows,
  (SELECT count(*) FROM public.make_product_sizes) AS make_sizes_rows,
  (SELECT count(*) FROM public.make_product_colors) AS make_colors_rows,
  (SELECT count(*) FROM public.make_product_categories) AS make_categories_rows,
  (SELECT count(*) FROM public.make_orders) AS make_orders_rows,
  (SELECT count(*) FROM public.make_order_items) AS make_order_items_rows,
  (SELECT count(*) FROM public.make_order_payments) AS make_order_payments_rows,
  (SELECT count(*) FROM public.make_costing_requests) AS make_costing_requests_rows,
  (SELECT count(*) FROM public.nas_replicated_files) AS nas_replicated_files_rows,
  (SELECT count(*) FROM public.hrm_employees) AS hrm_employees_rows;
'@ -replace "`r`n", "`n"
        $prevOutEnc = $OutputEncoding
        $prevEap = $ErrorActionPreference
        $ErrorActionPreference = 'Continue'
        try {
            $OutputEncoding = New-Object System.Text.UTF8Encoding($false)
            $probeOut = ($probeSql | & docker exec -i $containerName psql -v ON_ERROR_STOP=1 -At -F '|' -U admin -d lesoft 2>&1)
            $probeExit = $LASTEXITCODE
        }
        finally {
            $OutputEncoding = $prevOutEnc
            $ErrorActionPreference = $prevEap
        }
        if ($probeExit -ne 0) {
            throw "Post-restore reconciliation query failed with exit code ${probeExit}: $(($probeOut | Out-String).Trim())"
        }
        $line = ($probeOut | Where-Object { $_ -match '^PostgreSQL [^|]+\|lesoft\|(\d+\|){24}\d+$' } | Select-Object -First 1)
        if (-not $line) {
            throw "Unexpected post-restore probe output: $(($probeOut | Out-String).Trim())"
        }
        $parts = $line.Split('|')
        $pgVersion = $parts[0]
        $publicTables = [int]$parts[2]
        $publicConstraints = [int]$parts[3]
        $publicIndexes = [int]$parts[4]
        if ($publicTables -lt 10) {
            throw "Off-NAS restore sanity check failed: expected >= 10 public tables, found $publicTables."
        }
        if ($tocTableCount -gt 0 -and $publicTables -ne $tocTableCount) {
            throw "Off-NAS restore table count mismatch: TOC declared $tocTableCount public tables, restored database has $publicTables."
        }
        if ($publicConstraints -lt 1 -or $publicIndexes -lt 1) {
            throw "Off-NAS restore integrity check failed: constraints=$publicConstraints indexes=$publicIndexes."
        }

        $storageRestoreInfo = $null
        if ($verified.StorageFile) {
            $storageArchivePath = Join-Path -Path $TargetDir -ChildPath $verified.StorageFile
            $storageDrillTmp = Join-Path -Path $env:TEMP ("lesoft_storage_restore_" + ([guid]::NewGuid().ToString('N')).Substring(0, 8))
            New-Item -ItemType Directory -Force -Path $storageDrillTmp | Out-Null
            try {
                & tar -xzf $storageArchivePath -C $storageDrillTmp
                if ($LASTEXITCODE -ne 0) {
                    throw "Off-NAS storage tarball extraction failed with exit code $LASTEXITCODE on $storageArchivePath"
                }
                $extractedFiles = @(Get-ChildItem -LiteralPath $storageDrillTmp -Recurse -File)
                $lef1Count = 0
                foreach ($ef in $extractedFiles) {
                    if ($ef.Extension -eq '.enc' -and $ef.Length -ge 4) {
                        $fsReader = [System.IO.File]::OpenRead($ef.FullName)
                        try {
                            $hdr = New-Object byte[] 4
                            $null = $fsReader.Read($hdr, 0, 4)
                            if ([System.Text.Encoding]::ASCII.GetString($hdr) -eq 'LEF1') { $lef1Count++ }
                        }
                        finally {
                            $fsReader.Dispose()
                        }
                    }
                }
                $storageRestoreInfo = [ordered]@{
                    storageFile           = $verified.StorageFile
                    storageSha256         = $verified.Hashes[$verified.StorageFile]
                    storageExtractedFiles = $extractedFiles.Count
                    storageLef1Files      = $lef1Count
                }
            }
            finally {
                Remove-Item -Recurse -Force -LiteralPath $storageDrillTmp -ErrorAction SilentlyContinue
            }
        }

        $tsMatch = [regex]::Match($verified.DumpFile, 'lesoft_production_backup_(.+)\.dump$')
        $backupTs = if ($tsMatch.Success) { $tsMatch.Groups[1].Value } else { Split-Path -Path $TargetDir -Leaf }
        $receipt = [ordered]@{
            schemaVersion     = 3
            backupTimestamp   = $backupTs
            pgImage           = 'postgres:16-alpine'
            pgVersion         = $pgVersion
            networkMode       = 'none'
            storageMode       = 'tmpfs'
            globalsFile       = $verified.GlobalsFile
            globalsSha256     = $verified.Hashes[$verified.GlobalsFile]
            dumpFile          = $verified.DumpFile
            dumpSha256        = $verified.Hashes[$verified.DumpFile]
            tocFile           = $verified.TocFile
            tocSha256         = $verified.Hashes[$verified.TocFile]
            tocPublicTables   = $tocTableCount
            publicTables      = $publicTables
            publicConstraints = $publicConstraints
            publicIndexes     = $publicIndexes
            storageRestore    = $storageRestoreInfo
            rowCounts         = [ordered]@{
                users                       = [int]$parts[5]
                user_groups                 = [int]$parts[6]
                companies                   = [int]$parts[7]
                products                    = [int]$parts[8]
                stock_items                 = [int]$parts[9]
                ledgers                     = [int]$parts[10]
                vouchers                    = [int]$parts[11]
                bills                       = [int]$parts[12]
                billing_customers           = [int]$parts[13]
                crm_customers               = [int]$parts[14]
                quotations                  = [int]$parts[15]
                make_products               = [int]$parts[16]
                make_product_specifications = [int]$parts[17]
                make_product_sizes          = [int]$parts[18]
                make_product_colors         = [int]$parts[19]
                make_product_categories     = [int]$parts[20]
                make_orders                 = [int]$parts[21]
                make_order_items            = [int]$parts[22]
                make_order_payments         = [int]$parts[23]
                make_costing_requests       = [int]$parts[24]
                nas_replicated_files        = [int]$parts[25]
                hrm_employees               = [int]$parts[26]
            }
            verifiedAtUtc     = [DateTime]::UtcNow.ToString('o')
        }
        $utf8NoBom = New-Object System.Text.UTF8Encoding($false)
        [System.IO.File]::WriteAllText($receiptPath, (($receipt | ConvertTo-Json -Depth 4) + "`n"), $utf8NoBom)
        Write-Host "OFF_NAS_RESTORE_VERIFIED=1 pgVersion=`"$pgVersion`" tables=$publicTables tocTables=$tocTableCount constraints=$publicConstraints indexes=$publicIndexes storageFiles=$(if ($storageRestoreInfo) { $storageRestoreInfo.storageExtractedFiles } else { 'none' }) users=$($parts[5]) groups=$($parts[6]) products=$($parts[8]) make_products=$($parts[16]) make_orders=$($parts[21]) bills=$($parts[12]) vouchers=$($parts[11]) receipt=$receiptPath"
        return $receiptPath
    }
    finally {
        $prevEap = $ErrorActionPreference
        $ErrorActionPreference = 'Continue'
        try {
            $null = & docker rm -fv $containerName 2>&1
        }
        finally {
            $ErrorActionPreference = $prevEap
        }
    }
}

function Assert-VerifiedBackupReceipt {
    $resolvedDir = Resolve-BackupDirectory
    $verified = Test-BackupManifestHashes $resolvedDir
    $receiptPath = Join-Path -Path $resolvedDir -ChildPath 'OFF_NAS_RESTORE_VERIFIED.json'
    if (-not (Test-Path -LiteralPath $receiptPath -PathType Leaf)) {
        throw "Off-NAS database restore verification receipt missing ($receiptPath). Run '-Phase VerifyBackupRestore -BackupDir `"$resolvedDir`"' (genuine pg_restore check) before proceeding."
    }
    $receipt = Get-Content -LiteralPath $receiptPath -Raw | ConvertFrom-Json
    if ($receipt.dumpSha256 -ne $verified.Hashes[$verified.DumpFile] -or
        $receipt.globalsSha256 -ne $verified.Hashes[$verified.GlobalsFile] -or
        $receipt.tocSha256 -ne $verified.Hashes[$verified.TocFile]) {
        throw "Off-NAS restore verification receipt does NOT match current backup file hashes in $resolvedDir. Re-run -Phase VerifyBackupRestore."
    }
    if ($verified.StorageFile) {
        if (-not $receipt.storageRestore -or $receipt.storageRestore.storageSha256 -ne $verified.Hashes[$verified.StorageFile]) {
            throw "Off-NAS storage backup verification receipt mismatch in $resolvedDir. Re-run -Phase VerifyBackupRestore."
        }
    }
    if ([int]$receipt.publicTables -lt 10) {
        throw "Off-NAS restore verification receipt has invalid publicTables count ($($receipt.publicTables))."
    }
    Write-Host "VERIFIED_BACKUP_RECEIPT_OK dir=$resolvedDir dump=$($verified.DumpFile) tables=$($receipt.publicTables)"
    return $receipt
}

switch ($Phase) {
    'KeyCheckOnly' {
        Invoke-KeyParityGate
    }

    'Backup' {
        if (-not $CompatibilityVerified) {
            Invoke-KeyParityGate
        }
        $ts = Get-Date -Format 'yyyyMMdd_HHmmss'
        $localTarget = Join-Path -Path $LocalBackupDir -ChildPath $ts
        New-Item -ItemType Directory -Force -Path $localTarget | Out-Null
        $remoteScript = @"
set -euo pipefail
umask 077
sudo -v
BKP="/mnt/backup_pool/lesoft/pre_cutover_$ts"
sudo mkdir -m 0700 -p "`$BKP"
sudo chown "${SshUser}:${SshUser}" "`$BKP"
chmod 700 "`$BKP"
echo "[1/4] Checking live PostgreSQL identity, version, dumping globals + custom lesoft DB + encrypted storage..."
sudo docker exec lesoft-postgres pg_isready -U admin -d lesoft
PG_IDENT=`$(sudo docker exec lesoft-postgres psql -U admin -d lesoft -v ON_ERROR_STOP=1 -At -c "SELECT current_database() || '|' || current_user || '|' || version();")
echo "PG_IDENTITY=`$PG_IDENT"
case "`$PG_IDENT" in
  "lesoft|admin|PostgreSQL "*) ;;
  *) echo "ABORT: Unexpected PostgreSQL identity/database: `$PG_IDENT" >&2; exit 11 ;;
esac
sudo docker exec lesoft-postgres pg_dumpall --globals-only -U admin > "`$BKP/lesoft_globals_$ts.sql"
sudo docker exec lesoft-postgres pg_dump -Fc -U admin -d lesoft > "`$BKP/lesoft_production_backup_$ts.dump"
sudo docker exec -i lesoft-postgres pg_restore --list < "`$BKP/lesoft_production_backup_$ts.dump" > "`$BKP/lesoft_production_backup_$ts.dump.toc"
test -d /mnt/data_pool/lesoft/lesoft-storage/uploads
sudo tar -czf "`$BKP/lesoft_storage_backup_$ts.tar.gz" -C /mnt/data_pool/lesoft/lesoft-storage uploads
sudo chown "${SshUser}:${SshUser}" "`$BKP/lesoft_storage_backup_$ts.tar.gz"
test -s "`$BKP/lesoft_globals_$ts.sql"
test -s "`$BKP/lesoft_production_backup_$ts.dump"
test -s "`$BKP/lesoft_production_backup_$ts.dump.toc"
test -s "`$BKP/lesoft_storage_backup_$ts.tar.gz"
chmod 600 "`$BKP/"*
(cd "`$BKP" && sha256sum "lesoft_globals_$ts.sql" "lesoft_production_backup_$ts.dump" "lesoft_production_backup_$ts.dump.toc" "lesoft_storage_backup_$ts.tar.gz" > "MANIFEST_$ts.sha256" && chmod 600 "MANIFEST_$ts.sha256" && sha256sum -c "MANIFEST_$ts.sha256")
echo "REMOTE_BACKUP_DIR=`$BKP"
"@
        Invoke-TrueNasInteractiveBash $remoteScript

        Write-Host "[2/4] Downloading verified backup files offsite to $localTarget ..."
        $expectedFiles = @(
            "lesoft_globals_$ts.sql",
            "lesoft_production_backup_$ts.dump",
            "lesoft_production_backup_$ts.dump.toc",
            "lesoft_storage_backup_$ts.tar.gz",
            "MANIFEST_$ts.sha256"
        )
        foreach ($f in $expectedFiles) {
            scp -i $KeyPath -o IdentitiesOnly=yes -- "${target}:/mnt/backup_pool/lesoft/pre_cutover_${ts}/${f}" (Join-Path -Path $localTarget -ChildPath $f)
            if ($LASTEXITCODE -ne 0) {
                throw "Off-NAS SCP copy failed on $f with exit code $LASTEXITCODE"
            }
        }

        Write-Host "[3/4] Checking off-NAS file sizes & SHA-256 manifest..."
        $null = Test-BackupManifestHashes $localTarget
        Write-Host "[4/4] Running genuine off-NAS pg_restore drill against disposable postgres:16-alpine..."
        $null = Invoke-OffNasPostgresRestoreDrill $localTarget
    }

    'VerifyBackupRestore' {
        $resolved = Resolve-BackupDirectory
        $null = Invoke-OffNasPostgresRestoreDrill $resolved
    }

    'IxPostgres' {
        $null = Assert-VerifiedBackupReceipt
        if (-not $CompatibilityVerified) {
            Invoke-KeyParityGate
        }
        Confirm-OperatorStep "Confirm Step 1 fresh backup + genuine off-NAS pg_restore receipt PASSED before stopping/archiving ix-postgres"
        $ts = Get-Date -Format 'yyyyMMdd_HHmmss'
        $remoteScript = @"
set -euo pipefail
sudo -v
echo "=== [1/4] Inspecting ix-postgres & confirming lesoft-postgres healthy ==="
sudo midclt call app.get_instance ix-postgres
sudo docker ps -a --filter name=ix-postgres --format 'table {{.Names}}\t{{.Image}}\t{{.Status}}\t{{.Ports}}'
sudo docker exec lesoft-postgres pg_isready -U admin -d lesoft
sudo ss -ltnp | grep 5432
echo "=== [2/4] Stopping ix-postgres FIRST via supported midclt ==="
sudo midclt call app.stop ix-postgres
for i in 1 2 3 4 5 6 7 8 9 10 11 12; do
  STATE=`$(sudo midclt call app.query '[["id","=","ix-postgres"]]' | python3 -c "import json,sys; d=json.load(sys.stdin); print((d[0].get('state') if d else '') or '')")
  echo "ix-postgres state=`$STATE"
  if [ "`$STATE" = "STOPPED" ]; then
    break
  fi
  sleep 2
done
FINAL_STATE=`$(sudo midclt call app.query '[["id","=","ix-postgres"]]' | python3 -c "import json,sys; d=json.load(sys.stdin); print((d[0].get('state') if d else '') or '')")
if [ "`$FINAL_STATE" != "STOPPED" ]; then
  echo "ABORT: ix-postgres did not reach STOPPED state (state=`$FINAL_STATE)" >&2
  exit 12
fi
sudo docker ps -a --filter name=ix-postgres --format 'table {{.Names}}\t{{.Status}}'
echo "=== [3/4] Archiving now-static ix-postgres data directory (dataset NOT deleted) ==="
test -d /mnt/.ix-apps/app_mounts/postgres/data
ARCH="/mnt/backup_pool/lesoft/ix_postgres_prestop_$ts.tar.gz"
sudo tar -czf "`$ARCH" -C /mnt/.ix-apps/app_mounts/postgres data
test -s "`$ARCH"
echo "=== [4/4] Computing and verifying archive SHA-256 ==="
(cd /mnt/backup_pool/lesoft && sha256sum "`$(basename "`$ARCH")") | sudo tee "`${ARCH}.sha256" >/dev/null
(cd /mnt/backup_pool/lesoft && sha256sum -c "`$(basename "`$ARCH").sha256")
echo "IX_POSTGRES_ARCHIVED_OK=`$ARCH"
"@
        Invoke-TrueNasInteractiveBash $remoteScript
    }

    'Migrate' {
        $null = Assert-VerifiedBackupReceipt
        if (-not $CompatibilityVerified) {
            Invoke-KeyParityGate
        }
        Confirm-OperatorStep "Confirm maintenance window active, legacy workers may be stopped, fresh off-NAS DB+storage restore PASSED, and ready to apply 007 -> 008 -> 009"
        foreach ($p in @($m007Path, $m008Path, $m009Path)) {
            if (-not (Test-Path -LiteralPath $p)) { throw "Required migration file missing: $p" }
        }
        $h007 = Get-Sha256Hex $m007Path
        $h008 = Get-Sha256Hex $m008Path
        $h009 = Get-Sha256Hex $m009Path
        if ($h007 -ne '9dea9720ed21301d4cc5506cb2df26566c7a8887976426a8612c0406138573cb') {
            throw "Unexpected SHA-256 on 007: $h007"
        }
        if ($h008 -ne 'c0e685fe5842d2f24fb928777b4fc94098a384554b357fd662c4eefe19300f56') {
            throw "Unexpected SHA-256 on 008: $h008"
        }
        if ($h009 -ne '615087b284e7619e6df2cec0402c9ea8da312ec0e435d84739ea2dddc8de3efc') {
            throw "Unexpected SHA-256 on 009: $h009"
        }
        if (-not [string]::IsNullOrWhiteSpace($AuthUsersExportPath)) {
            if (-not (Test-Path -LiteralPath $AuthUsersExportPath -PathType Leaf)) {
                throw "Specified -AuthUsersExportPath does not exist: $AuthUsersExportPath"
            }
            if (-not (Test-Path -LiteralPath $reconcileSrc -PathType Leaf)) {
                throw "Required reconciliation script missing: $reconcileSrc"
            }
        }

        $ts = Get-Date -Format 'yyyyMMdd_HHmmss'
        $stage = Join-Path $env:TEMP "lesoft_mig_stage_$ts"
        New-Item -ItemType Directory -Force -Path $stage | Out-Null
        try {
            Copy-Item -LiteralPath $m007Path -Destination (Join-Path $stage '007_transitional_postgrest_security.sql')
            Copy-Item -LiteralPath $m008Path -Destination (Join-Path $stage '008_scoped_admin_rpcs.sql')
            Copy-Item -LiteralPath $m009Path -Destination (Join-Path $stage '009_complete_supabase_replacement.sql')
            $migManifest = @"
$h007  007_transitional_postgrest_security.sql
$h008  008_scoped_admin_rpcs.sql
$h009  009_complete_supabase_replacement.sql
"@ -replace "`r`n", "`n"
            [System.IO.File]::WriteAllText((Join-Path $stage 'MIGRATIONS.sha256'), ($migManifest + "`n"), (New-Object System.Text.UTF8Encoding($false)))

            $null = & ssh -i $KeyPath -o IdentitiesOnly=yes $target "mkdir -m 0700 -p /tmp/lesoft_cutover_$ts"
            if ($LASTEXITCODE -ne 0) { throw "Failed creating remote staging dir /tmp/lesoft_cutover_$ts" }
            $scpInputs = @(
                (Join-Path $stage '007_transitional_postgrest_security.sql'),
                (Join-Path $stage '008_scoped_admin_rpcs.sql'),
                (Join-Path $stage '009_complete_supabase_replacement.sql'),
                (Join-Path $stage 'MIGRATIONS.sha256')
            )
            $reconcileRemoteCmd = ''
            if (-not [string]::IsNullOrWhiteSpace($AuthUsersExportPath)) {
                $authExt = [IO.Path]::GetExtension($AuthUsersExportPath)
                $authDestName = "auth_users_export$authExt"
                & scp -i $KeyPath -o IdentitiesOnly=yes -- $AuthUsersExportPath "${target}:/tmp/lesoft_cutover_$ts/$authDestName"
                if ($LASTEXITCODE -ne 0) {
                    $null = & ssh -i $KeyPath -o IdentitiesOnly=yes $target "rm -rf '/tmp/lesoft_cutover_$ts'" 2>$null
                    throw "scp transfer of Option A auth export failed with exit code $LASTEXITCODE"
                }
                & scp -i $KeyPath -o IdentitiesOnly=yes -- $reconcileSrc "${target}:/tmp/lesoft_cutover_$ts/reconcile-supabase-export.py"
                if ($LASTEXITCODE -ne 0) {
                    $null = & ssh -i $KeyPath -o IdentitiesOnly=yes $target "rm -rf '/tmp/lesoft_cutover_$ts'" 2>$null
                    throw "scp transfer of reconcile-supabase-export.py failed with exit code $LASTEXITCODE"
                }
                $reconcileRemoteCmd = @"
chmod 600 '/tmp/lesoft_cutover_$ts/$authDestName'
if [ -d '$SupabaseExportDir' ]; then
  echo "=== [OPTION A RECONCILE DRY-RUN] ==="
  python3 '/tmp/lesoft_cutover_$ts/reconcile-supabase-export.py' --export-dir '$SupabaseExportDir' --auth-users-export '/tmp/lesoft_cutover_$ts/$authDestName' --skip-inactive-users --pg-cmd 'sudo docker exec -i lesoft-postgres psql -U admin -d lesoft'
  read -r -p "Review Option A dry-run summary above. Type 'yes' to commit (--apply): " REC_ANS
  if [ "`$REC_ANS" != "yes" ]; then
    echo "ABORTED_BEFORE_RECONCILE_APPLY" >&2
    exit 25
  fi
  echo "=== [OPTION A RECONCILE APPLY] ==="
  python3 '/tmp/lesoft_cutover_$ts/reconcile-supabase-export.py' --apply --export-dir '$SupabaseExportDir' --auth-users-export '/tmp/lesoft_cutover_$ts/$authDestName' --require-active-auth-coverage --skip-inactive-users --pg-cmd 'sudo docker exec -i lesoft-postgres psql -U admin -d lesoft'
  REMAINING_PLACEHOLDERS=`$(sudo docker exec -i lesoft-postgres psql -U admin -d lesoft -v ON_ERROR_STOP=1 -At <<'EOSQL'
SELECT count(*) FROM public.users WHERE lower(COALESCE(is_active::text, '0')) IN ('1', 'true', 't') AND (password_hash = 'managed_by_supabase_auth' OR password_hash !~ '^\`$2[aby]\`$');
EOSQL
)
  if [ "`$REMAINING_PLACEHOLDERS" != "0" ]; then
    echo "OPTION_A_ACTIVE_BCRYPT_CHECK_FAILED remaining=`$REMAINING_PLACEHOLDERS" >&2
    exit 23
  fi
  echo "OPTION_A_AUTH_AND_RECONCILE_OK"
else
  echo "ABORT: Expected Supabase export dir not found at $SupabaseExportDir" >&2
  exit 24
fi
"@
            }
            & scp -i $KeyPath -o IdentitiesOnly=yes -- @scpInputs "${target}:/tmp/lesoft_cutover_$ts/"
            if ($LASTEXITCODE -ne 0) {
                $null = & ssh -i $KeyPath -o IdentitiesOnly=yes $target "rm -rf '/tmp/lesoft_cutover_$ts'" 2>$null
                throw "scp transfer of migration bundle failed with exit code $LASTEXITCODE"
            }

            $remoteScript = @"
set -euo pipefail
cleanup_mig() { rm -rf '/tmp/lesoft_cutover_$ts'; }
trap cleanup_mig EXIT INT TERM HUP
sudo -v
cd '/tmp/lesoft_cutover_$ts'
sha256sum -c MIGRATIONS.sha256
sudo docker exec lesoft-postgres psql -U admin -d lesoft -v ON_ERROR_STOP=1 -At -c "SELECT current_database() || '|' || current_user || '|' || version();"
for wk in lesoft-nas-pull-worker lesoft-truenas-cloud-sync; do
  if sudo docker ps --format '{{.Names}}' | grep -qx "`$wk"; then
    sudo docker stop "`$wk"
  fi
done
sudo docker exec -i lesoft-postgres psql -v ON_ERROR_STOP=1 -U admin -d lesoft < 007_transitional_postgrest_security.sql
sudo docker exec -i lesoft-postgres psql -v ON_ERROR_STOP=1 -U admin -d lesoft < 008_scoped_admin_rpcs.sql
sudo docker exec -i lesoft-postgres psql -v ON_ERROR_STOP=1 -U admin -d lesoft < 009_complete_supabase_replacement.sql
ROLE_COUNT=`$(sudo docker exec lesoft-postgres psql -U admin -d lesoft -v ON_ERROR_STOP=1 -At -c "SELECT count(*) FROM pg_roles WHERE rolname IN ('authenticator','web_anon','nas_authenticated');")
if [ "`$ROLE_COUNT" != "3" ]; then
  echo "POST_MIGRATION_ROLE_CHECK_FAILED count=`$ROLE_COUNT" >&2
  exit 21
fi
FN_COUNT=`$(sudo docker exec lesoft-postgres psql -U admin -d lesoft -v ON_ERROR_STOP=1 -At -c "SELECT count(*) FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname='public' AND p.proname IN ('erp_validate_operator_session','apply_inventory_decrement');")
if [ "`$FN_COUNT" -lt 2 ]; then
  echo "POST_MIGRATION_009_CHECK_FAILED count=`$FN_COUNT" >&2
  exit 22
fi
$reconcileRemoteCmd
echo "MIGRATIONS_007_008_009_APPLIED_OK"
"@
            Invoke-TrueNasInteractiveBash $remoteScript
        }
        finally {
            Remove-Item -Recurse -Force -LiteralPath $stage -ErrorAction SilentlyContinue
        }
    }

    'Authenticator' {
        $null = Assert-VerifiedBackupReceipt
        if (-not $CompatibilityVerified) {
            Invoke-KeyParityGate
        }
        Confirm-OperatorStep "Confirm Migrations 007 & 008 passed, verified pre-cutover backup exists, maintenance window is active, and you have the PostgREST rollback procedure ready"
        $remoteScript = @'
set -euo pipefail
sudo -v
echo "=== [1/4] Verifying Migrations 007 & 008 roles/RPCs exist on lesoft-postgres BEFORE authenticator cutover ==="
ROLE_CHECK=$(sudo docker exec lesoft-postgres psql -U admin -d lesoft -v ON_ERROR_STOP=1 -At -c "SELECT count(*) FROM pg_roles WHERE rolname IN ('authenticator','web_anon','nas_authenticated');")
if [ "$ROLE_CHECK" != "3" ]; then
  echo "ABORT: Required roles (authenticator, web_anon, nas_authenticated) not found on lesoft-postgres (count=$ROLE_CHECK). Apply 007 & 008 first." >&2
  exit 31
fi
echo "=== [2/4] Saving private umask-077 PostgREST rollback snapshot & rollback steps ==="
umask 077
mkdir -m 0700 -p "$HOME/.lesoft_private_snapshots"
TS=$(date +%Y%m%d_%H%M%S)
SNAP="$HOME/.lesoft_private_snapshots/postgrest_precutover_${TS}.json"
ROLLBACK_NOTE="$HOME/.lesoft_private_snapshots/rollback_postgrest_${TS}.txt"
sudo docker inspect lesoft-db-api-lesoft-db-api-1 > "$SNAP"
chmod 600 "$SNAP"
sudo docker inspect lesoft-db-api-lesoft-db-api-1 --format 'project={{index .Config.Labels "com.docker.compose.project"}} files={{index .Config.Labels "com.docker.compose.project.config_files"}} workdir={{index .Config.Labels "com.docker.compose.project.working_dir"}}'
sudo docker exec lesoft-postgres psql -U admin -d lesoft -v ON_ERROR_STOP=1 -At -c "SELECT rolname, rolsuper, rolinherit, rolcanlogin FROM pg_roles WHERE rolname='authenticator';"
cat > "$ROLLBACK_NOTE" <<EOF
# PostgREST Authenticator Cutover Rollback Procedure ($TS)
# 1. Re-apply previous PGRST_DB_URI & PGRST_DB_ANON_ROLE saved privately inside $SNAP in TrueNAS App / compose UI.
# 2. Force-recreate lesoft-db-api-lesoft-db-api-1 and reload schema cache: sudo docker kill -s USR1 lesoft-db-api-lesoft-db-api-1
# 3. Verify connections in pg_stat_activity and shred temporary snapshot files once cutover is verified.
EOF
chmod 600 "$ROLLBACK_NOTE"
echo "=== [3/4] Setting authenticator password silently via psql \getenv without logging secrets ==="
read -rsp "Enter high-entropy password (>=16 chars) for PostgreSQL role authenticator: " AUTH_PW; echo
export AUTH_PW
sudo docker exec -i -e AUTH_PW lesoft-postgres psql -v ON_ERROR_STOP=1 -U admin -d lesoft <<'SQL'
\getenv auth_pw AUTH_PW
SELECT length(:'auth_pw') >= 16 AS pw_len_ok \gset
\if :pw_len_ok
SELECT format('ALTER ROLE authenticator WITH LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT PASSWORD %L;', :'auth_pw') \gexec
\else
DO $$ BEGIN RAISE EXCEPTION 'Password must be at least 16 characters'; END $$;
\endif
SQL
python3 - <<'PY' > "$HOME/.lesoft_private_snapshots/pgrst_uri_instructions.txt"
import os, urllib.parse
pw = urllib.parse.quote(os.environ["AUTH_PW"], safe="")
print("# Paste into private TrueNAS compose / App edit UI for PGRST_DB_URI (shred file immediately after applying):")
print(f"postgres://authenticator:{pw}@lesoft-postgres:5432/lesoft")
PY
chmod 600 "$HOME/.lesoft_private_snapshots/pgrst_uri_instructions.txt"
unset AUTH_PW
echo "=== [4/4] Manual operator UI/compose update required (live PostgREST NOT auto-restarted) ==="
echo "Rollback instructions saved (0600): $ROLLBACK_NOTE"
echo "Encoded PGRST_DB_URI instructions saved (0600): $HOME/.lesoft_private_snapshots/pgrst_uri_instructions.txt"
echo "After updating TrueNAS App / compose manually and recreating lesoft-db-api:"
echo "  1) sudo docker kill -s USR1 lesoft-db-api-lesoft-db-api-1"
echo "  2) sudo docker exec lesoft-postgres psql -U admin -d lesoft -c \"SELECT usename, application_name, state FROM pg_stat_activity WHERE application_name LIKE 'PostgREST%';\""
echo "  3) Run unauthenticated anon (expect HTTP 401/403) + nas_authenticated (expect HTTP 200) authorization checks."
echo "  4) Shred $HOME/.lesoft_private_snapshots/pgrst_uri_instructions.txt and precutover JSON once verified."
'@
        Invoke-TrueNasInteractiveBash $remoteScript
    }

    'Workers' {
        $null = Assert-VerifiedBackupReceipt
        if (-not $PostgrestAuthVerified) {
            throw "Refusing Workers deploy without -PostgrestAuthVerified confirming PostgREST authenticator transition and authorization tests passed."
        }
        Confirm-OperatorStep "Confirm PostgREST authenticator cutover & authorization checks verified before deploying NAS Storage & Pull Worker scripts"
        $stHash = Get-Sha256Hex $storageSrc
        $pwHash = Get-Sha256Hex $pullWorkerSrc
        if ($stHash -ne '009e197a3505f4be7529e6be4f1544f2e5981bb1f3a3e54b154e51552705fcbb') {
            throw "Unexpected nas-storage-server.js SHA-256: $stHash"
        }
        if ($pwHash -ne 'd4f350ceec902fa6ea3d5301a4fa71f0e4d355090e0eaf0a1729c064412e2f43') {
            throw "Unexpected nas-pull-replication-worker.cjs SHA-256: $pwHash"
        }
        if (-not (Test-Path -LiteralPath $reconcileSrc -PathType Leaf)) {
            throw "Required reconciliation script missing: $reconcileSrc"
        }
        $ts = Get-Date -Format 'yyyyMMdd_HHmmss'
        $null = & ssh -i $KeyPath -o IdentitiesOnly=yes $target "mkdir -m 0700 -p /tmp/lesoft_workers_$ts"
        if ($LASTEXITCODE -ne 0) { throw "Failed creating /tmp/lesoft_workers_$ts on TrueNAS" }
        & scp -i $KeyPath -o IdentitiesOnly=yes -- $storageSrc "${target}:/tmp/lesoft_workers_$ts/nas-storage-server.js.new"
        if ($LASTEXITCODE -ne 0) {
            $null = & ssh -i $KeyPath -o IdentitiesOnly=yes $target "rm -rf '/tmp/lesoft_workers_$ts'" 2>$null
            throw "scp upload of nas-storage-server.js failed with exit $LASTEXITCODE"
        }
        & scp -i $KeyPath -o IdentitiesOnly=yes -- $pullWorkerSrc "${target}:/tmp/lesoft_workers_$ts/nas-pull-replication-worker.cjs.new"
        if ($LASTEXITCODE -ne 0) {
            $null = & ssh -i $KeyPath -o IdentitiesOnly=yes $target "rm -rf '/tmp/lesoft_workers_$ts'" 2>$null
            throw "scp upload of nas-pull-replication-worker.cjs failed with exit $LASTEXITCODE"
        }
        & scp -i $KeyPath -o IdentitiesOnly=yes -- $reconcileSrc "${target}:/tmp/lesoft_workers_$ts/reconcile-supabase-export.py"
        if ($LASTEXITCODE -ne 0) {
            $null = & ssh -i $KeyPath -o IdentitiesOnly=yes $target "rm -rf '/tmp/lesoft_workers_$ts'" 2>$null
            throw "scp upload of reconcile-supabase-export.py failed with exit $LASTEXITCODE"
        }

        $pullWorkerAction = if ($RestartLegacyPullWorker) {
            @"
if sudo docker ps -a --format '{{.Names}}' | grep -qx 'lesoft-nas-pull-worker'; then
  sudo docker restart lesoft-nas-pull-worker
  PW_ACTUAL=`$(sudo docker exec lesoft-nas-pull-worker sha256sum /app/nas-pull-replication-worker.cjs | awk '{print `$1}')
  if [ "`$PW_ACTUAL" != "$pwHash" ]; then
    echo "ABORT: In-container pull worker hash mismatch (`$PW_ACTUAL)" >&2
    exit 43
  fi
fi
"@
        } else {
            @"
for wk in lesoft-nas-pull-worker lesoft-truenas-cloud-sync truenas-cloud-sync-daemon; do
  if sudo docker ps --format '{{.Names}}' | grep -qx "`$wk"; then
    sudo docker stop "`$wk"
  fi
  if sudo docker ps -a --format '{{.Names}}' | grep -qx "`$wk"; then
    sudo docker update --restart=no "`$wk" >/dev/null || true
  fi
done
if command -v systemctl >/dev/null 2>&1 && systemctl list-unit-files --type=service 2>/dev/null | grep -q '^truenas-cloud-sync-daemon\.service'; then
  sudo systemctl stop truenas-cloud-sync-daemon || true
  sudo systemctl disable truenas-cloud-sync-daemon || true
fi
echo "LEGACY_SUPABASE_WORKERS_STOPPED=1"
"@
        }

        $remoteScript = @"
set -euo pipefail
cleanup_wk() { rm -rf '/tmp/lesoft_workers_$ts'; }
trap cleanup_wk EXIT INT TERM HUP
sudo -v
AUTH_ACTIVE=`$(sudo docker exec lesoft-postgres psql -U admin -d lesoft -v ON_ERROR_STOP=1 -At -c "SELECT count(*) FROM pg_stat_activity WHERE usename='authenticator' AND application_name LIKE 'PostgREST%';")
if [ "`$AUTH_ACTIVE" -lt 1 ]; then
  echo "ABORT: PostgREST is not actively connected as role authenticator in pg_stat_activity (count=`$AUTH_ACTIVE)." >&2
  exit 41
fi
ST_CONTAINER=""
for cand in lesoft-storage-lesoft-storage-1 lesoft-storage; do
  if sudo docker inspect "`$cand" >/dev/null 2>&1; then
    ST_CONTAINER="`$cand"
    break
  fi
done
if [ -z "`$ST_CONTAINER" ]; then
  echo "ABORT: Could not locate NAS storage container (checked lesoft-storage-lesoft-storage-1, lesoft-storage)." >&2
  exit 42
fi
cd '/tmp/lesoft_workers_$ts'
echo '$stHash  nas-storage-server.js.new' | sha256sum -c
echo '$pwHash  nas-pull-replication-worker.cjs.new' | sha256sum -c
test -f /mnt/data_pool/lesoft/lesoft-storage/nas-storage-server.js
test -f /mnt/data_pool/lesoft/nas-pull-replication-worker.cjs
sudo cp -p /mnt/data_pool/lesoft/lesoft-storage/nas-storage-server.js "/mnt/backup_pool/lesoft/nas-storage-server.js.bak_$ts"
sudo cp -p /mnt/data_pool/lesoft/nas-pull-replication-worker.cjs "/mnt/backup_pool/lesoft/nas-pull-replication-worker.cjs.bak_$ts"
sudo install -m 0644 nas-storage-server.js.new /mnt/data_pool/lesoft/lesoft-storage/nas-storage-server.js
sudo install -m 0644 nas-pull-replication-worker.cjs.new /mnt/data_pool/lesoft/nas-pull-replication-worker.cjs
$pullWorkerAction
sudo docker restart "`$ST_CONTAINER"
sleep 3
ST_RUNNING=`$(sudo docker inspect "`$ST_CONTAINER" --format '{{.State.Running}}')
if [ "`$ST_RUNNING" != "true" ]; then
  echo "ABORT: Storage container `$ST_CONTAINER failed to stay running." >&2
  exit 44
fi
ST_HASH_IN_CONTAINER=`$(sudo docker exec "`$ST_CONTAINER" node -e "const fs=require('fs'),c=require('crypto');console.log(c.createHash('sha256').update(fs.readFileSync('/usr/src/app/nas-storage-server.js')).digest('hex'))")
if [ "`$ST_HASH_IN_CONTAINER" != "$stHash" ]; then
  echo "ABORT: In-container storage server hash mismatch (`$ST_HASH_IN_CONTAINER != $stHash)" >&2
  exit 45
fi
ST_PORT=`$(sudo docker inspect "`$ST_CONTAINER" --format '{{range .Config.Env}}{{println .}}{{end}}' | sed -n 's/^PORT=//p' | head -n 1)
if [ -z "`$ST_PORT" ]; then ST_PORT=8080; fi
sudo docker exec -e ST_PORT="`$ST_PORT" "`$ST_CONTAINER" node -e "fetch('http://127.0.0.1:' + process.env.ST_PORT + '/health').then(async r => { if (!r.ok) process.exit(1); console.log(await r.text()); }).catch(() => process.exit(1))" 2>/dev/null || \
  sudo docker exec "`$ST_CONTAINER" wget -qO- "http://127.0.0.1:`${ST_PORT}/health"
ST_HOST_PORT=`$(sudo docker port "`$ST_CONTAINER" "`${ST_PORT}/tcp" 2>/dev/null | head -n 1 | awk -F: '{print `$NF}')
if [ -z "`$ST_HOST_PORT" ]; then ST_HOST_PORT=8081; fi
if [ -d '$SupabaseExportDir/storage/make-order-files' ]; then
  TRANSIENT_STORAGE_JWT=`$(sudo docker exec "`$ST_CONTAINER" node -e "const crypto=require('crypto');const sec=process.env.NAS_JWT_SECRET_B64?Buffer.from(process.env.NAS_JWT_SECRET_B64,'base64').toString('utf8'):String(process.env.NAS_JWT_SECRET||'');if(sec.length<32)process.exit(2);const b=o=>Buffer.from(JSON.stringify(o)).toString('base64url');const now=Math.floor(Date.now()/1000);const d=b({alg:'HS256',typ:'JWT'})+'.'+b({role:'nas_authenticated',sub:'cutover-storage-sync',iat:now,exp:now+300});const s=crypto.createHmac('sha256',sec).update(d).digest('base64url');process.stdout.write(d+'.'+s);")
  LESOFT_EXP_DIR='$SupabaseExportDir' LESOFT_ST_PORT="`$ST_HOST_PORT" LESOFT_VERIFY_JWT="`$TRANSIENT_STORAGE_JWT" python3 - <<'PY'
import hashlib, os, sys, urllib.error, urllib.parse, urllib.request
from pathlib import Path
src_root = Path(os.environ['LESOFT_EXP_DIR']) / 'storage' / 'make-order-files'
dst_root = Path('/mnt/data_pool/lesoft/lesoft-storage/uploads')
base_url = 'http://127.0.0.1:' + os.environ['LESOFT_ST_PORT']
jwt = os.environ['LESOFT_VERIFY_JWT']
known = ('make-order-files/', 'make-catalog/', 'product-images/', 'cad-models/')
conflicts = []
for p in sorted(src_root.rglob('*')):
    if not p.is_file(): continue
    src_bytes = p.read_bytes()
    if len(src_bytes) <= 0:
        conflicts.append((p.name, 'empty_source'))
        continue
    rel = p.relative_to(src_root).as_posix()
    trel = rel if rel.startswith(known) else f'make-order-files/{rel}'
    enc = dst_root / (trel + '.enc')
    if enc.exists():
        src_sha = hashlib.sha256(src_bytes).hexdigest()
        req = urllib.request.Request(f"{base_url}/files/{urllib.parse.quote(trel, safe='/')}", headers={'Authorization': f'Bearer {jwt}'})
        with urllib.request.urlopen(req, timeout=20) as r:
            got = r.read()
        if hashlib.sha256(got).hexdigest() != src_sha:
            conflicts.append((trel, 'existing_enc_mismatch'))
if conflicts:
    print('STORAGE_PREEXISTING_CONFLICT=' + str(conflicts))
    sys.exit(47)
PY
  printf '%s' "`$TRANSIENT_STORAGE_JWT" | python3 '/tmp/lesoft_workers_$ts/reconcile-supabase-export.py' --storage-only --export-dir '$SupabaseExportDir' --storage-url "http://127.0.0.1:`${ST_HOST_PORT}" --storage-jwt-stdin
  LESOFT_EXP_DIR='$SupabaseExportDir' LESOFT_ST_PORT="`$ST_HOST_PORT" LESOFT_VERIFY_JWT="`$TRANSIENT_STORAGE_JWT" python3 - <<'PY'
import hashlib, os, sys, urllib.error, urllib.parse, urllib.request
from pathlib import Path
src_root = Path(os.environ['LESOFT_EXP_DIR']) / 'storage' / 'make-order-files'
dst_root = Path('/mnt/data_pool/lesoft/lesoft-storage/uploads')
base_url = 'http://127.0.0.1:' + os.environ['LESOFT_ST_PORT']
jwt = os.environ['LESOFT_VERIFY_JWT']
known = ('make-order-files/', 'make-catalog/', 'product-images/', 'cad-models/')
total = 0; ok_lef1 = 0; roundtrip_ok = 0; failed = []
first_rel = None
for p in sorted(src_root.rglob('*')):
    if not p.is_file(): continue
    total += 1
    src_bytes = p.read_bytes()
    src_sha = hashlib.sha256(src_bytes).hexdigest()
    rel = p.relative_to(src_root).as_posix()
    trel = rel if rel.startswith(known) else f'make-order-files/{rel}'
    if first_rel is None:
        first_rel = trel
    enc = dst_root / (trel + '.enc')
    if not enc.exists() or enc.stat().st_size <= 32 or enc.read_bytes()[:4] != b'LEF1':
        failed.append((trel, 'missing_or_no_lef1'))
        continue
    ok_lef1 += 1
    try:
        req = urllib.request.Request(f"{base_url}/files/{urllib.parse.quote(trel, safe='/')}", headers={'Authorization': f'Bearer {jwt}'})
        with urllib.request.urlopen(req, timeout=20) as r:
            got = r.read()
        if len(got) == len(src_bytes) and hashlib.sha256(got).hexdigest() == src_sha:
            roundtrip_ok += 1
        else:
            failed.append((trel, f'size_or_sha_mismatch got={len(got)} exp={len(src_bytes)}'))
    except Exception as e:
        failed.append((trel, str(e)))
unauth_code = 0
if first_rel:
    try:
        urllib.request.urlopen(f"{base_url}/files/{urllib.parse.quote(first_rel, safe='/')}", timeout=10)
    except urllib.error.HTTPError as he:
        unauth_code = he.code
print(f'EXPORTED_STORAGE_CHECK total={total} ok_lef1={ok_lef1} roundtrip_sha256_ok={roundtrip_ok} unauth_http={unauth_code} failed={len(failed)}')
if failed or roundtrip_ok != total or unauth_code != 401:
    for f in failed: print('STORAGE_VERIFY_FAIL=' + str(f))
    sys.exit(46)
PY
  unset TRANSIENT_STORAGE_JWT
fi
echo "WORKERS_DEPLOYED_AND_VERIFIED=1 storage_container=`$ST_CONTAINER port=`$ST_PORT"
"@
        Invoke-TrueNasInteractiveBash $remoteScript
    }

    'MintPilotJwt' {
        $null = Assert-VerifiedBackupReceipt
        if (-not $CompatibilityVerified) {
            Invoke-KeyParityGate
        }
        if (-not $MigrationsApplied) {
            throw "MintPilotJwt blocked (fail-closed): supply -MigrationsApplied only after Migrations 007 and 008 succeed."
        }
        if (-not $PostgrestAuthVerified) {
            throw "MintPilotJwt blocked (fail-closed): supply -PostgrestAuthVerified only after PostgREST authenticator cutover and authorization checks pass."
        }
        if (-not $PilotPreflightVerified) {
            throw "MintPilotJwt blocked (fail-closed): supply -PilotPreflightVerified only after sign-and-stage-pilot.ps1 -Mode PilotPreflight and workstation backup prerequisites pass."
        }
        if ($WorkstationId -notmatch '^[a-zA-Z0-9][a-zA-Z0-9._-]{2,63}$') {
            throw "Invalid WorkstationId '$WorkstationId': must match ^[a-zA-Z0-9][a-zA-Z0-9._-]{2,63}$."
        }
        Confirm-OperatorStep "Confirm all prerequisites verified for workstation '$WorkstationId' (TTL=${TtlDays}d) before minting JWT"

        $sealedOut = Join-Path -Path $env:TEMP -ChildPath "${WorkstationId}.sealed.json"
        $secKey = Read-Host -AsSecureString "Enter PostgREST/Storage HS256 signing secret (input hidden)"
        $bstr = [IntPtr]::Zero
        $bstr = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($secKey)
        $plain = $null
        try {
            $plain = [Runtime.InteropServices.Marshal]::PtrToStringUni($bstr)
            $psi = New-Object System.Diagnostics.ProcessStartInfo
            $psi.FileName = 'node'
            $psi.Arguments = "`"$mintScript`" --secret-stdin --workstation-id `"$WorkstationId`" --ttl-days $TtlDays --compat-verified --out-sealed-file `"$sealedOut`""
            $psi.UseShellExecute = $false
            $psi.RedirectStandardInput = $true
            $psi.RedirectStandardOutput = $true
            $psi.RedirectStandardError = $true
            $psi.CreateNoWindow = $true

            $proc = New-Object System.Diagnostics.Process
            $proc.StartInfo = $psi
            if (-not $proc.Start()) {
                throw "Failed starting node process for $mintScript"
            }
            $utf8NoBom = New-Object System.Text.UTF8Encoding($false)
            $stdinWriter = New-Object System.IO.StreamWriter($proc.StandardInput.BaseStream, $utf8NoBom)
            $stdinWriter.Write($plain)
            $stdinWriter.Flush()
            $stdinWriter.Close()

            $stdOut = $proc.StandardOutput.ReadToEnd()
            $stdErr = $proc.StandardError.ReadToEnd()
            $proc.WaitForExit()
            if ($stdOut) { Write-Host $stdOut.TrimEnd() }
            if ($stdErr) { Write-Warning $stdErr.TrimEnd() }
            if ($proc.ExitCode -ne 0) {
                throw "JWT minting failed with exit code $($proc.ExitCode)"
            }
            Write-Host "Sealed pilot JWT written to $sealedOut (provision into $WorkstationId safeStorage and immediately shred temp file)."
        }
        finally {
            if ($bstr -ne [IntPtr]::Zero) {
                [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($bstr)
            }
            $plain = $null
            if ($secKey) { $secKey.Dispose() }
        }
    }
}
$global:LASTEXITCODE = 0
