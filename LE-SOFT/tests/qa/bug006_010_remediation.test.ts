import fs from 'node:fs';
import path from 'node:path';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { toError, isMissingSchemaError } from '../../electron/utils/postgrestError';
import {
    extractPositiveIntIds,
    fetchUserFullNamesById,
    fetchBillInvoicesById,
    enrichMakeOrders,
} from '../../electron/services/make/orderRelations';
import { buildLedgerNotesWithMetadata, parseLedgerMetadataFromNotes } from '../../electron/utils/ledgerMetadata';
import { generateNextProductCode, safeOptionalListQuery } from '../../electron/utils/productSchema';
import { buildSchemaSafeBillFields, billsSupportsInstallationColumns } from '../../electron/utils/billingSchema';
import { resolveSyncUsername, syncUserCloudProfile } from '../../electron/utils/userCloudSync';
import { DurableOutboxService } from '../../electron/services/outbox/DurableOutboxService';
import { TelemetryEngine } from '../../electron/services/telemetry/TelemetryEngine';
import { MakeSearchService } from '../../electron/services/make/MakeSearchService';
import { MakeOrderService } from '../../electron/services/make/MakeOrderService';
import { preserveNullablePrice } from '../../src/utils/makePricingHelpers';
import { createServer, shutdownService } from '../../scripts/nas-connection-service.js';

