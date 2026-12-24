import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { ipcMain } from 'electron';
import { SessionManager } from '../../electron/session-manager';

const ipcHandlers = new Map<string, Function>();

type Row = Record<string, any>;
let store: Record<string, Row[]> = {};
let nextId = 1000;

function resetStore() {
    nextId = 1000;
    store = {
        make_orders: [],
        make_order_items: [],
        make_order_versions: [],
        make_order_approvals: [],
        make_order_updates: [],
        make_order_alteration_log: [],
        make_products: [],
        bill_shipping: [],
        shipping_status_log: [],
        bills: [],
        bill_items: [],
        users: [],
        notifications: [],
        audit_logs: [],
    };
}

function createStatefulSupabase() {
    const from = (table: string) => {
        if (!store[table]) store[table] = [];
        let mode: 'select' | 'insert' | 'update' | 'delete' = 'select';
        let updatePayload: Row | null = null;
        let insertPayload: Row[] | null = null;
        const eqFilters: Array<[string, any]> = [];
        const inFilters: Array<[string, any[]]> = [];

        const matches = (row: Row) =>
            eqFilters.every(([col, val]) => String(row[col]) === String(val)) &&
            inFilters.every(([col, vals]) => vals.some((v) => String(v) === String(row[col])));

        const exec = async (singleMode?: 'maybeSingle' | 'single') => {
            const rows = store[table];
            if (mode === 'insert' && insertPayload) {
                const inserted: Row[] = [];
                for (const item of insertPayload) {
                    const row = { id: item.id ?? ++nextId, ...item };
                    rows.push(row);
                    inserted.push({ ...row });
                }
                if (singleMode) {
                    return { data: inserted[0] ?? null, error: null };
                }
                return { data: inserted, error: null };
            }
            if (mode === 'update' && updatePayload) {
                const updated: Row[] = [];
                for (const row of rows) {
                    if (matches(row)) {
                        Object.assign(row, updatePayload);
                        updated.push({ ...row });
                    }
                }
                if (singleMode) {
                    return { data: updated[0] ?? null, error: null };
                }
                return { data: updated, error: null };
            }
            if (mode === 'delete') {
                const remaining: Row[] = [];
                const deleted: Row[] = [];
                for (const row of rows) {
                    if (matches(row)) deleted.push({ ...row });
                    else remaining.push(row);
                }
                store[table] = remaining;
                return { data: deleted, error: null };
            }
            const matched = rows.filter(matches).map((r) => ({ ...r }));
            if (singleMode) {
                return { data: matched[0] ?? null, error: null };
            }
            return { data: matched, error: null };
        };

        const builder: any = {
            select: () => builder,
            insert: (payload: Row | Row[]) => {
                mode = 'insert';
                insertPayload = Array.isArray(payload) ? payload : [payload];
                return builder;
            },
            update: (payload: Row) => {
                mode = 'update';
                updatePayload = { ...payload };
                return builder;
            },
            delete: () => {
                mode = 'delete';
                return builder;
            },
            eq: (col: string, val: any) => {
                eqFilters.push([col, val]);
                return builder;
            },
            in: (col: string, vals: any[]) => {
                inFilters.push([col, vals]);
                return builder;
            },
            or: () => builder,
            order: () => builder,
            limit: () => builder,
            maybeSingle: () => exec('maybeSingle'),
            single: () => exec('single'),
            then: (resolve: (val: any) => unknown, reject?: (err: any) => unknown) => exec().then(resolve, reject),
        };
        return builder;
    };

    const rpc = vi.fn(async (fn: string, args: any) => {
        if (fn === 'le_make_desktop_advance_stage') {
            const order = store.make_orders.find((o) => Number(o.id) === Number(args.p_order_id));
            if (!order) return { data: null, error: { code: 'P0002', message: 'Order not found.' } };
            if (order.production_hold && order.admin_approval_status !== 'approved') {
                return { data: null, error: { code: '42501', message: 'Cannot advance production stage: Order is on Production Hold.' } };
            }
            const stages = ['Work in process', 'Production On Going', 'Primary QC', 'Color Ongoing (oven)', 'QC Final', 'Packaging', 'Ready to Ship', 'Delivered'];
            const curIdx = stages.indexOf(order.status);
            const targetIdx = stages.indexOf(args.p_target_stage);
            if (targetIdx === -1) return { data: null, error: { code: '22023', message: 'Invalid production stage.' } };
            if (curIdx < 0 && targetIdx !== 0) {
                return { data: null, error: { code: '22023', message: 'Initial production stage must be "Work in process".' } };
            }
            if (curIdx < 0 && targetIdx === 0 && order.approval_status !== 'sales_approved') {
                return { data: null, error: { code: '42501', message: 'Salesperson approval is required before the factory can start production.' } };
            }
            if (curIdx >= 0 && (targetIdx > curIdx + 1 || targetIdx < curIdx)) {
                return { data: null, error: { code: '22023', message: 'Stages must be updated sequentially.' } };
            }
            order.status = args.p_target_stage;
            order.current_stage = args.p_target_stage;
            store.make_order_updates.push({ id: ++nextId, order_id: order.id, status: args.p_target_stage, stage: args.p_target_stage, note: args.p_note || '' });
            return { data: { success: true, order_id: order.id, stage: args.p_target_stage, photo_url: args.p_photo_url || null }, error: null };
        }
        if (fn === 'le_make_desktop_approve_order') {
            const order = store.make_orders.find((o) => Number(o.id) === Number(args.p_order_id));
            if (!order) return { data: null, error: { code: 'P0002', message: 'Order not found.' } };
            const has2331 = String(order.furniture_name || '').includes('2331') || order.approval_status === 'pending_pricing_review';
            if (has2331 && (!args.p_override?.overrideReason || !(Number(args.p_override?.verifiedCost) > 0))) {
                return { data: null, error: { code: '22023', message: 'Product 2331 requires an authorized administrative override with verified cost_price snapshot.' } };
            }
            if ((Number(order.amount_due || 0) > 0 || order.production_hold) && order.admin_approval_status !== 'approved') {
                return { data: null, error: { code: '42501', message: 'Cannot approve order with unpaid balance / Production Hold.' } };
            }
            order.status = 'Placed';
            order.approval_status = 'sales_approved';
            order.is_approved = true;
            store.make_order_versions.push({ id: ++nextId, order_id: order.id, version_number: order.current_version || 1 });
            store.make_order_approvals.push({ id: ++nextId, order_id: order.id, version_number: order.current_version || 1, action: 'approved' });
            return { data: { success: true, order_id: order.id, version: order.current_version || 1 }, error: null };
        }
        return { data: null, error: null };
    });

    const client = {
        from,
        rpc,
        channel: vi.fn(() => ({ send: vi.fn().mockResolvedValue({}) })),
        removeChannel: vi.fn(),
        auth: {
            getSession: vi.fn().mockResolvedValue({ data: { session: null }, error: null }),
            signOut: vi.fn().mockResolvedValue({ error: null }),
        },
    };
    return client;
}

