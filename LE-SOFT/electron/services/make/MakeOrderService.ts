/**
 * MakeOrderService.ts
 * ─────────────────────────────────────────────────────────────────────────────
 * Authoritative Order Lifecycle & Transaction Management for MAKE V1.
 * 
 * Guarantees:
 *  - Atomic order creation (rolls back order header if item insertion fails).
 *  - Unique order number generation (MAKE-YYYY-XXXXXX).
 *  - Server-side price validation via MakePricingService.
 *  - Atomic approval workflow with Version 1 snapshot creation.
 *  - Role-based order alteration with change tracking.
 */

import { supabase } from '../../supabase';
import { randomUUID } from 'crypto';
import { MakePricingService, PricingItem, PricingOverride, round2 } from './MakePricingService';
import { MakeVersionService } from './MakeVersionService';
import { MakeSearchService } from './MakeSearchService';
import { SessionManager, UserSession } from '../../session-manager';
import { DurableUploadService } from '../media/DurableUploadService';

import { isMissingOptionalProductAttributeLinkError } from './CatalogAttributeResolver';

export interface CreateMakeOrderInput {
    furniture_name: string;
    description?: string;
    priority?: 'Low' | 'Normal' | 'High' | 'Urgent';
    delivery_date?: string | null;
    target_delivery_date?: string | null;
    requested_delivery_date?: string | null;
    salesman_id?: number | null;
    customer_name?: string | null;
    customer_phone?: string | null;
    customer_email?: string | null;
    shipping_address?: string | null;
    location_landmark?: string | null;
    receiver_name?: string | null;
    receiver_phone?: string | null;
    special_instructions?: string | null;
    cost_price?: number | string | null;
    sale_price?: number | string | null;
    discount_type?: 'percent' | 'amount' | null;
    discount_value?: number | string | null;
    discount_amount?: number | string | null;
    final_price?: number | string | null;
    money_received?: number | string | null;
    amount_due?: number | string | null;
    payment_status?: 'unpaid' | 'partial' | 'paid' | string | null;
    production_hold?: boolean;
    hold_reason?: string | null;
    admin_approval_status?: string | null;
    customer_id?: number | null;
    invoice_attachment_urls?: string[];
    invoice_attachments?: string[];
    reference_bill_no?: string | null;
    order_number?: string | null;
    idempotency_key?: string | null;
    outbox_operation_id?: string | null;
    items: {
        product_id?: number | null;
        product_code?: string | null;
        product_name: string;
        spec_id?: number | null;
        spec_name?: string | null;
        spec_details?: string | null;
        size_id?: number | null;
        dimensions_text?: string | null;
        custom_size?: string | null;
        color_id?: number | null;
        color_name?: string | null;
        custom_color?: string | null;
        quantity: number;
        item_cost_price?: number | string | null;
        item_sale_price?: number | string | null;
        discount_type?: 'percent' | 'amount' | null;
        discount_value?: number | string | null;
        discount_amount?: number | string | null;
        final_item_price?: number | string | null;
        max_discount_type?: 'percent' | 'amount' | null;
        max_discount_value?: number | string | null;
        is_customized?: boolean;
        is_custom?: boolean;
        custom_dimensions?: string | null;
        designer_notes?: string | null;
        custom_notes?: string | null;
        technical_drawing_url?: string | null;
        pdf_urls?: string[];
        drawings?: string[];
    }[];
}

