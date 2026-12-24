/**
 * tutorialContent.ts — Authoritative, structured Tutorial Centre guides shared
 * across LE-SOFT Desktop and mirrored 1:1 in the Staff Portal Tutorial Centre.
 */

export type TutorialCategory =
    | 'Getting Started'
    | 'MAKE Orders'
    | 'Payments & Approvals'
    | 'Catalog & Requisitions'
    | 'Quotations & Ledger'
    | 'Account & Security'
    | 'Administration & Help';

export interface TutorialGuide {
    id: string;
    number: number;
    category: TutorialCategory;
    title: string;
    summary: string;
    audience: 'All Staff' | 'Sales & Designers' | 'Factory & Operations' | 'Administrators';
    desktopPath?: string;
    desktopLabel?: string;
    portalPath?: string;
    portalLabel?: string;
    requiredPermissions?: string[];
    adminOnly?: boolean;
    steps: string[];
    tips: string[];
    keywords: string[];
}

export const TUTORIAL_CATEGORIES: TutorialCategory[] = [
    'Getting Started',
    'MAKE Orders',
    'Payments & Approvals',
    'Catalog & Requisitions',
    'Quotations & Ledger',
    'Account & Security',
    'Administration & Help',
];

export const TUTORIAL_GUIDES: TutorialGuide[] = [
    {
        id: 'getting-started-dashboard',
        number: 1,
        category: 'Getting Started',
        title: 'Getting Started & Navigating the Dashboard',
        summary: 'Sign in with your Leading Edge account, explore your permitted modules, and switch between light and dark themes.',
        audience: 'All Staff',
        desktopPath: '/dashboard',
        desktopLabel: 'Open Overview',
        portalPath: '/dashboard/',
        portalLabel: 'Open Overview',
        steps: [
            'Sign in using your assigned Leading Edge username or email and password. The same account credentials work on both the Staff Portal and LE-SOFT Desktop.',
            'Use the left navigation sidebar to move between modules enabled for your role (Overview, MAKE, Quotation Builder, Tutorial, and Settings).',
            'On mobile or smaller screens, tap the menu button (☰) in the top-left header to open or close the navigation drawer.',
            'Use the notification bell in the top header to review real-time updates and jump straight to orders, approvals, payments, or requisitions.',
            'Switch between Light and Dark appearance at any time using the theme toggle button in the sidebar or Settings.'
        ],
        tips: [
            'Only modules authorized for your user group appear in the navigation menu.',
            'Press Escape on desktop to close open pop-up modals cleanly.'
        ],
        keywords: ['dashboard', 'overview', 'login', 'navigation', 'sidebar', 'theme', 'dark mode', 'start']
    },
    {
        id: 'profile-and-account-settings',
        number: 2,
        category: 'Account & Security',
        title: 'User Profile & Account Settings',
        summary: 'Review your account details, update your display name, and manage personal preferences in Settings.',
        audience: 'All Staff',
        desktopPath: '/settings',
        desktopLabel: 'Open Settings',
        portalPath: '/settings/',
        portalLabel: 'Open Settings',
        steps: [
            'Open Settings from the bottom of the left navigation sidebar (immediately below Tutorial).',
            'Review your full name, username, email address, and assigned access group under Your Profile.',
            'Click Edit profile to update your display name, then click Save changes to apply it immediately.',
            'Use the Appearance controls in Settings to choose Light or Dark mode.',
            'On desktop computers, portal users can also download the latest LE-SOFT Desktop installer directly from the Desktop Application card in Settings.'
        ],
        tips: [
            'Your username and access group are controlled by administrators to protect permissions and audit history.'
        ],
        keywords: ['profile', 'settings', 'display name', 'account', 'download', 'installer']
    },
    {
        id: 'create-make-order',
        number: 3,
        category: 'MAKE Orders',
        title: 'Creating a New MAKE Order (Place Order)',
        summary: 'Enter customer details, add customized products to your order cart, review discounts, and submit a manufacturing order.',
        audience: 'Sales & Designers',
        desktopPath: '/make/place-order',
        desktopLabel: 'Open Place Order',
        portalPath: '/make/?make_section=create_order',
        portalLabel: 'Open Place Order',
        requiredPermissions: ['write_make', 'create_make_orders'],
        steps: [
            'Navigate to MAKE → Place Order.',
            'Fill in the customer name, phone number, delivery address, and optional reference bill or notes.',
            'Set the expected delivery timeline (working days or delivery date) as required.',
            'Browse or search the compact product list and click Add to include each item in the order cart.',
            'Adjust item quantity, colour selection, custom instructions, or permitted discount in the order cart.',
            'Optionally record an advance payment and attach payment proof before submitting.',
            'Review the subtotal, discount, net payable, and due balance, then click Submit Order.'
        ],
        tips: [
            'Double-check customer phone number and delivery details before submitting so factory dispatch stays accurate.',
            'Discounts above a product’s maximum allowed discount are automatically validated.'
        ],
        keywords: ['place order', 'new order', 'make order', 'cart', 'customer', 'submit', 'discount']
    },
    {
        id: 'product-catalogue-and-details',
        number: 4,
        category: 'Catalog & Requisitions',
        title: 'Selecting Products & Understanding Catalogue Details',
        summary: 'Use the compact product list, search by name or size, read fixed sizes, and identify colour swatches accurately.',
        audience: 'Sales & Designers',
        desktopPath: '/make/products',
        desktopLabel: 'Open Product Catalog',
        portalPath: '/make/?make_section=catalog',
        portalLabel: 'Open Product Catalog',
        requiredPermissions: ['read_make_catalog', 'read_make', 'write_make'],
        steps: [
            'Open MAKE → Place Order or MAKE → Product Catalog to view active customized products in the compact table/list layout.',
            'Type a product name, product code, or exact size (for example, 36x24 or King) into the search bar to filter matching products.',
            'Use the Category or Size filters to narrow results using actual catalog dimensions.',
            'Inspect each product’s fixed size badge (product sizes are defined by the catalog specification and cannot be accidentally overwritten during order placement).',
            'Review the visual colour swatches to confirm available finishes; hover or read the swatch label for exact colour names.',
            'Check the unit sale price and maximum allowed discount (visible according to your role permissions).'
        ],
        tips: [
            'If a customer needs a custom size or brand-new design not in the catalog, submit a Requisition (Costing Request) instead.'
        ],
        keywords: ['catalog', 'product', 'size', 'colour', 'color', 'swatch', 'search', 'filter', 'price']
    },
    {
        id: 'requisitions-costing-requests',
        number: 5,
        category: 'Catalog & Requisitions',
        title: 'Creating & Managing Requisitions (Costing Requests)',
        summary: 'Request pricing and catalog preparation for custom furniture items and track costing progress.',
        audience: 'Sales & Designers',
        desktopPath: '/make/requestion',
        desktopLabel: 'Open Requisition',
        portalPath: '/make/?make_section=requestion',
        portalLabel: 'Open Requisition',
        requiredPermissions: ['read_make_costing_requests', 'create_make_costing_request', 'read_make', 'write_make'],
        steps: [
            'Navigate to MAKE → Requisition.',
            'Click New Requisition (or fill in the requisition form) and enter the customer/project reference, requested item details, dimensions, quantity, and target date.',
            'Attach reference photos, sketches, or drawings so the costing team can evaluate accurately.',
            'Submit the requisition to place it in Pending Costing status.',
            'Authorized costing/pricing staff open the pending requisition, enter the product code, production cost, sale price, and optional drawings, and mark it priced.',
            'Once priced, use Place Order from the requisition to convert the approved custom item directly into a MAKE order.'
        ],
        tips: [
            'You will receive an interactive notification as soon as your requisition is priced or updated.'
        ],
        keywords: ['requisition', 'requestion', 'costing', 'custom item', 'pricing', 'sketch']
    },
    {
        id: 'track-orders-and-statuses',
        number: 6,
        category: 'MAKE Orders',
        title: 'Tracking Orders & Understanding Production Stages',
        summary: 'Filter active orders, inspect full order details, and follow manufacturing progress from WIP to Delivery.',
        audience: 'All Staff',
        desktopPath: '/make/track',
        desktopLabel: 'Open Track Orders',
        portalPath: '/make/?make_section=track_orders',
        portalLabel: 'Open Track Orders',
        requiredPermissions: ['read_make', 'write_make', 'create_make_orders', 'approve_make_order', 'update_production_status'],
        steps: [
            'Open MAKE → Track Orders to view all orders within your access scope.',
            'Filter orders by status tab (All, Pending Approval, Work in Process, Production Ongoing, Primary QC, Color Ongoing, QC Final, Packaging, Ready to Ship, Delivered) or search by order number or customer.',
            'Expand or inspect an order row to review items, dimensions, payment summary (Total, Paid, Due), attachments, and stage timeline.',
            'Factory managers update the production stage step-by-step and upload stage photos to keep sales and management informed.',
            'Orders with an unpaid due balance display a Production Hold indicator until full payment is recorded or Admin Approval is granted.'
        ],
        tips: [
            'Click any status notification to jump directly to the matching order in Track Orders.'
        ],
        keywords: ['track orders', 'status', 'production', 'stage', 'qc', 'packaging', 'delivered', 'factory']
    },
    {
        id: 'version-submission-and-approval',
        number: 7,
        category: 'Payments & Approvals',
        title: 'Submitting & Approving Order Versions',
        summary: 'Compare order revisions side-by-side and approve or reject version updates cleanly.',
        audience: 'Sales & Designers',
        desktopPath: '/make/track',
        desktopLabel: 'Open Track Orders',
        portalPath: '/make/?make_section=track_orders',
        portalLabel: 'Open Track Orders',
        requiredPermissions: ['read_make', 'approve_make_order', 'alter_make'],
        steps: [
            'When an order is modified (items, quantities, specifications, or pricing), the system creates a new numbered version for review.',
            'Open MAKE → Track Orders and click Version Approval / Review Changes on the order.',
            'In the centred Version Approval modal, compare the previous version against the latest proposed version to see every added, removed, or modified line.',
            'Authorized reviewers enter optional review comments and click Approve Version to activate the revision, or Reject Version with a clear reason.',
            'Click Version History at any time to audit past revisions and approval timestamps.'
        ],
        tips: [
            'Optimistic version checks prevent accidental overwrites when two team members review the same order simultaneously.'
        ],
        keywords: ['version', 'approval', 'diff', 'compare', 'revision', 'reject', 'modify', 'alter']
    },
    {
        id: 'record-payments-and-proof',
        number: 8,
        category: 'Payments & Approvals',
        title: 'Recording Payments & Uploading Payment Proof',
        summary: 'Record advance or balance payments, enter reference numbers, and attach receipts or mobile camera captures.',
        audience: 'Sales & Designers',
        desktopPath: '/make/track',
        desktopLabel: 'Record Payment in Track Orders',
        portalPath: '/make/?make_section=track_orders',
        portalLabel: 'Record Payment in Track Orders',
        requiredPermissions: ['make_record_payment', 'read_make', 'write_make'],
        steps: [
            'Locate the order in MAKE → Track Orders and click Record Payment.',
            'Enter the exact payment amount received (cannot exceed the remaining due balance).',
            'Select the payment method (Cash, Bank Transfer, bKash, Nagad, Cheque, or Card) and enter the transaction/reference number.',
            'Upload the payment receipt or deposit slip (JPG, PNG, WebP, or PDF) or capture it directly with your mobile camera.',
            'Add any helpful payment notes and click Save Payment. The order’s Paid and Due totals update immediately and atomically.'
        ],
        tips: [
            'Payments are linked atomically to the order ledger; never record the same receipt twice.'
        ],
        keywords: ['payment', 'record payment', 'receipt', 'proof', 'bkash', 'bank', 'due', 'balance']
    },
    {
        id: 'payment-history-and-file-previews',
        number: 9,
        category: 'Payments & Approvals',
        title: 'Viewing Payment History & Previewing Attachments',
        summary: 'Review chronological payment records and preview PDFs or images safely inside the centred preview modal.',
        audience: 'All Staff',
        desktopPath: '/make/track',
        desktopLabel: 'Open Track Orders',
        portalPath: '/make/?make_section=track_orders',
        portalLabel: 'Open Track Orders',
        requiredPermissions: ['read_make', 'write_make'],
        steps: [
            'In MAKE → Track Orders, click Payment History on any order to open the centred payment history modal.',
            'Review each recorded payment date, amount, method, reference number, and who recorded it.',
            'Click any payment proof, order attachment, or blueprint link to open the centred Document & File Preview modal.',
            'Images (JPG, PNG, WebP) and PDFs render directly inside the preview modal; click Download to save a copy to your device.',
            'For non-previewable formats (such as CAD/ZIP files), use the Download button inside the preview modal. Click × or press Escape to close and return to your exact scroll position.'
        ],
        tips: [
            'All file previews are authenticated and permission-checked; only authorized users can view private order attachments.'
        ],
        keywords: ['payment history', 'preview', 'pdf', 'image', 'attachment', 'document', 'download']
    },
    {
        id: 'admin-approval-due-override',
        number: 10,
        category: 'Payments & Approvals',
        title: 'Admin Approval for Orders with Due Balances',
        summary: 'Request or approve a production override when manufacturing must start before 100% payment is collected.',
        audience: 'Factory & Operations',
        desktopPath: '/make/track',
        desktopLabel: 'Open Track Orders',
        portalPath: '/make/?make_section=track_orders',
        portalLabel: 'Open Track Orders',
        requiredPermissions: ['request_make_production_approval', 'decide_make_production_approval', 'read_make'],
        steps: [
            'When an order has a remaining due balance, Production Hold prevents factory stages from advancing automatically.',
            'Sales or operations staff with request permission click Request Admin Approval on the order in Track Orders and provide a business justification.',
            'Administrators with override approval permission see the Admin Approval action on the order and receive a notification.',
            'The administrator reviews the due amount and notes, then clicks Approve Production Override or Reject with comments.',
            'Once approved, the production hold clears for manufacturing while the unpaid due balance remains tracked in Customer Ledger.'
        ],
        tips: [
            'Approving a production override never waives the customer’s financial balance—it only authorizes production to proceed.'
        ],
        keywords: ['admin approval', 'override', 'production hold', 'due balance', 'unpaid']
    },
    {
        id: 'customer-ledger',
        number: 11,
        category: 'Quotations & Ledger',
        title: 'Using Customer Ledger',
        summary: 'Review customer total billed, paid, and outstanding due balances with linked order and payment references.',
        audience: 'Sales & Designers',
        desktopPath: '/make/customer-ledger',
        desktopLabel: 'Open Customer Ledger',
        portalPath: '/make/?make_section=customer_ledger',
        portalLabel: 'Open Customer Ledger',
        requiredPermissions: ['view_customer_ledger'],
        steps: [
            'Open MAKE → Customer Ledger from the sidebar.',
            'Review the top financial summary showing total billed, total collected, and total outstanding due in BDT (৳).',
            'Use the search bar to locate a customer by name, phone number, or order reference.',
            'Expand or scan a customer card to see individual orders, payment dates, methods, and remaining balances.',
            'Use the customer ledger before requesting overrides or scheduling final dispatch.'
        ],
        tips: [
            'Customer contact details and financial figures respect your user group’s CRM visibility permissions.'
        ],
        keywords: ['ledger', 'customer ledger', 'balance', 'due', 'bdt', 'receivable', 'statement']
    },
    {
        id: 'catalog-management-blueprints',
        number: 12,
        category: 'Catalog & Requisitions',
        title: 'Product Catalog, Drawings & Role-Based Pricing',
        summary: 'Understand how catalog items, customer drawings, technical blueprints, cost prices, and sale prices are managed.',
        audience: 'Factory & Operations',
        desktopPath: '/make/products',
        desktopLabel: 'Open Product Catalog',
        portalPath: '/make/?make_section=catalog',
        portalLabel: 'Open Product Catalog',
        requiredPermissions: ['read_make_catalog', 'write_make_catalog'],
        steps: [
            'Open MAKE → Product Catalog to browse all approved custom furniture products.',
            'Filter by category, size, or keyword to find specific product codes.',
            'Click a product’s drawing or blueprint attachment (when enabled for your role) to inspect it in the preview modal.',
            'Authorized catalog managers in LE-SOFT Desktop can add or edit categories, sizes, colours, specifications, and pricing.',
            'Role permissions automatically control whether cost price, sale price, max discount, customer drawings, or factory blueprints are visible.'
        ],
        tips: [
            'Changes made to the product catalog in LE-SOFT Desktop synchronize automatically to the Staff Portal.'
        ],
        keywords: ['blueprint', 'drawing', 'cost price', 'sale price', 'catalog', 'specifications']
    },
    {
        id: 'quotation-builder',
        number: 13,
        category: 'Quotations & Ledger',
        title: 'Creating & Managing Quotations',
        summary: 'Prepare professional customer quotations, adjust line items and discounts, and print or download PDF quotes.',
        audience: 'Sales & Designers',
        desktopPath: '/quotations',
        desktopLabel: 'Open Quotations',
        portalPath: '/quotation-builder/',
        portalLabel: 'Open Quotation Builder',
        requiredPermissions: ['read_quotation', 'write_quotation'],
        steps: [
            'Open Quotation Builder (Staff Portal) or Quotations (LE-SOFT Desktop).',
            'Click Create Quotation and enter the customer’s name, organization, contact details, and validity date.',
            'Add products from the catalog or custom line items with quantities, unit prices, and permitted discounts.',
            'Save the quotation to generate a permanent quote number stored centrally.',
            'Use Preview, Print, or Download PDF to share the formatted quotation with the customer.'
        ],
        tips: [
            'Quotations created on Portal and Desktop share the same central numbering and customer records.'
        ],
        keywords: ['quotation', 'quote', 'pdf', 'print', 'proposal', 'estimate']
    },
    {
        id: 'interactive-notifications',
        number: 14,
        category: 'Getting Started',
        title: 'Using Interactive Notifications',
        summary: 'Click notifications to open the exact order, approval, payment, or requisition, or dismiss alerts cleanly.',
        audience: 'All Staff',
        desktopPath: '/notifications',
        desktopLabel: 'Open Notifications',
        portalPath: '/make/?make_section=track_orders',
        portalLabel: 'Open Track Orders',
        steps: [
            'When a new order, status change, version approval, payment, or requisition event occurs, a toast alert appears and the bell badge increments.',
            'Click the body of an actionable notification (in a toast, header bell menu, or notifications drawer) to jump straight to the exact record or modal.',
            'To dismiss a toast without navigating, click its × button; toasts also disappear automatically after 15 seconds.',
            'Use Mark all read inside the notification panel to clear your unread counter.',
            'Informational broadcasts without a linked record display normally without pretending to be clickable.'
        ],
        tips: [
            'If a linked order was removed or you do not have permission to open it, the app displays a clear notice instead of redirecting you.'
        ],
        keywords: ['notifications', 'alerts', 'toast', 'bell', 'click', 'dismiss', 'navigate']
    },
    {
        id: 'profile-picture-and-password',
        number: 15,
        category: 'Account & Security',
        title: 'Managing Profile Picture & Changing Password',
        summary: 'Upload a shared profile picture visible across Portal & Desktop and change your password securely.',
        audience: 'All Staff',
        desktopPath: '/settings',
        desktopLabel: 'Open Profile & Password Settings',
        portalPath: '/settings/',
        portalLabel: 'Open Profile & Password Settings',
        steps: [
            'Go to Settings → Profile (both Staff Portal and LE-SOFT Desktop).',
            'To update your photo, choose a JPEG, PNG, or WebP image (up to 5 MB), inspect the live preview, and click Save Photo. You can replace or remove your photo at any time.',
            'Once saved, your profile picture updates everywhere across both the Staff Portal and LE-SOFT Desktop.',
            'To change your password, enter your Current Password, enter a New Password (minimum 8 characters, different from your current password), and confirm it.',
            'Use the eye icon to verify your typing if needed, then click Change Password. Your new password takes effect immediately on both Portal and Desktop, and other active sessions are signed out for security.'
        ],
        tips: [
            'Never share your password with colleagues. Use at least 8 characters combining letters, numbers, and symbols.'
        ],
        keywords: ['avatar', 'profile picture', 'photo', 'password', 'change password', 'security', 'sessions']
    },
    {
        id: 'activity-history-and-audit-logs',
        number: 16,
        category: 'Account & Security',
        title: 'Viewing Activity History & Audit Logs',
        summary: 'Review your personal Portal & Desktop activity history in Settings, or monitor organization-wide logs if authorized.',
        audience: 'All Staff',
        desktopPath: '/settings',
        desktopLabel: 'Open Activity History',
        portalPath: '/settings/#activity',
        portalLabel: 'Open Activity History',
        steps: [
            'Open Settings and select the My Activity section/tab.',
            'Browse your chronological activity across both the Staff Portal and LE-SOFT Desktop (logins, password updates, profile changes, MAKE orders, payments, approvals, and requisitions).',
            'Filter your history by keyword, module, outcome (Success/Failure), or date range, and use pagination to inspect older entries.',
            'Authorized administrators (Super Admins or users with the View Activity Audit Logs permission) also see the Administrator Activity Dashboard.',
            'In the Administrator Activity Dashboard, filter across all staff by user, module, action, source app (Portal/Desktop), outcome, entity ID, or date range, inspect full event details, and export filtered CSV reports.'
        ],
        tips: [
            'Activity audit logs are immutable and automatically redact passwords, tokens, and session secrets.'
        ],
        keywords: ['activity', 'audit', 'log', 'history', 'export', 'csv', 'compliance', 'tracking']
    },
    {
        id: 'troubleshooting-mobile-and-support',
        number: 17,
        category: 'Administration & Help',
        title: 'Mobile Tips, Troubleshooting & Support',
        summary: 'Use mobile camera capture effectively, resolve common sign-in or permission issues, and know when to contact an administrator.',
        audience: 'All Staff',
        desktopPath: '/settings',
        desktopLabel: 'Open Settings',
        portalPath: '/settings/',
        portalLabel: 'Open Settings',
        steps: [
            'On mobile phones, use the responsive menu (☰) to switch modules and use the built-in camera option when uploading payment proofs or requisition photos.',
            'If a page or button says you do not have permission, contact your Super Admin to review your User Group permissions in LE-SOFT.',
            'If a document preview fails to load, reload the page to refresh your secure preview link and confirm you are still signed in.',
            'If you cannot sign in after changing your password, verify you are using the new password on both Portal and Desktop.',
            'For persistent issues, note the exact time, order/requisition number, and screen name before contacting your administrator.'
        ],
        tips: [
            'Administrators can review live service health and user activity logs in Settings to diagnose operational questions quickly.'
        ],
        keywords: ['mobile', 'camera', 'troubleshooting', 'help', 'support', 'permission', 'error', 'offline']
    }
];
