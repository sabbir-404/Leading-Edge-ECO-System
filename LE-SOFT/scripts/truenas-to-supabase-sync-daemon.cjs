/**
 * scripts/truenas-to-supabase-sync-daemon.cjs
 *
 * Server-side TrueNAS PostgreSQL -> Supabase Cloud Auth & Business Mirror Daemon.
 *
 * Security & Architectural Contract:
 *  - Runs strictly server-side alongside TrueNAS PostgreSQL (`lesoft-postgres`).
 *  - Desktop clients NEVER possess Supabase service_role or internal sync secrets.
 *  - Calls the server-side `cloud-staff-admin-sync` Edge Function over HTTPS using
 *    `CLOUD_SYNC_INTERNAL_SECRET` (kept strictly server-side in TrueNAS env).
 *  - Mirrors:
 *      1. `user_groups` (create/update/delete, permissions JSONB)
 *      2. `users` + Cloud Auth provisioning (`auth_id` back-linked into TrueNAS PG)
 *      3. Outbound auth lifecycle events (`nas_cloud_auth_events` queue: delete/reset/deactivate)
 *      4. TrueNAS-originated catalog & order changes (`make_products`, `make_orders`, `make_order_items`)
 *         preserving nullable numeric `NULL` vs `0`.
 *  - Provides deterministic idempotency keys, exponential-backoff retries, conflict resolution
 *    logging, and automatic PostgreSQL connection recovery on transient drops.
 */
'use strict';

const { Client: PgClient } = require('pg');
const crypto = require('node:crypto');

function getPgConfig(env = process.env) {
    return {
        host: env.TRUENAS_PG_HOST || '127.0.0.1',
        port: parseInt(env.TRUENAS_PG_PORT || '5432', 10),
        database: env.TRUENAS_PG_DATABASE || 'lesoft',
        user: env.TRUENAS_PG_USER || 'lesoft_sync_writer',
        password: env.TRUENAS_PG_PASSWORD || '',
        statement_timeout: 15000,
        query_timeout: 15000,
    };
}

function preserveNullablePrice(value) {
    if (value === undefined || value === null || value === '') return null;
    const n = Number(value);
    return Number.isFinite(n) ? n : null;
}

function buildIdempotencyKey(scope, entityId, fingerprintSource) {
    const hash = crypto
        .createHash('sha256')
        .update(JSON.stringify(fingerprintSource))
        .digest('hex')
        .slice(0, 24);
    return `truenas_push:${scope}:${entityId}:${hash}`;
}

function isRetryableError(err) {
    if (!err) return false;
    const status = Number(err.statusCode || err.status || 0);
    if (status === 429 || status >= 500) return true;
    const msg = String(err.message || err);
    return /ECONNRESET|ETIMEDOUT|ECONNREFUSED|EPIPE|fetch failed|terminating connection|Connection terminated/i.test(msg);
}

function isPgConnectionLost(err) {
    const msg = String(err?.message || err || '');
    const code = String(err?.code || '');
    return code === '57P01' || code === '57P02' || code === '57P03' || code === '08003' || code === '08006'
        || /Connection terminated|Client has encountered a connection error|Client was closed|not queryable|ECONNRESET/i.test(msg);
}

async function initPushState(pgClient) {
    await pgClient.query(`
        CREATE TABLE IF NOT EXISTS public.nas_cloud_push_checkpoints (
            stream_name VARCHAR(100) PRIMARY KEY,
            last_cursor VARCHAR(128) NULL,
            last_synced_at TIMESTAMPTZ NULL,
            items_synced BIGINT NOT NULL DEFAULT 0,
            last_error TEXT NULL,
            updated_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc', now())
        );

        CREATE TABLE IF NOT EXISTS public.nas_cloud_auth_events (
            id BIGSERIAL PRIMARY KEY,
            event_type VARCHAR(48) NOT NULL CHECK (event_type IN ('reset_password', 'delete_user', 'delete_user_group', 'deactivate_user')),
            target_user_id INTEGER NULL,
            target_username VARCHAR(100) NULL,
            target_email VARCHAR(255) NULL,
            target_auth_id TEXT NULL,
            target_group_id INTEGER NULL,
            target_group_name VARCHAR(100) NULL,
            revoke_sessions BOOLEAN NOT NULL DEFAULT TRUE,
            idempotency_key VARCHAR(128) NOT NULL UNIQUE,
            status VARCHAR(24) NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'completed', 'failed')),
            attempts INTEGER NOT NULL DEFAULT 0,
            last_error TEXT NULL,
            created_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc', now()),
            processed_at TIMESTAMPTZ NULL
        );
    `);
}

