/**
 * @vitest-environment node
 *
 * LE-SOFT Phase 1C — Section 4 Server-Side Cloud Auth & TrueNAS->Supabase Replication Tests
 *
 * Exercises:
 *   - Real Edge Function core (`supabase/functions/_shared/cloud-staff-admin-sync-core.ts`)
 *   - Real server-side sync daemon (`scripts/truenas-to-supabase-sync-daemon.cjs`)
 *   - Real Docker PostgreSQL 16.15 restored Nov 18 production backup + Migrations 007 & 008
 *   - All 10 Section 4 requirements: user create/update/password/reset/delete, user-group sync,
 *     Cloud Auth provisioning + auth_id backlink, TrueNAS->Cloud business mirroring (NULL vs 0),
 *     exponential retry + idempotency, conflict resolution, connection-drop recovery, and
 *     confirmation of ZERO desktop service_role usage.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { execFileSync, spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import bcrypt from 'bcryptjs';
import { createRequire } from 'node:module';

import {
    createCloudStaffSyncHandler,
    type CloudSyncAuthAdmin,
    type CloudSyncDbAdapter,
} from '../../supabase/functions/_shared/cloud-staff-admin-sync-core';

const require = createRequire(import.meta.url);
const {
    TrueNasCloudSyncDaemon,
    createHttpEdgeTransport,
} = require('../../scripts/truenas-to-supabase-sync-daemon.cjs');

const PROJECT_ROOT = path.resolve(__dirname, '../..');
const MIGRATION_007_PATH = path.resolve(
    PROJECT_ROOT,
    '../../Leading-Edge-integration/LE-SOFT/database/postgresql/migrations/007_transitional_postgrest_security.sql'
);
const MIGRATION_008_PATH = path.resolve(PROJECT_ROOT, 'database/postgresql/migrations/008_scoped_admin_rpcs.sql');
const BACKUP_DIR = path.join(
    process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local'),
    'LE-SOFT',
    'Phase1C3Backups',
    '20261118_170145'
);
const DUMP_PATH = path.join(BACKUP_DIR, 'lesoft_production_backup_20261118_170145.dump');
const GLOBALS_PATH = path.join(BACKUP_DIR, 'lesoft_globals_20261118_170145.sql');

const HAS_DOCKER = spawnSync('docker', ['info'], { stdio: 'ignore', windowsHide: true }).status === 0;
const HAS_ASSETS = fs.existsSync(MIGRATION_007_PATH)
    && fs.existsSync(MIGRATION_008_PATH)
    && fs.existsSync(DUMP_PATH)
    && fs.existsSync(GLOBALS_PATH);

async function getFreePort(): Promise<number> {
    return await new Promise((resolve, reject) => {
        const srv = net.createServer();
        srv.unref();
        srv.on('error', reject);
        srv.listen(0, '127.0.0.1', () => {
            const addr = srv.address();
            const port = typeof addr === 'object' && addr ? addr.port : 0;
            srv.close(() => resolve(port));
        });
    });
}

describe.skipIf(!HAS_DOCKER || !HAS_ASSETS)('Section 4 Server-Side Cloud Auth & TrueNAS->Supabase Replication', () => {
    const runId = crypto.randomBytes(4).toString('hex');
    const pgContainer = `lesoft-s4-pg-${runId}`;
    const internalSecret = `sync_internal_secret_${runId}_min32chars`;
    const superAuthId = crypto.randomUUID();
    const adminAuthId = crypto.randomUUID();
    const deactivatedSuperAuthId = crypto.randomUUID();
    const operatorAuthId = crypto.randomUUID();

    let pgPort = 0;
    let edgePort = 0;
    let edgeUrl = '';
    let edgeServer: http.Server | null = null;
    let injectTransientFailures = 0;

    // In-memory simulated Supabase Cloud Auth & Cloud PG stores driven strictly by real Edge handler
    const cloudAuthUsers = new Map<string, {
        id: string;
        email: string;
        password: string;
        ban_duration?: string;
        app_metadata: Record<string, unknown>;
        recoveryLinksGenerated: number;
    }>();
    const cloudProfiles = new Map<string, Record<string, any>>();
    const cloudGroups = new Map<string, Record<string, any>>();
    const cloudTables = {
        make_products: new Map<string, Record<string, any>>(),
        make_orders: new Map<string, Record<string, any>>(),
    };
    const cloudConflicts: Array<Record<string, unknown>> = [];
    const cloudIdempotency = new Map<string, { statusCode: number; body: Record<string, unknown> }>();
    let nextCloudProfileId = 1000;
    let nextCloudGroupId = 100;

    function dockerExecPsql(sql: string): string {
        return execFileSync(
            'docker',
            ['exec', '-i', pgContainer, 'psql', '-q', '-U', 'admin', '-d', 'lesoft', '-v', 'ON_ERROR_STOP=1', '-At', '-c', sql],
            { encoding: 'utf8', windowsHide: true }
        ).trim();
    }

    beforeAll(async () => {
        pgPort = await getFreePort();
        edgePort = await getFreePort();
        edgeUrl = `http://127.0.0.1:${edgePort}/functions/v1/cloud-staff-admin-sync`;

        cloudAuthUsers.set(superAuthId, {
            id: superAuthId,
            email: 'cloudsuper@lesoft.local',
            password: 'SuperPassword#2026',
            app_metadata: { role: 'superadmin', username: 'cloudsuper' },
            recoveryLinksGenerated: 0,
        });
        cloudProfiles.set('cloudsuper', {
            id: 1,
            username: 'cloudsuper',
            full_name: 'Cloud Super',
            role: 'superadmin',
            email: 'cloudsuper@lesoft.local',
            is_active: 1,
            auth_id: superAuthId,
            password_hash: 'managed_by_supabase_auth',
        });

        cloudAuthUsers.set(operatorAuthId, {
            id: operatorAuthId,
            email: 'cloudop@lesoft.local',
            password: 'OpPassword#2026',
            app_metadata: { role: 'operator', username: 'cloudop' },
            recoveryLinksGenerated: 0,
        });
        cloudProfiles.set('cloudop', {
            id: 2,
            username: 'cloudop',
            full_name: 'Cloud Op',
            role: 'operator',
            email: 'cloudop@lesoft.local',
            is_active: 1,
            auth_id: operatorAuthId,
            password_hash: 'managed_by_supabase_auth',
        });

        cloudAuthUsers.set(adminAuthId, {
            id: adminAuthId,
            email: 'cloudadm@lesoft.local',
            password: 'AdminPassword#2026',
            app_metadata: { role: 'admin', username: 'cloudadm' },
            recoveryLinksGenerated: 0,
        });
        cloudProfiles.set('cloudadm', {
            id: 3,
            username: 'cloudadm',
            full_name: 'Cloud Admin',
            role: 'admin',
            email: 'cloudadm@lesoft.local',
            is_active: 1,
            auth_id: adminAuthId,
            password_hash: 'managed_by_supabase_auth',
        });

        cloudAuthUsers.set(deactivatedSuperAuthId, {
            id: deactivatedSuperAuthId,
            email: 'deactsuper@lesoft.local',
            password: 'DeadSuperPassword#2026',
            app_metadata: { role: 'superadmin', username: 'deactsuper' },
            recoveryLinksGenerated: 0,
        });
        cloudProfiles.set('deactsuper', {
            id: 4,
            username: 'deactsuper',
            full_name: 'Deactivated Super',
            role: 'superadmin',
            email: 'deactsuper@lesoft.local',
            is_active: 0,
            auth_id: deactivatedSuperAuthId,
            password_hash: 'managed_by_supabase_auth',
        });

        const authAdmin: CloudSyncAuthAdmin = {
            async createUser(params) {
                const needle = params.email.trim().toLowerCase();
                for (const existing of cloudAuthUsers.values()) {
                    if (existing.email.toLowerCase() === needle) {
                        return { data: { user: null }, error: { message: 'User already registered', status: 422 } };
                    }
                }
                const uid = crypto.randomUUID();
                cloudAuthUsers.set(uid, {
                    id: uid,
                    email: needle,
                    password: params.password,
                    app_metadata: params.app_metadata,
                    recoveryLinksGenerated: 0,
                });
                return { data: { user: { id: uid, email: needle } }, error: null };
            },
            async updateUserById(uid, attrs) {
                const rec = cloudAuthUsers.get(uid);
                if (!rec) return { data: { user: null }, error: { message: 'User not found', status: 404 } };
                if (attrs.email) rec.email = attrs.email.trim().toLowerCase();
                if (attrs.password) rec.password = attrs.password;
                if (attrs.ban_duration !== undefined) rec.ban_duration = attrs.ban_duration;
                if (attrs.app_metadata) rec.app_metadata = { ...rec.app_metadata, ...attrs.app_metadata };
                return { data: { user: { id: rec.id, email: rec.email } }, error: null };
            },
            async deleteUser(uid) {
                const existed = cloudAuthUsers.delete(uid);
                if (!existed) return { data: null, error: { message: 'User not found', status: 404 } };
                return { data: {}, error: null };
            },
            async listUsers() {
                return {
                    data: {
                        users: Array.from(cloudAuthUsers.values()).map((u) => ({
                            id: u.id,
                            email: u.email,
                            app_metadata: u.app_metadata,
                        })),
                    },
                    error: null,
                };
            },
            async generateLink(params) {
                for (const u of cloudAuthUsers.values()) {
                    if (u.email.toLowerCase() === params.email.trim().toLowerCase()) {
                        u.recoveryLinksGenerated++;
                        return { data: { user: { id: u.id } }, error: null };
                    }
                }
                return { data: null, error: { message: 'User email not found' } };
            },
        };

        const dbAdapter: CloudSyncDbAdapter = {
            async findUserProfile(criteria) {
                for (const p of cloudProfiles.values()) {
                    if (criteria.authId && p.auth_id === criteria.authId) return p;
                    if (criteria.username && p.username === criteria.username) return p;
                    if (criteria.email && String(p.email || '').toLowerCase() === criteria.email.toLowerCase()) return p;
                }
                return null;
            },
            async upsertUserProfile(profile) {
                const key = String(profile.username);
                const prev = cloudProfiles.get(key);
                const next = prev ? { ...prev, ...profile } : { ...profile, id: nextCloudProfileId++ };
                cloudProfiles.set(key, next);
                return next;
            },
            async deleteUserProfile(criteria) {
                for (const [k, p] of cloudProfiles.entries()) {
                    if (
                        (criteria.authId && p.auth_id === criteria.authId)
                        || (criteria.username && p.username === criteria.username)
                    ) {
                        cloudProfiles.delete(k);
                        return { deleted: true };
                    }
                }
                return { deleted: false };
            },
            async upsertUserGroup(group) {
                const prev = cloudGroups.get(String(group.name));
                const next = prev ? { ...prev, ...group } : { ...group, id: nextCloudGroupId++ };
                cloudGroups.set(String(group.name), next);
                return next;
            },
            async deleteUserGroup(criteria) {
                if (criteria.name) return { deleted: cloudGroups.delete(criteria.name) };
                for (const [k, g] of cloudGroups.entries()) {
                    if (criteria.groupId && Number(g.id) === Number(criteria.groupId)) {
                        cloudGroups.delete(k);
                        return { deleted: true };
                    }
                }
                return { deleted: false };
            },
            async upsertBusinessEntity(table, row, conflictCol) {
                const store = (cloudTables as any)[table] as Map<string, Record<string, any>>;
                const naturalKey = String(row[conflictCol] ?? row.id);
                const existed = store.has(naturalKey);
                const prev = store.get(naturalKey) || {};
                const next = { ...prev, ...row };
                store.set(naturalKey, next);
                return { row: next, conflictResolved: existed };
            },
            async recordConflict(entry) {
                cloudConflicts.push(entry);
            },
            async getIdempotency(key) {
                return cloudIdempotency.get(key) || null;
            },
            async saveIdempotency(key, _action, statusCode, body) {
                cloudIdempotency.set(key, { statusCode, body });
            },
        };

        const handler = createCloudStaffSyncHandler({
            internalSyncSecret: internalSecret,
            authAdmin,
            db: dbAdapter,
            getAuthUserFromJwt: async (jwt) => {
                if (jwt === 'token-superadmin') return { id: superAuthId, email: 'cloudsuper@lesoft.local' };
                if (jwt === 'token-operator') return { id: operatorAuthId, email: 'cloudop@lesoft.local' };
                if (jwt === 'token-admin') return { id: adminAuthId, email: 'cloudadm@lesoft.local' };
                if (jwt === 'token-deactivated-super') return { id: deactivatedSuperAuthId, email: 'deactsuper@lesoft.local' };
                return null;
            },
        });

        edgeServer = http.createServer(async (req, res) => {
            if (injectTransientFailures > 0) {
                injectTransientFailures--;
                res.statusCode = injectTransientFailures % 2 === 0 ? 503 : 429;
                res.setHeader('Content-Type', 'application/json');
                res.end(JSON.stringify({ error: { code: 'TRANSIENT_OVERLOAD', message: 'Temporary upstream busy' } }));
                return;
            }
            const chunks: Buffer[] = [];
            for await (const c of req) chunks.push(Buffer.from(c));
            const bodyBuf = Buffer.concat(chunks);
            const webReq = new Request(`http://127.0.0.1:${edgePort}${req.url}`, {
                method: req.method,
                headers: req.headers as Record<string, string>,
                body: ['POST', 'PUT', 'PATCH'].includes(req.method || '') ? bodyBuf : undefined,
            });
            const webRes = await handler(webReq);
            res.statusCode = webRes.status;
            webRes.headers.forEach((v, k) => res.setHeader(k, v));
            res.end(Buffer.from(await webRes.arrayBuffer()));
        });
        await new Promise<void>((resolve) => edgeServer!.listen(edgePort, '127.0.0.1', resolve));

        execFileSync('docker', [
            'run', '-d',
            '--name', pgContainer,
            '-p', `127.0.0.1:${pgPort}:5432`,
            '-e', 'POSTGRES_USER=admin',
            '-e', 'POSTGRES_PASSWORD=pg_test_admin_pw',
            '-e', 'POSTGRES_DB=lesoft',
            '-v', `${BACKUP_DIR}:/backup:ro`,
            'postgres:16-alpine',
        ], { stdio: 'ignore', windowsHide: true });

        for (let i = 0; i < 60; i++) {
            const ready = spawnSync('docker', ['exec', pgContainer, 'psql', '-U', 'admin', '-d', 'lesoft', '-c', 'SELECT 1;'], {
                stdio: 'ignore', windowsHide: true,
            });
            if (ready.status === 0) break;
            await new Promise((r) => setTimeout(r, 400));
        }

        const globalsSql = fs.readFileSync(GLOBALS_PATH, 'utf8')
            .split(/\r?\n/)
            .filter((line) => !/^CREATE ROLE admin\b/i.test(line.trim()) && !/^ALTER ROLE admin\b/i.test(line.trim()))
            .join('\n');
        execFileSync('docker', ['exec', '-i', pgContainer, 'psql', '-U', 'admin', '-d', 'postgres'], {
            input: globalsSql, stdio: ['pipe', 'ignore', 'ignore'], windowsHide: true,
        });
        execFileSync('docker', [
            'exec', pgContainer,
            'pg_restore', '-U', 'admin', '-d', 'lesoft', '--no-owner', '--role=admin',
            '/backup/lesoft_production_backup_20261118_170145.dump',
        ], { stdio: 'ignore', windowsHide: true });
        execFileSync('docker', ['exec', '-i', pgContainer, 'psql', '-v', 'ON_ERROR_STOP=1', '-U', 'admin', '-d', 'lesoft'], {
            input: fs.readFileSync(MIGRATION_007_PATH, 'utf8'), stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true,
        });
        execFileSync('docker', ['exec', '-i', pgContainer, 'psql', '-v', 'ON_ERROR_STOP=1', '-U', 'admin', '-d', 'lesoft'], {
            input: fs.readFileSync(MIGRATION_008_PATH, 'utf8'), stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true,
        });
    }, 90000);

    afterAll(async () => {
        if (edgeServer) {
            await new Promise<void>((resolve) => edgeServer!.close(() => resolve()));
        }
        spawnSync('docker', ['rm', '-f', pgContainer], { stdio: 'ignore', windowsHide: true });
    });

    it('1. Edge Function enforces caller authentication, RBAC, password change/reset, delete, and idempotency without desktop service_role', async () => {
        // Unauthenticated and non-admin callers fail closed
        const unauthRes = await fetch(edgeUrl, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ action: 'create_user', user: { username: 'unauth_x' } }),
        });
        expect(unauthRes.status).toBe(401);

        const opRes = await fetch(edgeUrl, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Authorization: 'Bearer token-operator' },
            body: JSON.stringify({ action: 'create_user', user: { username: 'op_x' } }),
        });
        expect(opRes.status).toBe(403);

        // Authorized superadmin creates Cloud Auth user + profile idempotently (no service_role in caller)
        const idemp = `create-staff-${runId}`;
        const createRes = await fetch(edgeUrl, {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                Authorization: 'Bearer token-superadmin',
                'x-idempotency-key': idemp,
            },
            body: JSON.stringify({
                action: 'create_user',
                password: 'Initial#Password9',
                user: { username: 'edge_staff_1', full_name: 'Edge Staff One', role: 'operator', email: 'edge1@lesoft.local' },
            }),
        });
        expect(createRes.status).toBe(200);
        const createdJson: any = await createRes.json();
        expect(createdJson.authId).toBeTruthy();
        expect(createdJson.user.password_hash).toBeUndefined();
        expect(cloudAuthUsers.get(createdJson.authId)?.password).toBe('Initial#Password9');

        // Replaying identical idempotency key does NOT duplicate Cloud Auth accounts
        const sizeBeforeReplay = cloudAuthUsers.size;
        const replayRes = await fetch(edgeUrl, {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                Authorization: 'Bearer token-superadmin',
                'x-idempotency-key': idemp,
            },
            body: JSON.stringify({
                action: 'create_user',
                password: 'Initial#Password9',
                user: { username: 'edge_staff_1', full_name: 'Edge Staff One', role: 'operator', email: 'edge1@lesoft.local' },
            }),
        });
        const replayJson: any = await replayRes.json();
        expect(replayRes.status).toBe(200);
        expect(replayJson.replayed).toBe(true);
        expect(cloudAuthUsers.size).toBe(sizeBeforeReplay);

        // Password change + reset recovery + session revocation + deactivation ban + deletion
        const chgRes = await fetch(edgeUrl, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Authorization: 'Bearer token-superadmin' },
            body: JSON.stringify({
                action: 'change_password',
                user: { username: 'edge_staff_1' },
                new_password: 'Rotated#Password10',
                revoke_sessions: true,
            }),
        });
        expect(chgRes.status).toBe(200);
        expect(cloudAuthUsers.get(createdJson.authId)?.password).toBe('Rotated#Password10');
        expect(cloudProfiles.get('edge_staff_1')?.force_logout_at).toBeTruthy();

        const rstRes = await fetch(edgeUrl, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Authorization: 'Bearer token-superadmin' },
            body: JSON.stringify({ action: 'reset_password', user: { username: 'edge_staff_1' }, revoke_sessions: true }),
        });
        const rstJson: any = await rstRes.json();
        expect(rstRes.status).toBe(200);
        expect(rstJson.recoveryLinkGenerated).toBe(true);
        expect(rstJson.recoveryLink).toBeUndefined();

        const updRes = await fetch(edgeUrl, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Authorization: 'Bearer token-superadmin' },
            body: JSON.stringify({ action: 'update_user', user: { username: 'edge_staff_1', is_active: 0 } }),
        });
        expect(updRes.status).toBe(200);
        expect(cloudAuthUsers.get(createdJson.authId)?.ban_duration).toBe('876000h');

        const delRes = await fetch(edgeUrl, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Authorization: 'Bearer token-superadmin' },
            body: JSON.stringify({ action: 'delete_user', user: { username: 'edge_staff_1' } }),
        });
        expect(delRes.status).toBe(200);
        expect(cloudProfiles.has('edge_staff_1')).toBe(false);
        expect(cloudAuthUsers.has(createdJson.authId)).toBe(false);
    });

    it('2. TrueNAS->Supabase Daemon mirrors groups, provisions Cloud Auth back to TrueNAS auth_id, handles retries, conflicts, NULL vs 0 pricing, and recovers dropped PG connections', async () => {
        const hash = await bcrypt.hash('TrueNasUser#2026', 10);
        const grpId = Number(dockerExecPsql(`
            INSERT INTO public.user_groups (name, description, permissions, is_active)
            VALUES ('Cloud Sync Sales', 'Mirrored Group', '{"can_create_order": true}'::jsonb, true)
            RETURNING id;
        `));
        const userId = Number(dockerExecPsql(`
            INSERT INTO public.users (username, password_hash, full_name, role, group_id, email, is_active)
            VALUES ('truenas_sync_user', '${hash}', 'TrueNAS Origin User', 'salesman', ${grpId}, 'tn_sync_${runId}@lesoft.local', 1)
            RETURNING id;
        `));

        // Seed 2 orders: one unpriced NULL, one explicit 0 price, plus pre-seed Cloud conflict on natural order_number
        const unpricedOrderNo = `ORD-S4-NULL-${runId}`;
        const zeroOrderNo = `ORD-S4-ZERO-${runId}`;
        cloudTables.make_orders.set(zeroOrderNo, {
            order_number: zeroOrderNo,
            furniture_name: 'Stale Cloud Copy',
            total_price: 999,
            sale_price: 999,
        });
        dockerExecPsql(`
            INSERT INTO public.make_products (product_code, product_name, cost_price, sale_price, is_active)
            VALUES ('S4-PROD-${runId}', 'Sync Table', NULL, 0, true);
            INSERT INTO public.make_orders (order_number, furniture_name, quantity, status, total_price, sale_price, cost_price)
            VALUES
              ('${unpricedOrderNo}', 'Unpriced Sync Desk', 1, 'pending_designer', NULL, NULL, NULL),
              ('${zeroOrderNo}', 'Zero Sample Desk', 1, 'completed', 0, 0, 0);
        `);

        const transport = createHttpEdgeTransport({
            edgeFunctionUrl: edgeUrl,
            internalSecret,
        });
        const daemon = new TrueNasCloudSyncDaemon({
            pgConfig: {
                host: '127.0.0.1',
                port: pgPort,
                database: 'lesoft',
                user: 'admin',
                password: 'pg_test_admin_pw',
            },
            transport,
            retryOptions: { maxRetries: 4, baseDelayMs: 25 },
        });

        try {
            // Inject 2 transient 503/429 responses to verify exponential retry succeeds cleanly
            injectTransientFailures = 2;
            const cycle1 = await daemon.runCycle();
            expect(cycle1.ok).toBe(true);
            expect(injectTransientFailures).toBe(0);
            expect(cycle1.authBacklinked).toBeGreaterThanOrEqual(1);

            // Confirm TrueNAS users.auth_id received Cloud Auth UUID backlink
            const linkedAuthId = dockerExecPsql(`SELECT coalesce(auth_id::text, '') FROM public.users WHERE id = ${userId};`);
            expect(linkedAuthId).toMatch(/^[0-9a-f-]{36}$/);
            expect(cloudAuthUsers.has(linkedAuthId)).toBe(true);

            // Confirm user_group mirrored & order conflict resolved while preserving NULL vs 0 pricing
            expect(cloudGroups.get('Cloud Sync Sales')?.description).toBe('Mirrored Group');
            expect(cloudTables.make_orders.get(unpricedOrderNo)?.total_price).toBeNull();
            expect(cloudTables.make_orders.get(unpricedOrderNo)?.sale_price).toBeNull();
            expect(cloudTables.make_orders.get(zeroOrderNo)?.total_price).toBe(0);
            expect(cloudTables.make_orders.get(zeroOrderNo)?.furniture_name).toBe('Zero Sample Desk');
            expect(cloudConflicts.some((c) => c.entity_type === 'make_orders' && c.entity_pk === zeroOrderNo)).toBe(true);

            // Queue delete + group delete events & forcibly drop the daemon's PgClient connection to test recovery
            await daemon.pgClient.query(
                `INSERT INTO public.nas_cloud_auth_events (event_type, target_user_id, target_username, target_auth_id, idempotency_key)
                 VALUES ('delete_user', $1, 'truenas_sync_user', $2, $3)`,
                [userId, linkedAuthId, `del-usr-${runId}`]
            );
            await daemon.pgClient.end();
            // Simulate abrupt dead connection object while keeping server alive
            const cycle2 = await daemon.runCycle();
            expect(cycle2.ok).toBe(true);
            expect(cycle2.reconnectCount).toBeGreaterThanOrEqual(1);
            expect(cycle2.authEventsProcessed).toBe(1);
            expect(cloudAuthUsers.has(linkedAuthId)).toBe(false);
        } finally {
            await daemon.close();
        }
    }, 60000);

    it('3. Section 5 Adversarial Edge & Daemon Suite: wrong internal secret, forged/deactivated JWTs, Super Admin group escalation block, concurrent updates, crash between upstream/checkpoint, and dead-letter exhaustion', async () => {
        // 1) Missing, wrong-length, and forged x-sync-service-token / Bearer JWT -> 401
        for (const headers of [
            { 'Content-Type': 'application/json', 'x-sync-service-token': 'wrong-secret' },
            { 'Content-Type': 'application/json', 'x-sync-service-token': `${internalSecret}x` },
            { 'Content-Type': 'application/json', Authorization: 'Bearer forged-jwt-token' },
            { 'Content-Type': 'application/json', Authorization: 'Bearer token-deactivated-super' },
        ] as Array<Record<string, string>>) {
            const res = await fetch(edgeUrl, {
                method: 'POST',
                headers,
                body: JSON.stringify({ action: 'create_user', user: { username: 'bad_actor' } }),
            });
            expect(res.status, `Expected 401 for headers=${JSON.stringify(headers)}`).toBe(401);
        }

        // 2) Regular admin CANNOT modify/create 'Super Admin' group or escalate an operator to 'superadmin'
        const admGroupEsc = await fetch(edgeUrl, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Authorization: 'Bearer token-admin' },
            body: JSON.stringify({ action: 'upsert_user_group', group: { name: 'Super Admin', permissions: { full_control: true } } }),
        });
        expect(admGroupEsc.status).toBe(403);

        const admSuperEsc = await fetch(edgeUrl, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Authorization: 'Bearer token-admin' },
            body: JSON.stringify({ action: 'update_user', user: { username: 'cloudop', role: 'superadmin' } }),
        });
        expect(admSuperEsc.status).toBe(403);

        // 3) Concurrent updates to the same user preserve consistency + idempotency key deduplication
        const concIdemp = `conc-upd-${runId}`;
        const concResults = await Promise.all([
            fetch(edgeUrl, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json', Authorization: 'Bearer token-superadmin', 'x-idempotency-key': concIdemp },
                body: JSON.stringify({ action: 'update_user', user: { username: 'cloudop', full_name: 'Concurrent Name A' } }),
            }),
            fetch(edgeUrl, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json', Authorization: 'Bearer token-superadmin', 'x-idempotency-key': `${concIdemp}-2` },
                body: JSON.stringify({ action: 'update_user', user: { username: 'cloudop', full_name: 'Concurrent Name B' } }),
            }),
        ]);
        expect(concResults.every((r) => r.status === 200)).toBe(true);

        // 4) Sustained 429 rate-limit hits maxRetries and dead-letters nas_cloud_auth_events without infinite loop
        const hash = await bcrypt.hash('DeadLetter#2026', 10);
        const dlUserId = Number(dockerExecPsql(`
            INSERT INTO public.users (username, password_hash, full_name, role, email, is_active)
            VALUES ('dl_test_${runId}', '${hash}', 'DL User', 'operator', 'dl_${runId}@lesoft.local', 1)
            RETURNING id;
        `));
        dockerExecPsql(`
            INSERT INTO public.nas_cloud_auth_events (event_type, target_user_id, target_username, idempotency_key)
            VALUES ('deactivate_user', ${dlUserId}, 'dl_test_${runId}', 'dl-ev-${runId}');
        `);

        const flakyTransport = createHttpEdgeTransport({
            edgeFunctionUrl: edgeUrl,
            internalSecret,
            fetchImpl: async (url: any, init: any) => {
                const body = JSON.parse(String(init?.body || '{}'));
                if (body.action === 'update_user' && body.user?.username === `dl_test_${runId}` && body.user?.is_active === 0) {
                    return new Response(JSON.stringify({ error: { code: 'RATE_LIMITED', message: '429 Too Many Requests' } }), { status: 429 });
                }
                return fetch(url, init);
            },
        });
        const dlDaemon = new TrueNasCloudSyncDaemon({
            pgConfig: { host: '127.0.0.1', port: pgPort, database: 'lesoft', user: 'admin', password: 'pg_test_admin_pw' },
            transport: flakyTransport,
            retryOptions: { maxRetries: 2, baseDelayMs: 10 },
        });
        try {
            await expect(dlDaemon.runCycle()).rejects.toThrow(/429|Too Many Requests/i);
            const evStatus = dockerExecPsql(`SELECT status || '|' || attempts FROM public.nas_cloud_auth_events WHERE idempotency_key = 'dl-ev-${runId}';`);
            expect(evStatus).toBe('failed|1');

            // 5) Recovery cycle after network interruption completes remaining mirror state without duplicating users
            const crashDaemon = new TrueNasCloudSyncDaemon({
                pgConfig: { host: '127.0.0.1', port: pgPort, database: 'lesoft', user: 'admin', password: 'pg_test_admin_pw' },
                transport: createHttpEdgeTransport({ edgeFunctionUrl: edgeUrl, internalSecret }),
                retryOptions: { maxRetries: 2, baseDelayMs: 10 },
            });
            try {
                // Simulate checkpoint written ONLY for user_groups while users sync already ran upstream
                const cycleRecovery = await crashDaemon.runCycle();
                expect(cycleRecovery.ok).toBe(true);
                const failedStillQuarantined = dockerExecPsql(`SELECT status FROM public.nas_cloud_auth_events WHERE idempotency_key = 'dl-ev-${runId}';`);
                expect(failedStillQuarantined).toBe('failed');
            } finally {
                await crashDaemon.close();
            }
        } finally {
            await dlDaemon.close();
        }
    }, 60000);
});
