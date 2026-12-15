/**
 * Authoritative Quotation Builder Service for LE-SOFT Desktop.
 *
 * Unifies Desktop Quotation Builder functionality with Leading Edge Portal
 * (`le-quotation-builder`) behavior and TrueNAS `public.quotations` /
 * `public.quotation_items` PostgreSQL tables without introducing any competing DB.
 */

import * as fs from 'node:fs';
import * as path from 'node:path';
import { app, BrowserWindow, dialog } from 'electron';
import { supabase } from '../../supabase';
import type { UserSession } from '../../session-manager';
import { decryptObject, decryptRows, encryptObject } from '../../field-encryption';
import {
    isSuperadminSession,
    sanitizeUserFacingErrorMessage,
} from '../../utils/visibilityPolicy';
import {
    buildCatalogSpecificationBlock,
    calculateQuotationTotals,
    computeValidDaysBetween,
    computeValidUntilDate,
    DEFAULT_QUOTATION_DISPLAY_SETTINGS,
    normalizeQuotationDisplaySettings,
    type QuotationDisplaySettings,
} from '../../../src/utils/quotationMath';

export interface QuotationAuditWriter {
    (entry: {
        module: string;
        action: string;
        entity_type?: string;
        entity_id?: string | number;
        description: string;
        performed_by: string;
        old_value?: any;
        new_value?: any;
    }): Promise<void>;
}

const VALID_QUOTATION_STATUSES = ['Draft', 'Sent', 'Accepted', 'Rejected'] as const;
const READ_ONLY_ROLES = new Set(['auditor', 'make_auditor', 'viewer']);

function isMissingParityColumnError(err: any): boolean {
    if (!err) return false;
    const code = String(err.code || '').trim();
    const msg = String(err.message || '').toLowerCase();
    return (code === '42703' || code === 'PGRST204') && (
        msg.includes('discount_type') ||
        msg.includes('discount_value') ||
        msg.includes('advance_type') ||
        msg.includes('advance_value') ||
        msg.includes('valid_days') ||
        msg.includes('source') ||
        msg.includes('created_by_user_id') ||
        msg.includes('updated_by_user_id') ||
        msg.includes('customer_id') ||
        msg.includes('display_settings') ||
        msg.includes('item_name') ||
        msg.includes('product_id') ||
        msg.includes('product_source')
    );
}

function formatErrorForSession(err: any, session: UserSession | null | undefined, fallback: string): Error {
    const safeMsg = sanitizeUserFacingErrorMessage(err, isSuperadminSession(session), fallback);
    return new Error(safeMsg);
}

