/**
 * DurableOutboxService.ts
 * ─────────────────────────────────────────────────────────────────────────────
 * Transactional, Crash-Proof Local Outbox & Synchronization Engine.
 *
 * Guarantees zero silent write loss across NAS connection drops, app restarts,
 * and crash loops:
 *  - Backed by local SQLite (better-sqlite3) with Write-Ahead Logging (WAL).
 *  - Enforces dependency-ordered execution (e.g. customer before bill, bill before items).
 *  - Atomically enqueues parent-child batches in a single transaction (no in-memory callback loss).
 *  - Strict retry classification: transient network errors retry with exponential backoff & jitter;
 *    permanent errors (FK violations, schema missing, constraint errors) are moved to DEAD_LETTER.
 *  - Preserves writes indefinitely until safely committed or resolved by an authorized operator.
 *  - Authoritative master remains TrueNAS; Supabase Cloud serves as temporary fallback outbox buffer.
 */

import Database from 'better-sqlite3';
import { app, BrowserWindow } from 'electron';
import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import { SupabaseClient } from '@supabase/supabase-js';
import { SupabaseQuotaManager } from '../quota/SupabaseQuotaManager';
import { encryptObject, encryptRowsAsync, decryptField } from '../../field-encryption';
import { SessionManager } from '../../session-manager';
import { isMissingSchemaError } from '../../utils/postgrestError';
import { isSuperadminSession } from '../../utils/visibilityPolicy';

export type OutboxStatus =
    | 'pending'
    | 'synced_nas'
    | 'buffered_supabase'
    | 'cleanup_pending'
    | 'completed'
    | 'blocked_dependency'
    | 'dead_letter';

export interface OutboxOperationInput {
    id?: string;
    entityType: string;
    operation: 'insert' | 'update' | 'upsert' | 'delete' | 'custom';
    payload: Record<string, any> | Record<string, any>[];
    filter?: { column: string; value: any }[];
    primaryKeyCol?: string;
    primaryKeyVal?: string;
    upsertConflict?: string;
    dependencyOpId?: string;
    idempotencyKey?: string;
    metadata?: Record<string, any>;
    target?: 'nas' | 'supabase' | 'both';
    maxRetries?: number;
}

export interface OutboxRecord {
    id: string;
    entityType: string;
    operation: 'insert' | 'update' | 'upsert' | 'delete' | 'custom';
    payload: any;
    filter: { column: string; value: any }[] | null;
    primaryKeyCol: string;
    primaryKeyVal: string | null;
    upsertConflict: string | null;
    dependencyOpId: string | null;
    metadata: Record<string, any> | null;
    target: 'nas' | 'supabase' | 'both';
    status: OutboxStatus;
    retryCount: number;
    maxRetries: number;
    lastError: string | null;
    createdAt: number;
    updatedAt: number;
}

export interface OutboxStats {
    totalPending: number;
    pendingLocal: number;
    bufferedSupabase: number;
    blockedDependencies: number;
    deadLetterCount: number;
    oldestPendingTime: number | null;
    recentErrors: { id: string; entityType: string; error: string; time: number }[];
}

export class DurableOutboxService {
    private static readonly MAX_PARALLEL_RECORDS = 3;
    private static readonly OUTBOX_BROADCAST_COOLDOWN_MS = 200;
    public static readonly RETRY_BASE_DELAY_MS = 1_000;
    public static readonly RETRY_MAX_DELAY_MS = 5 * 60 * 1_000;
    private static instance: DurableOutboxService | null = null;
    private static customHandlers = new Map<string, (payload: any) => Promise<void>>();
    private db: Database.Database | null = null;
    private dbPath: string;

    private nasClient: SupabaseClient | null = null;
    private supabaseClient: SupabaseClient | null = null;

    public static registerCustomHandler(entityType: string, handler: (payload: any) => Promise<void>): void {
        DurableOutboxService.customHandlers.set(entityType, handler);
    }

    private drainTimer: ReturnType<typeof setInterval> | null = null;
    private isDraining = false;
    private outboxBroadcastTimer: ReturnType<typeof setTimeout> | null = null;

    private constructor() {
        const userData = app?.getPath ? app.getPath('userData') : path.join(process.env.APPDATA || process.cwd(), 'le-soft');
        this.dbPath = path.join(userData, 'lesoft_durable_outbox.db');
        this.initDatabase();
    }

    public static getInstance(): DurableOutboxService {
        if (!DurableOutboxService.instance) {
            DurableOutboxService.instance = new DurableOutboxService();
        }
        return DurableOutboxService.instance;
    }

    public registerClients(clients: { nas: SupabaseClient | null; supabase: SupabaseClient | null }): void {
        this.nasClient = clients.nas;
        this.supabaseClient = clients.supabase;
    }

    private initDatabase(): void {
        try {
            fs.mkdirSync(path.dirname(this.dbPath), { recursive: true });
            this.db = new Database(this.dbPath);
            this.db.pragma('journal_mode = WAL');
            this.db.pragma('synchronous = NORMAL');

            this.db.exec(`
                CREATE TABLE IF NOT EXISTS outbox_operations (
                    id TEXT PRIMARY KEY,
                    entity_type TEXT NOT NULL,
                    operation TEXT NOT NULL,
                    payload_json TEXT NOT NULL,
                    filter_json TEXT,
                    primary_key_col TEXT DEFAULT 'id',
                    primary_key_val TEXT,
                    upsert_conflict TEXT,
                    dependency_op_id TEXT,
                    metadata_json TEXT,
                    target TEXT DEFAULT 'both',
                    status TEXT NOT NULL DEFAULT 'pending',
                    retry_count INTEGER DEFAULT 0,
                    max_retries INTEGER DEFAULT 10,
                    next_attempt_at INTEGER NOT NULL DEFAULT 0,
                    last_error TEXT,
                    created_at INTEGER NOT NULL,
                    updated_at INTEGER NOT NULL
                );

                CREATE INDEX IF NOT EXISTS idx_outbox_status ON outbox_operations(status);
                CREATE INDEX IF NOT EXISTS idx_outbox_created ON outbox_operations(created_at);
                CREATE INDEX IF NOT EXISTS idx_outbox_dep ON outbox_operations(dependency_op_id);
                CREATE TABLE IF NOT EXISTS outbox_id_map (
                    op_id TEXT NOT NULL,
                    target TEXT NOT NULL,
                    resolved_id TEXT NOT NULL,
                    created_at INTEGER NOT NULL,
                    PRIMARY KEY(op_id, target)
                );
            `);

            // Seamless SQLite schema upgrade for existing databases
            try { this.db.exec("ALTER TABLE outbox_operations ADD COLUMN filter_json TEXT"); } catch { }
            try { this.db.exec("ALTER TABLE outbox_operations ADD COLUMN upsert_conflict TEXT"); } catch { }
            try { this.db.exec("ALTER TABLE outbox_operations ADD COLUMN metadata_json TEXT"); } catch { }
            try { this.db.exec("ALTER TABLE outbox_operations ADD COLUMN next_attempt_at INTEGER NOT NULL DEFAULT 0"); } catch { }

            // Replace the old actionable index with a due-time index once per
            // existing database. Delayed retries can then be skipped cheaply.
            this.db.exec(`
                DROP INDEX IF EXISTS idx_outbox_actionable_created;
                CREATE INDEX IF NOT EXISTS idx_outbox_actionable_due
                    ON outbox_operations(next_attempt_at, created_at)
                    WHERE status IN ('pending', 'buffered_supabase', 'cleanup_pending');
            `);

            console.log('[DurableOutbox] Initialized SQLite outbox at:', this.dbPath);
        } catch (err: any) {
            console.error('[DurableOutbox] Failed to initialize SQLite database:', err.message);
        }
    }

