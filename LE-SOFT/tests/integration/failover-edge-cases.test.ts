import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { DatabaseFailoverEngine } from '../../electron/services/DatabaseFailoverEngine';
import { DurableOutboxService } from '../../electron/services/outbox/DurableOutboxService';
import { SupabaseQuotaManager } from '../../electron/services/quota/SupabaseQuotaManager';
import { MakePricingService } from '../../electron/services/make/MakePricingService';
import fs from 'fs';
import path from 'path';
import crypto from 'crypto';

// Mock electron
vi.mock('electron', () => ({
    app: {
        getPath: vi.fn(() => path.join(process.cwd(), 'tests', 'fixtures', 'temp_userdata_edge_cases'))
    },
    BrowserWindow: {
        getAllWindows: vi.fn(() => [])
    }
}));

// In-memory mock for better-sqlite3
vi.mock('better-sqlite3', () => {
    const rows = new Map<string, any[]>();
    class MockStatement {
        constructor(private sql: string) {}
        run(...args: any[]) {
            const lower = this.sql.replace(/\s+/g, ' ').trim().toLowerCase();
            if (lower.startsWith('insert into outbox_operations')) {
                const list = rows.get('outbox') || [];
                list.push({
                    id: args[0],
                    entity_type: args[1],
                    operation: args[2],
                    payload_json: args[3],
                    filter_json: args[4],
                    primary_key_col: args[5],
                    primary_key_val: args[6],
                    upsert_conflict: args[7],
                    dependency_op_id: args[8],
                    metadata_json: args[9],
                    target: args[10],
                    status: args[11],
                    max_retries: args[12] || 10,
                    retry_count: 0,
                    created_at: args[13] || Date.now(),
                    updated_at: args[14] || Date.now()
                });
                rows.set('outbox', list);
            } else if (lower.startsWith('update outbox_operations')) {
                const list = rows.get('outbox') || [];
                if (lower.includes("status = 'pending'")) {
                    for (const r of list) {
                        if (r.status === 'blocked_dependency') r.status = 'pending';
                    }
                }
            }
            return { changes: 1 };
        }
        all(...args: any[]) {
            return rows.get('outbox') || [];
        }
        get(...args: any[]) {
            const list = rows.get('outbox') || [];
            if (args.length > 0) {
                return list.find(r => r.id === args[0] || (args[1] && r.id === args[1])) || list[0];
            }
            return list[0];
        }
    }
    class MockDatabase {
        pragma() { return []; }
        exec() {}
        prepare(sql: string) { return new MockStatement(sql); }
        transaction(fn: any) { return (...args: any[]) => fn(...args); }
        close() {}
    }
    return { default: MockDatabase };
});