export class MakeOrderService {
    /**
     * Generates a canonical, human-readable order number: MAKE-YYYY-XXXXXX
     */
    private static quoteFilterValue(value: unknown): string {
        const cleaned = String(value ?? '').replace(/[\0\r\n]/g, '').trim();
        return `"${cleaned.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;
    }

    public static generateOrderNumber(): string {
        const year = new Date().getFullYear();
        const randomNum = Math.floor(100000 + Math.random() * 900000);
        return `MAKE-${year}-${randomNum}`;
    }

    /**
     * Generates a guaranteed unique order number: MAKE-YYYY-XXXXXX
     * Checks database for duplicates to protect against concurrent collisions.
     */
    public static async generateUniqueOrderNumber(): Promise<string> {
        const year = new Date().getFullYear();
        for (let attempt = 0; attempt < 10; attempt++) {
            const randomNum = Math.floor(100000 + Math.random() * 900000);
            const candidate = `MAKE-${year}-${randomNum}`;
            try {
                const query: any = supabase.from('make_orders').select('id');
                if (query && typeof query.eq === 'function') {
                    const eqQuery = query.eq('order_number', candidate);
                    const data = typeof eqQuery?.maybeSingle === 'function'
                        ? (await eqQuery.maybeSingle())?.data
                        : (await eqQuery)?.data;
                    if (!data) return candidate;
                } else {
                    return candidate;
                }
            } catch {
                return candidate;
            }
        }
        const ts = Date.now().toString().slice(-6);
        return `MAKE-${year}-${ts}`;
    }

    /**
     * Normalizes phone numbers for deterministic database comparison.
     */
    public static normalizePhoneNumber(rawPhone?: string | null): string {
        if (!rawPhone) return '';
        let cleaned = rawPhone.trim().replace(/[^\d+]/g, '');
        if (cleaned.startsWith('+880')) {
            cleaned = '0' + cleaned.substring(4);
        } else if (cleaned.startsWith('880') && cleaned.length >= 13) {
            cleaned = '0' + cleaned.substring(3);
        }
        return cleaned;
    }

    /**
     * Normalizes attachment references to durable keys (e.g. make-order-files/...) or confirmed TrueNAS URLs.
     * Strips ephemeral signed tokens so order records remain permanently valid.
     */
    public static normalizeAttachmentReference(rawRef?: string | null): string {
        if (!rawRef || typeof rawRef !== 'string') return '';
        const trimmed = rawRef.trim();
        if (!trimmed) return '';

        // If it's a Supabase signed URL or public URL for make-order-files
        const sbMatch = trimmed.match(/(?:supabase\.co|\/storage\/v1)\/object\/(?:sign|public)\/make-order-files\/([^?#]+)/i);
        if (sbMatch) {
            const rawKey = decodeURIComponent(sbMatch[1]).replace(/^\/+/, '');
            return `make-order-files/${rawKey}`;
        }

        // If it's a supabase:// URI
        if (/^supabase:\/\/make-order-files\//i.test(trimmed)) {
            const rawKey = trimmed.replace(/^supabase:\/\/make-order-files\//i, '').split('?')[0].replace(/^\/+/, '');
            return `make-order-files/${rawKey}`;
        }

        // If it's already a durable key: make-order-files/...
        if (/^make-order-files\//i.test(trimmed)) {
            return trimmed.split('?')[0];
        }

        // Confirmed TrueNAS URLs are kept intact
        if (/^https?:\/\/(storage\.lenas\.me|100\.88\.85\.6|192\.168\.1\.14)/i.test(trimmed)) {
            return trimmed;
        }

        // If another HTTP URL with token= parameter is detected, strip query params
        if (/^https?:\/\//i.test(trimmed)) {
            if (trimmed.includes('token=')) {
                return trimmed.split('?')[0];
            }
            return trimmed;
        }

        return trimmed;
    }

    /**
     * Intelligent multi-entity whole-catalog product search with relevance scoring & ranking.
     */
     public static async searchProducts(query: string): Promise<any[]> {
         return MakeSearchService.searchProducts({ query, activeOnly: true });
     }

    /**
     * Deterministically resolves a customer in billing_customers using prioritized matching:
     * 1. Existing customer ID
     * 2. Phone number exact normalized match
     * 3. Email exact normalized match
     * 4. Exact unique name match (when no phone/email provided)
     * 5. Creates new customer record if no match found
     */
    public static async resolveOrCreateCustomer(params: {
        customerId?: number | null;
        customerName?: string | null;
        customerPhone?: string | null;
        customerEmail?: string | null;
        shippingAddress?: string | null;
    }): Promise<{ id: number; name: string; phone: string | null } | null> {
        const { customerId, customerName, customerPhone, customerEmail, shippingAddress } = params;

        // 1. Existing reliable customer ID
        if (customerId) {
            const { data: byId } = await supabase.from('billing_customers').select('id, name, phone, email').eq('id', customerId).maybeSingle();
            if (byId) return byId;
        }

        // 2. Phone exact normalized match
        const normPhone = this.normalizePhoneNumber(customerPhone);
        if (normPhone && normPhone.length >= 7) {
            const rawTrimmedPhone = customerPhone?.trim() || normPhone;
            const { data: byPhone } = await supabase
                .from('billing_customers')
                .select('id, name, phone, email')
                .or(`phone.eq.${this.quoteFilterValue(normPhone)},phone.eq.${this.quoteFilterValue(rawTrimmedPhone)}`)
                .limit(1)
                .maybeSingle();

            if (byPhone) return byPhone;
        }

        // 3. Email exact normalized match
        const normEmail = customerEmail?.trim().toLowerCase();
        if (normEmail && normEmail.includes('@')) {
            const { data: byEmail } = await supabase
                .from('billing_customers')
                .select('id, name, phone, email')
                .ilike('email', normEmail)
                .limit(1)
                .maybeSingle();

            if (byEmail) return byEmail;
        }

        // 4. Exact name match only when no phone/email was provided or unique match
        const trimmedName = customerName?.trim();
        if (trimmedName && (!normPhone || normPhone.length < 7)) {
            const { data: byName } = await supabase
                .from('billing_customers')
                .select('id, name, phone, email')
                .ilike('name', trimmedName)
                .limit(2);

            if (byName && byName.length === 1) {
                return byName[0];
            }
        }

        // 5. Create new customer record if customerName provided
        if (trimmedName && trimmedName !== 'Walk-in') {
            try {
                const { data: newCust, error } = await supabase
                    .from('billing_customers')
                    .insert({
                        name: trimmedName,
                        phone: normPhone || customerPhone?.trim() || null,
                        email: normEmail || null,
                        address: shippingAddress?.trim() || null
                    })
                    .select('id, name, phone, email')
                    .single();

                if (!error && newCust) return newCust;
            } catch (err) {
                console.warn('[MakeOrderService] Customer creation fallback:', err);
            }
        }

        return null;
    }

    public static isCancelledOrder(order: { status?: string | null; approval_status?: string | null } | null | undefined): boolean {
        if (!order) return false;
        const s = String(order.status || '').trim().toLowerCase();
        const a = String(order.approval_status || '').trim().toLowerCase();
        return s === 'cancelled' || s === 'canceled' || a === 'cancelled' || a === 'canceled';
    }

    private static isReadOnlyRole(role?: string | null): boolean {
        const r = String(role || '').trim().toLowerCase();
        return r === 'auditor' || r === 'make_auditor' || r === 'viewer';
    }

    private static isSalespersonRole(role?: string | null): boolean {
        const r = String(role || '').trim().toLowerCase();
        return r === 'salesperson' || r === 'salesman' || r === 'sales';
    }

    private static isTransientNetworkError(err: any): boolean {
        const msg = String(err?.message || err || '').toLowerCase();
        return /fetch failed|econnrefused|etimedout|enotfound|network|socket|timeout|502|503|504/.test(msg);
    }

    private static checkOptimisticConcurrency(
        order: { updated_at?: string | null; current_version?: number | null },
        expectedUpdatedAt?: string | null,
        expectedVersion?: number | null
    ): { ok: true } | { ok: false; error: string; current_updated_at: string | null; current_version: number } {
        const currentVersion = Math.max(1, Number(order.current_version) || 1);
        if (expectedVersion !== undefined && expectedVersion !== null && currentVersion !== Number(expectedVersion)) {
            return {
                ok: false,
                current_updated_at: order.updated_at || null,
                current_version: currentVersion,
                error: `Conflict: Order is now at version v${currentVersion} (expected v${expectedVersion}). Refresh and try again.`
            };
        }
        if (expectedUpdatedAt && order.updated_at && String(order.updated_at) !== String(expectedUpdatedAt)) {
            return {
                ok: false,
                current_updated_at: order.updated_at,
                current_version: currentVersion,
                error: 'Conflict: Order was modified by another user since you loaded it. Refresh and try again.'
            };
        }
        return { ok: true };
    }

    /**
     * Validates catalog products (must be active) and any explicitly selected catalog attributes
     * (spec_id, size_id, color_id) on non-customized catalog items so unsupported, inactive,
     * or cross-product attribute combinations are rejected authoritatively.
     */
    public static async validateCatalogItemAttributes(
        items: CreateMakeOrderInput['items'],
        productsMap: Record<number, any>
    ): Promise<{ isValid: boolean; error?: string }> {
        const attributeChecks: Array<{
            item: CreateMakeOrderInput['items'][number];
            productId: number;
            productLabel: string;
        }> = [];

        for (const item of items) {
            if (!item.product_id) continue;
            const productId = Number(item.product_id);
            const dbProd = productsMap[productId];
            if (dbProd && dbProd.is_active === false) {
                return {
                    isValid: false,
                    error: `Product "${dbProd.product_name || item.product_name}" is inactive and cannot be ordered.`
                };
            }
            if (!item.is_customized && !(item as any).is_custom && (item.spec_id || item.size_id || item.color_id)) {
                attributeChecks.push({
                    item,
                    productId,
                    productLabel: dbProd?.product_name || item.product_name || `Product #${productId}`
                });
            }
        }

        if (attributeChecks.length === 0) {
            return { isValid: true };
        }

        const specIds = Array.from(new Set(attributeChecks.map(c => Number(c.item.spec_id)).filter(id => Number.isInteger(id) && id > 0)));
        const sizeIds = Array.from(new Set(attributeChecks.map(c => Number(c.item.size_id)).filter(id => Number.isInteger(id) && id > 0)));
        const colorIds = Array.from(new Set(attributeChecks.map(c => Number(c.item.color_id)).filter(id => Number.isInteger(id) && id > 0)));
        const checkProductIds = Array.from(new Set(attributeChecks.map(c => c.productId)));

        const loadAttrTable = async (table: string, ids: number[]) => {
            if (ids.length === 0) return { map: new Map<number, any>(), available: false };
            try {
                const { data, error } = await supabase.from(table).select('id, product_id, is_active').in('id', ids);
                if (error) return { map: new Map<number, any>(), available: false };
                return { map: new Map<number, any>((data || []).map((r: any) => [Number(r.id), r])), available: true };
            } catch {
                return { map: new Map<number, any>(), available: false };
            }
        };

        const loadLinkTable = async (table: string, attrCol: string) => {
            try {
                const { data, error } = await supabase.from(table).select(`product_id, ${attrCol}`).in('product_id', checkProductIds);
                if (error) {
                    if (isMissingOptionalProductAttributeLinkError(error)) {
                        return { linksByProduct: new Map<number, Set<number>>(), available: false };
                    }
                    return { linksByProduct: new Map<number, Set<number>>(), available: false };
                }
                const linksByProduct = new Map<number, Set<number>>();
                for (const row of data || []) {
                    const pid = Number((row as any).product_id);
                    const aid = Number((row as any)[attrCol]);
                    if (!linksByProduct.has(pid)) linksByProduct.set(pid, new Set());
                    linksByProduct.get(pid)!.add(aid);
                }
                return { linksByProduct, available: true };
            } catch {
                return { linksByProduct: new Map<number, Set<number>>(), available: false };
            }
        };

        const [specs, sizes, colors, specLinks, sizeLinks, colorLinks] = await Promise.all([
            loadAttrTable('make_product_specifications', specIds),
            loadAttrTable('make_product_sizes', sizeIds),
            loadAttrTable('make_product_colors', colorIds),
            specIds.length > 0 ? loadLinkTable('make_product_specification_links', 'spec_id') : Promise.resolve({ linksByProduct: new Map<number, Set<number>>(), available: false }),
            sizeIds.length > 0 ? loadLinkTable('make_product_size_links', 'size_id') : Promise.resolve({ linksByProduct: new Map<number, Set<number>>(), available: false }),
            colorIds.length > 0 ? loadLinkTable('make_product_color_links', 'color_id') : Promise.resolve({ linksByProduct: new Map<number, Set<number>>(), available: false })
        ]);

        const verifyOne = (
            attrKind: string,
            rawAttrId: number | string | null | undefined,
            productId: number,
            productLabel: string,
            tableRes: { map: Map<number, any>; available: boolean },
            linkRes: { linksByProduct: Map<number, Set<number>>; available: boolean }
        ): string | null => {
            if (!rawAttrId) return null;
            const attrId = Number(rawAttrId);
            if (!Number.isInteger(attrId) || attrId <= 0 || !tableRes.available) return null;

            const row = tableRes.map.get(attrId);
            if (!row) {
                return `Selected ${attrKind} (#${attrId}) for "${productLabel}" does not exist in the catalog.`;
            }
            if (row.is_active === false) {
                return `Selected ${attrKind} (#${attrId}) for "${productLabel}" is inactive and cannot be ordered.`;
            }
            if (row.product_id !== null && row.product_id !== undefined && Number(row.product_id) !== productId) {
                return `Selected ${attrKind} (#${attrId}) does not belong to product "${productLabel}".`;
            }
            if ((row.product_id === null || row.product_id === undefined) && linkRes.available) {
                const allowedSet = linkRes.linksByProduct.get(productId);
                if (allowedSet && allowedSet.size > 0 && !allowedSet.has(attrId)) {
                    return `Selected ${attrKind} (#${attrId}) is not supported for product "${productLabel}".`;
                }
            }
            return null;
        };

        for (const check of attributeChecks) {
            const specErr = verifyOne('specification', check.item.spec_id, check.productId, check.productLabel, specs, specLinks);
            if (specErr) return { isValid: false, error: specErr };
            const sizeErr = verifyOne('size', check.item.size_id, check.productId, check.productLabel, sizes, sizeLinks);
            if (sizeErr) return { isValid: false, error: sizeErr };
            const colorErr = verifyOne('color', check.item.color_id, check.productId, check.productLabel, colors, colorLinks);
            if (colorErr) return { isValid: false, error: colorErr };
        }

        return { isValid: true };
    }

    /**
     * Atomically creates a custom furniture order with all items and initial timeline log.
     */
    public static async createOrder(
        input: CreateMakeOrderInput,
        actorSession: { userId: number; username: string; fullName: string; role: string }
    ): Promise<{ success: boolean; id?: number; order_number?: string; items?: any[]; unassociatedUploads?: any[]; deduplicated?: boolean; retryable?: boolean; idempotency_key?: string | null; error?: string }> {
        if (!actorSession || !actorSession.role) {
            return { success: false, error: 'Unauthorized: Valid session required to create orders.' };
        }
        if (this.isReadOnlyRole(actorSession.role)) {
            return { success: false, error: 'Forbidden: Read-only users cannot create MAKE orders.' };
        }

        // 0. Validate customer name (required) and customer phone (optional, but validated if provided)
        if (!input.customer_name || !input.customer_name.trim()) {
            return { success: false, error: 'Customer name is required' };
        }

        if (input.customer_phone && input.customer_phone.trim()) {
            const rawPhone = input.customer_phone.trim();
            const dummyPatterns = [/^(0)\1+$/, /^(\+?88)?0{7,}$/, /^n\/?a$/i, /^unknown$/i, /^none$/i, /^test$/i, /^1234567890?$/];
            const digits = rawPhone.replace(/\D/g, '');
            if (dummyPatterns.some(p => p.test(rawPhone)) || digits.length < 6 || !/^[\d\s+\-()./]+$/.test(rawPhone)) {
                return { success: false, error: 'Invalid customer phone number format or dummy placeholder. Provide a valid phone number or leave empty.' };
            }
        }

        // The stable key is required by the database transaction. Never infer
        // successful creation from an outbox text key or a best-effort read.
        const suppliedKey = String(input.idempotency_key || input.outbox_operation_id || '').trim();
        if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(suppliedKey)) {
            return { success: false, error: 'A valid order request key is required. Reopen the order form and try again.' };
        }
        const idempotencyKey = suppliedKey;

        // Pre-fetch product catalog pricing, active flag & discount limits if items have product_id
        const productIds = Array.from(new Set((input.items || []).map(it => it.product_id).filter(Boolean).map(Number)));
        let productsMap: Record<number, any> = {};
        if (productIds.length > 0) {
            try {
                const { data: dbProds, error: dbProdsErr } = await supabase
                    .from('make_products')
                    .select('id, product_code, product_name, is_active, cost_price, sale_price, max_discount_type, max_discount_value')
                    .in('id', productIds);
                if (dbProdsErr) {
                    return { success: false, retryable: true, error: 'Unable to verify catalog pricing rules right now. Please try again.' };
                }
                if (dbProds && dbProds.length > 0) {
                    productsMap = Object.fromEntries(dbProds.map((p: any) => [p.id, p]));
                }
            } catch (err) {
                console.warn('[MakeOrderService] Could not prefetch product discount rules:', err);
                return { success: false, retryable: true, error: 'Unable to verify catalog pricing rules right now. Please try again.' };
            }
            const missingProd = (input.items || []).find(it => it.product_id && !productsMap[Number(it.product_id)]);
            if (missingProd) {
                return { success: false, error: `Referenced catalog product #${missingProd.product_id} was not found.` };
            }
        }

        // 0.2 Validate catalog products (active status) and attribute combinations
        const attrValidation = await this.validateCatalogItemAttributes(input.items || [], productsMap);
        if (!attrValidation.isValid) {
            return { success: false, error: attrValidation.error };
        }

        // Enrich catalog items strictly from DB product rules (never let client max_discount_* override catalog caps)
        const enrichedItems = input.items.map(it => {
            const dbProd = it.product_id ? productsMap[Number(it.product_id)] : null;
            return {
                ...it,
                max_discount_type: dbProd ? (dbProd.max_discount_type || null) : (it.max_discount_type || null),
                max_discount_value: dbProd ? (dbProd.max_discount_value ?? null) : (it.max_discount_value ?? null),
            };
        });

        // 0.5 Validate role-based pricing permissions
        const rolePricing = MakePricingService.validateRolePricingPermissions(
            enrichedItems,
            actorSession.role,
            productsMap
        );
        if (!rolePricing.isValid) {
            return { success: false, error: rolePricing.error };
        }

        // 1. Validate items and compute authoritative pricing totals and discounts
        const pricing = MakePricingService.calculateAndValidateTotals(rolePricing.sanitizedItems, {
            discount_type: input.discount_type,
            discount_value: input.discount_value
        });
        if (!pricing.isValid) {
            return { success: false, error: pricing.error };
        }

        // 1.2 Validate role permission to enter initial payment (Furniture Designer, Salesperson, Admin, Superadmin)
        const rawReceived = input.money_received !== undefined ? input.money_received : (input as any).moneyReceived;
        const normRole = (actorSession.role || '').toLowerCase().trim();
        const isInitialPaymentAllowed = [
            'furniture_designer', 'furniture designer', 'designer', 'make_designer',
            'salesperson', 'salesman', 'sales',
            'admin', 'superadmin', 'manager'
        ].includes(normRole);

        const hasNonZeroPayment = rawReceived !== undefined &&
            rawReceived !== null &&
            rawReceived !== '' &&
            Number(rawReceived) > 0;

        if (!isInitialPaymentAllowed && hasNonZeroPayment) {
            return {
                success: false,
                error: 'Forbidden: You do not have permission to enter initial payments.'
            };
        }

        // 1.5 Calculate payment status, amount due, and production hold
        const payment = MakePricingService.calculatePaymentStatus(pricing.finalPrice, rawReceived);
        if (!payment.isValid) {
            return { success: false, error: payment.error };
        }

        // Customer resolution/creation is performed inside the same database
        // transaction as the order, items and optional initial payment.
        const resolvedCustId = input.customer_id ? Number(input.customer_id) : null;

        const isAdminUser = ['admin', 'superadmin', 'manager'].includes((actorSession.role || '').toLowerCase().trim());
        let effectiveSalesmanId: number | null = null;
        if (isAdminUser) {
            effectiveSalesmanId = input.salesman_id !== undefined ? (input.salesman_id ? Number(input.salesman_id) : null) : (actorSession.userId || null);
        } else {
            // For normal users, derive strictly from authenticated session
            effectiveSalesmanId = actorSession.userId || (input.salesman_id ? Number(input.salesman_id) : null);
        }

        // A retry must send the same order number as the original request.
        // The full request UUID fits the existing 50-character order number column.
        const orderNumber = (input.order_number && input.order_number.trim())
            ? input.order_number.trim()
            : `MAKE-${idempotencyKey}`;
        const totalQty = input.items.reduce((sum, item) => sum + (Number(item.quantity) || 1), 0);
        let initialStatus = effectiveSalesmanId ? 'Pending Approval' : 'Placed';
        const isApproved = !effectiveSalesmanId;
        let initialApprovalStatus = isApproved ? 'sales_approved' : 'awaiting_designer';

        // Check if order items contain Product 2331 or any unapproved pricing anomaly
        const contains2331 = (input.items || []).some(it => {
            const dbProd = it.product_id ? productsMap[it.product_id] : null;
            return dbProd?.product_code === '2331' || (it as any).product_code === '2331' || (it.product_name || '').includes('2331');
        }) || (input.furniture_name || '').includes('2331');

        if (contains2331) {
            payment.productionHold = true;
            payment.holdReason = 'Product 2331 unverified source cost anomaly quarantined (raw source cost BDT 104,850 is unverified; sale BDT 14,670); requires administrative pricing review before approval.';
            initialStatus = 'Awaiting Pricing Review';
            initialApprovalStatus = 'pending_pricing_review';
        }

        // Storing discount breakdown, subtotal, and payment in custom_details ensures resilience across all DB schemas
        const customDetails: Record<string, any> = {
            subtotal: pricing.subtotal,
            discount_type: pricing.discountType,
            discount_value: pricing.discountValue,
            discount_amount: pricing.discountAmount,
            final_price: pricing.finalPrice,
            money_received: payment.moneyReceived,
            amount_due: payment.amountDue,
            payment_status: payment.paymentStatus,
            production_hold: payment.productionHold,
            hold_reason: payment.holdReason,
            admin_approval_status: contains2331 ? 'pending_review' : 'none',
            pricing_review_required: contains2331,
            pricing_review_status: contains2331 ? 'PENDING_APPROVAL' : undefined,
            pricing_review_product: contains2331 ? '2331' : undefined,
            items: pricing.items
        };

        // 2. Prepare order and items for one session-authenticated database transaction.
        const orderHeaderPayload: Record<string, any> = {
            order_number: orderNumber,
            furniture_name: input.furniture_name.trim(),
            description: input.description || input.special_instructions || '',
            quantity: totalQty,
            designer_name: actorSession.fullName || actorSession.username || 'Designer',
            status: initialStatus,
            priority: input.priority || 'Normal',
            delivery_date: input.delivery_date || input.target_delivery_date || null,
            target_delivery_date: input.target_delivery_date || input.delivery_date || null,
            requested_delivery_date: input.requested_delivery_date || null,
            salesman_id: effectiveSalesmanId,
            customer_id: resolvedCustId,
            invoice_attachment_urls: ((Array.isArray(input.invoice_attachment_urls) && input.invoice_attachment_urls.length > 0)
                ? input.invoice_attachment_urls
                : (Array.isArray((input as any).invoice_attachments) ? (input as any).invoice_attachments : []))
                .map((u: any) => typeof u === 'string' ? MakeOrderService.normalizeAttachmentReference(u) : u)
                .filter(Boolean),
            is_approved: contains2331 ? false : isApproved,
            customer_name: input.customer_name?.trim() || null,
            customer_phone: input.customer_phone?.trim() || null,
            customer_email: input.customer_email?.trim() || null,
            delivery_address: input.shipping_address?.trim() || null,
            location_landmark: input.location_landmark?.trim() || null,
            receiver_name: input.receiver_name?.trim() || null,
            receiver_phone: input.receiver_phone?.trim() || null,
            created_by: actorSession.fullName || actorSession.username || null,
            cost_price: pricing.totalCostPrice,
            sale_price: pricing.totalSalePrice,
            discount_type: pricing.discountType,
            discount_value: pricing.discountValue,
            discount_amount: pricing.discountAmount,
            final_price: pricing.finalPrice,
            money_received: payment.moneyReceived,
            amount_due: payment.amountDue,
            payment_status: payment.paymentStatus,
            production_hold: payment.productionHold,
            hold_reason: payment.holdReason,
            admin_approval_status: contains2331 ? 'pending_review' : 'none',
            custom_details: customDetails,
            approval_status: initialApprovalStatus,
            current_version: 1
        };

        if (input.reference_bill_no && input.reference_bill_no.trim()) {
            orderHeaderPayload.reference_bill_no = input.reference_bill_no.trim();
        }
        orderHeaderPayload.outbox_operation_id = idempotencyKey;

        // Build the exact item rows before the write; the database function
        // discards caller-supplied order IDs and binds each row transactionally.
        const itemsPayload = input.items.map((rawItem, idx) => {
            const roleSanitizedItem = rolePricing.sanitizedItems[idx] || {};
            const calculatedItem = pricing.items[idx] || {};
            const item = { ...rawItem, ...roleSanitizedItem, ...calculatedItem };
            const dbProd = item.product_id ? productsMap[Number(item.product_id)] : null;
            const isItem2331 = dbProd?.product_code === '2331' || (item as any).product_code === '2331' || (item.product_name || '').includes('2331');
            const rawTechDrawing = item.technical_drawing_url || (item as any).drawing_url || null;
            const normTechDrawing = rawTechDrawing ? MakeOrderService.normalizeAttachmentReference(rawTechDrawing) : null;
            const rawPdfs = (item as any).pdf_urls || (item as any).drawings || [];
            const normPdfs = Array.isArray(rawPdfs)
                ? rawPdfs.map((p: any) => typeof p === 'string' ? MakeOrderService.normalizeAttachmentReference(p) : p).filter(Boolean)
                : (normTechDrawing ? [normTechDrawing] : []);

            const resolvedItemCost = isItem2331
                ? null
                : (item.item_cost_price !== undefined && item.item_cost_price !== null && item.item_cost_price !== ''
                    ? Math.max(0, Number(item.item_cost_price))
                    : (dbProd && dbProd.cost_price === null ? null : 0.00));

            return {
                order_id: 0,
                requestion_item_id: (item as any).requestion_item_id ? Number((item as any).requestion_item_id) : null,
                product_id: item.product_id || null,
                spec_id: item.spec_id || null,
                size_id: item.size_id || null,
                color_id: item.color_id || null,
                product_name: item.product_name.trim(),
                spec_name: item.spec_name || null,
                spec_details: item.spec_details || null,
                size_label: item.size_id ? (item.dimensions_text || (item as any).size_label || null) : ((item as any).size_label || null),
                dimensions_text: item.dimensions_text || null,
                custom_size: item.custom_size || (item.is_customized ? item.dimensions_text : null) || null,
                custom_dimensions: item.custom_dimensions || (item.is_customized ? (item.custom_size || item.dimensions_text) : null) || null,
                color_name: item.color_name || (item as any).custom_color || null,
                quantity: Number(item.quantity) || 1,
                technical_drawing_url: normTechDrawing,
                pdf_urls: normPdfs,
                item_cost_price: resolvedItemCost,
                item_sale_price: item.item_sale_price !== undefined && item.item_sale_price !== null && item.item_sale_price !== ''
                    ? Math.max(0, Number(item.item_sale_price))
                    : null,
                discount_type: item.discount_type || null,
                discount_value: item.discount_value !== undefined && item.discount_value !== null && item.discount_value !== '' ? Number(item.discount_value) : null,
                discount_amount: item.discount_amount !== undefined && item.discount_amount !== null && item.discount_amount !== '' ? Number(item.discount_amount) : 0,
                final_item_price: item.final_item_price !== undefined && item.final_item_price !== null && item.final_item_price !== '' ? Number(item.final_item_price) : null,
                is_customized: !!(item.is_customized || (item as any).is_custom),
                max_discount_type: item.max_discount_type || null,
                max_discount_value: item.max_discount_value !== undefined && item.max_discount_value !== null && item.max_discount_value !== '' ? Number(item.max_discount_value) : null,
                designer_notes: item.designer_notes || (item as any).custom_notes || null
            };
        });

        const collectedItemNotes = input.items
            .map((it, idx) => {
                const note = it.designer_notes || (it as any).custom_notes;
                return note ? `Item #${idx + 1} (${it.product_name}): ${note}` : null;
            })
            .filter(Boolean);
        let baseTimelineNote = effectiveSalesmanId ? 'Order created, awaiting salesperson approval' : 'Order placed and approved';
        if (payment.productionHold) {
            baseTimelineNote += ` [PRODUCTION HOLD: Outstanding balance of ৳${payment.amountDue.toLocaleString()} due]`;
        }
        const finalTimelineNote = (collectedItemNotes.length > 0
            ? `${baseTimelineNote} [Item Notes: ${collectedItemNotes.join('; ')}]`
            : baseTimelineNote).slice(0, 4000);

        const operatorSessionToken = SessionManager.getOperatorSessionToken();
        if (!operatorSessionToken) {
            return { success: false, idempotency_key: idempotencyKey, error: 'A verified TrueNAS operator session is required to create an order.' };
        }
        const methodAliases: Record<string, string> = {
            CASH: 'CASH',
            'BANK TRANSFER': 'BANK_TRANSFER',
            'BANK TRANSFER / EFT': 'BANK_TRANSFER',
            'BANK TRANSFER / WIRE': 'BANK_TRANSFER',
            BANK_TRANSFER: 'BANK_TRANSFER',
            BKASH: 'BKASH',
            NAGAD: 'NAGAD',
            CHEQUE: 'CHEQUE',
            CARD: 'CARD',
            'POS / CARD': 'CARD',
            'POS / CREDIT CARD': 'CARD',
            'CREDIT / DEBIT CARD': 'CARD',
            OTHER: 'OTHER'
        };
        const rawInitialMethod = String((input as any).initial_payment_method || 'CASH').trim().toUpperCase();
        const normalizedInitialMethod = methodAliases[rawInitialMethod];
        if (!normalizedInitialMethod) {
            return { success: false, idempotency_key: idempotencyKey, error: 'Choose a supported initial payment method.' };
        }
        const initialAttUrl = String((input as any).initial_payment_attachment_url || '').trim() || null;
        const initialAttName = String((input as any).initial_payment_attachment_name || '').trim().slice(0, 255) || null;
        if (initialAttUrl && (initialAttUrl.length > 2048 || /^\s*(data:|javascript:|vbscript:|file:)/i.test(initialAttUrl))) {
            return { success: false, idempotency_key: idempotencyKey, error: 'Invalid payment reference attachment URL.' };
        }
        const initialReference = String((input as any).initial_payment_reference || input.reference_bill_no || 'INITIAL_PAYMENT').trim().slice(0, 100);
        const initialNotes = String((input as any).initial_payment_notes || 'Initial payment recorded at order placement').trim().slice(0, 1000);

        const baseRpcArgs: Record<string, any> = {
            p_session_token: operatorSessionToken,
            p_order: orderHeaderPayload,
            p_items: itemsPayload,
            p_initial_amount: payment.moneyReceived.toFixed(2),
            p_initial_method: normalizedInitialMethod,
            p_initial_reference: initialReference,
            p_initial_notes: initialNotes,
            p_order_idempotency_key: idempotencyKey,
            p_payment_idempotency_key: payment.moneyReceived > 0 ? idempotencyKey : null,
            p_assign_salesperson: true,
            p_assigned_salesman_id: effectiveSalesmanId,
            p_order_note: finalTimelineNote
        };
        const rpcArgsWithAttachment = initialAttUrl
            ? { ...baseRpcArgs, p_initial_attachment_url: initialAttUrl, p_initial_attachment_name: initialAttName }
            : baseRpcArgs;
        let { data: createResult, error: createErr } = await supabase.rpc('le_make_desktop_create_order', rpcArgsWithAttachment);
        if (createErr && !initialAttUrl && String(createErr.code || '') === 'PGRST202') {
            ({ data: createResult, error: createErr } = await supabase.rpc('le_make_desktop_create_order', baseRpcArgs));
        }
        if (createErr || !createResult?.success || !createResult?.id) {
            const err = createErr || { message: 'Database rejected the order request.' };
            return {
                success: false,
                retryable: this.isTransientNetworkError(err),
                idempotency_key: idempotencyKey,
                error: `Failed to create order: ${err.message || 'Database error'}`
            };
        }

        const orderId = Number(createResult.id);
        const persistedOrderNumber = String(createResult.order_number || orderNumber);
        const { data: insertedItems, error: reloadItemsError } = await supabase
            .from('make_order_items')
            .select('id, product_name')
            .eq('order_id', orderId)
            .order('id', { ascending: true });
        if (reloadItemsError) {
            console.warn('[MakeOrderService] Order was committed but its item IDs could not be reloaded:', reloadItemsError.message);
        }

        const requestionItemIds = Array.from(new Set(input.items
            .map((item: any) => Number(item.requestion_item_id || 0))
            .filter((id: number) => Number.isInteger(id) && id > 0)));
        for (const requestionItemId of requestionItemIds) {
            try {
                const { data: linkedItem } = await supabase.from('make_costing_request_items').update({ status: 'ordered', updated_at: new Date().toISOString() }).eq('id', requestionItemId).select('request_id').maybeSingle();
                if (linkedItem?.request_id) {
                    const { data: requestItems } = await supabase.from('make_costing_request_items').select('status').eq('request_id', linkedItem.request_id);
                    if ((requestItems || []).length && (requestItems || []).every((row: any) => row.status === 'ordered')) {
                        await supabase.from('make_costing_requests').update({ status: 'ordered', updated_at: new Date().toISOString() }).eq('id', linkedItem.request_id);
                    }
                }
            } catch (err: any) {
                console.warn('[MakeOrderService] Could not mark linked costing request item ordered:', err?.message || err);
            }
        }

        // 5. Notify salesman if assigned
        if (effectiveSalesmanId) {
            try {
                await supabase.from('notifications').insert({
                    title: 'New Custom Order for Approval',
                    message: `You have been assigned to review and approve order ${orderNumber} ("${input.furniture_name}").`,
                    recipient_id: effectiveSalesmanId,
                    sender_id: actorSession.userId,
                    action_path: '/make/track',
                    action_label: 'Review Order',
                    metadata: { type: 'make_order', order_id: orderId }
                });
            } catch (notifErr) {
                console.warn('[MakeOrderService] Notification error (non-fatal):', notifErr);
            }
        }

        // 5.5 If order is placed with outstanding balance, notify admins of production hold
        if (payment.productionHold) {
            try {
                const { data: adminUsers } = await supabase
                    .from('users')
                    .select('id')
                    .in('role', ['admin', 'superadmin'])
                    .eq('is_active', 1);
                if (adminUsers && adminUsers.length > 0) {
                    for (const adm of adminUsers) {
                        await supabase.from('notifications').insert({
                            title: 'Order on Production Hold (Payment Due)',
                            message: `Order ${orderNumber} ("${input.furniture_name}") placed with outstanding balance of ৳${payment.amountDue.toLocaleString()}. Production is on hold.`,
                            recipient_id: adm.id,
                            sender_id: actorSession.userId,
                            action_path: '/make/track',
                            action_label: 'Review Order Hold',
                            metadata: { type: 'make_order_hold', order_id: orderId, amount_due: payment.amountDue }
                        });
                    }
                }
            } catch (holdNotifErr) {
                console.warn('[MakeOrderService] Hold notification error (non-fatal):', holdNotifErr);
            }
        }

        // 6. Associate any pre-staged uploads with the newly created order and item records
        const failedAssociations: Array<{ ref: string; meta: any }> = [];
        try {
            const durableUpload = DurableUploadService.getInstance();
            const invAttachments = orderHeaderPayload.invoice_attachment_urls;
            if (Array.isArray(invAttachments)) {
                for (const att of invAttachments) {
                    if (typeof att === 'string') {
                        const meta = {
                            entityType: 'make_orders',
                            entityId: orderId,
                            fieldName: 'invoice_attachment_urls'
                        };
                        const associated = durableUpload.associateUploadWithEntity(att, meta);
                        if (!associated && (att.includes('upl_') || att.includes('make-order-files/'))) {
                            console.warn(`[MakeOrderService] Failed to associate invoice attachment "${att}" with order ${orderId}. Stored in pending retry queue.`);
                            failedAssociations.push({ ref: att, meta });
                        }
                    }
                }
            }

            if (Array.isArray(insertedItems)) {
                for (let idx = 0; idx < insertedItems.length; idx++) {
                    const itemRecord = insertedItems[idx];
                    const rawItem = input.items[idx];
                    if (!itemRecord?.id || !rawItem) continue;

                    const drawings = (rawItem as any).pdf_urls || (rawItem as any).drawings || [(rawItem as any).technical_drawing_url].filter(Boolean);
                    if (Array.isArray(drawings)) {
                        for (const d of drawings) {
                            const dRef = typeof d === 'string' ? d : d?.url;
                            if (dRef) {
                                const meta = {
                                    entityType: 'make_order_items',
                                    entityId: itemRecord.id,
                                    fieldName: 'technical_drawing_url'
                                };
                                const associated = durableUpload.associateUploadWithEntity(dRef, meta);
                                if (!associated && (dRef.includes('upl_') || dRef.includes('make-order-files/'))) {
                                    console.warn(`[MakeOrderService] Failed to associate drawing "${dRef}" with item ${itemRecord.id}. Stored in pending retry queue.`);
                                    failedAssociations.push({ ref: dRef, meta });
                                }
                            }
                        }
                    }
                }
            }

            if (failedAssociations.length > 0) {
                console.warn(`[MakeOrderService] Order ${orderNumber} created with ${failedAssociations.length} unassociated staged upload(s). Retained in durable queue for reconciliation.`);
            }
        } catch (assocErr: any) {
            console.warn('[MakeOrderService] Pre-staged upload association warning (non-fatal):', assocErr.message);
        }

        return {
            success: true,
            id: orderId,
            order_number: persistedOrderNumber,
            items: insertedItems || [],
            deduplicated: Boolean(createResult.replayed),
            idempotency_key: idempotencyKey,
            unassociatedUploads: failedAssociations.length > 0 ? failedAssociations : undefined
        };
    }

    /**
     * Atomically approves an order, validating pricing, creating Version 1 snapshot,
     * recording approval audit, and advancing order state.
     */
    public static async approveOrder(params: {
        orderId: number;
        actorSession: { userId: number; username: string; fullName: string; role: string; permissions?: Record<string, boolean> };
        override?: PricingOverride | null;
        notes?: string;
        expectedUpdatedAt?: string | null;
        expectedVersion?: number | null;
    }): Promise<{ success: boolean; conflict?: boolean; current_updated_at?: string | null; current_version?: number | null; error?: string }> {
        const { orderId, actorSession, override, notes, expectedUpdatedAt, expectedVersion } = params;

        // 1. Session verification: identity and role must come from valid session
        if (!actorSession || !actorSession.role || (!actorSession.userId && !(actorSession as any).id)) {
            return { success: false, error: 'Authentication session is invalid or missing.' };
        }

        const actorRoleNorm = (actorSession.role || '').toLowerCase().trim();
        if (this.isReadOnlyRole(actorRoleNorm)) {
            return { success: false, error: 'Forbidden: Read-only users cannot approve MAKE orders.' };
        }

        const sessionToken = SessionManager.getOperatorSessionToken();
        if (!sessionToken) {
            return { success: false, error: 'A verified staff session is required to approve a MAKE order.' };
        }

        const actorName = actorSession.fullName || actorSession.username;
        const normalizedOverride: PricingOverride | null = override
            ? {
                ...override,
                authorizedBy: actorName,
                timestamp: override.timestamp || new Date().toISOString()
            }
            : null;

        const { data, error } = await supabase.rpc('le_make_desktop_approve_order', {
            p_session_token: sessionToken,
            p_order_id: Number(orderId),
            p_version_number: expectedVersion ?? null,
            p_comments: notes?.trim() || null,
            p_override: normalizedOverride,
            p_expected_updated_at: expectedUpdatedAt || null,
            p_expected_version: expectedVersion ?? null
        });

        if (error || !data?.success) {
            const code = String(error?.code || '');
            const msg = String(error?.message || '');
            if (code === '40001' || code === 'PT409') {
                return {
                    success: false,
                    conflict: true,
                    error: msg || 'Conflict: Order was modified by another user during approval. Refresh and retry.'
                };
            }
            if (code === '42501') {
                return { success: false, error: msg || 'Forbidden: your current staff session cannot approve this order.' };
            }
            if (code === 'P0002') {
                return { success: false, error: 'Order not found.' };
            }
            if (code === '22023') {
                return { success: false, error: msg || 'Order cannot be approved with the supplied details or pricing state.' };
            }
            return { success: false, error: msg || 'Order approval service is temporarily unavailable.' };
        }

        // Best-effort post-commit notification to designer (never alters order/ledger state)
        if (data.designer_name) {
            try {
                const { data: designer } = await supabase
                    .from('users')
                    .select('id')
                    .or(`username.eq.${this.quoteFilterValue(String(data.designer_name))},full_name.eq.${this.quoteFilterValue(String(data.designer_name))}`)
                    .maybeSingle();

                if (designer) {
                    await supabase.from('notifications').insert({
                        title: 'Order Approved for Production',
                        message: `Order #${data.order_number || orderId} ("${data.furniture_name || 'MAKE Order'}") has been approved by ${actorName}.`,
                        recipient_id: designer.id,
                        sender_id: actorSession.userId,
                        action_path: '/make/track',
                        action_label: 'View Order',
                        metadata: { type: 'make_order', order_id: orderId }
                    });
                }
            } catch (notifErr) {
                console.warn('[MakeOrderService] Notification error (non-fatal):', notifErr);
            }
        }

        return { success: true };
    }

    /**
     * Best-effort compensating rollback for multi-table MAKE mutations (items, version snapshot, audit log)
     * so failed header updates never leave partially mutated child rows.
     */
    private static async rollbackOrderMutation(params: {
        orderId: number | string;
        originalItems?: any[];
        createdVersionNumber?: number | null;
        auditTimestamp?: string | null;
    }): Promise<void> {
        const { orderId, originalItems, createdVersionNumber, auditTimestamp } = params;
        if (Array.isArray(originalItems) && originalItems.length > 0) {
            for (const orig of originalItems) {
                if (!orig?.id) continue;
                try {
                    const restorePayload: Record<string, any> = {};
                    for (const key of [
                        'product_id', 'product_name', 'is_customized', 'quantity',
                        'spec_name', 'spec_id', 'size_label', 'size_id',
                        'color_name', 'color_id', 'item_cost_price', 'item_sale_price',
                        'salesperson_note', 'designer_notes', 'technical_drawing_url'
                    ]) {
                        if (key in orig) restorePayload[key] = orig[key];
                    }
                    if (Object.keys(restorePayload).length > 0) {
                        await supabase
                            .from('make_order_items')
                            .update(restorePayload)
                            .eq('id', orig.id)
                            .eq('order_id', orderId);
                    }
                } catch (rbErr) {
                    console.error('[MakeOrderService] Failed to rollback make_order_items row:', orig.id, rbErr);
                }
            }
        }
        if (createdVersionNumber && createdVersionNumber > 0) {
            try {
                await supabase
                    .from('make_order_versions')
                    .delete()
                    .eq('order_id', orderId)
                    .eq('version_number', createdVersionNumber);
            } catch (rbErr) {
                console.error('[MakeOrderService] Failed to rollback make_order_versions:', createdVersionNumber, rbErr);
            }
        }
        if (auditTimestamp) {
            try {
                await supabase
                    .from('make_order_alteration_log')
                    .delete()
                    .eq('order_id', orderId)
                    .eq('altered_at', auditTimestamp);
            } catch (rbErr) {
                console.error('[MakeOrderService] Failed to rollback alteration audit log:', rbErr);
            }
        }
    }

    /**
     * Recomputes authoritative order payment totals when pricing or item quantities change.
     */
    public static computeUpdatedPaymentFields(current: any, finalSalePrice: number | null) {
        const discountType = current?.discount_type;
        const discountValue = Number(current?.discount_value || 0);
        const existingDiscountAmount = Math.max(0, Number(current?.discount_amount || 0));
        const moneyReceived = round2(Math.max(0, Number(current?.money_received || 0)));

        if (finalSalePrice === null) {
            return {
                discount_amount: existingDiscountAmount,
                final_price: null as number | null,
                amount_due: 0,
                payment_status: current?.payment_status || 'unpaid',
                production_hold: !!current?.production_hold && current?.admin_approval_status !== 'approved',
                hold_reason: current?.hold_reason ?? null
            };
        }

        const safeSale = round2(Math.max(0, finalSalePrice));
        const discountAmount = (discountType === 'percent' && discountValue > 0)
            ? round2(safeSale * (discountValue / 100))
            : Math.min(safeSale, existingDiscountAmount);
        const finalPrice = Math.max(0, round2(safeSale - discountAmount));
        const amountDue = Math.max(0, round2(finalPrice - moneyReceived));
        const paymentStatus = amountDue <= 0 ? 'paid' : (moneyReceived > 0 ? 'partial' : 'unpaid');
        const hasAdminApproval = current?.admin_approval_status === 'approved';
        const productionHold = amountDue > 0 && !hasAdminApproval;
        const holdReason = productionHold ? `Outstanding balance of ৳${amountDue.toLocaleString()} due` : null;

        return {
            discount_amount: discountAmount,
            final_price: finalPrice,
            amount_due: amountDue,
            payment_status: paymentStatus,
            production_hold: productionHold,
            hold_reason: holdReason
        };
    }

    /**
     * Saves designer specifications, cost prices, and sale prices.
     * Re-snapshots order if previously approved.
     */
    public static async saveDesignerSpecsAndPricing(params: {
        orderId: number;
        costPrice?: number;
        salePrice?: number | null;
        items?: any[];
        actorSession: { userId: number; username: string; fullName: string; role: string; permissions?: Record<string, boolean> };
        modificationReason?: string;
        expectedUpdatedAt?: string | null;
        expectedVersion?: number | null;
    }): Promise<{ success: boolean; version?: number; totalCostPrice?: number; totalSalePrice?: number | null; conflict?: boolean; current_updated_at?: string | null; current_version?: number | null; error?: string }> {
        const { orderId, costPrice, salePrice, items, actorSession, modificationReason, expectedUpdatedAt, expectedVersion } = params;

        if (!actorSession || !actorSession.role) {
            return { success: false, error: 'Authentication session is invalid or missing.' };
        }
        const role = String(actorSession.role || '').toLowerCase().trim();
        if (this.isReadOnlyRole(role)) {
            return { success: false, error: 'Forbidden: Read-only users cannot update pricing or specifications.' };
        }
        const permissions = actorSession.permissions || {};
        const isAdminActor = ['admin', 'superadmin', 'manager'].includes(role);
        const protectedPriceRole = ['salesperson', 'salesman', 'sales', 'factory_manager', 'factory manager', 'factory'].includes(role);
        const canEditCost = isAdminActor || (!protectedPriceRole && (Object.prototype.hasOwnProperty.call(permissions, 'set_make_cost_price')
            ? !!permissions.set_make_cost_price
            : ['furniture_designer', 'furniture designer', 'designer', 'make_designer'].includes(role)));
        const canEditSale = isAdminActor || (!protectedPriceRole && (Object.prototype.hasOwnProperty.call(permissions, 'set_make_sale_price')
            ? !!permissions.set_make_sale_price
            : ['furniture_designer', 'furniture designer', 'designer', 'make_designer'].includes(role)));

        if (protectedPriceRole) {
            return { success: false, error: 'Forbidden: Your user group cannot edit order cost or sale prices.' };
        }
        if (!canEditCost && costPrice !== undefined) {
            return { success: false, error: 'Your user group cannot edit order cost prices.' };
        }
        if (!canEditSale && salePrice !== undefined) {
            return { success: false, error: 'Your user group cannot edit order sale prices.' };
        }

        if (Array.isArray(items) && items.some(item => !item?.id)) {
            return { success: false, error: 'Every edited order item must include its current item ID. Refresh Track Orders and try again.' };
        }
        if (Array.isArray(items) && new Set(items.map(item => String(item.id))).size !== items.length) {
            return { success: false, error: 'Duplicate order items were submitted. Refresh Track Orders and try again.' };
        }

        const operatorSessionToken = SessionManager.getOperatorSessionToken();
        if (!operatorSessionToken) {
            return { success: false, error: 'A verified staff session is required to save pricing.' };
        }

        const { data, error } = await supabase.rpc('le_make_desktop_save_pricing_and_specs', {
            p_session_token: operatorSessionToken,
            p_order_id: Number(orderId),
            p_cost_price: costPrice !== undefined && costPrice !== null ? Number(costPrice).toFixed(2) : null,
            p_sale_price: salePrice !== undefined && salePrice !== null ? Number(salePrice).toFixed(2) : null,
            p_items: Array.isArray(items) && items.length > 0 ? items : null,
            p_modification_reason: modificationReason?.trim() || null,
            p_expected_updated_at: expectedUpdatedAt || null,
            p_expected_version: expectedVersion ?? null
        });

        if (error || !data?.success) {
            const code = String(error?.code || '');
            const msg = String(error?.message || '');
            if (code === '40001' || code === 'PT409') {
                return { success: false, conflict: true, error: msg || 'Conflict: Order changed while pricing was being saved. Refresh and try again.' };
            }
            if (code === '42501') {
                return { success: false, error: msg || 'Forbidden: your user group cannot update pricing on this order.' };
            }
            if (code === 'P0002') {
                return { success: false, error: msg || 'Order or order item not found. Refresh Track Orders and try again.' };
            }
            if (code === '22023' || code === '23514') {
                return { success: false, error: msg || 'Pricing update rejected by database validation. Check prices and payment balance.' };
            }
            return { success: false, error: msg || 'Could not save pricing and payment totals. Check the order and try again.' };
        }

        // Best-effort post-commit notification to salesperson
        if (data.salesman_id) {
            try {
                const isReMod = Boolean(data.is_re_modification);
                await supabase.from('notifications').insert({
                    title: isReMod ? 'Order Modified — Re-approval Required' : 'Order Ready for Sales Approval',
                    message: `Order #${data.order_number || orderId} ("${data.furniture_name || 'MAKE Order'}") requires your review and approval.`,
                    recipient_id: data.salesman_id,
                    sender_id: actorSession.userId,
                    action_path: '/make/track',
                    action_label: 'Review Order',
                    metadata: { type: 'make_order', order_id: orderId }
                });
            } catch (notifErr) {
                console.warn('[MakeOrderService] Notification error (non-fatal):', notifErr);
            }
        }

        return {
            success: true,
            version: Number(data.version || 1),
            totalCostPrice: Number(data.total_cost_price ?? 0),
            totalSalePrice: data.total_sale_price === null || data.total_sale_price === undefined ? null : Number(data.total_sale_price)
        };
    }

    /**
     * Role-based order header alteration with audit logging.
     */
    /**
     * Authoritative role-based order alteration with complete audit logging.
     * Enforces canonical MAKE stages:
     * 1. Work in process
     * 2. Production On Going
     * 3. Primary QC
     * 4. Color Ongoing (oven)
     * 5. QC Final
     * 6. Packaging
     * 7. Ready to Ship
     * 8. Delivered
     * 
     * Before production (not yet reached Production On Going):
     *   - Designer can modify
     *   - Admin can modify
     *   - Salesperson is denied
     * At or after Production On Going:
     *   - Only Admin can modify
     *   - Designer is denied
     *   - Salesperson is denied
     */
    public static async alterOrder(
        paramsOrOrderId: number | {
            orderId: number;
            changes?: Record<string, any>;
            itemChanges?: any[];
            items?: any[];
            reason?: string;
            actorSession?: { userId?: number; username?: string; fullName?: string; role?: string };
            alteredBy?: string;
            userRole?: string;
            expectedUpdatedAt?: string | null;
            expected_updated_at?: string | null;
            expectedVersion?: number | null;
            expected_version?: number | null;
        },
        changesArg?: Record<string, any>,
        alteredByArg?: string,
        userRoleArg?: string,
        itemsArg?: any[],
        reasonArg?: string,
        actorSessionArg?: any
    ): Promise<{ success: boolean; changed?: string[]; conflict?: boolean; current_updated_at?: string | null; current_version?: number | null; error?: string; message?: string; order_number?: string }> {
        let orderId: number;
        let changes: Record<string, any>;
        let itemChanges: any[];
        let reason: string | undefined;
        let actorSession: { userId?: number; username?: string; fullName?: string; role?: string } | null;
        let expectedUpdatedAt: string | null | undefined;
        let expectedVersion: number | null | undefined;

        if (typeof paramsOrOrderId === 'object' && paramsOrOrderId !== null) {
            orderId = paramsOrOrderId.orderId;
            changes = paramsOrOrderId.changes || {};
            itemChanges = paramsOrOrderId.itemChanges || paramsOrOrderId.items || [];
            reason = paramsOrOrderId.reason;
            expectedUpdatedAt = paramsOrOrderId.expectedUpdatedAt ?? paramsOrOrderId.expected_updated_at;
            expectedVersion = paramsOrOrderId.expectedVersion ?? paramsOrOrderId.expected_version;
            actorSession = paramsOrOrderId.actorSession || SessionManager.getSession() || (paramsOrOrderId.userRole ? { role: paramsOrOrderId.userRole, username: paramsOrOrderId.alteredBy || 'User' } : null);
        } else {
            orderId = paramsOrOrderId as number;
            changes = changesArg || {};
            itemChanges = itemsArg || [];
            reason = reasonArg;
            actorSession = actorSessionArg || SessionManager.getSession() || (userRoleArg ? { role: userRoleArg, username: alteredByArg || 'User' } : null);
        }

        if (!actorSession) {
            return { success: false, error: 'Unauthorized: Session or user identity required' };
        }

        const role = (actorSession.role || '').toLowerCase().trim();
        const isAdmin = role === 'admin' || role === 'superadmin' || role === 'manager';
        const isDesigner = role === 'furniture_designer' || role === 'furniture designer' || role === 'designer' || role === 'make_designer';
        const isSalesperson = role === 'salesperson' || role === 'salesman' || role === 'sales';

        if (isSalesperson) {
            return { success: false, error: 'Forbidden: Salespersons cannot modify production orders.' };
        }
        if (!isAdmin && !isDesigner) {
            return { success: false, error: 'Forbidden: You do not have permission to modify this order.' };
        }

        const sessionToken = SessionManager.getOperatorSessionToken();
        if (!sessionToken) {
            return { success: false, error: 'A verified staff session is required to alter an order.' };
        }

        const { data, error } = await supabase.rpc('le_make_desktop_alter_order', {
            p_session_token: sessionToken,
            p_order_id: Number(orderId),
            p_header_changes: changes || {},
            p_item_changes: Array.isArray(itemChanges) ? itemChanges : [],
            p_reason: reason?.trim() || null,
            p_expected_updated_at: expectedUpdatedAt || null,
            p_expected_version: expectedVersion ?? null
        });

        if (error || !data?.success) {
            const code = String(error?.code || '');
            const msg = String(error?.message || '');
            if (code === '40001' || code === 'PT409') {
                return { success: false, conflict: true, error: msg || 'Conflict: Order was modified by another user while saving changes. Refresh and try again.' };
            }
            if (code === '42501') {
                return { success: false, error: msg || 'Forbidden: You do not have permission to modify this order.' };
            }
            if (code === 'P0002') {
                return { success: false, error: 'Order not found' };
            }
            if (code === '22023' || code === '23514') {
                return { success: false, error: msg || 'Order alteration rejected by database validation.' };
            }
            return { success: false, error: msg || 'Could not save order changes. Check the order and try again.' };
        }

        return {
            success: true,
            changed: Array.isArray(data.changed) ? data.changed : [],
            message: data.message || undefined,
            order_number: data.order_number || undefined
        };
    }

    /**
     * Authoritatively and safely cancels a MAKE order without destroying order rows,
     * payment ledgers, linked bills, or showroom inventory records.
     */
    public static async cancelOrder(params: {
        orderId: number | string;
        reason: string;
        expectedUpdatedAt?: string | null;
        expectedVersion?: number | null;
        idempotencyKey?: string | null;
    }): Promise<{
        success: boolean;
        conflict?: boolean;
        current_updated_at?: string | null;
        current_version?: number | null;
        order_number?: string;
        financiallyProtected?: boolean;
        deduplicated?: boolean;
        idempotency_key?: string;
        warning?: string;
        error?: string;
    }> {
        const { orderId, reason, expectedUpdatedAt, expectedVersion } = params;
        const normalizedOrderId = Number(orderId);
        if (!Number.isSafeInteger(normalizedOrderId) || normalizedOrderId <= 0) {
            return { success: false, error: 'Invalid MAKE order identifier.' };
        }
        const cleanReason = String(reason || '').trim();
        if (cleanReason.length < 3 || cleanReason.length > 1000) {
            return { success: false, error: 'A cancellation reason (at least 3 characters) is required.' };
        }
        if (expectedVersion !== undefined && expectedVersion !== null
            && (!Number.isInteger(expectedVersion) || expectedVersion < 1)) {
            return { success: false, error: 'Invalid expected order version.' };
        }
        const sessionToken = SessionManager.getOperatorSessionToken();
        if (!sessionToken) {
            return { success: false, error: 'A verified TrueNAS operator session is required to cancel an order.' };
        }
        const idempotencyKey = String(params.idempotencyKey || randomUUID()).trim();
        if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(idempotencyKey)) {
            return { success: false, error: 'A valid cancellation request key is required.' };
        }

        const { data, error } = await supabase.rpc('le_make_desktop_cancel_order', {
            p_session_token: sessionToken,
            p_order_id: normalizedOrderId,
            p_reason: cleanReason,
            p_expected_updated_at: expectedUpdatedAt || null,
            p_expected_version: expectedVersion ?? null,
            p_idempotency_key: idempotencyKey
        });
        if (error || !data?.success) {
            const code = String(error?.code || '');
            if (code === '42501') return { success: false, error: 'Forbidden: your current TrueNAS staff session cannot cancel this order.' };
            if (code === 'P0002') return { success: false, error: 'Order not found.' };
            if (code === '40001' || code === 'PT409') return { success: false, conflict: true, error: 'Conflict: the order changed while cancellation was being saved. Refresh and try again.' };
            if (code === '23505') return { success: false, conflict: true, error: 'This cancellation key was already used with different details.' };
            if (code === '22023') return { success: false, error: 'The order cannot be cancelled with the supplied details or current status.' };
            return {
                success: false,
                idempotency_key: idempotencyKey,
                error: 'Cancellation service is temporarily unavailable. Retry the same cancellation request key.'
            };
        }

        const financiallyProtected = Boolean(data.financially_protected);
        return {
            success: true,
            order_number: data.order_number || undefined,
            financiallyProtected,
            deduplicated: Boolean(data.replayed || data.already_cancelled),
            idempotency_key: idempotencyKey,
            warning: financiallyProtected
                ? 'Order cancelled safely; existing payment and/or bill records were preserved intact for financial reconciliation.'
                : undefined
        };
    }

    /**
     * Authoritatively and safely deletes a MAKE order.
     * Enforces Designer / Admin role permissions.
     * Guards against deleting financially referenced orders.
     */
    public static async deleteOrder(
        orderId: number | string,
        actorSession: { userId: number; username: string; fullName: string; role: string; permissions?: Record<string, boolean> }
    ): Promise<{ success: boolean; error?: string; financiallyProtected?: boolean; cancelled?: boolean; message?: string }> {
        if (!actorSession || typeof actorSession !== 'object' || !actorSession.role) {
            return { success: false, error: 'Forbidden: Unauthenticated session.' };
        }

        const role = actorSession.role.toLowerCase().trim();
        const isAdmin = ['admin', 'superadmin'].includes(role);
        const isDesigner = ['designer', 'furniture_designer', 'furniture designer', 'make_designer'].includes(role);
        const hasPerm = Boolean(actorSession.permissions?.delete_make_order || actorSession.permissions?.make_delete);
        if (!isAdmin && !isDesigner && !hasPerm) {
            return { success: false, error: 'Forbidden: Only Furniture Designers or Administrators can delete MAKE orders.' };
        }

        const sessionToken = SessionManager.getOperatorSessionToken();
        if (!sessionToken) return { success: false, error: 'A verified TrueNAS operator session is required to delete an order.' };
        const { data, error } = await supabase.rpc('le_make_desktop_delete_order', {
            p_session_token: sessionToken,
            p_order_id: Number(orderId),
            p_reason: `Order deletion requested by ${actorSession.fullName || actorSession.username || 'staff'} (${role})`
        });

        if (error || !data?.success) {
            const code = String(error?.code || '');
            if (code === '42501') return { success: false, error: 'Forbidden: your current TrueNAS staff session cannot delete this order.' };
            if (code === 'P0002') return { success: false, error: 'Order not found.' };
            return { success: false, error: 'Order could not be safely deleted. Refresh the order and contact an administrator if the problem continues.' };
        }

        return {
            success: true,
            financiallyProtected: Boolean(data.financially_protected),
            cancelled: Boolean(data.cancelled),
            message: data.financially_protected
                ? 'Order cancelled. Existing order and payment history were preserved.'
                : 'Order deleted.'
        };
    }

    /**
     * Request administrator approval to proceed with production despite an unpaid balance / production hold.
     */
    public static async requestProductionApproval(
        orderId: number,
        notes: string | undefined,
        actorSession: UserSession,
        expectedUpdatedAt?: string | null,
        expectedVersion?: number | null
    ): Promise<{ success: boolean; conflict?: boolean; error?: string; message?: string }> {
        const role = (actorSession?.role || '').toLowerCase().trim();
        if (!actorSession || !role || this.isReadOnlyRole(role)) {
            return { success: false, error: 'Forbidden: Read-only users cannot request production release approval.' };
        }
        const requestPermission = actorSession.permissions?.['request_make_production_approval'];
        if (role !== 'admin' && role !== 'superadmin' && role !== 'manager' && requestPermission === false) {
            return { success: false, error: 'Forbidden: your user group cannot request production release approval.' };
        }
        if (!['salesperson', 'salesman', 'sales', 'admin', 'superadmin', 'manager'].includes(role) && requestPermission !== true) {
            return { success: false, error: 'Only Sales or Admin can request production release for an order with a due balance.' };
        }

        const sessionToken = SessionManager.getOperatorSessionToken();
        if (!sessionToken) {
            return { success: false, error: 'A verified staff session is required to request production approval.' };
        }

        const { data, error } = await supabase.rpc('le_make_desktop_request_production_approval', {
            p_session_token: sessionToken,
            p_order_id: Number(orderId),
            p_notes: notes?.trim() || null,
            p_expected_updated_at: expectedUpdatedAt || null,
            p_expected_version: expectedVersion ?? null
        });

        if (error || !data?.success) {
            const code = String(error?.code || '');
            const msg = String(error?.message || '');
            if (code === '40001' || code === 'PT409') return { success: false, conflict: true, error: msg || 'Conflict: Order changed while requesting production approval.' };
            if (code === '42501') return { success: false, error: msg || 'Forbidden: your current session cannot request production release approval for this order.' };
            if (code === 'P0002') return { success: false, error: 'Order not found.' };
            if (code === '22023') return { success: false, error: msg || 'Production approval cannot be requested for this order.' };
            return { success: false, error: msg || 'Failed to submit production approval request.' };
        }

        // Best-effort post-commit notification to admins
        const requester = actorSession.fullName || actorSession.username || 'Staff';
        try {
            const { data: adminUsers } = await supabase
                .from('users')
                .select('id')
                .in('role', ['admin', 'superadmin'])
                .eq('is_active', 1);

            if (adminUsers && adminUsers.length > 0) {
                const balMsg = data.amount_due ? `৳${Number(data.amount_due).toLocaleString()}` : 'unpaid balance';
                for (const adm of adminUsers) {
                    await supabase.from('notifications').insert({
                        title: 'Production Approval Requested',
                        message: `${requester} requested production approval for Order ${data.order_number || orderId} ("${data.furniture_name || 'MAKE Order'}") with ${balMsg} due.${notes ? ' Note: ' + notes : ''}`,
                        recipient_id: adm.id,
                        sender_id: actorSession.userId,
                        action_path: '/make/track',
                        action_label: 'Review Approval Request',
                        metadata: { type: 'make_production_approval_requested', order_id: orderId }
                    });
                }
            }
        } catch (notifErr) {
            console.warn('[MakeOrderService] Error sending approval request notifications:', notifErr);
        }

        return { success: true, message: data.message || 'Production approval request submitted to Administrators.' };
    }

    /**
     * Authoritatively decide (approve or reject) production release on a held order.
     * Strictly restricted to Administrators and Superadmins.
     */
    public static async decideProductionApproval(
        orderId: number,
        decision: 'approved' | 'rejected',
        notes: string | undefined,
        actorSession: UserSession,
        expectedUpdatedAt?: string | null,
        expectedVersion?: number | null
    ): Promise<{ success: boolean; conflict?: boolean; decision?: 'approved' | 'rejected'; error?: string; message?: string }> {
        const role = (actorSession?.role || '').toLowerCase().trim();
        const isAdmin = role === 'admin' || role === 'superadmin';
        const decisionPermission = actorSession?.permissions?.['decide_make_production_approval'];
        if (!isAdmin && decisionPermission !== true) {
            return { success: false, error: 'Forbidden: Only Administrators can decide production approval.' };
        }
        if (!isAdmin && decisionPermission === false) {
            return { success: false, error: 'Forbidden: your user group cannot decide production approval.' };
        }

        const sessionToken = SessionManager.getOperatorSessionToken();
        if (!sessionToken) {
            return { success: false, error: 'A verified staff session is required to decide production approval.' };
        }

        const { data, error } = await supabase.rpc('le_make_desktop_decide_production_approval', {
            p_session_token: sessionToken,
            p_order_id: Number(orderId),
            p_decision: decision,
            p_notes: notes?.trim() || null,
            p_expected_updated_at: expectedUpdatedAt || null,
            p_expected_version: expectedVersion ?? null
        });

        if (error || !data?.success) {
            const code = String(error?.code || '');
            const msg = String(error?.message || '');
            if (code === '40001' || code === 'PT409') return { success: false, conflict: true, error: msg || 'Conflict: Order changed while recording production approval decision.' };
            if (code === '42501') return { success: false, error: msg || 'Forbidden: Only Administrators can decide production approval.' };
            if (code === 'P0002') return { success: false, error: 'Order not found.' };
            if (code === '22023') return { success: false, error: msg || 'Invalid production approval decision.' };
            return { success: false, error: msg || 'Failed to record approval decision.' };
        }

        // Best-effort post-commit notification to creator if available
        if (data.created_by) {
            try {
                const approver = actorSession.fullName || actorSession.username || 'Admin';
                const actionText = decision === 'approved' ? 'APPROVED' : 'REJECTED';
                await supabase.from('notifications').insert({
                    title: `Production Approval ${actionText}`,
                    message: `Production release for Order ${data.order_number || orderId} ("${data.furniture_name || 'MAKE Order'}") was ${actionText.toLowerCase()} by ${approver}.${notes ? ' Note: ' + notes : ''}`,
                    recipient_id: data.created_by,
                    sender_id: actorSession.userId,
                    action_path: '/make/track',
                    action_label: 'View Order',
                    metadata: { type: 'make_production_approval_decision', order_id: orderId, decision }
                });
            } catch (notifErr) {
                console.warn('[MakeOrderService] Error notifying creator:', notifErr);
            }
        }

        return {
            success: true,
            decision,
            message: data.message || `Production approval successfully ${decision}.`
        };
    }

    /**
     * Authoritatively record an order payment, update amount due, and evaluate production hold.
     */
    public static async recordOrderPayment(params: {
        orderId: number;
        amount: number;
        paymentMethod?: string;
        reference?: string;
        notes?: string;
        attachmentUrl?: string | null;
        attachmentName?: string | null;
        idempotencyKey: string;
        expectedUpdatedAt?: string | null;
        actorSession: UserSession;
    }): Promise<{
        success: boolean;
        conflict?: boolean;
        deduplicated?: boolean;
        error?: string;
        moneyReceived?: number;
        amountDue?: number;
        paymentStatus?: string;
        productionHold?: boolean;
    }> {
        const { orderId, amount, paymentMethod, reference, notes, attachmentUrl, attachmentName, idempotencyKey, actorSession } = params as any;

        const actorRole = String(actorSession?.role || '').toLowerCase().trim();
        if (!actorSession || !actorRole || this.isReadOnlyRole(actorRole) || ['factory_manager', 'factory manager', 'factory'].includes(actorRole)) {
            return { success: false, error: 'Forbidden: You do not have permission to record MAKE order payments.' };
        }

        if (typeof amount !== 'number' || !Number.isFinite(amount) || amount <= 0 || Math.abs(amount * 100 - Math.round(amount * 100)) > 1e-7) {
            return { success: false, error: 'Payment amount must be positive and have no more than two decimal places.' };
        }
        if (!/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(String(idempotencyKey || ''))) {
            return { success: false, error: 'A valid payment request key is required.' };
        }

        const methodAliases: Record<string, string> = {
            CASH: 'CASH',
            'BANK TRANSFER': 'BANK_TRANSFER',
            'BANK TRANSFER / EFT': 'BANK_TRANSFER',
            'BANK TRANSFER / WIRE': 'BANK_TRANSFER',
            BANK_TRANSFER: 'BANK_TRANSFER',
            BKASH: 'BKASH',
            NAGAD: 'NAGAD',
            CHEQUE: 'CHEQUE',
            CARD: 'CARD',
            'POS / CARD': 'CARD',
            'POS / CREDIT CARD': 'CARD',
            'CREDIT / DEBIT CARD': 'CARD',
            OTHER: 'OTHER'
        };
        const normalizedMethod = methodAliases[String(paymentMethod || 'CASH').trim().toUpperCase()];
        if (!normalizedMethod) return { success: false, error: 'Choose a supported payment method.' };

        const cleanAttachmentUrl = String(attachmentUrl || '').trim() || null;
        const cleanAttachmentName = String(attachmentName || '').trim().slice(0, 255) || null;
        if (cleanAttachmentUrl && (cleanAttachmentUrl.length > 2048 || /^\s*(data:|javascript:|vbscript:|file:)/i.test(cleanAttachmentUrl))) {
            return { success: false, error: 'Invalid payment attachment reference URL.' };
        }

        const sessionToken = SessionManager.getOperatorSessionToken();
        if (!sessionToken) return { success: false, error: 'A verified TrueNAS operator session is required to record a payment.' };

        // A single session-authenticated database operation owns the order lock,
        // ledger insert, attachment reference, totals, payment history, and idempotent response.
        const paymentRpcPayload: Record<string, any> = {
            p_session_token: sessionToken,
            p_order_id: orderId,
            p_amount: amount.toFixed(2),
            p_payment_method: normalizedMethod,
            p_reference: reference?.trim() || null,
            p_notes: notes?.trim() || null,
            p_idempotency_key: idempotencyKey
        };
        if (cleanAttachmentUrl) {
            paymentRpcPayload.p_attachment_url = cleanAttachmentUrl;
            paymentRpcPayload.p_attachment_name = cleanAttachmentName;
        }
        const { data, error } = await supabase.rpc('le_make_desktop_record_order_payment', paymentRpcPayload);

        if (error || !data?.success || !data?.order) {
            const code = String(error?.code || '');
            if (code === '42501') return { success: false, error: 'Forbidden: your current TrueNAS staff session cannot record this payment.' };
            if (code === 'P0002') return { success: false, error: 'Order not found or unavailable to this staff account.' };
            if (code === '23505') return { success: false, conflict: true, error: 'This payment key was already used with different details. Review the payment before submitting a new request.' };
            if (code === '22023' || code === '23514') return { success: false, error: 'Payment was rejected by the database validation. Refresh the order and check its balance and payment details.' };
            return { success: false, error: 'Payment service is temporarily unavailable. Retry the same payment request; its key prevents duplicate recording.' };
        }

        return {
            success: true,
            deduplicated: Boolean(data.replayed),
            moneyReceived: Number(data.order.money_received),
            amountDue: Number(data.order.amount_due),
            paymentStatus: String(data.order.payment_status || 'unpaid'),
            productionHold: Boolean(data.order.production_hold)
        };
    }

    /**
     * Remove a line item during the designer's initial review, before the
     * salesperson approves the order. This avoids altering issued invoices,
     * approved versions, or an order with received payments.
     */
    public static async removeOrderItem(params: {
        orderId: number;
        itemId: number;
        actorSession: { userId: number; username: string; fullName: string; role: string };
        expectedUpdatedAt?: string | null;
        expectedVersion?: number | null;
    }): Promise<{ success: boolean; conflict?: boolean; error?: string }> {
        const { orderId, itemId, actorSession, expectedUpdatedAt, expectedVersion } = params;
        const role = (actorSession?.role || '').toLowerCase().trim();
        const isDesigner = ['furniture_designer', 'furniture designer', 'designer', 'make_designer'].includes(role);
        const isAdmin = ['admin', 'superadmin', 'manager'].includes(role);
        if (!isDesigner && !isAdmin) return { success: false, error: 'Only Furniture Designers or Administrators can remove an order item.' };

        const sessionToken = SessionManager.getOperatorSessionToken();
        if (!sessionToken) return { success: false, error: 'A verified staff session is required to remove an order item.' };

        const { data, error } = await supabase.rpc('le_make_desktop_remove_order_item', {
            p_session_token: sessionToken,
            p_order_id: Number(orderId),
            p_item_id: Number(itemId),
            p_expected_updated_at: expectedUpdatedAt || null,
            p_expected_version: expectedVersion ?? null
        });

        if (error || !data?.success) {
            const code = String(error?.code || '');
            const msg = String(error?.message || '');
            if (code === '40001' || code === 'PT409') return { success: false, conflict: true, error: msg || 'Conflict: Order changed while removing item. Refresh Track Orders and try again.' };
            if (code === '42501') return { success: false, error: msg || 'Only Furniture Designers or Administrators can remove an order item.' };
            if (code === 'P0002') return { success: false, error: msg || 'The selected item is no longer part of this order. Refresh Track Orders.' };
            if (code === '22023') return { success: false, error: msg || 'Item cannot be removed in the current order state.' };
            return { success: false, error: msg || 'Failed to remove order item.' };
        }
        return { success: true };
    }

    public static async updateDesignerOrderItemQuantity(params: {
        orderId: number;
        itemId: number;
        quantity: number;
        actorSession: { userId: number; username: string; fullName: string; role: string };
        expectedUpdatedAt?: string | null;
        expectedVersion?: number | null;
    }): Promise<{ success: boolean; conflict?: boolean; error?: string }> {
        const { orderId, itemId, quantity, actorSession, expectedUpdatedAt, expectedVersion } = params;
        const role = (actorSession?.role || '').toLowerCase().trim();
        if (!['furniture_designer', 'furniture designer', 'designer', 'make_designer', 'admin', 'superadmin', 'manager'].includes(role)) {
            return { success: false, error: 'Only Furniture Designers or Administrators can change item quantities during initial review.' };
        }
        if (!Number.isInteger(quantity) || quantity < 1) return { success: false, error: 'Quantity must be a positive whole number.' };

        const sessionToken = SessionManager.getOperatorSessionToken();
        if (!sessionToken) return { success: false, error: 'A verified staff session is required to change item quantities.' };

        const { data, error } = await supabase.rpc('le_make_desktop_update_item_quantity', {
            p_session_token: sessionToken,
            p_order_id: Number(orderId),
            p_item_id: Number(itemId),
            p_quantity: quantity,
            p_expected_updated_at: expectedUpdatedAt || null,
            p_expected_version: expectedVersion ?? null
        });

        if (error || !data?.success) {
            const code = String(error?.code || '');
            const msg = String(error?.message || '');
            if (code === '40001' || code === 'PT409') return { success: false, conflict: true, error: msg || 'Conflict: Order changed while updating item quantity. Refresh Track Orders and try again.' };
            if (code === '42501') return { success: false, error: msg || 'Only Furniture Designers or Administrators can change item quantities during initial review.' };
            if (code === 'P0002') return { success: false, error: msg || 'The selected item is no longer part of this order. Refresh Track Orders.' };
            if (code === '22023') return { success: false, error: msg || 'Item quantity cannot be changed in the current order state.' };
            return { success: false, error: msg || 'Failed to update item quantity.' };
        }
        return { success: true };
    }

    /**
     * Retrieve payment ledger history for an order.
     */
    public static async getOrderPayments(orderId: number): Promise<{ success: boolean; payments: any[]; error?: string }> {
        try {
            const { data, error } = await supabase
                .from('make_order_payments')
                .select('*')
                .eq('order_id', orderId)
                .order('created_at', { ascending: false });

            if (error) {
                console.warn('[MakeOrderService] getOrderPayments error:', error.message);
                return { success: false, payments: [], error: error.message };
            }

            return { success: true, payments: data || [] };
        } catch (err: any) {
            return { success: false, payments: [], error: err.message || 'Failed to load payment history.' };
        }
    }
}
