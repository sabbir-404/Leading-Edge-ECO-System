import fs from 'node:fs';
import path from 'node:path';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { createCloudStaffSyncHandler } from '../../supabase/functions/_shared/cloud-staff-admin-sync-core';
import { authorizeGatewayOperation } from '../../supabase/functions/_shared/make-authorization';
import { MakeOrderService } from '../../electron/services/make/MakeOrderService';
import { MakeProductionService } from '../../electron/services/make/MakeProductionService';
import { SessionManager } from '../../electron/session-manager';
import { failoverEngine } from '../../electron/supabase';

// eslint-disable-next-line @typescript-eslint/no-var-requires
const pullWorker = require('../../scripts/nas-pull-replication-worker.cjs');

describe('MAKE Atomic Lifecycle & External Writer Hardening Suite', () => {
    beforeEach(() => {
        vi.restoreAllMocks();
        SessionManager.clearSession();
    });

    it('quarantines staged make_order_payments failover records in pull worker without raw NAS insert', async () => {
        const quarantinedUpdates: any[] = [];
        const pgQueries: string[] = [];

        const mockSupabaseClient = {
            from: (table: string) => {
                if (table === 'failover_recovery_records') {
                    return {
                        select: () => ({
                            eq: () => ({
                                eq: () => ({
                                    order: () => ({
                                        limit: async () => ({
                                            data: [{
                                                operation_id: '11111111-1111-4111-8111-111111111111',
                                                failover_epoch: 1,
                                                origin_client_id: 'workstation-1',
                                                entity_type: 'make_order_payments',
                                                natural_key: 'pay-999',
                                                record_version: 1,
                                                operation: 'insert',
                                                payload: { order_id: 42, amount: 5000, payment_method: 'CASH' },
                                                created_at: new Date().toISOString(),
                                            }],
                                            error: null,
                                        }),
                                    }),
                                }),
                            }),
                        }),
                        update: (patch: any) => ({
                            eq: async (_col: string, id: string) => {
                                quarantinedUpdates.push({ id, ...patch });
                                return { error: null };
                            },
                        }),
                    };
                }
                throw new Error(`Unexpected table: ${table}`);
            },
        };

        const mockPgClient = {
            query: vi.fn(async (sql: string) => {
                pgQueries.push(sql);
                return { rows: [] };
            }),
        };

        const result = await pullWorker.drainFailoverRecoveryRecords({
            supabaseClient: mockSupabaseClient,
            pgClient: mockPgClient,
            failoverEpoch: 1,
        });

        expect(result.appliedCount).toBe(0);
        expect(result.quarantinedCount).toBe(1);
        expect(pgQueries).toHaveLength(0);
        expect(quarantinedUpdates).toHaveLength(1);
        expect(quarantinedUpdates[0].recovery_status).toBe('quarantined');
        expect(quarantinedUpdates[0].quarantine_reason).toContain('MANUAL_FINANCIAL_RECONCILIATION_REQUIRED');
    });

    it('rejects make_order_payments inside cloud-staff-admin-sync mirror_entity_batch', async () => {
        const upsertSpy = vi.fn();
        const req = new Request('https://example.invalid/functions/v1/cloud-staff-admin-sync', {
            method: 'POST',
            headers: {
                'content-type': 'application/json',
                'x-sync-service-token': 'test-sync-secret',
            },
            body: JSON.stringify({
                action: 'mirror_entity_batch',
                table: 'make_order_payments',
                rows: [{ id: 1, order_id: 10, amount: 500 }],
            }),
        });

        const handler = createCloudStaffSyncHandler({
            internalSyncSecret: 'test-sync-secret',
            getAuthUserFromJwt: async () => null,
            authAdmin: {} as any,
            db: {
                findUserProfile: async () => null,
                upsertUserProfile: async (p) => p,
                deleteUserProfile: async () => ({ deleted: false }),
                upsertUserGroup: async (g) => g,
                deleteUserGroup: async () => ({ deleted: false }),
                upsertBusinessEntity: upsertSpy,
            },
        });
        const res = await handler(req);

        expect(res.status).toBe(400);
        expect(upsertSpy).not.toHaveBeenCalled();
    });

    it('blocks all direct payment, financial-summary, delete, and cancellation writes on cloud gateway policy', () => {
        const superadmin = { id: 1, role: 'superadmin', is_active: 1, group: null };
        expect(authorizeGatewayOperation(superadmin, 'make_order_payments', 'insert', { order_id: 1, amount: 100 }).allowed).toBe(false);
        expect(authorizeGatewayOperation(superadmin, 'make_order_payments', 'update', { amount: 100 }).allowed).toBe(false);
        expect(authorizeGatewayOperation(superadmin, 'make_order_payments', 'delete').allowed).toBe(false);
        expect(authorizeGatewayOperation(superadmin, 'make_orders', 'delete').allowed).toBe(false);
        expect(authorizeGatewayOperation(superadmin, 'make_orders', 'update', { status: 'Cancelled' }).allowed).toBe(false);
        expect(authorizeGatewayOperation(superadmin, 'make_orders', 'update', { money_received: 100 }).allowed).toBe(false);
        expect(authorizeGatewayOperation(superadmin, 'make_orders', 'update', { final_price: 100 }).allowed).toBe(false);
        expect(authorizeGatewayOperation(superadmin, 'make_order_payments', 'read').allowed).toBe(true);
    });

    it('keeps mobile-staff MakeScreen strictly read-only without direct Supabase mutations', () => {
        const mobileMakeScreen = fs.readFileSync(
            path.resolve(__dirname, '../../mobile-staff/src/screens/make/MakeScreen.tsx'),
            'utf8'
        );
        expect(mobileMakeScreen).not.toMatch(/\.from\(['"]make_orders['"]\)[\s\S]*\.(update|delete|insert|upsert)\(/);
        expect(mobileMakeScreen).toContain('Read-Only Production View');
    });

    it('fails closed without a verified staff session for all atomic lifecycle service methods', async () => {
        const rpcSpy = vi.fn();
        vi.spyOn(failoverEngine, 'getActiveClient').mockReturnValue({ rpc: rpcSpy } as any);
        vi.spyOn(failoverEngine, 'getActiveQueryClient').mockReturnValue({ rpc: rpcSpy } as any);
        const adminSession = { userId: 1, username: 'admin', fullName: 'Admin', role: 'admin', permissions: {} } as any;

        const r1 = await MakeOrderService.removeOrderItem({ orderId: 1, itemId: 2, actorSession: adminSession });
        const r2 = await MakeOrderService.updateDesignerOrderItemQuantity({ orderId: 1, itemId: 2, quantity: 3, actorSession: adminSession });
        const r3 = await MakeOrderService.approveOrder({ orderId: 1, actorSession: adminSession });
        const r4 = await MakeOrderService.saveDesignerSpecsAndPricing({ orderId: 1, costPrice: 100, salePrice: 200, actorSession: adminSession });
        const r5 = await MakeOrderService.alterOrder({ orderId: 1, changes: { priority: 'High' }, actorSession: adminSession });
        const r6 = await MakeOrderService.requestProductionApproval(1, 'Please release', adminSession);
        const r7 = await MakeOrderService.decideProductionApproval(1, 'approved', 'Approved', adminSession);
        const r8 = await MakeProductionService.advanceOrderStage({ orderId: 1, targetStage: 'Work in process', note: 'Start', actorName: 'Admin', actorRole: 'admin' });

        for (const r of [r1, r2, r3, r4, r5, r6, r7, r8]) {
            expect(r.success).toBe(false);
            expect(r.error).toMatch(/verified staff session/i);
        }
        expect(rpcSpy).not.toHaveBeenCalled();
    });
});
