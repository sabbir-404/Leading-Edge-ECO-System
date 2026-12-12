import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { ipcMain } from 'electron';

const hoisted = vi.hoisted(() => {
    const fsSync = require('node:fs');
    const osMod = require('node:os');
    const pathMod = require('node:path');
    const initTmp = fsSync.mkdtempSync(pathMod.join(osMod.tmpdir(), 'lesoft-w3-init-'));
    return {
        initTmp,
        ipcHandlers: new Map<string, Function>(),
        ipcHandlerCallCounts: new Map<string, number>(),
        mockOutboxReplay: vi.fn().mockReturnValue(true),
        mockOutboxReplayAll: vi.fn().mockReturnValue(2),
        mockQuotaAudit: vi.fn().mockResolvedValue({ totalUsedBytes: 123 }),
        mockUploadDispatch: vi.fn().mockResolvedValue({ success: true, status: 'synced_nas' }),
        mockReconcileFallbackWrites: vi.fn().mockResolvedValue({ synced: 1 }),
        mockMaintainRetention: vi.fn().mockResolvedValue({ pruned: 0 }),
        mockBootstrapFallback: vi.fn().mockResolvedValue({ ok: true }),
    };
});

vi.mock('electron', () => ({
    ipcMain: {
        handle: vi.fn((channel: string, listener: Function) => {
            hoisted.ipcHandlers.set(channel, listener);
        }),
        on: vi.fn(),
        emit: vi.fn(),
        removeHandler: vi.fn(),
    },
    BrowserWindow: {
        getFocusedWindow: vi.fn(() => null),
        getAllWindows: vi.fn(() => []),
    },
    app: {
        getPath: vi.fn(() => process.env.W3_TEST_USERDATA || hoisted.initTmp),
        isPackaged: false,
        getName: vi.fn().mockReturnValue('LE-SOFT'),
        getVersion: vi.fn().mockReturnValue('1.9.2'),
    },
    dialog: {
        showOpenDialog: vi.fn(),
        showSaveDialog: vi.fn(),
        showMessageBox: vi.fn(),
    },
}));

vi.mock('../../electron/supabase', () => {
    const mockQueryBuilder: any = {
        select: vi.fn().mockReturnThis(),
        insert: vi.fn().mockReturnThis(),
        update: vi.fn().mockReturnThis(),
        delete: vi.fn().mockReturnThis(),
        eq: vi.fn().mockReturnThis(),
        neq: vi.fn().mockReturnThis(),
        not: vi.fn().mockReturnThis(),
        in: vi.fn().mockReturnThis(),
        or: vi.fn().mockReturnThis(),
        ilike: vi.fn().mockReturnThis(),
        order: vi.fn().mockReturnThis(),
        limit: vi.fn().mockReturnThis(),
        maybeSingle: vi.fn().mockResolvedValue({ data: { id: 10, password_hash: 'badhash', email: 'u@example.com', username: 'user10' }, error: null }),
        single: vi.fn().mockResolvedValue({ data: { id: 10, role: 'operator', username: 'user10' }, error: null }),
        then: (resolve: any) => Promise.resolve({ data: [], error: null }).then(resolve),
    };

    const client = {
        from: vi.fn().mockReturnValue(mockQueryBuilder),
        rpc: vi.fn().mockResolvedValue({ data: null, error: null }),
        channel: vi.fn().mockReturnValue({ send: vi.fn().mockResolvedValue({}) }),
        removeChannel: vi.fn(),
        auth: {
            getSession: vi.fn().mockResolvedValue({ data: { session: null }, error: null }),
            signInWithPassword: vi.fn().mockResolvedValue({ data: null, error: { message: 'Invalid login credentials' } }),
        },
    };

    return {
        default: client,
        supabase: client,
        supabaseClient: client,
        nasClient: {
            from: vi.fn().mockReturnValue(mockQueryBuilder),
            rpc: vi.fn().mockImplementation(async (fnName: string, params: any = {}) => {
                if (!params?.p_session_token) {
                    return { data: null, error: { code: '42501', message: 'UNAUTHORIZED_SESSION' } };
                }
                if (fnName === 'erp_verify_admin_password') {
                    return { data: params.p_password === 'secret', error: null };
                }
                return { data: { success: true }, error: null };
            }),
        },
        supabaseAdmin: null,
        isNasOnline: vi.fn().mockReturnValue(false),
        decryptEmbeddedCredentials: vi.fn(),
        bootstrapPublicClientConfig: vi.fn(),
        reinitSupabaseClients: vi.fn(),
        getNasStorageUrl: vi.fn().mockReturnValue('http://127.0.0.1:8081'),
        getNasStorageCandidates: vi.fn().mockReturnValue(['http://127.0.0.1:8081']),
        getCfAccessHeaders: vi.fn().mockReturnValue({}),
        getNasStorageAuthHeaders: vi.fn().mockReturnValue({}),
        loadConfig: vi.fn().mockReturnValue({ url: 'http://127.0.0.1:54321', anonKey: 'anon' }),
        saveSupabaseConfig: vi.fn(),
        getDbClients: vi.fn().mockReturnValue({ nas: null, supabase: client }),
        getNasJwtDiagnostics: vi.fn().mockReturnValue({ configured: false }),
        failoverEngine: {
            executeRead: vi.fn().mockResolvedValue({ data: [], error: null, databaseUsed: 'supabase' }),
            reconcileFallbackWrites: hoisted.mockReconcileFallbackWrites,
            maintainSupabaseRetention: hoisted.mockMaintainRetention,
            bootstrapFallbackDataset: hoisted.mockBootstrapFallback,
            getStatus: vi.fn().mockReturnValue({}),
        },
    };
});

