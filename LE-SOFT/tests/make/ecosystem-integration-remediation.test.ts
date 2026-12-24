import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import crypto from 'crypto';
import fs from 'fs';
import os from 'os';
import path from 'path';

import { supabase, failoverEngine, saveSupabaseConfig, reinitSupabaseClients, getNasStorageAuthHeaders } from '../../electron/supabase';
import { MakeOrderService } from '../../electron/services/make/MakeOrderService';
import { SessionManager } from '../../electron/session-manager';
import { DurableOutboxService } from '../../electron/services/outbox/DurableOutboxService';
import { DurableUploadService } from '../../electron/services/media/DurableUploadService';
import { SupabaseQuotaManager } from '../../electron/services/quota/SupabaseQuotaManager';
import { downloadPdfFromNas } from '../../electron/ipc/handlers/make';
import {
    encryptField,
    decryptField,
    encryptObject,
    decryptObject,
    initEncryptionKey,
    clearEncryptionKey,
} from '../../electron/field-encryption';
import {
    encryptStandardSecret,
    _setSafeStorageForTesting,
    _setCustomUserDataPathForTesting,
    _clearFallbackKeyCacheForTesting,
} from '../../electron/secure-storage';

function signTestJwt(secret: string, claims: Record<string, any>): string {
    const hdr = Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' })).toString('base64url');
    const body = Buffer.from(JSON.stringify(claims)).toString('base64url');
    const sig = crypto.createHmac('sha256', secret).update(`${hdr}.${body}`).digest('base64url');
    return `${hdr}.${body}.${sig}`;
}

function createMockSafeStorage() {
    const key = crypto.randomBytes(32);
    return {
        isEncryptionAvailable: () => true,
        encryptString: (plaintext: string): Buffer => {
            const iv = crypto.randomBytes(12);
            const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
            const ct = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
            const tag = cipher.getAuthTag();
            return Buffer.concat([iv, tag, ct]);
        },
        decryptString: (encrypted: Buffer): string => {
            const iv = encrypted.subarray(0, 12);
            const tag = encrypted.subarray(12, 28);
            const ct = encrypted.subarray(28);
            const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
            decipher.setAuthTag(tag);
            return decipher.update(ct).toString('utf8') + decipher.final('utf8');
        },
    };
}