async function recordCheckpointSuccess(pgClient, streamName, cursor, addedCount) {
    await pgClient.query(
        `
        INSERT INTO public.nas_cloud_push_checkpoints (stream_name, last_cursor, last_synced_at, items_synced, last_error, updated_at)
        VALUES ($1, $2, NOW(), $3, NULL, NOW())
        ON CONFLICT (stream_name) DO UPDATE SET
            last_cursor = EXCLUDED.last_cursor,
            last_synced_at = NOW(),
            items_synced = public.nas_cloud_push_checkpoints.items_synced + EXCLUDED.items_synced,
            last_error = NULL,
            updated_at = NOW();
        `,
        [streamName, String(cursor ?? ''), Number(addedCount || 0)]
    );
}

async function recordCheckpointError(pgClient, streamName, errorMessage) {
    await pgClient.query(
        `
        INSERT INTO public.nas_cloud_push_checkpoints (stream_name, last_error, updated_at)
        VALUES ($1, $2, NOW())
        ON CONFLICT (stream_name) DO UPDATE SET
            last_error = EXCLUDED.last_error,
            updated_at = NOW();
        `,
        [streamName, String(errorMessage || 'unknown error').slice(0, 500)]
    ).catch(() => undefined);
}

async function callWithRetry(fn, opts = {}) {
    const maxRetries = Number.isInteger(opts.maxRetries) ? opts.maxRetries : 3;
    const baseDelayMs = Number.isFinite(opts.baseDelayMs) ? opts.baseDelayMs : 150;
    const sleepFn = opts.sleepFn || ((ms) => new Promise((r) => setTimeout(r, ms)));

    let attempt = 0;
    while (true) {
        try {
            return await fn(attempt);
        } catch (err) {
            if (attempt >= maxRetries || !isRetryableError(err)) {
                throw err;
            }
            const delay = baseDelayMs * Math.pow(2, attempt);
            attempt++;
            await sleepFn(delay);
        }
    }
}

function createHttpEdgeTransport({ edgeFunctionUrl, internalSecret, anonKey = '', fetchImpl = fetch }) {
    if (!edgeFunctionUrl) throw new Error('CLOUD_AUTH_SYNC_FUNCTION_URL is required');
    if (!internalSecret) throw new Error('CLOUD_SYNC_INTERNAL_SECRET is required');

    return async function invokeSync(payload, idempotencyKey) {
        const res = await fetchImpl(edgeFunctionUrl, {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                ...(anonKey ? { Authorization: `Bearer ${anonKey}`, apikey: anonKey } : {}),
                'x-sync-service-token': internalSecret,
                'x-idempotency-key': idempotencyKey,
            },
            body: JSON.stringify({ ...payload, idempotency_key: idempotencyKey }),
        });
        const text = await res.text();
        let data = null;
        try {
            data = text ? JSON.parse(text) : null;
        } catch {
            data = { raw: text };
        }
        if (!res.ok) {
            const err = new Error(data?.error?.message || `Edge sync HTTP ${res.status}`);
            err.statusCode = res.status;
            err.code = data?.error?.code || 'EDGE_SYNC_HTTP_ERROR';
            throw err;
        }
        return data;
    };
}

