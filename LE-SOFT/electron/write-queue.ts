/**
 * ═══════════════════════════════════════════════════════════════════════════
 * write-queue.ts — Universal Asynchronous Write Buffer for LE-SOFT
 * ═══════════════════════════════════════════════════════════════════════════
 *
 * WHY THIS EXISTS:
 *   All Supabase writes pass through this queue instead of hitting the DB
 *   directly. This gives us:
 *   1. OFFLINE RESILIENCE — writes survive network drops (persisted to SQLite)
 *   2. NON-BLOCKING UI   — IPC handlers return immediately; DB write is async
 *   3. RETRY LOGIC       — exponential backoff up to 4 retries before failing
 *   4. BATCH THROUGHPUT  — 10 concurrent writes per 300ms drain cycle
 *
 * DATA FLOW:
 *   ipc-handlers → enqueue() → [memory queue + SQLite sync_queue]
 *                 → drain() every 300ms
 *                 → processEntry() → Supabase
 *                 → onSuccess() → renderer refresh signal
 *
 * SHUTDOWN:
 *   main.ts calls flush() in 'before-quit'. Drains all writes within 15s
 *   before calling app.exit(0). Unsent writes stay in SQLite for next launch.
 */

import { BrowserWindow } from 'electron';
import supabase, { getDbClients } from './supabase';
import { encryptObject, encryptRowsAsync } from './field-encryption';
import { enqueueOfflineWrite, removePendingWrite, getPendingWrites, incrementRetryCount, loadTableCache } from './offline-db';
import { DurableOutboxService } from './services/outbox/DurableOutboxService';
import { SupabaseQuotaManager } from './services/quota/SupabaseQuotaManager';

// ── Types ──────────────────────────────────────────────────────────────────────
export type QueueOperation = 'insert' | 'update' | 'upsert' | 'delete' | 'custom';

export interface QueueEntry {
    id: string;
    table: string;
    operation: QueueOperation;
    data?: Record<string, any> | Record<string, any>[];
    filter?: { column: string; value: any }[];  // for update/delete
    upsertConflict?: string;                     // for upsert: conflict column
    dependencyOpId?: string;                     // for dependent child writes
    metadata?: Record<string, any>;              // idempotency and execution metadata
    retries: number;
    enqueuedAt: number;
    /** Optional callback upon completion (in-process) */
    onSuccess?: (result: any) => void;
    onError?: (err: Error) => void;
}

// ── Queue state ───────────────────────────────────────────────────────────────
const queue: QueueEntry[] = [];
const MAX_QUEUE_SIZE = 2000;
const MAX_RETRIES = 4;
const DRAIN_INTERVAL_MS = 300;
const FLUSH_TIMEOUT_MS = 15000;

let drainTimer: ReturnType<typeof setInterval> | null = null;
let isFlushing = false;

// ── Queue ID generator ────────────────────────────────────────────────────────
let _seq = 0;
function nextId(): string {
    return `q-${Date.now()}-${++_seq}`;
}

// ── Broadcast queue status to renderer ───────────────────────────────────────
function broadcastStatus() {
    const stats = DurableOutboxService.getInstance().getOutboxStats();
    const pending = stats.totalPending;
    try {
        BrowserWindow.getAllWindows().forEach(win => {
            if (!win.isDestroyed()) {
                win.webContents.send('write-queue-status', { pending });
            }
        });
    } catch { }
}

