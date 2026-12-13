import { describe, it, expect, vi, beforeEach } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';

/**
 * Regression tests for Migration 007 (007_transitional_postgrest_security.sql)
 * compatibility with desktop PostgREST queries.
 *
 * Migration 007 enforces:
 *  - Column-level SELECT on public.users for nas_authenticated strictly excluding password_hash and auth_id.
 *  - No direct table access to public.app_license for nas_authenticated.
 *
 * Issuing `SELECT *` on public.users or querying public.app_license during login/preload
 * returns HTTP 403, which trips DatabaseFailoverEngine's fail-closed authorization circuit breaker.
 */

const repoRoot = path.resolve(__dirname, '../..');

describe('Migration 007 PostgREST compatibility regressions', () => {
    it('cache-manager preload does not issue wildcard SELECT * on public.users', () => {
        const cacheManagerSrc = fs.readFileSync(
            path.join(repoRoot, 'electron', 'cache-manager.ts'),
            'utf8',
        );

        expect(cacheManagerSrc).not.toMatch(/from\(['"]users['"]\)\s*\.select\(\s*['"]\*['"]\s*\)/);
        expect(cacheManagerSrc).toContain("from('users')");
        expect(cacheManagerSrc).not.toMatch(/from\(['"]users['"]\)[\s\S]{0,120}password_hash/);
        expect(cacheManagerSrc).not.toMatch(/from\(['"]users['"]\)[\s\S]{0,120}auth_id/);
    });

    it('authenticate-user handler does not query revoked public.app_license table after RPC login', () => {
        const ipcHandlersSrc = fs.readFileSync(
            path.join(repoRoot, 'electron', 'ipc-handlers.ts'),
            'utf8',
        );

        const startIdx = ipcHandlersSrc.indexOf("ipcMain.handle('authenticate-user'");
        const endIdx = ipcHandlersSrc.indexOf("ipcMain.handle('clear-session'", startIdx);
        expect(startIdx).toBeGreaterThan(-1);
        expect(endIdx).toBeGreaterThan(startIdx);

        const authBlock = ipcHandlersSrc.slice(startIdx, endIdx);
        expect(authBlock).toContain("erp_authenticate_operator");
        expect(authBlock).not.toMatch(/from\(\s*['"]app_license['"]\s*\)/);
    });

    it('local PostgREST dev compose profile binds strictly to 127.0.0.1 loopback', () => {
        const composeSrc = fs.readFileSync(
            path.join(repoRoot, 'docker-compose.dev.yml'),
            'utf8',
        );
        expect(composeSrc).toContain('127.0.0.1:');
        expect(composeSrc).not.toMatch(/["']0\.0\.0\.0:/);
        expect(composeSrc).toContain('PGRST_DB_ANON_ROLE');
        expect(composeSrc).toContain('web_anon');
    });
});

const runLocalDevPostgrestTests = process.env.RUN_LOCAL_DEV_POSTGREST_TESTS === 'true';

describe.skipIf(!runLocalDevPostgrestTests)('Local Docker PostgREST development auth contract (opt-in)', () => {
    const devPg = require(path.join(repoRoot, 'scripts', 'dev-postgrest.cjs'));
    const baseUrl = `http://127.0.0.1:${devPg.postgrestPort}`;

    async function rpcCall(jwt: string | null, fn: string, body: Record<string, unknown>) {
        const headers: Record<string, string> = { 'Content-Type': 'application/json' };
        if (jwt) headers.Authorization = `Bearer ${jwt}`;
        const res = await fetch(`${baseUrl}/rpc/${fn}`, {
            method: 'POST',
            headers,
            body: JSON.stringify(body),
        });
        let data: any = null;
        try {
            data = await res.json();
        } catch {}
        return { status: res.status, data };
    }

    beforeEach(() => {
        vi.restoreAllMocks();
    });

    it('enforces valid login, session validation, revocation, wrong password, inactive user, and invalid/expired JWT', async () => {
        const validJwt = devPg.mintLocalDevJwt(3600);
        const expiredJwt = devPg.mintLocalDevJwt(-120);
        const badSigJwt = `${validJwt.split('.').slice(0, 2).join('.')}.tampered_sig`;

        const login = await rpcCall(validJwt, 'erp_authenticate_operator', {
            p_login: 'dev_admin',
            p_password: 'DevLocalAdmin!2026',
            p_device_id: 'vitest-local-dev',
            p_device_type: 'PC',
        });
        expect(login.status).toBe(200);
        expect(login.data?.authenticated).toBe(true);
        expect(typeof login.data?.session_token).toBe('string');

        const validated = await rpcCall(validJwt, 'erp_validate_operator_session', {
            p_session_token: login.data.session_token,
        });
        expect(validated.status).toBe(200);
        expect(validated.data?.valid).toBe(true);

        const revoked = await rpcCall(validJwt, 'erp_revoke_operator_session', {
            p_session_token: login.data.session_token,
        });
        expect(revoked.status).toBe(200);

        const afterRevoke = await rpcCall(validJwt, 'erp_validate_operator_session', {
            p_session_token: login.data.session_token,
        });
        expect(afterRevoke.data?.valid).not.toBe(true);

        const wrongPass = await rpcCall(validJwt, 'erp_authenticate_operator', {
            p_login: 'dev_admin',
            p_password: 'WrongPassword!123',
            p_device_id: 'vitest-local-dev',
            p_device_type: 'PC',
        });
        expect(wrongPass.status).toBe(403);
        expect(wrongPass.data?.authenticated).toBe(false);
        expect(wrongPass.data?.error_code).toBe('INVALID_CREDENTIALS');

        const inactive = await rpcCall(validJwt, 'erp_authenticate_operator', {
            p_login: 'dev_inactive',
            p_password: 'DevLocalInactive!2026',
            p_device_id: 'vitest-local-dev',
            p_device_type: 'PC',
        });
        expect(inactive.status).toBe(403);
        expect(inactive.data?.authenticated).toBe(false);
        expect(inactive.data?.error_code).toBe('INVALID_CREDENTIALS');

        const badJwt = await rpcCall(badSigJwt, 'erp_authenticate_operator', {
            p_login: 'dev_admin',
            p_password: 'DevLocalAdmin!2026',
        });
        expect(badJwt.status).toBe(401);

        const expJwt = await rpcCall(expiredJwt, 'erp_authenticate_operator', {
            p_login: 'dev_admin',
            p_password: 'DevLocalAdmin!2026',
        });
        expect(expJwt.status).toBe(401);
    });
});
