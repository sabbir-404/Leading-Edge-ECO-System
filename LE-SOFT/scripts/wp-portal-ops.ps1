<#
.SYNOPSIS
    WordPress Sales Portal preflight, backup, enc:v1: secret migration, clean HEAD 3b04f32e patch deploy, and rollback tool.
.DESCRIPTION
    Enforces safe pre-deployment checks on https://portal.leadingedge.com.bd (`u844765482@82.112.228.8:65002`)
    and validates the full Backup -> Deploy -> Encrypt wp_options -> Verify -> Rollback lifecycle locally in StageAndVerifyLocal.
    Never logs plaintext keys, ciphertexts, or JWTs.
#>
[CmdletBinding()]
param(
    [ValidateSet('Preflight','StageAndVerifyLocal','BackupLive','DeployLive','RollbackLive','UpdateCfSecret')]
    [string]$Mode = 'Preflight',
    [string]$HostingerHost = '82.112.228.8',
    [string]$SshUser = 'u844765482',
    [int]$SshPort = 65002,
    [string]$KeyPath = '',
    [string]$DevRepoPath = 'F:\Repository\Dev-Leading-Edge',
    [string]$PatchPath = '',
    [string]$PhpExe = 'C:\xampp\php\php.exe',
    [string]$BackupTimestamp = '',
    [string]$PackageTarball = '',
    [string]$ManifestPath = '',
    [switch]$ConfirmDeploy
)

$ErrorActionPreference = 'Stop'

if ([string]::IsNullOrWhiteSpace($KeyPath)) {
    $KeyPath = Join-Path -Path $env:USERPROFILE -ChildPath '.ssh\github_portal_deploy'
}
$repoRoot = Split-Path -Path $PSScriptRoot -Parent
if ([string]::IsNullOrWhiteSpace($PatchPath)) {
    $PatchPath = Join-Path -Path $repoRoot -ChildPath 'release\FINAL_DEPLOYMENT_READINESS\PROPOSED_WP_PORTAL_HEAD_3b04f32e.patch'
}

function Invoke-HostingerBash([string]$ScriptBody) {
    if (-not (Test-Path -LiteralPath $KeyPath)) {
        throw "Hostinger deploy key not found: $KeyPath"
    }
    $bytes = [System.Text.Encoding]::UTF8.GetBytes(($ScriptBody -replace "`r`n", "`n"))
    $b64 = [Convert]::ToBase64String($bytes)
    ssh -i $KeyPath -o BatchMode=yes -o ConnectTimeout=15 -p $SshPort "$SshUser@$HostingerHost" "echo $b64 | base64 -d | bash"
    if ($LASTEXITCODE -ne 0) {
        throw "Remote Hostinger command failed with exit $LASTEXITCODE"
    }
}