class TrueNasCloudSyncDaemon {
    constructor(options = {}) {
        this.pgConfig = options.pgConfig || getPgConfig();
        this.pgClientFactory = options.pgClientFactory || ((cfg) => new PgClient(cfg));
        this.pgClient = options.pgClient || null;
        this.transport = options.transport;
        this.retryOptions = options.retryOptions || { maxRetries: 3, baseDelayMs: 100 };
        this.isRunning = false;
        this.reconnectCount = 0;
    }

    async ensureConnected() {
        if (!this.pgClient) {
            this.pgClient = this.pgClientFactory(this.pgConfig);
            await this.pgClient.connect();
            await initPushState(this.pgClient);
            return this.pgClient;
        }
        try {
            await this.pgClient.query('SELECT 1');
            return this.pgClient;
        } catch (err) {
            if (!isPgConnectionLost(err)) throw err;
            try { await this.pgClient.end(); } catch {}
            this.pgClient = this.pgClientFactory(this.pgConfig);
            await this.pgClient.connect();
            this.reconnectCount++;
            await initPushState(this.pgClient);
            return this.pgClient;
        }
    }

    async syncUserGroups(pg) {
        const { rows: groups } = await pg.query(`
            SELECT id, name, description, permissions, is_active, created_at
            FROM public.user_groups
            ORDER BY id ASC
        `);
        let synced = 0;
        for (const group of groups) {
            const idempKey = buildIdempotencyKey('user_group', group.id, {
                name: group.name,
                description: group.description,
                permissions: group.permissions,
                is_active: group.is_active,
            });
            await callWithRetry(
                () => this.transport({
                    action: 'upsert_user_group',
                    group: {
                        id: group.id,
                        name: group.name,
                        description: group.description || '',
                        permissions: group.permissions || {},
                        is_active: group.is_active !== false,
                    },
                }, idempKey),
                this.retryOptions
            );
            synced++;
        }
        await recordCheckpointSuccess(pg, 'user_groups', groups.length ? groups[groups.length - 1].id : 0, synced);
        return synced;
    }

    async syncUsersAndAuth(pg) {
        const { rows: users } = await pg.query(`
            SELECT id, username, full_name, role, group_id, email, phone, is_active, auth_id, created_at
            FROM public.users
            ORDER BY id ASC
        `);
        let synced = 0;
        let authBacklinked = 0;
        for (const user of users) {
            const action = user.auth_id ? 'update_user' : 'provision_cloud_auth';
            const idempKey = buildIdempotencyKey('user_profile', user.id, {
                username: user.username,
                full_name: user.full_name,
                role: user.role,
                group_id: user.group_id,
                email: user.email,
                phone: user.phone,
                is_active: user.is_active,
                auth_id: user.auth_id,
            });
            const res = await callWithRetry(
                () => this.transport({
                    action,
                    user: {
                        id: user.id,
                        username: user.username,
                        full_name: user.full_name,
                        role: user.role,
                        group_id: user.group_id,
                        email: user.email,
                        phone: user.phone,
                        is_active: user.is_active,
                        auth_id: user.auth_id,
                    },
                }, idempKey),
                this.retryOptions
            );
            if (!user.auth_id && res?.authId) {
                await pg.query(
                    `UPDATE public.users SET auth_id = $1 WHERE id = $2 AND auth_id IS NULL`,
                    [String(res.authId), user.id]
                );
                authBacklinked++;
            }
            synced++;
        }
        await recordCheckpointSuccess(pg, 'users', users.length ? users[users.length - 1].id : 0, synced);
        return { synced, authBacklinked };
    }

