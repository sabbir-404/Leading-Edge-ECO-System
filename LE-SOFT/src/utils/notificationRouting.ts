/**
 * notificationRouting.ts — Deterministic, permission-aware destination resolver
 * for LE-SOFT Desktop notifications (bell dropdown, toast alerts, and inbox).
 */

export interface NotificationRecord {
    id?: number | string;
    title?: string | null;
    message?: string | null;
    route?: string | null;
    action_path?: string | null;
    action_label?: string | null;
    notification_key?: string | null;
    metadata?: Record<string, any> | null;
    is_read?: boolean | number;
    created_at?: string | null;
}

export interface NotificationPermissionContext {
    role?: string | null;
    permissions?: Record<string, any> | null;
}

export interface ResolvedNotificationDestination {
    actionable: boolean;
    authorized: boolean;
    path: string | null;
    label: string | null;
    kind:
        | 'order'
        | 'order_approval'
        | 'order_history'
        | 'order_payment'
        | 'requisition'
        | 'customer_ledger'
        | 'quotation'
        | 'message'
        | 'admin'
        | 'settings'
        | 'none';
    recordId?: string | null;
    deniedReason?: string;
}

function normalizeRole(role?: string | null): string {
    return String(role || '').trim().toLowerCase().replace(/[\s_-]+/g, '');
}

function hasAnyPerm(ctx: NotificationPermissionContext, keys: string[]): boolean {
    const role = normalizeRole(ctx.role);
    if (role === 'superadmin') return true;
    const perms = ctx.permissions && typeof ctx.permissions === 'object' ? ctx.permissions : {};
    if (keys.length === 0) return true;
    if (role === 'admin' || role === 'administrator') {
        if (keys.includes('view_audit_logs') || keys.includes('manage_sessions')) {
            return Boolean(perms.view_audit_logs || perms.manage_sessions);
        }
        return true;
    }
    return keys.some((k) => Boolean(perms[k]));
}

function extractNumericId(value: unknown): string | null {
    if (typeof value === 'number' && Number.isFinite(value) && value > 0) {
        return String(Math.floor(value));
    }
    if (typeof value === 'string') {
        const m = value.trim().match(/^(\d+)$/);
        if (m) return m[1];
    }
    return null;
}

function parseQueryParam(path: string, key: string): string | null {
    try {
        const u = new URL(path, 'https://lesoft.local');
        return u.searchParams.get(key);
    } catch {
        return null;
    }
}

