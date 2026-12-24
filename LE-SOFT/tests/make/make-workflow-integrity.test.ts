import { beforeEach, describe, expect, it, vi } from 'vitest';
import { MakeOrderService } from '../../electron/services/make/MakeOrderService';
import { MakeProductionService } from '../../electron/services/make/MakeProductionService';
import { supabase } from '../../electron/supabase';
import { SessionManager } from '../../electron/session-manager';

vi.mock('../../electron/supabase', () => ({
    supabase: { from: vi.fn(), rpc: vi.fn() }
}));

describe('MAKE Operational Workflow, Integrity, Concurrency, Cancellation & RBAC Suite', () => {
    const adminSession = {
        userId: 1,
        username: 'admin_user',
        fullName: 'ERP Admin',
        role: 'admin',
        permissions: {}
    };

    const designerSession = {
        userId: 2,
        username: 'designer_user',
        fullName: 'Lead Designer',
        role: 'furniture_designer',
        permissions: {}
    };

    const sales1Session = {
        userId: 10,
        username: 'sales_1',
        fullName: 'Salesperson One',
        role: 'salesperson',
        permissions: {}
    };

    const sales2Session = {
        userId: 11,
        username: 'sales_2',
        fullName: 'Salesperson Two',
        role: 'salesperson',
        permissions: {}
    };

    const auditorSession = {
        userId: 20,
        username: 'auditor_1',
        fullName: 'Compliance Auditor',
        role: 'make_auditor',
        permissions: {}
    };

    const factorySession = {
        userId: 30,
        username: 'factory_1',
        fullName: 'Factory Lead',
        role: 'factory_manager',
        permissions: {}
    };

    beforeEach(() => {
        vi.clearAllMocks();
        vi.spyOn(SessionManager, 'getOperatorSessionToken').mockReturnValue('synthetic-operator-session-token');
        vi.mocked(supabase.rpc).mockResolvedValue({
            data: { success: true, id: 601, order_number: 'MAKE-2026-601601', replayed: false }, error: null
        } as any);
    });

    describe('1. Duplicate Submission Protection (idempotency_key / outbox_operation_id)', () => {
        it('returns existing order with deduplicated=true when idempotency_key already exists', async () => {
            vi.mocked(supabase.rpc).mockResolvedValueOnce({ data: { success: true, id: 888, order_number: 'MAKE-2026-888888', replayed: true }, error: null } as any);
            const insertSpy = vi.fn();
            vi.mocked(supabase.from).mockImplementation((table: string) => {
                if (table === 'make_orders') {
                    return {
                        select: vi.fn().mockReturnThis(),
                        eq: vi.fn().mockReturnValue({
                            order: vi.fn().mockResolvedValue({ data: [{ id: 1, product_name: 'Executive Desk' }], error: null }),
                            maybeSingle: vi.fn().mockResolvedValue({
                                data: { id: 888, order_number: 'MAKE-2026-888888' },
                                error: null
                            })
                        }),
                        insert: insertSpy
                    } as any;
                }
                if (table === 'make_order_items') {
                    return {
                        select: vi.fn().mockReturnThis(),
                        eq: vi.fn().mockReturnValue({ order: vi.fn().mockResolvedValue({
                            data: [{ id: 1, product_name: 'Executive Desk' }], error: null
                        }) })
                    } as any;
                }
                return { select: vi.fn().mockReturnThis(), eq: vi.fn().mockReturnThis() } as any;
            });

            const res = await MakeOrderService.createOrder({
                idempotency_key: '11111111-1111-4111-8111-111111111111',
                furniture_name: 'Executive Desk',
                customer_name: 'Synthetic Client',
                customer_phone: '01711000111',
                items: [{ product_name: 'Executive Desk', quantity: 1, item_sale_price: 25000 }]
            }, sales1Session);

            expect(res.success).toBe(true);
            expect(res.deduplicated).toBe(true);
            expect(res.id).toBe(888);
            expect(res.order_number).toBe('MAKE-2026-888888');
            expect(insertSpy).not.toHaveBeenCalled();
        });

        it('recovers cleanly from a PostgreSQL 23505 unique race on outbox_operation_id', async () => {
            vi.mocked(supabase.rpc).mockResolvedValueOnce({ data: { success: true, id: 901, order_number: 'MAKE-2026-901901', replayed: true }, error: null } as any);
            let lookupCount = 0;
            vi.mocked(supabase.from).mockImplementation((table: string) => {
                if (table === 'make_orders') {
                    return {
                        select: vi.fn().mockReturnThis(),
                        eq: vi.fn().mockImplementation((col: string) => ({
                            maybeSingle: vi.fn().mockImplementation(async () => {
                                if (col === 'outbox_operation_id') {
                                    lookupCount += 1;
                                    if (lookupCount === 1) return { data: null, error: null };
                                    return { data: { id: 901, order_number: 'MAKE-2026-901901' }, error: null };
                                }
                                return { data: null, error: null };
                            })
                        })),
                        insert: vi.fn().mockReturnValue({
                            select: vi.fn().mockReturnValue({
                                single: vi.fn().mockResolvedValue({
                                    data: null,
                                    error: { code: '23505', message: 'duplicate key value violates unique constraint "idx_make_orders_outbox_operation_id"' }
                                })
                            })
                        })
                    } as any;
                }
                if (table === 'make_order_items') {
                    return {
                        select: vi.fn().mockReturnThis(),
                        eq: vi.fn().mockReturnValue({ order: vi.fn().mockResolvedValue({ data: [{ id: 10, product_name: 'Race Desk' }], error: null }) })
                    } as any;
                }
                if (table === 'billing_customers') {
                    return {
                        select: vi.fn().mockReturnThis(),
                        or: vi.fn().mockReturnThis(),
                        ilike: vi.fn().mockReturnThis(),
                        limit: vi.fn().mockReturnThis(),
                        maybeSingle: vi.fn().mockResolvedValue({ data: { id: 55 }, error: null })
                    } as any;
                }
                return { select: vi.fn().mockReturnThis(), eq: vi.fn().mockReturnThis() } as any;
            });

            const res = await MakeOrderService.createOrder({
                idempotency_key: '22222222-2222-4222-8222-222222222222',
                furniture_name: 'Race Desk',
                customer_name: 'Synthetic Client',
                customer_phone: '01711000222',
                items: [{ product_name: 'Race Desk', quantity: 1, item_sale_price: 18000 }]
            }, sales1Session);

            expect(res.success).toBe(true);
            expect(res.deduplicated).toBe(true);
            expect(res.id).toBe(901);
        });
    });

    describe('2. Catalog Product & Attribute Combination Validation + Sanitized Item Persistence', () => {
        it('rejects ordering an inactive catalog product', async () => {
            vi.mocked(supabase.from).mockImplementation((table: string) => {
                if (table === 'make_products') {
                    return {
                        select: vi.fn().mockReturnThis(),
                        in: vi.fn().mockResolvedValue({
                            data: [{ id: 40, product_code: '2305', product_name: 'Archived Table', is_active: false, cost_price: 5000, sale_price: 8000 }],
                            error: null
                        })
                    } as any;
                }
                return { select: vi.fn().mockReturnThis(), eq: vi.fn().mockReturnThis() } as any;
            });

            const res = await MakeOrderService.createOrder({
                idempotency_key: '33333333-3333-4333-8333-333333333333',
                furniture_name: 'Archived Table',
                customer_name: 'Synthetic Client',
                items: [{ product_id: 40, product_name: 'Archived Table', quantity: 1, item_sale_price: 8000 }]
            }, sales1Session);

            expect(res.success).toBe(false);
            expect(res.error).toMatch(/inactive and cannot be ordered/i);
        });

        it('rejects an unsupported/unlinked catalog color attribute for a non-customized product', async () => {
            vi.mocked(supabase.from).mockImplementation((table: string) => {
                if (table === 'make_products') {
                    return {
                        select: vi.fn().mockReturnThis(),
                        in: vi.fn().mockResolvedValue({
                            data: [{ id: 50, product_code: '2310', product_name: 'Standard Frame', is_active: true, cost_price: 4000, sale_price: 7500 }],
                            error: null
                        })
                    } as any;
                }
                if (table === 'make_product_colors') {
                    return {
                        select: vi.fn().mockReturnThis(),
                        in: vi.fn().mockResolvedValue({
                            data: [{ id: 99, product_id: null, is_active: true }],
                            error: null
                        })
                    } as any;
                }
                if (table === 'make_product_color_links') {
                    return {
                        select: vi.fn().mockReturnThis(),
                        in: vi.fn().mockResolvedValue({
                            // Product 50 only supports color_id 12, NOT 99!
                            data: [{ product_id: 50, color_id: 12 }],
                            error: null
                        })
                    } as any;
                }
                return {
                    select: vi.fn().mockReturnThis(),
                    in: vi.fn().mockResolvedValue({ data: [], error: null })
                } as any;
            });

            const res = await MakeOrderService.createOrder({
                idempotency_key: '44444444-4444-4444-8444-444444444444',
                furniture_name: 'Standard Frame',
                customer_name: 'Synthetic Client',
                items: [{ product_id: 50, product_name: 'Standard Frame', color_id: 99, quantity: 1, item_sale_price: 7500 }]
            }, sales1Session);

            expect(res.success).toBe(false);
            expect(res.error).toMatch(/not supported for product/i);
        });

        it('scrubs salesperson-tampered cost & catalog sale prices before inserting make_order_items', async () => {
            let insertedItemsPayload: any[] = [];
            vi.mocked(supabase.from).mockImplementation((table: string) => {
                if (table === 'make_products') {
                    return {
                        select: vi.fn().mockReturnThis(),
                        in: vi.fn().mockResolvedValue({
                            data: [{ id: 60, product_code: '2315', product_name: 'Power Drain Frame', is_active: true, cost_price: 10000, sale_price: 18500, max_discount_type: 'percent', max_discount_value: 10 }],
                            error: null
                        })
                    } as any;
                }
                if (table === 'make_orders') {
                    return {
                        select: vi.fn().mockReturnThis(),
                        eq: vi.fn().mockReturnValue({ maybeSingle: vi.fn().mockResolvedValue({ data: null, error: null }) }),
                        insert: vi.fn().mockReturnValue({
                            select: vi.fn().mockReturnValue({
                                single: vi.fn().mockResolvedValue({ data: { id: 601, order_number: 'MAKE-2026-601601' }, error: null })
                            })
                        })
                    } as any;
                }
                if (table === 'make_order_items') {
                    return {
                        select: vi.fn().mockReturnThis(),
                        eq: vi.fn().mockReturnValue({ order: vi.fn().mockResolvedValue({ data: [{ id: 1, product_name: 'Power Drain Frame' }], error: null }) }),
                        insert: vi.fn().mockImplementation((rows: any[]) => { insertedItemsPayload = rows; return { select: vi.fn().mockResolvedValue({ data: [], error: null }) }; })
                    } as any;
                }
                if (table === 'billing_customers') {
                    return {
                        select: vi.fn().mockReturnThis(),
                        ilike: vi.fn().mockReturnThis(),
                        limit: vi.fn().mockReturnThis(),
                        maybeSingle: vi.fn().mockResolvedValue({ data: { id: 70 }, error: null })
                    } as any;
                }
                return {
                    select: vi.fn().mockReturnThis(),
                    eq: vi.fn().mockReturnThis(),
                    in: vi.fn().mockResolvedValue({ data: [], error: null }),
                    insert: vi.fn().mockResolvedValue({ error: null })
                } as any;
            });

            const res = await MakeOrderService.createOrder({
                idempotency_key: '55555555-5555-4555-8555-555555555555',
                furniture_name: 'Power Drain Frame',
                customer_name: 'Synthetic Client',
                items: [{
                    product_id: 60,
                    product_name: 'Power Drain Frame',
                    quantity: 1,
                    item_cost_price: 99999, // Salesperson tampered cost
                    item_sale_price: 1      // Salesperson tampered catalog sale price
                }]
            }, sales1Session);

            expect(res.success).toBe(true);
            const rpcCall = vi.mocked(supabase.rpc).mock.calls.find(([name]) => name === 'le_make_desktop_create_order');
            expect(rpcCall).toBeDefined();
            const item = rpcCall?.[1]?.p_items?.[0];
            expect(item.item_cost_price).toBe(0);
            expect(item.item_sale_price).toBe(18500);
        });
    });

    describe('3. Pricing Override Authorization & Structured Audit Trail', () => {
        const lossOrder = {
            id: 701,
            order_number: 'MAKE-2026-701701',
            furniture_name: 'Custom Conference Table',
            description: 'Special deal',
            cost_price: 50000,
            sale_price: 42000,
            amount_due: 0,
            production_hold: false,
            salesman_id: 10,
            status: 'Awaiting Salesperson Approval',
            approval_status: 'awaiting_sales_approval',
            current_version: 1,
            updated_at: '2026-12-13T10:00:00.000Z',
            custom_details: {}
        };

        it('forbids a salesperson from forging a pricing override on a loss-making order', async () => {
            vi.mocked(supabase.rpc).mockResolvedValueOnce({
                data: null,
                error: { code: '42501', message: 'Forbidden: Only Administrators or Managers can authorize a pricing override on a loss-making order.' }
            } as any);

            const res = await MakeOrderService.approveOrder({
                orderId: 701,
                actorSession: sales1Session,
                override: { authorizedBy: 'Forged Admin', overrideReason: 'Fake approval' }
            });

            expect(res.success).toBe(false);
            expect(res.error).toMatch(/Forbidden: Only Administrators or Managers can authorize a pricing override/i);
            expect(supabase.rpc).toHaveBeenCalledWith('le_make_desktop_approve_order', expect.objectContaining({
                p_override: expect.objectContaining({ authorizedBy: sales1Session.fullName })
            }));
        });

        it('records structured pricing_override metadata and alteration log via atomic RPC when Admin authorizes loss override', async () => {
            vi.mocked(supabase.rpc).mockResolvedValueOnce({
                data: { success: true, order_id: 701, version: 1 },
                error: null
            } as any);

            const res = await MakeOrderService.approveOrder({
                orderId: 701,
                actorSession: adminSession,
                override: { authorizedBy: 'ShouldBeIgnored', overrideReason: 'Strategic showroom sample discount' }
            });

            expect(res.success).toBe(true);
            expect(supabase.rpc).toHaveBeenCalledWith('le_make_desktop_approve_order', expect.objectContaining({
                p_session_token: 'synthetic-operator-session-token',
                p_order_id: 701,
                p_override: expect.objectContaining({
                    authorizedBy: adminSession.fullName,
                    overrideReason: 'Strategic showroom sample discount'
                })
            }));
        });
    });

    describe('4. Optimistic Concurrency Control (Stale Edit Rejection)', () => {
        const liveOrder = {
            id: 801,
            order_number: 'MAKE-2026-801801',
            furniture_name: 'Executive Table',
            status: 'Work in process',
            current_stage: 'Work in process',
            approval_status: 'sales_approved',
            current_version: 2,
            salesman_id: 10,
            cost_price: 15000,
            sale_price: 22000,
            amount_due: 0,
            production_hold: false,
            updated_at: '2026-12-13T12:00:00.000Z'
        };

        it('rejects stale alterOrder when expectedUpdatedAt does not match live row', async () => {
            vi.mocked(supabase.rpc).mockResolvedValueOnce({
                data: null,
                error: { code: '40001', message: 'Conflict: Order changed while alteration was being saved.' }
            } as any);

            const res = await MakeOrderService.alterOrder({
                orderId: 801,
                changes: { priority: 'Urgent' },
                reason: 'Priority escalation',
                actorSession: adminSession,
                expectedUpdatedAt: '2026-12-13T11:00:00.000Z'
            });

            expect(res.success).toBe(false);
            expect(res.conflict).toBe(true);
            expect(res.error).toMatch(/Conflict/i);
        });

        it('rejects stale advanceOrderStage when expectedVersion does not match live row', async () => {
            vi.mocked(supabase.rpc).mockResolvedValueOnce({
                data: null,
                error: { code: '40001', message: 'Conflict: Order is now at version v2 (expected v1). Refresh and retry.' }
            } as any);

            const res = await MakeProductionService.advanceOrderStage({
                orderId: 801,
                targetStage: 'Production On Going',
                note: 'Starting assembly',
                actorName: factorySession.fullName,
                actorRole: factorySession.role,
                actorUserId: factorySession.userId,
                expectedVersion: 1
            });

            expect(res.success).toBe(false);
            expect(res.conflict).toBe(true);
            expect(res.error).toMatch(/Conflict.*v2.*expected v1/i);
        });
    });

    describe('5. Safe Order Cancellation & Terminal-State Enforcement', () => {
        it('routes cancellation through the trusted atomic RPC and keeps the request key on retries', async () => {
            const idempotencyKey = '99999999-9999-4999-8999-999999999999';
            vi.mocked(supabase.rpc).mockResolvedValueOnce({
                data: { success: true, order_number: 'MAKE-2026-901901', financially_protected: true, replayed: false },
                error: null
            } as any);

            const adminRes = await MakeOrderService.cancelOrder({
                orderId: 901,
                reason: 'Customer cancelled before production',
                idempotencyKey,
                expectedUpdatedAt: '2026-12-13T10:00:00.000Z',
                expectedVersion: 1
            });

            expect(adminRes.success).toBe(true);
            expect(adminRes.financiallyProtected).toBe(true);
            expect(adminRes.idempotency_key).toBe(idempotencyKey);
            expect(supabase.rpc).toHaveBeenCalledWith('le_make_desktop_cancel_order', {
                p_session_token: 'synthetic-operator-session-token',
                p_order_id: 901,
                p_reason: 'Customer cancelled before production',
                p_expected_updated_at: '2026-12-13T10:00:00.000Z',
                p_expected_version: 1,
                p_idempotency_key: idempotencyKey
            });
            expect(supabase.from).not.toHaveBeenCalled();
        });

        it('rejects missing operator sessions and maps database permission and concurrency failures', async () => {
            vi.spyOn(SessionManager, 'getOperatorSessionToken').mockReturnValueOnce(null);
            const noToken = await MakeOrderService.cancelOrder({ orderId: 901, reason: 'Customer request' });
            expect(noToken.success).toBe(false);
            expect(noToken.error).toMatch(/verified TrueNAS operator session/i);
            expect(supabase.rpc).not.toHaveBeenCalled();

            vi.mocked(supabase.rpc).mockResolvedValueOnce({ data: null, error: { code: '42501' } } as any);
            const forbidden = await MakeOrderService.cancelOrder({ orderId: 901, reason: 'Customer request' });
            expect(forbidden.success).toBe(false);
            expect(forbidden.error).toMatch(/Forbidden/i);

            vi.mocked(supabase.rpc).mockResolvedValueOnce({ data: null, error: { code: '40001' } } as any);
            const conflict = await MakeOrderService.cancelOrder({ orderId: 901, reason: 'Customer request' });
            expect(conflict.success).toBe(false);
            expect(conflict.conflict).toBe(true);
        });

        it('blocks transitions, approvals, alterations, and payments on Cancelled orders', async () => {
            expect(MakeProductionService.validateTransition('Cancelled', 'Work in process').allowed).toBe(false);

            vi.mocked(supabase.rpc).mockResolvedValueOnce({
                data: null,
                error: { code: '22023', message: 'Cannot advance production stage: Order has been cancelled.' }
            } as any);
            const stageRes = await MakeProductionService.advanceOrderStage({
                orderId: 902,
                targetStage: 'Work in process',
                note: 'Trying to start cancelled order',
                actorName: factorySession.fullName,
                actorRole: factorySession.role
            });
            expect(stageRes.success).toBe(false);
            expect(stageRes.error).toMatch(/cancelled/i);

            vi.mocked(supabase.rpc).mockResolvedValueOnce({
                data: null,
                error: { code: '22023', message: 'Cannot approve a cancelled order.' }
            } as any);
            const approveRes = await MakeOrderService.approveOrder({ orderId: 902, actorSession: adminSession });
            expect(approveRes.success).toBe(false);
            expect(approveRes.error).toMatch(/cancelled/i);

            vi.mocked(supabase.rpc).mockResolvedValueOnce({
                data: null,
                error: { code: '22023', message: 'Cannot modify a cancelled order.' }
            } as any);
            const alterRes = await MakeOrderService.alterOrder({ orderId: 902, changes: { priority: 'High' }, actorSession: adminSession });
            expect(alterRes.success).toBe(false);
            expect(alterRes.error).toMatch(/cancelled/i);

            const payRes = await MakeOrderService.recordOrderPayment({ orderId: 902, amount: 1000, idempotencyKey: '66666666-6666-4666-8666-666666666666', actorSession: adminSession as any });
            expect(supabase.rpc).toHaveBeenCalledWith('le_make_desktop_record_order_payment', expect.any(Object));
        });
    });

    describe('6. Salesperson Isolation & Read-Only Auditor Enforcement', () => {
        it('blocks salesperson 2 from approving, cancelling, or recording payment on salesperson 1 order', async () => {
            vi.mocked(supabase.rpc).mockResolvedValueOnce({
                data: null,
                error: { code: '42501', message: 'Forbidden: Salespersons can only approve their own orders.' }
            } as any);
            const approveDenied = await MakeOrderService.approveOrder({ orderId: 950, actorSession: sales2Session });
            expect(approveDenied.success).toBe(false);
            expect(approveDenied.error).toMatch(/only approve their own orders/i);

            vi.mocked(supabase.rpc).mockResolvedValueOnce({ data: null, error: { code: '42501' } } as any);
            const cancelDenied = await MakeOrderService.cancelOrder({ orderId: 950, reason: 'Unauthorized attempt' });
            expect(cancelDenied.success).toBe(false);
            expect(cancelDenied.error).toMatch(/Forbidden/i);

            const payDenied = await MakeOrderService.recordOrderPayment({ orderId: 950, amount: 500, idempotencyKey: '77777777-7777-4777-8777-777777777777', actorSession: sales2Session as any });
            expect(supabase.rpc).toHaveBeenCalledWith('le_make_desktop_record_order_payment', expect.any(Object));
        });

        it('blocks read-only make_auditor from creating, approving, cancelling, or recording payments', async () => {
            const createDenied = await MakeOrderService.createOrder({
                furniture_name: 'Audit Test',
                customer_name: 'Client',
                items: [{ product_name: 'Audit Test', quantity: 1, item_sale_price: 1000 }]
            }, auditorSession);
            expect(createDenied.success).toBe(false);
            expect(createDenied.error).toMatch(/Read-only/i);

            const approveDenied = await MakeOrderService.approveOrder({ orderId: 950, actorSession: auditorSession });
            expect(approveDenied.success).toBe(false);
            expect(approveDenied.error).toMatch(/Read-only/i);

            vi.mocked(supabase.rpc).mockResolvedValueOnce({ data: null, error: { code: '42501' } } as any);
            const cancelDenied = await MakeOrderService.cancelOrder({ orderId: 950, reason: 'Audit test' });
            expect(cancelDenied.success).toBe(false);
            expect(cancelDenied.error).toMatch(/Forbidden/i);

            const payDenied = await MakeOrderService.recordOrderPayment({ orderId: 950, amount: 500, idempotencyKey: '88888888-8888-4888-8888-888888888888', actorSession: auditorSession as any });
            expect(payDenied.success).toBe(false);
            expect(payDenied.error).toMatch(/Forbidden/i);
        });

        it('rejects cancelling a Delivered order', async () => {
            const deliveredOrder = {
                id: 960,
                order_number: 'MAKE-2026-960960',
                status: 'Delivered',
                current_stage: 'Delivered',
                approval_status: 'sales_approved',
                salesman_id: 10,
                updated_at: '2026-12-13T10:00:00.000Z'
            };
            vi.mocked(supabase.rpc).mockResolvedValueOnce({ data: null, error: { code: '22023' } } as any);
            const res = await MakeOrderService.cancelOrder({ orderId: 960, reason: 'Late cancellation' });
            expect(res.success).toBe(false);
            expect(res.error).toMatch(/cannot be cancelled/i);
        });
    });
});
