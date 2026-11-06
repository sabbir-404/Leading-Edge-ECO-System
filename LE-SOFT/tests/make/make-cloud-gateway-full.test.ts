import { describe, expect, it, vi, beforeEach } from 'vitest';
import { MakeCloudGatewayClient } from '../../electron/services/make/MakeCloudGatewayClient';
import {
    actorIsActive,
    actorIsAdmin,
    actorIsDesigner,
    actorIsFactory,
    actorIsSalesman,
    authorizeGatewayOperation,
    authorizeGatewayTimelineWrite,
    canViewFactoryPhotos,
    sanitizeGatewayRow,
    validateGatewayQuery,
    validateGatewayMutationPayload,
    evaluateFailoverLease,
    type FailoverLeaseRecord,
    type MakeGatewayActor,
} from '../../supabase/functions/_shared/make-authorization';

describe('MAKE Cloud Gateway — Comprehensive Security & Reliability Suite (Phase C)', () => {
    const mockSalesman: MakeGatewayActor = {
        id: 101,
        username: 'sales.alice',
        full_name: 'Alice Salesperson',
        role: 'salesman',
        is_active: 1,
        group: {
            name: 'Sales Team',
            is_active: 1,
            permissions: {
                read_make: true,
                write_make: true,
                make_record_payment: true,
                view_product_cost_price: false,
                view_product_sale_price: true,
                view_product_drawing: true
            }
        }
    };

    const mockDesigner: MakeGatewayActor = {
        id: 102,
        username: 'design.bob',
        full_name: 'Bob Designer',
        role: 'furniture_designer',
        is_active: 1,
        group: {
            name: 'Designers',
            is_active: 1,
            permissions: {
                read_make: true,
                write_make: true,
                set_make_cost_price: true,
                set_make_sale_price: true,
                write_make_catalog: true,
                view_product_drawing: true
            }
        }
    };

    const mockFactoryManager: MakeGatewayActor = {
        id: 103,
        username: 'factory.charlie',
        full_name: 'Charlie Factory Manager',
        role: 'factory_manager',
        is_active: 1,
        group: {
            name: 'Factory Managers',
            is_active: 1,
            permissions: {
                read_make: true,
                update_make_production_stage: true,
                view_product_blueprint: true,
                view_product_cost_price: true
            }
        }
    };

    const mockAdmin: MakeGatewayActor = {
        id: 1,
        username: 'admin.super',
        full_name: 'Super Admin',
        role: 'superadmin',
        is_active: 1,
        group: {
            name: 'Superadmin',
            is_active: 1,
            permissions: { admin: true }
        }
    };

    const mockInactiveActor: MakeGatewayActor = {
        id: 104,
        username: 'terminated.dan',
        full_name: 'Dan Terminated',
        role: 'salesman',
        is_active: 0,
        group: {
            name: 'Sales Team',
            is_active: 0,
            permissions: { read_make: true }
        }
    };

    // ─── 1. AUTHENTICATION & SESSION VERIFICATION ───────────────────────────
    describe('1. Authentication and Token Handling', () => {
        it('rejects queries when no access token is available (AUTH_REQUIRED)', async () => {
            const fetcher = vi.fn();
            const client = new MakeCloudGatewayClient(
                'https://test-project.supabase.co',
                'anon-key-123',
                async () => null,
                fetcher as any
            );

            const result = await client.from('make_orders').select('id, order_number');
            expect(result.error).toBeDefined();
            expect(result.error.code).toBe('AUTH_REQUIRED');
            expect(result.status).toBe(401);
            expect(fetcher).not.toHaveBeenCalled();
        });

        it('forwards bearer token in Authorization header for valid sessions', async () => {
            const fetcher = vi.fn().mockResolvedValue(new Response(JSON.stringify({ data: [{ id: 42 }] }), { status: 200 }));
            const client = new MakeCloudGatewayClient(
                'https://test-project.supabase.co',
                'anon-key-123',
                async () => 'valid-jwt-token-xyz',
                fetcher as any
            );

            const result = await client.from('make_orders').select('id').eq('id', 42).single();
            expect(result.error).toBeNull();
            expect(result.data).toEqual([{ id: 42 }]);

            const [url, init] = fetcher.mock.calls[0] as [string, RequestInit];
            expect(url).toContain('/functions/v1/make-data-gateway');
            expect(new Headers(init.headers).get('Authorization')).toBe('Bearer valid-jwt-token-xyz');
            expect(new Headers(init.headers).get('apikey')).toBe('anon-key-123');
        });

        it('handles gateway 401 response for expired or invalid tokens', async () => {
            const fetcher = vi.fn().mockResolvedValue(new Response(JSON.stringify({
                error: { code: 'INVALID_SESSION', message: 'The staff session is invalid or expired.' }
            }), { status: 401, statusText: 'Unauthorized' }));

            const client = new MakeCloudGatewayClient(
                'https://test-project.supabase.co',
                'anon-key-123',
                async () => 'expired-jwt-token',
                fetcher as any
            );

            const result = await client.from('make_orders').select('id');
            expect(result.error.code).toBe('INVALID_SESSION');
            expect(result.status).toBe(401);
        });

        it('identifies inactive or terminated staff profiles', () => {
            expect(actorIsActive(mockSalesman)).toBe(true);
            expect(actorIsActive(mockAdmin)).toBe(true);
            expect(actorIsActive(mockInactiveActor)).toBe(false);
        });
    });

    // ─── 2. ROLE-BASED ACCESS CONTROL & PERMISSION CHECKS ───────────────────
    describe('2. Role-Based Permissions & Operation Authorization', () => {
        it('allows salesperson to insert orders but denies order deletion', () => {
            const canInsert = authorizeGatewayOperation(mockSalesman, 'make_orders', 'insert', {
                furniture_name: 'Custom Oak Table',
                customer_name: 'John Doe'
            });
            expect(canInsert.allowed).toBe(true);

            const canDelete = authorizeGatewayOperation(mockSalesman, 'make_orders', 'delete');
            expect(canDelete.allowed).toBe(false);
            expect(canDelete.reason).toMatch(/permission|order|delet/i);
        });

        it('allows salesperson to record payments but denies payment modification or deletion', () => {
            const canInsertPayment = authorizeGatewayOperation(mockSalesman, 'make_order_payments', 'insert', {
                order_id: 1,
                amount: 5000
            });
            expect(canInsertPayment.allowed).toBe(true);

            const canUpdatePayment = authorizeGatewayOperation(mockSalesman, 'make_order_payments', 'update', {
                amount: 3000
            });
            expect(canUpdatePayment.allowed).toBe(false);

            const canDeletePayment = authorizeGatewayOperation(mockSalesman, 'make_order_payments', 'delete');
            expect(canDeletePayment.allowed).toBe(false);
        });

        it('denies salesperson from changing product catalog or cost price', () => {
            const canEditProduct = authorizeGatewayOperation(mockSalesman, 'make_products', 'update', {
                sale_price: 100
            });
            expect(canEditProduct.allowed).toBe(false);
        });

        it('allows designer to update product pricing and cost price', () => {
            const canUpdatePrice = authorizeGatewayOperation(mockDesigner, 'make_products', 'update', {
                cost_price: 500,
                sale_price: 1000
            });
            expect(canUpdatePrice.allowed).toBe(true);
        });

        it('restricts factory manager to production stage updates', () => {
            const canUpdateStage = authorizeGatewayOperation(mockFactoryManager, 'make_order_updates', 'insert', {
                order_id: 1,
                stage: 'Cutting'
            });
            expect(canUpdateStage.allowed).toBe(true);

            const canInsertOrder = authorizeGatewayOperation(mockFactoryManager, 'make_orders', 'insert', {
                furniture_name: 'Unauthorized'
            });
            expect(canInsertOrder.allowed).toBe(false);

            const canInsertPayment = authorizeGatewayOperation(mockFactoryManager, 'make_order_payments', 'insert', {
                order_id: 1,
                amount: 1000
            });
            expect(canInsertPayment.allowed).toBe(false);
        });

        it('allows superadmin full write access across orders and catalog', () => {
            expect(authorizeGatewayOperation(mockAdmin, 'make_orders', 'insert', {}).allowed).toBe(true);
            expect(authorizeGatewayOperation(mockAdmin, 'make_orders', 'delete').allowed).toBe(true);
            expect(authorizeGatewayOperation(mockAdmin, 'make_products', 'update', { cost_price: 100 }).allowed).toBe(true);
            expect(authorizeGatewayOperation(mockAdmin, 'make_order_payments', 'insert', {}).allowed).toBe(true);
        });
    });

    // ─── 3. PAYLOAD & FIELD VALIDATION ─────────────────────────────────────
    describe('3. Payload and Field Validation', () => {
        it('rejects forbidden columns in mutation payload (e.g. password_hash, id)', () => {
            const errId = validateGatewayMutationPayload('make_orders', 'insert', { id: 999, customer_name: 'Hacker' });
            expect(errId).toMatch(/id.*not writable/i);

            const errAdminField = validateGatewayMutationPayload('make_orders', 'insert', { is_admin_approved: true });
            expect(errAdminField).toMatch(/not writable/i);
        });

        it('rejects mutations exceeding maximum allowed row count (100 rows)', () => {
            const rows = Array.from({ length: 101 }, (_, i) => ({
                order_id: 1,
                product_name: `Item ${i}`
            }));
            const errLimit = validateGatewayMutationPayload('make_order_items', 'insert', rows);
            expect(errLimit).toMatch(/between 1 and 100 rows/i);
        });

        it('rejects empty mutation arrays', () => {
            const errEmpty = validateGatewayMutationPayload('make_order_items', 'insert', []);
            expect(errEmpty).toMatch(/between 1 and 100 rows/i);
        });

        it('validates timeline writes: only factory manager can attach stage photos', () => {
            const salesTimeline = authorizeGatewayTimelineWrite(mockSalesman, {
                order_id: 1,
                status: 'Placed',
                note: 'Order confirmed with customer'
            });
            expect(salesTimeline.allowed).toBe(true);

            const salesWithPhoto = authorizeGatewayTimelineWrite(mockSalesman, {
                order_id: 1,
                stage: 'Cutting',
                photo_url: 'https://storage.lenas.me/photo.jpg'
            });
            expect(salesWithPhoto.allowed).toBe(false);

            const factoryWithPhoto = authorizeGatewayTimelineWrite(mockFactoryManager, {
                order_id: 1,
                stage: 'Cutting',
                photo_url: 'https://storage.lenas.me/photo.jpg'
            });
            expect(factoryWithPhoto.allowed).toBe(true);
        });
    });

    // ─── 4. DATA SANITIZATION & REDACTION ──────────────────────────────────
    describe('4. Cross-User Data Sanitization & Redaction', () => {
        it('redacts internal cost prices and factory blueprints from salesman view', () => {
            const rawProduct = {
                id: 1,
                product_name: 'Executive Desk',
                cost_price: 15000,
                sale_price: 32000,
                blueprint_url: 'https://storage/blueprints/secret.dwg',
                product_drawing_url: 'https://storage/drawings/public.pdf'
            };

            const sanitized = sanitizeGatewayRow('make_products', rawProduct, mockSalesman) as any;
            expect(sanitized.product_name).toBe('Executive Desk');
            expect(sanitized.sale_price).toBe(32000);
            expect(sanitized.cost_price).toBeUndefined();
            expect(sanitized.blueprint_url).toBeUndefined();
            expect(sanitized.product_drawing_url).toBe('https://storage/drawings/public.pdf');
        });

        it('redacts customer drawings and sale prices from factory manager view', () => {
            const rawProduct = {
                id: 1,
                product_name: 'Executive Desk',
                cost_price: 15000,
                sale_price: 32000,
                blueprint_url: 'https://storage/blueprints/secret.dwg',
                product_drawing_url: 'https://storage/drawings/customer.pdf',
                main_image: 'https://storage/images/desk.jpg'
            };

            const sanitized = sanitizeGatewayRow('make_products', rawProduct, mockFactoryManager) as any;
            expect(sanitized.cost_price).toBe(15000);
            expect(sanitized.blueprint_url).toBe('https://storage/blueprints/secret.dwg');
            expect(sanitized.sale_price).toBeUndefined();
            expect(sanitized.product_drawing_url).toBeUndefined();
            expect(sanitized.main_image).toBeUndefined();
        });

        it('redacts private staff credentials and auth IDs from nested user relations', () => {
            const rawOrder = {
                id: 10,
                order_number: 'LE-ORD-2026-001',
                salesman: {
                    id: 201,
                    username: 'sales.bob',
                    full_name: 'Bob Sales',
                    auth_id: 'a1b2c3d4-e5f6-7890-abcd-ef1234567890',
                    password_hash: '$2b$10$abcdefghijklmnopqrstuvwxyz123456',
                    email: 'bob@leadingedge.com.bd',
                    phone: '01711000000'
                }
            };

            const sanitized = sanitizeGatewayRow('make_orders', rawOrder, mockSalesman) as any;
            expect(sanitized.salesman.id).toBe(201);
            expect(sanitized.salesman.username).toBe('sales.bob');
            expect(sanitized.salesman.full_name).toBe('Bob Sales');
            expect(sanitized.salesman).not.toHaveProperty('auth_id');
            expect(sanitized.salesman).not.toHaveProperty('password_hash');
            expect(sanitized.salesman).not.toHaveProperty('email');
            expect(sanitized.salesman).not.toHaveProperty('phone');
        });
    });

    // ─── 5. QUERY BOUNDS & INJECTION RESISTANCE ────────────────────────────
    describe('5. Query Bounds and Injection Protection', () => {
        it('rejects unbounded mutations lacking target row filters (eq or in)', () => {
            const unboundedUpdate = validateGatewayQuery('make_orders', [
                { method: 'update', args: [{ status: 'Cancelled' }] }
            ]);
            expect(unboundedUpdate).toMatch(/specific row/i);

            const boundedUpdate = validateGatewayQuery('make_orders', [
                { method: 'update', args: [{ status: 'Cancelled' }] },
                { method: 'eq', args: ['id', 55] }
            ]);
            expect(boundedUpdate).toBeNull();
        });

        it('rejects multiple mutation methods in a single request', () => {
            const multipleMutations = validateGatewayQuery('make_orders', [
                { method: 'insert', args: [{ order_number: 'LE-01' }] },
                { method: 'delete', args: [] }
            ]);
            expect(multipleMutations).toMatch(/one database mutation/i);
        });

        it('clamps select limit to 1000 rows maximum', () => {
            const overLimit = validateGatewayQuery('make_products', [
                { method: 'select', args: ['id'] },
                { method: 'limit', args: [5000] }
            ]);
            expect(overLimit).toMatch(/limits/i);

            const safeLimit = validateGatewayQuery('make_products', [
                { method: 'select', args: ['id'] },
                { method: 'limit', args: [500] }
            ]);
            expect(safeLimit).toBeNull();
        });

        it('rejects unlisted or unauthorized tables', () => {
            const client = new MakeCloudGatewayClient(
                'https://test.supabase.co',
                'anon-key',
                async () => 'jwt',
                vi.fn() as any
            );
            expect(() => client.from('app_license')).toThrow(/not available/i);
            expect(() => client.from('pg_shadow')).toThrow(/not available/i);
            expect(() => client.from('information_schema.tables')).toThrow(/not available/i);
        });
    });

    // ─── 6. RETRY IDEMPOTENCY & TIMEOUT HANDLING ───────────────────────────
    describe('6. Retry Idempotency & Ambiguous Timeout Handling', () => {
        it('gracefully handles network abort/timeout as ETIMEDOUT without crashing client', async () => {
            const timeoutError = new Error('The operation was aborted due to timeout');
            timeoutError.name = 'TimeoutError';
            const fetcher = vi.fn().mockRejectedValue(timeoutError);

            const client = new MakeCloudGatewayClient(
                'https://test.supabase.co',
                'anon-key',
                async () => 'valid-jwt',
                fetcher as any
            );

            const result = await client.from('make_orders').select('id').eq('id', 1).single();
            expect(result.data).toBeNull();
            expect(result.error).toBeDefined();
            expect(result.error.code).toBe('ETIMEDOUT');
            expect(result.status).toBe(0);
        });

        it('handles non-JSON error responses with HTTP status code fallback', async () => {
            const fetcher = vi.fn().mockResolvedValue(new Response('<html>502 Bad Gateway</html>', {
                status: 502,
                statusText: 'Bad Gateway',
                headers: { 'Content-Type': 'text/html' }
            }));

            const client = new MakeCloudGatewayClient(
                'https://test.supabase.co',
                'anon-key',
                async () => 'valid-jwt',
                fetcher as any
            );

            const result = await client.from('make_orders').select('id');
            expect(result.error).toBeDefined();
            expect(result.error.code).toBe('HTTP_502');
            expect(result.status).toBe(502);
        });

        it('translates 409 GATEWAY_FENCED conflict responses from server', async () => {
            const fetcher = vi.fn().mockResolvedValue(new Response(JSON.stringify({
                error: {
                    code: 'GATEWAY_FENCED',
                    message: 'FENCED_WRITE_ERROR: TrueNAS is authoritative primary. Cloud gateway mutations are fenced to prevent split-brain.'
                }
            }), {
                status: 409,
                statusText: 'Conflict',
                headers: { 'Content-Type': 'application/json' }
            }));

            const client = new MakeCloudGatewayClient(
                'https://test.supabase.co',
                'anon-key',
                async () => 'valid-jwt',
                fetcher as any
            );

            const result = await client.from('make_orders').insert({ customer_name: 'Test' });
            expect(result.error).toBeDefined();
            expect(result.error.code).toBe('GATEWAY_FENCED');
            expect(result.status).toBe(409);
        });

        it('translates 409 LEASE_EXPIRED conflict responses from server', async () => {
            const fetcher = vi.fn().mockResolvedValue(new Response(JSON.stringify({
                error: {
                    code: 'LEASE_EXPIRED',
                    message: 'FENCED_WRITE_ERROR: Supabase failover lease expired. Cloud gateway mutations are fenced.'
                }
            }), {
                status: 409,
                statusText: 'Conflict',
                headers: { 'Content-Type': 'application/json' }
            }));

            const client = new MakeCloudGatewayClient(
                'https://test.supabase.co',
                'anon-key',
                async () => 'valid-jwt',
                fetcher as any
            );

            const result = await client.from('make_orders').update({ customer_name: 'Test' }).eq('id', 1);
            expect(result.error).toBeDefined();
            expect(result.error.code).toBe('LEASE_EXPIRED');
            expect(result.status).toBe(409);
        });

        it('forwards mandatory x-failover-epoch header in client mutation request', async () => {
            let capturedHeaders: Record<string, string> = {};
            const fetcher = vi.fn().mockImplementation(async (url, init) => {
                capturedHeaders = init.headers;
                return new Response(JSON.stringify({ data: [{ id: 1 }] }), { status: 200 });
            });

            const client = new MakeCloudGatewayClient(
                'https://test.supabase.co',
                'anon-key',
                async () => 'valid-jwt',
                fetcher as any,
                () => 42
            );

            await client.from('make_orders').insert({ customer_name: 'Test' });
            expect(capturedHeaders['x-failover-epoch']).toBe('42');
        });
    });

    describe('Directive 1 & 2: Authoritative Cluster Failover Lease & Gateway Fencing Evaluation (Phase 2.5)', () => {
        const now = 1730761200000; // fixed timestamp

        it('rejects mutation when TrueNAS is authoritative primary (GATEWAY_FENCED)', () => {
            const lease: FailoverLeaseRecord = {
                active_primary: 'truenas',
                cluster_status: 'NORMAL_PRIMARY',
                failover_epoch: 1,
                lease_holder: 'truenas_cluster_master',
                reason: 'Normal operational primary master'
            };

            const result = evaluateFailoverLease(lease, 1, now);
            expect(result.allowed).toBe(false);
            expect(result.code).toBe('GATEWAY_FENCED');
            expect(result.reason).toContain('TrueNAS is authoritative primary');
        });

        it('rejects mutation when cluster failover lease is missing or inaccessible (LEASE_CHECK_FAILED)', () => {
            const result = evaluateFailoverLease(null, 1, now);
            expect(result.allowed).toBe(false);
            expect(result.code).toBe('LEASE_CHECK_FAILED');
        });

        it('rejects mutation when cluster_status is not FAILOVER_ACTIVE (INVALID_CLUSTER_STATE)', () => {
            const nonActiveLease: FailoverLeaseRecord = {
                active_primary: 'supabase',
                cluster_status: 'RECOVERY_FENCED',
                failover_epoch: 2,
                lease_holder: 'cloud_gateway_failover',
                lease_expires_at: new Date(now + 600000).toISOString()
            };

            const result = evaluateFailoverLease(nonActiveLease, 2, now);
            expect(result.allowed).toBe(false);
            expect(result.code).toBe('INVALID_CLUSTER_STATE');
            expect(result.reason).toContain('RECOVERY_FENCED');
        });

        it('rejects mutation when Supabase failover lease has NULL expiry (LEASE_NULL_EXPIRY)', () => {
            const nullExpiryLease: FailoverLeaseRecord = {
                active_primary: 'supabase',
                cluster_status: 'FAILOVER_ACTIVE',
                failover_epoch: 2,
                lease_holder: 'cloud_gateway_failover',
                lease_expires_at: null
            };

            const result = evaluateFailoverLease(nullExpiryLease, 2, now);
            expect(result.allowed).toBe(false);
            expect(result.code).toBe('LEASE_NULL_EXPIRY');
            expect(result.reason).toContain('NULL expiry');
        });

        it('rejects mutation when Supabase failover lease has expired (LEASE_EXPIRED)', () => {
            const expiredLease: FailoverLeaseRecord = {
                active_primary: 'supabase',
                cluster_status: 'FAILOVER_ACTIVE',
                failover_epoch: 2,
                lease_holder: 'cloud_gateway_failover',
                lease_expires_at: new Date(now - 10000).toISOString()
            };

            const result = evaluateFailoverLease(expiredLease, 2, now);
            expect(result.allowed).toBe(false);
            expect(result.code).toBe('LEASE_EXPIRED');
            expect(result.reason).toContain('expired');
        });

        it('rejects mutation when lease duration exceeds 60 minutes (LEASE_DURATION_EXCEEDED)', () => {
            const excessiveLease: FailoverLeaseRecord = {
                active_primary: 'supabase',
                cluster_status: 'FAILOVER_ACTIVE',
                failover_epoch: 2,
                lease_holder: 'cloud_gateway_failover',
                lease_expires_at: new Date(now + 7200 * 1000).toISOString() // 2 hours
            };

            const result = evaluateFailoverLease(excessiveLease, 2, now);
            expect(result.allowed).toBe(false);
            expect(result.code).toBe('LEASE_DURATION_EXCEEDED');
            expect(result.reason).toContain('exceeds maximum allowed limit');
        });

        it('rejects mutation when client failover epoch is missing (MISSING_EPOCH)', () => {
            const activeLease: FailoverLeaseRecord = {
                active_primary: 'supabase',
                cluster_status: 'FAILOVER_ACTIVE',
                failover_epoch: 3,
                lease_holder: 'cloud_gateway_failover',
                lease_expires_at: new Date(now + 600000).toISOString()
            };

            const result = evaluateFailoverLease(activeLease, null, now);
            expect(result.allowed).toBe(false);
            expect(result.code).toBe('MISSING_EPOCH');
            expect(result.reason).toContain('Mandatory client failover epoch');
        });

        it('rejects mutation when client failover epoch is non-integer or <= 0 (INVALID_EPOCH)', () => {
            const activeLease: FailoverLeaseRecord = {
                active_primary: 'supabase',
                cluster_status: 'FAILOVER_ACTIVE',
                failover_epoch: 3,
                lease_holder: 'cloud_gateway_failover',
                lease_expires_at: new Date(now + 600000).toISOString()
            };

            const result = evaluateFailoverLease(activeLease, -5, now);
            expect(result.allowed).toBe(false);
            expect(result.code).toBe('INVALID_EPOCH');
        });

        it('rejects mutation when client failover epoch does not match cluster authoritative epoch (STALE_EPOCH)', () => {
            const activeLease: FailoverLeaseRecord = {
                active_primary: 'supabase',
                cluster_status: 'FAILOVER_ACTIVE',
                failover_epoch: 3,
                lease_holder: 'cloud_gateway_failover',
                lease_expires_at: new Date(now + 600000).toISOString()
            };

            const result = evaluateFailoverLease(activeLease, '2', now);
            expect(result.allowed).toBe(false);
            expect(result.code).toBe('STALE_EPOCH');
            expect(result.reason).toContain('Stale failover epoch: client supplied 2, active cluster epoch is 3');
        });

        it('permits mutation when Supabase is designated primary, lease is active, unexpired, and epoch matches', () => {
            const activeLease: FailoverLeaseRecord = {
                active_primary: 'supabase',
                cluster_status: 'FAILOVER_ACTIVE',
                failover_epoch: 4,
                lease_holder: 'cloud_gateway_failover',
                lease_expires_at: new Date(now + 600000).toISOString()
            };

            const result = evaluateFailoverLease(activeLease, 4, now);
            expect(result.allowed).toBe(true);
            expect(result.code).toBeUndefined();
        });
    });
});