vi.mock('../../electron/services/outbox/DurableOutboxService', () => ({
    DurableOutboxService: {
        registerCustomHandler: vi.fn(),
        getInstance: () => ({
            replayDeadLetter: hoisted.mockOutboxReplay,
            replayAllDeadLetters: hoisted.mockOutboxReplayAll,
            getStats: vi.fn().mockReturnValue({}),
            getDeadLetters: vi.fn().mockReturnValue([]),
            stopWorker: vi.fn(),
        }),
    },
}));

vi.mock('../../electron/services/quota/SupabaseQuotaManager', () => ({
    SupabaseQuotaManager: {
        getInstance: () => ({
            auditUsage: hoisted.mockQuotaAudit,
            getQuotaStatus: vi.fn().mockReturnValue(null),
            stopBackgroundAudit: vi.fn(),
        }),
    },
}));

vi.mock('../../electron/services/media/DurableUploadService', () => ({
    DurableUploadService: {
        getInstance: () => ({
            dispatchUpload: hoisted.mockUploadDispatch,
            getStagedUploads: vi.fn().mockReturnValue([]),
            stopWorker: vi.fn(),
        }),
    },
}));

vi.mock('../../electron/services/make/MakeSearchService', () => ({
    MakeSearchService: {
        searchOrders: vi.fn().mockResolvedValue([{ id: 1, order_number: 'ORD-1', salesman_id: 10, sale_price: 5000 }]),
        searchProducts: vi.fn().mockResolvedValue([]),
    },
}));

vi.mock('../../electron/offline-db', () => ({
    initOfflineDB: vi.fn().mockResolvedValue(undefined),
    syncLocalCache: vi.fn().mockResolvedValue(undefined),
}));

import { buildLockoutDataUrl, escapeHtml } from '../../electron/lockout';
import { SessionManager } from '../../electron/session-manager';
import { startHeartbeat, stopHeartbeat } from '../../electron/device-monitor';
import { TelemetryEngine } from '../../electron/services/telemetry/TelemetryEngine';
import { AutomaticPostingEngine } from '../../electron/accounting-engine';
import { renderBold } from '../../src/pages/Quotation/QuotationPreview';