function escapeHtml(raw: unknown): string {
    return String(raw ?? '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
}

/** Formats safe inline bold/break tags without allowing raw HTML/script injection. */
function formatSafeInlineHtml(raw: unknown, allowBasicTags = true): string {
    const text = String(raw ?? '');
    if (!allowBasicTags) {
        return escapeHtml(text).replace(/\*([^*\n]+)\*/g, '<strong>$1</strong>');
    }
    const tokenRegex = /(<b>[\s\S]*?<\/b>|<strong>[\s\S]*?<\/strong>|<br\s*\/?>)/gi;
    let out = '';
    let lastIndex = 0;
    let match: RegExpExecArray | null;
    while ((match = tokenRegex.exec(text)) !== null) {
        if (match.index > lastIndex) {
            out += escapeHtml(text.slice(lastIndex, match.index)).replace(/\*([^*\n]+)\*/g, '<strong>$1</strong>');
        }
        const token = match[0];
        if (token.toLowerCase().startsWith('<br')) {
            out += '<br />';
        } else {
            const inner = token.replace(/^<\/?(?:b|strong)>/i, '').replace(/<\/(?:b|strong)>$/i, '');
            out += `<strong>${escapeHtml(inner).replace(/\*([^*\n]+)\*/g, '<strong>$1</strong>')}</strong>`;
        }
        lastIndex = match.index + token.length;
    }
    if (lastIndex < text.length) {
        out += escapeHtml(text.slice(lastIndex)).replace(/\*([^*\n]+)\*/g, '<strong>$1</strong>');
    }
    return out;
}

function sanitizeRenderImageUrl(rawPath: unknown): string {
    const val = String(rawPath || '').trim();
    if (!val) return '';
    if (/^data:image\/(png|jpeg|jpg|gif|webp);base64,/i.test(val)) return val;
    if (/^https?:\/\//i.test(val)) return val;
    if (fs.existsSync(val)) {
        try {
            const ext = path.extname(val).toLowerCase().replace('.', '') || 'png';
            const mime = ext === 'jpg' ? 'jpeg' : ext;
            if (!['png', 'jpeg', 'gif', 'webp'].includes(mime)) return '';
            const buf = fs.readFileSync(val);
            if (buf.byteLength > 3 * 1024 * 1024) return '';
            return `data:image/${mime};base64,${buf.toString('base64')}`;
        } catch {
            return '';
        }
    }
    return '';
}

function resolveLogoDataUri(): string {
    const appPath = typeof app?.getAppPath === 'function' ? app.getAppPath() : '';
    const candidateFiles = [
        process.resourcesPath ? path.join(process.resourcesPath, 'Logo', 'logo black.png') : '',
        process.resourcesPath ? path.join(process.resourcesPath, 'assets', 'logo-black.png') : '',
        path.join(process.cwd(), 'src', 'assets', 'logo-black.png'),
        path.join(process.cwd(), 'Logo', 'logo black.png'),
        appPath ? path.join(appPath, 'Logo', 'logo black.png') : '',
        appPath ? path.join(appPath, 'src', 'assets', 'logo-black.png') : '',
        path.resolve(__dirname, '../../../src/assets/logo-black.png'),
        path.resolve(__dirname, '../../../Logo/logo black.png'),
        path.join(process.cwd(), 'public', 'logo-black.png'),
        appPath ? path.join(appPath, 'resource', 'logo-black.png') : '',
    ].filter(Boolean);

    const candidateAssetDirs = [
        appPath ? path.join(appPath, 'resource', 'assets') : '',
        path.join(process.cwd(), 'resource', 'assets'),
    ].filter(Boolean);

    for (const dir of candidateAssetDirs) {
        try {
            if (!fs.existsSync(dir)) continue;
            const match = fs.readdirSync(dir).find((f) => /^logo-black.*\.png$/i.test(f));
            if (match) candidateFiles.push(path.join(dir, match));
        } catch {
            // Continue fallback search
        }
    }

    for (const candidate of candidateFiles) {
        if (fs.existsSync(candidate)) {
            try {
                const buf = fs.readFileSync(candidate);
                return `data:image/png;base64,${buf.toString('base64')}`;
            } catch {
                // Continue trying fallback locations
            }
        }
    }
    return '';
}

export class QuotationService {
    public static canAdminister(session: UserSession | null | undefined): boolean {
        const role = String(session?.role || '').toLowerCase().trim();
        return role === 'superadmin' || role === 'admin' || role === 'manager';
    }

    public static canManageAll(session: UserSession | null | undefined): boolean {
        if (!session) return false;
        if (this.canAdminister(session)) return true;
        const perms = session.permissions || {};
        return Boolean(perms.manage_all_quotations || perms.see_all_quotations);
    }

    public static canAuditAll(session: UserSession | null | undefined): boolean {
        if (!session) return false;
        if (this.canManageAll(session)) return true;
        const role = String(session.role || '').toLowerCase().trim();
        const perms = session.permissions || {};
        return READ_ONLY_ROLES.has(role) && role !== 'viewer'
            ? Boolean(perms.audit_quotations !== false && perms.read_quotation !== false)
            : Boolean(perms.audit_quotations);
    }

    public static canRead(session: UserSession | null | undefined): boolean {
        if (!session) return false;
        if (this.canAdminister(session)) return true;
        const role = String(session.role || '').toLowerCase().trim();
        const perms = session.permissions || {};
        if (role === 'viewer' && !perms.read_quotation && !perms.audit_quotations) return false;
        if (perms.read_quotation === false && !perms.audit_quotations && !perms.quotations) return false;
        return true;
    }

    public static canWrite(session: UserSession | null | undefined): boolean {
        if (!session) return false;
        if (this.canAdminister(session)) return true;
        const role = String(session.role || '').toLowerCase().trim();
        if (READ_ONLY_ROLES.has(role)) return false;
        const perms = session.permissions || {};
        if (perms.write_quotation === false || perms.edit_quotation === false) return false;
        return true;
    }

    public static canEditCharges(session: UserSession | null | undefined): boolean {
        if (!session || !this.canWrite(session)) return false;
        if (this.canAdminister(session)) return true;
        const perms = session.permissions || {};
        if (perms.edit_quotation_charges !== undefined) {
            return Boolean(perms.edit_quotation_charges);
        }
        return true;
    }

    public static canAccessRecord(row: any, session: UserSession | null | undefined): boolean {
        if (!session || !row) return false;
        if (this.canManageAll(session) || this.canAuditAll(session)) return true;
        if (!this.canRead(session)) return false;

        const decrypted = decryptObject({ ...row });
        const ownerId = Number(row.created_by_user_id || decrypted.created_by_user_id || 0);
        const sessionUserId = Number(session.userId || session.id || 0);
        if (ownerId > 0 && sessionUserId > 0) {
            return ownerId === sessionUserId;
        }
        const prepared = String(decrypted.prepared_by || '').trim().toLowerCase();
        const candidates = [session.fullName, session.username]
            .map((v) => String(v || '').trim().toLowerCase())
            .filter(Boolean);
        return Boolean(prepared && candidates.includes(prepared));
    }

    private static normalizeItemsInput(rawItems: any): any[] {
        if (!Array.isArray(rawItems)) return [];
        return rawItems
            .filter((item) => item && (
                String(item.item_name ?? item.itemName ?? item.name ?? '').trim() !== '' ||
                String(item.specification ?? item.specs ?? '').trim() !== '' ||
                Number(item.rate || 0) > 0 ||
                String(item.image_path ?? item.imagePath ?? '').trim() !== ''
            ))
            .map((item, idx) => {
                const qty = Math.max(0, Number(item.quantity ?? 1) || 0);
                const rate = Math.max(0, Number(item.rate ?? 0) || 0);
                const itemName = String(item.item_name ?? item.itemName ?? item.name ?? '').trim();
                const specText = String(item.specification ?? item.specs ?? '').trim();
                const fullSpec = itemName && specText && !specText.toLowerCase().startsWith('item name:')
                    ? specText
                    : specText;
                return {
                    sl_no: idx + 1,
                    image_path: item.image_path ?? item.imagePath ?? null,
                    item_name: itemName || null,
                    specification: fullSpec,
                    unit: String(item.unit || 'pcs').trim() || 'pcs',
                    quantity: qty > 0 ? qty : 1,
                    rate,
                    product_id: item.product_id ? Number(item.product_id) || null : null,
                    product_source: item.product_source ? String(item.product_source) : null,
                };
            });
    }

    private static enrichQuotationOutput(rawRow: any, items: any[] = []): any {
        const decrypted = decryptObject({ ...rawRow });
        const normalizedDisplay = normalizeQuotationDisplaySettings(
            decrypted.display_settings || decrypted.displaySettings || DEFAULT_QUOTATION_DISPLAY_SETTINGS
        );
        const normalizedItems = (items || []).map((it: any, idx: number) => ({
            ...it,
            sl_no: Number(it.sl_no || idx + 1),
            item_name: it.item_name ?? '',
            specification: it.specification ?? '',
            unit: it.unit || 'pcs',
            quantity: Number(it.quantity ?? 1) || 0,
            rate: Number(it.rate ?? 0) || 0,
        }));

        const calc = calculateQuotationTotals({
            items: normalizedItems,
            fittingCharge: decrypted.fitting_charge ?? decrypted.fittingCharge ?? 0,
            deliveryCharge: decrypted.delivery_charge ?? decrypted.deliveryCharge ?? 0,
            discountType: decrypted.discount_type ?? decrypted.discountType ?? 'fixed',
            discountValue: decrypted.discount_value ?? decrypted.discountValue ?? decrypted.discount ?? 0,
            advanceType: decrypted.advance_type ?? decrypted.advanceType ?? 'percent',
            advanceValue: decrypted.advance_value ?? decrypted.advanceValue ?? 80,
        });

        const quoteDateRaw = decrypted.quote_date ?? decrypted.quoteDate;
        const validUntilRaw = decrypted.valid_until ?? decrypted.validUntil;
        const quoteDate = quoteDateRaw ? String(quoteDateRaw).slice(0, 10) : '';
        const validUntil = validUntilRaw ? String(validUntilRaw).slice(0, 10) : '';
        const validDays = Number(decrypted.valid_days ?? decrypted.validDays ?? 0) || computeValidDaysBetween(quoteDate, validUntil, 5);

        return {
            ...decrypted,
            quote_number: decrypted.quote_number ?? decrypted.quoteNumber ?? '',
            quote_date: quoteDate,
            valid_until: validUntil,
            valid_days: validDays,
            company_name: decrypted.company_name ?? decrypted.companyName ?? '',
            customer_name: decrypted.customer_name ?? decrypted.customerName ?? '',
            customer_address: decrypted.customer_address ?? decrypted.customerAddress ?? '',
            customer_mobile: decrypted.customer_mobile ?? decrypted.customerMobile ?? '',
            customer_email: decrypted.customer_email ?? decrypted.customerEmail ?? '',
            concerned_name: decrypted.concerned_name ?? decrypted.concernedName ?? '',
            concerned_phone: decrypted.concerned_phone ?? decrypted.concernedPhone ?? '',
            concerned_email: decrypted.concerned_email ?? decrypted.concernedEmail ?? '',
            prepared_by: decrypted.prepared_by ?? decrypted.preparedBy ?? '',
            prepared_by_role: decrypted.prepared_by_role ?? decrypted.preparedByRole ?? '',
            fitting_charge: calc.fittingCharge,
            delivery_charge: calc.deliveryCharge,
            discount_type: calc.discountType,
            discount_value: calc.discountValue,
            discount: calc.discountDeducted,
            advance_type: calc.advanceType,
            advance_value: calc.advanceValue,
            advance_required: calc.advanceRequired,
            subtotal: calc.subtotal,
            grand_total: normalizedItems.length > 0 ? calc.grandTotal : Number(decrypted.grand_total ?? decrypted.grandTotal ?? 0),
            total_in_words: calc.totalInWords,
            display_settings: normalizedDisplay,
            source: decrypted.source || 'desktop',
            items: normalizedItems,
        };
    }

    public static async createQuotation(
        payload: any,
        session: UserSession,
        writeAuditLog?: QuotationAuditWriter
    ): Promise<{ id: any; quoteNumber: string; grandTotal: number }> {
        if (!this.canWrite(session)) {
            throw new Error('Forbidden: Session lacks quotation creation permissions.');
        }

        const actor = session.fullName || session.username || 'Staff';
        const actorRole = session.role || 'staff';
        const userId = Number(session.userId || session.id || 0) || null;
        const canCharges = this.canEditCharges(session);

        const cleanItems = this.normalizeItemsInput(payload?.items);
        const validDays = Math.max(1, Math.trunc(Number(payload?.validDays ?? payload?.valid_days ?? 5) || 5));
        const quoteDate = String(payload?.quoteDate ?? payload?.quote_date ?? new Date().toISOString().split('T')[0]).slice(0, 10);
        const validUntil = String(payload?.validUntil ?? payload?.valid_until ?? computeValidUntilDate(quoteDate, validDays)).slice(0, 10);

        const fittingCharge = canCharges ? Math.max(0, Number(payload?.fittingCharge ?? payload?.fitting_charge ?? 0) || 0) : 0;
        const deliveryCharge = canCharges ? Math.max(0, Number(payload?.deliveryCharge ?? payload?.delivery_charge ?? 0) || 0) : 0;
        const discountType = canCharges && (payload?.discountType ?? payload?.discount_type) === 'percent' ? 'percent' : 'fixed';
        const discountValue = canCharges ? Math.max(0, Number(payload?.discountValue ?? payload?.discount_value ?? payload?.discount ?? 0) || 0) : 0;
        const advanceType = canCharges && (payload?.advanceType ?? payload?.advance_type) === 'fixed' ? 'fixed' : 'percent';
        const advanceValue = canCharges
            ? Math.max(0, Number(payload?.advanceValue ?? payload?.advance_value ?? 80) || 0)
            : 80;

        const totals = calculateQuotationTotals({
            items: cleanItems,
            fittingCharge,
            deliveryCharge,
            discountType,
            discountValue,
            advanceType,
            advanceValue,
        });
        const authoritativeGrandTotal = cleanItems.length > 0
            ? totals.grandTotal
            : Math.max(0, Number(payload?.grandTotal ?? payload?.grand_total ?? 0) || 0);

        const displaySettings = normalizeQuotationDisplaySettings(payload?.displaySettings ?? payload?.display_settings);

        const encryptedPartyFields = encryptObject({
            company_name: String(payload?.companyName ?? payload?.company_name ?? '').trim(),
            customer_name: String(payload?.customerName ?? payload?.customer_name ?? '').trim(),
            customer_address: String(payload?.customerAddress ?? payload?.customer_address ?? '').trim(),
            customer_mobile: String(payload?.customerMobile ?? payload?.customer_mobile ?? '').trim(),
            customer_email: String(payload?.customerEmail ?? payload?.customer_email ?? '').trim(),
            concerned_name: String(payload?.concernedName ?? payload?.concerned_name ?? '').trim(),
            concerned_phone: String(payload?.concernedPhone ?? payload?.concerned_phone ?? '').trim(),
            concerned_email: String(payload?.concernedEmail ?? payload?.concerned_email ?? '').trim(),
            prepared_by: actor,
            prepared_by_role: actorRole,
        });

        const baseHeader = {
            quote_number: String(payload?.quoteNumber ?? payload?.quote_number ?? '').trim(),
            quote_date: quoteDate,
            valid_until: validUntil,
            fitting_charge: totals.fittingCharge,
            delivery_charge: totals.deliveryCharge,
            discount: totals.discountDeducted,
            grand_total: authoritativeGrandTotal,
            terms_json: Array.isArray(payload?.termsJson ?? payload?.terms) ? (payload.termsJson ?? payload.terms) : [],
            notes: typeof payload?.notes === 'string' ? payload.notes.trim() : null,
            status: 'Draft',
            ...encryptedPartyFields,
        };

        const extendedHeader = {
            ...baseHeader,
            valid_days: validDays,
            discount_type: totals.discountType,
            discount_value: totals.discountValue,
            advance_type: totals.advanceType,
            advance_value: totals.advanceValue,
            customer_id: payload?.customerId ?? payload?.customer_id ?? null,
            source: 'desktop',
            created_by_user_id: userId,
            updated_by_user_id: userId,
            display_settings: displaySettings,
        };

        let insertRes = await supabase.from('quotations').insert(extendedHeader).select('id,quote_number').single();
        if (insertRes.error && isMissingParityColumnError(insertRes.error)) {
            insertRes = await supabase.from('quotations').insert(baseHeader).select('id,quote_number').single();
        }
        if (insertRes.error) {
            throw formatErrorForSession(insertRes.error, session, 'Unable to save quotation.');
        }

        const quot = insertRes.data;

        if (cleanItems.length > 0) {
            const extendedItems = cleanItems.map((it) => ({
                quotation_id: quot.id,
                ...it,
            }));
            let itemRes = await supabase.from('quotation_items').insert(extendedItems);
            if (itemRes.error && isMissingParityColumnError(itemRes.error)) {
                const legacyItems = cleanItems.map((it) => ({
                    quotation_id: quot.id,
                    sl_no: it.sl_no,
                    image_path: it.image_path,
                    specification: it.item_name ? `${it.item_name}\n${it.specification}`.trim() : it.specification,
                    unit: it.unit,
                    quantity: it.quantity,
                    rate: it.rate,
                }));
                itemRes = await supabase.from('quotation_items').insert(legacyItems);
            }
            if (itemRes.error) {
                await supabase.from('quotations').delete().eq('id', quot.id);
                throw formatErrorForSession(itemRes.error, session, 'Unable to save quotation line items.');
            }
        }

        if (writeAuditLog) {
            await writeAuditLog({
                module: 'CRM',
                action: 'QUOTATION_CREATED',
                entity_type: 'quotation',
                entity_id: quot.id,
                description: `Created quotation #${quot.id} (${quot.quote_number || ''})`,
                performed_by: actor,
            });
        }

        return {
            id: quot.id,
            quoteNumber: quot.quote_number || '',
            grandTotal: authoritativeGrandTotal,
        };
    }

    public static async updateQuotation(
        payload: any,
        session: UserSession,
        writeAuditLog?: QuotationAuditWriter
    ): Promise<{ success: boolean; id: number; quoteNumber: string; grandTotal: number }> {
        if (!this.canWrite(session)) {
            throw new Error('Forbidden: Session lacks quotation editing permissions.');
        }
        const id = Number(payload?.id);
        if (!Number.isInteger(id) || id <= 0) {
            throw new Error('Invalid quotation ID.');
        }

        const { data: existing, error: fetchErr } = await supabase
            .from('quotations')
            .select('*')
            .eq('id', id)
            .maybeSingle();

        if (fetchErr) {
            throw formatErrorForSession(fetchErr, session, 'Unable to load quotation for editing.');
        }
        if (!existing) {
            throw new Error('Quotation not found.');
        }
        if (!this.canAccessRecord(existing, session)) {
            throw new Error('Forbidden: You can only edit your own quotations.');
        }

        const actor = session.fullName || session.username || 'Staff';
        const userId = Number(session.userId || session.id || 0) || null;
        const canCharges = this.canEditCharges(session);
        const cleanItems = this.normalizeItemsInput(payload?.items);

        const validDays = Math.max(1, Math.trunc(Number(payload?.validDays ?? payload?.valid_days ?? existing.valid_days ?? 5) || 5));
        const quoteDate = String(payload?.quoteDate ?? payload?.quote_date ?? existing.quote_date ?? new Date().toISOString().split('T')[0]).slice(0, 10);
        const validUntil = String(payload?.validUntil ?? payload?.valid_until ?? computeValidUntilDate(quoteDate, validDays)).slice(0, 10);

        const fittingCharge = canCharges
            ? Math.max(0, Number(payload?.fittingCharge ?? payload?.fitting_charge ?? 0) || 0)
            : Number(existing.fitting_charge || 0);
        const deliveryCharge = canCharges
            ? Math.max(0, Number(payload?.deliveryCharge ?? payload?.delivery_charge ?? 0) || 0)
            : Number(existing.delivery_charge || 0);
        const discountType = canCharges
            ? ((payload?.discountType ?? payload?.discount_type) === 'percent' ? 'percent' : 'fixed')
            : (existing.discount_type === 'percent' ? 'percent' : 'fixed');
        const discountValue = canCharges
            ? Math.max(0, Number(payload?.discountValue ?? payload?.discount_value ?? payload?.discount ?? 0) || 0)
            : Number(existing.discount_value ?? existing.discount ?? 0);
        const advanceType = canCharges
            ? ((payload?.advanceType ?? payload?.advance_type) === 'fixed' ? 'fixed' : 'percent')
            : (existing.advance_type === 'fixed' ? 'fixed' : 'percent');
        const advanceValue = canCharges
            ? Math.max(0, Number(payload?.advanceValue ?? payload?.advance_value ?? 80) || 0)
            : Number(existing.advance_value ?? 80);

        const totals = calculateQuotationTotals({
            items: cleanItems,
            fittingCharge,
            deliveryCharge,
            discountType,
            discountValue,
            advanceType,
            advanceValue,
        });
        const authoritativeGrandTotal = cleanItems.length > 0
            ? totals.grandTotal
            : Math.max(0, Number(payload?.grandTotal ?? payload?.grand_total ?? existing.grand_total ?? 0) || 0);

        const displaySettings = normalizeQuotationDisplaySettings(payload?.displaySettings ?? payload?.display_settings);

        const encryptedPartyFields = encryptObject({
            company_name: String(payload?.companyName ?? payload?.company_name ?? '').trim(),
            customer_name: String(payload?.customerName ?? payload?.customer_name ?? '').trim(),
            customer_address: String(payload?.customerAddress ?? payload?.customer_address ?? '').trim(),
            customer_mobile: String(payload?.customerMobile ?? payload?.customer_mobile ?? '').trim(),
            customer_email: String(payload?.customerEmail ?? payload?.customer_email ?? '').trim(),
            concerned_name: String(payload?.concernedName ?? payload?.concerned_name ?? '').trim(),
            concerned_phone: String(payload?.concernedPhone ?? payload?.concerned_phone ?? '').trim(),
            concerned_email: String(payload?.concernedEmail ?? payload?.concerned_email ?? '').trim(),
        });

        const baseUpdates = {
            quote_date: quoteDate,
            valid_until: validUntil,
            fitting_charge: totals.fittingCharge,
            delivery_charge: totals.deliveryCharge,
            discount: totals.discountDeducted,
            grand_total: authoritativeGrandTotal,
            terms_json: Array.isArray(payload?.termsJson ?? payload?.terms) ? (payload.termsJson ?? payload.terms) : existing.terms_json,
            notes: typeof payload?.notes === 'string' ? payload.notes.trim() : existing.notes,
            updated_at: new Date().toISOString(),
            ...encryptedPartyFields,
        };

        const extendedUpdates = {
            ...baseUpdates,
            valid_days: validDays,
            discount_type: totals.discountType,
            discount_value: totals.discountValue,
            advance_type: totals.advanceType,
            advance_value: totals.advanceValue,
            customer_id: payload?.customerId !== undefined ? (payload.customerId || null) : existing.customer_id ?? null,
            updated_by_user_id: userId,
            display_settings: displaySettings,
        };

        let updateRes = await supabase
            .from('quotations')
            .update(extendedUpdates)
            .eq('id', id)
            .select('id,quote_number')
            .single();
        if (updateRes.error && isMissingParityColumnError(updateRes.error)) {
            updateRes = await supabase
                .from('quotations')
                .update(baseUpdates)
                .eq('id', id)
                .select('id,quote_number')
                .single();
        }
        if (updateRes.error) {
            throw formatErrorForSession(updateRes.error, session, 'Unable to update quotation.');
        }

        // Replace items atomically after header succeeds
        const { error: delItemsErr } = await supabase.from('quotation_items').delete().eq('quotation_id', id);
        if (delItemsErr) {
            throw formatErrorForSession(delItemsErr, session, 'Unable to update quotation items.');
        }

        if (cleanItems.length > 0) {
            const extendedItems = cleanItems.map((it) => ({
                quotation_id: id,
                ...it,
            }));
            let itemRes = await supabase.from('quotation_items').insert(extendedItems);
            if (itemRes.error && isMissingParityColumnError(itemRes.error)) {
                const legacyItems = cleanItems.map((it) => ({
                    quotation_id: id,
                    sl_no: it.sl_no,
                    image_path: it.image_path,
                    specification: it.item_name ? `${it.item_name}\n${it.specification}`.trim() : it.specification,
                    unit: it.unit,
                    quantity: it.quantity,
                    rate: it.rate,
                }));
                itemRes = await supabase.from('quotation_items').insert(legacyItems);
            }
            if (itemRes.error) {
                throw formatErrorForSession(itemRes.error, session, 'Unable to save updated quotation items.');
            }
        }

        if (writeAuditLog) {
            await writeAuditLog({
                module: 'CRM',
                action: 'QUOTATION_UPDATED',
                entity_type: 'quotation',
                entity_id: id,
                description: `Updated quotation #${id} (${updateRes.data?.quote_number || existing.quote_number || ''})`,
                performed_by: actor,
            });
        }

        return {
            success: true,
            id,
            quoteNumber: updateRes.data?.quote_number || existing.quote_number || '',
            grandTotal: authoritativeGrandTotal,
        };
    }

    public static async listQuotations(session: UserSession): Promise<any[]> {
        if (!this.canRead(session)) {
            throw new Error('Forbidden: Session lacks quotation viewing permissions.');
        }
        const { data, error } = await supabase
            .from('quotations')
            .select('*')
            .order('created_at', { ascending: false });

        if (error) {
            throw formatErrorForSession(error, session, 'Unable to load quotations.');
        }

        const rows = decryptRows(data || []);
        const visible = (rows || []).filter((r: any) => this.canAccessRecord(r, session));
        return visible.map((r: any) => this.enrichQuotationOutput(r, []));
    }

    public static async getQuotationById(id: number, session: UserSession): Promise<any> {
        if (!this.canRead(session)) {
            throw new Error('Forbidden: Session lacks quotation viewing permissions.');
        }
        const quotId = Number(id);
        if (!Number.isInteger(quotId) || quotId <= 0) {
            throw new Error('Invalid quotation ID.');
        }

        const { data: quot, error } = await supabase
            .from('quotations')
            .select('*')
            .eq('id', quotId)
            .single();

        if (error) {
            throw formatErrorForSession(error, session, 'Unable to load quotation details.');
        }
        if (!this.canAccessRecord(quot, session)) {
            throw new Error('Forbidden: You do not have access to this quotation.');
        }

        const { data: items, error: itemsErr } = await supabase
            .from('quotation_items')
            .select('*')
            .eq('quotation_id', quotId)
            .order('sl_no');

        if (itemsErr) {
            throw formatErrorForSession(itemsErr, session, 'Unable to load quotation items.');
        }

        return this.enrichQuotationOutput(quot, items || []);
    }

    public static async duplicateQuotation(
        id: number,
        session: UserSession,
        writeAuditLog?: QuotationAuditWriter
    ): Promise<{ id: any; quoteNumber: string; grandTotal: number }> {
        const source = await this.getQuotationById(id, session);
        if (!this.canWrite(session)) {
            throw new Error('Forbidden: Session lacks quotation creation permissions.');
        }

        const validDays = Number(source.valid_days || 5) || 5;
        const today = new Date().toISOString().split('T')[0];

        return this.createQuotation(
            {
                quoteDate: today,
                validDays,
                validUntil: computeValidUntilDate(today, validDays),
                customerId: source.customer_id ?? null,
                companyName: source.company_name,
                customerName: source.customer_name,
                customerAddress: source.customer_address,
                customerMobile: source.customer_mobile,
                customerEmail: source.customer_email,
                concernedName: source.concerned_name,
                concernedPhone: source.concerned_phone,
                concernedEmail: source.concerned_email,
                fittingCharge: source.fitting_charge,
                deliveryCharge: source.delivery_charge,
                discountType: source.discount_type,
                discountValue: source.discount_value,
                advanceType: source.advance_type,
                advanceValue: source.advance_value,
                displaySettings: source.display_settings,
                termsJson: source.terms_json,
                notes: source.notes,
                items: source.items,
            },
            session,
            writeAuditLog
        );
    }

    public static async updateQuotationStatus(
        id: number,
        status: string,
        session: UserSession,
        writeAuditLog?: QuotationAuditWriter
    ): Promise<{ success: boolean; status: string }> {
        if (!this.canWrite(session)) {
            throw new Error('Forbidden: Session lacks quotation update permissions.');
        }
        const quotId = Number(id);
        if (!Number.isInteger(quotId) || quotId <= 0) {
            throw new Error('Invalid quotation ID.');
        }
        const cleanStatus = VALID_QUOTATION_STATUSES.find((s) => s.toLowerCase() === String(status || '').trim().toLowerCase());
        if (!cleanStatus) {
            throw new Error(`Invalid status. Allowed: ${VALID_QUOTATION_STATUSES.join(', ')}`);
        }

        const { data: existing, error: fetchErr } = await supabase
            .from('quotations')
            .select('id, quote_number, status, prepared_by, created_by_user_id')
            .eq('id', quotId)
            .maybeSingle();

        if (fetchErr) throw formatErrorForSession(fetchErr, session, 'Unable to update quotation status.');
        if (!existing) throw new Error('Quotation not found.');
        if (!this.canAccessRecord(existing, session)) {
            throw new Error('Forbidden: You can only update status on your own quotations.');
        }

        const { error: updErr } = await supabase
            .from('quotations')
            .update({ status: cleanStatus, updated_at: new Date().toISOString() })
            .eq('id', quotId);

        if (updErr) {
            throw formatErrorForSession(updErr, session, 'Unable to save quotation status.');
        }

        if (writeAuditLog) {
            await writeAuditLog({
                module: 'CRM',
                action: 'QUOTATION_STATUS_UPDATED',
                entity_type: 'quotation',
                entity_id: quotId,
                description: `Updated quotation #${quotId} status to ${cleanStatus}`,
                performed_by: session.fullName || session.username || 'Staff',
                old_value: existing.status,
                new_value: cleanStatus,
            });
        }

        return { success: true, status: cleanStatus };
    }

    public static async searchCatalogProducts(query: string, session: UserSession): Promise<any[]> {
        if (!this.canRead(session)) {
            throw new Error('Forbidden: Session lacks catalog search permissions.');
        }

        const term = String(query || '').trim().toLowerCase();
        const results: any[] = [];

        // 1. Search MAKE custom furniture catalog (never exposing cost_price)
        const { data: makeRows } = await supabase
            .from('make_products')
            .select('id, product_code, product_name, category, description, main_image, sale_price, is_active')
            .eq('is_active', true)
            .order('product_name')
            .limit(100);

        const matchedMake = (makeRows || []).filter((p: any) => {
            if (!term) return true;
            return `${p.product_name || ''} ${p.product_code || ''} ${p.category || ''} ${p.description || ''}`
                .toLowerCase()
                .includes(term);
        }).slice(0, 15);

        if (matchedMake.length > 0) {
            const makeIds = matchedMake.map((p: any) => p.id);
            const [specsRes, sizesRes, colorsRes] = await Promise.all([
                supabase.from('make_product_specifications').select('id, product_id, spec_name, spec_details').in('product_id', makeIds),
                supabase.from('make_product_sizes').select('id, product_id, size_label, length, width, height, unit').in('product_id', makeIds),
                supabase.from('make_product_colors').select('id, product_id, color_name').in('product_id', makeIds),
            ]);

            const specsByProd = new Map<number, any>();
            for (const s of (specsRes.data || [])) {
                if (s.product_id && !specsByProd.has(s.product_id)) specsByProd.set(s.product_id, s);
            }
            const sizeByProd = new Map<number, any>();
            for (const sz of (sizesRes.data || [])) {
                if (sz.product_id && !sizeByProd.has(sz.product_id)) sizeByProd.set(sz.product_id, sz);
            }
            const colorByProd = new Map<number, any>();
            for (const c of (colorsRes.data || [])) {
                if (c.product_id && !colorByProd.has(c.product_id)) colorByProd.set(c.product_id, c);
            }

            for (const p of matchedMake) {
                const spec = specsByProd.get(p.id);
                const size = sizeByProd.get(p.id);
                const color = colorByProd.get(p.id);
                const specBlock = buildCatalogSpecificationBlock({
                    sku: p.product_code,
                    color: color?.color_name,
                    length: size?.length,
                    width: size?.width,
                    height: size?.height,
                    dimensionUnit: size?.unit || 'mm',
                    sizeLabel: size?.size_label,
                    specDetails: spec?.spec_details || p.description,
                });
                results.push({
                    id: p.id,
                    source: 'make',
                    name: p.product_name,
                    sku: p.product_code || '',
                    category: p.category || 'MAKE',
                    rate: Number(p.sale_price ?? 0) || 0,
                    unit: 'pcs',
                    image_path: p.main_image || '',
                    specification: specBlock,
                });
            }
        }

        // 2. Search Showroom Inventory catalog (using selling_price, never purchase_price)
        const { data: invRows } = await supabase
            .from('products')
            .select('id, name, sku, category, selling_price, description, image_path')
            .order('name')
            .limit(100);

        const matchedInv = (invRows || []).filter((p: any) => {
            if (!term) return true;
            return `${p.name || ''} ${p.sku || ''} ${p.category || ''} ${p.description || ''}`
                .toLowerCase()
                .includes(term);
        }).slice(0, 15);

        for (const p of matchedInv) {
            results.push({
                id: p.id,
                source: 'inventory',
                name: p.name,
                sku: p.sku || '',
                category: p.category || 'Showroom',
                rate: Number(p.selling_price ?? 0) || 0,
                unit: 'pcs',
                image_path: p.image_path || '',
                specification: buildCatalogSpecificationBlock({
                    sku: p.sku,
                    description: p.description,
                }),
            });
        }

        return results.slice(0, 25);
    }

    public static renderOfficialPdfHtml(quotation: any): string {
        const enriched = this.enrichQuotationOutput(quotation, quotation?.items || []);
        const display: QuotationDisplaySettings = enriched.display_settings || DEFAULT_QUOTATION_DISPLAY_SETTINGS;
        const logoSrc = resolveLogoDataUri();

        const formatDate = (d?: string) => {
            if (!d) return '—';
            const parsed = new Date(d);
            if (Number.isNaN(parsed.getTime())) return String(d);
            return parsed.toLocaleDateString('en-GB', { day: '2-digit', month: '2-digit', year: 'numeric' }).replace(/\//g, '.');
        };

        const rawTerms: string[] = Array.isArray(enriched.terms_json)
            ? enriched.terms_json
            : (Array.isArray(enriched.terms) ? enriched.terms : []);
        const effectiveTerms = [...rawTerms];
        if (display.showAdvance && enriched.advance_required > 0) {
            const advLabel = enriched.advance_type === 'percent'
                ? `${enriched.advance_value}% (${Math.round(enriched.advance_required).toLocaleString()} BDT)`
                : `${Math.round(enriched.advance_required).toLocaleString()} BDT`;
            effectiveTerms.push(
                `<b>Required Advance Payment:</b> A required advance payment of ${escapeHtml(advLabel)} must be paid to confirm this quotation and initiate the order.`
            );
        }

        let specWidth = 45;
        if (!display.showUnit) specWidth += 7;
        if (!display.showQty) specWidth += 8;
        if (!display.showRate) specWidth += 10;
        if (!display.showAmount) specWidth += 10;

        const itemsHtml = (enriched.items || []).map((item: any, idx: number) => {
            const imgSrc = sanitizeRenderImageUrl(item.image_path || item.imagePreview);
            const qty = Number(item.quantity || 0);
            const rate = Number(item.rate || 0);
            const amt = qty * rate;
            const specLines = String(item.specification || '')
                .split('\n')
                .map((l) => `<div>${formatSafeInlineHtml(l, false)}</div>`)
                .join('');
            const itemTitle = item.item_name
                ? `<div style="font-weight:700;color:#0f172a;margin-bottom:3px;">${escapeHtml(item.item_name)}</div>`
                : '';
            return `
                <tr>
                    <td style="text-align:center;vertical-align:top;">${escapeHtml(item.sl_no || idx + 1)}</td>
                    <td style="text-align:center;vertical-align:middle;">
                        ${imgSrc ? `<img src="${escapeHtml(imgSrc)}" style="max-width:60px;max-height:60px;object-fit:contain;" alt="" />` : '<span style="color:#94a3b8;font-size:9px;">No Image</span>'}
                    </td>
                    <td style="vertical-align:top;line-height:1.45;">${itemTitle}${specLines || '&nbsp;'}</td>
                    ${display.showUnit ? `<td style="text-align:center;vertical-align:top;">${escapeHtml(item.unit || 'pcs')}</td>` : ''}
                    ${display.showQty ? `<td style="text-align:center;vertical-align:top;">${qty || ''}</td>` : ''}
                    ${display.showRate ? `<td style="text-align:right;vertical-align:top;">${rate ? rate.toLocaleString() : '0'}</td>` : ''}
                    ${display.showAmount ? `<td style="text-align:right;vertical-align:top;font-weight:600;">${amt ? amt.toLocaleString() : '0'}</td>` : ''}
                </tr>
            `;
        }).join('');

        return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8" />
<title>Quotation ${escapeHtml(enriched.quote_number || '')}</title>
<style>
  @page { size: A4 portrait; margin: 12mm 14mm; }
  * { box-sizing: border-box; }
  body { margin: 0; padding: 0; font-family: Arial, Helvetica, sans-serif; color: #1e293b; font-size: 11px; line-height: 1.4; background: #fff; }
  .header { display: flex; justify-content: space-between; align-items: flex-start; border-bottom: 2px solid #0f172a; padding-bottom: 12px; margin-bottom: 14px; }
  .brand-title { font-size: 20px; font-weight: 800; letter-spacing: 0.08em; color: #0f172a; }
  .quote-title { font-size: 24px; font-weight: 800; letter-spacing: 0.14em; color: #0f172a; text-align: right; margin: 0 0 6px 0; }
  .meta-table { border-collapse: collapse; margin-left: auto; font-size: 10px; }
  .meta-table td { border: 1px solid #cbd5e1; padding: 3px 8px; }
  .meta-table td:first-child { background: #f1f5f9; font-weight: 700; }
  .parties { display: flex; gap: 16px; margin-bottom: 14px; }
  .party-box { flex: 1; border: 1px solid #cbd5e1; border-radius: 4px; overflow: hidden; }
  .party-head { background: #0f172a; color: #fff; font-weight: 700; font-size: 10px; letter-spacing: 0.06em; padding: 5px 10px; }
  .party-body { padding: 8px 10px; font-size: 10.5px; line-height: 1.5; }
  table.items { width: 100%; border-collapse: collapse; margin-bottom: 12px; }
  table.items th { background: #0f172a; color: #fff; font-size: 10px; padding: 6px 6px; border: 1px solid #0f172a; text-align: left; }
  table.items td { border: 1px solid #cbd5e1; padding: 6px; font-size: 10.5px; }
  table.items tr { page-break-inside: avoid; }
  .summary-row { display: flex; gap: 18px; align-items: flex-start; page-break-inside: avoid; margin-bottom: 16px; }
  .words-col { flex: 1.25; }
  .words-box { border: 1px solid #cbd5e1; background: #f8fafc; padding: 8px 10px; border-radius: 4px; font-size: 10.5px; }
  .advance-box { margin-top: 8px; border: 1px solid #fecaca; background: #fef2f2; color: #991b1b; padding: 7px 10px; border-radius: 4px; font-size: 10.5px; }
  .calc-col { flex: 0.9; }
  table.calc { width: 100%; border-collapse: collapse; font-size: 10.5px; }
  table.calc td { border: 1px solid #cbd5e1; padding: 5px 8px; }
  table.calc tr.grand td { background: #0f172a; color: #fff; font-weight: 700; font-size: 11.5px; }
  .terms { page-break-inside: avoid; border-top: 1px solid #cbd5e1; padding-top: 10px; }
  .terms h3 { margin: 0 0 6px 0; font-size: 12px; color: #0f172a; }
  .terms ol { margin: 0; padding-left: 18px; font-size: 10px; line-height: 1.55; }
  .prepared { margin-top: 18px; display: inline-block; min-width: 180px; border-top: 1px solid #334155; padding-top: 5px; font-size: 10.5px; }
  .note-elec { margin-top: 14px; font-size: 8.5px; color: #64748b; text-align: center; letter-spacing: 0.04em; }
  .footer { margin-top: 10px; border-top: 1px solid #cbd5e1; padding-top: 8px; text-align: center; font-size: 9px; color: #475569; }
</style>
</head>
<body>
  <div class="header">
    <div>
      ${logoSrc ? `<img src="${escapeHtml(logoSrc)}" style="max-height:46px;width:auto;display:block;" alt="Leading Edge" />` : `<div class="brand-title">LEADING EDGE</div>`}
    </div>
    <div>
      <h1 class="quote-title">QUOTATION</h1>
      <table class="meta-table">
        <tr><td>QUOTE</td><td>${escapeHtml(enriched.quote_number || 'PREVIEW')}</td></tr>
        <tr><td>DATE</td><td>${escapeHtml(formatDate(enriched.quote_date))}</td></tr>
        <tr><td>VALID UNTIL</td><td>${escapeHtml(formatDate(enriched.valid_until))}</td></tr>
      </table>
    </div>
  </div>

  <div class="parties">
    <div class="party-box">
      <div class="party-head">CUSTOMER INFO</div>
      <div class="party-body">
        ${enriched.company_name ? `<div>Company: <strong>${escapeHtml(enriched.company_name)}</strong></div>` : ''}
        <div>Name: <strong>${escapeHtml(enriched.customer_name || 'N/A')}</strong></div>
        <div>Address: ${escapeHtml(enriched.customer_address || 'N/A')}</div>
        <div>Mobile: <strong>${escapeHtml(enriched.customer_mobile || 'N/A')}</strong></div>
        <div>Email: ${escapeHtml(enriched.customer_email || 'N/A')}</div>
      </div>
    </div>
    <div class="party-box">
      <div class="party-head">CONCERNED PERSON</div>
      <div class="party-body" style="text-align:right;">
        <div><strong>${escapeHtml(enriched.concerned_name || 'N/A')}</strong></div>
        <div>${escapeHtml(enriched.concerned_phone || '')}</div>
        <div>${escapeHtml(enriched.concerned_email || '')}</div>
      </div>
    </div>
  </div>

  <table class="items">
    <thead>
      <tr>
        <th style="width:5%;text-align:center;">SL</th>
        <th style="width:15%;text-align:center;">Picture</th>
        <th style="width:${specWidth}%;">Specification</th>
        ${display.showUnit ? '<th style="width:7%;text-align:center;">Unit</th>' : ''}
        ${display.showQty ? '<th style="width:8%;text-align:center;">Qty</th>' : ''}
        ${display.showRate ? '<th style="width:10%;text-align:right;">Rate</th>' : ''}
        ${display.showAmount ? '<th style="width:10%;text-align:right;">Amount</th>' : ''}
      </tr>
    </thead>
    <tbody>${itemsHtml}</tbody>
  </table>

  <div class="summary-row">
    <div class="words-col">
      <div class="words-box">
        <strong>Total (In Word):</strong><br/>${escapeHtml(enriched.total_in_words)}
      </div>
      ${display.showAdvance ? `
        <div class="advance-box">
          <strong>Advance Payment Required:</strong>
          ${enriched.advance_type === 'percent'
              ? `${escapeHtml(enriched.advance_value)}% (${Math.round(enriched.advance_required).toLocaleString()} BDT)`
              : `${Math.round(enriched.advance_required).toLocaleString()} BDT`}
        </div>` : ''}
    </div>
    <div class="calc-col">
      <table class="calc">
        ${display.showSubtotal ? `<tr><td>Subtotal</td><td style="text-align:right;">${enriched.subtotal.toLocaleString()} BDT</td></tr>` : ''}
        ${display.showFitting ? `<tr><td>Fitting charge</td><td style="text-align:right;">${enriched.fitting_charge.toLocaleString()} BDT</td></tr>` : ''}
        ${display.showDelivery ? `<tr><td>Delivery charge</td><td style="text-align:right;">${enriched.delivery_charge.toLocaleString()} BDT</td></tr>` : ''}
        ${display.showDiscount ? `<tr><td>Discount${enriched.discount_type === 'percent' && enriched.discount_value > 0 ? ` (${escapeHtml(enriched.discount_value)}%)` : ''}</td><td style="text-align:right;">-${enriched.discount.toLocaleString()} BDT</td></tr>` : ''}
        ${display.showGrandTotal ? `<tr class="grand"><td>Total Cost</td><td style="text-align:right;">${enriched.grand_total.toLocaleString()} BDT</td></tr>` : ''}
      </table>
    </div>
  </div>

  <div class="terms">
    <h3>Terms &amp; Condition:</h3>
    <ol>
      ${effectiveTerms.map((t) => `<li>${formatSafeInlineHtml(t, true)}</li>`).join('')}
    </ol>
    <div class="prepared">
      <div><strong>Prepared by</strong></div>
      <div>${escapeHtml(enriched.prepared_by || '')}</div>
      <div style="font-size:9px;color:#475569;">${escapeHtml(enriched.prepared_by_role || '')}</div>
    </div>
    <div class="note-elec">*THIS QUOTATION HAS BEEN ELECTRONICALLY GENERATED AND DOES NOT REQUIRE A SIGNATURE FOR AUTHENTICATION</div>
    <div class="footer">
      &copy; <strong>LEADING EDGE</strong> | 78/1 Amtoli Chairman Bari Road, Mohakhali, Dhaka-1212 | 01959 902 550-55 | sales@leadingedge.com.bd | www.leadingedge.com.bd
    </div>
  </div>
</body>
</html>`;
    }

    public static async exportPdfToFile(
        payload: { id?: number; quotation?: any },
        session: UserSession
    ): Promise<{ success: boolean; cancelled?: boolean; filePath?: string }> {
        let quoteObj = payload?.quotation;
        if (payload?.id) {
            quoteObj = await this.getQuotationById(Number(payload.id), session);
        } else if (!this.canRead(session)) {
            throw new Error('Forbidden: Session lacks quotation export permissions.');
        }

        if (!quoteObj) {
            throw new Error('Quotation data is unavailable for PDF export.');
        }

        const safeFileNum = String(quoteObj.quote_number || 'Preview').replace(/[^a-zA-Z0-9_-]/g, '_');
        const saveRes = await dialog.showSaveDialog({
            title: 'Export Official Quotation PDF',
            defaultPath: `Leading-Edge-Quotation-${safeFileNum}.pdf`,
            filters: [{ name: 'PDF Document', extensions: ['pdf'] }],
        });

        if (saveRes.canceled || !saveRes.filePath) {
            return { success: false, cancelled: true };
        }

        const html = this.renderOfficialPdfHtml(quoteObj);
        const win = new BrowserWindow({
            show: false,
            width: 820,
            height: 1120,
            webPreferences: {
                nodeIntegration: false,
                contextIsolation: true,
                sandbox: true,
            },
        });

        try {
            await win.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(html)}`);
            const pdfBuffer = await win.webContents.printToPDF({
                printBackground: true,
                pageSize: 'A4',
                margins: { top: 0, bottom: 0, left: 0, right: 0 },
            });
            fs.writeFileSync(saveRes.filePath, pdfBuffer);
            return { success: true, filePath: saveRes.filePath };
        } finally {
            if (!win.isDestroyed()) {
                win.destroy();
            }
        }
    }
}