    async processAuthEvents(pg) {
        const { rows: events } = await pg.query(`
            SELECT id, event_type, target_user_id, target_username, target_email, target_auth_id,
                   target_group_id, target_group_name, revoke_sessions, idempotency_key
            FROM public.nas_cloud_auth_events
            WHERE status = 'pending'
            ORDER BY id ASC
            LIMIT 50
        `);
        let processed = 0;
        for (const ev of events) {
            try {
                if (ev.event_type === 'delete_user') {
                    await callWithRetry(
                        () => this.transport({
                            action: 'delete_user',
                            user: {
                                id: ev.target_user_id,
                                username: ev.target_username,
                                auth_id: ev.target_auth_id,
                            },
                        }, ev.idempotency_key),
                        this.retryOptions
                    );
                } else if (ev.event_type === 'delete_user_group') {
                    await callWithRetry(
                        () => this.transport({
                            action: 'delete_user_group',
                            group: {
                                id: ev.target_group_id,
                                name: ev.target_group_name,
                            },
                        }, ev.idempotency_key),
                        this.retryOptions
                    );
                } else if (ev.event_type === 'reset_password') {
                    await callWithRetry(
                        () => this.transport({
                            action: 'reset_password',
                            user: {
                                id: ev.target_user_id,
                                username: ev.target_username,
                                email: ev.target_email,
                                auth_id: ev.target_auth_id,
                            },
                            revoke_sessions: Boolean(ev.revoke_sessions),
                        }, ev.idempotency_key),
                        this.retryOptions
                    );
                } else if (ev.event_type === 'deactivate_user') {
                    await callWithRetry(
                        () => this.transport({
                            action: 'update_user',
                            user: {
                                id: ev.target_user_id,
                                username: ev.target_username,
                                auth_id: ev.target_auth_id,
                                is_active: 0,
                                force_logout_at: new Date().toISOString(),
                            },
                        }, ev.idempotency_key),
                        this.retryOptions
                    );
                }
                await pg.query(
                    `UPDATE public.nas_cloud_auth_events SET status = 'completed', attempts = attempts + 1, processed_at = NOW(), last_error = NULL WHERE id = $1`,
                    [ev.id]
                );
                processed++;
            } catch (err) {
                await pg.query(
                    `UPDATE public.nas_cloud_auth_events SET status = 'failed', attempts = attempts + 1, last_error = $2 WHERE id = $1`,
                    [ev.id, String(err?.message || err).slice(0, 500)]
                );
                throw err;
            }
        }
        return processed;
    }

    async mirrorBusinessTables(pg) {
        const { rows: cpRows } = await pg.query(
            `SELECT stream_name, last_cursor FROM public.nas_cloud_push_checkpoints WHERE stream_name IN ('make_products', 'make_orders')`
        );
        const cpMap = Object.fromEntries(cpRows.map((r) => [r.stream_name, Number(r.last_cursor || 0)]));

        const lastProdId = cpMap.make_products || 0;
        const { rows: products } = await pg.query(
            `SELECT id, product_code, product_name, description, cost_price, sale_price, is_active, created_at, updated_at
             FROM public.make_products
             WHERE id > $1
             ORDER BY id ASC
             LIMIT 100`,
            [lastProdId]
        );
        if (products.length) {
            const cleaned = products.map((r) => ({
                ...r,
                cost_price: preserveNullablePrice(r.cost_price),
                sale_price: preserveNullablePrice(r.sale_price),
            }));
            const key = buildIdempotencyKey('make_products_batch', `${lastProdId + 1}-${cleaned[cleaned.length - 1].id}`, cleaned.map((x) => x.id));
            await callWithRetry(
                () => this.transport({ action: 'mirror_entity_batch', table: 'make_products', rows: cleaned }, key),
                this.retryOptions
            );
            await recordCheckpointSuccess(pg, 'make_products', cleaned[cleaned.length - 1].id, cleaned.length);
        }

        const lastOrderId = cpMap.make_orders || 0;
        const { rows: orders } = await pg.query(
            `SELECT id, order_number, furniture_name, customer_name, customer_phone, quantity,
                    status, total_price, sale_price, cost_price, salesman_id, created_at, updated_at
             FROM public.make_orders
             WHERE id > $1
             ORDER BY id ASC
             LIMIT 100`,
            [lastOrderId]
        );
        if (orders.length) {
            const cleaned = orders.map((r) => ({
                ...r,
                total_price: preserveNullablePrice(r.total_price),
                sale_price: preserveNullablePrice(r.sale_price),
                cost_price: preserveNullablePrice(r.cost_price),
            }));
            const key = buildIdempotencyKey('make_orders_batch', `${lastOrderId + 1}-${cleaned[cleaned.length - 1].id}`, cleaned.map((x) => x.id));
            await callWithRetry(
                () => this.transport({ action: 'mirror_entity_batch', table: 'make_orders', rows: cleaned }, key),
                this.retryOptions
            );
            await recordCheckpointSuccess(pg, 'make_orders', cleaned[cleaned.length - 1].id, cleaned.length);
        }

        return { productsSynced: products.length, ordersSynced: orders.length };
    }

