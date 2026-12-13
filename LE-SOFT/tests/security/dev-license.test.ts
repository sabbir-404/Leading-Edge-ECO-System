import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { app } from 'electron';
import {
    getMachineId,
    verifyLicense,
    isLicensed,
    saveLicense,
} from '../../electron/license-manager';

const { provisionDevLicense } = require('../../scripts/provision-dev-license.cjs');

describe('Development-only Ed25519 licensing security invariants', () => {
    let tempDir: string;
    const origAppData = process.env.APPDATA;
    const origEnv = process.env.LE_SOFT_ENVIRONMENT;

    beforeEach(() => {
        tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lesoft-dev-lic-test-'));
        process.env.APPDATA = tempDir;
        (app.getPath as any).mockReturnValue(tempDir);
        (app as any).isPackaged = false;
    });

    afterEach(() => {
        process.env.APPDATA = origAppData;
        if (origEnv === undefined) delete process.env.LE_SOFT_ENVIRONMENT;
        else process.env.LE_SOFT_ENVIRONMENT = origEnv;
        (app as any).isPackaged = false;
        fs.rmSync(tempDir, { recursive: true, force: true });
    });

    it('accepts a validly signed devOnly Ed25519 license ONLY in unpackaged development mode', () => {
        process.env.LE_SOFT_ENVIRONMENT = 'development';
        const provisioned = provisionDevLicense({ userDataDir: tempDir, days: 7 });
        expect(provisioned.devOnly).toBe(true);
        expect(provisioned.machineId).toBe(getMachineId());

        const lic = isLicensed();
        expect(lic.valid).toBe(true);
        expect(lic.version).toBe(2);
        expect(lic.devOnly).toBe(true);

        // Tampering with the saved license signature MUST fail verification
        const raw = JSON.parse(fs.readFileSync(provisioned.licensePath, 'utf8'));
        const parts = raw.key.split('.');
        const sigBuf = Buffer.from(parts[2], 'base64url');
        sigBuf[0] ^= 0xff;
        raw.key = `${parts[0]}.${parts[1]}.${sigBuf.toString('base64url')}`;
        fs.writeFileSync(provisioned.licensePath, JSON.stringify(raw), 'utf8');

        expect(isLicensed().valid).toBe(false);
    });

    it('rejects devOnly licenses strictly in production, staging, testing, and packaged builds', () => {
        process.env.LE_SOFT_ENVIRONMENT = 'development';
        const provisioned = provisionDevLicense({ userDataDir: tempDir, days: 7 });
        const raw = JSON.parse(fs.readFileSync(provisioned.licensePath, 'utf8'));
        const devPub = fs.readFileSync(provisioned.publicKeyPath, 'utf8');

        // Reject in testing
        process.env.LE_SOFT_ENVIRONMENT = 'testing';
        expect(isLicensed().valid).toBe(false);
        expect(verifyLicense(getMachineId(), raw.key, { publicKey: devPub, allowDevLicense: true }).valid).toBe(false);

        // Reject in staging
        process.env.LE_SOFT_ENVIRONMENT = 'staging';
        expect(isLicensed().valid).toBe(false);

        // Reject in production
        process.env.LE_SOFT_ENVIRONMENT = 'production';
        expect(isLicensed().valid).toBe(false);
        expect(saveLicense(raw.key).success).toBe(false);

        // Reject in packaged app even if env says development
        process.env.LE_SOFT_ENVIRONMENT = 'development';
        (app as any).isPackaged = true;
        expect(isLicensed().valid).toBe(false);
        expect(verifyLicense(getMachineId(), raw.key, { publicKey: devPub, allowDevLicense: true }).valid).toBe(false);
    });

    it('rejects devOnly license bound to a different machine ID or signed by a foreign key', () => {
        process.env.LE_SOFT_ENVIRONMENT = 'development';
        const provisioned = provisionDevLicense({ userDataDir: tempDir, days: 7 });
        const raw = JSON.parse(fs.readFileSync(provisioned.licensePath, 'utf8'));
        const devPub = fs.readFileSync(provisioned.publicKeyPath, 'utf8');

        expect(verifyLicense('LE-0000-0000-0000', raw.key, { publicKey: devPub, allowDevLicense: true }).valid).toBe(false);

        // License signed by an untrusted random keypair must fail verification
        const foreign = crypto.generateKeyPairSync('ed25519', {
            publicKeyEncoding: { type: 'spki', format: 'pem' },
            privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
        });
        const payloadB64 = Buffer.from(JSON.stringify({
            v: 2,
            mid: getMachineId(),
            type: 'development',
            devOnly: true,
            env: 'development',
            iat: Math.floor(Date.now() / 1000),
            exp: Math.floor(Date.now() / 1000) + 3600,
        })).toString('base64url');
        const sig = crypto.sign(null, Buffer.from(`LE2.${payloadB64}`), foreign.privateKey).toString('base64url');
        expect(saveLicense(`LE2.${payloadB64}.${sig}`).success).toBe(false);
    });
});
