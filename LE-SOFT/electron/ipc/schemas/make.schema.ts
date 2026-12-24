/**
 * make.schema.ts
 * ─────────────────────────────────────────────────────────────────────────────
 * Strict Zod Validation Schemas for MAKE Module IPC Payloads.
 */

import { z } from 'zod';

export const MakeOrderItemInputSchema = z.object({
    requestion_item_id: z.union([z.number().int().positive(), z.string()]).nullable().optional(),
    product_id: z.union([z.number().int().positive(), z.string()]).nullable().optional(),
    product_name: z.string().min(1, 'Product item name is required').max(255),
    spec_id: z.union([z.number().int().positive(), z.string()]).nullable().optional(),
    spec_name: z.string().max(255).nullable().optional(),
    spec_details: z.string().nullable().optional(),
    size_id: z.union([z.number().int().positive(), z.string()]).nullable().optional(),
    dimensions_text: z.string().nullable().optional(),
    color_id: z.union([z.number().int().positive(), z.string()]).nullable().optional(),
    color_name: z.string().max(100).nullable().optional(),
    quantity: z.number().positive('Quantity must be greater than zero').default(1),
    item_cost_price: z.union([z.number().nonnegative(), z.string(), z.null()]).optional(),
    item_sale_price: z.union([z.number().nonnegative(), z.string(), z.null()]).optional(),
    discount_type: z.enum(['percent', 'amount']).nullable().optional(),
    discount_value: z.union([z.number().nonnegative(), z.string(), z.null()]).optional(),
    discount_amount: z.union([z.number().nonnegative(), z.string(), z.null()]).optional(),
    final_item_price: z.union([z.number().nonnegative(), z.string(), z.null()]).optional(),
    max_discount_type: z.enum(['percent', 'amount']).nullable().optional(),
    max_discount_value: z.union([z.number().nonnegative(), z.string(), z.null()]).optional(),
    is_customized: z.boolean().default(false),
    custom_dimensions: z.string().nullable().optional(),
    designer_notes: z.string().nullable().optional()
}).refine(item => {
    const hasProduct = Boolean(item.product_id) || Boolean(item.max_discount_type) || (item.max_discount_value !== undefined && item.max_discount_value !== null);
    const discountVal = Number(item.discount_value || 0);
    const discountAmt = Number(item.discount_amount || 0);
    if (!hasProduct && (discountVal > 0 || discountAmt > 0)) {
        return false;
    }
    return true;
}, {
    message: 'Discounts are not permitted on custom or non-catalog items',
    path: ['discount_value']
});

