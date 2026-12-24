import { describe, it, expect, vi, beforeEach } from 'vitest';
import { DeleteMakeOrderSchema } from '../../electron/ipc/schemas/make.schema';
import { MakeOrderService } from '../../electron/services/make/MakeOrderService';
import { SessionManager } from '../../electron/session-manager';
import { supabase } from '../../electron/supabase';

vi.mock('../../electron/supabase', () => ({
    supabase: {
        from: vi.fn(),
        rpc: vi.fn().mockResolvedValue({ data: { success: true, financially_protected: true, cancelled: true }, error: null })
    }
}));

describe('MAKE V1.1 — Delete Order Authority & Financial Safety', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        SessionManager.setOperatorSessionToken('synthetic-test-operator-session');
        vi.mocked(supabase.rpc).mockResolvedValue({ data: { success: true, financially_protected: true, cancelled: true }, error: null } as any);
    });

    it('should validate DeleteMakeOrderSchema with numeric orderId', () => {
        const parsed = DeleteMakeOrderSchema.safeParse({ orderId: 104, reason: 'Duplicate order' });
        expect(parsed.success).toBe(true);
    });

    it('should validate DeleteMakeOrderSchema with string/UUID orderId', () => {
        const parsed = DeleteMakeOrderSchema.safeParse({ orderId: 'ord_9f8e-4a', reason: 'Customer cancelled' });
        expect(parsed.success).toBe(true);
    });

    it('should reject non-string, non-number orderId', () => {
        const parsed = DeleteMakeOrderSchema.safeParse({ orderId: null });
        expect(parsed.success).toBe(false);
    });

    it('should reject unauthorized user roles from deleting orders', async () => {
        const unauthorizedRoles = ['factory', 'factory_operator', 'salesperson', 'viewer', 'accountant'];

        for (const role of unauthorizedRoles) {
            const result = await MakeOrderService.deleteOrder(101, {
                userId: 1,
                username: 'unauth_user',
                fullName: 'Test Operator',
                role
            });

            expect(result.success).toBe(false);
            expect(result.error).toContain('Forbidden');
        }
    });

    it('should safely cancel/void instead of hard deleting if order is linked to an active bill', async () => {
        vi.mocked(supabase.rpc).mockResolvedValue({ data: { success: true, financially_protected: true, cancelled: true }, error: null } as any);
        const result = await MakeOrderService.deleteOrder(205, {
            userId: 5,
            username: 'designer_john',
            fullName: 'John Designer',
            role: 'designer'
        });

        expect(result.success).toBe(true);
        expect(result.financiallyProtected).toBe(true);
        expect(result.cancelled).toBe(true);
        expect(result.message).toContain('payment history were preserved');
        expect(supabase.rpc).toHaveBeenCalledWith('le_make_desktop_delete_order', expect.objectContaining({ p_order_id: 205 }));
    });

    it('should allow Admin and Superadmin to invoke deleteOrder on unbilled orders', async () => {
        vi.mocked(supabase.rpc).mockResolvedValue({ data: { success: true, financially_protected: false, cancelled: false }, error: null } as any);

        const adminResult = await MakeOrderService.deleteOrder(300, {
            userId: 1,
            username: 'admin',
            fullName: 'Admin User',
            role: 'admin'
        });
        expect(adminResult.success).toBe(true);
        expect(adminResult.financiallyProtected).toBe(false);
        expect(adminResult.message).toBe('Order deleted.');

        const superadminResult = await MakeOrderService.deleteOrder(300, {
            userId: 2,
            username: 'superadmin',
            fullName: 'Super User',
            role: 'superadmin'
        });
        expect(superadminResult.success).toBe(true);
    });

    it('should reject unauthenticated deletion request', async () => {
        const result = await MakeOrderService.deleteOrder(300, null as any);
        expect(result.success).toBe(false);
        expect(result.error).toContain('Forbidden');
    });

    it('should allow authorized Designer to delete unbilled order', async () => {
        vi.mocked(supabase.rpc).mockResolvedValue({ data: { success: true, financially_protected: false, cancelled: false }, error: null } as any);

        const designerResult = await MakeOrderService.deleteOrder(301, {
            userId: 3,
            username: 'designer_sabbir',
            fullName: 'Sabbir Designer',
            role: 'designer'
        });
        expect(designerResult.success).toBe(true);
    });
});

