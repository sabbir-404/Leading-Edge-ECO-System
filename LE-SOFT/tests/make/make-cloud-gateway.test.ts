import { describe, expect, it, vi } from 'vitest';
import { MakeCloudGatewayClient } from '../../electron/services/make/MakeCloudGatewayClient';
import {
    actorIsActive,
    authorizeGatewayOperation,
    authorizeGatewayTimelineWrite,
    canViewFactoryPhotos,
    sanitizeGatewayRow,
    validateGatewayQuery,
    validateGatewayMutationPayload,
    type MakeGatewayActor,
} from '../../supabase/functions/_shared/make-authorization';

describe('MAKE cloud gateway client', () => {
    it('sends the fluent query to the authenticated Edge Function', async () => {
        const fetcher = vi.fn().mockResolvedValue(new Response(JSON.stringify({ data: [{ id: 12 }], count: 1 }), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
        }));
        const client = new MakeCloudGatewayClient('https://project.supabase.co/', 'sb_publishable_test', async () => 'staff-jwt', fetcher as any);

        const result = await client.from('make_products').select('id,product_name').eq('id', 12).maybeSingle();
        expect(result).toMatchObject({ data: [{ id: 12 }], error: null, count: 1 });
        const [url, request] = fetcher.mock.calls[0] as [string, RequestInit];
        expect(url).toBe('https://project.supabase.co/functions/v1/make-data-gateway');
        expect(new Headers(request.headers).get('Authorization')).toBe('Bearer staff-jwt');
        expect(new Headers(request.headers).get('apikey')).toBe('sb_publishable_test');
        expect(JSON.parse(String(request.body))).toEqual({
            table: 'make_products',
            calls: [
                { method: 'select', args: ['id,product_name'] },
                { method: 'eq', args: ['id', 12] },
                { method: 'maybeSingle', args: [] },
            ],
        });
    });

    it('fails closed without an authenticated token and rejects unlisted tables', async () => {
        const fetcher = vi.fn();
        const client = new MakeCloudGatewayClient('https://project.supabase.co', 'public-key', async () => null, fetcher as any);
        const result = await client.from('make_orders').select('*');
        expect(result.error.code).toBe('AUTH_REQUIRED');
        expect(fetcher).not.toHaveBeenCalled();
        expect(() => client.from('app_license')).toThrow(/not available/);
    });

    it('does not expose confidential fields through nested PostgREST relations', () => {
        const salesman: MakeGatewayActor = {
            id: 15,
            role: 'salesman',
            is_active: 1,
            group: { name: 'Salesman', is_active: true, permissions: { view_product_drawing: true, view_product_cost_price: true } },
        };
        const row = sanitizeGatewayRow('make_orders', {
            sale_price: 900,
            make_order_items: [{ item_cost_price: 300, item_sale_price: 900, technical_drawing_url: 'drawing.pdf' }],
            make_order_updates: [{ status: 'Work in process', photo_url: 'private-stage.jpg' }],
            product: { blueprint_url: 'factory.dwg', product_drawing_url: 'customer.pdf', main_image: 'product.jpg' },
        }, salesman) as any;

        expect(row.sale_price).toBeUndefined();
        expect(row.make_order_items[0].item_cost_price).toBe(300);
        expect(row.make_order_items[0]).not.toHaveProperty('item_sale_price');
        expect(row.make_order_items[0].technical_drawing_url).toBe('drawing.pdf');
        expect(row.make_order_updates[0]).not.toHaveProperty('photo_url');
        expect(row.product).not.toHaveProperty('blueprint_url');
        expect(row.product.product_drawing_url).toBe('customer.pdf');
    });

    it('allows factory managers cost and blueprint visibility but hides customer drawings and images', () => {
        const factory: MakeGatewayActor = {
            id: 19,
            role: 'factory_manager',
            is_active: true,
            group: { name: 'Factory Manager', is_active: true, permissions: { view_product_cost_price: true, view_product_blueprint: true, view_product_drawing: true } },
        };
        const row = sanitizeGatewayRow('make_products', {
            cost_price: 400,
            sale_price: 800,
            blueprint_url: 'production.dwg',
            product_drawing_url: 'customer.pdf',
            main_image: 'product.jpg',
        }, factory) as any;
        expect(row.cost_price).toBe(400);
        expect(row.blueprint_url).toBe('production.dwg');
        expect(row.sale_price).toBeUndefined();
        expect(row.product_drawing_url).toBeUndefined();
        expect(row.main_image).toBeUndefined();
    });

    it('allows furniture designers to see both cost and sale pricing', () => {
        const designer: MakeGatewayActor = {
            id: 18,
            role: 'furniture_designer',
            is_active: true,
            group: { name: 'Furniture Designer', is_active: true, permissions: {} },
        };
        const row = sanitizeGatewayRow('make_products', { cost_price: 400, sale_price: 800 }, designer) as any;
        expect(row.cost_price).toBe(400);
        expect(row.sale_price).toBe(800);
    });

    it('keeps a legacy superadmin with no group active but denies salesman catalog writes', () => {
        const admin: MakeGatewayActor = { id: 1, role: 'superadmin', is_active: 1, group: null };
        const salesman: MakeGatewayActor = {
            id: 2, role: 'salesman', is_active: 1,
            group: { name: 'Salesman', is_active: true, permissions: { read_make: true, write_make: true } },
        };
        expect(actorIsActive(admin)).toBe(true);
        expect(authorizeGatewayOperation(salesman, 'make_products', 'update', { product_name: 'forged' }).allowed).toBe(false);
    });

    it('denies sales staff deletion of orders and payment records', () => {
        const salesman: MakeGatewayActor = {
            id: 15,
            role: 'salesman',
            is_active: 1,
            group: { name: 'Salesman', is_active: true, permissions: { read_make: true, write_make: true, make_record_payment: true } },
        };
        expect(authorizeGatewayOperation(salesman, 'make_orders', 'delete').allowed).toBe(false);
        expect(authorizeGatewayOperation(salesman, 'make_order_payments', 'delete').allowed).toBe(false);
        expect(authorizeGatewayOperation(salesman, 'make_order_payments', 'update', { amount: 500 }).allowed).toBe(false);
        expect(canViewFactoryPhotos(salesman)).toBe(false);
    });

    it('allows writes only for roles with the matching workflow permission', () => {
        const admin: MakeGatewayActor = { id: 1, role: 'superadmin', is_active: 1, group: null };
        const salesman: MakeGatewayActor = {
            id: 15, role: 'salesman', is_active: true,
            group: { name: 'Salesman', is_active: true, permissions: { write_make: true, make_record_payment: true } },
        };
        const factory: MakeGatewayActor = {
            id: 19, role: 'factory_manager', is_active: true,
            group: { name: 'Factory Manager', is_active: true, permissions: { update_make_production_stage: true } },
        };
        expect(authorizeGatewayOperation(admin, 'make_orders', 'insert', { customer_name: 'Test' }).allowed).toBe(true);
        expect(authorizeGatewayOperation(salesman, 'make_orders', 'insert', { customer_name: 'Test' }).allowed).toBe(true);
        expect(authorizeGatewayOperation(salesman, 'make_order_payments', 'insert', { order_id: 1, amount: 100 }).allowed).toBe(true);
        expect(authorizeGatewayOperation(factory, 'make_order_updates', 'insert', { order_id: 1, stage: 'Work in process' }).allowed).toBe(true);
        expect(authorizeGatewayOperation(factory, 'make_order_payments', 'insert', { order_id: 1, amount: 100 }).allowed).toBe(false);
        expect(authorizeGatewayOperation(salesman, 'make_products', 'update', { product_name: 'forged' }).allowed).toBe(false);
        expect(authorizeGatewayOperation(salesman, 'make_order_updates', 'insert', { order_id: 1, status: 'Pending Approval', note: 'Placed' }).allowed).toBe(true);
        expect(authorizeGatewayOperation(salesman, 'make_order_updates', 'insert', { order_id: 1, status: 'Placed', note: 'Approved' }).allowed).toBe(true);
        expect(authorizeGatewayOperation(salesman, 'make_order_versions', 'insert', { order_id: 1, version_number: 1, snapshot: {} }).allowed).toBe(false);
        expect(authorizeGatewayOperation(admin, 'make_orders', 'upsert', { order_number: 'forged' }).allowed).toBe(false);
        expect(authorizeGatewayOperation(admin, 'make_product_size_links', 'upsert', { product_id: 1, size_id: 2 }).allowed).toBe(true);
    });

    it('permits the designer-to-sales review transition and denies sales-side state forgery', () => {
        const designer: MakeGatewayActor = {
            id: 7, role: 'furniture_designer', is_active: true,
            group: { name: 'Furniture Designer', is_active: true, permissions: { set_make_cost_price: true, set_make_sale_price: true } },
        };
        const approver: MakeGatewayActor = {
            id: 15, role: 'salesman', is_active: true,
            group: { name: 'Salesman', is_active: true, permissions: { write_make: true, approve_make_order: true } },
        };
        const placer: MakeGatewayActor = {
            id: 16, role: 'salesman', is_active: true,
            group: { name: 'Salesman', is_active: true, permissions: { write_make: true } },
        };

        expect(authorizeGatewayOperation(designer, 'make_orders', 'update', {
            approval_status: 'awaiting_sales_approval', status: 'Awaiting Salesperson Approval',
        }).allowed).toBe(true);
        expect(authorizeGatewayOperation(designer, 'make_orders', 'update', {
            approval_status: 'modification_pending_approval', is_approved: false, approved_version: null,
        }).allowed).toBe(true);
        expect(authorizeGatewayOperation(approver, 'make_orders', 'update', {
            approval_status: 'sales_approved', is_approved: true, approved_version: 1,
        }).allowed).toBe(true);
        expect(authorizeGatewayOperation(placer, 'make_orders', 'update', {
            approval_status: 'sales_approved', is_approved: true,
        }).allowed).toBe(false);
    });

    it('allows permitted workflow timeline entries but reserves stages and photos for production permission', () => {
        const salesman: MakeGatewayActor = {
            id: 15, role: 'salesman', is_active: true,
            group: { name: 'Salesman', is_active: true, permissions: { write_make: true, make_record_payment: true } },
        };
        const factory: MakeGatewayActor = {
            id: 19, role: 'factory_manager', is_active: true,
            group: { name: 'Factory Manager', is_active: true, permissions: { update_make_production_stage: true } },
        };
        expect(authorizeGatewayTimelineWrite(salesman, { order_id: 1, status: 'Placed', note: 'Order approved' }).allowed).toBe(true);
        expect(authorizeGatewayTimelineWrite(salesman, { order_id: 1, status: 'Payment received', note: 'Paid' }).allowed).toBe(true);
        expect(authorizeGatewayTimelineWrite(salesman, { order_id: 1, stage: 'Work in process', photo_url: 'x.jpg' }).allowed).toBe(false);
        expect(authorizeGatewayTimelineWrite(factory, { order_id: 1, stage: 'Work in process', photo_url: 'x.jpg' }).allowed).toBe(true);
        expect(authorizeGatewayTimelineWrite(salesman, { order_id: 1, note: 'empty status' }).allowed).toBe(false);
    });

    it('keeps approval audit rows immutable after creation', () => {
        const salesman: MakeGatewayActor = {
            id: 15, role: 'salesman', is_active: true,
            group: { name: 'Salesman', is_active: true, permissions: { approve_make_order: true } },
        };
        expect(authorizeGatewayOperation(salesman, 'make_order_approvals', 'insert', { order_id: 1, action: 'approved' }).allowed).toBe(true);
        expect(authorizeGatewayOperation(salesman, 'make_order_approvals', 'update', { action: 'rejected' }).allowed).toBe(false);
    });

    it('rejects unknown and client-controlled identity fields and bounds bulk writes', () => {
        expect(validateGatewayMutationPayload('make_orders', 'insert', { customer_name: 'Test', id: 999 })).toMatch(/field id/);
        expect(validateGatewayMutationPayload('make_orders', 'insert', { customer_name: 'Test', is_superuser: true })).toMatch(/not writable/);
        expect(validateGatewayMutationPayload('make_order_updates', 'insert', { order_id: 1, updated_by: 'forged' })).toBeNull();
        expect(validateGatewayMutationPayload('make_order_updates', 'insert', { order_id: 1, unknown_field: 'x' })).toMatch(/not writable/);
        expect(validateGatewayMutationPayload('make_order_items', 'insert', Array.from({ length: 101 }, () => ({ order_id: 1, product_name: 'x' })))).toMatch(/between 1 and 100/);
        expect(validateGatewayMutationPayload('make_order_items', 'insert', [])).toMatch(/between 1 and 100/);
    });

    it('removes cross-user identity credentials from nested staff relations', () => {
        const salesman: MakeGatewayActor = {
            id: 15,
            role: 'salesman',
            is_active: 1,
            group: { name: 'Salesman', is_active: true, permissions: { read_make: true } },
        };
        const row = sanitizeGatewayRow('make_orders', {
            salesman: { id: 22, username: 'other-user', full_name: 'Other User', auth_id: 'uuid', email: 'private@example.test', phone: '123', group_id: 3 },
        }, salesman) as any;
        expect(row.salesman).toMatchObject({ id: 22, username: 'other-user', full_name: 'Other User' });
        expect(row.salesman).not.toHaveProperty('auth_id');
        expect(row.salesman).not.toHaveProperty('email');
        expect(row.salesman).not.toHaveProperty('phone');
        expect(row.salesman).not.toHaveProperty('group_id');
    });

    it('bounds cloud query results and requires bounded mutation targets', () => {
        expect(validateGatewayQuery('make_products', [{ method: 'select', args: ['id'] }, { method: 'limit', args: [1000] }])).toBeNull();
        expect(validateGatewayQuery('make_products', [{ method: 'select', args: ['id'] }, { method: 'limit', args: [1001] }])).toMatch(/limits/);
        expect(validateGatewayQuery('make_orders', [{ method: 'update', args: [{ status: 'Delivered' }] }])).toMatch(/specific row/);
        expect(validateGatewayQuery('make_orders', [{ method: 'update', args: [{ status: 'Delivered' }] }, { method: 'eq', args: ['id', 8] }])).toBeNull();
        expect(validateGatewayQuery('make_orders', [{ method: 'delete', args: [] }, { method: 'in', args: ['id', []] }])).toMatch(/specific row/);
        expect(validateGatewayQuery('make_orders', [{ method: 'insert', args: [{ order_number: '1' }] }, { method: 'delete', args: [] }])).toMatch(/one database mutation/);
    });
});