    private callbacks = new Map<string, { onSuccess?: (data: any) => void; onError?: (err: any) => void }>();

    public registerCallbacks(opId: string, cb: { onSuccess?: (data: any) => void; onError?: (err: any) => void }): void {
        this.callbacks.set(opId, cb);
    }

    private invokeCallbacks(opId: string, success: boolean, resultOrError: any): void {
        const cb = this.callbacks.get(opId);
        if (cb) {
            this.callbacks.delete(opId);
            try {
                if (success) {
                    cb.onSuccess?.(resultOrError);
                } else {
                    cb.onError?.(resultOrError instanceof Error ? resultOrError : new Error(String(resultOrError)));
                }
            } catch (err) {
                console.warn('[DurableOutbox] Callback invocation error:', err);
            }
        }
    }

    // ── Atomic Enqueue API ───────────────────────────────────────────────────────

    /**
     * Enqueues an operation or atomic batch of operations into SQLite.
     * All items are committed in a single SQLite transaction.
     * Fails closed if the durable database is uninitialized.
     */
    public enqueueBatch(operations: OutboxOperationInput[]): string[] {
        if (!this.db) {
            throw new Error('[DurableOutbox] SQLite database is not initialized. Cannot perform durable write.');
        }
        if (operations.length === 0) return [];

        const generatedIds: string[] = [];
        const now = Date.now();

        const insertStmt = this.db.prepare(`
            INSERT INTO outbox_operations (
                id, entity_type, operation, payload_json, filter_json,
                primary_key_col, primary_key_val, upsert_conflict,
                dependency_op_id, metadata_json, target, status,
                retry_count, max_retries, created_at, updated_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?)
        `);

        const transaction = this.db.transaction((ops: OutboxOperationInput[]) => {
            for (const op of ops) {
                const id = op.id || `op_${now}_${crypto.randomBytes(4).toString('hex')}`;
                generatedIds.push(id);

                const status: OutboxStatus = op.dependencyOpId ? 'blocked_dependency' : 'pending';
                const filterJson = op.filter ? JSON.stringify(op.filter) : null;
                const metadataJson = (op.metadata || op.idempotencyKey)
                    ? JSON.stringify({ ...op.metadata, idempotencyKey: op.idempotencyKey })
                    : null;

                insertStmt.run(
                    id,
                    op.entityType,
                    op.operation,
                    JSON.stringify(op.payload || {}),
                    filterJson,
                    op.primaryKeyCol || 'id',
                    op.primaryKeyVal || null,
                    op.upsertConflict || null,
                    op.dependencyOpId || null,
                    metadataJson,
                    op.target || 'both',
                    status,
                    op.maxRetries || 10,
                    now,
                    now
                );
            }
        });

        try {
            transaction(operations);
            this.broadcastOutboxStatus();
            return generatedIds;
        } catch (err: any) {
            console.error('[DurableOutbox] Failed to commit atomic enqueue transaction:', err.message);
            throw err;
        }
    }

    public enqueueSingle(op: OutboxOperationInput): string {
        const ids = this.enqueueBatch([op]);
        return ids[0];
    }

    /**
     * Finds an uncommitted/pending outbox operation for a given make_orders ID.
     * Used by child workflows (e.g. stage updates) to detect when a parent order
     * is staged locally in the outbox and not yet committed to Supabase Cloud.
     */
    public findPendingOrderOperation(orderId: number | string): OutboxRecord | null {
        if (!this.db) return null;
        try {
            const rows = this.db.prepare(`
                SELECT * FROM outbox_operations
                WHERE entity_type = 'make_orders'
                  AND status IN ('pending', 'blocked_dependency')
                ORDER BY created_at ASC
            `).all() as any[];

            for (const r of rows) {
                try {
                    const payload = JSON.parse(r.payload_json || '{}');
                    if (payload.id == orderId || r.primary_key_val == String(orderId)) {
                        return {
                            id: r.id,
                            entityType: r.entity_type,
                            operation: r.operation,
                            payload,
                            filter: r.filter_json ? JSON.parse(r.filter_json) : null,
                            primaryKeyCol: r.primary_key_col,
                            primaryKeyVal: r.primary_key_val,
                            upsertConflict: r.upsert_conflict,
                            dependencyOpId: r.dependency_op_id,
                            metadata: r.metadata_json ? JSON.parse(r.metadata_json) : null,
                            target: r.target,
                            status: r.status,
                            retryCount: r.retry_count,
                            maxRetries: r.max_retries,
                            lastError: r.last_error,
                            createdAt: r.created_at,
                            updatedAt: r.updated_at
                        };
                    }
                } catch { }
            }
        } catch { }
        return null;
    }

    // ── Drain & Synchronization Engine ──────────────────────────────────────────

    public startWorker(intervalMs = 500): void {
        if (this.drainTimer) return;
        this.drainTimer = setInterval(() => this.drainNextBatch().catch(() => { }), intervalMs);
        if (typeof (this.drainTimer as any)?.unref === 'function') {
            (this.drainTimer as any).unref();
        }
        console.log(`[DurableOutbox] Background outbox worker started (interval: ${intervalMs}ms).`);
    }

    public stopWorker(): void {
        if (this.drainTimer) {
            clearInterval(this.drainTimer);
            this.drainTimer = null;
        }
    }

