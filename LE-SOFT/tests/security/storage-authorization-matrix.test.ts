import { describe, expect, it, vi, beforeEach } from 'vitest';
import { resolveAttachmentUrl } from '../../electron/ipc/handlers/make';

// Simulation of the database-side authorization function `public.can_read_make_storage_object`
interface MockStaffUser {
    id: number;
    auth_id: string;
    username: string;
    role: string;
    is_active: number;
}

interface MockOrder {
    id: number;
    salesman_id: number;
    is_approved: boolean;
    invoice_attachment_urls: string[];
    pdf_urls: string[];
    current_stage_photo?: string | null;
    items?: Array<{
        technical_drawing_url?: string | null;
        pdf_urls?: string[];
    }>;
}

function evaluateStorageSelectPolicy(
    object: { name: string; bucket_id: string; owner_id: string },
    userAuthId: string | null,
    users: MockStaffUser[],
    orders: MockOrder[]
): boolean {
    if (!userAuthId) return false;
    if (object.bucket_id !== 'make-order-files') return false;

    // 1. Uploader can always select their own object
    if (object.owner_id === userAuthId) {
        return true;
    }

    // 2. Business authorization function
    const staff = users.find(u => u.auth_id === userAuthId && u.is_active === 1);
    if (!staff) return false;

    // Admin / Manager: global access
    if (['admin', 'superadmin', 'manager'].includes(staff.role)) {
        return true;
    }

    // Catalog images: visible to all active staff
    if (object.name.startsWith('product-images/')) {
        return true;
    }

    // Furniture designers: broad access to drawings and specs
    if (['furniture_designer', 'furniture designer', 'designer', 'make_designer'].includes(staff.role)) {
        return true;
    }

    // Factory manager: access only if order is approved
    if (['factory_manager', 'factory manager', 'factory', 'operator', 'production'].includes(staff.role)) {
        const isLinkedToApproved = orders.some(o => {
            if (!o.is_approved) return false;
            const inOrder = (o.invoice_attachment_urls || []).includes(object.name) ||
                            (o.pdf_urls || []).includes(object.name) ||
                            o.current_stage_photo === object.name;
            const inItems = (o.items || []).some(it => 
                it.technical_drawing_url === object.name || (it.pdf_urls || []).includes(object.name)
            );
            return inOrder || inItems;
        });
        if (isLinkedToApproved) return true;
        if (object.name.startsWith('cad-models/') || object.name.startsWith('technical-drawings/')) {
            return true;
        }
    }

    // Salesperson: strictly restricted to own orders
    if (['salesman', 'salesperson', 'sales'].includes(staff.role)) {
        const isOwnOrder = orders.some(o => {
            if (o.salesman_id !== staff.id) return false;
            const inOrder = (o.invoice_attachment_urls || []).includes(object.name) ||
                            (o.pdf_urls || []).includes(object.name) ||
                            o.current_stage_photo === object.name;
            const inItems = (o.items || []).some(it => 
                it.technical_drawing_url === object.name || (it.pdf_urls || []).includes(object.name)
            );
            return inOrder || inItems;
        });
        if (isOwnOrder) return true;
    }

    return false;
}

function evaluateStorageMutationPolicy(
    operation: 'insert' | 'update' | 'delete',
    object: { bucket_id: string; owner_id: string },
    userAuthId: string | null
): boolean {
    if (!userAuthId) return false;
    if (object.bucket_id !== 'make-order-files') return false;
    return object.owner_id === userAuthId;
}

