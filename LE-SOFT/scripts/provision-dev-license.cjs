#!/usr/bin/env node
/**
 * Local development-only Ed25519 license provisioning tool for LE-SOFT.
 *
 * Security invariants:
 *   - Generates a workstation-local Ed25519 keypair inside the isolated
 *     development userData profile (NEVER uses or touches the production
 *     signing key, and NEVER stores keys inside the Git repository).
 *   - Signs a real LE2.<payload>.<ed25519_sig> license marked with
 *     `devOnly: true`, `env: "development"`, `type: "development"`, and a
 *     30-day expiration (`exp`).
 *   - `electron/license-manager.ts` rejects any development-marked license
 *     outside unpackaged `LE_SOFT_ENVIRONMENT=development` builds and always
 *     enforces real Ed25519 `crypto.verify` signature checking.
 *
 * Usage:
 *   node scripts/provision-dev-license.cjs
 *   node scripts/provision-dev-license.cjs --days 14
 *   node scripts/provision-dev-license.cjs --user-data-dir /path/to/isolated-dev-dir
 */
'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const MACHINE_ID_SALT = 'LE-SOFT-MACHINE-FINGERPRINT';

function assertLocalDevOnly() {
    const mode = String(process.env.LE_SOFT_ENVIRONMENT || 'development').trim().toLowerCase();
    if (mode === 'production' || mode === 'staging') {
        throw new Error(`Refusing to provision a development-only license in ${mode} mode.`);
    }
}

function getMachineId() {
    const parts = [];
    const cpus = os.cpus();
    if (cpus.length > 0) {
        parts.push(cpus[0].model);
        parts.push(String(cpus.length));
    }
    parts.push(os.hostname());
    parts.push(os.platform());
    parts.push(os.arch());
    const totalMemGB = Math.round(os.totalmem() / (1024 * 1024 * 1024));
    parts.push(String(totalMemGB));

    const interfaces = os.networkInterfaces();
    for (const name of Object.keys(interfaces)) {
        for (const iface of interfaces[name] || []) {
            if (!iface.internal && iface.mac && iface.mac !== '00:00:00:00:00:00') {
                parts.push(iface.mac);
                break;
            }
        }
        if (parts.length > 6) break;
    }

    const hash = crypto
        .createHmac('sha256', MACHINE_ID_SALT)
        .update(parts.join('|'))
        .digest('hex')
        .substring(0, 12)
        .toUpperCase();

    return `LE-${hash.substring(0, 4)}-${hash.substring(4, 8)}-${hash.substring(8, 12)}`;
}

function resolveDefaultDevUserDataDir() {
    if (process.env.LE_DEV_USER_DATA_DIR) {
        return path.resolve(process.env.LE_DEV_USER_DATA_DIR);
    }
    let appDataBase;
    if (process.platform === 'darwin') {
        appDataBase = path.join(os.homedir(), 'Library', 'Application Support');
    } else if (process.platform === 'win32') {
        appDataBase = process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming');
    } else {
        appDataBase = process.env.XDG_CONFIG_HOME || path.join(os.homedir(), '.config');
    }
    // Matches electron/bootstrap.cjs: path.join(app.getPath('appData'), 'LE-SOFT', 'development')
    return path.join(appDataBase, 'LE-SOFT', 'development');
}

function provisionDevLicense({ userDataDir = resolveDefaultDevUserDataDir(), days = 30 } = {}) {
    assertLocalDevOnly();
    const machineId = getMachineId();
    const keyDir = path.join(userDataDir, '.dev-license-keypair');
    const privateKeyPath = path.join(keyDir, 'private.pem');
    const publicKeyPath = path.join(userDataDir, '.dev-license-public.pem');
    const licensePath = path.join(userDataDir, 'license.json');

    fs.mkdirSync(keyDir, { recursive: true, mode: 0o700 });

    let privateKeyPem;
    let publicKeyPem;
    if (fs.existsSync(privateKeyPath) && fs.existsSync(publicKeyPath)) {
        privateKeyPem = fs.readFileSync(privateKeyPath, 'utf8');
        publicKeyPem = fs.readFileSync(publicKeyPath, 'utf8');
    } else {
        const pair = crypto.generateKeyPairSync('ed25519', {
            publicKeyEncoding: { type: 'spki', format: 'pem' },
            privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
        });
        privateKeyPem = pair.privateKey;
        publicKeyPem = pair.publicKey;
        fs.writeFileSync(privateKeyPath, privateKeyPem, { encoding: 'utf8', mode: 0o600 });
        try { fs.chmodSync(privateKeyPath, 0o600); } catch {}
        fs.writeFileSync(publicKeyPath, publicKeyPem, { encoding: 'utf8', mode: 0o644 });
    }

    const nowSec = Math.floor(Date.now() / 1000);
    const ttlDays = Math.max(1, Math.min(90, Number(days) || 30));
    const payload = {
        v: 2,
        mid: machineId,
        type: 'development',
        devOnly: true,
        env: 'development',
        iat: nowSec,
        exp: nowSec + ttlDays * 24 * 3600,
    };
    const payloadB64 = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
    const signingInput = Buffer.from(`LE2.${payloadB64}`, 'utf8');
    const signature = crypto.sign(null, signingInput, privateKeyPem);
    const verified = crypto.verify(null, signingInput, publicKeyPem, signature);
    if (!verified) {
        throw new Error('Ed25519 self-verification failed for generated development license.');
    }

    const licenseKey = `LE2.${payloadB64}.${signature.toString('base64url')}`;
    const pkgVersion = (() => {
        try { return JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'package.json'), 'utf8')).version; } catch { return '1.9.2'; }
    })();

    fs.writeFileSync(
        licensePath,
        JSON.stringify({
            version: 2,
            devOnly: true,
            env: 'development',
            machineId,
            key: licenseKey,
            expiresAt: new Date(payload.exp * 1000).toISOString(),
            activatedAt: new Date().toISOString(),
            appVersion: pkgVersion,
        }, null, 2),
        { encoding: 'utf8', mode: 0o600 }
    );
    try { fs.chmodSync(licensePath, 0o600); } catch {}

    return {
        machineId,
        userDataDir,
        licensePath,
        publicKeyPath,
        expiresAt: new Date(payload.exp * 1000).toISOString(),
        devOnly: true,
    };
}

if (require.main === module) {
    const args = process.argv.slice(2);
    let userDataDir = resolveDefaultDevUserDataDir();
    let days = 30;
    for (let i = 0; i < args.length; i++) {
        if (args[i] === '--user-data-dir' && args[i + 1]) {
            userDataDir = path.resolve(args[++i]);
        } else if (args[i] === '--days' && args[i + 1]) {
            days = Number(args[++i]);
        }
    }
    try {
        const result = provisionDevLicense({ userDataDir, days });
        console.log('[dev-license] Provisioned development-only Ed25519 license:');
        console.log(`  Machine ID:   ${result.machineId}`);
        console.log(`  Dev Profile:  ${result.userDataDir}`);
        console.log(`  Expires At:   ${result.expiresAt}`);
        console.log('  Scope:        development-only (strictly rejected in staging/production builds)');
    } catch (err) {
        console.error('[dev-license] ERROR:', err && err.message ? err.message : err);
        process.exit(1);
    }
}

module.exports = { provisionDevLicense, getMachineId, resolveDefaultDevUserDataDir };
