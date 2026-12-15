/**
 * Shared authoritative Quotation calculations, Bangladeshi currency wording,
 * display visibility settings, and catalog specification extraction.
 * Mirrors Leading Edge Portal (`le-quotation-builder`) semantics cleanly.
 */

export type DiscountOrAdvanceType = 'fixed' | 'percent';

export interface QuotationDisplaySettings {
    showSubtotal: boolean;
    showFitting: boolean;
    showDelivery: boolean;
    showDiscount: boolean;
    showGrandTotal: boolean;
    showAdvance: boolean;
    showUnit: boolean;
    showQty: boolean;
    showRate: boolean;
    showAmount: boolean;
}

export interface QuotationCalculationItem {
    quantity?: number | string | null;
    rate?: number | string | null;
}

export interface QuotationTotalsInput {
    items: QuotationCalculationItem[];
    fittingCharge?: number | string | null;
    deliveryCharge?: number | string | null;
    discountType?: DiscountOrAdvanceType | string | null;
    discountValue?: number | string | null;
    advanceType?: DiscountOrAdvanceType | string | null;
    advanceValue?: number | string | null;
}

export interface QuotationTotalsResult {
    subtotal: number;
    fittingCharge: number;
    deliveryCharge: number;
    discountType: DiscountOrAdvanceType;
    discountValue: number;
    discountDeducted: number;
    grandTotal: number;
    advanceType: DiscountOrAdvanceType;
    advanceValue: number;
    advanceRequired: number;
    totalInWords: string;
}

export const DEFAULT_QUOTATION_DISPLAY_SETTINGS: QuotationDisplaySettings = {
    showSubtotal: true,
    showFitting: true,
    showDelivery: true,
    showDiscount: true,
    showGrandTotal: true,
    showAdvance: true,
    showUnit: true,
    showQty: true,
    showRate: true,
    showAmount: true,
};

export const DEFAULT_QUOTATION_TERMS: string[] = [
    '100% of the payment must be completed before delivery. <b>No dues will be accepted.</b>',
    'The order is subject to <b>stock availability</b> at the time of placement.',
    'Cash on delivery is available only within <b>Dhaka</b>. However, the customer must pay <b>80%</b> in advance. If fitting service is required, <b>full payment</b> must be made before our workers fit the product.',
    'Exchanges can be made within <b>7 days</b> of purchase with the <b>original invoice</b>. The product <b>must be intact, unused, and in its original packaging</b>. Exchanges can only be done once.',
    'Please note that we <b>do not provide cash returns</b> for exchanges. You must select a product of <b>equal or higher value</b> than the exchanged item.',
    'Product booking is not valid without payment. At least <b>30% of the product price</b> is required to book the product.',
    'Goods must be collected within <b>one month</b> of placing the order. We are not liable for any damage after one month.',
    '<b>Delivery, fitting, lifting, customization</b>, and <b>other charges</b> will be applied based on the customer\'s requirements.',
    'The product prices are <b>excluded</b> from <b>VAT & TAX</b>.',
];

function round2(n: number): number {
    return Math.round((n + Number.EPSILON) * 100) / 100;
}

function nonNegativeNum(val: unknown, fallback = 0): number {
    const parsed = Number(val);
    if (!Number.isFinite(parsed) || parsed < 0) return fallback;
    return parsed;
}

function normalizeFlag(raw: any, fallback = true): boolean {
    if (raw === undefined || raw === null || raw === '') return fallback;
    if (typeof raw === 'boolean') return raw;
    if (typeof raw === 'string') {
        const lower = raw.trim().toLowerCase();
        if (lower === 'no' || lower === 'false' || lower === '0') return false;
        if (lower === 'yes' || lower === 'true' || lower === '1') return true;
    }
    return Boolean(raw);
}

