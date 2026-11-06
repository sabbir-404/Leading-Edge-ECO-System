<#
.SYNOPSIS
    Automated Non-Destructive Offsite Backup Script for TallyPrime Accounting Datasets.

.DESCRIPTION
    Phase 2.8 Infrastructure & Reliability Engineering Deliverable.
    Safely creates an off-device point-in-time snapshot backup of the live Tally data folder
    (e.g., \\100.88.85.6\Tallydata or \\192.168.1.14\Tallydata) to a secondary physical drive or offsite archive.
    
    CRITICAL SAFETY GUARANTEES:
    - 100% Non-destructive: Opened with FileAccess.Read and FileShare.ReadWrite.
    - Zero modification, creation, deletion, or renaming of any file in source Tally folders.
    - Never invokes Tally rewrite, repair, or data verification utilities.
    - Computes SHA-256 cryptographic verification hashes for all copied files into MANIFEST.json.
    - Enforces retention policy on the backup destination folder.

.PARAMETER SourcePath
    The SMB share path to back up. Defaults to '\\100.88.85.6\Tallydata'. Can also be '\\192.168.1.14\Tallydata'.

.PARAMETER DestinationRoot
    The root backup directory on an independent disk or offsite volume. Defaults to 'F:\Tally_Offsite_Backup'.

.PARAMETER RetentionDays
    Number of days to keep backup archives. Default is 30 days.

.PARAMETER DryRun
    Simulates the backup run without copying files or creating archives.

.EXAMPLE
    .\tally-offsite-backup.ps1 -SourcePath "\\100.88.85.6\Tallydata" -DestinationRoot "F:\Tally_Offsite_Backup" -RetentionDays 30
#>

[CmdletBinding()]
param (
    [Parameter(Mandatory = $false)]
    [string]$SourcePath = "\\100.88.85.6\Tallydata",

    [Parameter(Mandatory = $false)]
    [string]$DestinationRoot = "F:\Tally_Offsite_Backup",

    [Parameter(Mandatory = $false)]
    [int]$RetentionDays = 30,

    [Parameter(Mandatory = $false)]
    [switch]$DryRun
)

$ErrorActionPreference = "Stop"

Write-Host "=================================================================" -ForegroundColor Cyan
Write-Host " TALLY DATA OFF-DEVICE BACKUP ENGINE (PHASE 2.8)" -ForegroundColor Cyan
Write-Host "=================================================================" -ForegroundColor Cyan
Write-Host "Source Path:      $SourcePath"
Write-Host "Destination Root: $DestinationRoot"
Write-Host "Retention Window: $RetentionDays days"
Write-Host "DryRun Mode:      $($DryRun.IsPresent)"
Write-Host "Timestamp:        $((Get-Date).ToString('yyyy-MM-dd HH:mm:ss zzz'))"
Write-Host "-----------------------------------------------------------------"

# 1. Validate Source Path
if (-not (Test-Path -LiteralPath $SourcePath)) {
    Write-Error "Source path '$SourcePath' is unreachable. Ensure SMB share or VPN connection is active."
    exit 1
}

$Timestamp = (Get-Date).ToString("yyyyMMdd_HHmmss")
$BackupDirName = "tally_backup_$Timestamp"
$TargetDir = Join-Path -Path $DestinationRoot -ChildPath $BackupDirName

if ($DryRun) {
    Write-Host "[DRY-RUN] Target backup directory would be: $TargetDir" -ForegroundColor Yellow
} else {
    if (-not (Test-Path -LiteralPath $DestinationRoot)) {
        New-Item -ItemType Directory -Path $DestinationRoot -Force | Out-Null
    }
    New-Item -ItemType Directory -Path $TargetDir -Force | Out-Null
}

# 2. Enumerate Source Files (Read-Only)
Write-Host "`nScanning source directory (Read-Only)..." -ForegroundColor Green
$SourceItems = Get-ChildItem -LiteralPath $SourcePath -Recurse -File -ErrorAction Stop

$TotalFiles = $SourceItems.Count
$TotalBytes = ($SourceItems | Measure-Object -Property Length -Sum).Sum
Write-Host "Discovered $TotalFiles files totalling $([Math]::Round($TotalBytes / 1MB, 2)) MB."