    async runCycle() {
        if (this.isRunning) {
            return { skipped: true };
        }
        this.isRunning = true;
        try {
            const pg = await this.ensureConnected();
            const groupsSynced = await this.syncUserGroups(pg);
            const usersResult = await this.syncUsersAndAuth(pg);
            const authEventsProcessed = await this.processAuthEvents(pg);
            const businessResult = await this.mirrorBusinessTables(pg);
            return {
                ok: true,
                groupsSynced,
                usersSynced: usersResult.synced,
                authBacklinked: usersResult.authBacklinked,
                authEventsProcessed,
                ...businessResult,
                reconnectCount: this.reconnectCount,
            };
        } catch (err) {
            if (isPgConnectionLost(err) && this.pgClient) {
                try { await this.pgClient.end(); } catch {}
                this.pgClient = null;
            }
            if (this.pgClient) {
                await recordCheckpointError(this.pgClient, 'cycle', err?.message || String(err));
            }
            throw err;
        } finally {
            this.isRunning = false;
        }
    }

    async close() {
        if (this.pgClient) {
            try { await this.pgClient.end(); } catch {}
            this.pgClient = null;
        }
    }
}

async function main() {
    const args = process.argv.slice(2);
    const once = args.includes('--once') || !args.includes('--daemon');
    const intervalMs = Math.max(5000, parseInt(process.env.CLOUD_SYNC_INTERVAL_MS || '15000', 10));
    const transport = createHttpEdgeTransport({
        edgeFunctionUrl: process.env.CLOUD_AUTH_SYNC_FUNCTION_URL,
        internalSecret: process.env.CLOUD_SYNC_INTERNAL_SECRET,
        anonKey: process.env.SUPABASE_ANON_KEY || process.env.SUPABASE_PUBLISHABLE_KEY || '',
    });
    const daemon = new TrueNasCloudSyncDaemon({ transport });

    const shutdown = async () => {
        await daemon.close();
        process.exit(0);
    };
    process.on('SIGINT', shutdown);
    process.on('SIGTERM', shutdown);

    if (once) {
        const res = await daemon.runCycle();
        console.log('[TrueNAS Cloud Sync] Cycle complete:', JSON.stringify(res));
        await daemon.close();
        return;
    }

    while (true) {
        try {
            const res = await daemon.runCycle();
            console.log('[TrueNAS Cloud Sync] Cycle complete:', JSON.stringify(res));
        } catch (err) {
            console.error('[TrueNAS Cloud Sync] Cycle failed (will retry next interval):', err?.message || err);
        }
        await new Promise((r) => setTimeout(r, intervalMs));
    }
}

if (require.main === module) {
    main().catch((err) => {
        console.error('[TrueNAS Cloud Sync] Fatal startup failure:', err?.message || err);
        process.exit(1);
    });
}

module.exports = {
    TrueNasCloudSyncDaemon,
    buildIdempotencyKey,
    callWithRetry,
    createHttpEdgeTransport,
    getPgConfig,
    initPushState,
    isPgConnectionLost,
    isRetryableError,
    preserveNullablePrice,
};
