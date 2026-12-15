import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import bcrypt from 'bcryptjs';
import { DatabaseFailoverEngine } from '../../electron/services/DatabaseFailoverEngine';
import { SessionManager } from '../../electron/session-manager';
import {
    saveSession,
    loadSession,
    clearSession,
    vaultPath,
    DEFAULT_VAULT_TTL_MS,
} from '../../electron/session-vault';
import {
    _setCustomUserDataPathForTesting,
    _setSafeStorageForTesting,
} from '../../electron/secure-storage';

describe('Desktop Authentication Restoration & Hardening Regressions', () => {
    let tempDir: string;
    const originalFetch = global.fetch;

    beforeEach(() => {
        tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lesoft-desktop-auth-'));
        _setCustomUserDataPathForTesting(tempDir);
        _setSafeStorageForTesting({
            isEncryptionAvailable: () => true,
            encryptString: (plainText: string) => Buffer.from(`MOCK:${plainText}`, 'utf8'),
            decryptString: (buf: Buffer) => {
                const s = buf.toString('utf8');
                if (!s.startsWith('MOCK:')) throw new Error('Invalid mock ciphertext');
                return s.slice(5);
            },
        });
        SessionManager.clearSession();
    });

    afterEach(() => {
        global.fetch = originalFetch;
        _setSafeStorageForTesting(null);
        _setCustomUserDataPathForTesting(null);
        SessionManager.clearSession();
        fs.rmSync(tempDir, { recursive: true, force: true });
        vi.restoreAllMocks();
    });

    describe('1. DatabaseFailoverEngine.pingUrl() strict reachability validation', () => {
        it('accepts PostgREST 200/204/401 responses and rejects proxy 400, CF Access 403, 404, and 5xx', async () => {
            const engine = DatabaseFailoverEngine.getInstance();
            const makeResp = (status: number, headers: Record<string, string> = {}) => ({
                status,
                headers: {
                    get: (name: string) => headers[name.toLowerCase()] ?? null,
                },
            });

            global.fetch = vi.fn()
                .mockResolvedValueOnce(makeResp(200, { 'content-type': 'application/openapi+json; charset=utf-8' }))
                .mockResolvedValueOnce(makeResp(204, { 'content-type': 'application/json' }))
                .mockResolvedValueOnce(makeResp(401, { 'content-type': 'application/json' }))
                .mockResolvedValueOnce(makeResp(400, { 'content-type': 'text/plain' }))
                .mockResolvedValueOnce(makeResp(403, { 'content-type': 'application/json' }))
                .mockResolvedValueOnce(makeResp(403, { 'content-type': 'text/html;charset=UTF-8', 'cf-access-aud': 'aud123' }))
                .mockResolvedValueOnce(makeResp(200, { 'content-type': 'application/json', 'cf-access-domain': 'db.lenas.me' }))
                .mockResolvedValueOnce(makeResp(404, { 'content-type': 'application/json' }))
                .mockResolvedValueOnce(makeResp(502, { 'content-type': 'application/json' }))
                .mockResolvedValueOnce(makeResp(503, { 'content-type': 'text/plain' })) as any;

            expect(await (engine as any).pingUrl('http://100.88.85.6:3001')).toBe(true);
            expect(await (engine as any).pingUrl('http://100.88.85.6:3001')).toBe(true);
            expect(await (engine as any).pingUrl('http://100.88.85.6:3001')).toBe(true);
            expect(await (engine as any).pingUrl('http://100.88.85.6:3001')).toBe(false); // 400 proxy block
            expect(await (engine as any).pingUrl('https://db.lenas.me')).toBe(false);     // 403 JSON CF Access
            expect(await (engine as any).pingUrl('https://db.lenas.me')).toBe(false);     // 403 HTML CF Access
            expect(await (engine as any).pingUrl('https://db.lenas.me')).toBe(false);     // cf-access-domain header
            expect(await (engine as any).pingUrl('http://100.88.85.6:3001')).toBe(false); // 404
            expect(await (engine as any).pingUrl('https://db.lenas.me')).toBe(false);     // 502 Bad Gateway
            expect(await (engine as any).pingUrl('https://db.lenas.me')).toBe(false);     // 503 Unavailable
        });
    });

    describe('2. Session vault expiry and SessionManager expiry enforcement', () => {
        it('accepts an unexpired session vault and rejects/clears an expired vault', async () => {
            const passwordHash = bcrypt.hashSync('TestOperator#2026', 10);

            await saveSession({
                id: 9,
                username: 'sabbirsuperadmin',
                full_name: 'Sabbir Superadmin',
                role: 'superadmin',
                password_hash: passwordHash,
                permissions: { all: true },
                group_id: 1,
                expires_at: new Date(Date.now() + 60_000).toISOString(),
            });

            const validRes = await loadSession({
                username: 'sabbirsuperadmin',
                password: 'TestOperator#2026',
            });
            expect(validRes).not.toBeNull();
            expect(validRes?.user.role).toBe('superadmin');

            // Save an explicitly expired vault
            await saveSession({
                id: 9,
                username: 'sabbirsuperadmin',
                full_name: 'Sabbir Superadmin',
                role: 'superadmin',
                password_hash: passwordHash,
                permissions: { all: true },
                group_id: 1,
                expires_at: new Date(Date.now() - 5_000).toISOString(),
            });

            expect(fs.existsSync(vaultPath())).toBe(true);
            const expiredRes = await loadSession({
                username: 'sabbirsuperadmin',
                password: 'TestOperator#2026',
            });
            expect(expiredRes).toBeNull();
            expect(fs.existsSync(vaultPath())).toBe(false);
            clearSession();
        });

        it('tracks operator session expiry in SessionManager and clears it on clearSession', () => {
            SessionManager.setSession({
                id: 9,
                username: 'sabbirsuperadmin',
                full_name: 'Sabbir Superadmin',
                role: 'superadmin',
            });
            SessionManager.setOperatorSessionToken('a'.repeat(64));
            SessionManager.setOperatorSessionExpiresAt(new Date(Date.now() + DEFAULT_VAULT_TTL_MS).toISOString());
            expect(SessionManager.isOperatorSessionExpired()).toBe(false);

            SessionManager.setOperatorSessionExpiresAt(new Date(Date.now() - 1000).toISOString());
            expect(SessionManager.isOperatorSessionExpired()).toBe(true);

            SessionManager.clearSession();
            expect(SessionManager.getSession()).toBeNull();
            expect(SessionManager.getOperatorSessionToken()).toBeNull();
            expect(SessionManager.getOperatorSessionExpiresAt()).toBeNull();
            expect(SessionManager.isOperatorSessionExpired()).toBe(false);
        });
    });

    describe('3. Pre-login bootstrap and Cloudflare Access classification static & contract checks', () => {
        const repoRoot = path.resolve(__dirname, '../..');

        it('exposes pre-login connection setup and session validation IPCs without leaking secrets', () => {
            const ipcSrc = fs.readFileSync(path.join(repoRoot, 'electron', 'ipc-handlers.ts'), 'utf8');
            const preloadSrc = fs.readFileSync(path.join(repoRoot, 'electron', 'preload.ts'), 'utf8');

            expect(ipcSrc).toContain("ipcMain.handle('get-prelogin-connection-status'");
            expect(ipcSrc).toContain("ipcMain.handle('save-initial-workstation-config'");
            expect(ipcSrc).toContain("ipcMain.handle('validate-operator-session'");
            expect(ipcSrc).toContain("errorCode: 'CF_ACCESS_DENIED'");
            expect(ipcSrc).toContain("errorCode: 'NAS_JWT_INVALID'");

            // Ensure save-initial-workstation-config enforces superadmin or unconfigured bootstrap boundary
            expect(ipcSrc).toContain('!isSessionSuperadmin(session) && !current.canBootstrapConnection');
            expect(ipcSrc).toContain('isApprovedCloudflareDbTunnelUrl(tunnelDb)');
            expect(ipcSrc).toContain('validateNasJwtClaims(token)');

            expect(preloadSrc).toContain("ipcRenderer.invoke('get-prelogin-connection-status')");
            expect(preloadSrc).toContain("ipcRenderer.invoke('save-initial-workstation-config'");
            expect(preloadSrc).toContain("ipcRenderer.invoke('validate-operator-session')");
        });

        it('distinguishes Cloudflare Access 403 denials from PostgREST erp_authenticate_operator 403 in supabase.ts', () => {
            const sbSrc = fs.readFileSync(path.join(repoRoot, 'electron', 'supabase.ts'), 'utf8');
            expect(sbSrc).toContain("cf-access-aud");
            expect(sbSrc).toContain("code: 'CF_ACCESS_DENIED'");
            expect(sbSrc).toContain("export async function ensureNasReadyForAuth");
        });

        it('supports case-insensitive username and email matching in encrypted offline session vault', async () => {
            const passwordHash = bcrypt.hashSync('DevVault#2026!', 10);
            await saveSession({
                id: 101,
                username: 'dev_superadmin',
                email: 'dev_superadmin@localhost.invalid',
                full_name: 'Local Dev Superadmin',
                role: 'superadmin',
                password_hash: passwordHash,
                permissions: { all: true },
                group_id: 1,
                expires_at: new Date(Date.now() + DEFAULT_VAULT_TTL_MS).toISOString(),
            });

            const emailUnlock = await loadSession({
                username: '  DEV_SUPERADMIN@localhost.invalid ',
                password: 'DevVault#2026!',
            });
            expect(emailUnlock?.offlineMode).toBe(true);
            expect(emailUnlock?.user?.username).toBe('dev_superadmin');
            expect(emailUnlock?.user?.role).toBe('superadmin');

            const wrongPass = await loadSession({
                username: 'dev_superadmin@localhost.invalid',
                password: 'WrongPassword!',
            });
            expect(wrongPass).toBeNull();
        });
    });
});