export const CreateMakeOrderSchema = z.object({
    furniture_name: z.string().min(1, 'Order furniture title is required').max(255),
    description: z.string().optional(),
    priority: z.enum(['Low', 'Normal', 'High', 'Urgent']).default('Normal'),
    delivery_date: z.string().nullable().optional(),
    target_delivery_date: z.string().nullable().optional(),
    requested_delivery_date: z.string().nullable().optional(),
    salesman_id: z.number().int().positive().nullable().optional(),
    customer_id: z.union([z.string(), z.number()]).nullable().optional(),
    customer_name: z.string().min(1, 'Customer name is required').max(255),
    customer_phone: z.string().max(50).nullable().optional().refine(val => {
        if (!val || val.trim() === '') return true;
        const cleaned = val.trim();
        // Reject dummy placeholders
        const dummyPatterns = [/^(0)\1+$/, /^n\/?a$/i, /^unknown$/i, /^none$/i, /^test$/i];
        if (dummyPatterns.some(p => p.test(cleaned))) return false;
        // Must contain valid phone characters with at least 6 digits
        const digits = cleaned.replace(/\D/g, '');
        return digits.length >= 6 && /^[\d\s+\-()./]+$/.test(cleaned);
    }, { message: 'Invalid customer phone number format. Provide a valid phone number or leave empty.' }),
    customer_email: z.string().max(100).nullable().optional(),
    shipping_address: z.string().nullable().optional(),
    delivery_address: z.string().nullable().optional(),
    location_landmark: z.string().nullable().optional(),
    receiver_name: z.string().max(255).nullable().optional(),
    receiver_phone: z.string().max(50).nullable().optional(),
    special_instructions: z.string().nullable().optional(),
    cost_price: z.union([z.number().nonnegative(), z.string(), z.null()]).optional(),
    sale_price: z.union([z.number().nonnegative(), z.string(), z.null()]).optional(),
    discount_type: z.enum(['percent', 'amount']).nullable().optional(),
    discount_value: z.union([z.number().nonnegative(), z.string(), z.null()]).optional(),
    discount_amount: z.union([z.number().nonnegative(), z.string(), z.null()]).optional(),
    final_price: z.union([z.number().nonnegative(), z.string(), z.null()]).optional(),
    money_received: z.union([z.number().nonnegative(), z.string(), z.null()]).optional(),
    moneyReceived: z.union([z.number().nonnegative(), z.string(), z.null()]).optional(),
    initial_payment_method: z.string().max(40).nullable().optional(),
    initial_payment_reference: z.string().max(100).nullable().optional(),
    initial_payment_notes: z.string().max(1000).nullable().optional(),
    initial_payment_attachment_url: z.string().max(2048).nullable().optional().refine(
        val => !val || !/^\s*(data:|javascript:|vbscript:|file:)/i.test(val),
        { message: 'Invalid payment attachment URL scheme' }
    ),
    initial_payment_attachment_name: z.string().max(255).nullable().optional(),
    amount_due: z.union([z.number(), z.string(), z.null()]).optional(),
    payment_status: z.string().optional(),
    production_hold: z.boolean().optional(),
    hold_reason: z.string().nullable().optional(),
    admin_approval_status: z.string().optional(),
    reference_bill_no: z.string().nullable().optional(),
    order_number: z.string().trim().min(3).max(80).nullable().optional(),
    idempotency_key: z.string().trim().min(4).max(128).nullable().optional(),
    outbox_operation_id: z.string().trim().min(4).max(128).nullable().optional(),
    invoice_attachments: z.array(z.string()).optional(),
    invoice_attachment_urls: z.array(z.string()).optional(),
    items: z.array(MakeOrderItemInputSchema).min(1, 'At least one product item must be included in the order.')
});

export const ApproveMakeOrderSchema = z.object({
    orderId: z.union([z.string().min(1), z.number()]),
    approvedBy: z.string().optional(),
    notes: z.string().optional(),
    expected_updated_at: z.string().nullable().optional(),
    expectedUpdatedAt: z.string().nullable().optional(),
    expected_version: z.number().int().positive().nullable().optional(),
    expectedVersion: z.number().int().positive().nullable().optional(),
    override: z.object({
        overrideReason: z.string().min(1, 'Override reason is required'),
        authorizedBy: z.string().min(1, 'Authorized manager name is required').optional(),
        timestamp: z.string().optional(),
        verifiedCost: z.union([z.number().positive(), z.string()]).optional(),
        authorizedCostSnapshot: z.union([z.number().positive(), z.string()]).optional(),
        costSnapshot: z.union([z.number().positive(), z.string()]).optional()
    }).nullable().optional()
});

export const DesignerSaveSpecsAndPricingSchema = z.object({
    orderId: z.union([z.string().min(1), z.number()]),
    costPrice: z.union([z.number().nonnegative(), z.string()]).optional(),
    salePrice: z.union([z.number().nonnegative(), z.string(), z.null()]).optional(),
    expected_updated_at: z.string().nullable().optional(),
    expectedUpdatedAt: z.string().nullable().optional(),
    expected_version: z.number().int().positive().nullable().optional(),
    expectedVersion: z.number().int().positive().nullable().optional(),
    items: z.array(z.object({
        id: z.union([z.number().int().positive(), z.string()]).optional(),
        quantity: z.number().positive(),
        item_cost_price: z.union([z.number().nonnegative(), z.string()]).optional(),
        item_sale_price: z.union([z.number().nonnegative(), z.string(), z.null()]).optional(),
        // Existing/legacy order rows may legitimately have no catalog attribute.
        // Track Orders sends those database nulls back when saving designer pricing.
        spec_name: z.string().nullable().optional(),
        size_label: z.string().nullable().optional(),
        color_name: z.string().nullable().optional(),
        salesperson_note: z.string().nullable().optional(),
        designer_notes: z.string().nullable().optional(),
        technical_drawing_url: z.string().nullable().optional()
    })).optional(),
    modificationReason: z.string().optional()
});