describe('BUG-006 through BUG-010 Remediation Verification', () => {
    afterEach(() => {
        vi.restoreAllMocks();
    });

    describe('BUG-006: Packaging & local dependency integrity', () => {
        it('ensures node_modules is a real directory (or verified Windows git worktree junction) with required production modules', () => {
            const rootDir = process.cwd();
            const nodeModulesPath = path.join(rootDir, 'node_modules');
            expect(fs.existsSync(nodeModulesPath)).toBe(true);
            const stats = fs.lstatSync(nodeModulesPath);

            if (stats.isSymbolicLink()) {
                // Linked git worktrees on Windows may use an NTFS junction to a sibling worktree's real node_modules.
                const { execFileSync } = require('node:child_process');
                const parentGitPath = path.join(path.dirname(rootDir), '.git');
                const localGitPath = path.join(rootDir, '.git');
                const isLinkedWorktree = (
                    (fs.existsSync(parentGitPath) && fs.lstatSync(parentGitPath).isFile())
                    || (fs.existsSync(localGitPath) && fs.lstatSync(localGitPath).isFile())
                );
                expect(process.platform).toBe('win32');
                expect(isLinkedWorktree).toBe(true);

                const resolvedNodeModules = fs.realpathSync(nodeModulesPath);
                const targetStats = fs.lstatSync(resolvedNodeModules);
                expect(targetStats.isSymbolicLink()).toBe(false);
                expect(targetStats.isDirectory()).toBe(true);

                const worktreeRaw = execFileSync('git', ['worktree', 'list', '--porcelain'], { cwd: rootDir, encoding: 'utf8' });
                const worktreeRoots = worktreeRaw
                    .split(/\r?\n/)
                    .filter((line: string) => line.startsWith('worktree '))
                    .map((line: string) => path.resolve(line.slice('worktree '.length).trim()).toLowerCase());
                const resolvedOwnerWorktree = path.dirname(path.dirname(resolvedNodeModules)).toLowerCase();
                expect(worktreeRoots).toContain(resolvedOwnerWorktree);
            } else {
                expect(stats.isSymbolicLink()).toBe(false);
                expect(stats.isDirectory()).toBe(true);
            }

            for (const pkg of ['electron-updater', 'better-sqlite3', 'graceful-fs', 'bindings', 'bcryptjs', 'mysql2', 'pg']) {
                expect(fs.existsSync(path.join(nodeModulesPath, pkg))).toBe(true);
                expect(() => require.resolve(pkg, { paths: [rootDir] })).not.toThrow();
            }
        });
    });

    describe('BUG-007 & BUG-008(3D): Non-FK batch enrichment for make_orders & notifications', () => {
        it('filters strictly positive integer IDs and excludes null/UUID strings to prevent 22P02', () => {
            expect(extractPositiveIntIds([null, undefined, '', '0', '-5', '7e99807c-1234-4abc-9def-111122223333', 12, '42', 12]))
                .toEqual([12, 42]);
        });

        it('enriches make_orders salesman_name and bill_invoice_number without embedded FK hints and converts errors', async () => {
            const queriedTables: string[] = [];
            const mockClient: any = {
                from: (table: string) => {
                    queriedTables.push(table);
                    return {
                        select: () => ({
                            in: async (_col: string, ids: number[]) => {
                                if (table === 'users') {
                                    expect(ids).toEqual([9002, 99999]);
                                    return { data: [{ id: 9002, full_name: 'QA Salesperson' }], error: null };
                                }
                                if (table === 'bills') {
                                    expect(ids).toEqual([55]);
                                    return { data: [{ id: 55, invoice_number: '20261116-0001-12345' }], error: null };
                                }
                                return { data: [], error: null };
                            },
                        }),
                    };
                },
            };

            const enriched = await enrichMakeOrders(mockClient, [
                { id: 1, order_number: 'ORD-1', salesman_id: 9002, bill_id: 55 },
                { id: 2, order_number: 'ORD-2', salesman_id: 99999, bill_id: null },
                { id: 3, order_number: 'ORD-3', salesman_id: 'external-uuid-string', bill_id: null },
            ]);

            expect(queriedTables.sort()).toEqual(['bills', 'users']);
            expect(enriched[0].salesman_name).toBe('QA Salesperson');
            expect(enriched[0].bill_invoice_number).toBe('20261116-0001-12345');
            expect(enriched[1].salesman_name).toBe('Unassigned');
            expect(enriched[1].bill_invoice_number).toBeNull();
            expect(enriched[2].salesman_name).toBe('Unassigned');

            const err = toError({ code: 'PGRST200', message: 'Relationship error' });
            expect(err).toBeInstanceOf(Error);
            expect(err.message).toBe('Relationship error');
            expect((err as any).code).toBe('PGRST200');
        });

        it('degrades user lookup gracefully for deleted senders in notifications', async () => {
            const mockClient: any = {
                from: () => ({
                    select: () => ({
                        in: async () => ({ data: null, error: { message: 'Temporary RLS block' } }),
                    }),
                }),
            };
            const map = await fetchUserFullNamesById(mockClient, [10, 20]);
            expect(map.size).toBe(0);

            const billMap = await fetchBillInvoicesById(mockClient, [5]);
            expect(billMap.size).toBe(0);
        });

        it('ensures MakeSearchService.searchOrders queries make_orders without users!make_orders_salesman_id_fkey', async () => {
            const supaMod = await import('../../electron/supabase');
            const selectCalls: string[] = [];
            const mockClient: any = {
                from: (table: string) => {
                    const chain: any = {
                        select: (cols: string) => {
                            selectCalls.push(`${table}:${cols}`);
                            return chain;
                        },
                        order: () => chain,
                        eq: () => chain,
                        limit: () => chain,
                        in: async (_col: string, ids: number[]) => {
                            if (table === 'users') {
                                expect(ids).toEqual([9002]);
                                return { data: [{ id: 9002, full_name: 'QA Sales' }], error: null };
                            }
                            if (table === 'bills') {
                                return { data: [{ id: 10, invoice_number: 'INV-10' }], error: null };
                            }
                            return { data: [], error: null };
                        },
                        then: (resolve: any) => resolve({
                            data: [{ id: 100, order_number: 'ORD-100', salesman_id: 9002, bill_id: 10 }],
                            error: null,
                        }),
                    };
                    return chain;
                },
            };
            const qSpy = vi.spyOn(supaMod.failoverEngine, 'getActiveQueryClient').mockReturnValue(mockClient);

            const rows = await MakeSearchService.searchOrders({ query: '' });
            expect(rows).toHaveLength(1);
            expect(rows[0].salesman_name).toBe('QA Sales');
            expect(rows[0].bill_invoice_number).toBe('INV-10');
            expect(selectCalls.some(c => c.includes('make_orders_salesman_id_fkey'))).toBe(false);
            qSpy.mockRestore();
        });
    });

    describe('BUG-008(3A): products SKU generation & optional schema degradation', () => {
        it('generates next sequential code from products.sku without querying serial_number or origin_type', async () => {
            const selectedColumns: string[] = [];
            const eqFilters: Array<[string, unknown]> = [];
            const mockClient: any = {
                from: (table: string) => {
                    if (table === 'product_model_rules') {
                        return {
                            select: () => ({
                                eq: () => ({
                                    eq: () => ({
                                        eq: () => ({
                                            maybeSingle: async () => ({ data: null, error: null }),
                                        }),
                                    }),
                                }),
                            }),
                        };
                    }
                    if (table === 'stock_groups') {
                        return {
                            select: () => ({
                                eq: () => ({
                                    maybeSingle: async () => ({ data: { name: 'Furniture' }, error: null }),
                                }),
                            }),
                        };
                    }
                    if (table === 'products') {
                        return {
                            select: (cols: string) => {
                                selectedColumns.push(cols);
                                return {
                                    eq: (col: string, val: unknown) => {
                                        eqFilters.push([col, val]);
                                        return {
                                            ilike: async () => ({
                                                data: [
                                                    { sku: 'LOC.FUR.01.0001' },
                                                    { sku: 'LOC.FUR.01.0004' },
                                                    { sku: 'LOC.FUR.01.MANUAL' },
                                                ],
                                                error: null,
                                            }),
                                        };
                                    },
                                };
                            },
                        };
                    }
                    return {};
                },
            };

            const res = await generateNextProductCode(mockClient, { originType: 'LOCAL' }, 3);
            expect(selectedColumns).toEqual(['sku']);
            expect(eqFilters).toEqual([['stock_group_id', 3]]);
            expect(res).toEqual({
                code: 'LOC.FUR.01.0005',
                originCode: 'LOC',
                groupCode: 'FUR',
                batchCode: '01',
                serial: 5,
            });
        });

        it('returns empty array safely when optional product tables are absent (PGRST205/404)', async () => {
            const rows = await safeOptionalListQuery(
                Promise.resolve({
                    data: null,
                    error: { code: 'PGRST205', message: "Could not find the table 'public.product_attribute_values' in the schema cache" },
                })
            );
            expect(rows).toEqual([]);
        });
    });

    describe('BUG-008(3B): ledgers notes metadata preservation', () => {
        it('preserves storeName and paymentMethod in notes without duplicating tags', () => {
            const notes = buildLedgerNotesWithMetadata('Primary vendor', {
                storeName: 'Banani Showroom',
                paymentMethod: 'Bank Transfer',
            });
            expect(notes).toBe('Primary vendor\n[Store: Banani Showroom] [Payment Method: Bank Transfer]');

            const idempotent = buildLedgerNotesWithMetadata(notes, {
                storeName: 'Banani Showroom',
                paymentMethod: 'Bank Transfer',
            });
            expect(idempotent).toBe(notes);

            expect(parseLedgerMetadataFromNotes(notes)).toEqual({
                store_name: 'Banani Showroom',
                payment_method: 'Bank Transfer',
            });
        });
    });

    describe('BUG-008(3C): bills schema validation & DurableOutbox error classification', () => {
        const makeBillProbeClient = (supportsInstall: boolean) => ({
            from: () => ({
                select: () => ({
                    limit: async () => supportsInstall
                        ? { data: [], error: null }
                        : { data: null, error: { code: 'PGRST204', message: "Could not find the 'installation_charge' column of 'bills'" } },
                }),
            }),
        });

        it('omits zero/empty installation fields so standard bills succeed cleanly', async () => {
            const fields = await buildSchemaSafeBillFields(makeBillProbeClient(false), {
                subtotal: 1500,
                discount_total: 100,
                price_adjustment: 0,
                installation_charge: 0,
                installation_note: '',
                grand_total: 1400,
            });
            expect(fields).toEqual({
                subtotal: 1500,
                discount_total: 100,
                price_adjustment: 0,
                grand_total: 1400,
            });
            expect('installation_charge' in fields).toBe(false);
            expect('installation_note' in fields).toBe(false);
        });

        it('rejects non-zero installation charge cleanly when TrueNAS bills lacks installation_charge', async () => {
            expect(await billsSupportsInstallationColumns(makeBillProbeClient(false))).toBe(false);
            await expect(
                buildSchemaSafeBillFields(makeBillProbeClient(false), {
                    subtotal: 1000,
                    discount_total: 0,
                    installation_charge: 250,
                    installation_note: 'Wall mount',
                    grand_total: 1250,
                })
            ).rejects.toThrow(/lacks installation_charge/i);
        });

        it('preserves installation_charge and installation_note when active schema supports them and rejects total mismatches', async () => {
            const fields = await buildSchemaSafeBillFields(makeBillProbeClient(true), {
                subtotal: 1000,
                discount_total: 50,
                installation_charge: 250,
                installation_note: 'Wall mount',
                grand_total: 1200,
            });
            expect(fields.installation_charge).toBe(250);
            expect(fields.installation_note).toBe('Wall mount');

            await expect(
                buildSchemaSafeBillFields(makeBillProbeClient(true), {
                    subtotal: 1000,
                    discount_total: 0,
                    installation_charge: 100,
                    grand_total: 9999,
                })
            ).rejects.toThrow(/Bill total mismatch/i);
        });

        it('classifies PGRST204 and PGRST205 as permanent outbox errors while keeping transient timeouts retryable', () => {
            const outbox = DurableOutboxService.getInstance();
            expect(outbox.classifyError({ code: 'PGRST204', message: "Could not find the 'installation_charge' column" }).isPermanent).toBe(true);
            expect(outbox.classifyError({ code: 'PGRST205', message: "Could not find the table 'public.client_error_reports'" }).isPermanent).toBe(true);
            expect(outbox.classifyError({ code: '504', message: 'Gateway timeout' }).isPermanent).toBe(false);
        });
    });

    describe('BUG-008(3E): TelemetryEngine 404 latch on missing client_error_reports', () => {
        let engine: TelemetryEngine;

        beforeEach(() => {
            engine = TelemetryEngine.getInstance();
            (engine as any).remoteTableUnavailable = false;
            (engine as any).remotePruneUnavailable = false;
            (engine as any).offlineQueue = [];
        });

        it('latches remoteTableUnavailable after first PGRST205 404 and prevents repeated HTTP failures', async () => {
            const insertMock = vi.fn().mockResolvedValue({
                error: { code: 'PGRST205', status: 404, message: "Could not find the table 'public.client_error_reports' in the schema cache" },
            });
            const rpcMock = vi.fn().mockResolvedValue({
                data: null,
                error: { code: 'PGRST202', status: 404, message: 'Could not find the function public.prune_old_client_error_reports' },
            });
            const mockSupabase: any = {
                from: () => ({ insert: insertMock }),
                rpc: rpcMock,
                auth: { getSession: async () => ({ data: { session: { access_token: 'tok' } }, error: null }) },
            };

            engine.registerClients({ supabase: mockSupabase, supabaseAdmin: mockSupabase });
            const firstRes = await engine.sendDiagnosticTest();
            expect(firstRes.success).toBe(true);
            expect(insertMock).toHaveBeenCalledTimes(1);
            expect((engine as any).remoteTableUnavailable).toBe(true);

            // Subsequent flush & test must not issue any more HTTP inserts to missing table
            await engine.flushOfflineQueue();
            const secondRes = await engine.sendDiagnosticTest();
            expect(secondRes.success).toBe(true);
            expect(insertMock).toHaveBeenCalledTimes(1);

            const adminRes = await engine.getAdminErrorReports({});
            expect(adminRes.success).toBe(true);
            expect(adminRes.data).toEqual([]);

            const pruneRes = await engine.pruneRemoteReports();
            expect(pruneRes.success).toBe(true);
            expect(pruneRes.deletedCount).toBe(0);
            expect(isMissingSchemaError({ code: 'PGRST205' })).toBe(true);
        });
    });

    describe('BUG-008(3G): users cloud profile sync non-null username & conflict protection', () => {
        it('resolves non-empty usernames and blocks cross-account auth_id conflicts', async () => {
            expect(resolveSyncUsername({ username: '  alice_sales  ', email: 'a@b.com' })).toBe('alice_sales');
            expect(resolveSyncUsername({ username: '', email: 'Bob.Ross@example.com' })).toBe('bob.ross');

            const insertedPayloads: any[] = [];
            const mockAdmin: any = {
                from: () => ({
                    select: () => ({
                        eq: (_col: string, val: string) => ({
                            maybeSingle: async () => val === 'conflict-user'
                                ? { data: { id: 9, auth_id: 'other-auth-uuid', username: 'conflict-user' }, error: null }
                                : { data: null, error: null },
                        }),
                        ilike: () => ({ maybeSingle: async () => ({ data: null, error: null }) }),
                    }),
                    insert: async (payload: any) => {
                        insertedPayloads.push(payload);
                        return { error: null };
                    },
                    update: () => ({ eq: async () => ({ error: null }) }),
                }),
            };

            const okRes = await syncUserCloudProfile(mockAdmin, {
                authUserId: 'auth-uuid-1',
                username: 'new_staff',
                groupId: 2,
                email: 'new_staff@example.com',
                fullName: 'New Staff',
            });
            expect(okRes.success).toBe(false);
            expect(okRes.error).toMatch(/decommissioned/i);
            expect(insertedPayloads).toHaveLength(0);

            const conflictRes = await syncUserCloudProfile(mockAdmin, {
                authUserId: 'new-auth-uuid',
                username: 'conflict-user',
                groupId: 2,
            });
            expect(conflictRes.success).toBe(false);
            expect(conflictRes.error).toMatch(/decommissioned/i);
        });
    });

    describe('BUG-009 & BUG-010: Clean service shutdown & null vs zero price preservation', () => {
        it('shuts down nas-connection-service server cleanly without open handles', async () => {
            const srv = createServer();
            await new Promise<void>(resolve => srv.listen(0, '127.0.0.1', resolve));
            await shutdownService(srv);
            expect(srv.listening).toBe(false);
        });

        it('preserves null and legitimate zero prices without || 0 coercion', () => {
            expect(preserveNullablePrice(null)).toBeNull();
            expect(preserveNullablePrice(undefined)).toBeNull();
            expect(preserveNullablePrice('')).toBeNull();
            expect(preserveNullablePrice('   ')).toBeNull();
            expect(preserveNullablePrice(-10)).toBeNull();
            expect(preserveNullablePrice('invalid')).toBeNull();

            expect(preserveNullablePrice(0)).toBe(0);
            expect(preserveNullablePrice('0')).toBe(0);
            expect(preserveNullablePrice(14670)).toBe(14670);
            expect(preserveNullablePrice('1234.567')).toBe(1234.57);
        });
    });

    describe('BUG-008(3F): MakeOrderService 2331 approval snapshots item_cost_price', () => {
        it('updates make_order_items using item_cost_price (unit cost) and never writes legacy cost_price', async () => {
            const supaMod = await import('../../electron/supabase');
            const versionMod = await import('../../electron/services/make/MakeVersionService');
            const itemUpdates: any[] = [];

            vi.spyOn(versionMod.MakeVersionService, 'createSnapshot').mockResolvedValue({ success: true, versionNumber: 2 });
            vi.spyOn(versionMod.MakeVersionService, 'recordApprovalAudit').mockResolvedValue({ success: true } as any);

            const mockClient: any = {
                from: (table: string) => {
                    let pendingUpdatePayload: any = null;
                    const chain: any = {
                        select: () => chain,
                        eq: () => chain,
                        in: () => chain,
                        maybeSingle: async () => {
                            if (table === 'make_orders') {
                                return {
                                    data: {
                                        id: 77,
                                        order_number: 'ORD-2331',
                                        furniture_name: '2331 3-Person Workstation',
                                        sale_price: 29340,
                                        cost_price: 20000,
                                        amount_due: 0,
                                        money_received: 29340,
                                        payment_status: 'paid',
                                        approval_status: 'awaiting_designer',
                                        admin_approval_status: 'pending_review',
                                        production_hold: true,
                                        current_version: 1,
                                        custom_details: {},
                                    },
                                    error: null,
                                };
                            }
                            return { data: null, error: null };
                        },
                        update: (payload: any) => {
                            pendingUpdatePayload = payload;
                            return chain;
                        },
                        insert: () => chain,
                        then: (resolve: any) => {
                            if (table === 'make_order_items' && pendingUpdatePayload) {
                                itemUpdates.push(pendingUpdatePayload);
                                return resolve({ error: null });
                            }
                            if (table === 'make_order_items') {
                                return resolve({
                                    data: [{ id: 501, order_id: 77, product_id: 2331, product_name: '2331', quantity: 2, item_cost_price: null }],
                                    error: null,
                                });
                            }
                            if (table === 'make_products') {
                                return resolve({ data: [{ id: 2331, product_code: '2331' }], error: null });
                            }
                            return resolve({ data: [], error: null });
                        },
                    };
                    return chain;
                },
            };

            vi.spyOn(supaMod.failoverEngine, 'getActiveQueryClient').mockReturnValue(mockClient);
            vi.spyOn(supaMod.failoverEngine, 'executeWrite').mockImplementation(async (writeFn: any) => writeFn(mockClient));

            const res = await MakeOrderService.approveOrder({
                orderId: 77,
                actorSession: { userId: 9001, username: 'qa_admin', fullName: 'QA Admin', role: 'superadmin' },
                override: {
                    overrideReason: 'Verified invoice quote',
                    authorizedBy: 'QA Admin',
                    timestamp: new Date().toISOString(),
                },
            });

            expect(res.success).toBe(true);
            expect(itemUpdates).toHaveLength(1);
            expect(itemUpdates[0]).toEqual({ item_cost_price: 10000 });
            expect('cost_price' in itemUpdates[0]).toBe(false);
        });
    });
});
