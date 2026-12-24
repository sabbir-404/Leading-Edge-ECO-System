/**
 * permissionCatalog.ts — Single source of truth for LE-SOFT user group permissions,
 * human-readable labels, descriptions, and Staff Portal / MAKE module access helpers.
 */

export interface PermissionDef {
    key: string;
    label: string;
    desc?: string;
}

export interface PermissionCategory {
    category: string;
    desc: string;
    perms: PermissionDef[];
}

export const PORTAL_SYNC_PERMISSION_KEY = '_le_portal_sync_enabled';
export const MAKE_PORTAL_ACCESS_KEY = 'access_make_sales_portal';

export const isPortalSyncEnabled = (value: any, fallback = true): boolean => {
    if (value === undefined || value === null) return fallback;
    return ![false, 0, '0', 'false', 'no', 'off', ''].includes(
        typeof value === 'string' ? value.trim().toLowerCase() : value
    );
};

export const isAdminGroupName = (groupName?: string | null): boolean => {
    const normalized = String(groupName || '').trim().toLowerCase().replace(/[\s_-]+/g, '');
    return ['superadmin', 'admin', 'administrator'].includes(normalized);
};

/**
 * Determine whether a user group grants access to the MAKE module in the Staff Portal.
 * Rules match `LE_Portal_Software_Identity::user_can_access_module($user_id, 'make')` verbatim:
 *  - Inactive groups or groups with Portal Sync disabled never grant portal access (except Super Admin).
 *  - Super Admin and active synced Admin / Administrator groups always have MAKE portal access.
 *  - Explicit `access_make_sales_portal = false` denies MAKE portal access cleanly without affecting desktop permissions.
 *  - Explicit `access_make_sales_portal = true` grants MAKE portal module entry (individual actions remain separately gated).
 *  - Legacy groups whose permissions JSON omits `access_make_sales_portal` retain access if `read_make` or `write_make` is enabled.
 */
export const hasMakePortalModuleAccess = (group: {
    name?: string | null;
    is_active?: any;
    permissions?: Record<string, any> | string | null;
}): boolean => {
    const name = String(group?.name || '').trim();
    const normName = name.toLowerCase().replace(/[\s_-]+/g, '');
    const active = ![false, 0, '0', 'false', 'no', 'off', ''].includes(
        typeof group?.is_active === 'string' ? group.is_active.trim().toLowerCase() : (group?.is_active ?? true)
    );
    if (!active) return false;
    if (normName === 'superadmin') return true;

    let perms: Record<string, any> = {};
    if (typeof group?.permissions === 'string') {
        try { perms = JSON.parse(group.permissions || '{}'); } catch { perms = {}; }
    } else if (group?.permissions && typeof group.permissions === 'object') {
        perms = group.permissions;
    }

    if (!isPortalSyncEnabled(perms[PORTAL_SYNC_PERMISSION_KEY], true)) {
        return false;
    }
    if (isAdminGroupName(name)) {
        return true;
    }
    if (Object.prototype.hasOwnProperty.call(perms, MAKE_PORTAL_ACCESS_KEY)) {
        return Boolean(perms[MAKE_PORTAL_ACCESS_KEY]);
    }
    return Boolean(perms.read_make || perms.write_make);
};