export const UpdateProductionStageSchema = z.object({
    orderId: z.union([z.string().min(1), z.number()]),
    stage: z.string().min(1, 'Production stage cannot be empty'),
    note: z.string().optional(),
    photoPath: z.string().optional(),
    photoBase64: z.string().optional(),
    photoUrl: z.string().nullable().optional(),
    photoUrls: z.array(z.string().min(1)).max(8).optional(),
    expected_updated_at: z.string().nullable().optional(),
    expectedUpdatedAt: z.string().nullable().optional(),
    expected_version: z.number().int().positive().nullable().optional(),
    expectedVersion: z.number().int().positive().nullable().optional()
});

export const AlterMakeOrderItemSchema = z.object({
    id: z.union([z.number().int().positive(), z.string()]).optional(),
    itemId: z.union([z.number().int().positive(), z.string()]).optional(),
    product_id: z.union([z.number().int().positive(), z.string(), z.null()]).optional(),
    productId: z.union([z.number().int().positive(), z.string(), z.null()]).optional(),
    product_name: z.string().optional(),
    productName: z.string().optional(),
    spec_id: z.union([z.number().int().positive(), z.string(), z.null()]).optional(),
    specId: z.union([z.number().int().positive(), z.string(), z.null()]).optional(),
    spec_name: z.string().nullable().optional(),
    specName: z.string().nullable().optional(),
    size_id: z.union([z.number().int().positive(), z.string(), z.null()]).optional(),
    sizeId: z.union([z.number().int().positive(), z.string(), z.null()]).optional(),
    size_label: z.string().nullable().optional(),
    sizeLabel: z.string().nullable().optional(),
    color_id: z.union([z.number().int().positive(), z.string(), z.null()]).optional(),
    colorId: z.union([z.number().int().positive(), z.string(), z.null()]).optional(),
    color_name: z.string().nullable().optional(),
    colorName: z.string().nullable().optional(),
    quantity: z.number().int().positive().optional(),
    item_cost_price: z.union([z.number().nonnegative(), z.string(), z.null()]).optional(),
    item_sale_price: z.union([z.number().nonnegative(), z.string(), z.null()]).optional(),
    salesperson_note: z.string().nullable().optional(),
    custom_dimensions: z.string().nullable().optional(),
    is_customized: z.boolean().optional()
});

export const AlterMakeOrderSchema = z.object({
    orderId: z.union([z.string().min(1), z.number()]),
    changes: z.record(z.string(), z.any()).optional().default({}),
    itemChanges: z.array(AlterMakeOrderItemSchema).optional(),
    items: z.array(AlterMakeOrderItemSchema).optional(),
    reason: z.string().optional(),
    alteredBy: z.string().optional(),
    expected_updated_at: z.string().nullable().optional(),
    expectedUpdatedAt: z.string().nullable().optional(),
    expected_version: z.number().int().positive().nullable().optional(),
    expectedVersion: z.number().int().positive().nullable().optional()
});

export const DeleteMakeOrderSchema = z.object({
    orderId: z.union([z.string().min(1), z.number()]),
    reason: z.string().optional()
});

export const CancelMakeOrderSchema = z.object({
    orderId: z.union([z.string().min(1), z.number()]),
    reason: z.string().trim().min(3, 'A cancellation reason (at least 3 characters) is required').max(1000),
    idempotencyKey: z.string().uuid().optional(),
    expected_updated_at: z.string().nullable().optional(),
    expectedUpdatedAt: z.string().nullable().optional(),
    expected_version: z.number().int().positive().nullable().optional(),
    expectedVersion: z.number().int().positive().nullable().optional()
});

export const CatalogProductSchema = z.object({
    id: z.union([z.number().int().positive(), z.string()]).optional(),
    product_code: z.string().min(1).max(50),
    product_name: z.string().min(1).max(255),
    description: z.string().nullable().optional(),
    category_id: z.union([z.number().int().positive(), z.string(), z.null()]).optional(),
    category: z.string().nullable().optional(),
    category_ids: z.array(z.union([z.number(), z.string()])).optional(),
    categoryIds: z.array(z.union([z.number(), z.string()])).optional(),
    main_image: z.string().nullable().optional(),
    is_active: z.boolean().default(true),
    cost_price: z.union([z.number().nonnegative(), z.string(), z.null()]).optional(),
    sale_price: z.union([z.number().nonnegative(), z.string(), z.null()]).optional(),
    max_discount_type: z.enum(['percent', 'amount']).nullable().optional(),
    max_discount_value: z.union([z.number().nonnegative(), z.string(), z.null()]).optional(),
    size_id: z.union([z.number().int().positive(), z.string(), z.null()]).optional(),
    sizeId: z.union([z.number().int().positive(), z.string(), z.null()]).optional(),
    blueprint_url: z.string().nullable().optional(),
    blueprintUrl: z.string().nullable().optional(),
    product_drawing_url: z.string().nullable().optional(),
    productDrawingUrl: z.string().nullable().optional(),
    specIds: z.array(z.union([z.number(), z.string()])).optional(),
    sizeIds: z.array(z.union([z.number(), z.string()])).optional(),
    colorIds: z.array(z.union([z.number(), z.string()])).optional()
});