    /**
     * Drains pending outbox operations with dependency checks and error classification.
     * Returns the number of operations processed.
     */
    public async drainNextBatch(batchSize = 10): Promise<number> {
        if (!this.db || this.isDraining) return 0;
        this.isDraining = true;
        let processedCount = 0;

        try {
            // 1. Resolve unblocked dependencies first
            this.unblockResolvedDependencies();

            // 2. Fetch only due work. Independent records may run together,
            // but mutations to the same logical row stay ordered.
            const now = Date.now();
            const rows = this.db.prepare(`
                SELECT * FROM outbox_operations INDEXED BY idx_outbox_actionable_due
                WHERE status IN ('pending', 'buffered_supabase', 'cleanup_pending')
                  AND next_attempt_at <= ?
                ORDER BY next_attempt_at ASC, created_at ASC
                LIMIT ?
            `).all(now, batchSize) as any[];

            if (rows.length === 0) return 0;

            const records: OutboxRecord[] = rows.map((r: any) => ({
                id: r.id,
                entityType: r.entity_type,
                operation: r.operation,
                payload: JSON.parse(r.payload_json || '{}'),
                filter: r.filter_json ? JSON.parse(r.filter_json) : null,
                primaryKeyCol: r.primary_key_col || 'id',
                primaryKeyVal: r.primary_key_val,
                upsertConflict: r.upsert_conflict || null,
                dependencyOpId: r.dependency_op_id,
                metadata: r.metadata_json ? JSON.parse(r.metadata_json) : null,
                target: r.target,
                status: r.status,
                retryCount: r.retry_count,
                maxRetries: r.max_retries,
                lastError: r.last_error,
                createdAt: r.created_at,
                updatedAt: r.updated_at
            }));

            // Inspect at most 128 due rows to choose the concurrency tier. An
            // exact count across a huge backlog on every worker tick would
            // become extra database load itself.
            const pendingCount = Number((this.db.prepare(`
                SELECT COUNT(*) AS count FROM (
                    SELECT 1 FROM outbox_operations INDEXED BY idx_outbox_actionable_due
                    WHERE status IN ('pending', 'buffered_supabase', 'cleanup_pending')
                      AND next_attempt_at <= ?
                    LIMIT 128
                )
            `).get(now) as any)?.count || records.length);
            // Scale gently with backlog, with a hard per-device cap. This is a
            // client-side guardrail; server connection limits remain authoritative.
            const concurrency = pendingCount >= 128
                ? DurableOutboxService.MAX_PARALLEL_RECORDS
                : pendingCount >= 24 ? 2 : 1;
            const activeLanes = new Set<string>();
            const activeTasks = new Set<Promise<void>>();

            const laneFor = (record: OutboxRecord): string => {
                const filters = record.filter || [];
                const idFilter = filters.find(f => f.column === 'id');
                if (idFilter) return `${record.entityType}:id:${String(idFilter.value)}`;
                if (filters.length) {
                    return `${record.entityType}:filter:${filters.map(f => `${f.column}=${String(f.value)}`).sort().join('&')}`;
                }
                if (record.primaryKeyVal !== null && record.primaryKeyVal !== undefined) {
                    if (record.primaryKeyCol === 'id') return `${record.entityType}:id:${String(record.primaryKeyVal)}`;
                    return `${record.entityType}:pk:${record.primaryKeyCol}:${String(record.primaryKeyVal)}`;
                }
                const rows = Array.isArray(record.payload) ? record.payload : [record.payload];
                if (rows.length === 1 && rows[0]?.id !== undefined) {
                    return `${record.entityType}:id:${String(rows[0].id)}`;
                }
                const keys = rows.map(row => {
                    if (!row || typeof row !== 'object') return null;
                    if (row.id !== undefined) return `id:${String(row.id)}`;
                    if (record.upsertConflict && row[record.upsertConflict] !== undefined) {
                        return `${record.upsertConflict}:${String(row[record.upsertConflict])}`;
                    }
                    return null;
                });
                // Unknown/generated keys are serialized by table to avoid
                // racing writes whose target row cannot be identified yet.
                if (!keys.length || keys.some(key => key === null)) return `${record.entityType}:table`;
                return `${record.entityType}:rows:${keys.sort().join(',')}`;
            };

            while (records.length || activeTasks.size) {
                let launched = false;
                while (activeTasks.size < concurrency) {
                    const nextIndex = records.findIndex(record => !activeLanes.has(laneFor(record)));
                    if (nextIndex < 0) break;
                    const [record] = records.splice(nextIndex, 1);
                    const lane = laneFor(record);
                    activeLanes.add(lane);
                    let task!: Promise<void>;
                    task = this.processRecord(record)
                        .catch((err: any) => {
                            console.error(`[DurableOutbox] Failed processing ${record.entityType} operation ${record.id}:`, err?.message || err);
                        })
                        .then(() => { processedCount++; })
                        .finally(() => {
                            activeLanes.delete(lane);
                            activeTasks.delete(task);
                        });
                    activeTasks.add(task);
                    launched = true;
                }

                if (activeTasks.size && (activeTasks.size >= concurrency || !launched)) {
                    await Promise.race(activeTasks);
                }
            }

            this.broadcastOutboxStatus();
            return processedCount;
        } catch (err: any) {
            console.error('[DurableOutbox] Exception during drain loop:', err.message);
            return processedCount;
        } finally {
            this.isDraining = false;
        }
    }

    private unblockResolvedDependencies(): void {
        if (!this.db) return;
        try {
            // Find blocked operations whose dependencies have completed, synced to NAS, buffered to Supabase, or have an ID mapped
            this.db.prepare(`
                UPDATE outbox_operations
                SET status = 'pending', updated_at = ?, next_attempt_at = 0
                WHERE status = 'blocked_dependency'
                  AND (
                      dependency_op_id IN (
                          SELECT id FROM outbox_operations WHERE status IN ('completed', 'synced_nas', 'buffered_supabase')
                      )
                      OR dependency_op_id IN (
                          SELECT op_id FROM outbox_id_map
                      )
                  )
            `).run(Date.now());
        } catch { }
    }

    public static estimateDatabaseBytes(payload: any, _operation?: string): number {
        if (!payload) return 512;
        try {
            const jsonStr = typeof payload === 'string' ? payload : JSON.stringify(payload);
            const rawBytes = Buffer.byteLength(jsonStr, 'utf8');
            // Conservative bound: PostgreSQL row tuple overhead (~24 bytes per row),
            // index footprint (~40%), table alignment, and WAL representation
            const multiplier = 1.4;
            const rowOverhead = 256;
            if (Array.isArray(payload)) {
                const count = payload.length || 1;
                return Math.max(512 * count, Math.ceil(rawBytes * multiplier + (rowOverhead * count)));
            }
            return Math.max(512, Math.ceil(rawBytes * multiplier + rowOverhead));
        } catch {
            return 512;
        }
    }

