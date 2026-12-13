import { beforeEach, describe, expect, it, vi } from 'vitest';
import { MakeOrderService } from '../../electron/services/make/MakeOrderService';
import { MakeProductionService } from '../../electron/services/make/MakeProductionService';
import { supabase } from '../../electron/supabase';

vi.mock('../../electron/supabase', () => ({
    supabase: { from: vi.fn() }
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
    });

    describe('1. Duplicate Submission Protection (idempotency_key / outbox_operation_id)', () => {
        it('returns existing order with deduplicated=true when idempotency_key already exists', async () => {
            const insertSpy = vi.fn();
            vi.mocked(supabase.from).mockImplementation((table: string) => {
                if (table === 'make_orders') {
                    return {
                        select: vi.fn().mockReturnThis(),
                        eq: vi.fn().mockReturnValue({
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
                        eq: vi.fn().mockResolvedValue({
                            data: [{ id: 1, product_name: 'Executive Desk' }],
                            error: null
                        })
                    } as any;
                }
                return { select: vi.fn().mockReturnThis(), eq: vi.fn().mockReturnThis() } as any;
            });

            const res = await MakeOrderService.createOrder({
                idempotency_key: 'idem-order-key-001',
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
                        eq: vi.fn().mockResolvedValue({ data: [{ id: 10, product_name: 'Race Desk' }], error: null })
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
                idempotency_key: 'idem-race-key-901',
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
                        insert: vi.fn().mockImplementation((rows: any[]) => {
                            insertedItemsPayload = rows;
                            return { select: vi.fn().mockResolvedValue({ data: [{ id: 1, product_name: 'Power Drain Frame' }], error: null }) };
                        })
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
            expect(insertedItemsPayload).toHaveLength(1);
            expect(insertedItemsPayload[0].item_cost_price).toBe(0);
            expect(insertedItemsPayload[0].item_sale_price).toBe(18500);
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
            vi.mocked(supabase.from).mockImplementation(() => ({
                select: vi.fn().mockReturnThis(),
                eq: vi.fn().mockReturnValue({ maybeSingle: vi.fn().mockResolvedValue({ data: lossOrder, error: null }) })
            }) as any);

            const res = await MakeOrderService.approveOrder({
                orderId: 701,
                actorSession: sales1Session,
                override: { authorizedBy: 'Forged Admin', overrideReason: 'Fake approval' }
            });

            expect(res.success).toBe(false);
            expect(res.error).toMatch(/Forbidden: Only Administrators or Managers can authorize a pricing override/i);
        });

        it('records structured pricing_override metadata and alteration log when Admin authorizes loss override', async () => {
            let orderUpdatePayload: any = null;
            const alterationInserts: any[] = [];

            vi.mocked(supabase.from).mockImplementation((table: string) => {
                if (table === 'make_orders') {
                    return {
                        select: vi.fn().mockReturnThis(),
                        eq: vi.fn().mockReturnValue({
                            maybeSingle: vi.fn().mockResolvedValue({ data: lossOrder, error: null })
                        }),
                        update: vi.fn().mockImplementation((payload: any) => {
                            orderUpdatePayload = payload;
                            return { eq: vi.fn().mockResolvedValue({ error: null }) };
                        })
                    } as any;
                }
                if (table === 'make_order_versions') {
                    return {
                        select: vi.fn().mockReturnThis(),
                        eq: vi.fn().mockReturnThis(),
                        maybeSingle: vi.fn().mockResolvedValue({ data: { id: 1 }, error: null })
                    } as any;
                }
                if (table === 'make_order_alteration_log') {
                    return {
                        insert: vi.fn().mockImplementation((row: any) => {
                            alterationInserts.push(row);
                            return Promise.resolve({ error: null });
                        })
                    } as any;
                }
                return {
                    select: vi.fn().mockReturnThis(),
                    eq: vi.fn().mockReturnThis(),
                    insert: vi.fn().mockResolvedValue({ error: null })
                } as any;
            });

            const res = await MakeOrderService.approveOrder({
                orderId: 701,
                actorSession: adminSession,
                override: { authorizedBy: 'ShouldBeIgnored', overrideReason: 'Strategic showroom sample discount' }
            });

            expect(res.success).toBe(true);
            expect(orderUpdatePayload.custom_details.pricing_override).toMatchObject({
                actor_id: adminSession.userId,
                actor_name: adminSession.fullName,
                actor_role: 'admin',
                reason: 'Strategic showroom sample discount',
                cost_price: 50000,
                sale_price: 42000,
                margin_delta: -8000
            });
            expect(alterationInserts).toHaveLength(1);
            expect(alterationInserts[0].action_type).toBe('pricing_override');
            expect(alterationInserts[0].altered_by).toBe(adminSession.fullName);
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
            vi.mocked(supabase.from).mockImplementation(() => ({
                select: vi.fn().mockReturnThis(),
                eq: vi.fn().mockReturnValue({ maybeSingle: vi.fn().mockResolvedValue({ data: liveOrder, error: null }) })
            }) as any);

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
            vi.mocked(supabase.from).mockImplementation(() => ({
                select: vi.fn().mockReturnThis(),
                eq: vi.fn().mockReturnValue({ maybeSingle: vi.fn().mockResolvedValue({ data: liveOrder, error: null }) })
            }) as any);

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
        it('cancels an active order safely without deleting rows, preserving payment/bill integrity & audit trail', async () => {
            const activePaidOrder = {
                id: 901,
                order_number: 'MAKE-2026-901901',
                furniture_name: 'Meeting Table',
                status: 'Placed',
                current_stage: 'Work in process',
                approval_status: 'sales_approved',
                current_version: 1,
                salesman_id: 10,
                money_received: 10000,
                reference_bill_no: 'INV-2026-009',
                updated_at: '2026-12-13T10:00:00.000Z',
                custom_details: {}
            };

            let updatedPayload: any = null;
            const deleteSpy = vi.fn();
            const auditRows: any[] = [];
            const timelineRows: any[] = [];

            vi.mocked(supabase.from).mockImplementation((table: string) => {
                if (table === 'make_orders') {
                    return {
                        select: vi.fn().mockReturnThis(),
                        eq: vi.fn().mockReturnValue({ maybeSingle: vi.fn().mockResolvedValue({ data: activePaidOrder, error: null }) }),
                        update: vi.fn().mockImplementation((p: any) => {
                            updatedPayload = p;
                            return { eq: vi.fn().mockResolvedValue({ error: null }) };
                        }),
                        delete: deleteSpy
                    } as any;
                }
                if (table === 'make_order_alteration_log') {
                    return { insert: vi.fn().mockImplementation((r: any) => { auditRows.push(r); return Promise.resolve({ error: null }); }) } as any;
                }
                if (table === 'make_order_updates') {
                    return { insert: vi.fn().mockImplementation((r: any) => { timelineRows.push(r); return Promise.resolve({ error: null }); }) } as any;
                }
                if (table === 'bill_shipping') {
                    return { update: vi.fn().mockReturnThis(), eq: vi.fn().mockReturnThis() } as any;
                }
                return { delete: deleteSpy } as any;
            });

            // Salesperson cannot cancel an order with recorded payments
            const salesDenied = await MakeOrderService.cancelOrder({
                orderId: 901,
                reason: 'Customer changed mind',
                actorSession: sales1Session
            });
            expect(salesDenied.success).toBe(false);
            expect(salesDenied.error).toMatch(/Administrator authorization/i);

            // Admin cancels cleanly without destroying any records
            const adminRes = await MakeOrderService.cancelOrder({
                orderId: 901,
                reason: 'Customer cancelled project before factory cut',
                actorSession: adminSession
            });
            expect(adminRes.success).toBe(true);
            expect(adminRes.financiallyProtected).toBe(true);
            expect(deleteSpy).not.toHaveBeenCalled();
            expect(updatedPayload.status).toBe('Cancelled');
            expect(updatedPayload.approval_status).toBe('cancelled');
            expect(updatedPayload.custom_details.cancellation).toMatchObject({
                actor_id: adminSession.userId,
                actor_name: adminSession.fullName,
                reason: 'Customer cancelled project before factory cut',
                money_received: 10000,
                reference_bill_no: 'INV-2026-009'
            });
            expect(auditRows[0].action_type).toBe('order_cancelled');
            expect(timelineRows[0].status).toBe('Cancelled');
        });

        it('blocks transitions, approvals, alterations, and payments on Cancelled orders', async () => {
            const cancelledOrder = {
                id: 902,
                order_number: 'MAKE-2026-902902',
                furniture_name: 'Cancelled Desk',
                status: 'Cancelled',
                current_stage: 'Cancelled',
                approval_status: 'cancelled',
                current_version: 1,
                salesman_id: 10,
                cost_price: 5000,
                sale_price: 9000,
                updated_at: '2026-12-13T10:00:00.000Z'
            };

            vi.mocked(supabase.from).mockImplementation(() => ({
                select: vi.fn().mockReturnThis(),
                eq: vi.fn().mockReturnValue({ maybeSingle: vi.fn().mockResolvedValue({ data: cancelledOrder, error: null }) })
            }) as any);

            expect(MakeProductionService.validateTransition('Cancelled', 'Work in process').allowed).toBe(false);

            const stageRes = await MakeProductionService.advanceOrderStage({
                orderId: 902,
                targetStage: 'Work in process',
                note: 'Trying to start cancelled order',
                actorName: factorySession.fullName,
                actorRole: factorySession.role
            });
            expect(stageRes.success).toBe(false);
            expect(stageRes.error).toMatch(/cancelled/i);

            const approveRes = await MakeOrderService.approveOrder({ orderId: 902, actorSession: adminSession });
            expect(approveRes.success).toBe(false);
            expect(approveRes.error).toMatch(/cancelled/i);

            const alterRes = await MakeOrderService.alterOrder({ orderId: 902, changes: { priority: 'High' }, actorSession: adminSession });
            expect(alterRes.success).toBe(false);
            expect(alterRes.error).toMatch(/cancelled/i);

            const payRes = await MakeOrderService.recordOrderPayment({ orderId: 902, amount: 1000, actorSession: adminSession as any });
            expect(payRes.success).toBe(false);
            expect(payRes.error).toMatch(/cancelled/i);
        });
    });

    describe('6. Salesperson Isolation & Read-Only Auditor Enforcement', () => {
        it('blocks salesperson 2 from approving, cancelling, or recording payment on salesperson 1 order', async () => {
            const sales1Order = {
                id: 950,
                order_number: 'MAKE-2026-950950',
                furniture_name: 'Sales 1 Desk',
                status: 'Awaiting Salesperson Approval',
                approval_status: 'awaiting_sales_approval',
                salesman_id: 10,
                cost_price: 8000,
                sale_price: 12000,
                amount_due: 0,
                production_hold: false,
                current_version: 1,
                updated_at: '2026-12-13T10:00:00.000Z'
            };

            vi.mocked(supabase.from).mockImplementation(() => ({
                select: vi.fn().mockReturnThis(),
                eq: vi.fn().mockReturnValue({ maybeSingle: vi.fn().mockResolvedValue({ data: sales1Order, error: null }) })
            }) as any);

            const approveDenied = await MakeOrderService.approveOrder({ orderId: 950, actorSession: sales2Session });
            expect(approveDenied.success).toBe(false);
            expect(approveDenied.error).toMatch(/only approve their own orders/i);

            const cancelDenied = await MakeOrderService.cancelOrder({ orderId: 950, reason: 'Unauthorized attempt', actorSession: sales2Session });
            expect(cancelDenied.success).toBe(false);
            expect(cancelDenied.error).toMatch(/only cancel their own orders/i);

            const payDenied = await MakeOrderService.recordOrderPayment({ orderId: 950, amount: 500, actorSession: sales2Session as any });
            expect(payDenied.success).toBe(false);
            expect(payDenied.error).toMatch(/only record payments on their own orders/i);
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

            const cancelDenied = await MakeOrderService.cancelOrder({ orderId: 950, reason: 'Audit test', actorSession: auditorSession });
            expect(cancelDenied.success).toBe(false);
            expect(cancelDenied.error).toMatch(/cannot cancel/i);

            const payDenied = await MakeOrderService.recordOrderPayment({ orderId: 950, amount: 500, actorSession: auditorSession as any });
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
            vi.mocked(supabase.from).mockImplementation(() => ({
                select: vi.fn().mockReturnThis(),
                eq: vi.fn().mockReturnValue({ maybeSingle: vi.fn().mockResolvedValue({ data: deliveredOrder, error: null }) })
            }) as any);

            const res = await MakeOrderService.cancelOrder({ orderId: 960, reason: 'Late cancellation', actorSession: adminSession });
            expect(res.success).toBe(false);
            expect(res.error).toMatch(/Delivered orders cannot be cancelled/i);
        });
    });
});
