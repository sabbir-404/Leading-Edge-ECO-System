import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DurableOutboxService } from '../../electron/services/outbox/DurableOutboxService';
import { clearEncryptionKey, encryptObject } from '../../electron/field-encryption';

describe('Durable outbox data-integrity regressions', () => {
    const outbox = DurableOutboxService.getInstance();

    beforeEach(() => {
        vi.stubEnv('LE_FIELD_ENCRYPTION_KEY', 'outbox-integrity-test-workspace-key-2026');
        clearEncryptionKey();
    });

    afterEach(() => {
        clearEncryptionKey();
        vi.unstubAllEnvs();
        vi.restoreAllMocks();
    });

    it('routes bill_shipping updates through UPDATE and preserves the requested status', async () => {
        let updatedPayload: any;
        const builder: any = {
            update: vi.fn((payload: any) => { updatedPayload = payload; return builder; }),
            eq: vi.fn(() => builder),
            select: vi.fn().mockResolvedValue({ data: [{ id: 22 }], error: null }),
            upsert: vi.fn()
        };
        const client: any = { from: vi.fn(() => builder) };

        const result = await outbox.executeOnClient(
            client,
            'bill_shipping',
            'update',
            { status: 'shipped', shipping_charge: 450 },
            'id',
            [{ column: 'id', value: 22 }]
        );

        expect(result.success).toBe(true);
        expect(builder.update).toHaveBeenCalledTimes(1);
        expect(updatedPayload.status).toBe('shipped');
        expect(builder.upsert).not.toHaveBeenCalled();
    });

    it('routes bill_shipping deletes through DELETE instead of recreating a pending shipment', async () => {
        const builder: any = {
            delete: vi.fn(() => builder),
            eq: vi.fn(() => builder),
            select: vi.fn().mockResolvedValue({ data: [{ id: 22 }], error: null }),
            upsert: vi.fn()
        };
        const client: any = { from: vi.fn(() => builder) };

        const result = await outbox.executeOnClient(
            client,
            'bill_shipping',
            'delete',
            { id: 22 },
            'id',
            [{ column: 'id', value: 22 }]
        );

        expect(result.success).toBe(true);
        expect(builder.delete).toHaveBeenCalledTimes(1);
        expect(builder.upsert).not.toHaveBeenCalled();
    });

    it('preserves explicit shipping status on an insert/upsert and strips invoice lookup metadata', async () => {
        const lookup: any = {
            select: vi.fn(() => lookup),
            eq: vi.fn(() => lookup),
            maybeSingle: vi.fn().mockResolvedValue({ data: { id: 51 }, error: null })
        };
        let writtenPayload: any;
        const shippingResult: any = {
            maybeSingle: vi.fn().mockResolvedValue({ data: { id: 82 }, error: null })
        };
        const shipping: any = {
            upsert: vi.fn((payload: any) => { writtenPayload = payload; return { select: vi.fn(() => shippingResult) }; })
        };
        const client: any = {
            from: vi.fn((table: string) => table === 'bills' ? lookup : shipping)
        };

        const result = await outbox.executeOnClient(
            client,
            'bill_shipping',
            'insert',
            { invoice_number: 'INV-51', status: 'shipped', ship_to_name: 'Client' },
            'id'
        );

        expect(result.success).toBe(true);
        expect(writtenPayload.bill_id).toBe(51);
        expect(writtenPayload.status).toBe('shipped');
        expect(writtenPayload.invoice_number).toBeUndefined();
    });

    it('refuses a partial bill-item retry without deleting existing invoice rows', async () => {
        const query: any = {
            select: vi.fn(() => query),
            eq: vi.fn().mockResolvedValue({ data: [{ id: 1 }], error: null }),
            delete: vi.fn()
        };
        const insert = vi.fn();
        const client: any = {
            from: vi.fn(() => ({
                ...query,
                select: query.select,
                eq: query.eq,
                delete: query.delete,
                insert
            }))
        };

        const result = await outbox.executeOnClient(
            client,
            'bill_items',
            'insert',
            [{ bill_id: 12, product_id: 1 }, { bill_id: 12, product_id: 2 }],
            'id'
        );

        expect(result.success).toBe(false);
        expect(String(result.error?.message)).toContain('Refusing destructive replacement');
        expect(query.delete).not.toHaveBeenCalled();
        expect(insert).not.toHaveBeenCalled();
    });

    it('deduplicates MAKE orders by the stable outbox operation ID, not encrypted description', async () => {
        let storedOrder: { id: number; outbox_operation_id: string } | null = null;
        let insertedPayload: any = null;
        const duplicateLookup = vi.fn(() => ({
            maybeSingle: vi.fn().mockResolvedValue({ data: storedOrder, error: null })
        }));
        const lookupSelection: any = {
            eq: vi.fn((column: string, value: any) => {
                expect(column).toBe('outbox_operation_id');
                expect(value).toBe('make-order-operation-17');
                return duplicateLookup();
            })
        };
        const lookupBuilder: any = { select: vi.fn(() => lookupSelection) };
        const insertBuilder: any = {
            insert: vi.fn((payload: any) => {
                insertedPayload = payload;
                storedOrder = { id: 97, outbox_operation_id: payload.outbox_operation_id };
                return {
                    select: vi.fn(() => ({
                        maybeSingle: vi.fn().mockResolvedValue({ data: { id: 97 }, error: null })
                    }))
                };
            })
        };
        const client: any = {
            from: vi.fn()
                .mockReturnValueOnce(lookupBuilder)
                .mockReturnValueOnce(insertBuilder)
                .mockReturnValueOnce(lookupBuilder)
        };

        const execute = () => outbox.executeOnClient(
            client,
            'make_orders',
            'insert',
            { bill_id: 51, description: 'Custom desk' },
            'id',
            null,
            null,
            'make-order-operation-17'
        );

        const first = await execute();
        expect(first.success).toBe(true);
        expect(first.resolvedId).toBe('97');
        expect(insertedPayload.outbox_operation_id).toBe('make-order-operation-17');

        const retry = await execute();
        expect(retry.success).toBe(true);
        expect(retry.resolvedId).toBe('97');
        expect(retry.affectedRows).toBe(0);
        expect(insertBuilder.insert).toHaveBeenCalledTimes(1);
        expect(duplicateLookup).toHaveBeenCalledTimes(2);
    });

    it('gracefully falls back when TrueNAS/PostgREST lacks outbox_operation_id (pre-094 schema)', async () => {
        const insertedPayloads: any[] = [];
        const client: any = {
            from: vi.fn((table: string) => {
                expect(table).toBe('make_orders');
                return {
                    select: vi.fn(() => ({
                        eq: vi.fn((col: string) => ({
                            maybeSingle: vi.fn().mockResolvedValue(
                                col === 'outbox_operation_id'
                                    ? {
                                          data: null,
                                          error: {
                                              code: '42703',
                                              message: 'column make_orders.outbox_operation_id does not exist',
                                          },
                                      }
                                    : { data: null, error: null }
                            ),
                        })),
                    })),
                    insert: vi.fn((payload: any) => {
                        insertedPayloads.push(payload);
                        return {
                            select: vi.fn(() => ({
                                maybeSingle: vi.fn().mockResolvedValue({ data: { id: 412 }, error: null }),
                            })),
                        };
                    }),
                };
            }),
        };

        const result = await outbox.executeOnClient(
            client,
            'make_orders',
            'insert',
            { order_number: 'MAKE-PRE094-1', furniture_name: 'Desk', customer_name: 'Acme' },
            'id',
            null,
            null,
            'make-order-pre094-op'
        );

        expect(result.success).toBe(true);
        expect(result.resolvedId).toBe('412');
        expect(insertedPayloads).toHaveLength(1);
        expect(insertedPayloads[0].outbox_operation_id).toBeUndefined();
    });

    it('sets a future retry time with bounded exponential backoff', () => {
        const id = `retry-backoff-${Date.now()}-${Math.random().toString(36).slice(2)}`;
        outbox.enqueueSingle({
            id,
            entityType: 'test_entity',
            operation: 'insert',
            payload: { test: true },
            target: 'supabase',
            maxRetries: 10
        });

        const before = Date.now();
        (outbox as any).incrementRetry(id, 0, 10);
        const row = (outbox as any).db
            .prepare('SELECT * FROM outbox_operations WHERE id = ?')
            .get(id);

        expect(row.retry_count).toBe(1);
        expect(row.next_attempt_at).toBeGreaterThanOrEqual(before + 1000);
        expect(row.next_attempt_at).toBeLessThanOrEqual(before + 1500);

        const eligible = (outbox as any).db.prepare(
            "SELECT * FROM outbox_operations WHERE status IN ('pending', 'buffered_supabase', 'cleanup_pending') AND next_attempt_at <= ? ORDER BY created_at ASC LIMIT ?"
        ).all(Date.now(), 100);
        expect(eligible.some((item: any) => item.id === id)).toBe(false);
    });

    it('deduplicates pre-094 make_orders retries without order_number despite random-IV encrypted description', async () => {
        const storedRows: any[] = [];
        const makeOrdersInsert = vi.fn((payload: any) => {
            const newId = 700 + storedRows.length + 1;
            storedRows.push({ id: newId, ...payload });
            return {
                select: vi.fn(() => ({
                    maybeSingle: vi.fn().mockResolvedValue({ data: { id: newId }, error: null }),
                })),
            };
        });

        const client: any = {
            from: vi.fn(() => {
                const state: any = { eqs: [] as Array<[string, any]> };
                const builder: any = {
                    select: vi.fn(() => builder),
                    eq: vi.fn((col: string, val: any) => {
                        state.eqs.push([col, val]);
                        return builder;
                    }),
                    limit: vi.fn(() => builder),
                    insert: makeOrdersInsert,
                    maybeSingle: vi.fn(async () => {
                        if (state.eqs.some(([c]) => c === 'outbox_operation_id')) {
                            return {
                                data: null,
                                error: { code: '42703', message: 'column make_orders.outbox_operation_id does not exist' },
                            };
                        }
                        const filtered = storedRows.filter((row) => state.eqs.every(([c, v]) => row[c] === v));
                        return { data: filtered[0] || null, error: null };
                    }),
                    then: (resolve: (val: any) => unknown) => {
                        const filtered = storedRows.filter((row) => state.eqs.every(([c, v]) => row[c] === v));
                        return Promise.resolve({ data: filtered, error: null }).then(resolve);
                    },
                };
                return builder;
            }),
        };

        // First attempt without order_number: encrypts description with random IV & inserts once
        const payloadA = {
            bill_id: 91,
            furniture_name: 'Executive Desk',
            customer_name: 'Alice Client',
            quantity: 2,
            description: 'Custom Walnut Top 1800x800',
        };
        const first = await outbox.executeOnClient(client, 'make_orders', 'insert', payloadA, 'id', null, null, 'pre094-op-a');
        expect(first.success).toBe(true);
        expect(first.resolvedId).toBe('701');
        expect(String(storedRows[0].description).startsWith('e3:')).toBe(true);

        // Retry of SAME payload: random IV produces a different e3: string, but pre-094 lookup decrypts & matches!
        const retry = await outbox.executeOnClient(client, 'make_orders', 'insert', payloadA, 'id', null, null, 'pre094-op-a');
        expect(retry.success).toBe(true);
        expect(retry.resolvedId).toBe('701');
        expect(retry.affectedRows).toBe(0);
        expect(makeOrdersInsert).toHaveBeenCalledTimes(1);

        // Distinct custom order under the SAME bill_id must NOT be falsely deduplicated
        const payloadB = {
            bill_id: 91,
            furniture_name: 'Executive Desk',
            customer_name: 'Alice Client',
            quantity: 2,
            description: 'Custom White Ash Side Credenza',
        };
        const distinctInsert = await outbox.executeOnClient(client, 'make_orders', 'insert', payloadB, 'id', null, null, 'pre094-op-b');
        expect(distinctInsert.success).toBe(true);
        expect(distinctInsert.resolvedId).toBe('702');
        expect(makeOrdersInsert).toHaveBeenCalledTimes(2);
    });

    it('keeps bounded varchar columns like color_name within PostgreSQL column limits', () => {
        const encryptedItem = encryptObject({
            order_id: 42,
            color_name: 'Custom Burnished Smoked Walnut Shade 2026', // 42 chars: e3: would exceed varchar(100)
            color_code: 'BSW-2026-01',
            fabric_color: 'Slate Grey',
            wood_finish: 'Matte Satin',
            size_dimensions: '1800x800x750mm',
            spec_code: 'SP-099',
            product_code: '2300',
            designer_notes: 'Apply two coats of sealer',
        });

        expect(encryptedItem.color_name).toBe('Custom Burnished Smoked Walnut Shade 2026');
        expect(encryptedItem.color_name.length).toBeLessThanOrEqual(100);
        expect(encryptedItem.color_code).toBe('BSW-2026-01');
        expect(encryptedItem.fabric_color).toBe('Slate Grey');
        expect(encryptedItem.wood_finish).toBe('Matte Satin');
        expect(encryptedItem.size_dimensions).toBe('1800x800x750mm');
        expect(encryptedItem.spec_code).toBe('SP-099');
        expect(encryptedItem.product_code).toBe('2300');
        expect(String(encryptedItem.designer_notes).startsWith('e3:')).toBe(true);
    });
});