export const CatalogSpecSchema = z.object({
    id: z.union([z.number().int().positive(), z.string()]).optional(),
    product_id: z.union([z.number().int().positive(), z.string()]).nullable().optional(),
    spec_code: z.string().max(50).nullable().optional(),
    spec_name: z.string().min(1).max(255),
    spec_details: z.string().nullable().optional(),
    image_url: z.string().nullable().optional(),
    is_active: z.boolean().default(true)
});

export const CatalogSizeSchema = z.object({
    id: z.union([z.number().int().positive(), z.string()]).optional(),
    product_id: z.union([z.number().int().positive(), z.string()]).nullable().optional(),
    spec_id: z.union([z.number().int().positive(), z.string()]).nullable().optional(),
    size_label: z.string().nullable().optional(),
    length: z.union([z.number(), z.string(), z.null()]).optional(),
    width: z.union([z.number(), z.string(), z.null()]).optional(),
    height: z.union([z.number(), z.string(), z.null()]).optional(),
    diameter: z.union([z.number(), z.string(), z.null()]).optional(),
    unit: z.string().default('mm'),
    is_active: z.boolean().default(true)
});

export const CatalogColorSchema = z.object({
    id: z.union([z.number().int().positive(), z.string()]).optional(),
    product_id: z.union([z.number().int().positive(), z.string()]).nullable().optional(),
    spec_id: z.union([z.number().int().positive(), z.string()]).nullable().optional(),
    color_name: z.string().min(1).max(100),
    color_code: z.string().max(50).nullable().optional(),
    image_url: z.string().nullable().optional(),
    is_active: z.boolean().default(true)
});

export const GlobalAttributeSchema = z.object({
    type: z.enum(['spec', 'size', 'color', 'category']),
    id: z.union([z.number().int().positive(), z.string()]).optional(),
    name: z.string().optional(),
    spec_name: z.string().optional(),
    size_label: z.string().optional(),
    color_name: z.string().optional(),
    category_name: z.string().optional(),
    spec_code: z.string().nullable().optional(),
    spec_details: z.string().nullable().optional(),
    code: z.string().nullable().optional(),
    details: z.string().nullable().optional(),
    description: z.string().nullable().optional(),
    length: z.union([z.number(), z.string(), z.null()]).optional(),
    width: z.union([z.number(), z.string(), z.null()]).optional(),
    height: z.union([z.number(), z.string(), z.null()]).optional(),
    diameter: z.union([z.number(), z.string(), z.null()]).optional(),
    unit: z.string().optional().default('mm'),
    color_code: z.string().nullable().optional(),
    image_url: z.string().nullable().optional(),
    is_active: z.boolean().default(true)
}).refine(data => {
    if (data.type === 'size') {
        const hasLabel = !!(data.size_label?.trim() || data.name?.trim());
        const hasDimensions = (data.length !== undefined && data.length !== null && data.length !== '') ||
                              (data.width !== undefined && data.width !== null && data.width !== '') ||
                              (data.height !== undefined && data.height !== null && data.height !== '') ||
                              (data.diameter !== undefined && data.diameter !== null && data.diameter !== '');
        return hasLabel || hasDimensions;
    }
    return !!(data.name || data.spec_name || data.color_name || data.category_name);
}, { message: 'Attribute name/label is required' });

/**
 * Robustly normalizes raw global attribute inputs before validation.
 * - Handles size_label: if null, undefined, empty string, or whitespace-only, removes it so Zod treats it as omitted/undefined.
 * - Non-string types (numbers, booleans, objects, arrays) are preserved as-is so Zod rejects them cleanly with invalid_type.
 * - String values are trimmed.
 * - Literal strings "null" and "undefined" are treated as omitted.
 */
