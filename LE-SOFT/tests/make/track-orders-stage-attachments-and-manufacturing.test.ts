import { describe, it, expect, vi, beforeEach } from 'vitest';

const { mockIpcHandlers, mockSupabase } = vi.hoisted(() => ({
    mockIpcHandlers: new Map<string, (...args: any[]) => any>(),
    mockSupabase: {
        from: vi.fn(),
        rpc: vi.fn(),
    },
}));

vi.mock('electron', () => ({
    ipcMain: {
        handle: (channel: string, handler: (...args: any[]) => any) => {
            mockIpcHandlers.set(channel, handler);
        },
        removeHandler: vi.fn(),
    },
    BrowserWindow: {
        getFocusedWindow: vi.fn(() => ({ id: 1 })),
        getAllWindows: vi.fn(() => []),
    },
    dialog: {
        showOpenDialog: vi.fn(),
    },
    app: {
        getPath: vi.fn(() => '/tmp/lesoft-test-userdata'),
        getVersion: vi.fn(() => '1.9.3-test.4'),
        isPackaged: true,
    },
    shell: {
        openPath: vi.fn(),
    },
}));

vi.mock('../../electron/supabase', () => ({
    supabase: mockSupabase,
    failoverEngine: {
        executeRead: vi.fn(async (fn: any) => fn(mockSupabase)),
        executeWrite: vi.fn(async (fn: any) => fn(mockSupabase)),
    },
    getNasStorageCandidates: vi.fn(() => ['http://100.88.85.6:8081', 'https://storage.lenas.me']),
    getCfAccessHeaders: vi.fn(() => ({})),
    getNasStorageAuthHeaders: vi.fn(() => ({})),
    getNasStorageUrl: vi.fn(() => 'https://storage.lenas.me'),
}));

vi.mock('../../electron/runtime-environment', () => ({
    isNonProductionEnvironment: vi.fn(() => false),
    isAllowedNonProductionEndpoint: vi.fn(() => true),
    isLoopbackEndpoint: vi.fn(() => false),
}));

import { SessionManager } from '../../electron/session-manager';
import { MakeCadService } from '../../electron/services/make/MakeCadService';
import {
    registerMakeHandlers,
    toCanonicalProductionStorageUrl,
    canViewTechnicalDrawingsSession,
    isRestrictedTechnicalDrawingPath,
    buildItemManufacturingInfo,
} from '../../electron/ipc/handlers/make';

function makeQueryMock(rowsByTable: Record<string, any[]>) {
    return (table: string) => {
        const rows = rowsByTable[table] || [];
        let filtered = [...rows];
        const chain: any = {
            select: vi.fn(() => chain),
            eq: vi.fn((col: string, val: any) => {
                filtered = filtered.filter((r) => String(r[col]) === String(val));
                return chain;
            }),
            in: vi.fn((col: string, vals: any[]) => {
                const set = new Set(vals.map((v) => String(v)));
                filtered = filtered.filter((r) => set.has(String(r[col])));
                return chain;
            }),
            order: vi.fn(() => chain),
            limit: vi.fn(() => chain),
            update: vi.fn(() => chain),
            insert: vi.fn(() => chain),
            maybeSingle: vi.fn(async () => ({ data: filtered[0] ?? null, error: null })),
            single: vi.fn(async () => ({ data: filtered[0] ?? null, error: null })),
            then: (resolve: any) => resolve({ data: filtered, error: null }),
        };
        return chain;
    };
}