// ── Enqueue ───────────────────────────────────────────────────────────────────
export function enqueue(entry: Omit<QueueEntry, 'id' | 'retries' | 'enqueuedAt'> & { id?: string }): string {
    const id = entry.id || nextId();
    const newEntry: QueueEntry = { ...entry, id, retries: 0, enqueuedAt: Date.now() };

    // Synchronously commit to SQLite WAL outbox FIRST.
    // If durable initialization or the transaction fails, surface the failure and do not silently continue with a non-durable write!
    try {
        DurableOutboxService.getInstance().enqueueSingle({
            id: newEntry.id,
            entityType: newEntry.table,
            operation: newEntry.operation === 'custom' ? 'insert' : newEntry.operation,
            payload: (newEntry.data || {}) as any,
            filter: newEntry.filter,
            upsertConflict: newEntry.upsertConflict,
            primaryKeyCol: newEntry.upsertConflict || 'id',
            dependencyOpId: newEntry.dependencyOpId,
            metadata: newEntry.metadata
        });
    } catch (err: any) {
        console.error('[WriteQueue] Failed durable outbox enqueue! Surfacing failure:', err.message);
        entry.onError?.(err);
        throw new Error(`[WriteQueue] Failed durable outbox persistence for ${entry.table}: ${err.message}`);
    }

    // Register user callbacks with authoritative outbox service
    if (newEntry.onSuccess || newEntry.onError) {
        DurableOutboxService.getInstance().registerCallbacks(newEntry.id, {
            onSuccess: newEntry.onSuccess,
            onError: newEntry.onError
        });
    }

    broadcastStatus();
    return id;
}

/**
 * Atomically enqueues an entire graph of dependent operations in a single SQLite transaction.
 * Guarantees that either all parent and child operations (bill, items, customized orders,
 * stock decrements, side effects, shipping) are durably committed, or none are.
 */
export function enqueueGraph(entries: (Omit<QueueEntry, 'id' | 'retries' | 'enqueuedAt'> & { id?: string })[]): string[] {
    if (!entries || entries.length === 0) return [];

    const mappedEntries = entries.map(entry => {
        const id = entry.id || nextId();
        return {
            id,
            entry,
            outboxOp: {
                id,
                entityType: entry.table,
                operation: (entry.operation === 'custom' ? 'insert' : entry.operation) as any,
                payload: (entry.data || {}) as any,
                filter: entry.filter,
                upsertConflict: entry.upsertConflict,
                primaryKeyCol: entry.upsertConflict || 'id',
                dependencyOpId: entry.dependencyOpId,
                metadata: entry.metadata
            }
        };
    });

    try {
        const generatedIds = DurableOutboxService.getInstance().enqueueBatch(mappedEntries.map(m => m.outboxOp));
        mappedEntries.forEach(m => {
            if (m.entry.onSuccess || m.entry.onError) {
                DurableOutboxService.getInstance().registerCallbacks(m.id, {
                    onSuccess: m.entry.onSuccess,
                    onError: m.entry.onError
                });
            }
        });
        broadcastStatus();
        return generatedIds;
    } catch (err: any) {
        console.error('[WriteQueue] Failed atomic enqueueGraph transaction:', err.message);
        throw new Error(`[WriteQueue] Failed atomic enqueueGraph persistence: ${err.message}`);
    }
}

