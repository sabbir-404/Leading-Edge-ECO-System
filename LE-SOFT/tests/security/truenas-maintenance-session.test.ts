import { spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const ROOT = path.resolve(__dirname, '../..');
const MAINT_PS1 = path.join(ROOT, 'scripts/run-truenas-maintenance-session.ps1');
const KEYCHECK_PS1 = path.join(ROOT, 'scripts/run-truenas-jwt-key-check.ps1');
const MINT_CJS = path.join(ROOT, 'scripts/mint-workstation-nas-jwt.cjs');
const WP_OPS_PS1 = path.join(ROOT, 'scripts/wp-portal-ops.ps1');
const PILOT_PS1 = path.join(ROOT, 'scripts/sign-and-stage-pilot.ps1');
const IS_WINDOWS = process.platform === 'win32';
const PS51_EXE = 'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe';

function makeTempWorkspace(prefix: string): string {
    return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function createFakeBackupFixture(rootDir: string, ts = '20261123_000001', withReceipt = false) {
    const dir = path.join(rootDir, ts);
    fs.mkdirSync(dir, { recursive: true });
    const globalsFile = `lesoft_globals_${ts}.sql`;
    const dumpFile = `lesoft_production_backup_${ts}.dump`;
    const tocFile = `lesoft_production_backup_${ts}.dump.toc`;

    fs.writeFileSync(path.join(dir, globalsFile), 'CREATE ROLE web_anon;', 'utf-8');
    fs.writeFileSync(path.join(dir, dumpFile), 'PGDMP-SYNTHETIC-FIXTURE', 'utf-8');
    fs.writeFileSync(path.join(dir, tocFile), '1; 0 0 TABLE public users', 'utf-8');

    const sha = (name: string) =>
        crypto.createHash('sha256').update(fs.readFileSync(path.join(dir, name))).digest('hex');

    const gHash = sha(globalsFile);
    const dHash = sha(dumpFile);
    const tHash = sha(tocFile);

    fs.writeFileSync(
        path.join(dir, `MANIFEST_${ts}.sha256`),
        `${gHash}  ${globalsFile}\n${dHash}  ${dumpFile}\n${tHash}  ${tocFile}\n`,
        'utf-8'
    );

    if (withReceipt) {
        fs.writeFileSync(
            path.join(dir, 'OFF_NAS_RESTORE_VERIFIED.json'),
            JSON.stringify(
                {
                    schemaVersion: 1,
                    backupTimestamp: ts,
                    globalsFile,
                    globalsSha256: gHash,
                    dumpFile,
                    dumpSha256: dHash,
                    tocFile,
                    tocSha256: tHash,
                    publicTables: 42,
                },
                null,
                2
            ),
            'utf-8'
        );
    }

    return { dir, ts, globalsFile, dumpFile, tocFile, gHash, dHash, tHash };
}

function runPs51WithMockPath(args: string[], mockBinDir: string, tmpDir: string, stdinInput = '') {
    const basePath = process.env.PATH || process.env.Path || '';
    const nextPath = `${mockBinDir};${basePath}`;
    const env: NodeJS.ProcessEnv = {
        ...process.env,
        PATH: nextPath,
        Path: nextPath,
        TEMP: tmpDir,
        TMP: tmpDir,
    };
    // Isolate Windows PowerShell 5.1 from PowerShell 7 PSModulePath on modern Windows runners
    delete env.PSModulePath;
    return spawnSync(PS51_EXE, ['-NoProfile', '-File', ...args], {
        env,
        input: stdinInput,
        encoding: 'utf-8',
    });
}

describe('TrueNAS Maintenance Automation Security & Safety Audit (Section B & Urgent Parser Fix)', () => {
    it('parses cleanly under Windows PowerShell 5.1 AST with zero errors and enforces secret/safety invariants', () => {
        const maintSrc = fs.readFileSync(MAINT_PS1, 'utf-8');
        const keyCheckSrc = fs.readFileSync(KEYCHECK_PS1, 'utf-8');
        const mintSrc = fs.readFileSync(MINT_CJS, 'utf-8');

        for (const [label, src] of [
            ['run-truenas-maintenance-session.ps1', maintSrc],
            ['run-truenas-jwt-key-check.ps1', keyCheckSrc],
            ['mint-workstation-nas-jwt.cjs', mintSrc],
        ]) {
            expect(src, `${label} must not embed secrets`).not.toMatch(
                /eyJhbGci[A-Za-z0-9_-]{6,}\.|sb_secret_[A-Za-z0-9_-]{8,}|sbp_[a-f0-9]{16,}|-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----/i
            );
        }

        const psCodeOnly = (src: string) =>
            src
                .replace(/<#[\s\S]*?#>/g, '')
                .split(/\r?\n/)
                .filter((line) => !line.trim().startsWith('#'))
                .join('\n');

        expect(psCodeOnly(maintSrc)).not.toMatch(/sudo\s+-S|ConvertTo-SecureString.*AsPlainText/i);
        expect(psCodeOnly(keyCheckSrc)).not.toMatch(/sudo\s+-S|ConvertTo-SecureString.*AsPlainText/i);

        // Remote SSH transport, backup security, and gate invariants
        expect(maintSrc).toContain('Invoke-TrueNasInteractiveBash');
        expect(maintSrc).toContain('set -euo pipefail');
        expect(maintSrc).toContain('umask 077');
        expect(maintSrc).toContain('SELECT current_database()');
        expect(maintSrc).toContain('REMOTE_SCRIPT_CHECKSUM_MISMATCH');
        expect(maintSrc).toContain('if ($sshExit -ne 0)');
        expect(maintSrc).toContain('trap cleanup_leop EXIT INT TERM HUP');
        expect(maintSrc).toContain('Invoke-OffNasPostgresRestoreDrill');
        expect(maintSrc).toContain('--network');
        expect(maintSrc).toContain('--tmpfs');
        expect(maintSrc).toContain('docker rm -fv');
        expect((maintSrc.match(/docker\s+(@dockerArgs|run\s)/g) || []).length).toBe(1);
        expect(maintSrc).toContain('pg_restore --exit-on-error');
        expect(maintSrc).toContain('OFF_NAS_RESTORE_VERIFIED.json');
        expect(maintSrc).toContain('Assert-VerifiedBackupReceipt');
        expect(maintSrc).toContain('rollback_postgrest_');
        expect(maintSrc).toContain('\\getenv auth_pw AUTH_PW');
        expect(maintSrc).toContain('Manual operator UI/compose update required (live PostgREST NOT auto-restarted)');
        expect(maintSrc).toContain('lesoft-storage-lesoft-storage-1');
        expect(maintSrc).not.toContain('docker restart lesoft-storage || true');
        expect(maintSrc).toContain('-MigrationsApplied');
        expect(maintSrc).toContain('-PostgrestAuthVerified');
        expect(maintSrc).toContain('-PilotPreflightVerified');
        expect(maintSrc).toContain('RedirectStandardInput = $true');

        if (IS_WINDOWS) {
            const parseCmd =
                "$e=$null;$t=$null;[System.Management.Automation.Language.Parser]::ParseFile($env:PS_TARGET,[ref]$t,[ref]$e)|Out-Null;if($e.Count -gt 0){$e|ForEach-Object{Write-Error ($_.Extent.StartLineNumber.ToString()+':'+$_.Message)};exit 2}";
            for (const target of [MAINT_PS1, KEYCHECK_PS1, WP_OPS_PS1, PILOT_PS1]) {
                const res = spawnSync(PS51_EXE, ['-NoProfile', '-Command', parseCmd], {
                    env: { ...process.env, PS_TARGET: target },
                    encoding: 'utf-8',
                });
                expect(res.status, `PS5.1 Parser failed for ${target}: ${res.stderr}`).toBe(0);
            }
        }
    });

    it.skipIf(!IS_WINDOWS)('validates all phase parameters and rejects invalid phases cleanly under Windows PowerShell 5.1', () => {
        const expectedPhases = [
            'KeyCheckOnly',
            'Backup',
            'VerifyBackupRestore',
            'IxPostgres',
            'Migrate',
            'Authenticator',
            'Workers',
            'MintPilotJwt',
        ];
        const inspectCmd = `$cmd = Get-Command '${MAINT_PS1}'; $attr = $cmd.Parameters['Phase'].Attributes | Where-Object { $_ -is [System.Management.Automation.ValidateSetAttribute] }; ($attr.ValidValues -join ',')`;
        const okRes = spawnSync(PS51_EXE, ['-NoProfile', '-Command', inspectCmd], { encoding: 'utf-8' });
        expect(okRes.status, okRes.stderr).toBe(0);
        expect(okRes.stdout.trim().split(',')).toEqual(expectedPhases);

        const badPhaseRes = spawnSync(
            PS51_EXE,
            ['-NoProfile', '-File', MAINT_PS1, '-Phase', 'InvalidPhaseName'],
            { encoding: 'utf-8' }
        );
        expect(badPhaseRes.status).not.toBe(0);
        expect(`${badPhaseRes.stdout}\n${badPhaseRes.stderr}`).toMatch(/ValidateSet|InvalidPhaseName/i);
    });

    it.skipIf(!IS_WINDOWS)(
        'stops immediately on failed SSH, failed SCP, failed pg_dump, wrong checksums, and failed pg_restore while cleaning temp files',
        { timeout: 30000 },
        () => {
            const root = makeTempWorkspace('lesoft-ps-audit-');
            try {
                const fakeKey = path.join(root, 'id_dummy');
                fs.writeFileSync(fakeKey, 'dummy', 'utf-8');
                const backupRoot = path.join(root, 'backups');
                fs.mkdirSync(backupRoot, { recursive: true });

                // Scenario 1: Failed SCP upload aborts Backup before SSH, leaving ZERO orphaned leop_local_*.sh
                {
                    const mockBin = path.join(root, 'bin_fail_scp');
                    const isoTmp = path.join(root, 'tmp_fail_scp');
                    fs.mkdirSync(mockBin, { recursive: true });
                    fs.mkdirSync(isoTmp, { recursive: true });
                    fs.writeFileSync(path.join(mockBin, 'scp.cmd'), '@echo SCP_FORCED_FAIL & exit /b 9\r\n', 'utf-8');
                    fs.writeFileSync(path.join(mockBin, 'ssh.cmd'), '@echo SHOULD_NOT_REACH_SSH & exit /b 99\r\n', 'utf-8');

                    const res = runPs51WithMockPath(
                        [MAINT_PS1, '-Phase', 'Backup', '-KeyPath', fakeKey, '-LocalBackupDir', backupRoot, '-CompatibilityVerified'],
                        mockBin,
                        isoTmp
                    );
                    expect(res.status).not.toBe(0);
                    expect(`${res.stdout}\n${res.stderr}`).toContain('scp upload of remote maintenance script failed');
                    expect(`${res.stdout}\n${res.stderr}`).not.toContain('SHOULD_NOT_REACH_SSH');
                    expect(fs.readdirSync(isoTmp).filter((f) => f.startsWith('leop_local_'))).toHaveLength(0);
                }

                // Scenario 2: Failed SSH / remote pg_dump aborts Backup before artifact SCP download or pg_restore
                {
                    const mockBin = path.join(root, 'bin_fail_ssh');
                    const isoTmp = path.join(root, 'tmp_fail_ssh');
                    const scpLog = path.join(root, 'scp_calls.log');
                    fs.mkdirSync(mockBin, { recursive: true });
                    fs.mkdirSync(isoTmp, { recursive: true });
                    fs.writeFileSync(
                        path.join(mockBin, 'scp.cmd'),
                        `@echo %*>>"${scpLog}"\r\n@exit /b 0\r\n`,
                        'utf-8'
                    );
                    fs.writeFileSync(path.join(mockBin, 'ssh.cmd'), '@echo PG_DUMP_OR_SSH_FAILED & exit /b 11\r\n', 'utf-8');
                    fs.writeFileSync(path.join(mockBin, 'docker.cmd'), '@echo SHOULD_NOT_RUN_DOCKER & exit /b 88\r\n', 'utf-8');

                    const res = runPs51WithMockPath(
                        [MAINT_PS1, '-Phase', 'Backup', '-KeyPath', fakeKey, '-LocalBackupDir', backupRoot, '-CompatibilityVerified'],
                        mockBin,
                        isoTmp
                    );
                    expect(res.status).not.toBe(0);
                    expect(`${res.stdout}\n${res.stderr}`).toContain('Interactive TrueNAS SSH session exited with non-zero code 11');
                    expect(`${res.stdout}\n${res.stderr}`).not.toContain('SHOULD_NOT_RUN_DOCKER');
                    // Only the initial upload of leop_*.sh ran via scp, never the 4-file backup download
                    const scpCalls = fs.readFileSync(scpLog, 'utf-8').trim().split(/\r?\n/);
                    expect(scpCalls.length).toBe(1);
                    expect(fs.readdirSync(isoTmp).filter((f) => f.startsWith('leop_local_'))).toHaveLength(0);
                }

                // Scenario 3: Corrupt/tampered backup checksum blocks VerifyBackupRestore before Docker launches
                {
                    const mockBin = path.join(root, 'bin_bad_hash');
                    const isoTmp = path.join(root, 'tmp_bad_hash');
                    const badRoot = path.join(root, 'bkp_bad_hash');
                    fs.mkdirSync(mockBin, { recursive: true });
                    fs.mkdirSync(isoTmp, { recursive: true });
                    const fix = createFakeBackupFixture(badRoot, '20261123_000010', true);
                    fs.writeFileSync(path.join(fix.dir, fix.dumpFile), 'TAMPERED-BYTES', 'utf-8');
                    fs.writeFileSync(path.join(mockBin, 'docker.cmd'), '@echo SHOULD_NOT_REACH_DOCKER & exit /b 77\r\n', 'utf-8');

                    const res = runPs51WithMockPath(
                        [MAINT_PS1, '-Phase', 'VerifyBackupRestore', '-BackupDir', fix.dir],
                        mockBin,
                        isoTmp
                    );
                    expect(res.status).not.toBe(0);
                    expect(`${res.stdout}\n${res.stderr}`).toContain('Checksum mismatch');
                    expect(`${res.stdout}\n${res.stderr}`).not.toContain('SHOULD_NOT_REACH_DOCKER');
                }

                // Scenario 4: Failed pg_restore deletes any stale receipt, cleans up container, and leaves NO OFF_NAS_RESTORE_VERIFIED.json
                {
                    const mockBin = path.join(root, 'bin_fail_restore');
                    const isoTmp = path.join(root, 'tmp_fail_restore');
                    const rstRoot = path.join(root, 'bkp_fail_restore');
                    const dockerLog = path.join(root, 'docker_ops.log');
                    fs.mkdirSync(mockBin, { recursive: true });
                    fs.mkdirSync(isoTmp, { recursive: true });
                    const fix = createFakeBackupFixture(rstRoot, '20261123_000011', true);
                    const dockerJs = [
                        "const fs = require('fs');",
                        "const args = process.argv.slice(2);",
                        `fs.appendFileSync(${JSON.stringify(dockerLog)}, args.join(' ') + '\\n');`,
                        "if (args[0] === 'info') { console.log('29.6.2|linux'); process.exit(0); }",
                        "if (args[0] === 'run') { console.log('container_id'); process.exit(0); }",
                        "if (args.includes('pg_restore')) { console.error('PG_RESTORE_CORRUPT_ARCHIVE'); process.exit(5); }",
                        "process.exit(0);",
                    ].join('\n');
                    fs.writeFileSync(path.join(mockBin, 'docker.js'), dockerJs, 'utf-8');
                    fs.writeFileSync(path.join(mockBin, 'docker.cmd'), '@node "%~dp0docker.js" %*\r\n', 'utf-8');

                    const res = runPs51WithMockPath(
                        [MAINT_PS1, '-Phase', 'VerifyBackupRestore', '-BackupDir', fix.dir],
                        mockBin,
                        isoTmp
                    );
                    expect(res.status).not.toBe(0);
                    expect(`${res.stdout}\n${res.stderr}`).toContain('pg_restore returned non-zero exit code (5)');
                    expect(fs.existsSync(path.join(fix.dir, 'OFF_NAS_RESTORE_VERIFIED.json'))).toBe(false);
                    const ops = fs.readFileSync(dockerLog, 'utf-8');
                    expect(ops).toContain('rm -fv');
                }

                // Scenario 5: Docker run failure propagates actual daemon stderr + exit code (never masked behind a generic error)
                {
                    const mockBin = path.join(root, 'bin_fail_docker_run');
                    const isoTmp = path.join(root, 'tmp_fail_docker_run');
                    const runRoot = path.join(root, 'bkp_fail_docker_run');
                    fs.mkdirSync(mockBin, { recursive: true });
                    fs.mkdirSync(isoTmp, { recursive: true });
                    const fix = createFakeBackupFixture(runRoot, '20261123_000012', true);
                    const dockerFailJs = [
                        "const args = process.argv.slice(2);",
                        "if (args[0] === 'info') { console.log('29.6.2|linux'); process.exit(0); }",
                        "if (args[0] === 'run') { console.error('docker: Error response from daemon: Conflict. Name already in use'); process.exit(125); }",
                        "process.exit(0);",
                    ].join('\n');
                    fs.writeFileSync(path.join(mockBin, 'docker.js'), dockerFailJs, 'utf-8');
                    fs.writeFileSync(path.join(mockBin, 'docker.cmd'), '@node "%~dp0docker.js" %*\r\n', 'utf-8');

                    const res = runPs51WithMockPath(
                        [MAINT_PS1, '-Phase', 'VerifyBackupRestore', '-BackupDir', fix.dir],
                        mockBin,
                        isoTmp
                    );
                    expect(res.status).not.toBe(0);
                    expect(`${res.stdout}\n${res.stderr}`).toContain('exit=125');
                    expect(`${res.stdout}\n${res.stderr}`).toContain('Conflict. Name already in use');
                    expect(fs.existsSync(path.join(fix.dir, 'OFF_NAS_RESTORE_VERIFIED.json'))).toBe(false);
                }
            } finally {
                fs.rmSync(root, { recursive: true, force: true });
            }
        });

    it.skipIf(!IS_WINDOWS)(
        'enforces fail-closed gates on IxPostgres, Migrate, Authenticator, Workers, and MintPilotJwt',
        { timeout: 30000 },
        () => {
            const root = makeTempWorkspace('lesoft-gates-');
            try {
                const fakeKey = path.join(root, 'id_dummy');
                const mockBin = path.join(root, 'bin');
                const isoTmp = path.join(root, 'tmp');
                fs.mkdirSync(mockBin, { recursive: true });
                fs.mkdirSync(isoTmp, { recursive: true });
                fs.writeFileSync(fakeKey, 'dummy', 'utf-8');

                // 1. Missing backup receipt blocks IxPostgres cleanly before any SSH connection
                const tempBkpRoot = path.join(root, 'empty_backups');
                fs.mkdirSync(tempBkpRoot, { recursive: true });
                const ixRes = spawnSync(
                    PS51_EXE,
                    ['-NoProfile', '-File', MAINT_PS1, '-Phase', 'IxPostgres', '-KeyPath', fakeKey, '-LocalBackupDir', tempBkpRoot, '-CompatibilityVerified'],
                    { encoding: 'utf-8' }
                );
                expect(ixRes.status).not.toBe(0);
                expect(`${ixRes.stdout}\n${ixRes.stderr}`).toMatch(/No timestamped backups found|Run -Phase Backup first/i);

                // 2. Receipt present WITHOUT restore verification file blocks Migrate cleanly
                const noReceiptRoot = path.join(root, 'no_receipt');
                const fixNoRec = createFakeBackupFixture(noReceiptRoot, '20261123_000002', false);
                const migNoRec = spawnSync(
                    PS51_EXE,
                    ['-NoProfile', '-File', MAINT_PS1, '-Phase', 'Migrate', '-KeyPath', fakeKey, '-BackupDir', fixNoRec.dir, '-CompatibilityVerified'],
                    { encoding: 'utf-8' }
                );
                expect(migNoRec.status).not.toBe(0);
                expect(`${migNoRec.stdout}\n${migNoRec.stderr}`).toContain('Off-NAS database restore verification receipt missing');

                // 3. Valid verified receipt fixture for downstream gate tests
                const verifiedRoot = path.join(root, 'verified_backups');
                const fixOk = createFakeBackupFixture(verifiedRoot, '20261123_000003', true);

                // Migrate failure on mkdir SSH aborts before scp and cleans staging folder
                fs.writeFileSync(path.join(mockBin, 'scp.cmd'), '@exit /b 0\r\n', 'utf-8');
                fs.writeFileSync(path.join(mockBin, 'ssh.cmd'), '@echo %* | findstr /C:"mkdir" >nul & if not errorlevel 1 (exit /b 19)\r\n@exit /b 0\r\n', 'utf-8');
                const migMkdirFail = runPs51WithMockPath(
                    [MAINT_PS1, '-Phase', 'Migrate', '-KeyPath', fakeKey, '-BackupDir', fixOk.dir, '-CompatibilityVerified'],
                    mockBin,
                    isoTmp,
                    'yes\n'
                );
                expect(migMkdirFail.status).not.toBe(0);
                expect(`${migMkdirFail.stdout}\n${migMkdirFail.stderr}`).toContain('Failed creating remote staging dir');
                expect(fs.readdirSync(isoTmp).filter((f) => f.startsWith('lesoft_mig_stage_'))).toHaveLength(0);

                // Migrate failure on SSH bash/SQL execution exits non-zero cleanly and cleans staging folder
                fs.writeFileSync(
                    path.join(mockBin, 'ssh.cmd'),
                    '@echo %* | findstr /C:"mkdir" >nul\r\n@if not errorlevel 1 exit /b 0\r\n@echo MIGRATION_SQL_FAILED & exit /b 21\r\n',
                    'utf-8'
                );
                const migFail = runPs51WithMockPath(
                    [MAINT_PS1, '-Phase', 'Migrate', '-KeyPath', fakeKey, '-BackupDir', fixOk.dir, '-CompatibilityVerified'],
                    mockBin,
                    isoTmp,
                    'yes\n'
                );
                expect(migFail.status).not.toBe(0);
                expect(`${migFail.stdout}\n${migFail.stderr}`).toContain('Interactive TrueNAS SSH session exited with non-zero code 21');
                expect(fs.readdirSync(isoTmp).filter((f) => f.startsWith('lesoft_mig_stage_'))).toHaveLength(0);

                // Authenticator confirmation gate rejects non-'yes' before SSH and fails on SSH non-zero exit when 'yes'
                const authDecline = runPs51WithMockPath(
                    [MAINT_PS1, '-Phase', 'Authenticator', '-KeyPath', fakeKey, '-BackupDir', fixOk.dir, '-CompatibilityVerified'],
                    mockBin,
                    isoTmp,
                    'no\n'
                );
                expect(authDecline.status).not.toBe(0);
                expect(`${authDecline.stdout}\n${authDecline.stderr}`).toContain('Aborted by operator');

                const authFailSsh = runPs51WithMockPath(
                    [MAINT_PS1, '-Phase', 'Authenticator', '-KeyPath', fakeKey, '-BackupDir', fixOk.dir, '-CompatibilityVerified'],
                    mockBin,
                    isoTmp,
                    'yes\n'
                );
                expect(authFailSsh.status).not.toBe(0);
                expect(`${authFailSsh.stdout}\n${authFailSsh.stderr}`).toContain('Interactive TrueNAS SSH session exited with non-zero code 21');

                // Workers requires -PostgrestAuthVerified
                const wkMissing = spawnSync(
                    PS51_EXE,
                    ['-NoProfile', '-File', MAINT_PS1, '-Phase', 'Workers', '-KeyPath', fakeKey, '-BackupDir', fixOk.dir],
                    { encoding: 'utf-8' }
                );
                expect(wkMissing.status).not.toBe(0);
                expect(`${wkMissing.stdout}\n${wkMissing.stderr}`).toContain('-PostgrestAuthVerified');

                // Workers with -PostgrestAuthVerified still halts cleanly on SSH failure
                const wkFailSsh = runPs51WithMockPath(
                    [MAINT_PS1, '-Phase', 'Workers', '-KeyPath', fakeKey, '-BackupDir', fixOk.dir, '-PostgrestAuthVerified'],
                    mockBin,
                    isoTmp,
                    'yes\n'
                );
                expect(wkFailSsh.status).not.toBe(0);
                expect(`${wkFailSsh.stdout}\n${wkFailSsh.stderr}`).toContain('Interactive TrueNAS SSH session exited with non-zero code 21');

                // MintPilotJwt enforces MigrationsApplied, PostgrestAuthVerified, PilotPreflightVerified sequentially
                for (const [extraArgs, expectedErr] of [
                    [[], '-MigrationsApplied'],
                    [['-MigrationsApplied'], '-PostgrestAuthVerified'],
                    [['-MigrationsApplied', '-PostgrestAuthVerified'], '-PilotPreflightVerified'],
                    [['-MigrationsApplied', '-PostgrestAuthVerified', '-PilotPreflightVerified', '-WorkstationId', 'bad id'], 'Invalid WorkstationId'],
                ] as const) {
                    const mintGate = spawnSync(
                        PS51_EXE,
                        [
                            '-NoProfile',
                            '-File',
                            MAINT_PS1,
                            '-Phase',
                            'MintPilotJwt',
                            '-KeyPath',
                            fakeKey,
                            '-BackupDir',
                            fixOk.dir,
                            '-CompatibilityVerified',
                            ...extraArgs,
                        ],
                        { encoding: 'utf-8' }
                    );
                    expect(mintGate.status).not.toBe(0);
                    expect(`${mintGate.stdout}\n${mintGate.stderr}`).toContain(expectedErr);
                }

                // mint-workstation-nas-jwt.cjs refuses CLI --secret and mints safely via --secret-stdin
                const mintCliSecret = spawnSync(
                    process.execPath,
                    [MINT_CJS, '--secret=should_reject', '--workstation-id', 'ws-pilot-01', '--compat-verified', '--stdout-token-for-pipe'],
                    { encoding: 'utf-8' }
                );
                expect(mintCliSecret.status).not.toBe(0);
                expect(`${mintCliSecret.stdout}\n${mintCliSecret.stderr}`).toContain('Refusing --secret on CLI argv');

                const mintValid = spawnSync(
                    process.execPath,
                    [MINT_CJS, '--secret-stdin', '--workstation-id', 'ws-pilot-01', '--ttl-days', '30', '--compat-verified', '--stdout-token-for-pipe'],
                    { input: 'synthetic-jwt-signing-secret-at-least-32-bytes-long', encoding: 'utf-8' }
                );
                expect(mintValid.status).toBe(0);
                const parts = mintValid.stdout.trim().split('.');
                expect(parts).toHaveLength(3);
                const payload = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8'));
                expect(payload.role).toBe('nas_authenticated');
                expect(payload.sub).toBe('ws-pilot-01');
            } finally {
                fs.rmSync(root, { recursive: true, force: true });
            }
        });

    it.skipIf(!IS_WINDOWS)(
        'KeyCheckOnly exits 0 when SSH outputs JWT_SIGNING_KEYS_MATCH alongside Connection closed on stderr',
        { timeout: 15000 },
        () => {
            const root = makeTempWorkspace('lesoft-keycheck-');
            try {
                const fakeKey = path.join(root, 'id_dummy');
                const mockBin = path.join(root, 'bin');
                const isoTmp = path.join(root, 'tmp');
                fs.mkdirSync(mockBin, { recursive: true });
                fs.mkdirSync(isoTmp, { recursive: true });
                fs.writeFileSync(fakeKey, 'dummy', 'utf-8');
                fs.writeFileSync(path.join(mockBin, 'scp.cmd'), '@exit /b 0\r\n', 'utf-8');
                fs.writeFileSync(
                    path.join(mockBin, 'ssh.cmd'),
                    '@echo JWT_SIGNING_KEYS_MATCH\r\n@echo Connection to 100.88.85.6 closed. 1>&2\r\n@exit /b 0\r\n',
                    'utf-8'
                );

                const okRes = runPs51WithMockPath(
                    [MAINT_PS1, '-Phase', 'KeyCheckOnly', '-KeyPath', fakeKey],
                    mockBin,
                    isoTmp
                );
                expect(okRes.status, `${okRes.stdout}\n${okRes.stderr}`).toBe(0);
                expect(okRes.stdout).toContain('JWT_SIGNING_KEYS_MATCH confirmed.');

                // Verify PowerShell session LASTEXITCODE also resets to 0 even if native ssh left -1 before wrapper reset
                fs.writeFileSync(
                    path.join(mockBin, 'ssh.cmd'),
                    '@echo JWT_SIGNING_KEYS_MISMATCH\r\n@exit /b 4\r\n',
                    'utf-8'
                );
                const failRes = runPs51WithMockPath(
                    [MAINT_PS1, '-Phase', 'KeyCheckOnly', '-KeyPath', fakeKey],
                    mockBin,
                    isoTmp
                );
                expect(failRes.status).not.toBe(0);
            } finally {
                fs.rmSync(root, { recursive: true, force: true });
            }
        });
});
