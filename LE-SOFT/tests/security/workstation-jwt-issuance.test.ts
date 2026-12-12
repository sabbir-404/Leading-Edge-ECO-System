/**
 * @vitest-environment node
 *
 * LE-SOFT — Section 6 Adversarial Workstation JWT Issuance & Non-Interchangeability Suite
 */
import { afterEach, describe, expect, it } from 'vitest';
import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const {
    assertValidPostgrestJwtNotOperatorToken,
    decodeSigningKeyBytes,
    isOpaqueOperatorSessionToken,
    mintWorkstationNasJwt,
} = require('../../scripts/mint-workstation-nas-jwt.cjs');

const PROJECT_ROOT = path.resolve(__dirname, '../..');
const MINTER_CLI = path.join(PROJECT_ROOT, 'scripts', 'mint-workstation-nas-jwt.cjs');

describe('Section 6 Workstation JWT Issuance Adversarial Suite', () => {
    const tempDirs: string[] = [];

    function makeTempDir(): string {
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lesoft-jwt-adv-'));
        tempDirs.push(dir);
        return dir;
    }

    afterEach(() => {
        for (const d of tempDirs.splice(0, tempDirs.length)) {
            try { fs.rmSync(d, { recursive: true, force: true }); } catch {}
        }
    });

    it('1. Rejects short signing keys across raw UTF-8, Base64, and JWK oct formats', () => {
        expect(() => decodeSigningKeyBytes('too-short-key')).toThrow(/at least 32 bytes/i);

        const shortB64 = Buffer.alloc(31, 0x41).toString('base64');
        expect(() => decodeSigningKeyBytes(`base64:${shortB64}`)).toThrow(/too short.*31 bytes/i);

        const shortJwk = JSON.stringify({ kty: 'oct', k: Buffer.alloc(16, 0x42).toString('base64url') });
        expect(() => decodeSigningKeyBytes(shortJwk)).toThrow(/too short.*16 bytes/i);

        expect(() => decodeSigningKeyBytes(JSON.stringify({ kty: 'RSA', n: 'abc' }))).toThrow(/symmetric kty="oct"/i);
        expect(() => decodeSigningKeyBytes('{malformed-jwk')).toThrow(/failed JWK parsing/i);
    });

    it('2. Decodes Base64, raw UTF-8, single JWK, and JWKS keys with byte-exact HMAC-SHA256 parity', () => {
        const raw32 = crypto.randomBytes(32);
        const b64Bytes = decodeSigningKeyBytes(raw32.toString('base64'), 'base64');
        const jwkBytes = decodeSigningKeyBytes(JSON.stringify({ kty: 'oct', k: raw32.toString('base64url') }));
        const jwksBytes = decodeSigningKeyBytes(JSON.stringify({ keys: [{ kty: 'oct', k: raw32.toString('base64url') }] }));

        expect(b64Bytes.equals(raw32)).toBe(true);
        expect(jwkBytes.equals(raw32)).toBe(true);
        expect(jwksBytes.equals(raw32)).toBe(true);
    });

    it('3. Enforces compatVerified, workstationId validation, TTL bounds (1..90d), unique jti, and claims', () => {
        const secret = 'lesoft-staging-signing-key-minimum-32bytes-xyz';

        expect(() => mintWorkstationNasJwt({
            secretInput: secret,
            workstationId: 'ws-01',
            compatVerified: false,
        })).toThrow(/compatibility/i);

        for (const badWs of ['', 'ab', '../escape', 'ws with spaces', 'ws;drop', 'x'.repeat(65)]) {
            expect(() => mintWorkstationNasJwt({
                secretInput: secret,
                workstationId: badWs,
                compatVerified: true,
            })).toThrow(/Invalid workstationId/i);
        }

        for (const badTtl of [0, -1, 91, 1.5, Number.NaN]) {
            expect(() => mintWorkstationNasJwt({
                secretInput: secret,
                workstationId: 'ws-showroom-01',
                ttlDays: badTtl,
                compatVerified: true,
            })).toThrow(/between 1 and 90/i);
        }

        const fixedNow = 1760000000;
        const a = mintWorkstationNasJwt({ secretInput: secret, workstationId: 'ws-showroom-01', ttlDays: 30, nowUnixSec: fixedNow, compatVerified: true });
        const b = mintWorkstationNasJwt({ secretInput: secret, workstationId: 'ws-showroom-01', ttlDays: 30, nowUnixSec: fixedNow, compatVerified: true });

        expect(a.metadata.jti).not.toBe(b.metadata.jti);
        expect(a.token).not.toBe(b.token);

        const [hB64, pB64, sigB64] = a.token.split('.');
        const header = JSON.parse(Buffer.from(hB64, 'base64url').toString('utf8'));
        const claims = JSON.parse(Buffer.from(pB64, 'base64url').toString('utf8'));
        expect(header).toEqual({ alg: 'HS256', typ: 'JWT' });
        expect(claims).toMatchObject({
            role: 'nas_authenticated',
            sub: 'ws-showroom-01',
            iss: 'lesoft-nas-auth',
            aud: 'lesoft-postgrest-storage',
            iat: fixedNow,
            nbf: fixedNow - 30,
            exp: fixedNow + 30 * 86400,
        });
        const expectedSig = crypto.createHmac('sha256', Buffer.from(secret, 'utf8')).update(`${hB64}.${pB64}`).digest('base64url');
        expect(sigB64).toBe(expectedSig);
    });

    it('4. Strictly separates 64-hex opaque Migration 008 operator session tokens from PostgREST Bearer JWTs', () => {
        const opToken = crypto.randomBytes(32).toString('hex');
        expect(isOpaqueOperatorSessionToken(opToken)).toBe(true);
        expect(isOpaqueOperatorSessionToken(opToken.toUpperCase())).toBe(true);
        expect(() => assertValidPostgrestJwtNotOperatorToken(opToken)).toThrow(/NOT interchangeable/i);
        expect(() => assertValidPostgrestJwtNotOperatorToken('not-a-jwt')).toThrow(/Expected a 3-part HS256 JWT/i);

        const minted = mintWorkstationNasJwt({
            secretInput: 'lesoft-staging-signing-key-minimum-32bytes-xyz',
            workstationId: 'ws-pilot-02',
            compatVerified: true,
        });
        expect(isOpaqueOperatorSessionToken(minted.token)).toBe(false);
        expect(assertValidPostgrestJwtNotOperatorToken(minted.token)).toBe(minted.token);
    });

    it('5. CLI refuses --secret argv, refuses symlinks, reads --secret-file safely, and never leaks secrets to stdout/stderr', () => {
        const tmp = makeTempDir();
        const secret = 'cli-test-signing-key-at-least-32-bytes-long-001';
        const secretFile = path.join(tmp, 'jwt.secret');
        const sealedFile = path.join(tmp, 'ws.sealed.json');
        fs.writeFileSync(secretFile, `${secret}\n`, { encoding: 'utf8', mode: 0o600 });

        expect(() => execFileSync(process.execPath, [MINTER_CLI, '--secret', secret, '--workstation-id', 'ws-01'], {
            encoding: 'utf8', stdio: 'pipe', windowsHide: true,
        })).toThrow(/Refusing --secret/i);

        expect(() => execFileSync(process.execPath, [MINTER_CLI, `--secret=${secret}`, '--workstation-id', 'ws-01'], {
            encoding: 'utf8', stdio: 'pipe', windowsHide: true,
        })).toThrow(/Refusing --secret/i);

        const out = execFileSync(process.execPath, [
            MINTER_CLI,
            '--secret-file', secretFile,
            '--workstation-id', 'ws-pilot-03',
            '--ttl-days', '14',
            '--compat-verified',
            '--out-sealed-file', sealedFile,
        ], { encoding: 'utf8', windowsHide: true });

        const parsed = JSON.parse(out.trim());
        expect(parsed.ok).toBe(true);
        expect(parsed.metadata.sub).toBe('ws-pilot-03');
        expect(parsed.metadata.ttlDays).toBe(14);

        const envelope = JSON.parse(fs.readFileSync(sealedFile, 'utf8'));
        expect(out).not.toContain(envelope.nasJwtToken);
        expect(out).not.toContain(secret);
        expect(assertValidPostgrestJwtNotOperatorToken(envelope.nasJwtToken)).toBe(envelope.nasJwtToken);

        const symlinkTarget = path.join(tmp, 'link.secret');
        try {
            fs.symlinkSync(secretFile, symlinkTarget, 'file');
            expect(() => execFileSync(process.execPath, [
                MINTER_CLI,
                '--secret-file', symlinkTarget,
                '--workstation-id', 'ws-pilot-04',
                '--compat-verified',
                '--out-sealed-file', path.join(tmp, 'link-out.json'),
            ], { encoding: 'utf8', stdio: 'pipe', windowsHide: true })).toThrow(/Refusing symlink/i);
        } catch (err: any) {
            if (err?.code !== 'EPERM') throw err;
        }
    });
});