export const PERMISSION_GROUPS: PermissionCategory[] = [
    {
        category: 'MAKE',
        desc: 'Manufacturing, Production Orders, Requisitions & Staff Portal MAKE Access',
        perms: [
            {
                key: MAKE_PORTAL_ACCESS_KEY,
                label: 'Access MAKE Module in Staff Portal',
                desc: 'Allows members of this group to open the MAKE module on the web portal. Individual order, payment, approval, pricing, and requisition actions remain controlled separately below.'
            },
            { key: 'read_make', label: 'Read Manufacturing Orders' },
            { key: 'write_make', label: 'Create Manufacturing Orders' },
            { key: 'alter_make', label: 'Alter Manufacturing Orders' },
            { key: 'read_make_catalog', label: 'View Customized Product Catalog' },
            { key: 'write_make_catalog', label: 'Manage Customized Product Catalog (Specs, Sizes, Colors)' },
            {
                key: 'create_product_from_place_order',
                label: 'Create Product from Place Order',
                desc: 'Allows creating new products directly from the Place Order page.'
            },
            {
                key: 'manage_global_product_attributes',
                label: 'Manage Global Product Attributes',
                desc: 'Create and modify global Categories, Sizes, Colors, and Specifications used by the MAKE product catalog.'
            },
            { key: 'set_make_cost_price', label: 'Enter Production Cost Price' },
            { key: 'set_make_sale_price', label: 'Set Customer Sale Price' },
            { key: 'view_product_blueprint', label: 'View Product Blueprint Files', desc: 'Allows viewing and downloading technical blueprint and CAD drawing assets.' },
            { key: 'view_product_drawing', label: 'View Customer Product Drawings', desc: 'Allows customer-facing product drawings; factory-manager roles remain restricted to production blueprints.' },
            { key: 'view_product_cost_price', label: 'View Product Cost Prices', desc: 'Allows viewing production cost prices in catalog and order lines.' },
            { key: 'view_product_sale_price', label: 'View Product Sale Prices', desc: 'Allows viewing customer sale prices in catalog and order lines.' },
            { key: 'view_product_max_discount', label: 'View Maximum Allowed Discount', desc: 'Allows viewing maximum permitted discount limits in product catalog.' },
            { key: 'approve_make_order', label: 'Approve Manufacturing Orders' },
            { key: 'make_record_payment', label: 'Record Order Payments' },
            { key: 'request_make_production_approval', label: 'Request Production Approval With Due' },
            { key: 'decide_make_production_approval', label: 'Approve or Reject Production Override' },
            { key: 'update_make_production_stage', label: 'Update Production Stage and Photos' },
            { key: 'read_make_costing_requests', label: 'Read Costing Requests (Requisitions)', desc: 'Read own requests; use the separate all-requests permission for department-wide access.' },
            { key: 'read_all_make_costing_requests', label: 'Read All Costing Requests (Requisitions)', desc: 'Allows department-wide request visibility; without it users are limited to their own requests.' },
            { key: 'create_make_costing_request', label: 'Create Costing Requests (Requisitions)' },
            { key: 'price_make_costing_request', label: 'Price and Prepare Requested Products', desc: 'Enter product name/code and prices, attach optional drawings, and create the linked catalog product.' },
            { key: 'delete_make_costing_request', label: 'Delete Costing Requests (Requisitions)' },
            { key: 'place_order_from_costing_request', label: 'Place Order from Costing Request' }
        ]
    },
    {
        category: 'Masters',
        desc: 'Core Accounting & Inventory entities',
        perms: [
            { key: 'read_group', label: 'Read Ledger Groups' }, { key: 'write_group', label: 'Write Ledger Groups' },
            { key: 'read_ledger', label: 'Read Ledgers' }, { key: 'write_ledger', label: 'Write Ledgers' },
            { key: 'read_voucher_type', label: 'Read Voucher Types' }, { key: 'write_voucher_type', label: 'Write Voucher Types' },
            { key: 'read_currencies', label: 'Read Currencies' }, { key: 'write_currencies', label: 'Write Currencies' },
            { key: 'read_stock_group', label: 'Read Stock Groups' }, { key: 'write_stock_group', label: 'Write Stock Groups' },
            { key: 'read_stock_items', label: 'Read Stock Items' }, { key: 'write_stock_items', label: 'Write Stock Items' },
            { key: 'read_units', label: 'Read Units' }, { key: 'write_units', label: 'Write Units' },
            { key: 'read_products', label: 'Read Products' }, { key: 'write_products', label: 'Write Products' },
            { key: 'delete_products', label: 'Delete Products' },
            { key: 'read_product_ledger', label: 'View Product Ledger' },
            { key: 'edit_product_information', label: 'Edit Product Information' },
            { key: 'manage_product_origins', label: 'Manage Product Origins' },
            { key: 'manage_product_model_rules', label: 'Manage Product Model Rules' },
            { key: 'manage_product_attributes', label: 'Manage Product Attributes' },
            { key: 'manage_low_stock_alerts', label: 'Manage Low Stock Alerts' },
            { key: 'read_damaged_goods', label: 'View Damaged Goods' },
            { key: 'manage_damaged_goods', label: 'Manage Damaged Goods' },
            { key: 'read_godowns', label: 'Read Godowns' }, { key: 'write_godowns', label: 'Write Godowns' }
        ]
    },
    {
        category: 'Procurement',
        desc: 'Purchase requisition workflow and approvals',
        perms: [
            { key: 'read_purchase_requisition', label: 'Read Purchase Requisitions' },
            { key: 'create_purchase_requisition', label: 'Create Purchase Requisitions' },
            { key: 'approve_store_requisition', label: 'Store Head Review & Approval' },
            { key: 'add_purchase_estimates', label: 'Add Supplier Estimates' },
            { key: 'audit_purchase_requisition', label: 'Audit Requisition' },
            { key: 'director_approve_purchase_requisition', label: 'Director Approval' },
            { key: 'purchase_requisition', label: 'Record Purchase' },
            { key: 'receive_purchase_requisition', label: 'Receive Purchased Goods' },
            { key: 'complete_purchase_requisition', label: 'Complete & Stock Requisition' },
            { key: 'view_purchase_requisition_pricing', label: 'View Previous Purchase Prices' },
            { key: 'view_purchase_requisition_audit', label: 'View Requisition Audit Trail' },
            { key: 'alter_purchase_requisition', label: 'Alter Requisition Lines' }
        ]
    },
    {
        category: 'Billing',
        desc: 'Point of Sale, Billing, and Exchanges',
        perms: [
            { key: 'read_bill', label: 'Read Bills' },
            { key: 'write_bill', label: 'Create Bills' },
            { key: 'alter_bill', label: 'Alter/Edit Bills' },
            { key: 'add_bill_items', label: 'Add Products to Existing Bills' },
            { key: 'see_all_bills', label: "View all users' bills (not just own)" },
            { key: 'adjust_bill_price', label: 'Apply price adjustment on a bill' },
            { key: 'delete_bill', label: 'Delete Bills' },
            { key: 'initiate_exchange', label: 'Initiate Exchanges' },
            { key: 'approve_bill', label: 'Approve Pending Bills' }
        ]
    },
    {
        category: 'Accounts',
        desc: 'Accounting Vouchers & Financial Statements',
        perms: [
            { key: 'read_accounts', label: 'View Accounting Vouchers & Reports' },
            { key: 'write_accounts', label: 'Create Accounting Vouchers' }
        ]
    },
    {
        category: 'CRM',
        desc: 'Customer Relationship, Quotations & Ledgers',
        perms: [
            { key: 'read_customer', label: 'Read Customers' },
            { key: 'write_customer', label: 'Write Customers' },
            { key: 'delete_customer', label: 'Delete Customers' },
            { key: 'read_quotation', label: 'Quotation Builder access (all active groups)' },
            { key: 'write_quotation', label: 'Create Quotations (all active groups)' },
            { key: 'see_all_customers', label: 'View all customers (not just own)' },
            { key: 'view_customer_contact', label: 'View customer phone & email' },
            { key: 'view_customer_financials', label: 'View customer balances & payment history' },
            { key: 'view_customer_ledger', label: 'View Customer Ledgers & Balances' }
        ]
    },
    {
        category: 'HRM',
        desc: 'Human Resource Management',
        perms: [
            { key: 'read_hrm', label: 'Read Employee Database' },
            { key: 'write_hrm', label: 'Edit Employee Database' },
            { key: 'approve_leave', label: 'Approve Leave Requests' },
            { key: 'view_payroll', label: 'View & Process Payroll' }
        ]
    },
    {
        category: 'Settings & Security',
        desc: 'System Configuration and User Management',
        perms: [
            { key: 'manage_users', label: 'Manage User Accounts' },
            { key: 'manage_groups', label: 'Manage Permission Groups' },
            { key: 'manage_sessions', label: 'View Active Sessions' },
            { key: 'view_audit_logs', label: 'View Activity Audit Logs', desc: 'Allows viewing organization-wide Portal & Desktop user activity logs and exporting filtered audit reports.' },
            { key: 'manage_permissions', label: 'Manage Permission Levels' },
            { key: 'manage_settings', label: 'Manage Application Settings' }
        ]
    },
    {
        category: 'Reports',
        desc: 'Analytics, Summaries, and Data Exports',
        perms: [
            { key: 'read_sales_report', label: 'Read Sales Reports' },
            { key: 'read_inventory_report', label: 'Read Inventory Reports' },
            { key: 'read_financial_report', label: 'Read Financial Reports' },
            { key: 'read_product_history', label: 'Read Product History' }
        ]
    },
    {
        category: 'Website',
        desc: 'E-commerce Website Integration & Settings',
        perms: [
            { key: 'manage_website', label: 'Manage Website Products, Orders, Categories, Pages, Newsletter & Settings' }
        ]
    },
    {
        category: 'Communications',
        desc: 'Internal Email and Messaging',
        perms: [
            { key: 'read_email', label: 'Access Internal Emails' },
            { key: 'write_email', label: 'Send Internal Emails' }
        ]
    },
    {
        category: 'Logistics',
        desc: 'Shipping and Delivery Management',
        perms: [
            { key: 'manage_shipping', label: 'Manage Shipping & Deliveries' }
        ]
    }
];

export const PERMISSION_LABEL_MAP: Record<string, string> = PERMISSION_GROUPS.reduce(
    (acc, group) => {
        group.perms.forEach(p => {
            acc[p.key] = p.label;
        });
        return acc;
    },
    {} as Record<string, string>
);