function createStatefulOrderSupabaseMock(options?: { failHeaderUpdate?: { code?: string; message: string } | null }) {
    const orderRow: any = {
        id: 501,
        order_number: 'MK-REMED-501',
        quantity: 1,
        cost_price: 4000,
        sale_price: 10000,
        discount_type: 'fixed',
        discount_value: 0,
        discount_amount: 0,
        final_price: 10000,
        money_received: 5000,
        amount_due: 5000,
        payment_status: 'partial',
        production_hold: true,
        hold_reason: 'Outstanding balance of ৳5,000 due',
        admin_approval_status: 'none',
        current_version: 1,
        approved_version: 1,
        approval_status: 'sales_approved',
        status: 'Placed',
        is_approved: true,
        delivery_address: 'Old Dhaka',
    };
    const itemRows: any[] = [
        {
            id: 901,
            order_id: 501,
            product_id: 10,
            product_name: 'Executive Desk',
            quantity: 1,
            item_cost_price: 4000,
            item_sale_price: 10000,
            spec_name: 'Oak',
            size_label: '1600x800',
            color_name: 'Natural',
        },
    ];
    const versions: any[] = [
        { id: 1, order_id: 501, version_number: 1, snapshot: { order: { ...orderRow }, items: [{ ...itemRows[0] }] } },
    ];
    const audits: any[] = [];
    const updates: any[] = [];
    const capturedHeaderUpdatePayloads: any[] = [];
    const capturedPricingRpcCalls: Array<{ name: string; args: any }> = [];

    const tableStore: Record<string, any[]> = {
        make_orders: [orderRow],
        make_order_items: itemRows,
        make_order_versions: versions,
        make_order_alteration_log: audits,
        make_order_updates: updates,
    };

    const createBuilder = (table: string) => {
        const filters: Array<{ col: string; val: any }> = [];
        let op: 'select' | 'insert' | 'update' | 'delete' = 'select';
        let payload: any = null;
        let singleMode: 'none' | 'single' | 'maybeSingle' = 'none';

        const applyFilters = (rows: any[]) =>
            rows.filter((r) => filters.every((f) =>
                f.val instanceof Set ? f.val.has(String(r[f.col])) : String(r[f.col]) === String(f.val)
            ));

        const execute = async () => {
            const rows = tableStore[table] || [];
            if (op === 'select') {
                const matched = applyFilters(rows).map((r) => ({ ...r }));
                if (singleMode === 'maybeSingle') return { data: matched[0] ?? null, error: null };
                if (singleMode === 'single') {
                    return matched[0] ? { data: matched[0], error: null } : { data: null, error: { message: 'Not found' } };
                }
                return { data: matched, error: null };
            }

            if (op === 'insert') {
                const batch = Array.isArray(payload) ? payload : [payload];
                const inserted = batch.map((row, idx) => ({ id: Date.now() + idx + rows.length + 1, ...row }));
                rows.push(...inserted);
                if (singleMode === 'maybeSingle' || singleMode === 'single') {
                    return { data: inserted[0], error: null };
                }
                return { data: inserted, error: null };
            }

            if (op === 'update') {
                if (table === 'make_orders') {
                    capturedHeaderUpdatePayloads.push({ ...payload });
                    if (options?.failHeaderUpdate) {
                        return { data: null, error: options.failHeaderUpdate };
                    }
                }
                const matched = applyFilters(rows);
                for (const r of matched) Object.assign(r, payload);
                if (singleMode === 'maybeSingle' || singleMode === 'single') {
                    return { data: matched[0] ? { ...matched[0] } : null, error: null };
                }
                return { data: matched.map((r) => ({ ...r })), error: null };
            }

            if (op === 'delete') {
                const toDelete = new Set(applyFilters(rows));
                tableStore[table] = rows.filter((r) => !toDelete.has(r));
                return { data: Array.from(toDelete), error: null };
            }

            return { data: null, error: null };
        };

        const builder: any = {
            select: () => builder,
            insert: (p: any) => { op = 'insert'; payload = p; return builder; },
            update: (p: any) => { op = 'update'; payload = p; return builder; },
            delete: () => { op = 'delete'; return builder; },
            eq: (col: string, val: any) => { filters.push({ col, val }); return builder; },
            in: (col: string, vals: any[]) => {
                const set = new Set((vals || []).map(String));
                filters.push({ col, val: set });
                return builder;
            },
            order: () => builder,
            single: () => { singleMode = 'single'; return execute(); },
            maybeSingle: () => { singleMode = 'maybeSingle'; return execute(); },
            then: (resolve: (val: any) => any, reject?: (err: any) => any) => execute().then(resolve, reject),
        };
        return builder;
    };

    const rpcMock = vi.fn(async (name: string, args: any) => {
        capturedPricingRpcCalls.push({ name, args });
        return options?.failHeaderUpdate
            ? { data: null, error: options.failHeaderUpdate } as any
            : { data: { success: true }, error: null } as any;
    });
    const mockClient: any = {
        from: vi.fn((table: string) => createBuilder(table)),
        rpc: rpcMock,
    };
    const queryClientSpy = vi.spyOn(failoverEngine, 'getActiveQueryClient').mockReturnValue(mockClient);
    const activeClientSpy = vi.spyOn(failoverEngine, 'getActiveClient').mockReturnValue(mockClient);
    const execWriteSpy = vi.spyOn(failoverEngine, 'executeWrite').mockImplementation(
        async (writeFn: (client: any) => any) => writeFn(mockClient)
    );
    // Keep reference to supabase proxy intact to confirm active route through proxy
    expect(supabase).toBeDefined();

    return {
        tableStore,
        capturedHeaderUpdatePayloads,
        capturedPricingRpcCalls,
        restore: () => {
            queryClientSpy.mockRestore();
            activeClientSpy.mockRestore();
            execWriteSpy.mockRestore();
        },
    };
}