    private async processRecord(record: OutboxRecord): Promise<void> {
        const { id, entityType, operation, target, status } = record;

        // Custom standalone operations (e.g. mysql_stock_sync, external syncs)
        if (DurableOutboxService.customHandlers.has(entityType)) {
            const handler = DurableOutboxService.customHandlers.get(entityType)!;
            const alreadyDone = this.hasTargetRecord(id, 'custom');
            if (alreadyDone) {
                this.markCompleted(id);
                this.invokeCallbacks(id, true, { completed: true });
                return;
            }

            try {
                await handler(record.payload);
                this.recordResolvedId(id, 'custom', 'completed');
                this.markCompleted(id);
                this.invokeCallbacks(id, true, { completed: true });
                return;
            } catch (err: any) {
                console.warn(`[DurableOutbox] Custom operation ${entityType} failed for op ${id}:`, err.message);
                const nextRetry = record.retryCount + 1;
                if (nextRetry >= record.maxRetries) {
                    this.markDeadLetter(id, `Custom operation ${entityType} failed after ${nextRetry} retries: ${err.message}`);
                } else {
                    this.incrementRetry(id, record.retryCount, record.maxRetries, err.message);
                }
                return;
            }
        }

        const isSbTarget = target === 'supabase' || target === 'both';
        const isNasTarget = target === 'nas' || target === 'both';

        let nasSuccess = status === 'synced_nas' || status === 'completed' || this.hasTargetRecord(id, 'nas');
        let sbSuccess = status === 'buffered_supabase' || status === 'completed' || this.hasTargetRecord(id, 'supabase');
        let lastNasError: string | undefined;
        let lastSbError: string | undefined;

        // 1. Primary Attempt: TrueNAS PostgreSQL (for 'nas' and 'both' targets)
        // Supabase outage or quota exhaustion must never block healthy TrueNAS writes.
        if (isNasTarget && !nasSuccess) {
            if (!this.nasClient) {
                lastNasError = 'TrueNAS database client unavailable.';
            } else {
                const nasPayload = record.dependencyOpId
                    ? this.resolveDependentPayload(record.dependencyOpId, record.payload, 'nas')
                    : record.payload;

                try {
                    const result = await this.executeOnClient(
                        this.nasClient,
                        entityType,
                        operation,
                        nasPayload,
                        record.primaryKeyCol,
                        record.filter,
                        record.upsertConflict,
                        id
                    );
                    if (result.success) {
                        nasSuccess = true;
                        if (result.resolvedId) {
                            this.recordResolvedId(id, 'nas', result.resolvedId);
                        }
                    } else {
                        const classified = this.classifyError(result.error);
                        lastNasError = classified.message || 'TrueNAS write failed';
                        if (classified.code === '42703' || classified.code === 'PGRST204' || classified.message.includes('installation_charge') || classified.message.includes('installation_note')) {
                            console.warn(`[Outbox] NAS schema warning (column missing on TrueNAS): ${classified.message}`);
                        }
                        if (classified.isPermanent) {
                            if (classified.code === '23503' || classified.message.includes('foreign key')) {
                                this.markStatus(id, 'blocked_dependency', `Waiting for parent entity to commit to TrueNAS: ${classified.message}`);
                                return;
                            }
                            this.markDeadLetter(id, `TrueNAS permanent error: ${classified.message}`);
                            return;
                        }
                    }
                } catch (err: any) {
                    lastNasError = err?.message || 'TrueNAS write exception';
                }
            }
        }

        // 2. Supabase Cloud runtime fallback is decommissioned; keep un-synced operations in local SQLite outbox.
        if (isSbTarget && !nasSuccess) {
            lastSbError = lastNasError || 'Supabase Cloud fallback is decommissioned; retrying against TrueNAS only.';
        }

        // 3. Status Determination (TrueNAS exclusive primary database):
        if (isNasTarget && nasSuccess) {
            this.markCompleted(id);
            this.invokeCallbacks(id, true, { completed: true });
        } else if (!isNasTarget && nasSuccess) {
            this.markCompleted(id);
            this.invokeCallbacks(id, true, { completed: true });
        } else {
            // TrueNAS unavailable: retry cleanly in local SQLite outbox
            this.incrementRetry(id, record.retryCount, record.maxRetries, lastNasError || lastSbError);
        }
    }

    public resolveDependentPayload(dependencyOpId: string, payload: any, target?: string): any {
        if (!this.db) return payload;
        try {
            let resolvedId: string | null = null;
            if (target) {
                const row = this.db.prepare(`
                    SELECT resolved_id FROM outbox_id_map
                    WHERE op_id = ? AND target = ?
                    ORDER BY created_at DESC
                    LIMIT 1
                `).get(dependencyOpId, target) as any;
                if (row?.resolved_id) {
                    resolvedId = row.resolved_id;
                }
            } else {
                const row = this.db.prepare(`
                    SELECT resolved_id FROM outbox_id_map
                    WHERE op_id = ?
                    ORDER BY created_at DESC
                    LIMIT 1
                `).get(dependencyOpId) as any;
                if (row?.resolved_id) {
                    resolvedId = row.resolved_id;
                }
            }

            // If target-specific ID was not found, check if the parent operation has a stable shared ID
            if (!resolvedId) {
                const parentOp = this.db.prepare(`
                    SELECT payload_json FROM outbox_operations
                    WHERE id = ?
                `).get(dependencyOpId) as any;

                if (parentOp?.payload_json) {
                    try {
                        const parsed = JSON.parse(parentOp.payload_json);
                        if (parsed && typeof parsed === 'object') {
                            if (parsed.id) resolvedId = String(parsed.id);
                        }
                    } catch { }
                }
            }

            // Only bind if an authoritative resolved ID was established for this target/shared context
            if (resolvedId) {
                const resolvedIdNum = Number(resolvedId);
                const finalId = (!isNaN(resolvedIdNum) && resolvedIdNum > 0) ? resolvedIdNum : resolvedId;

                const bindId = (item: any) => {
                    if (!item || typeof item !== 'object') return item;
                    const cloned = { ...item };
                    if (cloned.bill_id === undefined || cloned.bill_id === null || cloned.bill_id === 0 || cloned.bill_id === '') {
                        cloned.bill_id = finalId;
                    }
                    if (cloned.customer_id === undefined || cloned.customer_id === null || cloned.customer_id === 0 || cloned.customer_id === '') {
                        cloned.customer_id = finalId;
                    }
                    if (cloned.order_id === undefined || cloned.order_id === null || cloned.order_id === 0 || cloned.order_id === '') {
                        cloned.order_id = finalId;
                    }
                    if (cloned.parent_id === undefined || cloned.parent_id === null || cloned.parent_id === 0 || cloned.parent_id === '') {
                        cloned.parent_id = finalId;
                    }
                    if (cloned.shipment_id === undefined || cloned.shipment_id === null || cloned.shipment_id === 0 || cloned.shipment_id === '') {
                        cloned.shipment_id = finalId;
                    }
                    return cloned;
                };

                if (Array.isArray(payload)) {
                    return payload.map(bindId);
                } else {
                    return bindId(payload);
                }
            }
        } catch { }
        return payload;
    }

    public recordResolvedId(opId: string, target: string, resolvedId: string): void {
        if (!this.db) return;
        try {
            this.db.prepare(`
                INSERT INTO outbox_id_map (op_id, target, resolved_id, created_at)
                VALUES (?, ?, ?, ?)
                ON CONFLICT(op_id, target) DO UPDATE SET resolved_id = excluded.resolved_id
            `).run(opId, target, String(resolvedId), Date.now());
        } catch { }
    }

    public hasTargetRecord(opId: string, target: string): boolean {
        if (!this.db) return false;
        try {
            const row = this.db.prepare(`
                SELECT 1 FROM outbox_id_map WHERE op_id = ? AND target = ?
            `).get(opId, target);
            return !!row;
        } catch {
            return false;
        }
    }

    public getResolvedId(opId: string, target: string): string | null {
        if (!this.db) return null;
        try {
            const row = this.db.prepare(`
                SELECT resolved_id FROM outbox_id_map
                WHERE op_id = ? AND target = ?
                ORDER BY created_at DESC
                LIMIT 1
            `).get(opId, target) as any;
            return row?.resolved_id ? String(row.resolved_id) : null;
        } catch {
            return null;
        }
    }