const statefulSupabase = createStatefulSupabase();

vi.mock('electron', () => ({
    ipcMain: {
        handle: vi.fn((channel: string, listener: Function) => {
            ipcHandlers.set(channel, listener);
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
        getPath: vi.fn(() => process.cwd()),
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

vi.mock('../../electron/supabase', () => ({
    default: statefulSupabase,
    supabase: statefulSupabase,
    supabaseClient: statefulSupabase,
    nasClient: statefulSupabase,
    supabaseAdmin: null,
    isNasOnline: true,
    decryptEmbeddedCredentials: vi.fn(),
    bootstrapPublicClientConfig: vi.fn(() => false),
    reinitSupabaseClients: vi.fn(),
    getNasStorageUrl: vi.fn(() => 'http://127.0.0.1:8081'),
    getNasStorageCandidates: vi.fn(() => ['http://127.0.0.1:8081']),
    getCfAccessHeaders: vi.fn(() => ({})),
    getNasStorageAuthHeaders: vi.fn(() => ({})),
    loadConfig: vi.fn(() => ({ url: 'http://127.0.0.1:54321', anonKey: 'test-anon' })),
    saveSupabaseConfig: vi.fn(),
    getDbClients: vi.fn(() => ({ nas: statefulSupabase, supabase: statefulSupabase, active: statefulSupabase })),
    getNasJwtDiagnostics: vi.fn(() => ({ status: 'valid', role: 'nas_authenticated', expiresAtIso: null, detail: 'ok' })),
    failoverEngine: { getStatus: vi.fn(() => ({ isNasReachable: true })), getActiveTarget: vi.fn(() => 'nas') },
}));

vi.mock('electron-updater', () => ({
    autoUpdater: { checkForUpdates: vi.fn(), on: vi.fn() },
}));
vi.mock('../../electron/field-encryption', () => ({
    encryptObject: vi.fn((x) => x),
    encryptField: vi.fn((x) => x),
    decryptRows: vi.fn((x) => x),
    decryptObject: vi.fn((x) => x),
    decryptField: vi.fn((x) => x),
}));
vi.mock('../../electron/write-queue', () => ({
    enqueue: vi.fn(),
    enqueueGraph: vi.fn(),
    getQueueStats: vi.fn().mockReturnValue({ queueLength: 0 }),
}));
vi.mock('../../electron/cache-manager', () => ({
    preloadCache: vi.fn(),
    getCacheStats: vi.fn().mockReturnValue({}),
    get: vi.fn().mockReturnValue(null),
    set: vi.fn(),
    del: vi.fn(),
    invalidate: vi.fn(),
}));
vi.mock('../../electron/session-vault', () => ({
    saveSession: vi.fn(),
    loadSession: vi.fn().mockReturnValue(null),
    clearSession: vi.fn(),
}));
vi.mock('../../electron/license-manager', () => ({
    getMachineId: vi.fn().mockReturnValue('LE-TEST-MACHINE-ID'),
    isLicensed: vi.fn().mockReturnValue({ valid: true }),
}));
vi.mock('../../electron/device-monitor', () => ({
    getConnectedDevices: vi.fn().mockReturnValue([]),
    setBackupNode: vi.fn(),
    registerDevice: vi.fn(),
    DEVICE_ID: 'dev-1',
}));

describe('Priority 1 — Legacy MAKE IPC Approval & Hold Bypass Remediation', () => {
    beforeAll(async () => {
        (ipcMain as any).handle = vi.fn((channel: string, listener: Function) => {
            ipcHandlers.set(channel, listener);
        });
        const { registerHandlers } = await import('../../electron/ipc-handlers');
        registerHandlers();
    }, 30000);

    beforeEach(() => {
        SessionManager.clearSession();
        SessionManager.setOperatorSessionToken('synthetic-ipc-bypass-operator-token');
        resetStore();
    });

    it('update-make-order-status blocks production_hold, unapproved orders, and stage skips while allowing valid sequential advancement', async () => {
        const updateStatus = ipcHandlers.get('update-make-order-status')!;
        expect(typeof updateStatus).toBe('function');

        store.make_orders.push({
            id: 501,
            order_number: 'MAKE-501',
            furniture_name: 'Executive Desk',
            status: 'Placed',
            current_stage: 'Placed',
            approval_status: 'sales_approved',
            production_hold: true,
            admin_approval_status: 'none',
            amount_due: 5000,
        });

        SessionManager.setSession({
            id: 21,
            username: 'factory_lead',
            full_name: 'Factory Lead',
            role: 'factory_manager',
            permissions: {},
        });

        // 1. Blocked by Production Hold
        await expect(
            updateStatus({}, { orderId: 501, status: 'Work in process', note: 'Start build' })
        ).rejects.toThrow(/Production Hold/i);
        expect(store.make_orders[0].status).toBe('Placed');

        // 2. Release hold, attempt stage skip (Placed -> Delivered) -> blocked by sequential stage validation
        store.make_orders[0].production_hold = false;
        store.make_orders[0].amount_due = 0;
        await expect(
            updateStatus({}, { orderId: 501, status: 'Delivered', note: 'Skip straight to delivered' })
        ).rejects.toThrow(/Initial production stage must be "Work in process"/i);
        expect(store.make_orders[0].status).toBe('Placed');

        // 3. Unapproved order starting factory production -> blocked
        store.make_orders[0].approval_status = 'awaiting_designer';
        await expect(
            updateStatus({}, { orderId: 501, status: 'Work in process', note: 'Unapproved start' })
        ).rejects.toThrow(/Salesperson approval is required/i);

        // 4. Valid sales_approved + cleared hold + first canonical stage + note -> succeeds via MakeProductionService
        store.make_orders[0].approval_status = 'sales_approved';
        const res = await updateStatus({}, { orderId: 501, status: 'Work in process', note: 'Cutting oak panels' });
        expect(res.success).toBe(true);
        expect(res.stage).toBe('Work in process');
        expect(store.make_orders[0].status).toBe('Work in process');
        expect(store.make_order_updates.some((u) => u.order_id === 501 && u.status === 'Work in process')).toBe(true);
    });

    it('mark-customization-paid cannot bypass unpaid balance, production_hold, below-cost pricing, or Product 2331 pricing review', async () => {
        const markPaid = ipcHandlers.get('mark-customization-paid')!;
        expect(typeof markPaid).toBe('function');

        store.make_orders.push(
            {
                id: 601,
                order_number: 'MAKE-601',
                furniture_name: 'Modular Workstation',
                cost_price: 10000,
                sale_price: 18000,
                final_price: 18000,
                custom_price: 18000,
                money_received: 5000,
                amount_due: 13000,
                production_hold: true,
                admin_approval_status: 'none',
                approval_status: 'awaiting_sales_approval',
                status: 'Pricing Done',
                current_version: 1,
            },
            {
                id: 602,
                order_number: 'MAKE-602',
                furniture_name: '3 Person Workstation [2331]',
                cost_price: 0,
                sale_price: 22000,
                final_price: 22000,
                custom_price: 22000,
                money_received: 22000,
                amount_due: 0,
                production_hold: true,
                admin_approval_status: 'approved',
                approval_status: 'pending_pricing_review',
                status: 'Pricing Done',
                current_version: 1,
            },
            {
                id: 603,
                order_number: 'MAKE-603',
                furniture_name: 'Executive Chair',
                cost_price: 9000,
                sale_price: 12000,
                final_price: 12000,
                custom_price: 12000,
                money_received: 12000,
                amount_due: 0,
                production_hold: false,
                admin_approval_status: 'none',
                approval_status: 'awaiting_sales_approval',
                status: 'Pricing Done',
                current_version: 1,
            }
        );

        SessionManager.setSession({
            id: 31,
            username: 'sales_user',
            full_name: 'Sales Representative',
            role: 'salesperson',
            permissions: {},
        });

        // 1. Unpaid order + production hold -> blocked (status stays 'Pricing Done')
        await expect(markPaid({}, { orderId: 601 })).rejects.toThrow(/unpaid balance|Production Hold/i);
        expect(store.make_orders[0].status).toBe('Pricing Done');

        // 2. Product 2331 without verified cost snapshot -> blocked even for admin!
        SessionManager.setSession({
            id: 1,
            username: 'admin_user',
            full_name: 'Admin User',
            role: 'admin',
            permissions: {},
        });
        await expect(markPaid({}, { orderId: 602 })).rejects.toThrow(/Product 2331|cost_price|override/i);
        expect(store.make_orders[1].status).toBe('Pricing Done');

        // 3. Settled, validly priced order -> approved via MakeOrderService.approveOrder with snapshot & approval audit
        const okRes = await markPaid({}, { orderId: 603 });
        expect(okRes.success).toBe(true);
        const updated603 = store.make_orders.find((o) => o.id === 603)!;
        expect(updated603.status).toBe('Placed');
        expect(updated603.approval_status).toBe('sales_approved');
        expect(updated603.is_approved).toBe(true);
        expect(store.make_order_versions.some((v) => v.order_id === 603)).toBe(true);
        expect(store.make_order_approvals.some((a) => a.order_id === 603 && a.action === 'approved')).toBe(true);
    });

    it('set-make-order-price rejects invalid/below-cost pricing and keeps amount_due and production_hold synchronized', async () => {
        const setPrice = ipcHandlers.get('set-make-order-price')!;
        expect(typeof setPrice).toBe('function');

        store.make_orders.push({
            id: 701,
            order_number: 'MAKE-701',
            furniture_name: 'Conference Table',
            cost_price: 20000,
            sale_price: 25000,
            final_price: 25000,
            money_received: 25000,
            amount_due: 0,
            production_hold: false,
            admin_approval_status: 'none',
            status: 'Placed',
            current_version: 1,
        });

        SessionManager.setSession({
            id: 1,
            username: 'admin_user',
            full_name: 'Admin User',
            role: 'admin',
            permissions: {},
        });

        await expect(setPrice({}, { orderId: 701, customPrice: 0 })).rejects.toThrow(/positive number/i);
        await expect(setPrice({}, { orderId: 701, customPrice: 15000 })).rejects.toThrow(/cannot be lower than verified manufacturing cost/i);

        // Increasing price from 25000 to 32000 when 25000 was paid must re-engage amount_due=7000 and production_hold=true!
        const res = await setPrice({}, { orderId: 701, customPrice: 32000 });
        expect(res.success).toBe(true);
        const ord = store.make_orders[0];
        expect(ord.custom_price).toBe(32000);
        expect(ord.final_price).toBe(32000);
        expect(ord.amount_due).toBe(7000);
        expect(ord.production_hold).toBe(true);
        expect(ord.payment_status).toBe('partial');
    });

    it('update-shipment-status blocks shipping/delivery when linked MAKE order has Production Hold or unapproved status', async () => {
        const updateShipment = ipcHandlers.get('update-shipment-status')!;
        expect(typeof updateShipment).toBe('function');

        store.bill_shipping.push({
            id: 88,
            bill_id: 10,
            make_order_id: 801,
            status: 'ready_to_ship',
        });
        store.make_orders.push({
            id: 801,
            order_number: 'MAKE-801',
            furniture_name: 'Custom Credenza',
            status: 'Packaging',
            current_stage: 'Packaging',
            approval_status: 'sales_approved',
            production_hold: true,
            admin_approval_status: 'none',
            amount_due: 4000,
        });

        SessionManager.setSession({
            id: 41,
            username: 'logistics_op',
            full_name: 'Logistics Operator',
            role: 'logistics',
            permissions: {},
        });

        await expect(
            updateShipment({}, { shipmentId: 88, status: 'out_for_delivery', note: 'Attempt dispatch' })
        ).rejects.toThrow(/Production Hold/i);
        // Neither bill_shipping nor make_orders should have mutated
        expect(store.bill_shipping[0].status).toBe('ready_to_ship');
        expect(store.make_orders[0].status).toBe('Packaging');

        // When balance cleared and hold released, out_for_delivery advances linked order cleanly to Ready to Ship
        store.make_orders[0].production_hold = false;
        store.make_orders[0].amount_due = 0;
        const okDispatch = await updateShipment({}, { shipmentId: 88, status: 'out_for_delivery', note: 'Van #2' });
        expect(okDispatch.success).toBe(true);
        expect(store.bill_shipping[0].status).toBe('out_for_delivery');
        expect(store.make_orders[0].status).toBe('Ready to Ship');
        expect(store.make_orders[0].current_stage).toBe('Ready to Ship');
    });
});
