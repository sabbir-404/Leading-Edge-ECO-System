import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'fs';
import path from 'path';
import os from 'os';
import crypto from 'crypto';
import {
    validateLicense,
    verifyLicense,
    isLicensed,
    saveLicense,
    getMachineId,
    LICENSE_VERIFICATION_PUBLIC_KEY,
    VERIFICATION_SALT
} from '../../electron/license-manager';
import {
    decryptEmbeddedCredentials,
    bootstrapPublicClientConfig,
    loadConfig,
    hasSupabaseConfig,
    saveSupabaseConfig,
    reinitSupabaseClients,
    getDbClients
} from '../../electron/supabase';
import {
    encryptPrivilegedSecret,
    isSafeStorageAvailable,
    _setSafeStorageForTesting
} from '../../electron/secure-storage';
import { MakeProductionService, CANONICAL_PRODUCTION_STAGES } from '../../electron/services/make/MakeProductionService';

const {
    generateLicenseKey,
    generateLegacyLicenseKey,
    resolveSigningPrivateKey,
    resolveGenerationSecret
} = require('../../tools/generate-license.cjs');

const hasProtectedSigningKey = (() => {
    try { return Boolean(resolveSigningPrivateKey().privateKey); } catch { return false; }
})();

function createMockSafeStorage() {
    const mockKey = crypto.randomBytes(32);
    let available = true;

    return {
        setAvailable: (val: boolean) => { available = val; },
        mock: {
            isEncryptionAvailable: () => available,
            encryptString: (plaintext: string): Buffer => {
                if (!available) throw new Error('safeStorage is not available');
                const iv = crypto.randomBytes(12);
                const cipher = crypto.createCipheriv('aes-256-gcm', mockKey, iv);
                const ciphertext = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
                const tag = cipher.getAuthTag();
                return Buffer.concat([iv, tag, ciphertext]);
            },
            decryptString: (encrypted: Buffer): string => {
                if (!available) throw new Error('safeStorage is not available');
                const iv = encrypted.subarray(0, 12);
                const tag = encrypted.subarray(12, 28);
                const ciphertext = encrypted.subarray(28);
                const decipher = crypto.createDecipheriv('aes-256-gcm', mockKey, iv);
                decipher.setAuthTag(tag);
                return decipher.update(ciphertext).toString('utf8') + decipher.final('utf8');
            }
        }
    };
}