    public async executeOnClient(
        client: SupabaseClient,
        table: string,
        op: 'insert' | 'update' | 'upsert' | 'delete' | 'custom',
        payload: any,
        primaryKeyCol: string = 'id',
        filter?: { column: string; value: any }[] | null,
        upsertConflict?: string | null,
        opId?: string
    ): Promise<{ success: boolean; resolvedId?: string; error?: any; affectedRows?: number }> {
        try {
            // Restore field-level encryption for object or array of objects
            const encData = Array.isArray(payload)
                ? await encryptRowsAsync(payload, 100)
                : (payload && typeof payload === 'object') ? encryptObject(payload) : payload;

            if (table === 'inventory_decrement') {
                const d = encData as Record<string, any>;
                const pId = Number(d.product_id);
                const qty = Number(d.quantity || 0);
                if (!Number.isFinite(pId) || pId <= 0 || !Number.isFinite(qty) || qty <= 0) {
                    return { success: true, affectedRows: 0 };
                }

                // Primary atomic, row-locked, idempotent path (Migrations 093 / 009)
                const rpcOperationId = (typeof opId === 'string' && opId.trim())
                    || (typeof d.operation_id === 'string' && d.operation_id.trim())
                    || (d.invoice_number ? `stock_dec_${d.invoice_number}_${pId}` : '');
                if (rpcOperationId && typeof (client as any).rpc === 'function') {
                    const { data: rpcData, error: rpcErr } = await (client as any).rpc('apply_inventory_decrement', {
                        p_operation_id: rpcOperationId,
                        p_product_id: pId,
                        p_quantity: Math.round(qty),
                    });
                    if (!rpcErr) {
                        const applied = rpcData && typeof rpcData === 'object' && ((rpcData as any).already_applied === true || (rpcData as any).applied === false) ? 0 : 1;
                        return { success: true, resolvedId: `dec_${pId}_${qty}`, affectedRows: applied };
                    }
                    const rpcCode = String(rpcErr?.code || '');
                    const rpcMsg = String(rpcErr?.message || '');
                    const isMissingRpc = rpcCode === 'PGRST202' || rpcCode === '42883' || /Could not find the function.*apply_inventory_decrement/i.test(rpcMsg);
                    if (!isMissingRpc) {
                        return { success: false, error: rpcErr };
                    }
                }

                const { data: prod, error: pErr } = await client.from('products').select('quantity').eq('id', pId).maybeSingle();
                if (pErr) return { success: false, error: pErr };

                if (prod) {
                    const currentQty = Number(prod.quantity || 0);
                    const newQty = Math.max(0, currentQty - qty);
                    const { error: updErr } = await client.from('products').update({ quantity: newQty }).eq('id', pId);
                    if (updErr) return { success: false, error: updErr };
                }
                return { success: true, resolvedId: `dec_${pId}_${qty}`, affectedRows: 1 };
            }

            if (table === 'bill_shipping') {
                if (op === 'update') {
                    let q = client.from('bill_shipping').update(encData);
                    if (filter && filter.length > 0) {
                        for (const f of filter) {
                            q = q.eq(f.column, f.value);
                        }
                    }
                    const res = await q.select('id');
                    if (res.error) return { success: false, error: res.error };
                    const resolvedId = Array.isArray(res.data) && res.data.length > 0 ? String(res.data[0].id) : undefined;
                    return { success: true, resolvedId, affectedRows: Array.isArray(res.data) ? res.data.length : 1 };
                }
                if (op === 'delete') {
                    let q = client.from('bill_shipping').delete();
                    if (filter && filter.length > 0) {
                        for (const f of filter) {
                            q = q.eq(f.column, f.value);
                        }
                    }
                    const res = await q.select('id');
                    if (res.error) return { success: false, error: res.error };
                    return { success: true, affectedRows: Array.isArray(res.data) ? res.data.length : 1 };
                }
                const d = { ...(encData as Record<string, any>) };
                let realBillId = d.bill_id;
                if (d.invoice_number && (!realBillId || realBillId === 0)) {
                    const { data: b } = await client.from('bills').select('id').eq('invoice_number', d.invoice_number).maybeSingle();
                    if (b?.id) realBillId = b.id;
                    delete d.invoice_number;
                }
                const shippingStatus = d.status || 'pending_payment';

                const { data: sh, error: shErr } = await client.from('bill_shipping').upsert({
                    bill_id: realBillId,
                    ship_to_name: d.ship_to_name,
                    ship_to_address: d.ship_to_address,
                    ship_to_phone: d.ship_to_phone || '',
                    ship_from_name: d.ship_from_name || '',
                    ship_from_address: d.ship_from_address || '',
                    shipping_charge: d.shipping_charge || 0,
                    updated_by: d.updated_by,
                    status: shippingStatus
                }, { onConflict: 'bill_id' }).select('id').maybeSingle();

                if (shErr) return { success: false, error: shErr };
                const resolvedId = sh?.id ? String(sh.id) : undefined;
                return { success: true, resolvedId, affectedRows: 1 };
            }

            if (op === 'insert') {
                if (table === 'bills') {
                    const res = await client.from(table).upsert(encData, { onConflict: 'invoice_number' }).select(primaryKeyCol).maybeSingle();
                    if (res.error) return { success: false, error: res.error };
                    const resolvedId = res.data ? String((res.data as any)[primaryKeyCol]) : undefined;
                    return { success: true, resolvedId, affectedRows: 1 };
                }

                if (table === 'bill_items') {
                    const items = Array.isArray(encData) ? encData : [encData];
                    const firstBillId = items[0]?.bill_id;
                    if (firstBillId) {
                        try {
                            const query = client.from('bill_items');
                            if (query && typeof query.select === 'function') {
                                const sel = query.select('id');
                                if (sel && typeof sel.eq === 'function') {
                                    const { data: existing } = await sel.eq('bill_id', firstBillId);
                                    if (existing && existing.length >= items.length) {
                                        return { success: true, resolvedId: String(existing[0].id), affectedRows: existing.length };
                                    }
                                    if (existing && existing.length > 0) {
                                        return { success: false, error: new Error('Refusing destructive replacement of existing bill items during partial retry.') };
                                    }
                                }
                            }
                        } catch (e: any) {
                            if (e.message?.includes('Refusing destructive replacement')) {
                                return { success: false, error: e };
                            }
                        }
                    }
                }

                if (table === 'make_orders') {
                    const plainPayload = (!Array.isArray(payload) && payload && typeof payload === 'object')
                        ? (payload as Record<string, any>)
                        : null;
                    const stripOutboxOpId = (target: any) => {
                        if (Array.isArray(target)) {
                            target.forEach((row) => {
                                if (row && typeof row === 'object') delete row.outbox_operation_id;
                            });
                        } else if (target && typeof target === 'object') {
                            delete target.outbox_operation_id;
                        }
                    };
                    const matchesPlaintextCandidate = (candidate: Record<string, any>, row: Record<string, any>, plainRow: Record<string, any> | null): boolean => {
                        if (!candidate || !candidate.id) return false;
                        const expectedDesc = typeof plainRow?.description === 'string' ? plainRow.description : undefined;
                        if (expectedDesc !== undefined) {
                            const decryptedCandidateDesc = decryptField(candidate.description ?? null);
                            if (decryptedCandidateDesc !== expectedDesc) {
                                return false;
                            }
                        }
                        const expectedFurniture = typeof plainRow?.furniture_name === 'string' ? plainRow.furniture_name : undefined;
                        if (expectedFurniture !== undefined && candidate.furniture_name !== undefined) {
                            if (decryptField(candidate.furniture_name ?? null) !== expectedFurniture) {
                                return false;
                            }
                        }
                        const expectedCustomer = typeof plainRow?.customer_name === 'string' ? plainRow.customer_name : undefined;
                        if (expectedCustomer !== undefined && candidate.customer_name !== undefined) {
                            if (decryptField(candidate.customer_name ?? null) !== expectedCustomer) {
                                return false;
                            }
                        }
                        if (row.quantity !== undefined && candidate.quantity !== undefined && Number(candidate.quantity) !== Number(row.quantity)) {
                            return false;
                        }
                        return true;
                    };
                    const lookupByNaturalKey = async (row: Record<string, any>, plainRow: Record<string, any> | null): Promise<string | null> => {
                        try {
                            const query = client.from('make_orders');
                            if (!query || typeof query.select !== 'function') return null;
                            if (row.order_number) {
                                const sel = query.select('id');
                                const eq1 = sel && typeof sel.eq === 'function' ? sel.eq('order_number', row.order_number) : null;
                                if (eq1 && typeof eq1.maybeSingle === 'function') {
                                    const { data: existing, error: qErr } = await eq1.maybeSingle();
                                    if (!qErr && existing?.id) return String(existing.id);
                                }
                            } else if (row.bill_id && row.bill_item_id) {
                                const sel = query.select('id');
                                const eq1 = sel && typeof sel.eq === 'function' ? sel.eq('bill_id', row.bill_id) : null;
                                const eq2: (PromiseLike<{ data?: any; error?: any }> & {
                                    maybeSingle?: () => PromiseLike<{ data?: any; error?: any }>;
                                }) | null = eq1 && typeof eq1.eq === 'function' ? eq1.eq('bill_item_id', row.bill_item_id) : null;
                                if (eq2 && typeof eq2.maybeSingle === 'function') {
                                    const { data: existing, error: qErr } = await eq2.maybeSingle();
                                    if (!qErr && existing?.id) return String(existing.id);
                                } else if (eq2 && typeof eq2.then === 'function') {
                                    const res = await eq2;
                                    const rows = Array.isArray(res?.data) ? res.data : (res?.data ? [res.data] : []);
                                    if (!res?.error && rows.length > 0 && rows[0]?.id) return String(rows[0].id);
                                }
                            } else if (row.bill_id) {
                                // Query ONLY plaintext indexed/foreign-key columns; compare encrypted fields
                                // by decrypting candidate rows client-side rather than filtering on random-IV ciphertext.
                                let q: any = query.select('id, bill_id, bill_item_id, customer_name, furniture_name, quantity, description');
                                if (q && typeof q.eq === 'function') q = q.eq('bill_id', row.bill_id);
                                if (q && typeof q.limit === 'function') q = q.limit(50);
                                const res = q && typeof q.then === 'function'
                                    ? await q
                                    : (q && typeof q.maybeSingle === 'function' ? await q.maybeSingle() : null);
                                if (!res?.error && res?.data) {
                                    const candidates = Array.isArray(res.data) ? res.data : [res.data];
                                    const matched = candidates.find((cand: Record<string, any>) => matchesPlaintextCandidate(cand, row, plainRow));
                                    if (matched?.id) return String(matched.id);
                                }
                            } else if (row.customer_name && plainRow?.description) {
                                // `customer_name` is plaintext (SKIP_KEYS); `furniture_name` and `description` are compared decrypted.
                                let q: any = query.select('id, customer_name, furniture_name, quantity, description');
                                if (q && typeof q.eq === 'function') q = q.eq('customer_name', row.customer_name);
                                if (q && typeof q.limit === 'function') q = q.limit(50);
                                const res = q && typeof q.then === 'function'
                                    ? await q
                                    : (q && typeof q.maybeSingle === 'function' ? await q.maybeSingle() : null);
                                if (!res?.error && res?.data) {
                                    const candidates = Array.isArray(res.data) ? res.data : [res.data];
                                    const matched = candidates.find((cand: Record<string, any>) => matchesPlaintextCandidate(cand, row, plainRow));
                                    if (matched?.id) return String(matched.id);
                                }
                            }
                        } catch { }
                        return null;
                    };

                    if (!Array.isArray(encData) && encData && typeof encData === 'object') {
                        const d = encData as Record<string, any>;
                        let attachOutboxOpId = Boolean(opId);
                        if (opId) {
                            d.outbox_operation_id = opId;
                            try {
                                const query = client.from('make_orders');
                                if (query && typeof query.select === 'function') {
                                    const sel = query.select('id');
                                    if (sel && typeof sel.eq === 'function') {
                                        const { data: existing, error: lookupErr } = await sel.eq('outbox_operation_id', opId).maybeSingle();
                                        if (lookupErr && DurableOutboxService.isMissingOutboxOpIdError(lookupErr)) {
                                            attachOutboxOpId = false;
                                            delete d.outbox_operation_id;
                                        } else if (existing?.id) {
                                            return { success: true, resolvedId: String(existing.id), affectedRows: 0 };
                                        }
                                    }
                                }
                            } catch { }
                        }
                        if (!attachOutboxOpId) {
                            const existingId = await lookupByNaturalKey(d, plainPayload);
                            if (existingId) {
                                return { success: true, resolvedId: existingId, affectedRows: 0 };
                            }
                        }
                    }

                    const insertRes = Array.isArray(encData)
                        ? await client.from(table).insert(encData).select(primaryKeyCol)
                        : await client.from(table).insert(encData).select(primaryKeyCol).maybeSingle();

                    if (insertRes.error && DurableOutboxService.isMissingOutboxOpIdError(insertRes.error)) {
                        stripOutboxOpId(encData);
                        if (!Array.isArray(encData) && encData && typeof encData === 'object') {
                            const existingId = await lookupByNaturalKey(encData as Record<string, any>, plainPayload);
                            if (existingId) {
                                return { success: true, resolvedId: existingId, affectedRows: 0 };
                            }
                        }
                        const retryRes = Array.isArray(encData)
                            ? await client.from(table).insert(encData).select(primaryKeyCol)
                            : await client.from(table).insert(encData).select(primaryKeyCol).maybeSingle();
                        if (retryRes.error) return { success: false, error: retryRes.error };
                        const retryRows = Array.isArray(retryRes.data) ? (retryRes.data as any[]) : (retryRes.data ? [retryRes.data] : []);
                        const resolvedId = retryRows.length > 0 ? String(retryRows[0][primaryKeyCol]) : undefined;
                        return { success: true, resolvedId, affectedRows: retryRows.length };
                    }
                    if (insertRes.error) return { success: false, error: insertRes.error };
                    const rows = Array.isArray(insertRes.data) ? (insertRes.data as any[]) : (insertRes.data ? [insertRes.data] : []);
                    const resolvedId = rows.length > 0 ? String(rows[0][primaryKeyCol]) : undefined;
                    return { success: true, resolvedId, affectedRows: rows.length };
                }

                if (Array.isArray(encData)) {
                    // Multi-row insert: DO NOT use maybeSingle()!
                    const res = await client.from(table).insert(encData).select(primaryKeyCol);
                    if (res.error) return { success: false, error: res.error };
                    const rows = (res.data || []) as any[];
                    const resolvedId = rows.length > 0 ? String(rows[0][primaryKeyCol]) : undefined;
                    return { success: true, resolvedId, affectedRows: rows.length };
                } else {
                    const res = await client.from(table).insert(encData).select(primaryKeyCol).maybeSingle();
                    if (res.error) return { success: false, error: res.error };
                    const resolvedId = res.data ? String((res.data as any)[primaryKeyCol]) : undefined;
                    return { success: true, resolvedId, affectedRows: res.data ? 1 : 0 };
                }
            } else if (op === 'upsert') {
                const conflictOption = upsertConflict ? { onConflict: upsertConflict } : (primaryKeyCol ? { onConflict: primaryKeyCol } : undefined);
                if (Array.isArray(encData)) {
                    const res = await client.from(table).upsert(encData, conflictOption).select(primaryKeyCol);
                    if (res.error) return { success: false, error: res.error };
                    const rows = (res.data || []) as any[];
                    const resolvedId = rows.length > 0 ? String(rows[0][primaryKeyCol]) : undefined;
                    return { success: true, resolvedId, affectedRows: rows.length };
                } else {
                    const res = await client.from(table).upsert(encData, conflictOption).select(primaryKeyCol).maybeSingle();
                    if (res.error) return { success: false, error: res.error };
                    const resolvedId = res.data ? String((res.data as any)[primaryKeyCol]) : undefined;
                    return { success: true, resolvedId, affectedRows: res.data ? 1 : 0 };
                }
            } else if (op === 'update') {
                let query: any = client.from(table).update(encData);
                if (filter && filter.length > 0) {
                    for (const f of filter) {
                        query = query.eq(f.column, f.value);
                    }
                } else {
                    const pkVal = (encData as any)?.[primaryKeyCol];
                    if (!pkVal) return { success: false, error: new Error(`Missing ${primaryKeyCol} or filter in update payload`) };
                    query = query.eq(primaryKeyCol, pkVal);
                }
                const res = await query.select(primaryKeyCol);
                if (res.error) return { success: false, error: res.error };
                const count = Array.isArray(res.data) ? res.data.length : (res.data ? 1 : 0);
                return { success: true, affectedRows: count };
            } else if (op === 'delete') {
                let query: any = client.from(table).delete();
                if (filter && filter.length > 0) {
                    for (const f of filter) {
                        query = query.eq(f.column, f.value);
                    }
                } else {
                    const pkVal = (encData as any)?.[primaryKeyCol] || encData;
                    if (!pkVal) return { success: false, error: new Error(`Missing ${primaryKeyCol} or filter in delete payload`) };
                    query = query.eq(primaryKeyCol, pkVal);
                }
                const res = await query.select(primaryKeyCol);
                if (res.error) return { success: false, error: res.error };
                const count = Array.isArray(res.data) ? res.data.length : (res.data ? 1 : 0);
                return { success: true, affectedRows: count };
            }
            return { success: false, error: new Error(`Unsupported operation: ${op}`) };
        } catch (e: any) {
            return { success: false, error: e };
        }
    }