describe('W3 Electron & Renderer Security Hardening', () => {
    let tempDir: string;
    let prevAppData: string | undefined;

    beforeAll(async () => {
        (ipcMain as any).handle = vi.fn((channel: string, listener: Function) => {
            hoisted.ipcHandlerCallCounts.set(channel, (hoisted.ipcHandlerCallCounts.get(channel) || 0) + 1);
            hoisted.ipcHandlers.set(channel, listener);
        });
        const { registerHandlers } = await import('../../electron/ipc-handlers');
        registerHandlers();
    }, 30000);

    afterAll(() => {
        fs.rmSync(hoisted.initTmp, { recursive: true, force: true });
    });

    beforeEach(() => {
        prevAppData = process.env.APPDATA;
        tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lesoft-w3-test-'));
        process.env.APPDATA = tempDir;
        process.env.W3_TEST_USERDATA = tempDir;
        SessionManager.clearSession();
        vi.clearAllMocks();
    });

    afterEach(() => {
        stopHeartbeat();
        SessionManager.clearSession();
        delete process.env.W3_TEST_USERDATA;
        if (prevAppData === undefined) delete process.env.APPDATA;
        else process.env.APPDATA = prevAppData;
        fs.rmSync(tempDir, { recursive: true, force: true });
    });

    it('escapes HTML and preserves # characters in lockout data URL', () => {
        const payload = '<img src=x onerror="alert(1)"> #tamper & check';
        expect(escapeHtml(payload)).toBe('&lt;img src=x onerror=&quot;alert(1)&quot;&gt; #tamper &amp; check');
        const url = buildLockoutDataUrl(payload);
        expect(url.startsWith('data:text/html;charset=utf-8,')).toBe(true);
        const decoded = decodeURIComponent(url.replace('data:text/html;charset=utf-8,', ''));
        expect(decoded).toContain('&lt;img src=x onerror=&quot;alert(1)&quot;&gt; #tamper &amp; check');
        expect(decoded).not.toContain('<img src=x');
    });

    it('sanitizes quotation specification and terms inline formatting without raw DOM HTML injection', () => {
        const specHtml = renderToStaticMarkup(
            React.createElement('div', null, renderBold('*Bold Spec* <script>alert(1)</script> & more', false))
        );
        expect(specHtml).toContain('<strong>Bold Spec</strong>');
        expect(specHtml).toContain('&lt;script&gt;alert(1)&lt;/script&gt; &amp; more');
        expect(specHtml).not.toContain('<script>');

        const termHtml = renderToStaticMarkup(
            React.createElement('div', null, renderBold('Valid <b>50%</b> advance<br/>No <img src=x onerror=alert(1)>', true))
        );
        expect(termHtml).toContain('<strong>50%</strong>');
        expect(termHtml).toContain('<br/>');
        expect(termHtml).toContain('&lt;img src=x onerror=alert(1)&gt;');
        expect(termHtml).not.toContain('<img');
    });

    it('enforces authentication and ownership on change-password and verify-admin-password', async () => {
        const changePassword = hoisted.ipcHandlers.get('change-password')!;
        const verifyAdminPassword = hoisted.ipcHandlers.get('verify-admin-password')!;
        expect(changePassword).toBeTypeOf('function');
        expect(verifyAdminPassword).toBeTypeOf('function');

        await expect(changePassword({}, { id: 10, currentPassword: 'old', newPassword: 'newpass' })).rejects.toThrow(/Unauthorized/i);
        await expect(verifyAdminPassword({}, { password: 'secret' })).rejects.toThrow(/Unauthorized/i);

        SessionManager.setSession({ id: 99, username: 'op', role: 'operator', permissions: {} });
        const crossUserRes = await changePassword({}, { id: 10, currentPassword: 'old', newPassword: 'newpass' });
        expect(crossUserRes.success).toBe(false);
        expect(crossUserRes.error).toMatch(/Unauthorized/i);
    });

    it('fixes Administrator role mismatch and locks down dead-letter, quota, upload retry, and order search handlers', async () => {
        const reconcile = hoisted.ipcHandlers.get('trigger-db-reconcile')!;
        const retention = hoisted.ipcHandlers.get('trigger-retention-cleanup')!;
        const bootstrap = hoisted.ipcHandlers.get('trigger-db-bootstrap')!;
        const replayOne = hoisted.ipcHandlers.get('replay-dead-letter-operation')!;
        const replayAll = hoisted.ipcHandlers.get('replay-all-dead-letters')!;
        const quotaAudit = hoisted.ipcHandlers.get('audit-supabase-quota')!;
        const retryUpload = hoisted.ipcHandlers.get('retry-staged-upload')!;
        const searchOrders = hoisted.ipcHandlers.get('make-search-orders')!;

        for (const fn of [reconcile, retention, bootstrap, replayOne, replayAll, quotaAudit, retryUpload, searchOrders]) {
            await expect(fn({}, 'id-1')).rejects.toThrow(/Unauthorized/i);
        }

        // Operator lacks admin/manager privilege for operational replay & DB maintenance
        SessionManager.setSession({ id: 5, username: 'staff1', role: 'operator', permissions: {} });
        await expect(reconcile({})).rejects.toThrow(/Forbidden/i);
        await expect(retention({})).rejects.toThrow(/Forbidden/i);
        await expect(replayOne({}, 'op-1')).rejects.toThrow(/Forbidden/i);
        await expect(replayAll({})).rejects.toThrow(/Forbidden/i);
        await expect(quotaAudit({})).rejects.toThrow(/Forbidden/i);
        // Authenticated user can retry their staged upload
        const retryRes = await retryUpload({}, 'up-1');
        expect(retryRes.success).toBe(true);

        // Role without MAKE viewing permission is rejected by make-search-orders
        SessionManager.setSession({ id: 6, username: 'guest1', role: 'viewer', permissions: {} });
        await expect(searchOrders({}, { query: 'ORD' })).rejects.toThrow(/Forbidden/i);

        // Salesperson receives only orders assigned to them
        SessionManager.setSession({ id: 5, username: 'sales1', role: 'salesperson', permissions: {} });
        await expect(searchOrders({}, { query: 'ORD' })).resolves.toEqual([]);

        // Lowercase superadmin (actual DB role) now succeeds on trigger-db-* & dead-letter/quota handlers
        SessionManager.setSession({ id: 1, username: 'root', role: 'superadmin', permissions: {} });
        await expect(reconcile({})).resolves.toEqual({ synced: 1 });
        await expect(retention({})).resolves.toEqual({ pruned: 0 });
        await expect(bootstrap({})).resolves.toEqual({ ok: true });
        await expect(replayOne({}, 'op-1')).resolves.toEqual({ success: true });
        await expect(replayAll({})).resolves.toEqual({ count: 2 });
        await expect(quotaAudit({})).resolves.toEqual({ totalUsedBytes: 123 });
    });

    it('cleanly stops background heartbeat and telemetry timers without leaking', () => {
        const timer = startHeartbeat(60_000);
        expect(timer).toBeTruthy();
        stopHeartbeat();

        const telemetry = TelemetryEngine.getInstance();
        expect(() => telemetry.stop()).not.toThrow();
    });

    it('registers every IPC handler channel at most once and enforces fail-closed ledger & balanced accounting rules', async () => {
        const duplicates = Array.from(hoisted.ipcHandlerCallCounts.entries())
            .filter(([, count]) => count > 1)
            .map(([ch]) => ch);
        expect(duplicates).toEqual([]);

        const getDetail = hoisted.ipcHandlers.get('get-customer-ledger-detail')!;
        const getList = hoisted.ipcHandlers.get('get-customer-ledger-list')!;
        const createVoucher = hoisted.ipcHandlers.get('create-voucher')!;
        expect(getDetail).toBeTypeOf('function');

        await expect(getDetail({}, 1)).rejects.toThrow(/Unauthorized/i);

        // Non-admin user with 0 billed customers must receive empty list, not full table leak
        SessionManager.setSession({ id: 77, username: 'noperm', role: 'operator', permissions: {} });
        await expect(getList({})).resolves.toEqual([]);

        SessionManager.setSession({ id: 1, username: 'admin', role: 'admin', permissions: {} });
        await expect(createVoucher({}, {
            voucherType: 'Journal',
            voucherDate: '2026-11-20',
            narration: 'Unbalanced test',
            rows: [
                { type: 'Dr', debit: 1000, particulars: 'Cash' },
                { type: 'Cr', credit: 900, particulars: 'Sales' },
            ],
        })).rejects.toThrow(/unbalanced/i);

        const posting = AutomaticPostingEngine.buildSalesPosting({
            invoice_number: 'INV-100',
            subtotal: 1000,
            discount_total: 100,
            vat_amount: 45,
            grand_total: 945,
            customer_id: 1,
        }, 10, 20, 30, 40);
        const totalDr = posting.items.reduce((s, i) => s + i.debit, 0);
        const totalCr = posting.items.reduce((s, i) => s + i.credit, 0);
        expect(totalDr).toBe(1045);
        expect(totalCr).toBe(1045);
    });
});