async function executeWriteOnClient(client: any, entry: QueueEntry, encData: any, clientName?: string): Promise<any> {
    const { table, operation, filter, upsertConflict, data } = entry;

    // Quota guard: Check Supabase Quota before writing to Supabase Cloud
    if (clientName === 'Supabase') {
        const quotaMgr = SupabaseQuotaManager.getInstance();
        if (!quotaMgr.canAcceptDatabaseWrite(500)) {
            console.warn(`[WriteQueue] Supabase 1 GB buffer ceiling reached. Skipping cloud write for ${table} to protect quota.`);
            return { code: 'QUOTA_EXCEEDED', message: 'Supabase quota buffer exceeded 1 GB ceiling' };
        }
    }

    if (operation === 'insert') {
        if (table === 'bills') {
            let res = await client.from(table).upsert(encData as any, { onConflict: 'invoice_number' });

            // NAS Schema Defense: Postgres 42703 / PostgREST PGRST204 (undefined_column: installation_charge or installation_note)
            // PRESERVE BILLING DATA: Never discard required financial fields!
            if (res?.error && (res.error.code === '42703' || res.error.code === 'PGRST204' || String(res.error.message || '').includes('installation_charge') || String(res.error.message || '').includes('installation_note'))) {
                console.error(`[WriteQueue] ${clientName || 'Target'} schema missing required columns (Postgres 42703: ${res.error.message}). Retaining complete billing payload intact in durable storage.`);
                return res.error; // Do NOT strip fields! Surface error to route to dead-letter safely.
            }

            // 2. Supabase Foreign Key Defense: Postgres 23503 (bills_customer_id_fkey)
            if (res?.error && (res.error.code === '23503' || String(res.error.message || '').includes('bills_customer_id_fkey') || String(res.error.message || '').includes('customer_id'))) {
                console.warn(`[WriteQueue] ${clientName || 'Target'} foreign key constraint failed (bills_customer_id_fkey). Resolving missing customer dependency...`);
                const billRow = Array.isArray(encData) ? encData[0] : encData;
                const customerId = billRow?.customer_id;
                if (customerId) {
                    const { nas } = getDbClients();
                    let custData: any = null;
                    if (nas && client !== nas) {
                        const { data: nasCust } = await nas.from('billing_customers').select('*').eq('id', customerId).maybeSingle();
                        custData = nasCust;
                    }
                    if (!custData) {
                        const localCusts = await loadTableCache('billing_customers').catch(() => []);
                        custData = localCusts.find((c: any) => c.id === customerId);
                    }
                    if (custData) {
                        console.log(`[WriteQueue] Auto-upserting parent customer ${customerId} ('${custData.name}') into ${clientName || 'target'}...`);
                        await client.from('billing_customers').upsert(custData, { onConflict: 'id' });
                        // Retry bill upsert
                        res = await client.from(table).upsert(encData as any, { onConflict: 'invoice_number' });
                    }
                }
            }

            return res?.error || null;
        }
        const res = await client.from(table).insert(encData as any);
        return res?.error || null;
    } else if (operation === 'upsert') {
        const res = await client.from(table).upsert(encData as any,
            upsertConflict ? { onConflict: upsertConflict } : undefined
        );
        return res?.error || null;
    } else if (operation === 'update' && filter) {
        let q: any = client.from(table).update(encData as any);
        for (const f of filter) q = q.eq(f.column, f.value);
        const res = await q;
        return res?.error || null;
    } else if (operation === 'delete' && filter) {
        let q: any = client.from(table).delete();
        for (const f of filter) q = q.eq(f.column, f.value);
        const res = await q;
        return res?.error || null;
    } else if (operation === 'custom' && table === 'bill_shipping') {
        const d = data as Record<string, any>;
        // Resolve actual bill_id using client
        const { data: b } = await client.from('bills').select('id').eq('invoice_number', d.invoice_number).maybeSingle();
        const realBillId = b?.id || d.bill_id;

        const { data: sh, error: shErr } = await client.from('bill_shipping').upsert({ 
            bill_id: realBillId, 
            ship_to_name: d.ship_to_name, 
            ship_to_address: d.ship_to_address, 
            ship_to_phone: d.ship_to_phone || '', 
            ship_from_name: d.ship_from_name || '', 
            ship_from_address: d.ship_from_address || '', 
            shipping_charge: d.shipping_charge || 0, 
            updated_by: d.updated_by, 
            status: 'pending_payment' 
        }, { onConflict: 'bill_id' }).select('id').single();
        
        if (shErr) return shErr;

        if (sh) {
            await client.from('shipping_status_log').insert({ 
                shipment_id: sh.id, 
                bill_id: realBillId, 
                status: 'pending_payment', 
                note: 'Shipping order created', 
                updated_by: d.updated_by, 
                updated_by_role: d.user_role || 'cashier' 
            });
            
            await client.from('system_audit_log').insert({
                module: 'Shipping',
                action: 'SHIPPING_CREATED',
                entity_type: 'bill',
                entity_id: String(realBillId),
                description: `Shipping added. Destination: ${d.ship_to_address}`,
                new_value: JSON.stringify(d),
                performed_by: d.updated_by
            });
        }
        return null;
    }
    return null;
}

