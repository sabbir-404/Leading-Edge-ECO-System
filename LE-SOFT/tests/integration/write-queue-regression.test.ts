import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const mockEnqueueSingle = vi.fn();
const mockEnqueueBatch = vi.fn();
const mockRegisterCallbacks = vi.fn();
const mockMarkDeadLetter = vi.fn();
const mockGetOutboxStats = vi.fn(() => ({ totalPending: 0 }));

const mockNasFrom = vi.fn();
let mockNasClient: any = { from: mockNasFrom };

vi.mock('electron', () => ({
    app: { getPath: () => '/tmp/lesoft-wq-test', isPackaged: false },
    BrowserWindow: { getAllWindows: () => [] },
}));

vi.mock('../../electron/supabase', () => ({
    default: { from: vi.fn() },
    getDbClients: () => ({ nas: mockNasClient, supabase: null, active: mockNasClient }),
}));

vi.mock('../../electron/field-encryption', () => ({
    encryptObject: (obj: Record<string, any>) => ({ ...obj }),
    encryptRowsAsync: async (rows: Record<string, any>[]) => rows.map((r) => ({ ...r })),
}));

vi.mock('../../electron/offline-db', () => ({
    enqueueOfflineWrite: vi.fn(),
    removePendingWrite: vi.fn(async () => {}),
    getPendingWrites: vi.fn(async () => []),
    incrementRetryCount: vi.fn(async () => {}),
    loadTableCache: vi.fn(async () => []),
}));

vi.mock('../../electron/services/outbox/DurableOutboxService', () => ({
    DurableOutboxService: {
        getInstance: () => ({
            enqueueSingle: mockEnqueueSingle,
            enqueueBatch: mockEnqueueBatch,
            registerCallbacks: mockRegisterCallbacks,
            markDeadLetter: mockMarkDeadLetter,
            getOutboxStats: mockGetOutboxStats,
            startWorker: vi.fn(),
            stopWorker: vi.fn(),
            drainNextBatch: vi.fn(async () => {}),
        }),
    },
}));

vi.mock('../../electron/services/quota/SupabaseQuotaManager', () => ({
    SupabaseQuotaManager: { getInstance: () => ({}) },
}));

import { enqueue, enqueueGraph, _processEntryForTesting, type QueueEntry } from '../../electron/write-queue';

describe('write-queue regression tests', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        mockNasClient = { from: mockNasFrom };
        mockEnqueueBatch.mockImplementation((ops: any[]) => ops.map((o) => o.id));
    });

    afterEach(() => {
        vi.useRealTimers();
    });

    it('routes primary client exceptions through retry/dead-letter without ReferenceError', async () => {
        mockNasFrom.mockImplementation(() => ({
            insert: () => {
                throw new Error('simulated primary transport exception');
            },
        }));

        const onError = vi.fn();
        const entry: QueueEntry = {
            id: 'op-ex-1',
            table: 'vouchers',
            operation: 'insert',
            data: { voucher_no: 'V-001', amount: 1500 },
            retries: 3, // Next failure reaches MAX_RETRIES (4) and routes to dead-letter
            enqueuedAt: Date.now(),
            onError,
        };

        await _processEntryForTesting(entry);

        expect(mockMarkDeadLetter).toHaveBeenCalledTimes(1);
        expect(mockMarkDeadLetter).toHaveBeenCalledWith(
            'op-ex-1',
            expect.stringContaining('simulated primary transport exception')
        );
        expect(onError).toHaveBeenCalledTimes(1);
        expect(onError.mock.calls[0][0].message).toContain('simulated primary transport exception');
    });

    it('preserves FIFO dependency ordering and idempotency metadata in enqueueGraph', () => {
        const ids = enqueueGraph([
            {
                id: 'bill-parent-1',
                table: 'bills',
                operation: 'insert',
                data: { invoice_number: 'INV-1001', grand_total: 2500 },
                metadata: { idempotencyKey: 'idem-bill-1001' },
            },
            {
                id: 'bill-item-1',
                table: 'bill_items',
                operation: 'insert',
                data: { bill_id: 1, product_id: 10, quantity: 2 },
                dependencyOpId: 'bill-parent-1',
                metadata: { idempotencyKey: 'idem-item-1001' },
            },
        ]);

        expect(ids).toEqual(['bill-parent-1', 'bill-item-1']);
        expect(mockEnqueueBatch).toHaveBeenCalledTimes(1);
        const batchArg = mockEnqueueBatch.mock.calls[0][0];
        expect(batchArg).toHaveLength(2);
        expect(batchArg[0].id).toBe('bill-parent-1');
        expect(batchArg[0].dependencyOpId).toBeUndefined();
        expect(batchArg[1].id).toBe('bill-item-1');
        expect(batchArg[1].dependencyOpId).toBe('bill-parent-1');
        expect(batchArg[0].metadata).toEqual({ idempotencyKey: 'idem-bill-1001' });
    });

    it('fails closed when durable outbox persistence throws during enqueue', () => {
        mockEnqueueSingle.mockImplementationOnce(() => {
            throw new Error('SQLITE_FULL');
        });
        const onError = vi.fn();

        expect(() =>
            enqueue({
                id: 'fail-durable-1',
                table: 'bills',
                operation: 'insert',
                data: { invoice_number: 'INV-FAIL' },
                onError,
            })
        ).toThrow(/Failed durable outbox persistence for bills: SQLITE_FULL/);
        expect(onError).toHaveBeenCalledTimes(1);
    });
});