describe('Fresh Customer Installation & Credential Bootstrap Audit (Option B)', () => {
    let originalEnv: NodeJS.ProcessEnv;
    let tempUserData: string;
    let privateSigningKey: string;
    let canonicalGenSecret: string;
    let mockSafeStorage: ReturnType<typeof createMockSafeStorage>;

    beforeEach(() => {
        originalEnv = { ...process.env };
        tempUserData = fs.mkdtempSync(path.join(os.tmpdir(), 'lesoft-clean-customer-test-'));

        // Initialize safeStorage mock
        mockSafeStorage = createMockSafeStorage();
        _setSafeStorageForTesting(mockSafeStorage.mock);

        // Resolve developer keys for generating test licenses
        try {
            const keyRes = resolveSigningPrivateKey();
            privateSigningKey = keyRes.privateKey;
        } catch {
            privateSigningKey = '';
        }

        try {
            const secRes = resolveGenerationSecret();
            canonicalGenSecret = secRes.secret;
        } catch {
            canonicalGenSecret = '';
        }

        // Isolate APPDATA and userData for clean install simulation
        process.env.APPDATA = tempUserData;
        const electron = require('electron');
        if (electron.app && electron.app.getPath) {
            electron.app.getPath.mockReturnValue(tempUserData);
        }
    });

    afterEach(() => {
        _setSafeStorageForTesting(null);
        process.env = originalEnv;
        try {
            fs.rmSync(tempUserData, { recursive: true, force: true });
        } catch {}
    });

    it('1. Clean test install fails closed without local Supabase credentials', () => {
        // Strip developer secrets completely
        delete process.env.LE_GENERATION_SECRET;
        delete process.env.LE_LICENSE_SIGNING_PRIVATE_KEY;
        delete process.env.SUPABASE_URL;
        delete process.env.SUPABASE_ANON_KEY;

        const configPath = path.join(tempUserData, 'supabase-config.json');
        expect(fs.existsSync(configPath)).toBe(false);

        // Before bootstrap / license: hasSupabaseConfig is false
        expect(hasSupabaseConfig()).toBe(false);

        // Test mode must not bootstrap the production project.
        const result = bootstrapPublicClientConfig();
        expect(result).toBe(false);

        expect(fs.existsSync(configPath)).toBe(false);

        expect(hasSupabaseConfig()).toBe(false);
        const config = loadConfig();
        expect(config.url).toBe('');
        expect(config.anonKey).toBe('');

        expect(decryptEmbeddedCredentials()).toBe(false);
    });

    it.skipIf(!hasProtectedSigningKey)('2. V2 license activation → succeeds without developer secrets', () => {
        delete process.env.LE_GENERATION_SECRET;
        delete process.env.LE_LICENSE_SIGNING_PRIVATE_KEY;

        const currentMachineId = getMachineId();
        const v2LicenseKey = generateLicenseKey(currentMachineId, privateSigningKey);

        // Verification uses ONLY public verification key
        expect(validateLicense(currentMachineId, v2LicenseKey)).toBe(true);

        // Customer activates license
        const saveRes = saveLicense(v2LicenseKey);
        expect(saveRes.success).toBe(true);

        // Machine is licensed with V2
        const status = isLicensed();
        expect(status.valid).toBe(true);
        expect(status.version).toBe(2);

        // A valid license must never make test mode point to production.
        expect(bootstrapPublicClientConfig()).toBe(false);
        expect(hasSupabaseConfig()).toBe(false);
    });

    it('3. Local test install does not contact production Supabase Auth', async () => {
        delete process.env.LE_GENERATION_SECRET;
        delete process.env.LE_LICENSE_SIGNING_PRIVATE_KEY;

        expect(bootstrapPublicClientConfig()).toBe(false);
        reinitSupabaseClients();

        const clients = getDbClients();
        expect(clients.supabase).toBeNull();
        expect(clients.nas).toBeDefined();
    });

    it('4. Existing encrypted configuration → still loads and is not overwritten', () => {
        const configPath = path.join(tempUserData, 'supabase-config.json');
        const customConfig = {
            url: 'https://existing-customer-project.supabase.co',
            anonKey: 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.existing-custom-anon-key',
            nasTunnelUrl: 'https://tunnel.existing-customer.me',
            nasLocalUrl: 'http://192.168.1.50:3001'
        };

        fs.writeFileSync(configPath, JSON.stringify(customConfig, null, 2), 'utf-8');

        // A non-production process must ignore remote endpoints copied into its profile.
        const loaded = loadConfig();
        expect(loaded.url).toBe('');
        expect(loaded.anonKey).toBe('');
        expect(loaded.nasUrl).toBe('http://127.0.0.1:3001');

        expect(bootstrapPublicClientConfig()).toBe(false);
        const reloaded = loadConfig();
        expect(reloaded.url).toBe('');
        expect(JSON.parse(fs.readFileSync(configPath, 'utf-8'))).toEqual(customConfig);
    });

    it('5. Privileged credentials remain safeStorage-protected and serviceRoleKey is prohibited on desktop', () => {
        mockSafeStorage.setAvailable(true);

        const dummyServiceKey = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.dummy-service-key-for-test';
        const dummyCfSecret = '1234567890abcdef1234567890abcdef1234567890abcdef1234567890abcdef';

        // Desktop clients must fail closed when attempting to store a Supabase service_role key
        expect(() => saveSupabaseConfig({
            url: 'http://127.0.0.1:54321',
            anonKey: 'local-test-anon-key',
            serviceRoleKey: dummyServiceKey,
        })).toThrow(/prohibited/i);

        saveSupabaseConfig({
            url: 'http://127.0.0.1:54321',
            anonKey: 'local-test-anon-key',
            cfAccessClientSecret: dummyCfSecret
        });

        const configPath = path.join(tempUserData, 'supabase-config.json');
        const rawOnDisk = JSON.parse(fs.readFileSync(configPath, 'utf-8'));

        expect(rawOnDisk.serviceRoleKey).toBeUndefined();
        expect(rawOnDisk.cfAccessClientSecret).toMatch(/^enc:v1:safeStorage:/);
        expect(rawOnDisk.cfAccessClientSecret).not.toBe(dummyCfSecret);

        // Even if a legacy config file contains an old serviceRoleKey blob on disk, desktop loadConfig must ignore it
        rawOnDisk.serviceRoleKey = 'enc:v1:fallback:insecure_fallback_token';
        fs.writeFileSync(configPath, JSON.stringify(rawOnDisk, null, 2), 'utf-8');
        const configWithLegacyKey = loadConfig();
        expect(configWithLegacyKey.serviceRoleKey).toBeUndefined();
    });

    it('6. Customer build contains no LE_GENERATION_SECRET', () => {
        const customerFiles = [
            path.join(__dirname, '../../electron/credentials.ts'),
            path.join(__dirname, '../../electron/supabase.ts'),
            path.join(__dirname, '../../electron/license-manager.ts'),
            path.join(__dirname, '../../electron/ipc-handlers.ts'),
            path.join(__dirname, '../../src/pages/Auth/LicenseGate.tsx'),
            path.join(__dirname, '../../src/pages/Auth/SetupScreen.tsx'),
        ];

        for (const file of customerFiles) {
            if (fs.existsSync(file)) {
                const content = fs.readFileSync(file, 'utf-8');
                if (canonicalGenSecret) expect(content.includes(canonicalGenSecret)).toBe(false);
            }
        }
    });

    it('7. Customer build contains no Ed25519 private key', () => {
        const customerFiles = [
            path.join(__dirname, '../../electron/credentials.ts'),
            path.join(__dirname, '../../electron/supabase.ts'),
            path.join(__dirname, '../../electron/license-manager.ts'),
            path.join(__dirname, '../../electron/ipc-handlers.ts'),
            path.join(__dirname, '../../src/pages/Auth/LicenseGate.tsx'),
        ];

        for (const file of customerFiles) {
            if (fs.existsSync(file)) {
                const content = fs.readFileSync(file, 'utf-8');
                expect(content.includes('BEGIN PRIVATE KEY')).toBe(false);
                expect(content.includes('BEGIN EC PRIVATE KEY')).toBe(false);
                if (privateSigningKey) expect(content.includes(privateSigningKey)).toBe(false);
            }
        }

        // Public key IS present and begins with BEGIN PUBLIC KEY
        expect(LICENSE_VERIFICATION_PUBLIC_KEY).toContain('BEGIN PUBLIC KEY');
    });

    it.skipIf(!hasProtectedSigningKey)('8. Wrong or forged license is rejected', () => {
        delete process.env.LE_GENERATION_SECRET;
        delete process.env.LE_LICENSE_SIGNING_PRIVATE_KEY;

        const currentMachineId = getMachineId();
        const otherMachineId = 'LE-9999-8888-7777';
        const v2LicenseForOther = generateLicenseKey(otherMachineId, privateSigningKey);

        // Wrong machine ID rejected
        expect(validateLicense(currentMachineId, v2LicenseForOther)).toBe(false);

        // Tampered payload rejected
        const tampered = v2LicenseForOther.substring(0, v2LicenseForOther.length - 4) + 'XXXX';
        expect(validateLicense(currentMachineId, tampered)).toBe(false);

        // Forged legacy prefix rejected
        const expectedPrefix = crypto
            .createHmac('sha256', VERIFICATION_SALT)
            .update(currentMachineId)
            .digest('hex')
            .substring(0, 8)
            .toUpperCase();
        const forgedLegacy = (expectedPrefix + '111122223333444455556666').match(/.{1,4}/g)!.join('-');
        expect(validateLicense(currentMachineId, forgedLegacy)).toBe(false);
    });

    it('9. MAKE functionality remains unchanged', () => {
        // Verify canonical MAKE production stages are intact
        expect(CANONICAL_PRODUCTION_STAGES).toBeDefined();
        expect(CANONICAL_PRODUCTION_STAGES).toHaveLength(8);
        expect(CANONICAL_PRODUCTION_STAGES[0]).toBe('Work in process');
        expect(CANONICAL_PRODUCTION_STAGES[7]).toBe('Delivered');

        // Verify state machine transitions
        const initial = MakeProductionService.validateTransition('Placed', 'Work in process');
        expect(initial.allowed).toBe(true);

        const invalidSkip = MakeProductionService.validateTransition('Placed', 'Primary QC');
        expect(invalidSkip.allowed).toBe(false);

        const stepProgress = MakeProductionService.validateTransition('Work in process', 'Production On Going');
        expect(stepProgress.allowed).toBe(true);
    });
});