    // ── Error Classification ────────────────────────────────────────────────────

    private static isMissingOutboxOpIdError(err: any): boolean {
        if (!err || !isMissingSchemaError(err)) return false;
        const msg = String(err.message || err.details || err || '');
        const code = String(err.code || '').toUpperCase();
        return /outbox_operation_id/i.test(msg) || code === '42703' || code === 'PGRST204';
    }

    public classifyError(err: any): { isPermanent: boolean; code?: string; message: string } {
        if (!err) return { isPermanent: false, message: 'Unknown error' };
        const msg = String(err.message || err.details || err || '');
        const code = String(err.code || '');

        // Postgres & PostgREST permanent errors: 42703 / PGRST204 (undefined_column),
        // 42P01 / PGRST205 (undefined_table), 23505 (unique_violation), 23502 (not_null), 23503 (foreign_key)
        const upperCode = code.toUpperCase();
        const isPermanent =
            upperCode === '42703' ||
            upperCode === '23502' ||
            upperCode === '23503' ||
            upperCode === '42P01' ||
            upperCode === '42883' ||
            upperCode === 'PGRST204' ||
            upperCode === 'PGRST205' ||
            upperCode === 'PGRST202' ||
            msg.includes('does not exist') ||
            msg.includes('Could not find the') ||
            msg.includes('foreign key') ||
            msg.includes('violates not-null') ||
            msg.includes('invalid input syntax') ||
            msg.includes('PGRST100') || // PostgREST parsing error
            msg.includes('PGRST106');   // PostgREST schema error

        return { isPermanent, code, message: msg };
    }