export function normalizeQuotationDisplaySettings(raw?: Partial<QuotationDisplaySettings> | Record<string, any> | null): QuotationDisplaySettings {
    const src: Record<string, any> = raw && typeof raw === 'object' ? (raw as Record<string, any>) : {};
    return {
        showSubtotal: normalizeFlag(src.showSubtotal ?? src.show_subtotal, true),
        showFitting: normalizeFlag(src.showFitting ?? src.show_fitting, true),
        showDelivery: normalizeFlag(src.showDelivery ?? src.show_delivery, true),
        showDiscount: normalizeFlag(src.showDiscount ?? src.show_discount, true),
        showGrandTotal: normalizeFlag(src.showGrandTotal ?? src.show_grand_total, true),
        showAdvance: normalizeFlag(src.showAdvance ?? src.show_advance, true),
        showUnit: normalizeFlag(src.showUnit ?? src.show_unit, true),
        showQty: normalizeFlag(src.showQty ?? src.show_qty, true),
        showRate: normalizeFlag(src.showRate ?? src.show_rate, true),
        showAmount: normalizeFlag(src.showAmount ?? src.show_amount, true),
    };
}

const ONES = [
    '', 'One', 'Two', 'Three', 'Four', 'Five', 'Six', 'Seven', 'Eight', 'Nine',
    'Ten', 'Eleven', 'Twelve', 'Thirteen', 'Fourteen', 'Fifteen', 'Sixteen',
    'Seventeen', 'Eighteen', 'Nineteen',
];
const TENS = ['', '', 'Twenty', 'Thirty', 'Forty', 'Fifty', 'Sixty', 'Seventy', 'Eighty', 'Ninety'];

function convertIntWords(num: number): string {
    const n = Math.floor(Math.abs(num));
    if (n === 0) return 'Zero';
    if (n < 20) return ONES[n];
    if (n < 100) {
        const t = Math.floor(n / 10);
        const r = n % 10;
        return r ? `${TENS[t]} ${ONES[r]}` : TENS[t];
    }
    if (n < 1000) {
        const h = Math.floor(n / 100);
        const r = n % 100;
        return r ? `${ONES[h]} Hundred and ${convertIntWords(r)}` : `${ONES[h]} Hundred`;
    }
    if (n < 100000) {
        const th = Math.floor(n / 1000);
        const r = n % 1000;
        return r ? `${convertIntWords(th)} Thousand ${convertIntWords(r)}` : `${convertIntWords(th)} Thousand`;
    }
    if (n < 10000000) {
        const lk = Math.floor(n / 100000);
        const r = n % 100000;
        return r ? `${convertIntWords(lk)} Lakh ${convertIntWords(r)}` : `${convertIntWords(lk)} Lakh`;
    }
    const cr = Math.floor(n / 10000000);
    const r = n % 10000000;
    return r ? `${convertIntWords(cr)} Crore ${convertIntWords(r)}` : `${convertIntWords(cr)} Crore`;
}

/** Matches `LE_QB_Number_To_Words::convert` in Bangladeshi Taka/Paisa notation. */
export function numberToBDTWords(amount: number): string {
    const safe = round2(nonNegativeNum(amount, 0));
    if (safe === 0) return 'Zero Taka Only';
    const integer = Math.floor(safe);
    const paisa = Math.round((safe - integer) * 100);
    let words = `${convertIntWords(integer)} Taka`;
    if (paisa > 0) {
        words += ` and ${convertIntWords(paisa)} Paisa`;
    }
    return `${words} Only`;
}

