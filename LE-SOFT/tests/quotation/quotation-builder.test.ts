import { beforeEach, describe, expect, it, vi } from 'vitest';
import { SessionManager } from '../../electron/session-manager';
import {
    buildCatalogSpecificationBlock,
    calculateQuotationTotals,
    numberToBDTWords,
} from '../../src/utils/quotationMath';

const fromMock = vi.fn();

vi.mock('electron', () => ({
    app: {
        getPath: vi.fn(() => process.cwd()),
        getAppPath: vi.fn(() => process.cwd()),
        isPackaged: false,
    },
    BrowserWindow: vi.fn(),
    dialog: { showSaveDialog: vi.fn() },
}));

vi.mock('../../electron/supabase', () => {
    const client = {
        from: (...args: any[]) => fromMock(...args),
    };
    return {
        default: client,
        supabase: client,
    };
});

vi.mock('../../electron/field-encryption', () => ({
    encryptObject: vi.fn((x) => x),
    decryptObject: vi.fn((x) => x),
    decryptRows: vi.fn((x) => x),
}));

import { QuotationService } from '../../electron/services/quotation/QuotationService';

describe('Desktop Quotation Builder — Portal Parity & Security', () => {
    beforeEach(() => {
        SessionManager.clearSession();
        vi.clearAllMocks();
    });

    it('calculates percentage/fixed discounts, advance payment caps, and Bangladeshi Lakh/Crore words accurately', () => {
        expect(numberToBDTWords(0)).toBe('Zero Taka Only');
        expect(numberToBDTWords(125500)).toBe('One Lakh Twenty Five Thousand Five Hundred Taka Only');
        expect(numberToBDTWords(10500000.5)).toBe('One Crore Five Lakh Taka and Fifty Paisa Only');

        const pctResult = calculateQuotationTotals({
            items: [
                { quantity: 2, rate: 15000 },
                { quantity: 1, rate: 20000 },
            ],
            fittingCharge: 1500,
            deliveryCharge: 2500,
            discountType: 'percent',
            discountValue: 10,
            advanceType: 'percent',
            advanceValue: 80,
        });
        expect(pctResult.subtotal).toBe(50000);
        expect(pctResult.discountDeducted).toBe(5000);
        expect(pctResult.grandTotal).toBe(49000);
        expect(pctResult.advanceRequired).toBe(39200);
        expect(pctResult.totalInWords).toBe('Forty Nine Thousand Taka Only');

        // Over-100% discount clamps grandTotal to >= 0 and fixed advance caps at grandTotal
        const clamped = calculateQuotationTotals({
            items: [{ quantity: 1, rate: 1000 }],
            discountType: 'fixed',
            discountValue: 5000,
            advanceType: 'fixed',
            advanceValue: 9999,
        });
        expect(clamped.grandTotal).toBe(0);
        expect(clamped.advanceRequired).toBe(0);
    });

    it('builds structured Portal-compatible product specifications from catalog attributes', () => {
        const block = buildCatalogSpecificationBlock({
            sku: 'LE-ED-2301',
            material: 'Melamine Board',
            color: 'Alviano Oak',
            length: 1800,
            width: 800,
            height: 750,
            dimensionUnit: 'mm',
            specDetails: '<b>Executive</b> workstation frame',
        });
        expect(block).toContain('Model No: LE-ED-2301');
        expect(block).toContain('Material: Melamine Board');
        expect(block).toContain('Color: Alviano Oak');
        expect(block).toContain('Dimensions: Length 1800 x Width 800 x Height 750 mm');
        expect(block).toContain('Executive workstation frame');
    });

    it('locks tampered charges/discounts/advance server-side when user lacks edit_quotation_charges permission', async () => {
        const insertedRows: any[] = [];
        fromMock.mockImplementation((table: string) => {
            if (table === 'quotations') {
                return {
                    insert: vi.fn((row: any) => {
                        insertedRows.push(row);
                        return {
                            select: vi.fn().mockReturnValue({
                                single: vi.fn().mockResolvedValue({ data: { id: 101, quote_number: 'Q-2026-001' }, error: null }),
                            }),
                        };
                    }),
                };
            }
            if (table === 'quotation_items') {
                return {
                    insert: vi.fn().mockResolvedValue({ error: null }),
                };
            }
            return { select: vi.fn().mockReturnThis() };
        });

        const salesNoChargePerm: any = {
            id: 12,
            userId: 12,
            username: 'dev_sales',
            fullName: 'Sales User',
            role: 'salesman',
            permissions: { write_quotation: true, edit_quotation_charges: false },
        };

        const res = await QuotationService.createQuotation({
            quoteDate: '2026-12-15',
            customerName: 'Acme Studio',
            fittingCharge: 5000,
            deliveryCharge: 2000,
            discountType: 'fixed',
            discountValue: 9000,
            advanceType: 'percent',
            advanceValue: 10,
            grandTotal: 1,
            items: [{ item_name: 'Desk', quantity: 2, rate: 10000 }],
        }, salesNoChargePerm);

        expect(res.quoteNumber).toBe('Q-2026-001');
        expect(res.grandTotal).toBe(20000);
        expect(insertedRows[0].fitting_charge).toBe(0);
        expect(insertedRows[0].delivery_charge).toBe(0);
        expect(insertedRows[0].discount).toBe(0);
        expect(insertedRows[0].advance_value).toBe(80);
        expect(insertedRows[0].created_by_user_id).toBe(12);
    });

    it('blocks read-only auditors from writing and scopes salespersons strictly to their own quotations', async () => {
        const auditor: any = { id: 25, userId: 25, username: 'dev_auditor', role: 'make_auditor', permissions: { read_make: true } };
        await expect(
            QuotationService.createQuotation({ customerName: 'Test', items: [{ specification: 'X', rate: 100 }] }, auditor)
        ).rejects.toThrow(/Forbidden/i);

        const salesA: any = { id: 12, userId: 12, username: 'salesA', fullName: 'Sales A', role: 'salesman', permissions: {} };
        fromMock.mockImplementation((table: string) => {
            if (table === 'quotations') {
                return {
                    select: vi.fn().mockReturnThis(),
                    eq: vi.fn().mockReturnValue({
                        maybeSingle: vi.fn().mockResolvedValue({
                            data: { id: 50, quote_number: 'Q-2026-050', created_by_user_id: 99, prepared_by: 'Other Sales' },
                            error: null,
                        }),
                        single: vi.fn().mockResolvedValue({
                            data: { id: 50, quote_number: 'Q-2026-050', created_by_user_id: 99, prepared_by: 'Other Sales' },
                            error: null,
                        }),
                    }),
                    order: vi.fn().mockResolvedValue({
                        data: [
                            { id: 50, quote_number: 'Q-2026-050', created_by_user_id: 99, prepared_by: 'Other Sales', customer_name: 'Secret' },
                            { id: 51, quote_number: 'Q-2026-051', created_by_user_id: 12, prepared_by: 'Sales A', customer_name: 'Mine' },
                        ],
                        error: null,
                    }),
                };
            }
            return { select: vi.fn().mockReturnThis() };
        });

        const list = await QuotationService.listQuotations(salesA);
        expect(list.map((r) => r.id)).toEqual([51]);
        await expect(QuotationService.getQuotationById(50, salesA)).rejects.toThrow(/Forbidden/i);
        await expect(QuotationService.updateQuotation({ id: 50, customerName: 'Hijack', items: [] }, salesA)).rejects.toThrow(/Forbidden/i);
    });

    it('searches both MAKE and Showroom catalogs without exposing cost prices and escapes HTML safely in PDF templates', async () => {
        fromMock.mockImplementation((table: string) => {
            if (table === 'make_products') {
                return {
                    select: vi.fn().mockReturnThis(),
                    eq: vi.fn().mockReturnThis(),
                    order: vi.fn().mockReturnThis(),
                    limit: vi.fn().mockResolvedValue({
                        data: [{ id: 1, product_code: 'MK-100', product_name: 'Executive Table', category: 'Tables', sale_price: 28000, cost_price: 15000, is_active: true }],
                        error: null,
                    }),
                };
            }
            if (table === 'products') {
                return {
                    select: vi.fn().mockReturnThis(),
                    order: vi.fn().mockReturnThis(),
                    limit: vi.fn().mockResolvedValue({
                        data: [{ id: 2, name: 'Executive Mesh Chair', sku: 'CHR-10', category: 'Chairs', selling_price: 14500, purchase_price: 7000 }],
                        error: null,
                    }),
                };
            }
            return {
                select: vi.fn().mockReturnThis(),
                in: vi.fn().mockResolvedValue({ data: [], error: null }),
            };
        });

        const staff: any = { id: 12, userId: 12, username: 'salesA', role: 'salesman', permissions: {} };
        const results = await QuotationService.searchCatalogProducts('executive', staff);
        expect(results).toHaveLength(2);
        expect(results[0]).not.toHaveProperty('cost_price');
        expect(results[1]).not.toHaveProperty('purchase_price');
        expect(results[0].rate).toBe(28000);

        const pdfHtml = QuotationService.renderOfficialPdfHtml({
            quote_number: 'Q-2026-009',
            quote_date: '2026-12-15',
            valid_until: '2026-12-20',
            customer_name: '<script>alert(1)</script>Client',
            terms_json: ['100% payment <b>required</b><script>xss()</script>'],
            items: [{ sl_no: 1, item_name: '<img src=x onerror=alert(1)>Desk', specification: 'Model No: LE-1', unit: 'pcs', quantity: 2, rate: 10000 }],
        });
        expect(pdfHtml).not.toContain('<script>');
        expect(pdfHtml).not.toContain('<img src=x onerror');
        expect(pdfHtml).toContain('&lt;script&gt;alert(1)&lt;/script&gt;Client');
        expect(pdfHtml).toContain('Advance Payment Required');
        expect(pdfHtml).toContain('Twenty Thousand Taka Only');
        expect(pdfHtml).toContain('data:image/png;base64,');
    });
});