export function resolveDesktopNotificationTarget(
    notification: NotificationRecord | null | undefined,
    ctx: NotificationPermissionContext = {}
): ResolvedNotificationDestination {
    if (!notification || typeof notification !== 'object') {
        return { actionable: false, authorized: true, path: null, label: null, kind: 'none' };
    }

    const meta = (notification.metadata && typeof notification.metadata === 'object') ? notification.metadata : {};
    const rawPath = String(notification.action_path || notification.route || '').trim();
    const key = String(notification.notification_key || '').trim().toLowerCase();
    const title = String(notification.title || '').trim();
    const message = String(notification.message || '').trim();
    const combined = `${key} ${rawPath} ${title} ${message}`.toLowerCase();

    const makeReadPerms = ['read_make', 'write_make', 'create_make_orders', 'approve_make_order', 'update_production_status', 'update_make_production_stage'];
    const reqPerms = ['read_make_costing_requests', 'read_all_make_costing_requests', 'create_make_costing_request', 'price_make_costing_request', 'read_make', 'write_make'];

    // Extract stable IDs from metadata or query strings first
    const orderId =
        extractNumericId(meta.order_id) ||
        extractNumericId(meta.make_order_id) ||
        extractNumericId(parseQueryParam(rawPath, 'order_id')) ||
        extractNumericId(parseQueryParam(rawPath, 'orderId')) ||
        (() => {
            const m = rawPath.match(/\/make\/(?:track|orders)\/(\d+)/i);
            return m ? m[1] : null;
        })();

    const requestId =
        extractNumericId(meta.costing_request_id) ||
        extractNumericId(meta.request_id) ||
        extractNumericId(meta.requisition_id) ||
        extractNumericId(parseQueryParam(rawPath, 'request_id')) ||
        extractNumericId(parseQueryParam(rawPath, 'requestId'));

    const quotationId =
        extractNumericId(meta.quotation_id) ||
        extractNumericId(parseQueryParam(rawPath, 'quotation_id'));

    // 1. Requisition / Costing Request updates
    if (
        requestId ||
        combined.includes('costing_request') ||
        combined.includes('requestion') ||
        combined.includes('requisition')
    ) {
        const authorized = hasAnyPerm(ctx, reqPerms);
        const target = requestId ? `/make/requestion?requestId=${requestId}` : '/make/requestion';
        return {
            actionable: true,
            authorized,
            path: authorized ? target : null,
            label: notification.action_label || 'Open Requisition',
            kind: 'requisition',
            recordId: requestId,
            deniedReason: authorized ? undefined : 'You do not have permission to open MAKE Requisitions.',
        };
    }

    // 2. Payment received / proof / verification
    if (
        meta.payment_id ||
        combined.includes('payment_proof') ||
        combined.includes('payment received') ||
        combined.includes('payment recorded') ||
        combined.includes('payment verif') ||
        combined.includes('modal=payments') ||
        (orderId && combined.includes('payment'))
    ) {
        const authorized = hasAnyPerm(ctx, makeReadPerms);
        const target = orderId
            ? `/make/track?orderId=${orderId}&modal=payments`
            : '/make/track';
        return {
            actionable: true,
            authorized,
            path: authorized ? target : null,
            label: notification.action_label || 'View Payment History',
            kind: 'order_payment',
            recordId: orderId,
            deniedReason: authorized ? undefined : 'You do not have permission to view MAKE order payments.',
        };
    }

    // 3. Version submitted for approval
    if (
        combined.includes('submitted for approval') ||
        combined.includes('pending approval') ||
        combined.includes('version_submitted') ||
        combined.includes('approval_request') ||
        combined.includes('override request') ||
        combined.includes('modal=approval') ||
        (meta.version_number && combined.includes('approval') && !combined.includes('approved') && !combined.includes('rejected'))
    ) {
        const authorized = hasAnyPerm(ctx, makeReadPerms);
        const target = orderId
            ? `/make/track?orderId=${orderId}&modal=approval`
            : '/make/track';
        return {
            actionable: true,
            authorized,
            path: authorized ? target : null,
            label: notification.action_label || 'Review Version Approval',
            kind: 'order_approval',
            recordId: orderId,
            deniedReason: authorized ? undefined : 'You do not have permission to open MAKE order approvals.',
        };
    }

    // 4. Version approved or rejected
    if (
        combined.includes('version approved') ||
        combined.includes('version rejected') ||
        combined.includes('order approved') ||
        combined.includes('order rejected') ||
        combined.includes('modal=history') ||
        (meta.version_number && (combined.includes('approved') || combined.includes('rejected')))
    ) {
        const authorized = hasAnyPerm(ctx, makeReadPerms);
        const target = orderId
            ? `/make/track?orderId=${orderId}&modal=history`
            : '/make/track';
        return {
            actionable: true,
            authorized,
            path: authorized ? target : null,
            label: notification.action_label || 'View Version Details',
            kind: 'order_history',
            recordId: orderId,
            deniedReason: authorized ? undefined : 'You do not have permission to view MAKE order versions.',
        };
    }

    // 5. General MAKE Order / Status Update / Stage Photo
    if (
        orderId ||
        meta.stage ||
        combined.includes('make_section=track_orders') ||
        rawPath.startsWith('/make/track') ||
        combined.includes('new order') ||
        combined.includes('order status') ||
        combined.includes('production stage')
    ) {
        const authorized = hasAnyPerm(ctx, makeReadPerms);
        const target = orderId ? `/make/track?orderId=${orderId}` : '/make/track';
        return {
            actionable: true,
            authorized,
            path: authorized ? target : null,
            label: notification.action_label || 'Open Order',
            kind: 'order',
            recordId: orderId,
            deniedReason: authorized ? undefined : 'You do not have permission to view MAKE orders.',
        };
    }

    // 6. Customer Ledger
    if (combined.includes('customer_ledger') || rawPath.startsWith('/make/customer-ledger')) {
        const authorized = hasAnyPerm(ctx, ['view_customer_ledger']);
        return {
            actionable: true,
            authorized,
            path: authorized ? '/make/customer-ledger' : null,
            label: notification.action_label || 'Open Customer Ledger',
            kind: 'customer_ledger',
            deniedReason: authorized ? undefined : 'You do not have permission to view Customer Ledger.',
        };
    }

    // 7. Quotation
    if (quotationId || rawPath.startsWith('/quotations') || combined.includes('quotation')) {
        const authorized = hasAnyPerm(ctx, ['read_quotation', 'write_quotation']);
        const target = quotationId ? `/quotations/preview/${quotationId}` : '/quotations';
        return {
            actionable: true,
            authorized,
            path: authorized ? target : null,
            label: notification.action_label || 'Open Quotation',
            kind: 'quotation',
            recordId: quotationId,
            deniedReason: authorized ? undefined : 'You do not have permission to view Quotations.',
        };
    }

    // 8. Email / Message / Comment / Assignment
    if (rawPath.startsWith('/email') || combined.includes('new message') || combined.includes('email')) {
        const authorized = hasAnyPerm(ctx, ['read_email', 'write_email']);
        return {
            actionable: true,
            authorized,
            path: authorized ? '/email' : null,
            label: notification.action_label || 'Open Messages',
            kind: 'message',
            deniedReason: authorized ? undefined : 'You do not have permission to access Email/Messages.',
        };
    }

    // 9. Admin / Audit / Users / Settings notifications
    if (combined.includes('audit') || rawPath.includes('admin_audit')) {
        const authorized = hasAnyPerm(ctx, ['view_audit_logs', 'manage_sessions']);
        return {
            actionable: true,
            authorized,
            path: authorized ? '/settings?tab=admin_audit' : null,
            label: notification.action_label || 'Open Activity Audit',
            kind: 'admin',
            deniedReason: authorized ? undefined : 'You do not have permission to access Activity Audit logs.',
        };
    }

    if (rawPath.startsWith('/users') || combined.includes('user account') || combined.includes('permission')) {
        const authorized = hasAnyPerm(ctx, ['manage_users', 'manage_groups', 'manage_permissions']);
        return {
            actionable: true,
            authorized,
            path: authorized ? (rawPath.startsWith('/users') ? rawPath : '/users') : null,
            label: notification.action_label || 'Open User Management',
            kind: 'admin',
            deniedReason: authorized ? undefined : 'You do not have permission to open User Management.',
        };
    }

    if (rawPath.startsWith('/settings') || combined.includes('password') || combined.includes('profile')) {
        return {
            actionable: true,
            authorized: true,
            path: rawPath.startsWith('/settings') ? rawPath : '/settings',
            label: notification.action_label || 'Open Settings',
            kind: 'settings',
        };
    }

    // 10. Explicit internal Desktop route starting with '/' (reject external URLs)
    if (rawPath.startsWith('/') && !rawPath.startsWith('//') && !rawPath.startsWith('/make/?')) {
        return {
            actionable: true,
            authorized: true,
            path: rawPath,
            label: notification.action_label || 'Open',
            kind: 'settings',
        };
    }

    // Plain informational notification without a navigable destination
    return {
        actionable: false,
        authorized: true,
        path: null,
        label: null,
        kind: 'none',
    };
}