export function normalizeGlobalAttributePayload(raw: any): any {
    if (!raw || typeof raw !== 'object') return raw;
    const payload = { ...raw };

    // Normalize size_label
    if (payload.size_label === null || payload.size_label === undefined) {
        delete payload.size_label;
    } else if (typeof payload.size_label === 'string') {
        const trimmed = payload.size_label.trim();
        if (trimmed.length === 0 || trimmed.toLowerCase() === 'null' || trimmed.toLowerCase() === 'undefined') {
            delete payload.size_label;
        } else {
            payload.size_label = trimmed;
        }
    }

    // Normalize other name/label string fields
    for (const key of ['name', 'spec_name', 'color_name', 'category_name'] as const) {
        if (typeof payload[key] === 'string') {
            const trimmed = payload[key].trim();
            if (trimmed.length === 0) {
                delete payload[key];
            } else {
                payload[key] = trimmed;
            }
        } else if (payload[key] === null) {
            delete payload[key];
        }
    }

    return payload;
}

export const AssignProductAttributesSchema = z.object({
    productId: z.union([z.string(), z.number()]),
    specIds: z.array(z.union([z.number(), z.string()])).optional(),
    sizeIds: z.array(z.union([z.number(), z.string()])).optional(),
    colorIds: z.array(z.union([z.number(), z.string()])).optional()
});

export const SearchCatalogProductsSchema = z.object({
    query: z.string().optional().default(''),
    category: z.string().optional(),
    activeOnly: z.boolean().optional().default(true)
});

/**
 * Detects directory traversal patterns or illegal null-byte sequences in raw / decoded strings.
 */
export function hasUnsafePathSequence(str: string): boolean {
    if (!str || typeof str !== 'string') return false;
    if (str.includes('\0') || str.includes('%00') || str.includes('\\0')) return true;
    if (
        str.includes('../') ||
        str.includes('..\\') ||
        str.includes('/..') ||
        str.includes('\\..') ||
        str === '..'
    ) {
        return true;
    }
    if (/%2e%2e|%2e\.|\.%2e|\.\.%2f|\.\.%5c|%2f\.\.|%5c\.\./i.test(str)) {
        return true;
    }
    let currentStr = str;
    for (let depth = 0; depth < 2; depth++) {
        try {
            const decoded = decodeURIComponent(currentStr);
            if (decoded === currentStr) break;
            currentStr = decoded;
            if (
                currentStr.includes('../') ||
                currentStr.includes('..\\') ||
                currentStr.includes('/..') ||
                currentStr.includes('\\..') ||
                currentStr === '..'
            ) {
                return true;
            }
            const segments = currentStr.split(/[/\\]/);
            for (const seg of segments) {
                if (seg.trim() === '..') return true;
            }
        } catch {
            if (/%2e/i.test(currentStr)) return true;
            break;
        }
    }
    return false;
}

/**
 * Validates whether a storage reference has an unsupported or dangerous scheme.
 */
export function hasUnsupportedStorageScheme(str: string): boolean {
    if (!str || typeof str !== 'string') return false;
    const lower = str.trim().toLowerCase();
    const dangerousSchemes = ['javascript:', 'file:', 'data:', 'ftp:', 'vbscript:', 'blob:', 'php:'];
    for (const scheme of dangerousSchemes) {
        if (lower.startsWith(scheme)) return true;
    }
    return false;
}

export const DeleteOrderPdfSchema = z.object({
    orderId: z.union([
        z.number().int().positive('Order ID must be a positive integer'),
        z.string().regex(/^\d+$/, 'Order ID must be a numeric integer').transform(Number)
    ]),
    storagePath: z.string().trim().min(1, 'storagePath cannot be empty')
}).refine(data => !hasUnsafePathSequence(data.storagePath), {
    message: 'Invalid storagePath: Directory traversal or null bytes detected'
}).refine(data => !hasUnsupportedStorageScheme(data.storagePath), {
    message: 'Invalid storagePath: Unsupported storage reference scheme'
});

