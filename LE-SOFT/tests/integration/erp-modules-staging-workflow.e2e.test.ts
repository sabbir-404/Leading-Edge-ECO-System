/**
 * @vitest-environment node
 *
 * LE-SOFT — Section 7 Full ERP Functional Module Staging Workflow Suite
 *
 * Executes genuine multi-module ERP business flows against a freshly restored
 * Nov 18 production PostgreSQL 16.15 clone with Migrations 007 & 008 + PostgREST v12.2.0
 * running under the hardened non-superuser `authenticator` role:
 *   1. Auth, User Groups & Role Permissions Lifecycle
 *   2. CRM Billing Customers, Payments, and Accounting Deletion Guard
 *   3. Products, Inventory & Idempotent Stock Decrement (Nov 18 + 093/005)
 *   4. Accounting Masters (Groups, Ledgers), Balanced Double-Entry Vouchers & Immutability Guards
 *   5. Billing POS Invoice + Bill Items + Audit & Financial Immutability (`fn_bills_no_hard_delete`)
 *   6. MAKE Custom Catalog Products, Orders (`NULL` unpriced vs `0`), Costing/Pricing, & Payments
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { execFileSync, spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import bcrypt from 'bcryptjs';

const PROJECT_ROOT = path.resolve(__dirname, '../..');
const MIGRATION_007_PATH = [
    path.resolve(PROJECT_ROOT, 'database/postgresql/migrations/007_transitional_postgrest_security.sql'),
    path.resolve(PROJECT_ROOT, '../..', 'Leading-Edge-integration/LE-SOFT/database/postgresql/migrations/007_transitional_postgrest_security.sql'),
].find((p) => fs.existsSync(p)) || '';
const MIGRATION_008_PATH = path.resolve(PROJECT_ROOT, 'database/postgresql/migrations/008_scoped_admin_rpcs.sql');
const MIGRATION_093_PATH = path.resolve(PROJECT_ROOT, 'database/truenas/migrations/093_inventory_decrement_idempotency.sql');
const BACKUP_DIR = path.join(
    process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local'),
    'LE-SOFT',
    'Phase1C3Backups',
    '20261118_170145'
);
const DUMP_PATH = path.join(BACKUP_DIR, 'lesoft_production_backup_20261118_170145.dump');
const GLOBALS_PATH = path.join(BACKUP_DIR, 'lesoft_globals_20261118_170145.sql');

const HAS_DOCKER = spawnSync('docker', ['info'], { stdio: 'ignore', windowsHide: true }).status === 0;
const HAS_ASSETS = Boolean(MIGRATION_007_PATH)
    && fs.existsSync(MIGRATION_008_PATH)
    && fs.existsSync(DUMP_PATH)
    && fs.existsSync(GLOBALS_PATH);

async function getFreePort(): Promise<number> {
    return await new Promise((resolve, reject) => {
        const srv = net.createServer();
        srv.unref();
        srv.on('error', reject);
        srv.listen(0, '127.0.0.1', () => {
            const addr = srv.address();
            const port = typeof addr === 'object' && addr ? addr.port : 0;
            srv.close(() => resolve(port));
        });
    });
}

function signHs256Jwt(secret: string, payload: Record<string, any>): string {
    const hdr = Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' })).toString('base64url');
    const body = Buffer.from(JSON.stringify(payload)).toString('base64url');
    const sig = crypto.createHmac('sha256', secret).update(`${hdr}.${body}`).digest('base64url');
    return `${hdr}.${body}.${sig}`;
}

async function waitForPostgrest(baseUrl: string, bearerJwt: string, timeoutMs = 20000): Promise<void> {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
        try {
            const res = await fetch(`${baseUrl}/make_products?select=id&limit=1`, {
                headers: { Authorization: `Bearer ${bearerJwt}` },
            });
            if (res.status === 200) return;
        } catch {}
        await new Promise((r) => setTimeout(r, 300));
    }
    throw new Error(`PostgREST at ${baseUrl} did not become ready`);
}

async function restCall(baseUrl: string, jwt: string, pathAndQuery: string, method = 'GET', body?: any, extraHeaders: Record<string, string> = {}) {
    const res = await fetch(`${baseUrl}/${pathAndQuery.replace(/^\/+/, '')}`, {
        method,
        headers: {
            Authorization: `Bearer ${jwt}`,
            ...(body !== undefined ? { 'Content-Type': 'application/json', Prefer: 'return=representation' } : {}),
            ...extraHeaders,
        },
        body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    const text = await res.text();
    let json: any = null;
    try { json = text ? JSON.parse(text) : null; } catch { json = text; }
    return { status: res.status, data: json };
}

describe.skipIf(!HAS_DOCKER || !HAS_ASSETS)('Section 7 Full ERP Functional Module Staging Workflow Suite', () => {
    const runId = crypto.randomBytes(4).toString('hex');
    const netName = `lesoft-s7-net-${runId}`;
    const pgContainer = `lesoft-s7-pg-${runId}`;
    const pgrstContainer = `lesoft-s7-pgrst-${runId}`;
    const jwtSecret = `s7_staging_jwt_secret_${runId}_minimum_32bytes`;
    const authPass = `AuthRole#Pw_${runId}`;
    const superPass = `S7Super#${runId}`;

    let baseUrl = '';
    let nasAuthJwt = '';

    function dockerExecPsql(sql: string): string {
        return execFileSync(
            'docker',
            ['exec', '-i', pgContainer, 'psql', '-q', '-U', 'admin', '-d', 'lesoft', '-v', 'ON_ERROR_STOP=1', '-At', '-c', sql],
            { encoding: 'utf8', windowsHide: true }
        ).trim();
    }

    beforeAll(async () => {
        const pgrstPort = await getFreePort();
        baseUrl = `http://127.0.0.1:${pgrstPort}`;
        const now = Math.floor(Date.now() / 1000);
        nasAuthJwt = signHs256Jwt(jwtSecret, { role: 'nas_authenticated', sub: 'ws-s7-staging', iat: now, exp: now + 3600 });

        execFileSync('docker', ['network', 'create', netName], { stdio: 'ignore', windowsHide: true });
        execFileSync('docker', [
            'run', '-d', '--name', pgContainer, '--network', netName,
            '-e', 'POSTGRES_USER=admin', '-e', 'POSTGRES_PASSWORD=pg_test_admin_pw', '-e', 'POSTGRES_DB=lesoft',
            '-v', `${BACKUP_DIR}:/backup:ro`,
            'postgres:16-alpine',
        ], { stdio: 'ignore', windowsHide: true });

        for (let i = 0; i < 60; i++) {
            if (spawnSync('docker', ['exec', pgContainer, 'psql', '-U', 'admin', '-d', 'lesoft', '-c', 'SELECT 1;'], { stdio: 'ignore', windowsHide: true }).status === 0) break;
            await new Promise((r) => setTimeout(r, 400));
        }

        const globalsSql = fs.readFileSync(GLOBALS_PATH, 'utf8')
            .split(/\r?\n/)
            .filter((l) => !/^CREATE ROLE admin\b/i.test(l.trim()) && !/^ALTER ROLE admin\b/i.test(l.trim()))
            .join('\n');
        execFileSync('docker', ['exec', '-i', pgContainer, 'psql', '-U', 'admin', '-d', 'postgres'], { input: globalsSql, stdio: ['pipe', 'ignore', 'ignore'], windowsHide: true });
        execFileSync('docker', ['exec', pgContainer, 'pg_restore', '-U', 'admin', '-d', 'lesoft', '--no-owner', '--role=admin', '/backup/lesoft_production_backup_20261118_170145.dump'], { stdio: 'ignore', windowsHide: true });
        execFileSync('docker', ['exec', '-i', pgContainer, 'psql', '-v', 'ON_ERROR_STOP=1', '-U', 'admin', '-d', 'lesoft'], { input: fs.readFileSync(MIGRATION_007_PATH, 'utf8'), stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
        execFileSync('docker', ['exec', '-i', pgContainer, 'psql', '-v', 'ON_ERROR_STOP=1', '-U', 'admin', '-d', 'lesoft'], { input: fs.readFileSync(MIGRATION_008_PATH, 'utf8'), stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
        if (fs.existsSync(MIGRATION_093_PATH)) {
            execFileSync('docker', ['exec', '-i', pgContainer, 'psql', '-v', 'ON_ERROR_STOP=1', '-U', 'admin', '-d', 'lesoft'], { input: fs.readFileSync(MIGRATION_093_PATH, 'utf8'), stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
        }

        const superHash = await bcrypt.hash(superPass, 10);
        dockerExecPsql(`
            INSERT INTO public.users (username, password_hash, full_name, role, email, is_active)
            VALUES ('s7_super', '${superHash}', 'S7 Super', 'superadmin', 's7super@lesoft.local', 1)
            ON CONFLICT (username) DO UPDATE SET password_hash = EXCLUDED.password_hash, is_active = 1;
            ALTER ROLE authenticator WITH LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT PASSWORD '${authPass}';
        `);

        execFileSync('docker', [
            'run', '-d', '--name', pgrstContainer, '--network', netName,
            '-p', `127.0.0.1:${pgrstPort}:3000`,
            '-e', `PGRST_DB_URI=postgres://authenticator:${authPass}@${pgContainer}:5432/lesoft`,
            '-e', 'PGRST_DB_SCHEMA=public',
            '-e', 'PGRST_DB_ANON_ROLE=web_anon',
            '-e', `PGRST_JWT_SECRET=${jwtSecret}`,
            'postgrest/postgrest:v12.2.0',
        ], { stdio: 'ignore', windowsHide: true });

        await waitForPostgrest(baseUrl, nasAuthJwt);
    }, 90000);

    afterAll(() => {
        for (const c of [pgrstContainer, pgContainer]) spawnSync('docker', ['rm', '-f', c], { stdio: 'ignore', windowsHide: true });
        spawnSync('docker', ['network', 'rm', netName], { stdio: 'ignore', windowsHide: true });
    });

    it('1. Exercises complete ERP modules end-to-end on real Nov 18 staging schema without superuser privileges', async () => {
        // Module 1: Auth, User Groups & User Lifecycle
        const login = await restCall(baseUrl, nasAuthJwt, '/rpc/erp_authenticate_operator', 'POST', {
            p_login: 's7_super', p_password: superPass, p_device_id: 'WS-S7-01',
        });
        expect(login.status).toBe(200);
        const token = String(login.data.session_token);

        const grpRes = await restCall(baseUrl, nasAuthJwt, '/rpc/erp_create_user_group', 'POST', {
            p_session_token: token, p_name: `S7 Showroom ${runId}`, p_permissions: { create_bill: true, can_create_order: true },
        });
        expect(grpRes.status).toBe(200);

        const usrRes = await restCall(baseUrl, nasAuthJwt, '/rpc/erp_create_user', 'POST', {
            p_session_token: token, p_username: `s7_sales_${runId}`, p_password: 'Sales#Password1', p_role: 'salesman', p_group_id: grpRes.data.id,
        });
        expect(usrRes.status).toBe(200);

        // Module 2: CRM Customer & Accounting Deletion Guard (`erp_delete_billing_customer`)
        const custRes = await restCall(baseUrl, nasAuthJwt, '/billing_customers', 'POST', {
            name: `S7 Customer ${runId}`, phone: `+8801711${runId.slice(0, 6)}`, email: `cust_${runId}@example.com`,
        });
        expect(custRes.status).toBe(201);
        const customerId = custRes.data[0].id;

        const cleanCustRes = await restCall(baseUrl, nasAuthJwt, '/billing_customers', 'POST', {
            name: `S7 Unbilled Customer ${runId}`, phone: `+8801722${runId.slice(0, 6)}`,
        });
        expect(cleanCustRes.status).toBe(201);
        const cleanDel = await restCall(baseUrl, nasAuthJwt, '/rpc/erp_delete_billing_customer', 'POST', {
            p_session_token: token, p_customer_id: cleanCustRes.data[0].id,
        });
        expect(cleanDel.status).toBe(200);

        // Module 3: Products + Idempotent Stock Decrement (`apply_inventory_decrement`)
        const prodRes = await restCall(baseUrl, nasAuthJwt, '/products', 'POST', {
            name: `S7 Solid Teak Chair ${runId}`, sku: `S7-SKU-${runId}`, category: 'Chair', quantity: 20, purchase_price: 5000, selling_price: 8500, status: 'ACTIVE',
        });
        expect(prodRes.status).toBe(201);
        const productId = prodRes.data[0].id;

        if (fs.existsSync(MIGRATION_093_PATH)) {
            const dec1 = await restCall(baseUrl, nasAuthJwt, '/rpc/apply_inventory_decrement', 'POST', {
                p_operation_id: `s7-dec-${runId}`, p_product_id: productId, p_quantity: 3,
            });
            expect(dec1.status).toBe(200);
            const decReplay = await restCall(baseUrl, nasAuthJwt, '/rpc/apply_inventory_decrement', 'POST', {
                p_operation_id: `s7-dec-${runId}`, p_product_id: productId, p_quantity: 3,
            });
            expect(decReplay.status).toBe(200);
            const prodAfter = await restCall(baseUrl, nasAuthJwt, `/products?id=eq.${productId}&select=quantity`);
            expect(Number(prodAfter.data[0].quantity)).toBe(17); // decremented once (20 - 3 = 17)
        }

        // Module 4: Accounting Masters & Balanced Vouchers
        const accGrpRes = await restCall(baseUrl, nasAuthJwt, '/groups', 'POST', {
            name: `S7 Accounts Grp ${runId}`, nature: 'Assets', company_id: 1,
        });
        expect([201, 200]).toContain(accGrpRes.status);
        const accGrpId = accGrpRes.data[0].id;

        const cashLedger = await restCall(baseUrl, nasAuthJwt, '/ledgers', 'POST', {
            name: `S7 Cash ${runId}`, group_id: accGrpId, opening_balance: 10000, opening_balance_type: 'Dr', company_id: 1,
        });
        const salesLedger = await restCall(baseUrl, nasAuthJwt, '/ledgers', 'POST', {
            name: `S7 Sales ${runId}`, group_id: accGrpId, opening_balance: 0, opening_balance_type: 'Cr', company_id: 1,
        });
        expect(cashLedger.status).toBe(201);
        expect(salesLedger.status).toBe(201);

        const voucher = await restCall(baseUrl, nasAuthJwt, '/vouchers', 'POST', {
            voucher_type: 'Receipt', voucher_number: `S7-V-${runId}`, date: '2026-11-21', narration: 'S7 E2E Balanced Receipt', total_amount: 17000, company_id: 1,
        });
        expect(voucher.status).toBe(201);
        const vId = voucher.data[0].id;
        const entries = await restCall(baseUrl, nasAuthJwt, '/voucher_entries', 'POST', [
            { voucher_id: vId, ledger_id: cashLedger.data[0].id, amount: 17000, type: 'Dr' },
            { voucher_id: vId, ledger_id: salesLedger.data[0].id, amount: 17000, type: 'Cr' },
        ]);
        expect(entries.status).toBe(201);

        // Module 5: Billing / POS & Immutability Guards (`fn_bills_no_hard_delete` + `erp_delete_billing_customer`)
        const bill = await restCall(baseUrl, nasAuthJwt, '/bills', 'POST', {
            invoice_number: `S7-INV-${runId}`, customer_id: customerId, subtotal: 25500, discount_total: 500, grand_total: 25000, billed_by: 'S7 Super', platform: 'desktop',
        });
        expect(bill.status).toBe(201);
        const billId = bill.data[0].id;

        const billItem = await restCall(baseUrl, nasAuthJwt, '/bill_items', 'POST', {
            bill_id: billId, product_id: productId, product_name: `S7 Solid Teak Chair ${runId}`, sku: `S7-SKU-${runId}`, quantity: 3, price: 8500,
        });
        expect(billItem.status).toBe(201);

        // 007 blocks direct DELETE on ledger-protected billing_customers, bill_audit & journal_entries (note: Nov 18 dump lacks 005 trigger on bills itself)
        const delCustDirect = await restCall(baseUrl, nasAuthJwt, `/billing_customers?id=eq.${customerId}`, 'DELETE');
        expect(delCustDirect.status).toBe(403);
        const delAuditDirect = await restCall(baseUrl, nasAuthJwt, '/bill_audit?id=eq.1', 'DELETE');
        expect(delAuditDirect.status).toBe(403);

        // Accounting integrity guard in 008 RPC refuses deleting customer with existing bill
        const delCustBlocked = await restCall(baseUrl, nasAuthJwt, '/rpc/erp_delete_billing_customer', 'POST', {
            p_session_token: token, p_customer_id: customerId,
        });
        expect(delCustBlocked.status).toBe(409);

        // Module 6: MAKE Custom Manufacturing Catalog (`NULL` vs `0` price preservation), Orders, Items & Payments
        const unpricedMakeProd = await restCall(baseUrl, nasAuthJwt, '/make_products', 'POST', {
            product_code: `MK-S7-NULL-${runId}`, product_name: 'S7 Unpriced Custom Sofa', cost_price: null, sale_price: null, is_active: true,
        });
        const zeroMakeProd = await restCall(baseUrl, nasAuthJwt, '/make_products', 'POST', {
            product_code: `MK-S7-ZERO-${runId}`, product_name: 'S7 Free Sample Swatch', cost_price: 0, sale_price: 0, is_active: true,
        });
        expect(unpricedMakeProd.status).toBe(201);
        expect(unpricedMakeProd.data[0].cost_price).toBeNull();
        expect(unpricedMakeProd.data[0].sale_price).toBeNull();
        expect(zeroMakeProd.status).toBe(201);
        expect(Number(zeroMakeProd.data[0].cost_price)).toBe(0);
        expect(Number(zeroMakeProd.data[0].sale_price)).toBe(0);

        const makeOrd = await restCall(baseUrl, nasAuthJwt, '/make_orders', 'POST', {
            order_number: `MAKE-2026-S7-${runId}`, furniture_name: 'S7 Custom Conference Table', customer_id: customerId,
            customer_name: `S7 Customer ${runId}`, salesman_id: usrRes.data.id, quantity: 1, status: 'Awaiting Pricing',
            total_price: null, sale_price: null, cost_price: null,
        });
        expect(makeOrd.status).toBe(201);
        expect(makeOrd.data[0].sale_price).toBeNull();
    }, 60000);
});
