import { describe, it, expect } from 'vitest';
import { resolveDesktopNotificationTarget } from './notificationRouting';
import { TUTORIAL_CATEGORIES, TUTORIAL_GUIDES } from '../data/tutorialContent';
import { PERMISSION_GROUPS, PERMISSION_LABEL_MAP } from './permissionCatalog';

describe('Interactive Notification Destination Routing (Desktop)', () => {
    const salesCtx = {
        role: 'operator',
        permissions: {
            read_make: true,
            write_make: true,
            read_make_costing_requests: true,
            view_customer_ledger: true,
            read_quotation: true,
        },
    };
    const restrictedCtx = { role: 'operator', permissions: {} };
    const lowAdminCtx = { role: 'admin', permissions: { read_make: true } };
    const superCtx = { role: 'superadmin', permissions: {} };

    it('routes new MAKE order notifications to Track Orders with orderId', () => {
        const dest = resolveDesktopNotificationTarget(
            { id: 1, title: 'New Order Created', message: 'Order #901 placed', metadata: { order_id: 901 } },
            salesCtx
        );
        expect(dest.actionable).toBe(true);
        expect(dest.authorized).toBe(true);
        expect(dest.kind).toBe('order');
        expect(dest.path).toBe('/make/track?orderId=901');
    });

    it('routes version submitted for approval notifications to Version Approval modal', () => {
        const dest = resolveDesktopNotificationTarget(
            { id: 2, title: 'Version Submitted for Approval', message: 'Order #901 v2 awaiting approval', metadata: { order_id: 901, version_number: 2 } },
            salesCtx
        );
        expect(dest.actionable).toBe(true);
        expect(dest.authorized).toBe(true);
        expect(dest.kind).toBe('order_approval');
        expect(dest.path).toBe('/make/track?orderId=901&modal=approval');
    });

    it('routes version approved/rejected notifications to Version History modal', () => {
        const dest = resolveDesktopNotificationTarget(
            { id: 3, title: 'Version Approved', message: 'Order #901 v2 approved', metadata: { order_id: 901, version_number: 2 } },
            salesCtx
        );
        expect(dest.actionable).toBe(true);
        expect(dest.authorized).toBe(true);
        expect(dest.kind).toBe('order_history');
        expect(dest.path).toBe('/make/track?orderId=901&modal=history');
    });

    it('routes payment received and payment proof notifications to Payment History modal', () => {
        const dest = resolveDesktopNotificationTarget(
            { id: 4, title: 'New Payment Received', message: 'Payment proof uploaded for Order #901', metadata: { order_id: 901, payment_id: 55 } },
            salesCtx
        );
        expect(dest.actionable).toBe(true);
        expect(dest.authorized).toBe(true);
        expect(dest.kind).toBe('order_payment');
        expect(dest.path).toBe('/make/track?orderId=901&modal=payments');
    });

    it('routes requisition updates to MAKE Requisitions with requestId', () => {
        const dest = resolveDesktopNotificationTarget(
            { id: 5, title: 'Requisition Priced', message: 'Costing request #301 ready', metadata: { costing_request_id: 301 } },
            salesCtx
        );
        expect(dest.actionable).toBe(true);
        expect(dest.authorized).toBe(true);
        expect(dest.kind).toBe('requisition');
        expect(dest.path).toBe('/make/requestion?requestId=301');
    });

    it('denies unauthorized users cleanly without returning a redirect path', () => {
        const dest = resolveDesktopNotificationTarget(
            { id: 6, title: 'Requisition Priced', message: 'Costing request #301 ready', metadata: { costing_request_id: 301 } },
            restrictedCtx
        );
        expect(dest.actionable).toBe(true);
        expect(dest.authorized).toBe(false);
        expect(dest.path).toBeNull();
        expect(dest.deniedReason).toBeTruthy();
    });

    it('restricts audit log notifications from low-privilege admins without view_audit_logs', () => {
        const denied = resolveDesktopNotificationTarget(
            { id: 7, title: 'Audit Alert', message: 'Review audit log export' },
            lowAdminCtx
        );
        expect(denied.actionable).toBe(true);
        expect(denied.authorized).toBe(false);
        expect(denied.path).toBeNull();

        const allowed = resolveDesktopNotificationTarget(
            { id: 7, title: 'Audit Alert', message: 'Review audit log export' },
            superCtx
        );
        expect(allowed.authorized).toBe(true);
        expect(allowed.path).toBe('/settings?tab=admin_audit');
    });

    it('marks plain informational notifications without destinations as non-actionable', () => {
        const dest = resolveDesktopNotificationTarget(
            { id: 8, title: 'Office Holiday Notice', message: 'Office closed on Friday for holiday.' },
            salesCtx
        );
        expect(dest.actionable).toBe(false);
        expect(dest.path).toBeNull();
    });
});

describe('Tutorial Centre Content Integrity', () => {
    it('contains all 17 structured operational guides with unique IDs and numbered steps', () => {
        expect(TUTORIAL_GUIDES.length).toBe(17);
        const ids = new Set(TUTORIAL_GUIDES.map((g) => g.id));
        expect(ids.size).toBe(17);
        for (const guide of TUTORIAL_GUIDES) {
            expect(TUTORIAL_CATEGORIES).toContain(guide.category);
            expect(guide.steps.length).toBeGreaterThanOrEqual(4);
            expect(guide.summary.length).toBeGreaterThan(20);
        }
    });

    it('registers view_audit_logs permission in Settings & Security catalog', () => {
        const sec = PERMISSION_GROUPS.find((g) => g.category === 'Settings & Security');
        expect(sec).toBeDefined();
        expect(sec?.perms.some((p) => p.key === 'view_audit_logs')).toBe(true);
        expect(PERMISSION_LABEL_MAP['view_audit_logs']).toBe('View Activity Audit Logs');
    });
});