export const DeleteItemPdfSchema = z.object({
    itemId: z.union([
        z.number().int().positive('Item ID must be a positive integer'),
        z.string().regex(/^\d+$/, 'Item ID must be a numeric integer').transform(Number)
    ]),
    orderId: z.union([
        z.number().int().positive('Order ID must be a positive integer'),
        z.string().regex(/^\d+$/, 'Order ID must be a numeric integer').transform(Number)
    ]).optional(),
    storagePath: z.string().trim().min(1, 'storagePath cannot be empty')
}).refine(data => !hasUnsafePathSequence(data.storagePath), {
    message: 'Invalid storagePath: Directory traversal or null bytes detected'
}).refine(data => !hasUnsupportedStorageScheme(data.storagePath), {
    message: 'Invalid storagePath: Unsupported storage reference scheme'
});

export const RequestProductionApprovalSchema = z.object({
    orderId: z.union([
        z.number().int().positive('Order ID must be a positive integer'),
        z.string().regex(/^\d+$/, 'Order ID must be a numeric integer').transform(Number)
    ]).optional(),
    order_id: z.union([
        z.number().int().positive('Order ID must be a positive integer'),
        z.string().regex(/^\d+$/, 'Order ID must be a numeric integer').transform(Number)
    ]).optional(),
    notes: z.string().optional()
}).transform(val => ({
    orderId: val.orderId || val.order_id || 0,
    order_id: val.orderId || val.order_id || 0,
    notes: val.notes
})).refine(val => val.orderId > 0, { message: 'Valid orderId is required' });

export const DecideProductionApprovalSchema = z.object({
    orderId: z.union([
        z.number().int().positive('Order ID must be a positive integer'),
        z.string().regex(/^\d+$/, 'Order ID must be a numeric integer').transform(Number)
    ]).optional(),
    order_id: z.union([
        z.number().int().positive('Order ID must be a positive integer'),
        z.string().regex(/^\d+$/, 'Order ID must be a numeric integer').transform(Number)
    ]).optional(),
    decision: z.enum(['approved', 'rejected']),
    notes: z.string().optional()
}).transform(val => ({
    orderId: val.orderId || val.order_id || 0,
    order_id: val.orderId || val.order_id || 0,
    decision: val.decision,
    notes: val.notes
})).refine(val => val.orderId > 0, { message: 'Valid orderId is required' });

export const RecordOrderPaymentSchema = z.object({
    orderId: z.union([
        z.number().int().positive('Order ID must be a positive integer'),
        z.string().regex(/^\d+$/, 'Order ID must be a numeric integer').transform(Number)
    ]).optional(),
    order_id: z.union([
        z.number().int().positive('Order ID must be a positive integer'),
        z.string().regex(/^\d+$/, 'Order ID must be a numeric integer').transform(Number)
    ]).optional(),
    amount: z.union([
        z.number().positive('Payment amount must be greater than zero'),
        z.string().regex(/^\d+(\.\d+)?$/).transform(Number)
    ]),
    paymentMethod: z.string().optional(),
    payment_method: z.string().optional(),
    reference: z.string().optional(),
    notes: z.string().optional(),
    attachmentUrl: z.string().max(2048).nullable().optional().refine(
        val => !val || !/^\s*(data:|javascript:|vbscript:|file:)/i.test(val),
        { message: 'Invalid payment attachment URL scheme' }
    ),
    attachment_url: z.string().max(2048).nullable().optional().refine(
        val => !val || !/^\s*(data:|javascript:|vbscript:|file:)/i.test(val),
        { message: 'Invalid payment attachment URL scheme' }
    ),
    attachmentName: z.string().max(255).nullable().optional(),
    attachment_name: z.string().max(255).nullable().optional(),
    idempotency_key: z.string().regex(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i, 'A valid payment request key is required')
}).transform(val => ({
    orderId: val.orderId || val.order_id || 0,
    order_id: val.orderId || val.order_id || 0,
    amount: val.amount,
    paymentMethod: val.paymentMethod || val.payment_method || 'CASH',
    payment_method: val.paymentMethod || val.payment_method || 'CASH',
    reference: val.reference,
    notes: val.notes,
    attachmentUrl: val.attachmentUrl || val.attachment_url || null,
    attachment_url: val.attachmentUrl || val.attachment_url || null,
    attachmentName: val.attachmentName || val.attachment_name || null,
    attachment_name: val.attachmentName || val.attachment_name || null,
    idempotency_key: val.idempotency_key
})).refine(val => val.orderId > 0, { message: 'Valid orderId is required' });

export const ProductionApprovalDecisionSchema = DecideProductionApprovalSchema;