switch ($Mode) {
    'Preflight' {
        Write-Host "=== [WP PREFLIGHT] Read-only check against portal.leadingedge.com.bd ==="
        $cmd = @'
set -eu
cd ~/domains/portal.leadingedge.com.bd/public_html
echo "WP_CORE=$(wp core version)"
echo "PHP_CLI=$(php -v | head -n 1)"
wp option get siteurl
wp option get home
wp eval '
echo "AUTH_SALT_OK=" . ((defined("AUTH_SALT") && strlen(AUTH_SALT) >= 32) ? 1 : 0) . "\n";
echo "SECURE_AUTH_SALT_OK=" . ((defined("SECURE_AUTH_SALT") && strlen(SECURE_AUTH_SALT) >= 32) ? 1 : 0) . "\n";
foreach (["le_make_nas_jwt_token","le_make_cf_client_secret","le_make_supabase_service_key"] as $opt) {
  $val = (string) get_option($opt, "");
  $state = ($val === "") ? "EMPTY" : (strpos($val, "enc:v1:") === 0 ? "ENCRYPTED_V1" : "PLAINTEXT_LEN_" . strlen($val));
  echo "OPTION_${opt}=$state\n";
}
'
ls -ld ~/domains/portal.leadingedge.com.bd/private_backups
'@
        Invoke-HostingerBash $cmd
    }

    'StageAndVerifyLocal' {
        Write-Host "=== [WP STAGE & VERIFY LOCAL] Testing clean 3b04f32e Backup -> Patch -> enc:v1: Migration -> Rollback ==="
        if (-not (Test-Path -LiteralPath $PatchPath)) {
            throw "HEAD patch not found: $PatchPath"
        }
        $nodeHelper = @'
const { execFileSync } = require('child_process');
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');

const devRepo = process.argv[2];
const patchPath = process.argv[3];
const phpExe = process.argv[4];
const tmpRoot = path.join(os.tmpdir(), 'le-wp-ops-drill-' + Date.now());
const liveSim = path.join(tmpRoot, 'live_plugins');
const srcClean = path.join(tmpRoot, 'clean_src');
const backupArchive = path.join(tmpRoot, 'plugins_backup.tar.gz');

function dirManifest(root) {
  const out = {};
  const walk = (d) => {
    for (const ent of fs.readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, ent.name);
      if (ent.isDirectory()) walk(p);
      else if (ent.isFile()) {
        const rel = path.relative(root, p).replace(/\\/g, '/');
        out[rel] = crypto.createHash('sha256').update(fs.readFileSync(p)).digest('hex');
      }
    }
  };
  walk(root);
  return out;
}

try {
  fs.mkdirSync(srcClean, { recursive: true });
  const tarTmp = path.join(tmpRoot, 'head.tar');
  execFileSync('git', ['-C', devRepo, 'archive', '--format=tar', `--output=${tarTmp}`, '3b04f32e']);
  execFileSync('tar', ['-xf', tarTmp, '-C', srcClean]);
  fs.rmSync(tarTmp, { force: true });

  // Populate simulated live plugins (unpatched HEAD 3b04f32e)
  fs.mkdirSync(liveSim, { recursive: true });
  for (const pl of ['le-make-sales-portal', 'le-portal-core', 'le-quotation-builder']) {
    fs.cpSync(path.join(srcClean, 'plugins', pl), path.join(liveSim, pl), { recursive: true });
  }
  const preDeployHashes = dirManifest(liveSim);
  console.log('[1/5] Pre-deploy simulated live file count:', Object.keys(preDeployHashes).length);

  // Backup pre-deploy plugins archive
  execFileSync('tar', ['-czf', backupArchive, '-C', liveSim, 'le-make-sales-portal', 'le-portal-core', 'le-quotation-builder']);
  const bkpSha = crypto.createHash('sha256').update(fs.readFileSync(backupArchive)).digest('hex');
  console.log('[2/5] Backup archive created & hashed:', path.basename(backupArchive), 'sha256=' + bkpSha);

  // Apply clean patch to clean_src and validate php -l
  execFileSync('git', ['init', '-q'], { cwd: srcClean });
  execFileSync('git', ['config', 'core.autocrlf', 'false'], { cwd: srcClean });
  execFileSync('git', ['add', '-A'], { cwd: srcClean });
  execFileSync('git', ['-c', 'user.email=ops@leadingedge.com.bd', '-c', 'user.name=Ops', 'commit', '-qm', 'base'], { cwd: srcClean });
  execFileSync('git', ['apply', patchPath], { cwd: srcClean });
  for (const pl of ['le-make-sales-portal', 'le-portal-core', 'le-quotation-builder']) {
    const dest = path.join(liveSim, pl);
    fs.rmSync(dest, { recursive: true, force: true });
    fs.cpSync(path.join(srcClean, 'plugins', pl), dest, { recursive: true });
  }
  const patchedHashes = dirManifest(liveSim);
  const changedCount = Object.keys(patchedHashes).filter(k => patchedHashes[k] !== preDeployHashes[k]).length;
  console.log('[3/5] Deployed patched 3b04f32e plugin files cleanly. Modified file count:', changedCount);

  // Simulate enc:v1: wp_options migration + decrypt parity without logging secrets
  const phpDrill = `
  <?php
  define('ABSPATH', '${liveSim.replace(/\\/g, '/')}/');
  $GLOBALS['le_mock_options'] = [
    'le_make_cf_client_secret' => 'synthetic_plaintext_cf_secret',
    'le_make_supabase_service_key' => 'synthetic_plaintext_service_key',
    'le_make_nas_jwt_token' => 'hdr.payload.sig'
  ];
  $GLOBALS['le_mock_transients'] = ['le_make_nas_online_status' => 'offline'];
  function wp_salt($s='auth') { return 'static-test-wp-salt-at-least-64-characters-long-for-aes-256-gcm'; }
  function get_option($k,$d=false){ return $GLOBALS['le_mock_options'][$k] ?? $d; }
  function update_option($k,$v){ $GLOBALS['le_mock_options'][$k] = $v; return true; }
  function get_transient($k){ return $GLOBALS['le_mock_transients'][$k] ?? false; }
  function set_transient($k,$v,$exp=0){ $GLOBALS['le_mock_transients'][$k] = $v; return true; }
  function sanitize_text_field($s){ return is_string($s) ? strip_tags(trim($s)) : ''; }
  function absint($m){ return abs((int)$m); }
  function wp_remote_get($u,$a=[]){ return []; }
  function wp_remote_retrieve_response_code($r){ return 200; }
  function wp_remote_retrieve_header($r,$h){ return ''; }
  function wp_remote_retrieve_body($r){ return ''; }
  function add_action(){} function add_settings_error(){} function __($s){ return $s; }
  function register_setting(){} function is_wp_error($x){ return false; }
  require_once ABSPATH . 'le-make-sales-portal/includes/class-admin-settings.php';
  require_once ABSPATH . 'le-make-sales-portal/includes/class-nas-db-client.php';
  $settings = LEMakeAdminSettings::get_instance();
  $client = LEMakeNasDbClient::get_instance();
  update_option('le_make_cf_client_secret', $settings->sanitize_cf_secret(get_option('le_make_cf_client_secret')));
  update_option('le_make_supabase_service_key', $settings->sanitize_service_key(get_option('le_make_supabase_service_key')));
  update_option('le_make_nas_jwt_token', $settings->sanitize_nas_jwt_token(get_option('le_make_nas_jwt_token')));
  foreach (['le_make_cf_client_secret','le_make_supabase_service_key','le_make_nas_jwt_token'] as $opt) {
    if (strpos(get_option($opt), 'enc:v1:') !== 0) { fwrite(STDERR, "NOT_ENCRYPTED:$opt"); exit(2); }
  }
  if ($client->get_cf_secret() !== 'synthetic_plaintext_cf_secret') exit(3);
  if ($client->get_service_key() !== 'synthetic_plaintext_service_key') exit(4);
  if ($client->get_nas_token() !== 'hdr.payload.sig') exit(5);
  echo "ENC_V1_MIGRATION_AND_DECRYPT_ROUNDTRIP_OK=1\\n";
  `;
  const drillPhp = path.join(tmpRoot, 'drill_enc.php');
  fs.writeFileSync(drillPhp, phpDrill, 'utf8');
  const encOut = execFileSync(phpExe, [drillPhp], { encoding: 'utf8' });
  process.stdout.write('[4/5] ' + encOut);

  // Execute Rollback from backupArchive and verify exact SHA-256 restoration
  for (const pl of ['le-make-sales-portal', 'le-portal-core', 'le-quotation-builder']) {
    fs.rmSync(path.join(liveSim, pl), { recursive: true, force: true });
  }
  execFileSync('tar', ['-xzf', backupArchive, '-C', liveSim]);
  const rolledBackHashes = dirManifest(liveSim);
  if (JSON.stringify(rolledBackHashes) !== JSON.stringify(preDeployHashes)) {
    throw new Error('Rollback hash mismatch against pre-deploy baseline!');
  }
  console.log('[5/5] Rollback verification passed: 100% byte-for-byte hash parity restored.');
  console.log('WP_OPS_LOCAL_DRILL_PASS=1');
} finally {
  fs.rmSync(tmpRoot, { recursive: true, force: true });
}
'@
        $tmpJs = Join-Path $env:TEMP ("wp_drill_" + [guid]::NewGuid().ToString('N').Substring(0,8) + ".cjs")
        Set-Content -LiteralPath $tmpJs -Value $nodeHelper -Encoding utf8
        try {
            node $tmpJs $DevRepoPath $PatchPath $PhpExe
            if ($LASTEXITCODE -ne 0) { throw "Local WP ops drill failed" }
        } finally {
            Remove-Item -Force -LiteralPath $tmpJs -ErrorAction SilentlyContinue
        }
    }

    'BackupLive' {
        $ts = if ($BackupTimestamp) { $BackupTimestamp } else { Get-Date -Format 'yyyyMMdd_HHmmss' }
        Write-Host "=== [WP BACKUP LIVE] Capturing timestamped plugins + DB + chmod 600 options on Hostinger (ts=$ts) ==="
        $cmd = @"
set -eu
TS='$ts'
DEST=~/domains/portal.leadingedge.com.bd/private_backups/"wp_backup_`$TS"
mkdir -m 0700 -p "`$DEST"
cd ~/domains/portal.leadingedge.com.bd/public_html
tar -czf "`$DEST/plugins_`$TS.tar.gz" -C wp-content/plugins le-make-sales-portal le-portal-core le-quotation-builder
(cd "`$DEST" && sha256sum "plugins_`$TS.tar.gz" > "plugins_`$TS.sha256" && chmod 600 "plugins_`$TS.tar.gz" "plugins_`$TS.sha256")
CNF=`$(mktemp /tmp/le_my_XXXXXX.cnf)
trap 'rm -f "`$CNF"' EXIT INT TERM HUP
chmod 600 "`$CNF"
CNF_FILE="`$CNF" wp eval '
`$ini = "[client]\nhost=" . addslashes(DB_HOST) . "\nuser=" . addslashes(DB_USER) . "\npassword=\"" . str_replace(["\\","\""],["\\\\","\\\""], DB_PASSWORD) . "\"\n";
file_put_contents(getenv("CNF_FILE"), `$ini);
'
(mariadb-dump --defaults-extra-file="`$CNF" --single-transaction --no-tablespaces `$(wp eval 'echo DB_NAME;') || mysqldump --defaults-extra-file="`$CNF" --single-transaction --no-tablespaces `$(wp eval 'echo DB_NAME;')) | gzip -c > "`$DEST/wp_db_`$TS.sql.gz"
gzip -t "`$DEST/wp_db_`$TS.sql.gz"
test -s "`$DEST/wp_db_`$TS.sql.gz"
chmod 600 "`$DEST/wp_db_`$TS.sql.gz"
LE_BKP_FILE="`$DEST/le_make_options_`$TS.json" wp eval '
`$opts = [];
foreach (["le_make_nas_tunnel_url","le_make_nas_storage_url","le_make_supabase_url","le_make_anon_key","le_make_cf_client_id","le_make_cf_client_secret","le_make_nas_jwt_token","le_make_supabase_service_key"] as `$k) {
  `$opts[`$k] = get_option(`$k, null);
}
file_put_contents(getenv("LE_BKP_FILE"), wp_json_encode(`$opts));
'
chmod 600 "`$DEST/le_make_options_`$TS.json"
ls -la "`$DEST"
echo "WP_LIVE_BACKUP_OK=`$TS"
"@
        Invoke-HostingerBash $cmd
    }

    'DeployLive' {
        if (-not $ConfirmDeploy) {
            throw "Refusing live WordPress deployment without explicit -ConfirmDeploy switch after preflight and backup."
        }
        if ([string]::IsNullOrWhiteSpace($BackupTimestamp)) {
            throw "Refusing live deployment without fresh -BackupTimestamp <yyyyMMdd_HHmmss> captured via -Mode BackupLive."
        }
        if ([string]::IsNullOrWhiteSpace($PackageTarball)) {
            throw "Provide -PackageTarball pointing to verified le-hostinger-plugins-cutover.tar.gz."
        }
        if (-not (Test-Path -LiteralPath $PackageTarball -PathType Leaf)) {
            throw "Package tarball not found: $PackageTarball"
        }
        $pkgHash = (Get-FileHash -Algorithm SHA256 -LiteralPath $PackageTarball).Hash.ToLowerInvariant()
        $pkgName = [IO.Path]::GetFileName($PackageTarball)
        $resolvedManifest = if (-not [string]::IsNullOrWhiteSpace($ManifestPath)) { $ManifestPath } else { Join-Path -Path (Split-Path -Path $PackageTarball -Parent) -ChildPath 'MANIFEST.sha256' }
        if (-not (Test-Path -LiteralPath $resolvedManifest -PathType Leaf)) {
            throw "Package manifest not found for checksum verification: $resolvedManifest"
        }
        $manifestLine = Select-String -Path $resolvedManifest -Pattern ([regex]::Escape($pkgName)) | Select-Object -First 1
        if (-not $manifestLine -or ($manifestLine.Line.Trim().ToLowerInvariant() -notmatch "^$pkgHash\s+")) {
            throw "Package checksum mismatch for $pkgName ($pkgHash) against $resolvedManifest"
        }

        if (-not (Test-Path -LiteralPath $KeyPath)) {
            throw "Hostinger deploy key not found: $KeyPath"
        }
        $remoteStage = "/home/$SshUser/domains/portal.leadingedge.com.bd/private_backups/deploy_stage_$BackupTimestamp"
        ssh -i $KeyPath -o BatchMode=yes -o ConnectTimeout=15 -p $SshPort "$SshUser@$HostingerHost" "umask 077 && mkdir -p '$remoteStage'"
        if ($LASTEXITCODE -ne 0) { throw "Failed creating remote staging dir on Hostinger" }
        try {
            scp -i $KeyPath -o BatchMode=yes -P $SshPort -- $PackageTarball "${SshUser}@${HostingerHost}:${remoteStage}/${pkgName}"
            if ($LASTEXITCODE -ne 0) { throw "SCP upload of $pkgName failed with exit $LASTEXITCODE" }

            $cmd = @"
set -eu
TS='$BackupTimestamp'
PKG_HASH='$pkgHash'
PKG_NAME='$pkgName'
STAGE='$remoteStage'
BKP=~/domains/portal.leadingedge.com.bd/private_backups/"wp_backup_`$TS"
test -s "`$BKP/wp_db_`$TS.sql.gz"
test -s "`$BKP/plugins_`$TS.tar.gz"
(cd "`$BKP" && sha256sum -c "plugins_`$TS.sha256")
ACTUAL_PKG=`$(sha256sum "`$STAGE/`$PKG_NAME" | awk '{print `$1}')
if [ "`$ACTUAL_PKG" != "`$PKG_HASH" ]; then
  echo "ABORT: Uploaded package checksum mismatch (`$ACTUAL_PKG != `$PKG_HASH)" >&2
  exit 31
fi
cd ~/domains/portal.leadingedge.com.bd/public_html
STORAGE_CODE=`$(php -r '
require "wp-load.php";
\$cid = (string) get_option("le_make_cf_client_id", get_option("le_nas_cf_client_id", ""));
\$raw = (string) get_option("le_make_cf_client_secret", get_option("le_nas_cf_client_secret", ""));
\$sec = \$raw;
if (strpos(\$raw, "enc:v1:") === 0 && function_exists("wp_salt") && function_exists("openssl_decrypt")) {
  \$b = base64_decode(substr(\$raw, 7), true);
  \$km = wp_salt("auth") . wp_salt("secure_auth");
  if (\$b !== false && strlen(\$b) > 28 && \$km !== "") {
    \$iv = substr(\$b, 0, 12); \$tag = substr(\$b, 12, 16); \$ct = substr(\$b, 28);
    \$key = hash("sha256", \$km, true);
    \$dec = openssl_decrypt(\$ct, "aes-256-gcm", \$key, OPENSSL_RAW_DATA, \$iv, \$tag);
    if (\$dec !== false) \$sec = \$dec;
  }
}
\$ch = curl_init("https://storage.lenas.me/health");
curl_setopt_array(\$ch, [CURLOPT_RETURNTRANSFER=>true, CURLOPT_TIMEOUT=>10, CURLOPT_HTTPHEADER=>["CF-Access-Client-Id: ".\$cid, "CF-Access-Client-Secret: ".\$sec]]);
curl_exec(\$ch);
echo (int) curl_getinfo(\$ch, CURLINFO_HTTP_CODE);
curl_close(\$ch);
')
if [ "`$STORAGE_CODE" != "200" ]; then
  echo "ABORT: Cloudflare storage.lenas.me/health returned HTTP `$STORAGE_CODE (expected 200 before portal deploy)." >&2
  exit 32
fi
mkdir -p "`$STAGE/unpacked"
tar -xzf "`$STAGE/`$PKG_NAME" -C "`$STAGE/unpacked"
for pl in le-make-sales-portal le-portal-core le-quotation-builder; do
  test -f "`$STAGE/unpacked/`$pl/`$pl.php"
  php -l "`$STAGE/unpacked/`$pl/`$pl.php" >/dev/null
done
rollback_on_err() {
  echo "DEPLOY_ERROR: Restoring plugins from backup `$TS..." >&2
  tar -xzf "`$BKP/plugins_`$TS.tar.gz" -C ~/domains/portal.leadingedge.com.bd/public_html/wp-content/plugins || true
  rm -rf "`$STAGE" || true
}
trap rollback_on_err ERR
for pl in le-make-sales-portal le-portal-core le-quotation-builder; do
  rm -rf "wp-content/plugins/`$pl"
  cp -a "`$STAGE/unpacked/`$pl" "wp-content/plugins/`$pl"
done
trap - ERR
rm -rf "`$STAGE"
wp cache flush || true
wp litespeed-purge all 2>/dev/null || true
wp plugin list --name=le-make-sales-portal,le-portal-core,le-quotation-builder --fields=name,status,version
echo "WP_LIVE_DEPLOY_OK=`$TS"
"@
            Invoke-HostingerBash $cmd
        }
        finally {
            ssh -i $KeyPath -o BatchMode=yes -o ConnectTimeout=10 -p $SshPort "$SshUser@$HostingerHost" "rm -rf '$remoteStage'" 2>$null
        }
    }

    'RollbackLive' {
        if ([string]::IsNullOrWhiteSpace($BackupTimestamp)) {
            throw "Provide -BackupTimestamp <yyyyMMdd_HHmmss> matching ~/domains/portal.leadingedge.com.bd/private_backups/wp_backup_<ts>"
        }
        if (-not $ConfirmDeploy) {
            throw "Refusing live rollback without explicit -ConfirmDeploy confirmation."
        }
        $cmd = @"
set -eu
TS='$BackupTimestamp'
DEST=~/domains/portal.leadingedge.com.bd/private_backups/"wp_backup_`$TS"
test -f "`$DEST/plugins_`$TS.tar.gz"
(cd "`$DEST" && sha256sum -c "plugins_`$TS.sha256")
cd ~/domains/portal.leadingedge.com.bd/public_html
tar -xzf "`$DEST/plugins_`$TS.tar.gz" -C wp-content/plugins
wp cache flush || true
wp litespeed-purge all 2>/dev/null || true
echo "WP_ROLLBACK_PLUGINS_OK=`$TS"
"@
        Invoke-HostingerBash $cmd
    }

    'UpdateCfSecret' {
        if (-not (Test-Path -LiteralPath $KeyPath)) {
            throw "Hostinger deploy key not found: $KeyPath"
        }
        Write-Host "=== [WP CF SECRET] Verifying live plugin supports enc:v1: decryption on le_make_cf_client_secret ==="
        $compatScript = @'
set -eu
cd ~/domains/portal.leadingedge.com.bd/public_html
php -r '
$src = file_get_contents("wp-content/plugins/le-make-sales-portal/includes/class-nas-db-client.php");
if ($src === false || strpos($src, "decrypt_option_secret((string) get_option(\x27le_make_cf_client_secret") === false) {
  fwrite(STDERR, "ABORT: Live le-make-sales-portal still reads le_make_cf_client_secret as plaintext. Deploy wp_fix_head via DeployLive BEFORE encrypting secret.\n");
  exit(41);
}
echo "WP_CF_ENC_V1_COMPAT_OK=1\n";
'
'@
        Invoke-HostingerBash $compatScript

        $secInput = Read-Host -AsSecureString "Enter rotated Cloudflare LE Portal NAS Sync Client Secret (hidden, zero echo)"
        $bstr = [IntPtr]::Zero
        $plainSecret = $null
        try {
            $bstr = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($secInput)
            $plainSecret = [Runtime.InteropServices.Marshal]::PtrToStringUni($bstr)
            if ([string]::IsNullOrWhiteSpace($plainSecret)) {
                throw "Empty Cloudflare Client Secret entered; aborted without changes."
            }
            $phpUpdate = @'
<?php
require "wp-load.php";
$rawInput = trim((string) file_get_contents("php://stdin"));
if ($rawInput === "") {
    fwrite(STDERR, "ABORT: Empty secret on stdin.\n");
    exit(42);
}
if (!function_exists("wp_salt") || !function_exists("openssl_encrypt") || !function_exists("random_bytes")) {
    fwrite(STDERR, "ABORT: wp_salt/openssl_encrypt unavailable.\n");
    exit(43);
}
$keyMaterial = wp_salt("auth") . wp_salt("secure_auth");
if ($keyMaterial === "") {
    fwrite(STDERR, "ABORT: Empty WordPress auth/secure_auth salt.\n");
    exit(44);
}
$nonce = random_bytes(12);
$tag = "";
$key = hash("sha256", $keyMaterial, true);
$cipher = openssl_encrypt($rawInput, "aes-256-gcm", $key, OPENSSL_RAW_DATA, $nonce, $tag);
if (!is_string($cipher) || strlen($tag) !== 16) {
    fwrite(STDERR, "ABORT: AES-256-GCM encryption failed.\n");
    exit(45);
}
$encVal = "enc:v1:" . base64_encode($nonce . $tag . $cipher);
$prevRaw = (string) get_option("le_make_cf_client_secret", "");
update_option("le_make_cf_client_secret", $encVal, false);

$stored = (string) get_option("le_make_cf_client_secret", "");
$cid = (string) get_option("le_make_cf_client_id", "");
$payload = base64_decode(substr($stored, 7), true);
$decrypted = openssl_decrypt(substr($payload, 28), "aes-256-gcm", hash("sha256", wp_salt("auth") . wp_salt("secure_auth"), true), OPENSSL_RAW_DATA, substr($payload, 0, 12), substr($payload, 12, 16));
if ($decrypted !== $rawInput) {
    update_option("le_make_cf_client_secret", $prevRaw, false);
    fwrite(STDERR, "ABORT: Verification round-trip mismatch; restored previous option.\n");
    exit(46);
}
$probe = function($url) use ($cid, $decrypted) {
    $ch = curl_init($url);
    curl_setopt_array($ch, [CURLOPT_RETURNTRANSFER=>true, CURLOPT_TIMEOUT=>10, CURLOPT_HTTPHEADER=>["CF-Access-Client-Id: ".$cid, "CF-Access-Client-Secret: ".$decrypted]]);
    curl_exec($ch);
    $code = (int) curl_getinfo($ch, CURLINFO_HTTP_CODE);
    curl_close($ch);
    return $code;
};
$dbCode = $probe("https://db.lenas.me/");
$stCode = $probe("https://storage.lenas.me/health");
if ($dbCode !== 200 || $stCode !== 200) {
    update_option("le_make_cf_client_secret", $prevRaw, false);
    fwrite(STDERR, "ABORT: Rotated secret live probe failed (db=$dbCode storage=$stCode); restored previous option.\n");
    exit(47);
}
echo "WP_CF_SECRET_ENCRYPTED_V1_AND_VERIFIED=1 cid=$cid db_http=$dbCode storage_http=$stCode\n";
'@ -replace "`r`n", "`n"
            $phpB64 = [Convert]::ToBase64String([System.Text.Encoding]::UTF8.GetBytes($phpUpdate))

            $psi = New-Object System.Diagnostics.ProcessStartInfo
            $psi.FileName = 'ssh'
            $psi.Arguments = "-i `"$KeyPath`" -o BatchMode=yes -o ConnectTimeout=15 -p $SshPort ${SshUser}@${HostingerHost} `"cd ~/domains/portal.leadingedge.com.bd/public_html && echo $phpB64 | base64 -d | php`""
            $psi.UseShellExecute = $false
            $psi.RedirectStandardInput = $true
            $psi.RedirectStandardOutput = $true
            $psi.RedirectStandardError = $true
            $psi.CreateNoWindow = $true

            $proc = New-Object System.Diagnostics.Process
            $proc.StartInfo = $psi
            if (-not $proc.Start()) { throw "Failed launching SSH session for UpdateCfSecret" }
            $utf8NoBom = New-Object System.Text.UTF8Encoding($false)
            $sw = New-Object System.IO.StreamWriter($proc.StandardInput.BaseStream, $utf8NoBom)
            $sw.Write($plainSecret.Trim())
            $sw.Flush()
            $sw.Close()

            $stdOut = $proc.StandardOutput.ReadToEnd()
            $stdErr = $proc.StandardError.ReadToEnd()
            $proc.WaitForExit()
            if ($stdOut) { Write-Host $stdOut.TrimEnd() }
            if ($stdErr) { Write-Warning $stdErr.TrimEnd() }
            if ($proc.ExitCode -ne 0) {
                throw "UpdateCfSecret failed with exit code $($proc.ExitCode)"
            }
        }
        finally {
            if ($bstr -ne [IntPtr]::Zero) { [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($bstr) }
            $plainSecret = $null
            if ($secInput) { $secInput.Dispose() }
        }
    }
}