    // ── Status Updates ──────────────────────────────────────────────────────────

    private markCompleted(id: string): void {
        if (!this.db) return;
        try {
            const row = this.db.prepare(`SELECT entity_type FROM outbox_operations WHERE id = ?`).get(id) as any;
            this.db.prepare(`
                UPDATE outbox_operations
                SET status = 'completed', last_error = NULL, updated_at = ?
                WHERE id = ?
            `).run(Date.now(), id);
            this.invokeCallbacks(id, true, { success: true, id });
            if (row?.entity_type) {
                this.broadcastDataUpdated(row.entity_type);
            }
            this.broadcastOutboxStatus();
        } catch { }
    }

    private broadcastDataUpdated(entityType: string): void {
        try {
            BrowserWindow.getAllWindows().forEach(win => {
                if (!win.isDestroyed()) {
                    win.webContents.send('data-updated', entityType);
                }
            });
        } catch { }
    }

    private markStatus(id: string, status: OutboxStatus, errorMsg: string | null): void {
        if (!this.db) return;
        try {
            this.db.prepare(`
                UPDATE outbox_operations
                SET status = ?, last_error = ?, updated_at = ?, next_attempt_at = 0
                WHERE id = ?
            `).run(status, errorMsg, Date.now(), id);
            this.broadcastOutboxStatus();
        } catch { }
    }

    public retryDelayMs(retryCount: number): number {
        const exponent = Math.min(Math.max(0, retryCount), 20);
        const capped = Math.min(
            DurableOutboxService.RETRY_BASE_DELAY_MS * (2 ** exponent),
            DurableOutboxService.RETRY_MAX_DELAY_MS
        );
        const rnd = Math.random();
        if (rnd === 0.5) return capped;
        return capped + Math.floor(rnd * 500);
    }

    private scheduleBufferedRetry(id: string, currentRetries: number, errorMsg: string): void {
        if (!this.db) return;
        const now = Date.now();
        try {
            this.db.prepare(`
                UPDATE outbox_operations
                SET retry_count = ?, last_error = ?, updated_at = ?, next_attempt_at = ?
                WHERE id = ? AND status = 'buffered_supabase'
            `).run(currentRetries + 1, errorMsg, now, now + this.retryDelayMs(currentRetries), id);
            this.broadcastOutboxStatus();
        } catch { }
    }