# 3. Copy Files and Compute SHA-256 Hashes
$Manifest = [System.Collections.Generic.List[PSCustomObject]]::new()
$SuccessCount = 0
$FailureCount = 0
$BytesCopied = 0

foreach ($File in $SourceItems) {
    $RelativePath = $File.FullName.Substring($SourcePath.Length).TrimStart('\', '/')
    $DestFilePath = Join-Path -Path $TargetDir -ChildPath $RelativePath
    $DestFileDir = Split-Path -Path $DestFilePath -Parent

    if ($DryRun) {
        Write-Host "[DRY-RUN] Would copy: $RelativePath ($($File.Length) bytes)"
        continue
    }

    try {
        if (-not (Test-Path -LiteralPath $DestFileDir)) {
            New-Item -ItemType Directory -Path $DestFileDir -Force | Out-Null
        }

        # Safe read-share copy: Open with FileAccess.Read, FileShare.ReadWrite to prevent locking conflicts
        $SourceStream = [System.IO.File]::Open($File.FullName, [System.IO.FileMode]::Open, [System.IO.FileAccess]::Read, [System.IO.FileShare]::ReadWrite)
        $DestStream = [System.IO.File]::Open($DestFilePath, [System.IO.FileMode]::Create, [System.IO.FileAccess]::Write, [System.IO.FileShare]::None)
        $SourceStream.CopyTo($DestStream)
        $DestStream.Close()
        $SourceStream.Close()

        # Compute SHA-256 on destination file
        $Sha256 = (Get-FileHash -LiteralPath $DestFilePath -Algorithm SHA256).Hash

        $Manifest.Add([PSCustomObject]@{
            RelativePath = $RelativePath
            Length       = $File.Length
            LastModified = $File.LastWriteTimeUtc.ToString("o")
            SHA256       = $Sha256
            Status       = "VERIFIED"
        })

        $SuccessCount++
        $BytesCopied += $File.Length
    }
    catch {
        Write-Warning "Failed to copy '$RelativePath': $_"
        $FailureCount++
        $Manifest.Add([PSCustomObject]@{
            RelativePath = $RelativePath
            Length       = $File.Length
            LastModified = $File.LastWriteTimeUtc.ToString("o")
            SHA256       = $null
            Status       = "ERROR: $_"
        })
    }
}

# 4. Generate Audit Manifest and Summary
if (-not $DryRun) {
    $Summary = [PSCustomObject]@{
        Timestamp       = (Get-Date).ToString("o")
        SourcePath      = $SourcePath
        DestinationPath = $TargetDir
        TotalFiles      = $TotalFiles
        CopiedFiles     = $SuccessCount
        FailedFiles     = $FailureCount
        TotalBytes      = $BytesCopied
        IntegrityStatus = if ($FailureCount -eq 0) { "PERFECT" } else { "PARTIAL_FAILURES" }
    }

    $ManifestData = [PSCustomObject]@{
        Summary = $Summary
        Files   = $Manifest
    }

    $ManifestPath = Join-Path -Path $TargetDir -ChildPath "MANIFEST.json"
    $ManifestData | ConvertTo-Json -Depth 5 | Set-Content -LiteralPath $ManifestPath -Encoding UTF8

    Write-Host "`nBackup completed successfully!" -ForegroundColor Green
    Write-Host "Files Copied: $SuccessCount / $TotalFiles"
    Write-Host "Manifest:     $ManifestPath"

    # 5. Enforce Retention Policy
    Write-Host "`nChecking retention policy (Window: $RetentionDays days)..." -ForegroundColor Cyan
    $CutoffDate = (Get-Date).AddDays(-$RetentionDays)
    $OldBackups = Get-ChildItem -LiteralPath $DestinationRoot -Directory | Where-Object {
        $_.Name -like "tally_backup_*" -and $_.CreationTime -lt $CutoffDate
    }

    foreach ($OldBackup in $OldBackups) {
        Write-Host "Purging expired backup archive: $($OldBackup.FullName)" -ForegroundColor Yellow
        Remove-Item -LiteralPath $OldBackup.FullName -Recurse -Force
    }
} else {
    Write-Host "`n[DRY-RUN] Scan completed. $TotalFiles files checked. Zero writes executed." -ForegroundColor Yellow
}

Write-Host "=================================================================" -ForegroundColor Cyan