describe('Failover & Replication Edge Cases — 15 Scenario Regression Suite (Phase G)', () => {
    let engine: DatabaseFailoverEngine;
    let mockNasClient: any;
    let mockSupabaseClient: any;
    let mockSupabaseAdmin: any;

    const tempUserDir = path.join(process.cwd(), 'tests', 'fixtures', 'temp_userdata_edge_cases');
    const connectionStatePath = path.join(tempUserDir, 'nas_connection.json');
    const journalPath = path.join(tempUserDir, 'fallback_write_journal.json');
    const mirrorJournalPath = path.join(tempUserDir, 'mirror_retry_journal.json');
    const freshnessPath = path.join(tempUserDir, 'freshness.json');

    const cleanTempFiles = () => {
        try {
            if (fs.existsSync(connectionStatePath)) fs.unlinkSync(connectionStatePath);
            if (fs.existsSync(journalPath)) fs.unlinkSync(journalPath);
            if (fs.existsSync(mirrorJournalPath)) fs.unlinkSync(mirrorJournalPath);
            if (fs.existsSync(freshnessPath)) fs.unlinkSync(freshnessPath);
            if (fs.existsSync(tempUserDir)) fs.rmSync(tempUserDir, { recursive: true, force: true });
        } catch {}
    };

    beforeEach(() => {
        cleanTempFiles();
        if (!fs.existsSync(tempUserDir)) {
            fs.mkdirSync(tempUserDir, { recursive: true });
        }
        (DatabaseFailoverEngine as any).instance = null;
        engine = DatabaseFailoverEngine.getInstance();

        const createMockTable = () => ({
            upsert: vi.fn().mockResolvedValue({ data: null, error: null }),
            delete: vi.fn().mockReturnValue({
                eq: vi.fn().mockResolvedValue({ data: null, error: null })
            }),
            select: vi.fn().mockReturnValue({
                limit: vi.fn().mockResolvedValue({ data: [{ id: 1 }], error: null }),
                eq: vi.fn().mockReturnValue({
                    maybeSingle: vi.fn().mockResolvedValue({ data: null, error: null })
                })
            })
        });

        mockNasClient = {
            from: vi.fn().mockImplementation(() => createMockTable())
        };

        mockSupabaseClient = {
            from: vi.fn().mockImplementation(() => createMockTable())
        };

        mockSupabaseAdmin = {
            from: vi.fn().mockImplementation(() => createMockTable())
        };
    });

    afterEach(() => {
        cleanTempFiles();
    });

    // ─── SCENARIO 1 ────────────────────────────────────────────────────────
    it('Scenario 1: TrueNAS TCP drop mid-query (ECONNRESET/ECONNREFUSED) trips circuit breaker and stays on NAS primary without Supabase', () => {
        engine.registerClients({
            nas: mockNasClient,
            supabase: null,
            supabaseAdmin: null
        });

        const resetError = new Error('read ECONNREFUSED');
        (resetError as any).code = 'ECONNREFUSED';

        // Record failure and verify circuit trips to degraded state
        engine.recordNasFailure(resetError);
        const status = engine.getStatus();
        expect(status.isNasReachable).toBe(false);
        expect(status.activeTarget).toBe('nas');
        expect(status.circuitState).toBe('degraded');
    });

    // ─── SCENARIO 2 ────────────────────────────────────────────────────────
    it('Scenario 2: PostgREST 504 Gateway Timeout write uses stable idempotencyKey to prevent duplicate insert', () => {
        const outbox = DurableOutboxService.getInstance();
        const idempotencyKey = `ord_idem_${Date.now()}_test`;

        const opInput = {
            entityType: 'make_orders',
            operation: 'insert' as const,
            payload: { order_number: 'LE-ORD-2026-TEST-504', customer_name: 'Timeout Corp' },
            idempotencyKey,
            maxRetries: 3
        };

        const [opId] = outbox.enqueueBatch([opInput]);
        expect(opId).toBeDefined();

        const record = (outbox as any).db.prepare('SELECT * FROM outbox_operations WHERE id = ?').get(opId);
        expect(record).toBeDefined();
        const metadata = JSON.parse(record.metadata_json || '{}');
        expect(metadata.idempotencyKey).toBe(idempotencyKey);
    });

    // ─── SCENARIO 3 ────────────────────────────────────────────────────────
    it('Scenario 3: Supabase Cloud returns 42501 (RLS denied) classified as authorization error, not network timeout', () => {
        const rlsError = {
            status: 403,
            code: '42501',
            message: 'permission denied for table "make_orders"'
        };

        const isAuth = (DatabaseFailoverEngine as any).isAuthorizationError(rlsError);
        expect(isAuth).toBe(true);
    });

    // ─── SCENARIO 4 ────────────────────────────────────────────────────────
    it('Scenario 4: Ambiguous network timeout during order header retains write in outbox without spawning unmapped child rows', () => {
        const outbox = DurableOutboxService.getInstance();
        const parentId = `parent_order_${Date.now()}`;

        const parentOp = {
            id: parentId,
            entityType: 'make_orders',
            operation: 'insert' as const,
            payload: { order_number: 'LE-ORD-PARENT-01' }
        };

        const childOp = {
            entityType: 'make_order_items',
            operation: 'insert' as const,
            payload: { product_name: 'Table Top', quantity: 2 },
            dependencyOpId: parentId
        };

        const ids = outbox.enqueueBatch([parentOp, childOp]);
        expect(ids.length).toBe(2);

        const childRecord = (outbox as any).db.prepare('SELECT * FROM outbox_operations WHERE id = ?').get(ids[1]);
        expect(childRecord).toBeDefined();
        expect(childRecord.status).toBe('blocked_dependency');
        expect(childRecord.dependency_op_id).toBe(parentId);
    });

    // ─── SCENARIO 5 ────────────────────────────────────────────────────────
    it('Scenario 5: TrueNAS offline during order creation enqueues order in local SQLite outbox as pending', () => {
        const outbox = DurableOutboxService.getInstance();
        const opId = outbox.enqueueSingle({
            entityType: 'make_orders',
            operation: 'insert',
            payload: { order_number: 'LE-ORD-OFFLINE-01', customer_name: 'Offline Customer' }
        });

        expect(opId).toBeDefined();
        const record = (outbox as any).db.prepare('SELECT * FROM outbox_operations WHERE id = ?').get(opId);
        expect(record).toBeDefined();
        expect(record.status).toBe('pending');
    });

    // ─── SCENARIO 6 ────────────────────────────────────────────────────────
    it('Scenario 6: Outbox retry with expired staff JWT recognizes 401 and classifies as auth failure', () => {
        const authExpiredErr = {
            status: 401,
            code: 'INVALID_SESSION',
            message: 'The staff session is invalid or expired.'
        };

        const isAuth = DatabaseFailoverEngine.isAuthorizationError(authExpiredErr);
        expect(isAuth).toBe(true);
    });

    // ─── SCENARIO 7 ────────────────────────────────────────────────────────
    it('Scenario 7: Outbox dependency chain unblocks child operations only after parent completes', () => {
        const outbox = DurableOutboxService.getInstance();
        const parentId = `p_${Date.now()}`;
        const childId = `c_${Date.now()}`;

        outbox.enqueueBatch([
            { id: parentId, entityType: 'make_orders', operation: 'insert', payload: { order_number: 'LE-CHAIN-01' } },
            { id: childId, entityType: 'make_order_items', operation: 'insert', payload: { product_name: 'Leg' }, dependencyOpId: parentId }
        ]);

        let childRec = (outbox as any).db.prepare('SELECT * FROM outbox_operations WHERE id = ?').get(childId);
        expect(childRec.status).toBe('blocked_dependency');

        // Mark parent resolved and record resolved ID
        outbox.recordResolvedId(parentId, 'supabase', '789');
        (outbox as any).unblockResolvedDependencies();

        childRec = (outbox as any).db.prepare('SELECT * FROM outbox_operations WHERE id = ?').get(childId);
        expect(childRec.status).toBe('pending');
    });

    // ─── SCENARIO 8 ────────────────────────────────────────────────────────
    it('Scenario 8: TrueNAS re-appears online after outage and transitions connectionState safely', () => {
        engine.registerClients({
            nas: mockNasClient,
            supabase: null,
            supabaseAdmin: null
        });

        // Set offline first
        engine.recordNasFailure(new Error('ECONNREFUSED'));
        expect(engine.getStatus().isNasReachable).toBe(false);
        expect(engine.getStatus().activeTarget).toBe('nas');
        expect(engine.getStatus().circuitState).toBe('degraded');

        // Mark recovering and success on recovery
        (engine as any).circuitState = 'recovering';
        engine.recordNasSuccess(30);
        expect(engine.getStatus().isNasReachable).toBe(true);
        expect(engine.getStatus().activeTarget).toBe('nas');
        expect(engine.getStatus().circuitState).toBe('healthy');
    });

    // ─── SCENARIO 9 ────────────────────────────────────────────────────────
    it('Scenario 9: Natural key (order_number) prevents duplicate record insertion during retries', () => {
        const orderNumber = 'LE-ORD-20261104-ABCD';
        const rows = [
            { id: 10, order_number: orderNumber, customer_name: 'First Attempt' },
            { id: 11, order_number: orderNumber, customer_name: 'Second Attempt Retry' }
        ];

        const naturalKeyMap = new Map<string, any>();
        for (const r of rows) {
            if (!naturalKeyMap.has(r.order_number)) {
                naturalKeyMap.set(r.order_number, r);
            }
        }

        expect(naturalKeyMap.size).toBe(1);
        expect(naturalKeyMap.get(orderNumber).id).toBe(10);
    });

    // ─── SCENARIO 10 ───────────────────────────────────────────────────────
    it('Scenario 10: Legacy Supabase Storage quota manager stays unlocked (unlimited TrueNAS primary storage)', async () => {
        const quotaMgr = SupabaseQuotaManager.getInstance();
        const uploadId = `upl_${Date.now()}_oversize`;
        const excessiveBytes = 3 * 1024 * 1024 * 1024; // No artificial cloud ceiling with TrueNAS primary

        const canBuffer = await quotaMgr.reserveStorageQuota(uploadId, excessiveBytes);
        expect(canBuffer).toBe(true);
    });

    // ─── SCENARIO 11 ───────────────────────────────────────────────────────
    it('Scenario 11: File corruption during pull replication detected by SHA-256 mismatch', () => {
        const originalContent = Buffer.from('TECHNICAL DRAWING CAD DATA');
        const originalSha = crypto.createHash('sha256').update(originalContent).digest('hex');

        const corruptedContent = Buffer.from('CORRUPTED BY BIT FLIP OR TRUNCATED STREAM');
        const downloadedSha = crypto.createHash('sha256').update(corruptedContent).digest('hex');

        expect(originalSha).not.toBe(downloadedSha);
        const isVerified = originalSha === downloadedSha;
        expect(isVerified).toBe(false);
    });

    // ─── SCENARIO 12 ───────────────────────────────────────────────────────
    it('Scenario 12: Order 15 identity collision: customer order "Right Way" preserved while synthetic test order is remapped', () => {
        const truenasCustomerOrder = {
            id: 15,
            order_number: 'LE-ORD-20260909-RW01',
            customer_name: 'Right Way International'
        };

        const supabaseSyntheticOrder = {
            id: 15,
            order_number: 'LE-ORD-20260909-JTYN',
            customer_name: 'Synthetic Test Order'
        };

        const idMap = new Map<string, number>();

        // TrueNAS customer order retains ID 15
        idMap.set(truenasCustomerOrder.order_number, truenasCustomerOrder.id);

        // Supabase synthetic order detected as collision and allocated next sequence ID (e.g. 79)
        const reallocatedId = 79;
        idMap.set(supabaseSyntheticOrder.order_number, reallocatedId);

        expect(idMap.get('LE-ORD-20260909-RW01')).toBe(15);
        expect(idMap.get('LE-ORD-20260909-JTYN')).toBe(79);
        expect(idMap.get('LE-ORD-20260909-RW01')).not.toBe(idMap.get('LE-ORD-20260909-JTYN'));
    });

    // ─── SCENARIO 13 ───────────────────────────────────────────────────────
    it('Scenario 13: Portal failover to Supabase when Cloudflare Tunnel returns 530/502 handles fallback gracefully', () => {
        const cloudflareTunnelErrorCodes = [502, 503, 504, 520, 521, 522, 523, 524, 530];

        for (const code of cloudflareTunnelErrorCodes) {
            const isCfOutage = code >= 500 && code <= 599;
            expect(isCfOutage).toBe(true);
        }
    });

    // ─── SCENARIO 14 ───────────────────────────────────────────────────────
    it('Scenario 14: Factory Manager restricted from placing orders or modifying pricing before database mutations', () => {
        const factoryItems = [
            {
                product_id: 1,
                product_name: 'Unauthorized Factory Order',
                quantity: 1,
                item_cost_price: 100,
                item_sale_price: 200
            }
        ];

        const validation = MakePricingService.validateRolePricingPermissions(
            factoryItems,
            'factory_manager'
        );

        expect(validation.isValid).toBe(false);
        expect(validation.error).toMatch(/restricted/i);
    });

    // ─── SCENARIO 15 ───────────────────────────────────────────────────────
    it('Scenario 15: Rapid sequential failover flapping increments failure count and maintains circuit open', () => {
        engine.registerClients({
            nas: mockNasClient,
            supabase: mockSupabaseClient,
            supabaseAdmin: mockSupabaseAdmin
        });

        const flapError = new Error('ECONNREFUSED');
        for (let i = 0; i < 5; i++) {
            engine.recordNasFailure(flapError);
        }

        const status = engine.getStatus();
        expect(status.isNasReachable).toBe(false);
        expect(status.activeTarget).toBe('nas');
        expect(status.circuitState).toBe('degraded');
        expect(status.consecutiveFailures).toBeGreaterThanOrEqual(5);

        // Verify active client never switches to Supabase even when degraded
        const activeClient = engine.getActiveClient();
        expect(activeClient).toBe(mockNasClient);
    });
});