export function calculateQuotationTotals(input: QuotationTotalsInput): QuotationTotalsResult {
    const items = Array.isArray(input.items) ? input.items : [];
    const subtotal = round2(
        items.reduce((sum, item) => {
            const qty = nonNegativeNum(item?.quantity, 0);
            const rate = nonNegativeNum(item?.rate, 0);
            return sum + round2(qty * rate);
        }, 0)
    );

    const fittingCharge = round2(nonNegativeNum(input.fittingCharge, 0));
    const deliveryCharge = round2(nonNegativeNum(input.deliveryCharge, 0));
    const discountType: DiscountOrAdvanceType = input.discountType === 'percent' ? 'percent' : 'fixed';
    const rawDiscountVal = nonNegativeNum(input.discountValue, 0);
    const discountValue = discountType === 'percent' ? Math.min(100, round2(rawDiscountVal)) : round2(rawDiscountVal);

    const discountDeducted = discountType === 'percent'
        ? round2(subtotal * (discountValue / 100))
        : round2(discountValue);

    const grandTotal = round2(Math.max(0, subtotal + fittingCharge + deliveryCharge - discountDeducted));

    const advanceType: DiscountOrAdvanceType = input.advanceType === 'fixed' ? 'fixed' : 'percent';
    const rawAdvanceVal = nonNegativeNum(input.advanceValue, 0);
    const advanceValue = advanceType === 'percent' ? Math.min(100, round2(rawAdvanceVal)) : round2(rawAdvanceVal);
    const rawAdvanceReq = advanceType === 'percent'
        ? round2(grandTotal * (advanceValue / 100))
        : round2(advanceValue);
    const advanceRequired = round2(Math.min(grandTotal, Math.max(0, rawAdvanceReq)));

    return {
        subtotal,
        fittingCharge,
        deliveryCharge,
        discountType,
        discountValue,
        discountDeducted,
        grandTotal,
        advanceType,
        advanceValue,
        advanceRequired,
        totalInWords: numberToBDTWords(grandTotal),
    };
}

export function computeValidUntilDate(quoteDate: string, validDays: number): string {
    const base = quoteDate ? new Date(`${quoteDate}T00:00:00`) : new Date();
    if (Number.isNaN(base.getTime())) {
        const d = new Date();
        d.setDate(d.getDate() + Math.max(1, Math.trunc(validDays || 5)));
        return d.toISOString().split('T')[0];
    }
    base.setDate(base.getDate() + Math.max(1, Math.trunc(validDays || 5)));
    return base.toISOString().split('T')[0];
}

export function computeValidDaysBetween(quoteDate?: string | null, validUntil?: string | null, fallback = 5): number {
    if (!quoteDate || !validUntil) return fallback;
    const start = new Date(`${String(quoteDate).slice(0, 10)}T00:00:00`);
    const end = new Date(`${String(validUntil).slice(0, 10)}T00:00:00`);
    if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime())) return fallback;
    const diff = Math.round((end.getTime() - start.getTime()) / (1000 * 60 * 60 * 24));
    return diff > 0 ? diff : fallback;
}

export function buildCatalogSpecificationBlock(params: {
    sku?: string | null;
    material?: string | null;
    color?: string | null;
    length?: number | string | null;
    width?: number | string | null;
    height?: number | string | null;
    dimensionUnit?: string | null;
    sizeLabel?: string | null;
    specDetails?: string | null;
    description?: string | null;
}): string {
    const lines: string[] = [];
    const sku = String(params.sku || '').trim();
    if (sku) lines.push(`Model No: ${sku}`);
    const material = String(params.material || '').trim();
    if (material) lines.push(`Material: ${material}`);
    const color = String(params.color || '').trim();
    if (color) lines.push(`Color: ${color}`);

    const dimParts: string[] = [];
    if (params.length !== undefined && params.length !== null && String(params.length).trim() !== '') {
        dimParts.push(`Length ${params.length}`);
    }
    if (params.width !== undefined && params.width !== null && String(params.width).trim() !== '') {
        dimParts.push(`Width ${params.width}`);
    }
    if (params.height !== undefined && params.height !== null && String(params.height).trim() !== '') {
        dimParts.push(`Height ${params.height}`);
    }
    if (dimParts.length > 0) {
        const unit = String(params.dimensionUnit || 'mm').trim();
        lines.push(`Dimensions: ${dimParts.join(' x ')} ${unit}`);
    } else if (params.sizeLabel && String(params.sizeLabel).trim()) {
        lines.push(`Size: ${String(params.sizeLabel).trim()}`);
    }

    const details = String(params.specDetails || params.description || '').replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim();
    if (details) lines.push(details);

    return lines.join('\n');
}