describe('Ecosystem Integration Remediation — P0/P1 Desktop Regressions', () => {
    const tempDirs: string[] = [];

    const createTempDir = (prefix: string) => {
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
        tempDirs.push(dir);
        return dir;
    };

    beforeEach(() => {
        DurableOutboxService.getInstance().stopWorker();
        DurableUploadService.getInstance().stopWorker();
        SessionManager.setOperatorSessionToken('synthetic-test-operator-session');
    });

    afterEach(() => {
        _setSafeStorageForTesting(null);
        _setCustomUserDataPathForTesting(null);
        _clearFallbackKeyCacheForTesting();
        clearEncryptionKey();
        vi.restoreAllMocks();
        vi.unstubAllEnvs();
        while (tempDirs.length > 0) {
            const dir = tempDirs.pop()!;
            try { fs.rmSync(dir, { recursive: true, force: true }); } catch {}
        }
    });

    it('P0-DT-1a: alterOrder routes atomically through le_make_desktop_alter_order without direct header patches', async () => {
        const { capturedHeaderUpdatePayloads, capturedPricingRpcCalls } = createStatefulOrderSupabaseMock();

        const res = await MakeOrderService.alterOrder(
            501,
            { quantity: 3 },
            'Designer One',
            'furniture_designer',
            undefined,
            'Customer increased desk quantity to 3',
            { userId: 2, username: 'designer', fullName: 'Designer One', role: 'furniture_designer' }
        );

        expect(res.success).toBe(true);
        expect(capturedHeaderUpdatePayloads).toHaveLength(0);
        expect(capturedPricingRpcCalls).toHaveLength(1);
        expect(capturedPricingRpcCalls[0].name).toBe('le_make_desktop_alter_order');
        expect(capturedPricingRpcCalls[0].args).toMatchObject({
            p_session_token: 'synthetic-test-operator-session',
            p_order_id: 501,
            p_header_changes: { quantity: 3 },
            p_reason: 'Customer increased desk quantity to 3'
        });
    });

    it('P0-DT-1b: alterOrder fails closed atomically with zero partial client writes when RPC fails', async () => {
        const { tableStore } = createStatefulOrderSupabaseMock({
            failHeaderUpdate: { code: '42703', message: 'simulated atomic alteration failure' },
        });

        const res = await MakeOrderService.alterOrder(
            501,
            { quantity: 4 },
            'Designer One',
            'furniture_designer',
            undefined,
            'Header failure rollback test',
            { userId: 2, username: 'designer', fullName: 'Designer One', role: 'furniture_designer' }
        );

        expect(res.success).toBe(false);
        expect(res.error).toContain('simulated atomic alteration failure');
        expect(tableStore.make_order_items[0].quantity).toBe(1);
        expect(tableStore.make_order_versions.length).toBe(1);
        expect(tableStore.make_order_alteration_log.length).toBe(0);
    });

    it('P0-DT-1c & P1-WP+DT-1: saveDesignerSpecsAndPricing routes through single atomic RPC and fails closed on error', async () => {
        const okMock = createStatefulOrderSupabaseMock();
        const okRes = await MakeOrderService.saveDesignerSpecsAndPricing({
            orderId: 501,
            costPrice: 12000,
            salePrice: 25000,
            items: [{
                id: 901,
                quantity: 2,
                item_cost_price: 6000,
                item_sale_price: 12500,
                spec_name: 'Oak Veneer',
                size_label: '1800x800',
                color_name: 'Walnut',
            }],
            actorSession: {
                userId: 2,
                username: 'designer',
                fullName: 'Designer One',
                role: 'furniture_designer',
                permissions: { set_make_cost_price: true, set_make_sale_price: true },
            },
        });
        expect(okRes.success).toBe(true);
        expect(okMock.capturedPricingRpcCalls[0].name).toBe('le_make_desktop_save_pricing_and_specs');
        expect(okMock.capturedPricingRpcCalls[0].args.p_cost_price).toBe('12000.00');
        expect(okMock.capturedPricingRpcCalls[0].args.p_sale_price).toBe('25000.00');

        okMock.restore();

        const failMock = createStatefulOrderSupabaseMock({
            failHeaderUpdate: { code: '500', message: 'forced pricing header error' },
        });
        const failRes = await MakeOrderService.saveDesignerSpecsAndPricing({
            orderId: 501,
            costPrice: 14000,
            salePrice: 28000,
            items: [{
                id: 901,
                quantity: 5,
                item_cost_price: 2800,
                item_sale_price: 5600,
                spec_name: 'Mutated Spec',
                size_label: '2000x900',
                color_name: 'Ash',
            }],
            actorSession: {
                userId: 2,
                username: 'designer',
                fullName: 'Designer One',
                role: 'furniture_designer',
                permissions: { set_make_cost_price: true, set_make_sale_price: true },
            },
        });
        expect(failRes.success).toBe(false);
        expect(failMock.tableStore.make_order_items[0].quantity).toBe(1);
        expect(failMock.tableStore.make_order_items[0].spec_name).toBe('Oak');
        expect(failMock.tableStore.make_order_versions.length).toBe(1);
    });

    it('P0-DT-2a: DurableOutboxService executes TrueNAS first and completes without blocking on Supabase 402/quota failure', async () => {
        const outbox = DurableOutboxService.getInstance();
        const quotaMgr = SupabaseQuotaManager.getInstance();
        vi.spyOn(quotaMgr, 'reserveDatabaseQuota').mockResolvedValue(true);
        vi.spyOn(quotaMgr, 'releaseDatabaseQuota').mockResolvedValue(true);
        const nasInserts: any[] = [];
        const sbInserts: any[] = [];

        const nasClientMock: any = {
            from: vi.fn((table: string) => ({
                select: vi.fn(() => ({
                    eq: vi.fn(() => ({ maybeSingle: async () => ({ data: null, error: null }) })),
                })),
                insert: vi.fn((payload: any) => {
                    nasInserts.push({ table, payload });
                    return {
                        select: () => ({
                            maybeSingle: async () => ({ data: { id: 101 + nasInserts.length }, error: null }),
                        }),
                    };
                }),
            })),
        };
        const sbClientMock: any = {
            from: vi.fn((table: string) => {
                const errRes = { data: null, error: { status: 402, code: 'P0002', message: '402 Payment Required / Quota Exceeded' } };
                return {
                    select: vi.fn(() => ({
                        eq: vi.fn(() => ({ maybeSingle: async () => ({ data: null, error: null }) })),
                    })),
                    insert: vi.fn((payload: any) => {
                        sbInserts.push({ table, payload });
                        return { select: () => ({ maybeSingle: async () => errRes }) };
                    }),
                };
            }),
        };

        outbox.registerClients({ nas: nasClientMock, supabase: sbClientMock });
        const nasOnlyOp = outbox.enqueueSingle({
            entityType: 'make_orders',
            operation: 'insert',
            target: 'nas',
            payload: { order_number: 'ORD-NAS-ONLY-01', quantity: 1 },
        });
        const bothOp = outbox.enqueueSingle({
            entityType: 'make_orders',
            operation: 'insert',
            target: 'both',
            payload: { order_number: 'ORD-BOTH-NAS-01', quantity: 1 },
        });

        await outbox.drainNextBatch(10);

        const op1 = (outbox as any).db.prepare('SELECT status FROM outbox_operations WHERE id = ?').get(nasOnlyOp);
        const op2 = (outbox as any).db.prepare('SELECT status FROM outbox_operations WHERE id = ?').get(bothOp);
        expect(op1.status).toBe('completed');
        expect(op2.status).toBe('completed');
        expect(nasInserts.length).toBe(2);
        // TrueNAS-only architecture: neither 'nas' nor 'both' ever writes to decommissioned Supabase.
        expect(sbInserts).toHaveLength(0);
    });

    it('P0-DT-2b: DurableUploadService uploads directly to TrueNAS Storage without blocking on SupabaseQuotaManager exhaustion', async () => {
        const uploadService = DurableUploadService.getInstance();
        const quotaMgr = SupabaseQuotaManager.getInstance();
        const reserveSpy = vi.spyOn(quotaMgr, 'reserveStorageQuota').mockResolvedValue(false);
        const sbUploadSpy = vi.fn().mockRejectedValue(new Error('402 Supabase Quota Exhausted'));

        uploadService.registerClients({
            nas: {
                from: vi.fn(() => ({
                    select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: { id: 77, pdf_urls: [] }, error: null }) }) }),
                    update: () => ({ eq: () => ({ select: async () => [{ id: 77 }] }) }),
                })),
            } as any,
            supabase: {
                storage: { from: vi.fn(() => ({ upload: sbUploadSpy })) },
            } as any,
        });

        const payload = Buffer.from('DIRECT-TRUENAS-PRIMARY-IMAGE');
        const staged = await uploadService.stageFile(payload, 'direct_nas.webp', 'image/webp', 'products');
        vi.spyOn(uploadService, 'uploadToNasStorage').mockResolvedValue({
            success: true,
            url: `https://storage.lenas.me/files/products/${staged.fileName}`,
            sha256: staged.sha256,
        });

        const result = await uploadService.dispatchUpload(staged.id);
        expect(result.success).toBe(true);
        expect(result.status).toBe('synced_nas');
        expect(reserveSpy).not.toHaveBeenCalled();
        expect(sbUploadSpy).not.toHaveBeenCalled();
    });

    it('P1-DT-2: downloadPdfFromNas attaches workstation NAS bearer token while never leaking CF headers over HTTP', async () => {
        const userDir = createTempDir('lesoft-pdf-jwt-');
        const downloadDir = createTempDir('lesoft-pdf-dl-');
        _setCustomUserDataPathForTesting(userDir);
        _setSafeStorageForTesting(createMockSafeStorage());
        vi.stubEnv('LE_SOFT_ENVIRONMENT', 'testing');
        vi.stubEnv('NAS_STORAGE_URL', 'http://127.0.0.1:8081');
        vi.stubEnv('CF_ACCESS_CLIENT_ID', 'cf-secret-id');
        vi.stubEnv('CF_ACCESS_CLIENT_SECRET', 'cf-secret-val');

        const now = Math.floor(Date.now() / 1000);
        const testJwt = signTestJwt('test-jwt-secret-32-chars-minimum-len', {
            role: 'nas_authenticated',
            sub: 'test-workstation',
            iat: now,
            exp: now + 3600,
        });
        saveSupabaseConfig({
            url: 'http://127.0.0.1:54321',
            anonKey: 'test-anon-key',
            nasUrl: 'http://127.0.0.1:3001',
            nasStorageUrl: 'http://127.0.0.1:8081',
            nasJwtToken: testJwt,
            cfAccessClientId: 'cf-secret-id',
            cfAccessClientSecret: 'cf-secret-val',
        });

        expect(getNasStorageAuthHeaders()).toEqual({ Authorization: `Bearer ${testJwt}` });

        let capturedHeaders: Record<string, string> = {};
        const electron = await import('electron');
        (electron as any).net = {
            fetch: vi.fn(async (_url: string, init?: any) => {
                capturedHeaders = init?.headers || {};
                return new Response(Buffer.from('%PDF-1.4 AUTH'), { status: 200 });
            }),
        };

        const dlRes = await downloadPdfFromNas('http://127.0.0.1:8081/files/make-order-files/auth-doc.pdf', 'auth-doc.pdf', downloadDir);
        expect(dlRes.success).toBe(true);
        expect(capturedHeaders.Authorization).toBe(`Bearer ${testJwt}`);
        expect(capturedHeaders['CF-Access-Client-Id']).toBeUndefined();
        expect(capturedHeaders['CF-Access-Client-Secret']).toBeUndefined();

        reinitSupabaseClients();
    });

    it('P1-DT-4: Multi-workstation e3: derives identical shared key across distinct userData dirs while preserving legacy machine-seed decryption', () => {
        const dirA = createTempDir('lesoft-ws-a-');
        const dirB = createTempDir('lesoft-ws-b-');
        const dirC = createTempDir('lesoft-ws-c-');
        const mockSafeStorage = createMockSafeStorage();
        _setSafeStorageForTesting(mockSafeStorage);

        const sharedCfg = {
            url: 'http://127.0.0.1:54321',
            anonKey: 'shared-workspace-anon-key-2026',
            fieldEncryptionKey: 'shared-workspace-master-secret-2026',
        };
        const otherCfg = {
            url: 'http://127.0.0.1:54321',
            anonKey: 'shared-workspace-anon-key-2026',
            fieldEncryptionKey: 'different-workspace-master-secret',
        };

        fs.writeFileSync(path.join(dirA, 'supabase-config.json'), JSON.stringify(sharedCfg), 'utf-8');
        fs.writeFileSync(path.join(dirB, 'supabase-config.json'), JSON.stringify(sharedCfg), 'utf-8');
        fs.writeFileSync(path.join(dirC, 'supabase-config.json'), JSON.stringify(otherCfg), 'utf-8');

        // Seed a legacy machine-local .field-master-seed.key on Workstation A to verify backward compatibility
        const legacySeed = crypto.randomBytes(32);
        _setCustomUserDataPathForTesting(dirA);
        _clearFallbackKeyCacheForTesting();
        fs.writeFileSync(path.join(dirA, '.field-master-seed.key'), encryptStandardSecret(legacySeed.toString('hex')), 'utf-8');

        const legacySalt = crypto.createHash('sha256').update(legacySeed).digest();
        const legacyMachineKey = Buffer.from(
            crypto.hkdfSync(
                'sha256',
                Buffer.concat([legacySeed, Buffer.from(sharedCfg.anonKey, 'utf-8')]),
                legacySalt,
                Buffer.from('lesoft-field-master-v3', 'utf-8'),
                32
            )
        );
        const recSalt = crypto.randomBytes(16);
        const recIv = crypto.randomBytes(12);
        const recKey = Buffer.from(crypto.hkdfSync('sha256', legacyMachineKey, recSalt, Buffer.from('lesoft-field-encryption-v3', 'utf-8'), 32));
        const cipher = crypto.createCipheriv('aes-256-gcm', recKey, recIv);
        const encryptedPayload = Buffer.concat([cipher.update('Legacy Single-PC Record', 'utf8'), cipher.final()]);
        const legacyCiphertext = `e3:${Buffer.concat([recSalt, recIv, cipher.getAuthTag(), encryptedPayload]).toString('base64')}`;

        // 1. Workstation A decrypts legacy local record AND encrypts new records using shared multi-workstation key
        clearEncryptionKey();
        initEncryptionKey();
        expect(decryptField(legacyCiphertext)).toBe('Legacy Single-PC Record');

        const writtenByA = encryptObject({
            customer_name: 'Alice Client',
            company_name: 'Leading Edge Studio Ltd',
            customer_address: 'House 42, Banani, Dhaka',
            customer_mobile: '01711009988',
        });
        expect(writtenByA.company_name.startsWith('e3:')).toBe(true);
        expect(writtenByA.customer_address.startsWith('e3:')).toBe(true);
        expect(writtenByA.customer_mobile.startsWith('e3:')).toBe(true);
        expect(writtenByA.customer_name).toBe('Alice Client');

        // 2. Workstation B (fresh dir, no .field-master-seed.key created or copied) decrypts Workstation A's e3: fields
        _setCustomUserDataPathForTesting(dirB);
        clearEncryptionKey();
        initEncryptionKey();
        expect(fs.existsSync(path.join(dirB, '.field-master-seed.key'))).toBe(false);

        const decryptedByB = decryptObject(writtenByA);
        expect(decryptedByB.company_name).toBe('Leading Edge Studio Ltd');
        expect(decryptedByB.customer_address).toBe('House 42, Banani, Dhaka');
        expect(decryptField(writtenByA.customer_mobile)).toBe('01711009988');

        // 3. Unauthorized Workstation C (different workspace key) fails GCM authentication and keeps ciphertext
        _setCustomUserDataPathForTesting(dirC);
        clearEncryptionKey();
        initEncryptionKey();
        const decryptedByC = decryptObject(writtenByA);
        expect(decryptedByC.company_name).toBe(writtenByA.company_name);
        expect(decryptedByC.customer_address).toBe(writtenByA.customer_address);

        // 4. Bounded varchar / portal operational keys remain plaintext to avoid varchar(50/100) overflow and cross-app breakage
        const boundedOrderPayload = encryptObject({
            order_number: 'MAKE-2026-999111',
            quote_number: 'LE-Q-2026-888',
            approval_status: 'awaiting_designer',
            payment_status: 'partial',
            discount_type: 'percentage',
            color_name: 'Deep Espresso Walnut Veneer (27+ chars stays under varchar 100)',
            fabric_color: 'Charcoal Slate',
            wood_finish: 'Natural Matte',
            special_instructions: 'Deliver before 5 PM',
        });
        expect(boundedOrderPayload.order_number).toBe('MAKE-2026-999111');
        expect(boundedOrderPayload.quote_number).toBe('LE-Q-2026-888');
        expect(boundedOrderPayload.approval_status).toBe('awaiting_designer');
        expect(boundedOrderPayload.payment_status).toBe('partial');
        expect(boundedOrderPayload.discount_type).toBe('percentage');
        expect(boundedOrderPayload.color_name).toBe('Deep Espresso Walnut Veneer (27+ chars stays under varchar 100)');
        expect(boundedOrderPayload.fabric_color).toBe('Charcoal Slate');
        expect(boundedOrderPayload.wood_finish).toBe('Natural Matte');
        expect(boundedOrderPayload.special_instructions.startsWith('e3:')).toBe(true);
    });
});