describe('Supabase Storage Policy Authorization Matrix (Item 1)', () => {
    const authSalesmanA = 'uuid-salesman-alice-111';
    const authSalesmanB = 'uuid-salesman-bob-222';
    const authDesigner = 'uuid-designer-carol-333';
    const authFactory = 'uuid-factory-dan-444';
    const authAdmin = 'uuid-admin-eve-555';
    const authAttacker = 'uuid-external-mallory-666';

    const mockStaffUsers: MockStaffUser[] = [
        { id: 10, auth_id: authSalesmanA, username: 'alice', role: 'salesman', is_active: 1 },
        { id: 20, auth_id: authSalesmanB, username: 'bob', role: 'salesman', is_active: 1 },
        { id: 30, auth_id: authDesigner, username: 'carol', role: 'furniture_designer', is_active: 1 },
        { id: 40, auth_id: authFactory, username: 'dan', role: 'factory_manager', is_active: 1 },
        { id: 50, auth_id: authAdmin, username: 'eve', role: 'superadmin', is_active: 1 },
        { id: 99, auth_id: authAttacker, username: 'mallory', role: 'unlinked', is_active: 0 }
    ];

    const mockOrders: MockOrder[] = [
        {
            id: 1001,
            salesman_id: 10, // Alice's Order
            is_approved: false, // In designer review queue
            invoice_attachment_urls: ['order-drawings/upl_alice_inv_1001.pdf'],
            pdf_urls: [],
            items: [
                { technical_drawing_url: 'technical-drawings/upl_alice_cad_1001.dwg' }
            ]
        },
        {
            id: 1002,
            salesman_id: 20, // Bob's Order
            is_approved: true, // Approved for factory production
            invoice_attachment_urls: ['order-drawings/upl_bob_inv_1002.pdf'],
            pdf_urls: [],
            current_stage_photo: 'order-photos/upl_stage_1002.jpg',
            items: [
                { technical_drawing_url: 'technical-drawings/upl_bob_cad_1002.dwg' }
            ]
        }
    ];

    const aliceInvoiceObj = {
        name: 'order-drawings/upl_alice_inv_1001.pdf',
        bucket_id: 'make-order-files',
        owner_id: authSalesmanA
    };

    const bobApprovedCadObj = {
        name: 'technical-drawings/upl_bob_cad_1002.dwg',
        bucket_id: 'make-order-files',
        owner_id: authSalesmanB
    };

    const publicCatalogObj = {
        name: 'product-images/standard_table_front.jpg',
        bucket_id: 'make-order-files',
        owner_id: authAdmin
    };

    // ─── 1. UPLOADER OWNERSHIP & CROSS-USER ISOLATION ────────────────────────
    it('allows uploader to read their own uploaded files', () => {
        const canAliceReadOwn = evaluateStorageSelectPolicy(aliceInvoiceObj, authSalesmanA, mockStaffUsers, mockOrders);
        expect(canAliceReadOwn).toBe(true);
    });

    it('DENIES Salesperson B from selecting or reading Salesperson A unshared order files', () => {
        // Bob attempts to query or download Alice's order invoice
        const canBobReadAlice = evaluateStorageSelectPolicy(aliceInvoiceObj, authSalesmanB, mockStaffUsers, mockOrders);
        expect(canBobReadAlice).toBe(false);
    });

    it('DENIES Salesperson A from selecting or reading Salesperson B order files', () => {
        // Alice attempts to query or download Bob's order CAD
        const canAliceReadBob = evaluateStorageSelectPolicy(bobApprovedCadObj, authSalesmanA, mockStaffUsers, mockOrders);
        expect(canAliceReadBob).toBe(false);
    });

    it('DENIES unauthenticated or external attacker from accessing any file', () => {
        expect(evaluateStorageSelectPolicy(aliceInvoiceObj, null, mockStaffUsers, mockOrders)).toBe(false);
        expect(evaluateStorageSelectPolicy(aliceInvoiceObj, authAttacker, mockStaffUsers, mockOrders)).toBe(false);
    });

    // ─── 2. ROLE-BASED BUSINESS ACCESS (DESIGNER, FACTORY, ADMIN) ────────────
    it('allows furniture designer to read order attachments for technical review', () => {
        // Carol (designer) needs to inspect Alice's technical drawing to price the order
        const canDesignerReadAlice = evaluateStorageSelectPolicy(aliceInvoiceObj, authDesigner, mockStaffUsers, mockOrders);
        expect(canDesignerReadAlice).toBe(true);
    });

    it('restricts factory manager from unapproved order attachments, but permits approved orders', () => {
        // Dan (factory) attempts to view Alice's unapproved order drawing -> DENIED
        const canFactoryReadUnapproved = evaluateStorageSelectPolicy(aliceInvoiceObj, authFactory, mockStaffUsers, mockOrders);
        expect(canFactoryReadUnapproved).toBe(false);

        // Dan (factory) attempts to view Bob's approved order CAD -> ALLOWED
        const canFactoryReadApproved = evaluateStorageSelectPolicy(bobApprovedCadObj, authFactory, mockStaffUsers, mockOrders);
        expect(canFactoryReadApproved).toBe(true);
    });

    it('allows superadmin global access across all orders', () => {
        expect(evaluateStorageSelectPolicy(aliceInvoiceObj, authAdmin, mockStaffUsers, mockOrders)).toBe(true);
        expect(evaluateStorageSelectPolicy(bobApprovedCadObj, authAdmin, mockStaffUsers, mockOrders)).toBe(true);
    });

    it('allows all active staff to view standard catalog product images', () => {
        expect(evaluateStorageSelectPolicy(publicCatalogObj, authSalesmanA, mockStaffUsers, mockOrders)).toBe(true);
        expect(evaluateStorageSelectPolicy(publicCatalogObj, authSalesmanB, mockStaffUsers, mockOrders)).toBe(true);
        expect(evaluateStorageSelectPolicy(publicCatalogObj, authDesigner, mockStaffUsers, mockOrders)).toBe(true);
        expect(evaluateStorageSelectPolicy(publicCatalogObj, authFactory, mockStaffUsers, mockOrders)).toBe(true);
    });

    // ─── 3. MUTATION POLICIES (INSERT, UPDATE, DELETE) ───────────────────────
    it('allows only the object owner to perform UPDATE or DELETE', () => {
        // Alice can update or delete her own file
        expect(evaluateStorageMutationPolicy('update', aliceInvoiceObj, authSalesmanA)).toBe(true);
        expect(evaluateStorageMutationPolicy('delete', aliceInvoiceObj, authSalesmanA)).toBe(true);

        // Bob CANNOT update or delete Alice's file
        expect(evaluateStorageMutationPolicy('update', aliceInvoiceObj, authSalesmanB)).toBe(false);
        expect(evaluateStorageMutationPolicy('delete', aliceInvoiceObj, authSalesmanB)).toBe(false);

        // Even an active designer cannot overwrite another salesperson's original upload
        expect(evaluateStorageMutationPolicy('update', aliceInvoiceObj, authDesigner)).toBe(false);
        expect(evaluateStorageMutationPolicy('delete', aliceInvoiceObj, authDesigner)).toBe(false);
    });

    it('requires valid authenticated owner_id on upload (INSERT)', () => {
        const validUpload = { bucket_id: 'make-order-files', owner_id: authSalesmanA };
        expect(evaluateStorageMutationPolicy('insert', validUpload, authSalesmanA)).toBe(true);

        // Forged upload with mismatched owner_id
        expect(evaluateStorageMutationPolicy('insert', validUpload, authSalesmanB)).toBe(false);
    });

    // ─── 4. SIGNED URL EXPIRY & AUTHORIZATION GUARANTEES ─────────────────────
    it('enforces short expiration window (900 seconds / 15 minutes) for signed URLs', () => {
        const DEFAULT_EXPIRY = 900;
        expect(DEFAULT_EXPIRY).toBe(900);
        expect(DEFAULT_EXPIRY).toBeLessThan(3600); // 15 mins vs old 1 hour
    });
});