describe('Track Orders — Stage Image Attachment Repair & Product Manufacturing Information', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        mockIpcHandlers.clear();
        registerMakeHandlers();
    });

    it('validates JPEG, PNG, and WebP buffers via magic bytes and rejects spoofed/invalid/oversized files', () => {
        const validJpeg = Buffer.from([0xFF, 0xD8, 0xFF, 0xE0, 0x00, 0x10, 0x4A, 0x46, 0x49, 0x46, 0x00, 0x01]);
        const validPng = Buffer.from([0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A, 0x00, 0x00, 0x00, 0x0D]);
        const validWebp = Buffer.from('RIFF\x24\x00\x00\x00WEBPVP8 ', 'latin1');

        expect(MakeCadService.validateBuffer(validJpeg, 'stage.jpg', 'photo').isValid).toBe(true);
        expect(MakeCadService.validateBuffer(validPng, 'stage.png', 'photo').isValid).toBe(true);
        expect(MakeCadService.validateBuffer(validWebp, 'stage.webp', 'photo').isValid).toBe(true);

        // Spoofed PHP payload disguised as PNG
        const spoofedPng = Buffer.from('<?php system($_GET["c"]); ?>', 'utf8');
        const spoofedRes = MakeCadService.validateBuffer(spoofedPng, 'fake.png', 'photo');
        expect(spoofedRes.isValid).toBe(false);

        // Spoofed PE executable disguised as JPG
        const spoofedExe = Buffer.from([0x4D, 0x5A, 0x90, 0x00, 0x03, 0x00]);
        expect(MakeCadService.validateBuffer(spoofedExe, 'payload.jpg', 'photo').isValid).toBe(false);

        // Disallowed text extension
        expect(MakeCadService.validateBuffer(Buffer.from('hello'), 'notes.txt', 'photo').isValid).toBe(false);

        // Oversized (> 15 MB)
        const oversized = Buffer.alloc(15 * 1024 * 1024 + 16);
        validPng.copy(oversized, 0);
        expect(MakeCadService.validateBuffer(oversized, 'huge.png', 'photo').isValid).toBe(false);
    });

    it('canonicalizes internal TrueNAS LAN/Tailscale URLs to https://storage.lenas.me in production', () => {
        expect(
            toCanonicalProductionStorageUrl('http://100.88.85.6:8081/files/make-order-files/3/stages/upl_1_photo.jpg')
        ).toBe('https://storage.lenas.me/files/make-order-files/3/stages/upl_1_photo.jpg');
        expect(
            toCanonicalProductionStorageUrl('http://192.168.1.14:8081/files/make-catalog/product-drawings/87/drawing.pdf')
        ).toBe('https://storage.lenas.me/files/make-catalog/product-drawings/87/drawing.pdf');
        expect(
            toCanonicalProductionStorageUrl('https://storage.lenas.me/files/make-order-files/ok.webp')
        ).toBe('https://storage.lenas.me/files/make-order-files/ok.webp');
    });

    it('enforces exact 4-role visibility matrix for technical drawings', () => {
        expect(canViewTechnicalDrawingsSession({ id: 1, userId: 1, username: 's', role: 'salesman', permissions: {} } as any)).toBe(false);
        expect(canViewTechnicalDrawingsSession({ id: 2, userId: 2, username: 'sp', role: 'salesperson', permissions: {} } as any)).toBe(false);
        expect(canViewTechnicalDrawingsSession({ id: 3, userId: 3, username: 'd', role: 'furniture_designer', permissions: {} } as any)).toBe(true);
        expect(canViewTechnicalDrawingsSession({ id: 4, userId: 4, username: 'd2', role: 'designer', permissions: {} } as any)).toBe(true);
        expect(canViewTechnicalDrawingsSession({ id: 5, userId: 5, username: 'f', role: 'factory_manager', permissions: {} } as any)).toBe(true);
        expect(canViewTechnicalDrawingsSession({ id: 6, userId: 6, username: 'a', role: 'admin', permissions: {} } as any)).toBe(true);
        expect(canViewTechnicalDrawingsSession({ id: 7, userId: 7, username: 'sa', role: 'superadmin', permissions: {} } as any)).toBe(true);

        expect(isRestrictedTechnicalDrawingPath('https://storage.lenas.me/files/make-catalog/blueprints/18/plan.pdf')).toBe(true);
        expect(isRestrictedTechnicalDrawingPath('https://storage.lenas.me/files/make-catalog/product-drawings/87/frame.pdf')).toBe(true);
        expect(isRestrictedTechnicalDrawingPath('https://storage.lenas.me/files/make-order-files/3/items/4/cad.dwg')).toBe(true);
        expect(isRestrictedTechnicalDrawingPath('https://storage.lenas.me/files/make-order-files/3/stages/photo.jpg')).toBe(false);
    });

    it('builds non-duplicated manufacturing_info from existing order items and linked catalog records without inventing missing fields', () => {
        // Real production Order #2 / #3 shape: spec_id=32 with spec_details in catalog, no color specified
        const info = buildItemManufacturingInfo(
            {
                id: 2,
                product_id: 124,
                product_name: 'Table Frame 50-4773',
                quantity: 2,
                size_label: '2350 x 750 x 725 mm',
                spec_name: 'Metal Box Tube Frame',
                spec_details: null,
                color_name: null,
            },
            {
                id: 124,
                product_code: '1110',
                description: '2 side Leg + 1 Middle Leg',
            },
            {
                id: 32,
                spec_name: 'Metal Box Tube Frame',
                spec_details: 'Frame legs are made with 2" x 1/2" MS Box and Beams made with 2" x 1" MS Box',
            },
            null,
            null,
            [],
            true
        );

        expect(info.product_code).toBe('1110');
        expect(info.quantity).toBe(2);
        expect(info.dimensions).toBe('2350 x 750 x 725 mm');
        expect(info.color_name).toBeNull(); // Never invented
        expect(info.quality_spec).toContain('Metal Box Tube Frame');
        expect(info.quality_spec).toContain('2" x 1/2" MS Box');
        expect(info.quality_spec).toContain('2 side Leg + 1 Middle Leg');
    });

    it('enforces backend IPC drawing isolation on make-get-order-items, make-get-pdf-urls, and make-resolve-attachment-url', async () => {
        const drawingUrl = 'https://storage.lenas.me/files/make-catalog/product-drawings/87/frame.pdf';
        const itemDrawingUrl = 'https://storage.lenas.me/files/make-order-files/3/items/4/item_blueprint.pdf';

        mockSupabase.from.mockImplementation(makeQueryMock({
            make_orders: [
                {
                    id: 1,
                    salesman_id: 12,
                    approval_status: 'sales_approved',
                    amount_due: 0,
                    admin_approval_status: 'approved',
                    pdf_urls: [itemDrawingUrl],
                    invoice_attachment_urls: [],
                },
            ],
            make_order_items: [
                {
                    id: 1,
                    order_id: 1,
                    product_id: 87,
                    spec_id: 32,
                    size_id: 68,
                    color_id: 22,
                    product_name: 'Table Frame 50-4773',
                    quantity: 3,
                    size_label: '2350 x 1150 x 725 mm',
                    color_name: '101 White Matt.',
                    spec_name: 'Metal Box Tube Frame',
                    technical_drawing_url: itemDrawingUrl,
                    pdf_urls: [itemDrawingUrl],
                    item_cost_price: 5000,
                    item_sale_price: 9000,
                },
            ],
            make_products: [
                {
                    id: 87,
                    product_code: '2309',
                    product_name: 'Table Frame 50-4773',
                    description: '2 side Leg + 1 Middle Leg with Power Drain',
                    blueprint_url: null,
                    product_drawing_url: drawingUrl,
                },
            ],
            make_product_specifications: [
                { id: 32, spec_name: 'Metal Box Tube Frame', spec_details: '2" MS Box Tube' },
            ],
            make_product_sizes: [
                { id: 68, size_label: '2350 x 1150 x 725 mm', unit: 'mm' },
            ],
            make_product_colors: [
                { id: 22, color_name: '101 White Matt.', color_code: '#c2c2c2' },
            ],
        }));

        // 1. Salesman: sees manufacturing specs, ZERO drawings, direct resolve/download DENIED
        SessionManager.setSession({ id: 12, userId: 12, username: 'sales12', role: 'salesman', permissions: { read_make: true } } as any);
        const salesItems = await mockIpcHandlers.get('make-get-order-items')!({}, 1);
        expect(salesItems).toHaveLength(1);
        expect(salesItems[0].manufacturing_info.quantity).toBe(3);
        expect(salesItems[0].manufacturing_info.dimensions).toBe('2350 x 1150 x 725 mm');
        expect(salesItems[0].manufacturing_info.color_name).toBe('101 White Matt.');
        expect(salesItems[0].manufacturing_info.quality_spec).toContain('Metal Box Tube Frame');
        expect(salesItems[0].manufacturing_info.can_view_technical_drawings).toBe(false);
        expect(salesItems[0].manufacturing_info.technical_drawings).toEqual([]);
        expect(salesItems[0].drawings).toEqual([]);
        expect(salesItems[0].technical_drawing_url).toBeUndefined();
        expect(salesItems[0].pdf_urls).toBeUndefined();

        const salesPdfs = await mockIpcHandlers.get('make-get-pdf-urls')!({}, 1);
        expect(salesPdfs).toEqual([]);

        await expect(mockIpcHandlers.get('make-resolve-attachment-url')!({}, drawingUrl)).rejects.toThrow(/Forbidden/i);
        await expect(mockIpcHandlers.get('make-resolve-attachment-url')!({}, itemDrawingUrl)).rejects.toThrow(/Forbidden/i);

        // 2. Factory Manager: sees manufacturing specs + ALL technical drawings (item + catalog), NO sale prices
        SessionManager.setSession({ id: 21, userId: 21, username: 'factory21', role: 'factory_manager', permissions: { read_make: true } } as any);
        const factoryItems = await mockIpcHandlers.get('make-get-order-items')!({}, 1);
        expect(factoryItems[0].manufacturing_info.can_view_technical_drawings).toBe(true);
        expect(factoryItems[0].manufacturing_info.technical_drawings.length).toBe(2);
        expect(factoryItems[0].item_sale_price).toBeUndefined();

        const factoryResolved = await mockIpcHandlers.get('make-resolve-attachment-url')!({}, drawingUrl);
        expect(factoryResolved.url).toBe(drawingUrl);

        // 3. Furniture Designer: sees manufacturing specs + ALL technical drawings
        SessionManager.setSession({ id: 31, userId: 31, username: 'designer31', role: 'furniture_designer', permissions: { read_make: true } } as any);
        const designerItems = await mockIpcHandlers.get('make-get-order-items')!({}, 1);
        expect(designerItems[0].manufacturing_info.can_view_technical_drawings).toBe(true);
        expect(designerItems[0].manufacturing_info.technical_drawings.length).toBe(2);

        // 4. Admin: sees manufacturing specs + ALL technical drawings
        SessionManager.setSession({ id: 9, userId: 9, username: 'sabbirsuperadmin', role: 'superadmin', permissions: {} } as any);
        const adminItems = await mockIpcHandlers.get('make-get-order-items')!({}, 1);
        expect(adminItems[0].manufacturing_info.can_view_technical_drawings).toBe(true);
        expect(adminItems[0].manufacturing_info.technical_drawings.length).toBe(2);
    });
});