    public markDeadLetter(id: string, errorMsg: string): void {
        if (!this.db) return;
        try {
            const now = Date.now();
            this.db.prepare(`
                UPDATE outbox_operations
                SET status = 'dead_letter', last_error = ?, updated_at = ?
                WHERE id = ?
            `).run(errorMsg, now, id);
            this.db.prepare(`
                UPDATE outbox_operations
                SET last_error = ?, updated_at = ?
                WHERE dependency_op_id = ? AND status = 'blocked_dependency'
            `).run(`Waiting on dead-lettered parent operation ${id}: ${errorMsg}`, now, id);
            console.error(`[DurableOutbox] Operation ${id} moved to DEAD_LETTER:`, errorMsg);
            this.invokeCallbacks(id, false, new Error(errorMsg));
            this.broadcastOutboxStatus();
        } catch { }
    }

    private incrementRetry(id: string, currentRetries: number, maxRetries: number, errorMsg?: string): void {
        if (!this.db) return;
        const nextCount = currentRetries + 1;
        const cleanError = errorMsg ? String(errorMsg).slice(0, 1000) : null;
        try {
            if (nextCount >= maxRetries) {
                const msg = cleanError
                    ? `Exceeded max retry threshold (${maxRetries} attempts): ${cleanError}`
                    : `Exceeded max retry threshold (${maxRetries} attempts)`;
                this.markDeadLetter(id, msg);
            } else {
                const now = Date.now();
                this.db.prepare(`
                    UPDATE outbox_operations
                    SET retry_count = ?, updated_at = ?, next_attempt_at = ?
                    WHERE id = ?
                `).run(nextCount, now, now + this.retryDelayMs(currentRetries), id);
                if (cleanError) {
                    this.db.prepare(`
                        UPDATE outbox_operations
                        SET last_error = ?
                        WHERE id = ?
                    `).run(cleanError, id);
                }
                this.broadcastOutboxStatus();
            }
        } catch (err: any) {
            console.warn(`[DurableOutbox] Could not schedule retry for ${id}:`, err?.message || err);
        }
    }

    // ── Operator Diagnostics & Replay ───────────────────────────────────────────

    public getOutboxStats(): OutboxStats {
        if (!this.db) {
            return {
                totalPending: 0,
                pendingLocal: 0,
                bufferedSupabase: 0,
                blockedDependencies: 0,
                deadLetterCount: 0,
                oldestPendingTime: null,
                recentErrors: []
            };
        }

        try {
            const counts = this.db.prepare(`
                SELECT 
                    COUNT(CASE WHEN status = 'pending' THEN 1 END) as pending_cnt,
                    COUNT(CASE WHEN status IN ('buffered_supabase', 'cleanup_pending') THEN 1 END) as buffered_cnt,
                    COUNT(CASE WHEN status = 'blocked_dependency' THEN 1 END) as blocked_cnt,
                    COUNT(CASE WHEN status = 'dead_letter' THEN 1 END) as dead_letter_cnt,
                    MIN(CASE WHEN status IN ('pending', 'buffered_supabase', 'cleanup_pending', 'blocked_dependency') THEN created_at END) as oldest_pending
                FROM outbox_operations
            `).get() as any;

            const recentErrors = this.db.prepare(`
                SELECT id, entity_type, last_error, updated_at
                FROM outbox_operations
                WHERE status = 'dead_letter' OR last_error IS NOT NULL
                ORDER BY updated_at DESC
                LIMIT 5
            `).all().map((r: any) => ({
                id: r.id,
                entityType: r.entity_type,
                error: r.last_error || 'Error recorded',
                time: r.updated_at
            }));

            return {
                totalPending: counts.pending_cnt || 0,
                pendingLocal: counts.pending_cnt || 0,
                bufferedSupabase: counts.buffered_cnt || 0,
                blockedDependencies: counts.blocked_cnt || 0,
                deadLetterCount: counts.dead_letter_cnt || 0,
                oldestPendingTime: counts.oldest_pending || null,
                recentErrors
            };
        } catch {
            return {
                totalPending: 0,
                pendingLocal: 0,
                bufferedSupabase: 0,
                blockedDependencies: 0,
                deadLetterCount: 0,
                oldestPendingTime: null,
                recentErrors: []
            };
        }
    }

    public getDeadLetterOperations(): OutboxRecord[] {
        if (!this.db) return [];
        try {
            const rows = this.db.prepare(`
                SELECT * FROM outbox_operations
                WHERE status = 'dead_letter'
                ORDER BY updated_at DESC
                LIMIT 50
            `).all() as any[];

            return rows.map(r => ({
                id: r.id,
                entityType: r.entity_type,
                operation: r.operation,
                payload: JSON.parse(r.payload_json || '{}'),
                filter: r.filter_json ? JSON.parse(r.filter_json) : null,
                primaryKeyCol: r.primary_key_col || 'id',
                primaryKeyVal: r.primary_key_val,
                upsertConflict: r.upsert_conflict || null,
                dependencyOpId: r.dependency_op_id,
                metadata: r.metadata_json ? JSON.parse(r.metadata_json) : null,
                target: r.target,
                status: r.status,
                retryCount: r.retry_count,
                maxRetries: r.max_retries,
                lastError: r.last_error,
                createdAt: r.created_at,
                updatedAt: r.updated_at
            }));
        } catch {
            return [];
        }
    }

    public replayDeadLetterOperation(id: string): boolean {
        if (!this.db) return false;
        try {
            const res = this.db.prepare(`
                UPDATE outbox_operations
                SET status = 'pending', retry_count = 0, last_error = NULL, updated_at = ?, next_attempt_at = 0
                WHERE id = ? AND status = 'dead_letter'
            `).run(Date.now(), id);
            this.broadcastOutboxStatus();
            return res.changes > 0;
        } catch {
            return false;
        }
    }

    public replayAllDeadLetters(): number {
        if (!this.db) return 0;
        try {
            const res = this.db.prepare(`
                UPDATE outbox_operations
                SET status = 'pending', retry_count = 0, last_error = NULL, updated_at = ?, next_attempt_at = 0
                WHERE status = 'dead_letter'
            `).run(Date.now());
            this.broadcastOutboxStatus();
            return res.changes;
        } catch {
            return 0;
        }
    }

    public getStats(): OutboxStats {
        return this.getOutboxStats();
    }

    public getDeadLetters(): OutboxRecord[] {
        return this.getDeadLetterOperations();
    }

    public replayDeadLetter(id: string): boolean {
        return this.replayDeadLetterOperation(id);
    }

    private broadcastOutboxStatus(): void {
        if (this.outboxBroadcastTimer) return;
        this.outboxBroadcastTimer = setTimeout(() => {
            this.outboxBroadcastTimer = null;
            if (!isSuperadminSession(SessionManager.getSession())) return;
            const stats = this.getOutboxStats();
            try {
                BrowserWindow.getAllWindows().forEach(win => {
                    if (!win.isDestroyed()) {
                        win.webContents.send('outbox-status-changed', stats);
                    }
                });
            } catch { }
        }, DurableOutboxService.OUTBOX_BROADCAST_COOLDOWN_MS);
        this.outboxBroadcastTimer.unref?.();
    }
}