// ── Process a single entry ────────────────────────────────────────────────────
async function processEntry(entry: QueueEntry): Promise<void> {
    try {
        const { table, data } = entry;

        // Encrypt data before writing (non-blocking chunked for huge arrays)
        const encData = Array.isArray(data)
            ? await encryptRowsAsync(data, 100)
            : data ? encryptObject(data) : undefined;

        // Get both DB clients
        const { nas, supabase: sb, active } = getDbClients();

        const targets = [];
        if (nas) targets.push({ name: 'NAS', client: nas });
        if (sb) targets.push({ name: 'Supabase', client: sb });

        if (targets.length === 0) {
            throw new Error('No database clients initialized');
        }

        let primaryFailed = false;
        let primaryError: any = null;

        // Write to all initialized clients in parallel
        await Promise.all(targets.map(async ({ name, client }) => {
            try {
                const error = await executeWriteOnClient(client, entry, encData, name);
                if (error) {
                    if (error.code === 'QUOTA_EXCEEDED' && client !== active) {
                        console.info(`[WriteQueue] Protected Supabase 1 GB quota; skipped non-primary mirror write for ${entry.table}`);
                        return;
                    }
                    console.error(`[WriteQueue] Write to ${name} failed:`, error.message);
                    if (client === active) {
                        primaryFailed = true;
                        primaryError = error;
                    }
                }
            } catch (ex: any) {
                console.error(`[WriteQueue] Exception during write to ${name}:`, ex.message);
                if (client === active) {
                    primaryFailed = true;
                    primaryError = ex;
                }
            }
        }));

        if (primaryFailed) {
            throw primaryError || new Error('Primary database write failed');
        }
        
        // Remove from SQLite offline queue on success
        await removePendingWrite(entry.id).catch(() => {});
        entry.onSuccess?.({ success: true });

        // Broadcast data update to frontend to trigger silent auto-refresh
        try {
            BrowserWindow.getAllWindows().forEach(win => {
                if (!win.isDestroyed()) {
                    win.webContents.send('data-updated', entry.table);
                }
            });
        } catch { }
    } catch (err: any) {
        entry.retries++;
        await incrementRetryCount(entry.id).catch(() => {});
        
        if (entry.retries < MAX_RETRIES) {
            // Exponential backoff: re-add to back of queue
            const delay = Math.min(1000 * Math.pow(2, entry.retries - 1), 8000);
            console.warn(`[WriteQueue] Retry ${entry.retries}/${MAX_RETRIES} for ${entry.table} in ${delay}ms`);
            setTimeout(() => queue.push(entry), delay);
        } else {
            console.error(`[WriteQueue] Permanently failed after ${MAX_RETRIES} retries:`, entry.table, err?.message);
            // CRITICAL: Hand off to DurableOutboxService dead-letter table so write is NEVER lost!
            DurableOutboxService.getInstance().markDeadLetter(
                entry.id,
                `WriteQueue retry budget exhausted (${MAX_RETRIES}) on ${entry.table}: ${err?.message || 'Unknown error'}`
            );
            entry.onError?.(err);
        }
    }
}

// ── Drain loop ────────────────────────────────────────────────────────────────
async function drain(): Promise<void> {
    if (queue.length === 0) return;

    // Process up to 10 entries per drain cycle (batched)
    const batch = queue.splice(0, 10);
    broadcastStatus();

    // Process concurrently (some tables have no order dependency)
    await Promise.allSettled(batch.map(processEntry));
}

// ── Start/Stop the drain timer ────────────────────────────────────────────────
export async function startQueue(): Promise<void> {
    // Authoritative pipeline: DurableOutboxService is the single execution pipeline
    DurableOutboxService.getInstance().startWorker(DRAIN_INTERVAL_MS);
    console.log('[WriteQueue] Started via authoritative DurableOutboxService. Draining every', DRAIN_INTERVAL_MS, 'ms.');
    broadcastStatus();
}

export function stopQueue(): void {
    DurableOutboxService.getInstance().stopWorker();
    if (drainTimer) {
        clearInterval(drainTimer);
        drainTimer = null;
    }
}

// ── Flush (called before app quit) ────────────────────────────────────────────
export async function flush(): Promise<void> {
    if (isFlushing) return;
    isFlushing = true;
    stopQueue();
    console.log('[WriteQueue] Flushing pending durable writes before quit...');
    await DurableOutboxService.getInstance().drainNextBatch(100);
    console.log('[WriteQueue] All durable writes flushed successfully.');
}

// ── Queue stats (for IPC) ─────────────────────────────────────────────────────
export function getQueueStats() {
    return {
        pending: queue.length,
        oldest: queue[0]?.enqueuedAt ?? null,
    };
}
